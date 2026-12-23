import { NotFoundException } from '@nestjs/common';
import { SmartAccountRelayEnabledGuard } from './smart-account-relay-enabled.guard.js';

describe('SmartAccountRelayEnabledGuard', () => {
  function guardWith(values: Record<string, unknown>) {
    return new SmartAccountRelayEnabledGuard({
      get: (key: string) => values[key],
    } as never);
  }

  const valid = {
    'app.claimAllowContractDestinations': true,
    'app.smartAccountWasmHash': 'ab'.repeat(32),
    'app.relayerUrl': 'https://relayer.example.com/transactions',
    'app.relayerApiKey': 'secret',
    'app.sponsorshipDailyLimit': 10,
  };

  it('allows requests only when all sponsor configuration is valid', () => {
    expect(guardWith(valid).canActivate()).toBe(true);
  });

  it.each([
    [
      'flag disabled',
      { ...valid, 'app.claimAllowContractDestinations': false },
    ],
    ['missing API key', { ...valid, 'app.relayerApiKey': '' }],
    ['invalid daily limit', { ...valid, 'app.sponsorshipDailyLimit': 0 }],
  ])('hides the route with 404 when %s', (_label, values) => {
    expect(() => guardWith(values).canActivate()).toThrow(NotFoundException);
  });
});
