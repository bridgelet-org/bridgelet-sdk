import { ConfigService } from '@nestjs/config';
import { CLAIM_ALLOW_CONTRACT_DESTINATIONS_CONFIG_KEY } from './claim-destinations.util.js';

export const SMART_ACCOUNT_WASM_HASH_CONFIG_KEY = 'app.smartAccountWasmHash';
export const RELAYER_URL_CONFIG_KEY = 'app.relayerUrl';
export const RELAYER_API_KEY_CONFIG_KEY = 'app.relayerApiKey';
export const SPONSORSHIP_DAILY_LIMIT_CONFIG_KEY = 'app.sponsorshipDailyLimit';

export interface SmartAccountSponsorshipConfig {
  smartAccountWasmHash: string;
  relayerUrl: string;
  relayerApiKey: string;
  dailyLimit: number;
}

const WASM_HASH_PATTERN = /^[0-9a-f]{64}$/;

export function getSmartAccountSponsorshipConfig(
  configService: ConfigService,
): SmartAccountSponsorshipConfig | null {
  if (
    configService.get<boolean>(CLAIM_ALLOW_CONTRACT_DESTINATIONS_CONFIG_KEY) !==
    true
  ) {
    return null;
  }

  const smartAccountWasmHash = configService
    .get<string>(SMART_ACCOUNT_WASM_HASH_CONFIG_KEY)
    ?.trim()
    .toLowerCase();
  const relayerUrl = configService.get<string>(RELAYER_URL_CONFIG_KEY)?.trim();
  const relayerApiKey = configService
    .get<string>(RELAYER_API_KEY_CONFIG_KEY)
    ?.trim();
  const dailyLimit = configService.get<number>(
    SPONSORSHIP_DAILY_LIMIT_CONFIG_KEY,
  );

  if (
    !smartAccountWasmHash ||
    !WASM_HASH_PATTERN.test(smartAccountWasmHash) ||
    !relayerUrl ||
    !isHttpUrl(relayerUrl) ||
    !relayerApiKey ||
    typeof dailyLimit !== 'number' ||
    !Number.isSafeInteger(dailyLimit) ||
    dailyLimit <= 0
  ) {
    return null;
  }

  return {
    smartAccountWasmHash,
    relayerUrl,
    relayerApiKey,
    dailyLimit,
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSmartAccountSponsorshipAvailable(
  configService: ConfigService,
): boolean {
  return getSmartAccountSponsorshipConfig(configService) !== null;
}
