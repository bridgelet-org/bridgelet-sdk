/**
 * Security regression tests for issue #1285: no access unless you are the
 * author.
 *
 * Boots the full AppModule against embedded PostgreSQL and drives the real
 * JwtAuthGuard, controller and TypeORM scoping over supertest. The clock is
 * only faked for the expired-token case; everything else uses genuinely signed
 * `type: 'api'` tokens.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import * as crypto from 'crypto';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Server as HttpServer } from 'http';
import { mkdtemp, rm } from 'fs/promises';
import EmbeddedPostgres from 'embedded-postgres';

import { AppModule } from '../src/app.module.js';
import { Account } from '../src/modules/accounts/entities/account.entity.js';
import { AccountStatus } from '../src/modules/accounts/enums/account-status.enum.js';
import { SweepsService } from '../src/modules/sweeps/sweeps.service.js';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service.js';
import { SchedulerService } from '../src/modules/scheduler/scheduler.service.js';
import { PaymentMonitorService } from '../src/modules/payment-monitor/payment-monitor.service.js';

const JWT_SECRET = 'e2e-authorization-jwt-secret';
const SENDER_A = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const SENDER_B = 'GCQCSGSQLB4TPCPVP6QKIVBAW5RQWYESS2WQI3KET2U4XKFACRJRQEUI';
const EPHEMERAL_PUBLIC_KEYS = [
  'GCQZD2HXO42UGHOSUFQZG27FBOAYV35QZ5SIVE5AEJ5M5N57FAPESIYI',
  'GBULQKZ7SA56UKRI6LX2IB6XH3GJW2L34BMTOWMQFJBAQNPSHJJNOTGN',
];

interface AccountListResponse {
  total: number;
  accounts: Array<{ accountId: string }>;
}

interface ClaimLinkResponse {
  claimUrl: string;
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

describe('Authorization regressions (e2e) [issue #1285]', () => {
  let pg: EmbeddedPostgres | null = null;
  let pgDataDir: string | null = null;
  let app: INestApplication | null = null;
  let ds: DataSource | null = null;
  let accountAId: string;
  let accountBId: string;

  const getHttpServer = (): HttpServer => {
    if (!app) throw new Error('Application not initialized');
    return app.getHttpServer() as HttpServer;
  };

  function signToken(
    payload: Record<string, unknown> = { type: 'api' },
    options: jwt.SignOptions = { expiresIn: '1h' },
  ): string {
    return jwt.sign(payload, JWT_SECRET, options);
  }

  function senderAuth(address: string): string {
    return `Bearer ${signToken({
      type: 'api',
      role: 'sender',
      sub: address,
    })}`;
  }

  function adminAuth(): string {
    return `Bearer ${signToken({ type: 'api', role: 'admin' })}`;
  }

  function authHeader(token: string): { Authorization: string } {
    return { Authorization: token };
  }

  async function seedAccount(
    senderAddress: string,
    publicKey: string,
    amount: string,
  ): Promise<string> {
    if (!ds) throw new Error('DataSource not ready');
    const id = crypto.randomUUID();
    await ds.getRepository(Account).save({
      id,
      publicKey,
      secretKeyEncrypted: Buffer.from('test-secret').toString('base64'),
      fundingSource: senderAddress,
      senderAddress,
      claimTokenHash: crypto
        .createHash('sha256')
        .update(`claim-token-${id}`)
        .digest('hex'),
      amount,
      asset: 'native',
      status: AccountStatus.PENDING_CLAIM,
      expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
      metadata: { source: 'authorization-e2e' },
      destinationAddress: '',
      claimedAt: null,
    });
    return id;
  }

  beforeAll(async () => {
    const port = await getFreePort();
    pgDataDir = await mkdtemp(path.join(os.tmpdir(), 'bridgelet-auth-e2e-'));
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
    await pg.createDatabase('bridgelet_auth_e2e');

    process.env.DATABASE_HOST = '127.0.0.1';
    process.env.DATABASE_PORT = String(port);
    process.env.DATABASE_USER = 'postgres';
    process.env.DATABASE_PASSWORD = 'postgres';
    process.env.DATABASE_NAME = 'bridgelet_auth_e2e';
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.STELLAR_NETWORK = 'testnet';
    process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
    process.env.STELLAR_SECRET_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.SWEEP_SIGNING_KEY_SEED = 'b'.repeat(64);
    process.env.CORS_ORIGINS = '*';
    process.env.API_RATE_LIMIT = '1000';
    process.env.NODE_ENV = 'test';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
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
  });

  beforeEach(async () => {
    if (!ds) throw new Error('DataSource not ready');
    await ds.getRepository(Account).createQueryBuilder().delete().execute();
    accountAId = await seedAccount(
      SENDER_A,
      EPHEMERAL_PUBLIC_KEYS[0],
      '10.0000000',
    );
    accountBId = await seedAccount(
      SENDER_B,
      EPHEMERAL_PUBLIC_KEYS[1],
      '20.0000000',
    );
  });

  describe('unauthenticated requests', () => {
    it('rejects every account route with 401 when no token is supplied', async () => {
      await request(getHttpServer()).get('/accounts').expect(401);
      await request(getHttpServer()).get(`/accounts/${accountAId}`).expect(401);
      await request(getHttpServer())
        .post(`/accounts/${accountAId}/claim-link`)
        .expect(401);
      await request(getHttpServer())
        .post('/accounts')
        .send({
          fundingSource: SENDER_A,
          recovery_address: SENDER_A,
          amount: '10',
          expiresIn: 3600,
        })
        .expect(401);
    });

    it('rejects an expired token with 401', async () => {
      const expired = signToken(
        { type: 'api', role: 'sender', sub: SENDER_A },
        { expiresIn: -10 },
      );

      await request(getHttpServer())
        .get('/accounts')
        .set(authHeader(`Bearer ${expired}`))
        .expect(401);
    });

    it('rejects a sender token that is missing its subject with 401', async () => {
      const token = signToken({ type: 'api', role: 'sender' });

      await request(getHttpServer())
        .get('/accounts')
        .set(authHeader(`Bearer ${token}`))
        .expect(401);
    });
  });

  describe('sender isolation', () => {
    it('lets sender A read only their own account history', async () => {
      await request(getHttpServer())
        .get(`/accounts/${accountAId}`)
        .set(authHeader(senderAuth(SENDER_A)))
        .expect(200);

      const list = await request(getHttpServer())
        .get('/accounts')
        .set(authHeader(senderAuth(SENDER_A)))
        .expect(200);

      const body = list.body as AccountListResponse;
      expect(body.total).toBe(1);
      expect(body.accounts.map((a) => a.accountId)).toEqual([accountAId]);
    });

    it('returns 404 when sender A tries to read sender B account', async () => {
      await request(getHttpServer())
        .get(`/accounts/${accountBId}`)
        .set(authHeader(senderAuth(SENDER_A)))
        .expect(404);
    });

    it('does not let sender A list sender B accounts', async () => {
      const list = await request(getHttpServer())
        .get('/accounts')
        .set(authHeader(senderAuth(SENDER_A)))
        .expect(200);

      const body = list.body as AccountListResponse;
      const ids = body.accounts.map((a) => a.accountId);
      expect(ids).toContain(accountAId);
      expect(ids).not.toContain(accountBId);
    });

    it('returns 404 when sender A tries to rotate sender B claim link', async () => {
      const before = await ds!
        .getRepository(Account)
        .findOneByOrFail({ id: accountBId });

      await request(getHttpServer())
        .post(`/accounts/${accountBId}/claim-link`)
        .set(authHeader(senderAuth(SENDER_A)))
        .expect(404);

      const after = await ds!
        .getRepository(Account)
        .findOneByOrFail({ id: accountBId });
      expect(after.claimTokenHash).toBe(before.claimTokenHash);
    });

    it('lets sender A rotate their own claim link', async () => {
      const res = await request(getHttpServer())
        .post(`/accounts/${accountAId}/claim-link`)
        .set(authHeader(senderAuth(SENDER_A)))
        .expect(201);

      const body = res.body as ClaimLinkResponse;
      expect(body.claimUrl).toMatch(/^https?:\/\/.+\/c\/.+/);
    });

    it('rejects creation when the body funding address differs from token sub', async () => {
      await request(getHttpServer())
        .post('/accounts')
        .set(authHeader(senderAuth(SENDER_A)))
        .send({
          fundingSource: SENDER_B,
          recovery_address: SENDER_B,
          amount: '10',
          expiresIn: 3600,
        })
        .expect(400);
    });
  });

  describe('admin access', () => {
    it('lets an admin read and list another sender account', async () => {
      await request(getHttpServer())
        .get(`/accounts/${accountBId}`)
        .set(authHeader(adminAuth()))
        .expect(200);

      const list = await request(getHttpServer())
        .get('/accounts')
        .set(authHeader(adminAuth()))
        .expect(200);

      const body = list.body as AccountListResponse;
      expect(body.total).toBe(2);
      const ids = body.accounts.map((a) => a.accountId);
      expect(ids).toEqual(expect.arrayContaining([accountAId, accountBId]));
    });

    it('lets an admin rotate another sender claim link', async () => {
      const res = await request(getHttpServer())
        .post(`/accounts/${accountBId}/claim-link`)
        .set(authHeader(adminAuth()))
        .expect(201);

      const body = res.body as ClaimLinkResponse;
      expect(body.claimUrl).toMatch(/^https?:\/\/.+\/c\/.+/);
    });
  });
});
