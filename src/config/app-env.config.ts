import { registerAs } from '@nestjs/config';

export interface AppEnvConfig {
  nodeEnv: string;
  port: number;
  claimBaseUrl: string;
  reclamationCheckIntervalMs: number;
  paymentMonitorIntervalMs: number;
  stellarNetwork: string;
  stellarHorizonUrl: string;
  sorobanRpcUrl: string;
  ephemeralAccountContractId: string;
  sweepControllerContractId: string;
}

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const loadAppEnvConfig = (): AppEnvConfig => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parsePositiveInt(process.env.PORT, 3000),
  claimBaseUrl: process.env.CLAIM_BASE_URL ?? 'http://localhost:3000',
  reclamationCheckIntervalMs: parsePositiveInt(
    process.env.RECLAMATION_CHECK_INTERVAL_MS,
    60_000,
  ),
  paymentMonitorIntervalMs: parsePositiveInt(
    process.env.PAYMENT_MONITOR_INTERVAL_MS,
    10_000,
  ),
  stellarNetwork: process.env.STELLAR_NETWORK ?? 'testnet',
  stellarHorizonUrl:
    process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl:
    process.env.SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org',
  ephemeralAccountContractId: process.env.EPHEMERAL_ACCOUNT_CONTRACT_ID ?? '',
  sweepControllerContractId: process.env.SWEEP_CONTROLLER_CONTRACT_ID ?? '',
});

export default registerAs('app', loadAppEnvConfig);
