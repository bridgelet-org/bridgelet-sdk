/**
 * Fails startup fast with one clear error listing every missing/invalid
 * required env var, instead of failing confusingly deep in a request
 * handler. Call from main.ts before the Nest app is created.
 */
const REQUIRED_VARS = [
  'DATABASE_HOST',
  'DATABASE_PORT',
  'DATABASE_NAME',
  'DATABASE_USER',
  'DATABASE_PASSWORD',
  'STELLAR_NETWORK',
  'STELLAR_HORIZON_URL',
  'STELLAR_SOROBAN_RPC_URL',
  'JWT_SECRET',
  'ENCRYPTION_KEY',
];

export function validateEnv(env: NodeJS.ProcessEnv = process.env): void {
  const errors: string[] = [];

  for (const key of REQUIRED_VARS) {
    if (!env[key] || env[key]?.trim() === '') {
      errors.push(`${key} is missing`);
    }
  }

  if (env.DATABASE_PORT && Number.isNaN(Number(env.DATABASE_PORT))) {
    errors.push('DATABASE_PORT must be a number');
  }

  for (const key of [
    'PAYMENT_POLL_INTERVAL_MS',
    'PAYMENT_MONITOR_LAG_THRESHOLD_MS',
    'STUCK_ACCOUNT_THRESHOLD_MS',
    'EXPIRY_CHECK_INTERVAL_MS',
    'INITIALIZING_CLEANUP_INTERVAL_MS',
    'INITIALIZING_TIMEOUT_MS',
    'RECLAMATION_CHECK_INTERVAL_MS',
    'AUTH_CHALLENGE_TTL_SECONDS',
    'SENDER_TOKEN_TTL_SECONDS',
  ]) {
    const raw = env[key];
    if (raw === undefined || raw.trim() === '') continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
      errors.push(`${key} must be a positive number`);
    }
  }

  if (env.ENCRYPTION_KEY && !/^[0-9a-f]{64}$/i.test(env.ENCRYPTION_KEY)) {
    errors.push('ENCRYPTION_KEY must be a 64-character hex string');
  }

  // #811: createEphemeralAccount deploys a contract instance per account from
  // this hash, so it must be present outside tests. Skipped under
  // NODE_ENV=test so unit tests can boot without a live network.
  if (env.NODE_ENV !== 'test') {
    const wasmHash = env.EPHEMERAL_ACCOUNT_WASM_HASH;
    if (!wasmHash || wasmHash.trim() === '') {
      errors.push('EPHEMERAL_ACCOUNT_WASM_HASH is missing');
    } else if (!/^[0-9a-f]{64}$/.test(wasmHash.trim())) {
      errors.push(
        'EPHEMERAL_ACCOUNT_WASM_HASH must be a 64-character hex string',
      );
    }
  }

  if (
    env.SPONSORSHIP_DAILY_LIMIT !== undefined &&
    env.SPONSORSHIP_DAILY_LIMIT.trim() !== ''
  ) {
    const raw = env.SPONSORSHIP_DAILY_LIMIT.trim();
    const parsed = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed <= 0) {
      errors.push('SPONSORSHIP_DAILY_LIMIT must be a positive integer');
    }
  }

  if (
    env.SMART_ACCOUNT_WASM_HASH &&
    env.SMART_ACCOUNT_WASM_HASH.trim() !== '' &&
    !/^[0-9a-fA-F]{64}$/.test(env.SMART_ACCOUNT_WASM_HASH.trim())
  ) {
    errors.push('SMART_ACCOUNT_WASM_HASH must be a 64-character hex string');
  }

  if (env.RELAYER_URL && env.RELAYER_URL.trim() !== '') {
    const trimmed = env.RELAYER_URL.trim();
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push('RELAYER_URL must be a valid http or https URL');
      }
    } catch {
      errors.push('RELAYER_URL must be a valid http or https URL');
    }
  }

  if (
    env.CLAIM_ALLOW_CONTRACT_DESTINATIONS !== undefined &&
    env.CLAIM_ALLOW_CONTRACT_DESTINATIONS.trim() !== '' &&
    env.CLAIM_ALLOW_CONTRACT_DESTINATIONS !== 'true' &&
    env.CLAIM_ALLOW_CONTRACT_DESTINATIONS !== 'false'
  ) {
    errors.push('CLAIM_ALLOW_CONTRACT_DESTINATIONS must be "true" or "false"');
  }

  if (
    env.STELLAR_SWEEP_SIGNER_PROVIDER &&
    env.STELLAR_SWEEP_SIGNER_PROVIDER !== 'env-seed' &&
    env.STELLAR_SWEEP_SIGNER_PROVIDER !== 'kms'
  ) {
    errors.push('STELLAR_SWEEP_SIGNER_PROVIDER must be "env-seed" or "kms"');
  }

  // #991: each allowlist entry must be a complete CODE:ISSUER pair. Catching
  // this at startup beats rejecting every claim later with UNSUPPORTED_ASSET.
  for (const key of [
    'SUPPORTED_ASSETS',
    'SUPPORTED_ASSETS_TESTNET',
    'SUPPORTED_ASSETS_MAINNET',
  ]) {
    const raw = env[key];
    if (!raw) continue;

    const entries = raw
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

    for (const entry of entries) {
      if (!/^[A-Z0-9]{1,12}:G[A-Z0-9]{55}$/.test(entry)) {
        errors.push(
          `${key} entry "${entry}" must be a CODE:ISSUER pair ` +
            '(e.g. USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5)',
        );
      }
    }
  }

  if (env.NODE_ENV === 'production') {
    const claimBaseUrl = env.CLAIM_BASE_URL;
    if (!claimBaseUrl || claimBaseUrl.trim() === '') {
      errors.push('CLAIM_BASE_URL is missing');
    } else {
      const trimmed = claimBaseUrl.trim();
      if (trimmed.endsWith('/')) {
        errors.push('CLAIM_BASE_URL must not have a trailing slash');
      } else {
        try {
          const parsed = new URL(trimmed);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            errors.push('CLAIM_BASE_URL must be a valid http or https URL');
          }
        } catch {
          errors.push('CLAIM_BASE_URL must be a valid http or https URL');
        }
      }
    }

    // #823: production may not fall back to the env-seed sweep signer —
    // SweepSigningGuard refuses it at signing time, so a production app
    // configured that way cannot sweep at all. Fail at startup instead.
    // (ContractProvider.onModuleInit() enforces the same rule even when
    // validateEnv() is not wired in.)
    const sweepSignerProvider = env.STELLAR_SWEEP_SIGNER_PROVIDER ?? 'env-seed';
    if (sweepSignerProvider === 'env-seed') {
      errors.push(
        'STELLAR_SWEEP_SIGNER_PROVIDER must be "kms" in production: the ' +
          'env-seed signer (SWEEP_SIGNING_KEY_SEED) is refused by ' +
          'SweepSigningGuard, so a production deployment with it cannot ' +
          'sweep. Configure an asymmetric Ed25519 KMS key ' +
          '(STELLAR_SWEEP_KMS_KEY_ID).',
      );
    } else if (
      sweepSignerProvider === 'kms' &&
      (!env.STELLAR_SWEEP_KMS_KEY_ID ||
        env.STELLAR_SWEEP_KMS_KEY_ID.trim() === '')
    ) {
      errors.push(
        'STELLAR_SWEEP_KMS_KEY_ID is required when ' +
          'STELLAR_SWEEP_SIGNER_PROVIDER is "kms"',
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid environment configuration:\n- ${errors.join('\n- ')}`,
    );
  }
}
