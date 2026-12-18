# Secret and key rotation

Proposed procedures. The multi-key support described here is not implemented yet.

## `JWT_SECRET` (#1230)

- Changing it invalidates every outstanding claim token.
- Proposed: sign with the new secret, and verify with the new then the previous one.
- Drop the previous secret after one full `CLAIM_TOKEN_EXPIRY` period (30 days by default).

## Legacy ciphertext (#1229)

- Current rows start with `aes256gcm:v1:`. Count rows without that prefix in the `accounts` table.
- Migrate any that remain with `src/scripts/migrate-secrets.ts`.
- Remove the legacy decrypt branches only when the count is zero in every environment.

## `ENCRYPTION_KEY` (#1228)

- Proposed format: `aes256gcm:v2:<keyId>:...`, so each row names the key that encrypted it.
- Decrypt by key ID, re-encrypt old rows, then retire the previous key.

## KMS data key (#1227)

- Persist the encrypted data key in a durable store and load it at startup.
- Do not regenerate it on restart: rows written under the old key would become undecryptable.
- If `KMS_ENCRYPTED_DATA_KEY` is missing while encrypted rows exist, startup should fail.
