# Test quality roadmap

Planned additions to the test suite. None of these are implemented by this document.

## Mutation testing (#1202)

- Candidate tool: Stryker, as an optional, non-blocking CI job.
- Start with `src/common/crypto/` and `src/modules/sweeps/`.

## Expired claim tokens (#1201)

- Create a claim with a very short token expiry, wait for it to lapse, then redeem it.
- Expect a clear 4xx error, no sweep, and never a generic 500.

## `embedded-postgres` types (#1200)

`test/embedded-postgres.d.ts` is maintained by hand and the package is a beta release. On every version bump:

1. Compare the declarations with the API of the installed version.
2. Update them in the same pull request as the bump.

## Webhooks end to end (#1199)

Proposed file: `test/webhooks.e2e-spec.ts`, using a test database and a local HTTP receiver.

1. Create a webhook and trigger an event.
2. Assert that the receiver got the expected payload.
3. Update, then delete the webhook, and assert that deliveries stop.
