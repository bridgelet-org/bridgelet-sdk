import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

const ADDRESS = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

describe('AuthController', () => {
  let app: INestApplication;
  let controller: AuthController;

  const mockAuthService = {
    createChallenge: jest.fn(),
    verifyChallenge: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        {
          provide: AuthService,
          useValue: mockAuthService,
        },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AuthController>(AuthController);
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('does not require JwtAuthGuard on auth routes', () => {
    const guards = Reflect.getMetadata('__guards__', AuthController) ?? [];
    const hasJwtGuard = guards.some(
      (guard: { name?: string }) =>
        guard === JwtAuthGuard || guard.name === 'JwtAuthGuard',
    );
    expect(hasJwtGuard).toBe(false);
  });

  it('POST /auth/challenge returns the one-time challenge', async () => {
    const expiresAt = new Date('2030-01-01T00:05:00.000Z');
    mockAuthService.createChallenge.mockResolvedValue({
      challenge: 'challenge-xdr',
      expiresAt,
    });

    const response = await request(app.getHttpServer())
      .post('/auth/challenge')
      .send({ address: ADDRESS });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      challenge: 'challenge-xdr',
      expiresAt: expiresAt.toISOString(),
    });
    expect(mockAuthService.createChallenge).toHaveBeenCalledWith(ADDRESS);
  });

  it('POST /auth/verify returns the sender token', async () => {
    const expiresAt = new Date('2030-01-01T01:00:00.000Z');
    mockAuthService.verifyChallenge.mockResolvedValue({
      token: 'sender.jwt',
      expiresAt,
    });

    const response = await request(app.getHttpServer())
      .post('/auth/verify')
      .send({ address: ADDRESS, signedChallenge: 'signed-xdr' });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      token: 'sender.jwt',
      expiresAt: expiresAt.toISOString(),
    });
    expect(mockAuthService.verifyChallenge).toHaveBeenCalledWith(
      ADDRESS,
      'signed-xdr',
    );
  });
});
