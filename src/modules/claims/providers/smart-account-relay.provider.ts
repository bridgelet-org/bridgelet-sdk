import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter } from 'prom-client';
import * as crypto from 'crypto';
import * as StellarSdk from '@stellar/stellar-sdk';
import { DataSource, MoreThanOrEqual, Repository } from 'typeorm';
import { ThrottlerException } from '@nestjs/throttler';
import {
  getSmartAccountSponsorshipConfig,
  SmartAccountSponsorshipConfig,
} from '../../../config/sponsorship.util.js';
import { TokenVerificationProvider } from './token-verification.provider.js';
import { SmartAccountRelayRateLimiter } from './smart-account-relay-rate-limiter.js';
import {
  InvalidSmartAccountDeploymentError,
  SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS,
  validateSmartAccountDeployment,
  validateSmartAccountDeploymentFunction,
} from './smart-account-deployment.validator.js';
import { ClaimSponsorship } from '../entities/claim-sponsorship.entity.js';
import { SmartAccountRelayResponseDto } from '../dto/smart-account-relay-response.dto.js';

export const SMART_ACCOUNT_RELAY_INVALID_TRANSACTION_MESSAGE =
  'Transaction is not an allowed smart-account deployment';
export const SMART_ACCOUNT_RELAY_LOCK_KEY = 1_294_001;
const RELAYER_TIMEOUT_MS = 30_000;
const TX_HASH_PATTERN = /^[0-9a-f]{64}$/i;
const SAFE_STATUS_PATTERN = /^[a-z0-9 _-]{1,32}$/i;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,255}$/;

class SponsorshipAlreadyUsedError extends Error {}
class SponsorshipDailyLimitError extends Error {}
class RelayerSubmissionError extends Error {
  constructor(readonly failureCode: string) {
    super('Relayer submission failed');
  }
}

interface RelayerSubmissionResult {
  txHash?: string;
  transactionId?: string;
  status?: string;
}

interface RelayerPayload {
  success?: unknown;
  data?: unknown;
  code?: unknown;
  errorCode?: unknown;
  error?: unknown;
  hash?: unknown;
  id?: unknown;
  status?: unknown;
}

interface DeploymentSubmission {
  transactionXdr?: string;
  func?: string;
  auth?: string[];
}

@Injectable()
export class SmartAccountRelayProvider {
  private readonly logger = new Logger(SmartAccountRelayProvider.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly tokenVerificationProvider: TokenVerificationProvider,
    private readonly rateLimiter: SmartAccountRelayRateLimiter,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(ClaimSponsorship)
    private readonly sponsorshipRepository: Repository<ClaimSponsorship>,
    @InjectMetric('smart_account_relay_requests_total')
    private readonly requestsCounter: Counter<string>,
    @InjectMetric('smart_account_relay_rejections_total')
    private readonly rejectionsCounter: Counter<string>,
    @InjectMetric('smart_account_relay_spend_stroops_total')
    private readonly spendCounter: Counter<string>,
  ) {}

  async relaySmartAccountDeployment(
    claimToken: string,
    transactionXdr: string | undefined,
    ip?: string | null,
    kitFunc?: string,
    kitAuth?: string[],
  ): Promise<SmartAccountRelayResponseDto> {
    const config = getSmartAccountSponsorshipConfig(this.configService);
    if (!config) {
      throw new NotFoundException('Not Found');
    }

    this.requestsCounter.inc();

    let accountId: string;
    try {
      const verified =
        await this.tokenVerificationProvider.verifyClaimToken(claimToken);
      accountId = verified.accountId;
    } catch (error) {
      this.rejectionsCounter.inc({ reason: 'invalid_claim' });
      throw error;
    }

    if (!this.rateLimiter.consume(accountId)) {
      this.rejectionsCounter.inc({ reason: 'rate_limited' });
      throw new ThrottlerException();
    }

    let estimatedFeeStroops: bigint;
    let submission: DeploymentSubmission;
    try {
      const hasTransaction = transactionXdr !== undefined;
      const hasFunction = kitFunc !== undefined || kitAuth !== undefined;
      if (hasTransaction === hasFunction) {
        throw new InvalidSmartAccountDeploymentError();
      }
      if (hasTransaction) {
        const validated = validateSmartAccountDeployment(
          transactionXdr,
          config.smartAccountWasmHash,
          this.getNetworkPassphrase(),
        );
        estimatedFeeStroops = validated.estimatedFeeStroops;
        submission = { transactionXdr };
      } else {
        if (kitFunc === undefined || !kitAuth) {
          throw new InvalidSmartAccountDeploymentError();
        }
        const validated = validateSmartAccountDeploymentFunction(
          { func: kitFunc, auth: kitAuth },
          config.smartAccountWasmHash,
        );
        estimatedFeeStroops = validated.estimatedFeeStroops;
        submission = { func: kitFunc, auth: kitAuth };
      }
    } catch (error) {
      if (error instanceof InvalidSmartAccountDeploymentError) {
        this.rejectionsCounter.inc({ reason: 'invalid_transaction' });
        throw new BadRequestException(
          SMART_ACCOUNT_RELAY_INVALID_TRANSACTION_MESSAGE,
        );
      }
      throw error;
    }

    const ipHash = ip
      ? crypto.createHash('sha256').update(ip).digest('hex')
      : null;

    let sponsorship: ClaimSponsorship;
    try {
      sponsorship = await this.dataSource.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock($1)', [
          SMART_ACCOUNT_RELAY_LOCK_KEY,
        ]);

        const existing = await manager.findOne(ClaimSponsorship, {
          where: { accountId },
        });
        if (existing) {
          throw new SponsorshipAlreadyUsedError();
        }

