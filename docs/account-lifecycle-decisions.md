# Account lifecycle decisions

Intended behaviour for the accounts module. Items marked "To check" are not yet verified against the code.

## Asset fields (#1246)

- `asset_code` with `asset_issuer`: stored as `CODE:ISSUER`.
- Neither field: treated as `native`.
- `asset_issuer` without `asset_code`: should be rejected, never silently dropped.
- Non-native `asset_code` without `asset_issuer`: should be rejected as ambiguous.

## Soft-deleted accounts (#1245)

- `GET /accounts/:id` should return 404 when `deletedAt` is set, matching the list endpoint.
- To check: `findOne()` applies the same `deletedAt IS NULL` filter as `findAll()`.

## Per-integrator auth scoping (#1244)

The design lives in `src/modules/accounts/FUTURE_AUTH_SCOPING.md` and is not implemented. Suggested order:

1. Record the owning integrator on each account.
2. Filter reads by owner, then enforce ownership on writes.

## Expiry responsibility (#1243)

- `expiresAt` (database): drives the scheduler's expiry sweep.
- `expiry_ledger` (contract): the on-chain expiry boundary.
- The README notes that `StellarService` does not use `expiresAt`; keep the two roles separate.
