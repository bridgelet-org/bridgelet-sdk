import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { getToken } from '@willsoto/nestjs-prometheus';
import { AccountsService } from './accounts.service.js';
import { Account } from './entities/account.entity.js';
import { StellarService } from '../stellar/stellar.service.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { AccountStatus } from './enums/account-status.enum.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { AccountLatencyMetricsProvider } from './providers/account-latency-metrics.provider.js';
import { KmsKeyProvider } from '../../common/crypto/kms-key.provider.js';
import { Registry, register } from 'prom-client';
import { AccountEventsProvider } from '../account-events/providers/account-events.provider.js';
import { AuthenticatedUser } from '../../common/guards/jwt-auth.guard.js';
import { JwtRole } from '../../common/guards/jwt-role.enum.js';

const VALID_KEY = 'G' + 'A'.repeat(55);
const VALID_KEY2 = 'G' + 'B'.repeat(55);
const ADMIN_USER: AuthenticatedUser = { role: JwtRole.ADMIN };
const SENDER_A: AuthenticatedUser = {
  role: JwtRole.SENDER,
  sub: VALID_KEY2,
};
const SENDER_B: AuthenticatedUser = {
  role: JwtRole.SENDER,
  sub: VALID_KEY,
};
// #811: contract ID of the instance deployed for one account
const DEPLOYED_CONTRACT_ID =
  'CBVSQFKKFONF6MPNQSZYEXGIHLFEFT3QLNNW2XTFE3PMADLSRDVBC552';

const mockRepo = {
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  createQueryBuilder: jest.fn(),
};

const mockStellarService = {
  generateKeypair: jest.fn(),
  createEphemeralAccount: jest.fn(),
};

const mockJwtService = {
  sign: jest.fn(
    (
      _payload: { publicKey: string; type: string },
      options?: { jwtid?: string },
    ) => `mock-jwt-token-${options?.jwtid ?? 'none'}`,
  ),
};

const mockDataSource = {
  transaction: jest.fn(),
};

const mockConfigService = {
  getOrThrow: jest.fn((key: string) => {
    const cfg: Record<string, string> = {
      'stellar.encryptionKey': 'a'.repeat(64),
      'stellar.contracts.ephemeralAccount': 'CONTRACT123',
      'stellar.contracts.sweepController': 'CONTRACT456',
      'app.claimBaseUrl': 'https://claim.bridgelet.io',
    };
    const v = cfg[key];
    if (!v) throw new Error(`Config key not found: ${key}`);
    return v;
  }),
  get: jest.fn((key: string) => {
    if (key === 'app.claimTokenExpiry') return 2592000;
    if (key === 'stellar.network') return 'testnet';
    if (key === 'stellar.supportedAssets') return [`USDC:${VALID_KEY2}`];
    return undefined;
  }),
};

const mockWebhooksService = {
  triggerEvent: jest.fn().mockResolvedValue(undefined),
};

const mockAccountEventsProvider = {
  record: jest.fn().mockResolvedValue(undefined),
  findByAccountId: jest.fn().mockResolvedValue([]),
};

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: 'uuid-1',
    publicKey: VALID_KEY,
    secretKeyEncrypted: 'enc',
    fundingSource: VALID_KEY2,
    senderAddress: null,
    amount: '100',
    asset: 'native',
    status: AccountStatus.PENDING_PAYMENT,
    claimTokenHash: 'hash',
    destinationAddress: null,
    expiresAt: new Date('2099-01-01'),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    claimedAt: null,
    expiredAt: null,
    metadata: null,
    ...overrides,
  } as Account;
}

