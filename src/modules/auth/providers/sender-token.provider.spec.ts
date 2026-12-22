import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { SenderTokenProvider } from './sender-token.provider.js';

const VALID_ADDRESS =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

describe('SenderTokenProvider', () => {
  const jwtService = new JwtService({ secret: 'test-secret' });

  const buildProvider = (ttl?: number) =>
    new SenderTokenProvider(jwtService, {
      get: jest.fn().mockReturnValue(ttl),
    } as unknown as ConfigService);

  it('issues a sender JWT with sub, role and api type', async () => {
    const provider = buildProvider(3600);
    const before = Math.floor(Date.now() / 1000);

    const issued = await provider.issue(VALID_ADDRESS);

    const payload = await jwtService.verifyAsync<{
      sub: string;
      role: string;
      type: string;
      iat: number;
      exp: number;
    }>(issued.token);
    expect(payload.sub).toBe(VALID_ADDRESS);
    expect(payload.role).toBe('sender');
    expect(payload.type).toBe('api');
    expect(payload.exp - before).toBeGreaterThanOrEqual(3595);
    expect(payload.exp - before).toBeLessThanOrEqual(3605);
    expect(issued.expiresAt.getTime()).toBe(payload.exp * 1000);
  });

  it('defaults to a one hour sender token when ttl is not configured', async () => {
    const provider = buildProvider(undefined);
    const before = Math.floor(Date.now() / 1000);

    const issued = await provider.issue(VALID_ADDRESS);

    const payload = await jwtService.verifyAsync<{ exp: number }>(issued.token);
    expect(payload.exp - before).toBeGreaterThanOrEqual(3595);
  });
});