        const dayStart = new Date();
        dayStart.setUTCHours(0, 0, 0, 0);
        const usedToday = await manager.count(ClaimSponsorship, {
          where: { createdAt: MoreThanOrEqual(dayStart) },
        });
        if (usedToday >= config.dailyLimit) {
          throw new SponsorshipDailyLimitError();
        }

        const reservation = manager.create(ClaimSponsorship, {
          accountId,
          status: 'pending',
          estimatedFeeStroops: estimatedFeeStroops.toString(),
          transactionHash: null,
          relayerTransactionId: null,
          ipHash,
          failureCode: null,
        });
        return manager.save(reservation);
      });
    } catch (error) {
      if (
        error instanceof SponsorshipAlreadyUsedError ||
        isUniqueViolation(error)
      ) {
        this.rejectionsCounter.inc({ reason: 'already_sponsored' });
        throw new ConflictException({
          statusCode: HttpStatus.CONFLICT,
          error: 'SPONSORSHIP_ALREADY_USED',
          code: 'SPONSORSHIP_ALREADY_USED',
          message: 'Sponsorship has already been used for this claim',
        });
      }
      if (error instanceof SponsorshipDailyLimitError) {
        this.rejectionsCounter.inc({ reason: 'daily_limit' });
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'SPONSORSHIP_DAILY_LIMIT_REACHED',
            code: 'SPONSORSHIP_DAILY_LIMIT_REACHED',
            message: 'Daily sponsorship limit reached',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw error;
    }

    let relayerResult: RelayerSubmissionResult;
    try {
      relayerResult = await this.submitToRelayer(config, submission);
    } catch (error) {
      const failureCode =
        error instanceof RelayerSubmissionError
          ? error.failureCode
          : 'RELAYER_ERROR';
      await this.safeUpdateSponsorship(sponsorship.id, {
        status: 'failed',
        failureCode,
      });
      this.rejectionsCounter.inc({ reason: 'relayer_failed' });
      throw new BadGatewayException('Sponsorship relay failed');
    }

    await this.safeUpdateSponsorship(sponsorship.id, {
      status: 'submitted',
      transactionHash: relayerResult.txHash ?? null,
      relayerTransactionId: relayerResult.transactionId ?? null,
      failureCode: null,
    });

    this.spendCounter.inc(Number(estimatedFeeStroops));

    const response: SmartAccountRelayResponseDto = { success: true };
    if (relayerResult.txHash) response.txHash = relayerResult.txHash;
    if (relayerResult.transactionId) {
      response.transactionId = relayerResult.transactionId;
    }
    if (relayerResult.status) response.status = relayerResult.status;
    return response;
  }

  private async submitToRelayer(
    config: SmartAccountSponsorshipConfig,
    submission: DeploymentSubmission,
  ): Promise<RelayerSubmissionResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), RELAYER_TIMEOUT_MS);
    let response: Response;
    const body =
      submission.transactionXdr !== undefined
        ? {
            transaction_xdr: submission.transactionXdr.trim(),
            fee_bump: true,
            max_fee: Number(SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS),
          }
        : {
            func: submission.func,
            auth: submission.auth,
          };

    try {
      response = await fetch(config.relayerUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.relayerApiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      const failureCode =
        error instanceof Error && error.name === 'AbortError'
          ? 'TIMEOUT'
          : 'NETWORK_ERROR';
      this.logger.warn(
        `Smart-account relayer request failed: code=${failureCode}`,
      );
      clearTimeout(timeout);
      throw new RelayerSubmissionError(failureCode);
    }

    let payload: RelayerPayload | null = null;
    try {
      const parsed: unknown = await response.json();
      payload = isRecord(parsed) ? parsed : null;
    } catch {
      payload = null;
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok || !payload || payload.success !== true) {
      // Only the HTTP status is safe to retain/log: relayer response bodies
      // may echo request details or credentials and are never persisted.
      const failureCode = `RELAYER_REJECTED_${response.status}`;
      this.logger.warn(
        `Smart-account relayer rejected submission: status=${response.status} code=${failureCode}`,
      );
      throw new RelayerSubmissionError(failureCode);
    }

    const data = isRecord(payload.data) ? (payload.data as RelayerPayload) : {};
    const rawHash =
      typeof data.hash === 'string'
        ? data.hash
        : typeof payload.hash === 'string'
          ? payload.hash
          : undefined;
    const rawId =
      typeof data.id === 'string'
        ? data.id
        : typeof payload.id === 'string'
          ? payload.id
          : undefined;
    const rawStatus =
      typeof data.status === 'string'
        ? data.status
        : typeof payload.status === 'string'
          ? payload.status
          : undefined;

    return {
      txHash:
        rawHash && TX_HASH_PATTERN.test(rawHash)
          ? rawHash.toLowerCase()
          : undefined,
      transactionId: rawId && SAFE_ID_PATTERN.test(rawId) ? rawId : undefined,
      status:
        rawStatus && SAFE_STATUS_PATTERN.test(rawStatus)
          ? rawStatus
          : undefined,
    };
  }

  private async safeUpdateSponsorship(
    id: string,
    patch: Partial<ClaimSponsorship>,
  ): Promise<void> {
    try {
      await this.sponsorshipRepository.update(id, patch);
    } catch {
      this.logger.error('Failed to persist claim sponsorship status');
    }
  }

  private getNetworkPassphrase(): string {
    return this.configService.get<string>('stellar.network') === 'mainnet'
      ? StellarSdk.Networks.PUBLIC
      : StellarSdk.Networks.TESTNET;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniqueViolation(error: unknown): boolean {
  if (!isRecord(error)) return false;
  if (error.code === '23505') return true;
  return isRecord(error.driverError) && error.driverError.code === '23505';
}
