# Claim input and expiry rules

Target behaviour. This is a specification, not a record of what is implemented.

## Token expiry (#1234)

- `CLAIM_TOKEN_EXPIRY` defaults to 30 days, which can outlive an ephemeral account.
- A token should be rejected once its account has expired, even if the token itself is still valid.
- Prefer a token lifetime equal to the shorter of the default and the account's remaining life.

## Redemption rate limit (#1233)

- `POST /claims/redeem` needs an explicit throttle, stricter than the global default.
- Test: repeated invalid attempts from one client end in HTTP 429.

## Metadata rules (#1232)

- Reject the keys `__proto__`, `constructor` and `prototype` at every depth.
- Enforce a maximum total size and nesting depth.
- Never store secrets, seeds or tokens in metadata.

## Public key validation (#1231)

- A valid key has 56 base32 characters, starts with `G` and has a correct CRC16 checksum.
- Test: changing any single character of a valid key must make it invalid.
- Secret keys (`S...`) and muxed accounts (`M...`) must be rejected.
