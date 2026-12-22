import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import jwt from 'jsonwebtoken';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { JwtRole } from './jwt-role.enum.js';
import { ROLES_KEY } from './roles.decorator.js';

const VALID_ADDRESS =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

const mockExecutionContext = (
  authHeader?: string,
  request: Record<string, unknown> = {},
): ExecutionContext => {
  const req = request;
  req.headers = { authorization: authHeader };
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
};

describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let jwtService: jest.Mocked<JwtService>;

  beforeEach(() => {
    jwtService = {
      verifyAsync: jest.fn(),
    } as unknown as jest.Mocked<JwtService>;
    guard = new JwtAuthGuard(jwtService);
  });

  it('allows request with a valid Bearer token', async () => {
    jwtService.verifyAsync.mockResolvedValueOnce({ sub: '1', type: 'api' });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer valid.token')),
    ).resolves.toBe(true);
  });

  it('allows a legacy admin token without a role claim', async () => {
    const request: Record<string, unknown> = {};
    jwtService.verifyAsync.mockResolvedValueOnce({ type: 'api' });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer admin.token', request)),
    ).resolves.toBe(true);
    expect(request.user).toEqual({ sub: undefined, role: JwtRole.ADMIN });
  });

  it('allows an admin token with role admin', async () => {
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: 'admin',
      role: 'admin',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer admin.token')),
    ).resolves.toBe(true);
  });

  it('allows a sender token with a valid Stellar sub', async () => {
    const request: Record<string, unknown> = {};
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: VALID_ADDRESS,
      role: 'sender',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer sender.token', request)),
    ).resolves.toBe(true);
    expect(request.user).toEqual({
      sub: VALID_ADDRESS,
      role: JwtRole.SENDER,
    });
  });

  it('rejects a sender token missing sub', async () => {
    jwtService.verifyAsync.mockResolvedValueOnce({
      role: 'sender',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer sender.token')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a sender token with an invalid Stellar sub', async () => {
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: 'not-a-stellar-address',
      role: 'sender',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer sender.token')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a token with an unknown role', async () => {
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: VALID_ADDRESS,
      role: 'superuser',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer bad.token')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a sender token on an admin-only route', async () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue([JwtRole.ADMIN]),
    } as unknown as Reflector;
    guard = new JwtAuthGuard(jwtService, reflector);
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: VALID_ADDRESS,
      role: 'sender',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer sender.token')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('allows an admin token on an admin-only route', async () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue([JwtRole.ADMIN]),
    } as unknown as Reflector;
    guard = new JwtAuthGuard(jwtService, reflector);
    jwtService.verifyAsync.mockResolvedValueOnce({
      role: 'admin',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer admin.token')),
    ).resolves.toBe(true);
  });

  it('reads roles metadata from handler and class', async () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue([JwtRole.SENDER]),
    } as unknown as Reflector;
    guard = new JwtAuthGuard(jwtService, reflector);
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: VALID_ADDRESS,
      role: 'sender',
      type: 'api',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer sender.token')),
    ).resolves.toBe(true);
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(ROLES_KEY, [
      expect.any(Object),
      expect.any(Object),
    ]);
  });

  it('rejects a claim token on an API route', async () => {
    jwtService.verifyAsync.mockResolvedValueOnce({
      publicKey: 'GABC',
      type: 'claim',
    });
    await expect(
      guard.canActivate(mockExecutionContext('Bearer claim.token')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws 401 when Authorization header is missing', async () => {
    await expect(guard.canActivate(mockExecutionContext())).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('throws 401 when scheme is not Bearer', async () => {
    await expect(
      guard.canActivate(mockExecutionContext('Basic sometoken')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws 401 when token is expired', async () => {
    jwtService.verifyAsync.mockRejectedValueOnce(
      new Error('TokenExpiredError'),
    );
    await expect(
      guard.canActivate(mockExecutionContext('Bearer expired.token')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws 401 when an expired sender token is presented', async () => {
    const realJwtService = new JwtService({ secret: 'test-secret' });
    const expiredToken = jwt.sign(
      {
        sub: VALID_ADDRESS,
        role: JwtRole.SENDER,
        type: 'api',
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      'test-secret',
    );
    const realGuard = new JwtAuthGuard(realJwtService);
    await expect(
      realGuard.canActivate(mockExecutionContext(`Bearer ${expiredToken}`)),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws 401 when token signature is invalid', async () => {
    jwtService.verifyAsync.mockRejectedValueOnce(
      new Error('JsonWebTokenError'),
    );
    await expect(
      guard.canActivate(mockExecutionContext('Bearer bad.signature')),
    ).rejects.toThrow(UnauthorizedException);
  });
});