describe('AccountsService', () => {
  let service: AccountsService;

  beforeEach(async () => {
    jest.clearAllMocks();

    // Default keypair mock
    mockStellarService.generateKeypair.mockReturnValue({
      publicKey: () => VALID_KEY,
      secret: () => 'STEST',
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AccountsService,
        { provide: getRepositoryToken(Account), useValue: mockRepo },
        { provide: StellarService, useValue: mockStellarService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: WebhooksService, useValue: mockWebhooksService },
        {
          provide: AccountEventsProvider,
          useValue: mockAccountEventsProvider,
        },
        AccountLatencyMetricsProvider,
        {
          provide: getToken('account_creation_total'),
          useValue: { inc: jest.fn() },
        },
        {
          provide: KmsKeyProvider,
          useValue: {
            getEncryptionKey: jest.fn().mockReturnValue('a'.repeat(64)),
          },
        },
        {
          provide: Registry,
          useValue: register,
        },
        {
          provide: getDataSourceToken(),
          useValue: mockDataSource,
        },
      ],
    }).compile();

    service = module.get<AccountsService>(AccountsService);
  });

  // ─── create ──────────────────────────────────────────────────────────────

  describe('create', () => {
    const dto: CreateAccountDto = {
      fundingSource: VALID_KEY2,
      amount: '100',
      asset: 'native',
      expiresIn: 3600,
    };

    function setupCreateSuccess() {
      const initializingAccount = makeAccount({
        status: AccountStatus.INITIALIZING,
      });
      const savedAccount = makeAccount({
        status: AccountStatus.PENDING_PAYMENT,
      });
      mockRepo.create.mockReturnValue(initializingAccount);
      mockRepo.save
        .mockResolvedValueOnce(initializingAccount) // first save with INITIALIZING
        .mockResolvedValueOnce(savedAccount); // second save with PENDING_PAYMENT
      mockStellarService.createEphemeralAccount.mockResolvedValue({
        txHash: 'txhash-abc',
        contractId: DEPLOYED_CONTRACT_ID,
      });
      return savedAccount;
    }

    it('returns an AccountResponseDto with publicKey and txHash on success', async () => {
      setupCreateSuccess();

      const result = await service.create(dto);

      expect(result.publicKey).toBe(VALID_KEY);
      expect(result.txHash).toBe('txhash-abc');
      expect(result.status).toBe(AccountStatus.PENDING_PAYMENT);
    });

    it('records senderAddress from the authenticated sender token subject', async () => {
      setupCreateSuccess();

      await service.create(dto, SENDER_A);

      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fundingSource: VALID_KEY2,
          senderAddress: VALID_KEY2,
        }),
      );
    });

    it('leaves senderAddress null for an admin token without a subject', async () => {
      setupCreateSuccess();

      await service.create(dto, ADMIN_USER);

      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ senderAddress: null }),
      );
    });

    it('rejects a sender whose fundingSource differs from the token subject', async () => {
      await expect(service.create(dto, SENDER_B)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockStellarService.generateKeypair).not.toHaveBeenCalled();
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('persists the contract ID returned by the deployment', async () => {
      setupCreateSuccess();

      await service.create(dto);

      expect(mockRepo.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ contractId: DEPLOYED_CONTRACT_ID }),
      );
    });

    it('does not read the shared ephemeral-account contract ID', async () => {
      setupCreateSuccess();

      await service.create(dto);

      const configKeys = mockConfigService.getOrThrow.mock.calls.map(
        (call) => call[0],
      );
      expect(configKeys).not.toContain('stellar.contracts.ephemeralAccount');
    });

    it('passes expiresIn to createEphemeralAccount for ledger conversion', async () => {
      setupCreateSuccess();

      await service.create(dto);

      expect(mockStellarService.createEphemeralAccount).toHaveBeenCalledWith(
        expect.objectContaining({ expiresIn: 3600 }),
      );
    });

    // ─── #991: issued assets ────────────────────────────────────────────────

    it('accepts an allowlisted issued asset and passes the ephemeral secret for the trustline', async () => {
      setupCreateSuccess();

      await service.create({
        ...dto,
        asset_code: 'USDC',
        asset_issuer: VALID_KEY2,
      });

      expect(mockStellarService.createEphemeralAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          asset: `USDC:${VALID_KEY2}`,
          ephemeralSecret: 'STEST',
        }),
      );
    });

    it('rejects an issued asset whose issuer is not allowlisted for the network', async () => {
      const unsupported = {
        ...dto,
        asset_code: 'USDC',
        asset_issuer: VALID_KEY,
      };

      await expect(service.create(unsupported)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockRepo.save).not.toHaveBeenCalled();
      expect(mockStellarService.createEphemeralAccount).not.toHaveBeenCalled();
    });

    it('rejects issued-asset amounts with more than 7 decimal places', async () => {
      const tooPrecise = {
        ...dto,
        amount: '100.12345678',
        asset_code: 'USDC',
        asset_issuer: VALID_KEY2,
      };

      await expect(service.create(tooPrecise)).rejects.toThrow(
        /at most 7 decimal places/,
      );
      expect(mockRepo.save).not.toHaveBeenCalled();
      expect(mockStellarService.createEphemeralAccount).not.toHaveBeenCalled();
    });

    it('triggers account.created webhook after success', async () => {
      setupCreateSuccess();

      await service.create(dto);

      expect(mockWebhooksService.triggerEvent).toHaveBeenCalledWith(
        'account.created',
        expect.objectContaining({ publicKey: VALID_KEY }),
      );
    });

    it('includes a claimUrl in the response', async () => {
      setupCreateSuccess();

      const result = await service.create(dto);

      expect(result.claimUrl).toContain('mock-jwt-token');
    });

    it('marks account as FAILED and re-throws when createEphemeralAccount fails', async () => {
      const saved = makeAccount({ status: AccountStatus.INITIALIZING });
      mockRepo.create.mockReturnValue(saved);
      mockRepo.save.mockResolvedValue(saved);
      mockStellarService.createEphemeralAccount.mockRejectedValue(
        new Error('Horizon error'),
      );

      await expect(service.create(dto)).rejects.toThrow('Horizon error');
      expect(saved.status).toBe(AccountStatus.FAILED);
      expect(mockRepo.save).toHaveBeenCalledTimes(2); // initial save + failed save
    });

    it('wraps non-Error exceptions thrown by createEphemeralAccount', async () => {
      const saved = makeAccount();
      mockRepo.create.mockReturnValue(saved);
      mockRepo.save.mockResolvedValue(saved);
      mockStellarService.createEphemeralAccount.mockRejectedValue(
        'raw string error',
      );

      await expect(service.create(dto)).rejects.toThrow('raw string error');
    });

    it('records created and contract_deployed events on success', async () => {
      setupCreateSuccess();

      await service.create(dto);

      const types = mockAccountEventsProvider.record.mock.calls.map(
        ([event]) => event.type,
      );
      expect(types).toEqual(['created', 'contract_deployed']);
      expect(mockAccountEventsProvider.record).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'contract_deployed',
          txHash: 'txhash-abc',
        }),
      );
    });

    it('records a failed event with a reason when creation fails', async () => {
      const saved = makeAccount({ status: AccountStatus.INITIALIZING });
      mockRepo.create.mockReturnValue(saved);
      mockRepo.save.mockResolvedValue(saved);
      mockStellarService.createEphemeralAccount.mockRejectedValue(
        new Error('Horizon error'),
      );

      await expect(service.create(dto)).rejects.toThrow('Horizon error');

      expect(mockAccountEventsProvider.record).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'failed',
          details: expect.objectContaining({ reason: 'Horizon error' }),
        }),
      );
    });
  });

  // ─── findOne ─────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('returns an AccountResponseDto for an existing account', async () => {
      mockRepo.findOne.mockResolvedValue(makeAccount());

      const result = await service.findOne('uuid-1');

      expect(result.accountId).toBe('uuid-1');
      expect(result.publicKey).toBe(VALID_KEY);
    });

    it('throws NotFoundException when account does not exist', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await expect(service.findOne('missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns null claimUrl when claimTokenHash is absent', async () => {
      mockRepo.findOne.mockResolvedValue(makeAccount({ claimTokenHash: null }));

      const result = await service.findOne('uuid-1');

      expect(result.claimUrl).toBeNull();
    });

    it('returns a masked claimUrl when claimTokenHash is present', async () => {
      mockRepo.findOne.mockResolvedValue(
        makeAccount({ claimTokenHash: 'abc' }),
      );

      const result = await service.findOne('uuid-1');

      expect(result.claimUrl).toContain('***');
    });

    it('scopes sender reads to their own accounts and returns 404 for another sender account', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await expect(service.findOne('uuid-b', SENDER_A)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockRepo.findOne).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: 'uuid-b',
          senderAddress: VALID_KEY2,
        }),
      });
    });

    it('returns own accounts to a sender', async () => {
      mockRepo.findOne.mockResolvedValue(
        makeAccount({ id: 'uuid-a', senderAddress: VALID_KEY2 }),
      );

      const result = await service.findOne('uuid-a', SENDER_A);

      expect(result.accountId).toBe('uuid-a');
      expect(mockRepo.findOne).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: 'uuid-a',
          senderAddress: VALID_KEY2,
        }),
      });
    });

    it('keeps legacy rows with null senderAddress readable by admins', async () => {
      mockRepo.findOne.mockResolvedValue(
        makeAccount({ id: 'legacy', senderAddress: null }),
      );

      const result = await service.findOne('legacy', ADMIN_USER);

      expect(result.accountId).toBe('legacy');
      const call = mockRepo.findOne.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(call.where).not.toHaveProperty('senderAddress');
    });
  });

  // ─── findAll ─────────────────────────────────────────────────────────────

  describe('findEvents', () => {
    it('returns events for a live account', async () => {
      const events = [{ id: 'event-1', type: 'created' }];
      mockRepo.findOne.mockResolvedValue(makeAccount());
      mockAccountEventsProvider.findByAccountId.mockResolvedValue(events);

      const result = await service.findEvents('uuid-1');

      expect(mockAccountEventsProvider.findByAccountId).toHaveBeenCalledWith(
        'uuid-1',
      );
      expect(result).toBe(events);
    });

    it('throws NotFoundException for an unknown or soft-deleted account', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await expect(service.findEvents('missing-id')).rejects.toThrow(
        NotFoundException,
      );
      expect(mockAccountEventsProvider.findByAccountId).not.toHaveBeenCalled();
    });

    it('returns 404 for events of another sender account', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await expect(service.findEvents('uuid-b', SENDER_A)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockRepo.findOne).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: 'uuid-b',
          senderAddress: VALID_KEY2,
        }),
        select: ['id'],
      });
      expect(mockAccountEventsProvider.findByAccountId).not.toHaveBeenCalled();
    });
  });

  describe('rotateClaimLink', () => {
    function setupRotation(account: Account | null) {
      const queryBuilder = {
        setLock: jest.fn(),
        where: jest.fn(),
        andWhere: jest.fn(),
        getOne: jest.fn().mockResolvedValue(account),
      };
      queryBuilder.setLock.mockReturnValue(queryBuilder);
      queryBuilder.where.mockReturnValue(queryBuilder);
      queryBuilder.andWhere.mockReturnValue(queryBuilder);

      const manager = {
        createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
        update: jest.fn().mockResolvedValue(undefined),
      };

      mockDataSource.transaction.mockImplementation(
        async (callback: (m: typeof manager) => Promise<unknown>) =>
          callback(manager),
      );

      return { queryBuilder, manager };
    }

    function hashOf(token: string): string {
      return crypto.createHash('sha256').update(token).digest('hex');
    }

    it('issues a fresh link to the owner and replaces the stored hash under a row lock', async () => {
      const originalHash = 'a'.repeat(64);
      const account = makeAccount({
        id: 'uuid-owned',
        senderAddress: VALID_KEY2,
        claimTokenHash: originalHash,
      });
      const { queryBuilder, manager } = setupRotation(account);

      const result = await service.rotateClaimLink('uuid-owned', SENDER_A);

      expect(queryBuilder.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(queryBuilder.where).toHaveBeenCalledWith('account.id = :id', {
        id: 'uuid-owned',
      });
      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'account.deletedAt IS NULL',
      );
      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'account.senderAddress = :senderAddress',
        { senderAddress: VALID_KEY2 },
      );

      const token = result.claimUrl.split('/c/')[1];
      const storedHash = manager.update.mock.calls[0][2]?.claimTokenHash;
      expect(manager.update).toHaveBeenCalledWith(Account, 'uuid-owned', {
        claimTokenHash: hashOf(token),
      });
      expect(storedHash).not.toBe(originalHash);
      expect(mockJwtService.sign).toHaveBeenCalledWith(
        { publicKey: VALID_KEY, type: 'claim' },
        { expiresIn: '2592000s', jwtid: expect.any(String) },
      );
    });

    it('allows rotation for pending_claim accounts', async () => {
      const account = makeAccount({
        id: 'uuid-claimable',
        senderAddress: VALID_KEY2,
        status: AccountStatus.PENDING_CLAIM,
      });
      const { manager } = setupRotation(account);

      const result = await service.rotateClaimLink('uuid-claimable', SENDER_A);

      expect(result.claimUrl).toContain('https://claim.bridgelet.io/c/');
      expect(manager.update).toHaveBeenCalledTimes(1);
    });

    it('keeps only the most recent link working across consecutive rotations', async () => {
      const account = makeAccount({
        id: 'uuid-twice',
        senderAddress: VALID_KEY2,
        claimTokenHash: 'old-hash',
      });
      const { manager } = setupRotation(account);

      const first = await service.rotateClaimLink('uuid-twice', SENDER_A);
      const second = await service.rotateClaimLink('uuid-twice', SENDER_A);

      const firstToken = first.claimUrl.split('/c/')[1];
      const secondToken = second.claimUrl.split('/c/')[1];
      const firstHash = manager.update.mock.calls[0][2]?.claimTokenHash;
      const secondHash = manager.update.mock.calls[1][2]?.claimTokenHash;

      expect(firstToken).not.toBe(secondToken);
      expect(firstHash).toBe(hashOf(firstToken));
      expect(secondHash).toBe(hashOf(secondToken));
      expect(secondHash).not.toBe(firstHash);
    });

    it.each([
      AccountStatus.INITIALIZING,
      AccountStatus.CLAIMING,
      AccountStatus.PARTIAL_SWEEP,
      AccountStatus.CLAIMED,
      AccountStatus.EXPIRED,
      AccountStatus.FAILED,
    ])('refuses rotation while account is %s', async (status) => {
      const account = makeAccount({
        id: 'uuid-not-rotatable',
        senderAddress: VALID_KEY2,
        status,
        claimTokenHash: 'unchanged-hash',
      });
      const { manager } = setupRotation(account);

      const error = await service
        .rotateClaimLink('uuid-not-rotatable', SENDER_A)
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getStatus()).toBe(409);
      expect((error as ConflictException).getResponse()).toEqual(
        expect.objectContaining({
          code: 'ACCOUNT_NOT_ROTATABLE',
          errorCode: 'ACCOUNT_NOT_ROTATABLE',
        }),
      );
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown or foreign account without updating it', async () => {
      const { queryBuilder, manager } = setupRotation(null);

      await expect(
        service.rotateClaimLink('uuid-missing', SENDER_A),
      ).rejects.toThrow(NotFoundException);

      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'account.senderAddress = :senderAddress',
        { senderAddress: VALID_KEY2 },
      );
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('returns 404 for a sender token without a subject', async () => {
      const { queryBuilder, manager } = setupRotation(
        makeAccount({ id: 'uuid-owned', senderAddress: VALID_KEY2 }),
      );

      await expect(
        service.rotateClaimLink('uuid-owned', { role: JwtRole.SENDER }),
      ).rejects.toThrow(NotFoundException);

      expect(queryBuilder.getOne).not.toHaveBeenCalled();
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('lets admins rotate legacy accounts without sender scoping', async () => {
      const account = makeAccount({
        id: 'legacy',
        senderAddress: null,
      });
      const { queryBuilder, manager } = setupRotation(account);

      const result = await service.rotateClaimLink('legacy', ADMIN_USER);

      expect(result.claimUrl).toContain('/c/');
      expect(queryBuilder.andWhere).not.toHaveBeenCalledWith(
        'account.senderAddress = :senderAddress',
        expect.anything(),
      );
      expect(manager.update).toHaveBeenCalledTimes(1);
    });

    it('does not log the claim token or claim URL', async () => {
      const account = makeAccount({
        id: 'uuid-log-check',
        senderAddress: VALID_KEY2,
      });
      setupRotation(account);
      const logSpies = (
        ['log', 'warn', 'error', 'debug', 'verbose'] as const
      ).map((method) =>
        jest
          .spyOn(Logger.prototype, method)
          .mockImplementation(() => undefined),
      );

      try {
        const result = await service.rotateClaimLink(
          'uuid-log-check',
          SENDER_A,
        );
        const token = result.claimUrl.split('/c/')[1];
        const lines = logSpies.flatMap((spy) =>
          spy.mock.calls.map((args) =>
            args.map((arg) => JSON.stringify(arg) ?? String(arg)).join(' '),
          ),
        );

        expect(lines.some((line) => line.includes(token))).toBe(false);
        expect(lines.some((line) => line.includes(result.claimUrl))).toBe(
          false,
        );
      } finally {
        logSpies.forEach((spy) => spy.mockRestore());
      }
    });
  });

  describe('findAll', () => {
    function makeQueryBuilder(accounts: Account[], total: number) {
      const qb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([accounts, total]),
      };
      return qb;
    }

    it('returns accounts and total', async () => {
      const accounts = [makeAccount()];
      mockRepo.createQueryBuilder.mockReturnValue(
        makeQueryBuilder(accounts, 1),
      );
      const result = await service.findAll({ limit: 50, offset: 0 });
      expect(result.total).toBe(1);
      expect(result.accounts).toHaveLength(1);
    });
    it('excludes soft-deleted accounts by default', async () => {
      const qb = makeQueryBuilder([], 0);
      mockRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAll({ limit: 50, offset: 0 });
      expect(qb.where).toHaveBeenCalledWith('account.deletedAt IS NULL');
    });
    it('applies status filter when provided', async () => {
      const qb = makeQueryBuilder([], 0);
      mockRepo.createQueryBuilder.mockReturnValue(qb);

      await service.findAll({
        status: AccountStatus.PENDING_PAYMENT,
        limit: 10,
        offset: 0,
      });

      expect(qb.andWhere).toHaveBeenCalledWith(
        'account.status = :status',
        expect.objectContaining({ status: AccountStatus.PENDING_PAYMENT }),
      );
    });

    it('caps limit at 100', async () => {
      const qb = makeQueryBuilder([], 0);
      mockRepo.createQueryBuilder.mockReturnValue(qb);

      await service.findAll({ limit: 999, offset: 0 });

      expect(qb.take).toHaveBeenCalledWith(100);
    });

    it('returns empty list when no accounts match', async () => {
      mockRepo.createQueryBuilder.mockReturnValue(makeQueryBuilder([], 0));

      const result = await service.findAll({ limit: 50, offset: 0 });

      expect(result.total).toBe(0);
      expect(result.accounts).toHaveLength(0);
    });

    it('filters sender listings to their own accounts and preserves total', async () => {
      const owned = makeAccount({ senderAddress: VALID_KEY2 });
      const qb = makeQueryBuilder([owned], 1);
      mockRepo.createQueryBuilder.mockReturnValue(qb);

      const result = await service.findAll({ limit: 50, offset: 0 }, SENDER_A);

      expect(qb.andWhere).toHaveBeenCalledWith(
        'account.senderAddress = :senderAddress',
        { senderAddress: VALID_KEY2 },
      );
      expect(result.accounts).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('does not apply a sender filter for admin listings', async () => {
      const qb = makeQueryBuilder([], 0);
      mockRepo.createQueryBuilder.mockReturnValue(qb);

      await service.findAll({ limit: 50, offset: 0 }, ADMIN_USER);

      expect(qb.andWhere).not.toHaveBeenCalledWith(
        'account.senderAddress = :senderAddress',
        expect.anything(),
      );
    });
  });
});
