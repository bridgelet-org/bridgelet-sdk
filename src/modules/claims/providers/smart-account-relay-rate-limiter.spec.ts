import {
  SMART_ACCOUNT_RELAY_CLAIM_LIMIT,
  SMART_ACCOUNT_RELAY_CLAIM_WINDOW_MS,
  SmartAccountRelayRateLimiter,
} from './smart-account-relay-rate-limiter.js';
import {
  getSmartAccountSponsorshipConfig,
  isSmartAccountSponsorshipAvailable,
} from '../../../config/sponsorship.util.js';

describe('SmartAccountRelayRateLimiter', () => {
  it('allows the per-claim limit and rejects the next attempt', () => {
    const limiter = new SmartAccountRelayRateLimiter();

    for (let i = 0; i < SMART_ACCOUNT_RELAY_CLAIM_LIMIT; i++) {
      expect(limiter.consume('account-a', 1000)).toBe(true);
    }
    expect(limiter.consume('account-a', 1000)).toBe(false);
  });

  it('isolates budgets per claim account', () => {
    const limiter = new SmartAccountRelayRateLimiter();
    for (let i = 0; i < SMART_ACCOUNT_RELAY_CLAIM_LIMIT; i++) {
      limiter.consume('account-a', 1000);
    }

    expect(limiter.consume('account-b', 1000)).toBe(true);
    expect(limiter.consume('account-a', 1000)).toBe(false);
  });

  it('resets after the window', () => {
    const limiter = new SmartAccountRelayRateLimiter();
    for (let i = 0; i < SMART_ACCOUNT_RELAY_CLAIM_LIMIT; i++) {
      limiter.consume('account-a', 1000);
    }

    expect(
      limiter.consume('account-a', 1000 + SMART_ACCOUNT_RELAY_CLAIM_WINDOW_MS),
    ).toBe(true);
  });
});

describe('smart-account sponsorship configuration', () => {
  const completeConfig: Record<string, unknown> = {
    'app.claimAllowContractDestinations': true,
    'app.smartAccountWasmHash': 'AB'.repeat(32),
    'app.relayerUrl':
      'https://relayer.example.com/api/v1/relayers/r/transactions',
    'app.relayerApiKey': 'secret',
    'app.sponsorshipDailyLimit': 10,
  };

  function configService(overrides: Record<string, unknown> = {}) {
    const values = { ...completeConfig, ...overrides };
    return {
      get: jest.fn((key: string) => values[key]),
    } as never;
  }

  it('returns settings only for the complete valid configuration', () => {
    const result = getSmartAccountSponsorshipConfig(configService());

    expect(result).toEqual({
      smartAccountWasmHash: 'ab'.repeat(32),
      relayerUrl: completeConfig['app.relayerUrl'],
      relayerApiKey: 'secret',
      dailyLimit: 10,
    });
    expect(isSmartAccountSponsorshipAvailable(configService())).toBe(true);
  });

  it.each([
    ['feature flag off', { 'app.claimAllowContractDestinations': false }],
    ['missing wasm hash', { 'app.smartAccountWasmHash': undefined }],
    ['invalid wasm hash', { 'app.smartAccountWasmHash': 'abcd' }],
    ['missing relayer URL', { 'app.relayerUrl': undefined }],
    ['invalid relayer URL', { 'app.relayerUrl': 'ftp://relayer.example.com' }],
    ['missing relayer API key', { 'app.relayerApiKey': undefined }],
    ['missing daily limit', { 'app.sponsorshipDailyLimit': undefined }],
    ['zero daily limit', { 'app.sponsorshipDailyLimit': 0 }],
    ['fractional daily limit', { 'app.sponsorshipDailyLimit': 1.5 }],
  ])('is unavailable with %s', (_label, overrides) => {
    expect(
      getSmartAccountSponsorshipConfig(configService(overrides)),
    ).toBeNull();
    expect(isSmartAccountSponsorshipAvailable(configService(overrides))).toBe(
      false,
    );
  });
});
