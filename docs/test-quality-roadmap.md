# Test quality guide

How the test suite goes beyond line coverage, and what to check when changing it.

## Mutation testing (#1202)

- A "Mutation testing" workflow already runs on pushes to `main` and on a schedule.
- Priority directories: `src/common/crypto/` and `src/modules/sweeps/`.

## Expired claim tokens (#1201)

The scenario `test/claim-lifecycle.e2e-spec.ts` should cover:

- Create a claim with a very short token expiry, wait for it to lapse, then redeem it.
- Expect a clear 4xx error, no sweep, and never a generic 500.

## `embedded-postgres` types (#1200)

- CI already has a step that verifies the type declarations are in sync.
- When bumping the package, update `test/embedded-postgres.d.ts` in the same pull request.

## Webhooks end to end (#1199)

`test/webhooks.e2e-spec.ts` already exists. It should cover:

1. Create a webhook, trigger an event and assert that the receiver got the payload.
2. Update, then delete the webhook, and assert that deliveries stop.
