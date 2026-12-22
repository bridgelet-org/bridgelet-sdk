# Future Feature: Per-Integrator Auth Scoping

> **Placement (issue #697):** this is forward-looking architecture, not
> module-local documentation, so it lives here in `docs/` rather than inside
> `src/modules/accounts/`. Track implementation of the design below as its
> own issue when work on it starts.

**Status:** Partially implemented. Sender wallet scoping is live (#1282,
#1283 and #1284): `JwtAuthGuard` distinguishes `admin` and `sender` API tokens
and attaches `{ sub, role }` to the request. `AccountsController` and
`AccountsService` use that actor to enforce ownership on accounts. The wider
per-integrator isolation design below (dedicated integrator identities and
revocation) is still not implemented.

## Implemented sender scoping (#1282, #1283, #1284)

- `JwtAuthGuard` requires `type: "api"`, validates `role`, and requires sender
  tokens to carry a valid Stellar address in `sub`. Legacy tokens without a
  `role` claim are treated as `admin`.
- `POST /accounts` records the token `sub` in `accounts.senderAddress`, never
  the request body. A sender token whose body `fundingSource` differs from its
  `sub` is rejected with `400`.
- `GET /accounts` returns only the sender's own accounts and a matching
  `total`. Admin tokens still see every account.
- `GET /accounts/:id` and `GET /accounts/:id/events` return `404` when a sender
  asks for another sender's account. Rows created before `senderAddress` existed
  have `NULL` in that column and remain admin-only.
- `POST /accounts/:id/claim-link` rotates claim links only for the owning sender
  or an admin. Other senders and unknown accounts return `404`; statuses that
  cannot be rotated return `409` with code `ACCOUNT_NOT_ROTATABLE`.
- `/claims/*` is unchanged: claim tokens remain the credential for those routes
  and do not use sender ownership scoping.

## Remaining gap

Admin API tokens are still shared server-to-server credentials with full access
to every account. Multiple external integrators need their own identities,
data isolation, and revocation. That isolation is the future work described
below.

```ts
// Current guard behavior for reference:
// verify JWT -> require type === 'api' -> attach { sub, role } to request
```

## Two options

### Option A - Scoped JWTs (claims-based)

Add an `integratorId` (or `sub`) claim when minting a token, and have the
guard extract + attach it to the request. Services filter queries by it.

**Pros:** stays JWT-based, no new storage for the credential itself, easy to
add short expiry/rotation later.
**Cons:** still need _somewhere_ to mint these - either an admin-only
endpoint, or continue doing it out-of-band (script/CLI) per integrator.

### Option B - Per-integrator API keys (recommended for this app's shape)

Store a hashed API key per integrator in the DB; a new guard looks up the
key, attaches `integratorId` to the request.

**Pros:** simpler mental model for B2B server-to-server callers (this API has
no human end-users on the create-account side), trivial per-key revocation
(delete/disable the row), no token expiry/refresh machinery needed.
**Cons:** one more table, one more guard.

**Recommendation: Option B.** This API's `/accounts` side is integrator-to-
service, not human-to-service - API keys are the more natural fit than a
JWT/login flow, and revocation is simpler (delete a row vs. rotate a shared
secret for everyone).

## Minimal sketch (Option B)

**New table:**

```sql
CREATE TABLE integrators (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL,
  api_key_hash TEXT NOT NULL UNIQUE,   -- store a hash (e.g. sha256), never the raw key
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  disabled_at  TIMESTAMPTZ            -- null = active; set to revoke instantly
);
```

**New guard**, alongside the existing `JwtAuthGuard`:

```ts
// api-key-auth.guard.ts - reads X-API-Key header, hashes it, looks up
// integrators row, rejects if missing/disabled, attaches integratorId to
// the request for downstream services to filter by.
```

**Touch points once this exists:**

- `AccountsController` - swap `JwtAuthGuard` for the new guard (or support both, if internal admin tooling should stay on JWT).
- `AccountsService.findAll` / `create` - add `WHERE integrator_id = :integratorId` filtering, and stamp new accounts with the caller's `integratorId`.
- Admin-only bootstrap: a one-off script or protected endpoint to create the first `integrators` row and hand out the raw key exactly once (never retrievable again - only the hash is stored).

## Not in scope for the minimal version

- Per-integrator rate limiting (would layer on top of the existing `ThrottlerGuard`)
- Key rotation UI/endpoint (manual DB update is fine to start)
- Scoped permissions beyond "own accounts only" (e.g. read-only keys)
