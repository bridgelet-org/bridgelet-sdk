import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { getToken } from '@willsoto/nestjs-prometheus';
import { Registry, register } from 'prom-client';
import * as crypto from 'crypto';
import { AccountsService } from './accounts.service.js';
import { Account } from './entities/account.entity.js';
import { IdempotencyKey } from './entities/idempotency-key.entity.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { AccountLatencyMetricsProvider } from './providers/account-latency-metrics.provider.js';
import { StellarService } from '../stellar/stellar.service.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { AccountEventsProvider } from '../account-events/providers/account-events.provider.js';
import { KmsKeyProvider } from '../../common/crypto/kms-key.provider.js';
import { JwtRole } from '../../common/guards/jwt-role.enum.js';
import type { AuthenticatedUser } from '../../common/guards/jwt-auth.guard.js';

const SENDER_A = 'G' + 'A'.repeat(55);
const SENDER_B = 'G' + 'B'.repeat(55);
const RECOVERY = 'G' + 'C'.repeat(55);
const DEPLOYED_CONTRACT_ID =
  'CBVSQFKKFONF6MPNQSZYEXGIHLFEFT3QLNNW2XTFE3PMADLSRDVBC552';

const USER_A: AuthenticatedUser = { role: JwtRole.SENDER, sub: SENDER_A };
const USER_B: AuthenticatedUser = { role: JwtRole.SENDER, sub: SENDER_B };

const DTO_A: CreateAccountDto = {
  fundingSource: SENDER_A,
  recovery_address: RECOVERY,
  amount: '100',
  asset_code: 'XLM',
  expiresIn: 3600,
  metadata: { integration_id: 'test' },
};
const DTO_B: CreateAccountDto = {
  ...DTO_A,
  fundingSource: SENDER_B,
};

class InMemoryIdempotencyStore {
  readonly rows = new Map<string, IdempotencyKey>();
  private queue: Promise<unknown> = Promise.resolve();

  transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    const run = this.queue.then(() => work({ getRepository: () => this.repo }));
    this.queue = run.catch(() => undefined);
    return run;
  }

  getRepository(): unknown {
    return this.repo;
  }

  readonly repo = {
    createQueryBuilder: () => {
      let sender = '';
      let key = '';
      const builder = {
        setLock: () => builder,
        where: (_sql: string, params: { sender: string }) => {
          sender = params.sender;
          return builder;
        },
        andWhere: (_sql: string, params: { key: string }) => {
          key = params.key;
          return builder;
        },
        getOne: () =>
          Promise.resolve(this.rows.get(`${sender}:${key}`) ?? null),
      };
      return builder;
    },
    create: (input: Partial<IdempotencyKey>) => ({
      id: input.id ?? crypto.randomUUID(),
      createdAt: new Date(),
      accountId: null,
      responseEncrypted: null,
      ...input,
    }),
    save: (row: IdempotencyKey) => {
      this.rows.set(`${row.sender}:${row.key}`, row);
      return Promise.resolve(row);
    },
    update: (criteria: { id: string }, partial: Partial<IdempotencyKey>) => {
      const row = [...this.rows.values()].find(
        (candidate) => candidate.id === criteria.id,
      );
      if (!row) return Promise.resolve({ affected: 0 });
      Object.assign(row, partial);
      return Promise.resolve({ affected: 1 });
    },
    delete: (criteria: { id: string }) => {
      const entry = [...this.rows.entries()].find(
        ([, row]) => row.id === criteria.id,
      );
      if (!entry) return Promise.resolve({ affected: 0 });
      this.rows.delete(entry[0]);
      return Promise.resolve({ affected: 1 });
    },
  };
}

