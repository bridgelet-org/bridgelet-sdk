import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  IsNull,
  Repository,
} from 'typeorm';
import { Account } from './entities/account.entity.js';
import { IdempotencyKey } from './entities/idempotency-key.entity.js';
import {
  assertValidIdempotencyKey,
  hashCreateAccountRequest,
  IDEMPOTENCY_TTL_MS,
} from './idempotency.util.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { AccountResponseDto } from './dto/account-response.dto.js';
import { ClaimLinkResponseDto } from './dto/claim-link-response.dto.js';
import { StellarService } from '../stellar/stellar.service.js';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { AccountStatus } from './enums/account-status.enum.js';
import {
  assertValidAccountStatusTransition,
  isValidAccountStatusTransition,
} from './enums/account-status-transition.util.js';
import { SecretEncryptionUtil } from '../../common/crypto/secret-encryption.util.js';
import { KmsKeyProvider } from '../../common/crypto/kms-key.provider.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { sanitizeMetadata } from '../../common/utils/metadata-sanitizer.util.js';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter } from 'prom-client';
import { AccountLatencyMetricsProvider } from './providers/account-latency-metrics.provider.js';
import {
  assertAssetSupported,
  assertIssuedAssetAmountPrecision,
  isNativeAsset,
} from '../../common/utils/stellar-asset.util.js';
import { AccountEventsProvider } from '../account-events/providers/account-events.provider.js';
import { AccountEvent } from '../account-events/entities/account-event.entity.js';
import { AuthenticatedUser } from '../../common/guards/jwt-auth.guard.js';
import { JwtRole } from '../../common/guards/jwt-role.enum.js';

const DEFAULT_ADMIN_USER: AuthenticatedUser = { role: JwtRole.ADMIN };

type IdempotencyClaim =
  | { state: 'owner'; id: string }
  | { state: 'pending' }
  | { state: 'mismatch' }
  | { state: 'replay'; responseEncrypted: string };

/**
 * AccountsService — Service-Level Documentation & Contributor Guidance
 *
 * Lifecycle Overview
 * ------------------
 * This service is an orchestration layer in the Bridgelet flow responsible for
 * ephemeral account creation, funding, claim-token lifecycle management,
 * interaction with the `StellarService`, persistence of account state, and
 * shaping API responses (`AccountResponseDto`). Typical flow:
 *
 * 1. Ephemeral account creation: a keypair is generated and an account is
 *    provisioned/funded on the Stellar network via `StellarService`.
 * 2. Claim generation: a claim token is produced and a hash of that token is
 *    stored on the account record (the plain token is returned in the API
 *    response only). The token is used by end-users to claim the funded
 *    ephemeral account.
 * 3. Claiming: an external request exchanges the token for the secret.
 * 4. Post-claim: account status and destination fields are updated accordingly.
 *
 * Security Notes
 * --------------
 * - Encryption status: `secretKeyEncrypted` is stored as an AES-256-GCM
 *   ciphertext via `SecretEncryptionUtil` (random IV per write, versioned
 *   `aes256gcm:v1:` prefix). Pre-PR #193 rows may still exist in migration
 *   window with either an unprefixed AES-GCM payload (decryption still
 *   succeeds) or the residual MVP `Buffer.from(secret).toString('base64')`
 *   placeholder (decryption throws; operator must run
 *   `npm run migrate:secrets -- --i-have-a-backup --execute` once before any
 *   claim can succeed against those rows). Key rotation is a separate concern
 *   and is NOT covered by this util — it requires a dual-key decrypt path.
 *     - Token signing uses the configured JWT secret; ensure the secret
 *       management and rotation policies meet your security requirements.
 *
 * - Token handling: the service stores only a SHA-256 hash of the claim token
 *   (`claimTokenHash`) rather than the raw token. The raw token is delivered
 *   once to callers via the generated claim URL. Changes to token format,
 *   signing algorithm, or expiry semantics are protocol-sensitive and will
 *   break clients if not coordinated.
 *
 * - Secret storage: `secretKeyEncrypted` is intended to hold an encrypted
 *   secret. Treat the current implementation as a placeholder. Do NOT
 *   replace it with a new encoding/encryption scheme without documenting the
 *   migration plan and ensuring compatibility for any live secrets.
 *
 * Integration Boundaries
 * ----------------------
 * - Assumptions about `StellarService`:
 *     - It provides `generateKeypair()` and `createEphemeralAccount()` with
 *       the semantics expected here (returning a transaction hash when
 *       funding succeeds).
 *     - The format of the public key and secret follow Stellar keypair
 *       conventions; these assumptions are protocol-sensitive.
 *
 * - External integrators rely on stable response fields (e.g., `claimUrl`,
 *   `publicKey`, `txHash`). Response shaping is backward-compatible by
 *   design — avoid renaming or removing fields without a migration/compat
 *   strategy.
 *
 * Mapping & DTO Intent
 * --------------------
 * - Response DTOs intentionally expose only a subset of stored fields. For
 *   example, the raw `secret` is never returned; the `claimUrl` provides a
 *   user-facing way to perform a claim without disclosing secrets.
 * - Conditional fields: some response fields are conditionally populated
 *   (e.g., `claimUrl` only when a claim token exists). Maintain these rules
 *   when changing mapping logic to avoid leaking internal state.
 *
 * Contributor Guidance — Ask If Unsure
 * -----------------------------------
 * ⚠️ This service encodes protocol-level behavior. If you are unsure whether
 * a change affects lifecycle guarantees, consult maintainers before modifying
 * logic.
 *
 * If any behavior is unclear:
 * - Check the repository README for architecture context.
 * - Review the `docs/` directory for protocol expectations.
 * - Ask before making assumptions, especially around: token generation,
 *   expiry semantics, data exposure, or secret handling.
 *
 * When in doubt: document, do not redesign silently.
 */
