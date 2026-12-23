export const CLAIM_ALLOW_CONTRACT_DESTINATIONS_CONFIG_KEY =
  'app.claimAllowContractDestinations';

export function isClaimAllowContractDestinationsEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.CLAIM_ALLOW_CONTRACT_DESTINATIONS === 'true';
}