describe('AccountsService idempotency', () => {
  let service: AccountsService;
  let store: InMemoryIdempotencyStore;

  const accountsRepository = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const stellarService = {
    generateKeypair: jest.fn(),
    createEphemeralAccount: jest.fn(),
  };
  const configService = {
    getOrThrow: jest.fn((key: string) => {
      const cfg: Record<string, string> = {
        'stellar.contracts.sweepController': 'CONTRACT456',
        'app.claimBaseUrl': 'https://claim.bridgelet.io',
      };
      const value = cfg[key];
      if (!value) throw new Error(`Config key not found: ${key}`);
      return value;
    }),
    get: jest.fn((key: string) => {
      if (key === 'app.claimTokenExpiry') return 2592000;
      if (key === 'stellar.network') return 'testnet';
      if (key === 'stellar.supportedAssets') return [];
      return undefined;
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    store = new InMemoryIdempotencyStore();

    let accountSequence = 0;
    stellarService.generateKeypair.mockImplementation(() => ({
      publicKey: () => `G${String(++accountSequence).padStart(55, 'A')}`,
      secret: () => 'STEST',
    }));
    stellarService.createEphemeralAccount.mockResolvedValue({
      txHash: 'txhash-abc',
      contractId: DEPLOYED_CONTRACT_ID,
    });
    accountsRepository.create.mockImplementation((input: Partial<Account>) => ({
      id: `account-${++accountSequence}`,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      ...input,
    }));
    accountsRepository.save.mockImplementation((account: Account) =>
      Promise.resolve(account),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AccountsService,
        {
          provide: getRepositoryToken(Account),
          useValue: accountsRepository,
        },
        { provide: StellarService, useValue: stellarService },
        { provide: JwtService, useValue: { sign: () => 'claim-token' } },
        { provide: ConfigService, useValue: configService },
        {
          provide: WebhooksService,
          useValue: { triggerEvent: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: AccountEventsProvider,
          useValue: { record: jest.fn().mockResolvedValue(undefined) },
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
        { provide: Registry, useValue: register },
        { provide: getDataSourceToken(), useValue: store },
      ],
    }).compile();

    service = module.get<AccountsService>(AccountsService);
  });

  it('replays the original response for the same sender, key and body', async () => {
    const first = await service.create(DTO_A, USER_A, 'retry-1');
    const second = await service.create(DTO_A, USER_A, 'retry-1');

    expect(second).toEqual(first);
    expect(second.claimUrl).toBe(first.claimUrl);
    expect(stellarService.createEphemeralAccount).toHaveBeenCalledTimes(1);
  });

  it('returns 422 IDEMPOTENCY_KEY_REUSED for the same key with a different body', async () => {
    await service.create(DTO_A, USER_A, 'retry-1');

    await expect(
      service.create({ ...DTO_A, amount: '101' }, USER_A, 'retry-1'),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
  });

  it('returns 409 while the original request is still in progress', async () => {
    let resolveStellar: (value: {
      txHash: string;
      contractId: string;
    }) => void = () => undefined;
    stellarService.createEphemeralAccount.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStellar = resolve;
      }),
    );

    const first = service.create(DTO_A, USER_A, 'retry-pending');
    await new Promise((resolve) => setImmediate(resolve));

    await expect(
      service.create(DTO_A, USER_A, 'retry-pending'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS' },
    });

    resolveStellar({
      txHash: 'txhash-abc',
      contractId: DEPLOYED_CONTRACT_ID,
    });
    await first;
  });

  it('scopes keys independently per sender', async () => {
    const responseA = await service.create(DTO_A, USER_A, 'shared-key');
    const responseB = await service.create(DTO_B, USER_B, 'shared-key');

    expect(responseB.accountId).not.toBe(responseA.accountId);
    expect(stellarService.createEphemeralAccount).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid header with 400', async () => {
    await expect(
      service.create(DTO_A, USER_A, 'bad key'),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'INVALID_IDEMPOTENCY_KEY' },
    });
    expect(stellarService.createEphemeralAccount).not.toHaveBeenCalled();
  });

  it('releases the key reservation when account creation fails', async () => {
    stellarService.createEphemeralAccount.mockRejectedValueOnce(
      new Error('stellar unavailable'),
    );

    await expect(
      service.create(DTO_A, USER_A, 'retry-after-failure'),
    ).rejects.toThrow('stellar unavailable');
    expect(store.rows.size).toBe(0);

    await expect(
      service.create(DTO_A, USER_A, 'retry-after-failure'),
    ).resolves.toMatchObject({ accountId: expect.any(String) });
  });

  it('allows reuse after the 24 hour window has expired', async () => {
    await service.create(DTO_A, USER_A, 'expired-key');
    const row = store.rows.get(`${SENDER_A}:expired-key`);
    if (!row) throw new Error('Expected stored idempotency row');
    row.expiresAt = new Date(Date.now() - 1);

    const response = await service.create(
      { ...DTO_A, amount: '101' },
      USER_A,
      'expired-key',
    );

    expect(response).toMatchObject({ amount: '101' });
    expect(stellarService.createEphemeralAccount).toHaveBeenCalledTimes(2);
    expect(store.rows.get(`${SENDER_A}:expired-key`)?.accountId).toBe(
      response.accountId,
    );
  });
});
