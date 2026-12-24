/**
 * Issue #1299 e2e regressions: POST /accounts idempotency keys.
 *
 * Boots the full AppModule against embedded PostgreSQL and drives the real
 * controller, service, TypeORM unique index and cleanup wiring over supertest.
 */

import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Server as HttpServer } from 'http';
import { mkdtemp, rm } from 'fs/promises';
import EmbeddedPostgres from 'embedded-postgres';

import { AppModule } from '../src/app.module.js';
import { Account } from '../src/modules/accounts/entities/account.entity.js';
import { IdempotencyKey } from '../src/modules/accounts/entities/idempotency-key.entity.js';
import { CreateAccountDto } from '../src/modules/accounts/dto/create-account.dto.js';
import { SweepsService } from '../src/modules/sweeps/sweeps.service.js';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service.js';
import { SchedulerService } from '../src/modules/scheduler/scheduler.service.js';
import { PaymentMonitorService } from '../src/modules/payment-monitor/payment-monitor.service.js';
import { StellarService } from '../src/modules/stellar/stellar.service.js';

const JWT_SECRET = 'e2e-idempotency-jwt-secret';
const SENDER_A = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const SENDER_B = 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI';
const RECOVERY = 'GZYX9876VWUT5432SRQP1098NOML7654KJIH3210FEDC9876BAZYXWVU';
const DEPLOYED_CONTRACT_ID =
  'CBVSQFKKFONF6MPNQSZYEXGIHLFEFT3QLNNW2XTFE3PMADLSRDVBC552';
const TX_HASH = 'a'.repeat(64);

const stellarMock = {
  generateKeypair: jest.fn(),
  createEphemeralAccount: jest.fn(),
};

function payloadFor(
  sender: string,
  overrides: Partial<CreateAccountDto> = {},
): Partial<CreateAccountDto> {
  return {
    fundingSource: sender,
    recovery_address: RECOVERY,
    amount: '100',
    expiresIn: 3600,
    metadata: { integration_id: 'idempotency-e2e' },
    ...overrides,
  };
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address == null || typeof address === 'string') {
        reject(new Error('Port not allocated'));
        return;
      }
      const port = address.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

