import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('JwtAuthGuard (#1197)', () => {
  let guard: JwtAuthGuard;
  let jwtService: jest.Mocked<JwtService>;

  const createMockContext = (authHeader?: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          headers: authHeader ? { authorization: authHeader } : {},
        }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jwtService = {
      verify: jest.fn(),
      verifyAsync: jest.fn(),
    } as unknown as jest.Mocked<JwtService>;

    guard = new JwtAuthGuard(jwtService);
  });

  it('rejects a token with type !== "claim"', async () => {
    const payload = { sub: 'acct_123', type: 'access' };
    jwtService.verify.mockReturnValue(payload);
    jwtService.verifyAsync.mockResolvedValue(payload);

    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(createMockContext('Bearer valid-non-claim-token')),
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a token missing the type claim', async () => {
    const payload = { sub: 'acct_123' };
    jwtService.verify.mockReturnValue(payload);
    jwtService.verifyAsync.mockResolvedValue(payload);

    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(createMockContext('Bearer token-without-type')),
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects requests without a Bearer token', async () => {
    await expect(
      Promise.resolve().then(() => guard.canActivate(createMockContext())),
    ).rejects.toThrow(UnauthorizedException);
  });
});