@Injectable()
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name);

  constructor(
    @InjectRepository(Account)
    private accountsRepository: Repository<Account>,
    private configService: ConfigService,
    private jwtService: JwtService,
    private stellarService: StellarService,
    private webhooksService: WebhooksService,
    @InjectMetric('account_creation_total')
    private readonly accountCreationCounter: Counter<string>,
    private latencyMetrics: AccountLatencyMetricsProvider,
    private kmsKeyProvider: KmsKeyProvider,
    private accountEventsProvider: AccountEventsProvider,
    @InjectDataSource() private dataSource: DataSource,
  ) {}

  public async create(
    createAccountDto: CreateAccountDto,
    user: AuthenticatedUser = DEFAULT_ADMIN_USER,
    idempotencyKey?: string,
  ): Promise<AccountResponseDto> {
    if (
      user.role === JwtRole.SENDER &&
      createAccountDto.fundingSource !== user.sub
    ) {
      throw new BadRequestException(
        'fundingSource must match the authenticated sender address',
      );
    }

    if (idempotencyKey === undefined) {
      return this.createAccount(createAccountDto, user);
    }

    assertValidIdempotencyKey(idempotencyKey);
    const sender = user.sub ?? createAccountDto.fundingSource;
    const requestHash = hashCreateAccountRequest(createAccountDto);
    const claim = await this.claimIdempotencyKey(
      sender,
      idempotencyKey,
      requestHash,
    );

    if (claim.state === 'mismatch') {
      throw new UnprocessableEntityException({
        statusCode: 422,
        code: 'IDEMPOTENCY_KEY_REUSED',
        errorCode: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'Idempotency-Key was already used with a different request body',
      });
    }
    if (claim.state === 'pending') {
      throw new ConflictException({
        statusCode: 409,
        code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        errorCode: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        message: 'A request with this Idempotency-Key is already in progress',
      });
    }
    if (claim.state === 'replay') {
      return this.decryptIdempotentResponse(claim.responseEncrypted);
    }

    let response: AccountResponseDto;
    try {
      response = await this.createAccount(createAccountDto, user);
    } catch (error: unknown) {
      try {
        await this.releaseIdempotencyKey(claim.id);
      } catch (releaseError: unknown) {
        const message =
          releaseError instanceof Error
            ? releaseError.message
            : String(releaseError);
        this.logger.error(
          `Failed to release idempotency key reservation ${claim.id}: ${message}`,
        );
      }
      throw error;
    }

    await this.completeIdempotencyKey(claim.id, response);
    return response;
  }

  private async createAccount(
    createAccountDto: CreateAccountDto,
    user: AuthenticatedUser,
  ): Promise<AccountResponseDto> {
    this.accountCreationCounter.inc();
    const startMs = Date.now();
    // Generate ephemeral keypair
    const ephemeralKeypair = this.stellarService.generateKeypair();

    // Calculate expiry timestamp
    const expiresAt = new Date(Date.now() + createAccountDto.expiresIn * 1000);

    // Generate claim token
    const claimToken = this.generateClaimToken(ephemeralKeypair.publicKey());

    // Hash claim token for storage
    const claimTokenHash = this.hashClaimToken(claimToken);

    // Derive combined asset string from asset_code + asset_issuer when provided
    const asset =
      createAccountDto.asset_code && createAccountDto.asset_issuer
        ? `${createAccountDto.asset_code}:${createAccountDto.asset_issuer}`
        : (createAccountDto.asset_code ?? 'native');

    // #991: issued assets must be on the per-network allowlist, and their
    // amounts must fit Stellar's 7-decimal precision. Reject before any DB row
    // or on-chain account is created.
    if (!isNativeAsset(asset)) {
      assertAssetSupported(
        asset,
        this.configService.get<string[]>('stellar.supportedAssets') ?? [],
        this.configService.get<string>('stellar.network'),
      );
      assertIssuedAssetAmountPrecision(createAccountDto.amount);
    }

    // Save with INITIALIZING status first so we have a DB record for cleanup
    // if the Stellar/contract steps fail
    const account = this.accountsRepository.create({
      publicKey: ephemeralKeypair.publicKey(),
      secretKeyEncrypted: SecretEncryptionUtil.encrypt(
        ephemeralKeypair.secret(),
        this.kmsKeyProvider.getEncryptionKey(),
      ),
      fundingSource: createAccountDto.fundingSource,
      senderAddress: user.sub ?? null,
      amount: createAccountDto.amount,
      asset,
      status: AccountStatus.INITIALIZING,
      claimTokenHash,
      expiresAt,
      metadata: sanitizeMetadata(createAccountDto.metadata),
    });

    await this.accountsRepository.save(account);

    await this.accountEventsProvider.record({
      accountId: account.id,
      type: 'created',
      details: {
        amount: account.amount,
        assetCode: this.eventAssetCode(account.asset),
      },
    });

    try {
      // #811: no contract ID is passed in — createEphemeralAccount deploys a
      // dedicated EphemeralAccount instance per account and returns its ID.
      const { txHash, contractId } =
        await this.stellarService.createEphemeralAccount({
          publicKey: ephemeralKeypair.publicKey(),
          amount: createAccountDto.amount,
          asset,
          expiresIn: createAccountDto.expiresIn,
          recoveryAddress: createAccountDto.recovery_address,
          sweepControllerContractId: this.configService.getOrThrow<string>(
            'stellar.contracts.sweepController',
          ),
          // #991: signed by the ephemeral key to establish the issued-asset
          // trustline right after the account is created.
          ephemeralSecret: ephemeralKeypair.secret(),
        });

      // Both Horizon and contract succeeded — advance to real status.
      // #445: validated against the single source of truth in
      // account-status-transition.util.ts. `account.status` is read live rather
      // than hardcoded so this stays correct if the row is ever re-entered.
      assertValidAccountStatusTransition(
        account.status,
        AccountStatus.PENDING_PAYMENT,
        `accountsService.create accountId=${account.id}`,
      );
      account.status = AccountStatus.PENDING_PAYMENT;
      account.contractId = contractId;
      await this.accountsRepository.save(account);

      await this.accountEventsProvider.record({
        accountId: account.id,
        type: 'contract_deployed',
        txHash,
        details: { deployed: true },
      });

      await this.webhooksService.triggerEvent('account.created', {
        accountId: account.id,
        publicKey: account.publicKey,
        amount: account.amount,
        asset: account.asset,
        expiresAt: account.expiresAt,
      });

      this.latencyMetrics.record(Date.now() - startMs, true);

      return {
        accountId: account.id,
        publicKey: account.publicKey,
        claimUrl: this.generateClaimUrl(claimToken),
        txHash,
        amount: account.amount,
        asset: account.asset,
        status: account.status,
        expiresAt: account.expiresAt,
        createdAt: account.createdAt,
      };
    } catch (error: unknown) {
      this.latencyMetrics.record(Date.now() - startMs, false);

      // Mark as FAILED so the record is traceable but clearly broken.
      //
      // #445: this is a `catch` block handling an unrelated failure, so it
      // deliberately uses the *non-throwing* validator. Throwing here would
      // replace the real underlying error with a status-transition error,
      // hiding the actual cause from both the caller and the logs — strictly
      // worse than leaving the row un-marked. An unexpected source status is
      // therefore logged and the write is still attempted (FAILED is
      // best-effort terminal bookkeeping, not business-critical state).
      if (
        !isValidAccountStatusTransition(account.status, AccountStatus.FAILED)
      ) {
        this.logger.error(
          `Lifecycle bug (#445): ${account.status} -> FAILED is not a valid ` +
            `transition for account ${account.id}. Marking it FAILED anyway, ` +
            `but this should not happen.`,
        );
      }
      account.status = AccountStatus.FAILED;
      await this.accountsRepository.save(account);

      const message = error instanceof Error ? error.message : String(error);
      await this.accountEventsProvider.record({
        accountId: account.id,
        type: 'failed',
        details: {
          reason: message,
          phase: account.contractId ? 'post_deploy' : 'contract_deployment',
        },
      });
      this.logger.error(
        `Account creation failed for ${ephemeralKeypair.publicKey()}: ${message}`,
      );
      // preserve original error if it's an Error, otherwise wrap
      if (error instanceof Error) throw error;
      throw new Error(message);
    }
  }

  private async claimIdempotencyKey(
    sender: string,
    key: string,
    requestHash: string,
  ): Promise<IdempotencyClaim> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.dataSource.transaction(async (manager) => {
          const now = new Date();
          const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);
          const repository = manager.getRepository(IdempotencyKey);
          const existing = await repository
            .createQueryBuilder('idempotencyKey')
            .setLock('pessimistic_write')
            .where('idempotencyKey.sender = :sender', { sender })
            .andWhere('idempotencyKey.key = :key', { key })
            .getOne();

          if (!existing) {
            const created = repository.create({
              sender,
              key,
              requestHash,
              expiresAt,
            });
            await repository.save(created);
            return { state: 'owner', id: created.id };
          }

          if (existing.expiresAt.getTime() <= now.getTime()) {
            existing.requestHash = requestHash;
            existing.accountId = null;
            existing.responseEncrypted = null;
            existing.createdAt = now;
            existing.expiresAt = expiresAt;
            await repository.save(existing);
            return { state: 'owner', id: existing.id };
          }

          if (existing.requestHash !== requestHash) {
            return { state: 'mismatch' };
          }
          if (!existing.accountId || !existing.responseEncrypted) {
            return { state: 'pending' };
          }
          return {
            state: 'replay',
            responseEncrypted: existing.responseEncrypted,
          };
        });
      } catch (error: unknown) {
        if (attempt < 2 && this.isUniqueViolation(error)) {
          continue;
        }
        throw error;
      }
    }

    throw new Error('Failed to claim idempotency key');
  }

  private async completeIdempotencyKey(
    id: string,
    response: AccountResponseDto,
  ): Promise<void> {
    const responseEncrypted = SecretEncryptionUtil.encrypt(
      JSON.stringify(response),
      this.kmsKeyProvider.getEncryptionKey(),
    );
    const result = await this.dataSource
      .getRepository(IdempotencyKey)
      .update({ id }, { accountId: response.accountId, responseEncrypted });
    if (!result.affected) {
      throw new Error(`Idempotency key reservation ${id} was not found`);
    }
  }

  private async releaseIdempotencyKey(id: string): Promise<void> {
    await this.dataSource.getRepository(IdempotencyKey).delete({ id });
  }

  private decryptIdempotentResponse(
    responseEncrypted: string,
  ): AccountResponseDto {
    const decrypted = SecretEncryptionUtil.decrypt(
      responseEncrypted,
      this.kmsKeyProvider.getEncryptionKey(),
    );
    const parsed = JSON.parse(decrypted) as Partial<AccountResponseDto>;
    if (
      !parsed ||
      typeof parsed.accountId !== 'string' ||
      typeof parsed.publicKey !== 'string'
    ) {
      throw new Error('Stored idempotent response is malformed');
    }
    return {
      ...parsed,
      expiresAt: new Date(String(parsed.expiresAt)),
      createdAt: new Date(String(parsed.createdAt)),
      ...(parsed.claimedAt
        ? { claimedAt: new Date(String(parsed.claimedAt)) }
        : {}),
    } as AccountResponseDto;
  }

  private isUniqueViolation(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }
    const candidate = error as {
      code?: unknown;
      driverError?: { code?: unknown };
    };
    return (
      candidate.code === '23505' || candidate.driverError?.code === '23505'
    );
  }

  public async findOne(
    id: string,
    user: AuthenticatedUser = DEFAULT_ADMIN_USER,
  ): Promise<AccountResponseDto> {
    // Soft-deleted accounts are excluded so GET /accounts/:id 404s for them,
    // matching findAll(). Verified for #698 (duplicate of the already-resolved
    // #637, fixed in PR #771).
    const where = this.buildReadWhere(id, user);
    const account = where
      ? await this.accountsRepository.findOne({ where })
      : null;

    if (!account) {
      throw new NotFoundException(`Account ${id} not found`);
    }

    return this.mapToResponseDto(account);
  }

  public async rotateClaimLink(
    id: string,
    user: AuthenticatedUser = DEFAULT_ADMIN_USER,
  ): Promise<ClaimLinkResponseDto> {
    const claimUrl = await this.dataSource.transaction(
      async (manager: EntityManager) => {
        const query = manager
          .createQueryBuilder(Account, 'account')
          .setLock('pessimistic_write')
          .where('account.id = :id', { id })
          .andWhere('account.deletedAt IS NULL');

        if (user.role !== JwtRole.ADMIN) {
          if (!user.sub) {
            return null;
          }
          query.andWhere('account.senderAddress = :senderAddress', {
            senderAddress: user.sub,
          });
        }

        const account = await query.getOne();
        if (!account) {
          return null;
        }

        if (
          account.status !== AccountStatus.PENDING_PAYMENT &&
          account.status !== AccountStatus.PENDING_CLAIM
        ) {
          throw new ConflictException({
            statusCode: 409,
            code: 'ACCOUNT_NOT_ROTATABLE',
            errorCode: 'ACCOUNT_NOT_ROTATABLE',
            message: `Claim link cannot be rotated while account is ${account.status}`,
          });
        }

        const claimToken = this.generateClaimToken(account.publicKey);
        await manager.update(Account, account.id, {
          claimTokenHash: this.hashClaimToken(claimToken),
        });

        return this.generateClaimUrl(claimToken);
      },
    );

    if (claimUrl === null) {
      throw new NotFoundException(`Account ${id} not found`);
    }

    return { claimUrl };
  }

  public async findEvents(
    id: string,
    user: AuthenticatedUser = DEFAULT_ADMIN_USER,
  ): Promise<AccountEvent[]> {
    const where = this.buildReadWhere(id, user);
    const account = where
      ? await this.accountsRepository.findOne({
          where,
          select: ['id'],
        })
      : null;

    if (!account) {
      throw new NotFoundException(`Account ${id} not found`);
    }

    return this.accountEventsProvider.findByAccountId(id);
  }

  public async findAll(
    {
      status,
      limit,
      offset,
    }: {
      status?: AccountStatus;
      limit: number;
      offset: number;
    },
    user: AuthenticatedUser = DEFAULT_ADMIN_USER,
  ): Promise<{ accounts: AccountResponseDto[]; total: number }> {
    const query = this.accountsRepository
      .createQueryBuilder('account')
      .where('account.deletedAt IS NULL');

    if (user.role !== JwtRole.ADMIN) {
      query.andWhere('account.senderAddress = :senderAddress', {
        senderAddress: user.sub ?? '',
      });
    }

    if (status) {
      query.andWhere('account.status = :status', { status });
    }

    query.skip(offset).take(Math.min(limit, 100));

    const [accounts, total] = await query.getManyAndCount();

    return {
      accounts: accounts.map((acc) => this.mapToResponseDto(acc)),
      total,
    };
  }

  private buildReadWhere(
    id: string,
    user: AuthenticatedUser,
  ): FindOptionsWhere<Account> | null {
    if (user.role === JwtRole.ADMIN) {
      return { id, deletedAt: IsNull() };
    }
    if (!user.sub) {
      return null;
    }
    return { id, deletedAt: IsNull(), senderAddress: user.sub };
  }

  private eventAssetCode(asset: string): string {
    const [code] = asset.split(':');
    return code === 'native' ? 'XLM' : code;
  }

  private hashClaimToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private generateClaimToken(publicKey: string): string {
    /**
     * generateClaimToken
     * ------------------
     * Purpose: Sign a short-lived JWT that encodes the public key and a
     * 'claim' type. The resulting token is handed to callers and is the
     * secret used to claim the ephemeral account.
     *
     * Security notes / contributor guidance:
     * - The token expiry (`app.claimTokenExpiry`) is protocol-sensitive.
     *   Changing expiry semantics requires coordination with clients.
     * - The JWT signing secret must be managed and rotated safely. Do not
     *   switch to a different signing mechanism without an explicit design
     *   and migration plan.
     */
    // const secret =
    //   this.configService.get<string>('app.jwtSecret') ?? 'fallback secret';
    const expiry =
      this.configService.get<number>('app.claimTokenExpiry') ?? 2592000;

    return this.jwtService.sign(
      { publicKey, type: 'claim' },
      { expiresIn: `${expiry}s`, jwtid: crypto.randomUUID() },
    );
  }

  private generateClaimUrl(token: string): string {
    // generateClaimUrl
    // ----------------
    // Purpose: Build the user-facing URL used to perform the claim flow.
    // Integration notes:
    // - `CLAIM_BASE_URL` is an environment-level integration point. External
    //   systems and email templates may rely on the shape of this URL.
    const baseUrl = this.configService.getOrThrow<string>('app.claimBaseUrl');
    return `${baseUrl}/c/${token}`;
  }

  private mapToResponseDto(account: Account): AccountResponseDto {
    return {
      accountId: account.id,
      publicKey: account.publicKey,
      // Mapping note: we intentionally never return raw tokens here.
      // When a token exists, we return a placeholder claim URL in list/endpoints
      // that shouldn't leak the real token. The single-response `create`
      // operation returns the real `claimUrl` containing the token.
      claimUrl: account.claimTokenHash ? this.generateClaimUrl('***') : null,
      amount: account.amount,
      asset: account.asset,
      status: account.status,
      expiresAt: account.expiresAt,
      createdAt: account.createdAt,
      claimedAt: account.claimedAt,
      destination: account.destinationAddress,
      metadata: account.metadata,
    };
  }
}