describe('POST /accounts idempotency (e2e) [issue #1299]', () => {
  const originalEnv = { ...process.env };
  let pg: EmbeddedPostgres | null = null;
  let pgDataDir: string | null = null;
  let app: INestApplication | null = null;
  let ds: DataSource | null = null;
  let keypairSequence = 0;

  const getHttpServer = (): HttpServer => {
    if (!app) throw new Error('Application not initialized');
    return app.getHttpServer() as HttpServer;
  };

  function senderAuth(address: string): string {
    const token = jwt.sign(
      { type: 'api', role: 'sender', sub: address },
      JWT_SECRET,
      { expiresIn: '1h' },
    );
    return `Bearer ${token}`;
  }

  function postAccount(
    auth: string,
    payload: Partial<CreateAccountDto>,
    idempotencyKey?: string,
  ) {
    const req = request(getHttpServer())
      .post('/accounts')
      .set('Authorization', auth);
    if (idempotencyKey !== undefined) {
      req.set('Idempotency-Key', idempotencyKey);
    }
    return req.send(payload);
  }

  async function accountCount(): Promise<number> {
    if (!ds) throw new Error('DataSource not ready');
    return ds.getRepository(Account).count();
  }

  async function idempotencyRows(): Promise<IdempotencyKey[]> {
    if (!ds) throw new Error('DataSource not ready');
    return ds.getRepository(IdempotencyKey).find();
  }

  beforeAll(async () => {
    const port = await getFreePort();
    pgDataDir = await mkdtemp(path.join(os.tmpdir(), 'bridgelet-idem-e2e-'));
    pg = new EmbeddedPostgres({
      databaseDir: pgDataDir,
      port,
      user: 'postgres',
      password: 'postgres',
      persistent: false,
      onLog: () => undefined,
      onError: () => undefined,
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('bridgelet_idem_e2e');

    process.env.DATABASE_HOST = '127.0.0.1';
    process.env.DATABASE_PORT = String(port);
    process.env.DATABASE_USER = 'postgres';
    process.env.DATABASE_PASSWORD = 'postgres';
    process.env.DATABASE_NAME = 'bridgelet_idem_e2e';
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.STELLAR_NETWORK = 'testnet';
    process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
    process.env.STELLAR_HORIZON_URL = 'https://horizon-testnet.stellar.org';
    process.env.ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.KMS_ENABLED = 'false';
    process.env.SWEEP_SIGNING_KEY_SEED = 'b'.repeat(64);
    process.env.SWEEP_CONTROLLER_CONTRACT_ID = DEPLOYED_CONTRACT_ID;
    process.env.CORS_ORIGINS = '*';
    process.env.API_RATE_LIMIT = '1000';
    process.env.NODE_ENV = 'test';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(StellarService)
      .useValue(stellarMock)
      .overrideProvider(SweepsService)
      .useValue({ executeSweep: () => Promise.resolve({ success: true }) })
      .overrideProvider(WebhooksService)
      .useValue({ triggerEvent: () => Promise.resolve(undefined) })
      .overrideProvider(SchedulerService)
      .useValue({
        handleCron: () => Promise.resolve(),
        handleExpiredClaims: () => Promise.resolve(),
      })
      .overrideProvider(PaymentMonitorService)
      .useValue({
        start: () => Promise.resolve(),
        stop: () => Promise.resolve(),
        poll: () => Promise.resolve(),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
  }, 180_000);

  afterAll(async () => {
    if (app) {
      await app.close();
      app = null;
    }
    if (pg) {
      await pg.stop();
      pg = null;
    }
    if (pgDataDir) {
      await rm(pgDataDir, { recursive: true, force: true });
      pgDataDir = null;
    }
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
  });

  beforeEach(async () => {
    if (!ds) throw new Error('DataSource not ready');
    jest.clearAllMocks();
    keypairSequence = 0;
    stellarMock.generateKeypair.mockImplementation(() => {
      const suffix = String(++keypairSequence).padStart(55, 'A');
      return {
        publicKey: () => `G${suffix}`,
        secret: () => `S${'A'.repeat(55)}`,
      };
    });
    stellarMock.createEphemeralAccount.mockImplementation(() =>
      Promise.resolve({
        txHash: TX_HASH,
        contractId: DEPLOYED_CONTRACT_ID,
      }),
    );

    await ds
      .getRepository(IdempotencyKey)
      .createQueryBuilder()
      .delete()
      .execute();
    await ds.getRepository(Account).createQueryBuilder().delete().execute();
  });

  it('replays the original response for the same sender, key and body without creating a second account', async () => {
    const auth = senderAuth(SENDER_A);
    const payload = payloadFor(SENDER_A);

    const first = await postAccount(auth, payload, 'replay-key').expect(201);
    const second = await postAccount(auth, payload, 'replay-key').expect(201);

    expect(second.body).toEqual(first.body);
    expect(second.body.accountId).toBe(first.body.accountId);
    expect(second.body.claimUrl).toBe(first.body.claimUrl);
    expect(await accountCount()).toBe(1);
    const rows = await idempotencyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].accountId).toBe(first.body.accountId);
    expect(rows[0].responseEncrypted).not.toContain(first.body.claimUrl);
  });

  it('returns 422 IDEMPOTENCY_KEY_REUSED for the same key with a different body', async () => {
    const auth = senderAuth(SENDER_A);
    await postAccount(auth, payloadFor(SENDER_A), 'body-key').expect(201);

    const response = await postAccount(
      auth,
      payloadFor(SENDER_A, { amount: '200' }),
      'body-key',
    ).expect(422);

    expect(response.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await accountCount()).toBe(1);
  });

  it('allows different senders to use the same key independently', async () => {
    const responseA = await postAccount(
      senderAuth(SENDER_A),
      payloadFor(SENDER_A),
      'shared-key',
    ).expect(201);
    const responseB = await postAccount(
      senderAuth(SENDER_B),
      payloadFor(SENDER_B),
      'shared-key',
    ).expect(201);

    expect(responseB.body.accountId).not.toBe(responseA.body.accountId);
    expect(await accountCount()).toBe(2);
    expect(await idempotencyRows()).toHaveLength(2);
  });

  it('returns 409 while the original request is in progress and never creates two accounts', async () => {
    let release: () => void = () => undefined;
    let entered: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve;
    });
    stellarMock.createEphemeralAccount.mockImplementationOnce(async () => {
      entered();
      await gate;
      return {
        txHash: TX_HASH,
        contractId: DEPLOYED_CONTRACT_ID,
      };
    });

    const auth = senderAuth(SENDER_A);
    const payload = payloadFor(SENDER_A);
    const firstPromise = postAccount(auth, payload, 'concurrent-key').then(
      (response) => response,
    );

    try {
      await enteredGate;
      const second = await postAccount(auth, payload, 'concurrent-key');
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    } finally {
      release();
    }

    const first = await firstPromise;
    expect(first.status).toBe(201);
    expect(await accountCount()).toBe(1);
  });

  it('handles two parallel identical requests with exactly one account', async () => {
    const auth = senderAuth(SENDER_A);
    const payload = payloadFor(SENDER_A);

    const [first, second] = await Promise.all([
      postAccount(auth, payload, 'parallel-key'),
      postAccount(auth, payload, 'parallel-key'),
    ]);

    for (const response of [first, second]) {
      expect([201, 409]).toContain(response.status);
      if (response.status === 409) {
        expect(response.body.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
      }
    }
    const created = [first, second].filter(
      (response) => response.status === 201,
    );
    expect(created.length).toBeGreaterThanOrEqual(1);
    const firstAccountId = created[0]?.body.accountId;
    for (const response of created) {
      expect(response.body.accountId).toBe(firstAccountId);
    }
    expect(await accountCount()).toBe(1);
  });

  it('keeps headerless requests unchanged and allows duplicate creation', async () => {
    const auth = senderAuth(SENDER_A);
    const payload = payloadFor(SENDER_A);

    const first = await postAccount(auth, payload).expect(201);
    const second = await postAccount(auth, payload).expect(201);

    expect(second.body.accountId).not.toBe(first.body.accountId);
    expect(await accountCount()).toBe(2);
    expect(await idempotencyRows()).toHaveLength(0);
  });

  it('rejects malformed idempotency keys with 400', async () => {
    const response = await postAccount(
      senderAuth(SENDER_A),
      payloadFor(SENDER_A),
      'bad/key',
    ).expect(400);

    expect(response.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    expect(await accountCount()).toBe(0);
  });

  it('treats an expired key as new and replaces its reservation', async () => {
    if (!ds) throw new Error('DataSource not ready');
    const auth = senderAuth(SENDER_A);
    const first = await postAccount(
      auth,
      payloadFor(SENDER_A),
      'expired-key',
    ).expect(201);

    await ds
      .createQueryBuilder()
      .update(IdempotencyKey)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where('key = :key', { key: 'expired-key' })
      .execute();

    const second = await postAccount(
      auth,
      payloadFor(SENDER_A, { amount: '200' }),
      'expired-key',
    ).expect(201);

    expect(second.body.accountId).not.toBe(first.body.accountId);
    expect(await accountCount()).toBe(2);
    const rows = await idempotencyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].accountId).toBe(second.body.accountId);
    expect(rows[0].expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});
