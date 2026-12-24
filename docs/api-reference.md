# API Reference

Every route the service exposes, with request/response examples. The
"Key Endpoints" table in [`README.md`](../README.md) is a summary of this
page; this page is the source of truth.

An OpenAPI/Swagger UI is also served by the running app (see
[Getting Started](./getting-started.md)).

## Contents

- [Authentication](#authentication)
  - [Sender wallet sign-in](#sender-wallet-sign-in)
    - [`POST /auth/challenge`](#post-authchallenge)
    - [`POST /auth/verify`](#post-authverify)
- [Accounts](#accounts)
  - [`POST /accounts`](#post-accounts)
  - [`GET /accounts/:id`](#get-accountsid)
  - [`GET /accounts/:id/events`](#get-accountsidevents)
  - [`POST /accounts/:id/claim-link`](#post-accountsidclaim-link)
  - [`GET /accounts`](#get-accounts)
  - [`CreateAccountDto.expiresIn`](#createaccountdtoexpiresin)
- [Claims](#claims)
  - [`POST /claims/verify`](#post-claimsverify)
  - [`POST /claims/redeem`](#post-claimsredeem)
  - [`POST /claims/smart-account/relay`](#post-claimssmart-accountrelay)
  - [`GET /claims/:id`](#get-claimsid)
  - [Where the claim token comes from](#where-the-claim-token-comes-from)
- [Webhooks](#webhooks)
  - [`GET /webhooks`](#get-webhooks)
  - [`POST /webhooks`](#post-webhooks)
  - [`PUT /webhooks/:id`](#put-webhooksid)
  - [`DELETE /webhooks/:id`](#delete-webhooksid)
  - [Webhook secrets](#webhook-secrets)
- [Health](#health)
- [Errors](#errors)

## Authentication

| Route group                       | Auth required                                         |
| --------------------------------- | ----------------------------------------------------- |
| `/auth/challenge`, `/auth/verify` | **No** (rate limited challenge/response auth flow)    |
| `/accounts/*`                     | Yes: `Authorization: Bearer <api JWT>`                |
| `/webhooks/*`                     | Yes: `Authorization: Bearer <api JWT>` (admin only)   |
| `/claims/*`                       | **No**: the claim token in the body is the credential |
| `/health`                         | No                                                    |

The API JWT must carry `type: "api"`. A token minted for a different purpose
(for example a `type: "claim"` claim token) is rejected with `401`.

Shared server-to-server API tokens have `role: "admin"` (legacy tokens with no
`role` claim are treated as admin). Sender wallet tokens have
`role: "sender"` and `sub` set to the signing Stellar address. Sender tokens
can access account routes for accounts they own, while routes such as
`/webhooks/*` remain admin-only. Accounts created by sender tokens are owned by
the token's `sub`; legacy rows with no recorded sender remain visible to admin
tokens only.

`/claims/*` is deliberately unauthenticated: the claim token _is_ the bearer
credential, and those routes are rate limited instead (see
[Rate limits](#rate-limits)).

### Sender wallet sign-in

Sender sign-in is a two-step, SEP-10-style challenge flow. The challenge is a
Stellar transaction that is never submitted to the network. Sign it with the
wallet transaction signer (for example Varial `signTransaction`) using the
network passphrase for the configured network (`STELLAR_NETWORK`).

#### `POST /auth/challenge`

Request a one-time challenge bound to the address and the configured SDK
domain. The challenge is stored server-side and expires after 5 minutes by
default (`AUTH_CHALLENGE_TTL_SECONDS`). This route is rate limited.

**Request**

```json
{
  "address": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
}
```

**Response `201`**

```json
{
  "challenge": "AAAAAgAAAAB...base64-transaction-xdr...AAAAAA==",
  "expiresAt": "2026-12-22T10:05:00.000Z"
}
```

**Errors:** `400` invalid Stellar address, `429` rate limited

#### `POST /auth/verify`

Submit the signed challenge. The service verifies the Ed25519 signature,
consumes the one-time nonce, and returns a short-lived sender JWT with
`sub` set to the signing address and `role` set to `sender`. The token expires
after about 1 hour by default (`SENDER_TOKEN_TTL_SECONDS`). This route is rate
limited.

**Request**

```json
{
  "address": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  "signedChallenge": "AAAAAgAAAAB...base64-signed-transaction-xdr...AAAAAA=="
}
```

**Response `201`**

```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresAt": "2026-12-22T11:00:00.000Z"
}
```

**Errors:** `400` invalid request body, `401` invalid, expired, reused or
address-mismatched challenge, `429` rate limited

## Accounts

### `POST /accounts`

Create an ephemeral escrow account and mint its initial claim link. The
claim token lifetime and rotation rules are described in
[Where the claim token comes from](#where-the-claim-token-comes-from).

**Request**

```json
{
  "fundingSource": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  "recovery_address": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  "amount": "100.0000000",
  "asset_code": "native",
  "expiresIn": 2592000,
  "metadata": { "integration_id": "webhook_123" }
}
```

| Field              | Required | Notes                                                                     |
| ------------------ | -------- | ------------------------------------------------------------------------- |
| `fundingSource`    | Yes      | Stellar public key funding the account. StrKey-validated.                 |
| `recovery_address` | Yes      | Where funds go if the account expires unclaimed.                          |
| `amount`           | Yes      | Decimal string. Issued assets allow at most 7 decimal places.             |
| `asset_code`       | No       | 1–12 uppercase alphanumerics. Use `native` for XLM.                       |
| `asset_issuer`     | No       | Required when `asset_code` is a non-native issued asset.                  |
| `expiresIn`        | No       | Seconds, 1 hour – 30 days. See [`expiresIn`](#createaccountdtoexpiresin). |
| `metadata`         | No       | Free-form object. Bounded and PII-stripped — see below.                   |

**Response `201`** — [`AccountResponseDto`](../src/modules/accounts/dto/account-response.dto.ts)

```json
{
  "accountId": "550e8400-e29b-41d4-a716-446655440000",
  "publicKey": "GABCD1234EFGH5678IJKL9012MNOP3456QRST7890UVWX1234YZAB5678",
  "claimUrl": "https://bridgelet.app/claim/abc123def456",
  "txHash": "abcd1234efgh5678ijkl9012mnop3456qrst7890uvwx1234yzab5678",
  "amount": "100.5000000",
  "asset": "native",
  "status": "PENDING_CLAIM",
  "expiresAt": "2026-03-26T10:00:00.000Z",
  "createdAt": "2026-02-26T10:00:00.000Z",
  "claimedAt": null,
  "metadata": { "integration_id": "webhook_123" }
}
```

`claimUrl` is returned when the account is created or rotated. Only a SHA-256
hash of the underlying claim token is persisted on the account, so it cannot be
retrieved through `GET` endpoints. Use `POST /accounts/:id/claim-link` to rotate
an existing link. When `POST /accounts` is called with an `Idempotency-Key`, the
response containing the original `claimUrl` is encrypted and retained for up to
24 hours so retries can replay it exactly; the cleanup job then purges it.

The ephemeral account's Stellar **secret key is never returned**. It is
encrypted at rest and only decrypted in-memory at redemption time.

**Issued assets (#991):** only assets on the server's per-network allowlist
(`SUPPORTED_ASSETS_<NETWORK>` / `SUPPORTED_ASSETS`, as `CODE:ISSUER` pairs) are
accepted; anything else returns `400 UNSUPPORTED_ASSET`. After the ephemeral
account is created, the SDK submits a `changeTrust` for the asset signed by the
ephemeral key before the account is reported ready for payment. Amounts for
issued assets may have at most 7 decimal places.

Sender tokens must send their own address (the token `sub`) as
`fundingSource`; a different `fundingSource` returns `400`. The stored
`senderAddress` is always taken from the token `sub`, never from the request
body.

**Idempotency (`Idempotency-Key` header):** optional on `POST /accounts` and
ignored by every other endpoint. It may contain 1–128 characters from letters,
digits, `.`, `_`, `:`, and `-`; any other value returns `400
INVALID_IDEMPOTENCY_KEY`. The key is scoped to the sender: the token `sub` for
sender tokens, or `fundingSource` for legacy admin tokens without a `sub`.
Keys are independent between senders.

- The first successful request stores the key, a SHA-256 hash of the request
  body, the resulting `accountId`, and an encrypted snapshot of the response.
- Retrying the same sender, key, and equivalent JSON body within 24 hours
  returns `201` with the original response (`accountId`, `claimUrl`, `txHash`,
  and the other fields unchanged) and creates no new account or event.
- Reusing the same sender and key with a different body returns `422
IDEMPOTENCY_KEY_REUSED`.
- While the first request is still being processed, a concurrent retry returns
  `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`; it never creates a second account. A
  retry after the first completes can replay its response.
- Once the 24-hour window expires, the same key may be reused as a new request.
  Expired records are purged by a background job.
- Omitting the header leaves account creation exactly as before: every request
  creates a new account.

**Errors:** `400` invalid input, invalid `Idempotency-Key`, unsupported asset, or
sender `fundingSource` mismatch · `401` missing/invalid API JWT · `409`
idempotent request still in progress · `422` idempotency key reused with a
different body · `429` rate limited

#### `metadata` handling

`metadata` is passed through
[`sanitizeMetadata`](../src/common/utils/metadata-sanitizer.util.ts) before
persistence:

- must serialise to **≤ 4096 bytes**;
- `__proto__`, `constructor` and `prototype` keys are dropped (prototype
  pollution);
- keys that look like PII (`email`, `phone`, `ssn`, `dob`, `address`, `name`,
  `passport`, `taxid`, …) are stripped case-insensitively.

Stripping is silent; exceeding the size limit is a `400`.

### `GET /accounts/:id`

Fetch the current lifecycle state of one account.

**Response `200`** — `AccountResponseDto`, same shape as `POST /accounts`.
`claimUrl` is `null` once the account has been claimed or expired.

Admin tokens can read every account. Sender tokens can read only accounts they
own; another sender's account is reported as `404`, not `403`. Legacy rows with
a null `senderAddress` are admin-only.

**Errors:** `401` · `404` not found, soft-deleted, or not owned by the sender

### `GET /accounts/:id/events`

Fetch the append-only lifecycle audit trail for one account. Uses the same
authentication and visibility rules as `GET /accounts/:id`; unknown and
soft-deleted accounts return `404`.

**Response `200`** - `AccountEventResponseDto[]`, oldest first.

```json
[
  {
    "id": "3c9d8f7e-1b2a-4c5d-8e9f-0a1b2c3d4e5f",
    "accountId": "8f14e45f-ceea-467f-a8ba-1a2b3c4d5e6f",
    "type": "created",
    "txHash": null,
    "details": { "amount": "25.0000000", "assetCode": "USDC" },
    "createdAt": "2026-11-09T12:00:00.000Z"
  }
]
```

Event types are `created`, `contract_deployed`, `funded`, `claim_started`,
`claimed`, `claim_failed`, `partial_sweep`, `expired`, `reclaimed`, and
`failed`. `reclaimed` is written once the terminal account's trustline is
removed, its reserve is merged, and its encrypted secret is cleared.
`details` is sanitized before persistence: secrets, claim tokens, raw
destinations, and IP addresses are redacted. Claim lifecycle event `details`
(`claim_started`, `partial_sweep`, `claimed`, `claim_failed`) also include
`destinationType`: `account` for a classic `G...` destination or `contract`
for a `C...` destination. This metadata is preserved while
`destinationAddress` remains redacted.

### `POST /accounts/:id/claim-link`

Rotate the claim link for an account. This mints a fresh claim token, replaces
the stored `claimTokenHash`, and returns the new `claimUrl` once. The previous
link is no longer valid after the request succeeds.

Admin tokens can rotate any account; sender tokens can rotate only accounts
they own. Unknown, soft-deleted, and another sender's accounts all return
`404`. Rotating legacy rows with a null `senderAddress` is admin-only.

Rotation is allowed only while the account status is `pending_payment` or
`pending_claim`, and is serialized with claim redemption through a row lock.
Other statuses (`initializing`, `claiming`, `partial_sweep`, `claimed`,
`expired`, `failed`) return `409` with code `ACCOUNT_NOT_ROTATABLE` and leave
the current link unchanged. The token and URL are never logged, and `GET`
endpoints continue to return only a masked `claimUrl` placeholder.

**Response `201`**

```json
{
  "claimUrl": "https://bridgelet.app/claim/eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"
}
```

**Errors:** `401` missing/invalid API JWT, `404` unknown, soft-deleted, or not
owned by the sender, `409` account status is not rotatable, `429` per-account
rate limit exceeded (5 requests / 60s).

### `GET /accounts`

Owner-scoped listing with pagination. Admin tokens see all accounts; sender
tokens see only accounts owned by their token `sub`.

| Query param | Default | Notes                                                      |
| ----------- | ------- | ---------------------------------------------------------- |
| `limit`     | `50`    | Max `100`                                                  |
| `offset`    | `0`     | Records to skip                                            |
| `status`    | —       | Filter by [`AccountStatus`](./account-status-reference.md) |

**Response `200`** — `AccountsListResponseDto`

```json
{
  "accounts": [
    /* AccountResponseDto[] */
  ],
  "total": 150
}
```

`total` is the count _before_ pagination is applied.

### `CreateAccountDto.expiresIn`

`expiresIn` (seconds, integer) is the client-supplied lifetime of the
ephemeral account. Internally it is converted to `expiry_ledger`, the u32
ledger sequence the `bridgelet-core` contract expects:

```
expiry_ledger = current_ledger + (expiresIn / 5)
```

**Assumption:** Stellar ledgers close roughly every 5 seconds on average, so
dividing the requested lifetime (in seconds) by 5 approximates the number of
ledgers that will elapse. This is an approximation, not a guarantee — actual
ledger close times vary with network conditions, so `expiry_ledger` should
be treated as a best-effort deadline rather than an exact timestamp.

`current_ledger` is read from the latest Horizon/Soroban RPC response at the
time the account is created.

> This formula currently also appears in `README.md` under the temporary
> workarounds section (see "Ledger Expiry Conversion"). Once that section is
> removed, this page becomes the single source of truth — keep this doc in
> sync if the underlying conversion implementation changes.

Note that the account's `expiresAt` and the claim token's own expiry
(`CLAIM_TOKEN_EXPIRY`, default 30 days) are **independent** clocks. A claim
token can still be cryptographically valid after its account has expired; in
that case verification is rejected explicitly rather than failing later in the
sweep path. See [`expires-at-scope.md`](./expires-at-scope.md).

## Claims

All `/claims/*` routes are unauthenticated and rate limited. See
[Rate limits](#rate-limits).

### `POST /claims/verify`

Check whether a claim token is still valid and claimable, without moving
funds. Useful for a "claim page" that should show the amount before the user
commits.

**Request**

```json
{ "claimToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..." }
```

**Response `200`**

```json
{
  "valid": true,
  "accountId": "4ebae33b-5b93-424c-858d-d79afc708af5",
  "amount": "100.0000000",
  "asset": "native",
  "expiresAt": "2026-02-21T10:30:00.000Z"
}
```

**Errors:** `400` account not funded / still initialising · `401` invalid or
expired token · `409` already claimed · `429` rate limited

### `POST /claims/redeem`

Sweep the account's funds to `destinationAddress`. **This moves real
on-chain funds** and is the highest-value route in the API.

**Request**

```json
{
  "claimToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "destinationAddress": "GBBD47UZQ5YLQYYTWTCB7X3DUEEVZMDVGFBRNZPMZDWQWKCFN3EOZQKQ"
}
```

**Response `201`** — success

```json
{
  "success": true,
  "txHash": "571a84bc59fefb3fd17fe167b9c76286e83c31972649441a2d09da87f5b997a7",
  "amountSwept": "100.0000000",
  "asset": "native",
  "destination": "GBBD47UZQ5YLQYYTWTCB7X3DUEEVZMDVGFBRNZPMZDWQWKCFN3EOZQKQ",
  "sweptAt": "2026-01-14T17:49:20.265Z"
}
```

A `201` with `success: false` and `isPartial: true` means the on-chain
contract authorised the sweep but the payout did not settle. The account is
left in `PARTIAL_SWEEP`; **retry with the same token** and it will resume
without re-authorising. Do not mint a new account in this state. The retry
uses the same payout path as the original destination.

Redeeming an already-redeemed token is idempotent and returns the original
result with `message: "Claim was already redeemed"`.

**Destination rules (#1292, #1293).** Classic `G...` account destinations are
always accepted and are paid with a Horizon payment. Stellar contract
destinations (`C...`) are accepted only when
`CLAIM_ALLOW_CONTRACT_DESTINATIONS=true`; otherwise they return `400
CONTRACT_DESTINATIONS_DISABLED`. When enabled, a `C...` destination skips the
classic issued-asset trustline check, is verified through Soroban RPC (a
missing contract returns `422 DESTINATION_CONTRACT_NOT_FOUND` before any
contract call, leaving the account retryable in `PENDING_CLAIM`), and is paid
from the temporary account with a SAC `transfer` invocation. The temporary
account pays the transfer fee; the recipient pays nothing. Muxed `M...`
destinations and malformed addresses are rejected. The `sweep.completed`
webhook and claim account events include `destinationType` (`account` or
`contract`).

**Errors:** `400` invalid destination, `CONTRACT_DESTINATIONS_DISABLED`, or not
yet funded · `401` invalid or expired token · `409` already being processed ·
`422` destination contract not found (`DESTINATION_CONTRACT_NOT_FOUND`), or a
classic `G...` destination missing a trustline or with too low a limit for the
account's issued asset (`DESTINATION_MISSING_TRUSTLINE` /
`DESTINATION_TRUSTLINE_LIMIT_EXCEEDED`) · `429` rate limited

For issued assets, a classic `G...` destination must already trust the exact
issuer with enough limit before the claim is attempted. The check runs before
the sweep contract is called; the account stays retryable in `PENDING_CLAIM`,
so the recipient can add the trustline and retry with the same token. This
trustline check does not apply to `C...` contract destinations.

### `POST /claims/smart-account/relay`

Sponsor a claim-gated smart-account deployment through the configured relayer.
The route is unauthenticated like the other `/claims/*` routes: the valid
`PENDING_CLAIM` claim token is the credential.

This route **does not exist** (`404`) unless
`CLAIM_ALLOW_CONTRACT_DESTINATIONS=true` and all of `SMART_ACCOUNT_WASM_HASH`,
`RELAYER_URL`, `RELAYER_API_KEY`, and a positive integer
`SPONSORSHIP_DAILY_LIMIT` are configured. A `404` is not a claim failure.

**Request**

```json
{
  "claimToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "transactionXdr": "AAAAAgAAAAB..."
}
```

The transaction must be a plain signed `Transaction` (not a fee-bump envelope)
with exactly one `invokeHostFunction` operation whose host function is
`CreateContractV2`, deploying the configured WASM hash. Transactions are capped
at 140,000 base64 characters / 100 KiB decoded XDR and an inner fee of
1,000,000 stroops. Deployments are sponsored at most once per claim account, and
the daily cap counts reserved attempts (including failed relayer attempts).

`RELAYER_URL` is the complete relayer transactions endpoint URL, for example
`https://relayer.example.com/api/v1/relayers/<id>/transactions`.
`RELAYER_API_KEY` is sent only as a bearer token to that URL.

**Response `201`**

```json
{
  "success": true,
  "txHash": "571a84bc59fefb3fd17fe167b9c76286e83c31972649441a2d09da87f5b997a7",
  "transactionId": "relayer-tx-1",
  "status": "submitted"
}
```

`txHash`, `transactionId`, and `status` are included only when returned by the
relayer.

**Errors:** `400` invalid transaction or claim token · `401` invalid or expired
claim token · `404` route disabled or sponsor configuration incomplete · `409`
claim already redeemed or sponsorship already used · `429` IP/claim rate limit
or daily sponsorship limit reached · `502` relayer submission failed (the
reservation is still consumed)

### `GET /claims/:id`

Fetch a recorded claim by its ID.

**Response `200`**

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "accountId": "660e8400-e29b-41d4-a716-446655440000",
  "destinationAddress": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  "amountSwept": "100.0000000",
  "asset": "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  "sweepTxHash": "571a84bc59fefb3fd17fe167b9c76286e83c31972649441a2d09da87f5b997a7",
  "claimedAt": "2026-01-14T17:49:20.265Z"
}
```

**Errors:** `404` not found

### Where the claim token comes from

> There is **no `POST /claims/initiate` route.** An earlier version of the
> README's "Key Endpoints" table listed one; the endpoint does not exist in the
> codebase and the table has been corrected.

The initial claim token is minted as a side effect of `POST /accounts` and
returned once, in that response's `claimUrl`. The account owner or an admin can
rotate it with `POST /accounts/:id/claim-link`, which returns a fresh
`claimUrl` once and invalidates the previous link. The end-user presents the
token to `POST /claims/verify` and `POST /claims/redeem`; the service never
reveals a stored token through `GET` routes.

## Webhooks

Event names and payload shapes are catalogued in
[`webhook-events.md`](./webhook-events.md). Signature verification is covered
in [`webhook-verification.md`](./webhook-verification.md).

### `GET /webhooks`

List **active** webhook subscriptions. Soft-deleted and paused subscriptions
are excluded.

| Query param | Default | Notes           |
| ----------- | ------- | --------------- |
| `limit`     | `50`    | Max `100`       |
| `offset`    | `0`     | Records to skip |

**Response `200`**

```json
{
  "webhooks": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "url": "https://api.example.com/hooks",
      "events": ["account.created", "sweep.completed"],
      "isActive": true,
      "description": "Payroll completion hook",
      "lastTriggeredAt": "2026-02-26T10:31:00.000Z",
      "createdAt": "2026-02-26T10:00:00.000Z"
    }
  ],
  "total": 1
}
```

`total` is the count of active subscriptions before pagination.

### `POST /webhooks`

Register a subscription.

**Request**

```json
{
  "url": "https://api.example.com/hooks",
  "events": ["account.created", "sweep.completed"],
  "secret": "my-webhook-secret",
  "description": "Payroll completion hook"
}
```

| Field         | Required | Notes                                                                      |
| ------------- | -------- | -------------------------------------------------------------------------- |
| `url`         | Yes      | Must be `https` and pass SSRF checks (no loopback/private hosts).          |
| `events`      | Yes      | See the [event catalogue](./webhook-events.md).                            |
| `secret`      | No       | ≥ 16 chars, `[A-Za-z0-9_-]` only. See [Webhook secrets](#webhook-secrets). |
| `description` | No       | Free text.                                                                 |

**Response `201`** — `WebhookResponseDto` (never includes `secret`)

**Errors:** `400` invalid input / unsafe URL · `401` · `429`

### `PUT /webhooks/:id`

Update a subscription. Every field is optional; omitted fields are left
unchanged.

**Request** — any subset of:

```json
{
  "url": "https://api.example.com/hooks-v2",
  "events": ["account.created"],
  "description": "Updated description",
  "isActive": false,
  "secret": "a-new-signing-secret-32chars"
}
```

`isActive` toggles delivery without deleting the subscription — use it to
temporarily pause a webhook. `secret` rotates the signing key immediately;
there is no grace period during which both old and new secrets are accepted,
so update your verifier in the same deploy.

**Response `200`** — `WebhookResponseDto`

**Errors:** `400` · `401` · `404` unknown id

### `DELETE /webhooks/:id`

This is a **soft delete**, not a hard delete. The handler sets the
webhook's `isActive` column to `false` and saves the row — it does not
remove it from the `webhooks` table (see
`WebhooksService.remove()` in `src/modules/webhooks/webhooks.service.ts`).

Consequences:

- The row (and its `id`) continue to exist and keep any foreign-key
  relationships, so existing `webhook_deliveries` history for it is
  preserved.
- `GET /webhooks` (`findAll()`) only returns webhooks where
  `isActive: true`, so a deleted webhook disappears from listings even
  though its row still exists.
- Deactivated webhooks stop receiving new deliveries, since
  `triggerEvent()` only queries webhooks with `isActive = true`.
- To bring a deleted webhook back, `PUT /webhooks/:id` with
  `{ "isActive": true }`.
- There is currently no endpoint to hard-delete a webhook row or purge
  its delivery history.

**Response `200`** (empty body)

**Errors:** `401` · `404` unknown id

### Webhook secrets

`secret` is used to compute the `X-Bridgelet-Signature` HMAC on outbound
deliveries. It is **write-only**:

- it is accepted on create and on update;
- it is never present in any `WebhookResponseDto`, so it cannot be read back
  through `GET`/`POST`/`PUT`;
- if you lose it, rotate it with `PUT /webhooks/:id` — there is no way to
  recover the current value.

If no secret is set, deliveries are still sent but signed with an empty key.
Treat those as unverifiable; always set a secret.

See [`webhook-verification.md`](./webhook-verification.md) for a worked
verification example.

## Health

`GET /health` - unauthenticated liveness/readiness probe. Always returns `200`
with a JSON body; `status` is `"ok"` or `"degraded"`.

```json
{
  "status": "ok",
  "timestamp": "2026-03-26T10:15:00.000Z",
  "services": {
    "database": {
      "healthy": true,
      "poolExhausted": false
    },
    "paymentMonitor": {
      "healthy": true,
      "lastProcessedAt": "2026-03-26T10:14:55.000Z",
      "secondsSinceLastEvent": 5,
      "thresholdMs": 300000
    },
    "stellar": "ok",
    "soroban": "ok"
  }
}
```

`status` becomes `"degraded"` if the database pool is unhealthy or the payment
monitor has not processed a Horizon event within
`PAYMENT_MONITOR_LAG_THRESHOLD_MS` (default 5 minutes). See
[Monitoring and Alerts](./monitoring-and-alerts.md) for the Prometheus metrics
and alert rules.

## Rate limits

All routes sit behind a global throttler (`API_RATE_LIMIT`, default
`100` requests / 60s). Claim, claim-link rotation and sender auth routes carry
**explicitly tighter, route-level limits** because they accept raw bearer
tokens, issue credentials or move funds:

| Route                              | Limit                         | Window | Rationale                               |
| ---------------------------------- | ----------------------------- | ------ | --------------------------------------- |
| `POST /auth/challenge`             | 10                            | 60s    | Challenge issuance rate limit           |
| `POST /auth/verify`                | 5                             | 60s    | Signature guessing guard                |
| `POST /claims/verify`              | 10                            | 60s    | Probe/endpoint-enumeration guard        |
| `POST /claims/redeem`              | 5                             | 60s    | Bearer-secret brute-force guard         |
| `POST /claims/smart-account/relay` | 5 per IP, 3 per claim account | 60s    | Sponsorship abuse / relayer spend guard |
| `POST /accounts/:id/claim-link`    | 5                             | 60s    | Per-account rotation abuse guard        |
| everything else                    | `API_RATE_LIMIT`              | 60s    | App-wide default                        |

The claim-link rotation limit is tracked per account ID. Exceeding a limit
returns `429`. The redeem limit is the important one: a claim
token is a bearer secret, so an attacker who can guess or replay tokens has a
direct path to on-chain funds. Clients should treat `429` as retryable with
backoff, and should not retry a redemption more than a handful of times.

## Errors

Errors use the standard Nest shape:

```json
{
  "statusCode": 400,
  "message": "destinationAddress must be a valid Stellar address (starts with G and is 56 characters long)",
  "error": "Bad Request"
}
```

`message` may be an array of strings when multiple validation constraints fail
on the same field. Every request is assigned an `X-Request-Id` (also echoed in
the response body by the request-id middleware), which is the identifier to
quote when reporting a problem.
