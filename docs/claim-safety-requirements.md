# Claim safety requirements

Target behaviour for the claims module. This is a specification, not a record of what is implemented.

## Concurrent redemption (#1254)

- Two simultaneous `POST /claims/redeem` calls for one token must result in at most one sweep.
- Guard the state change with a row lock or a conditional update, and check the affected row count.
- Test: send both calls together, then assert one success and one sweep.

## Claims and deleted accounts (#1253)

- A soft delete only sets `deletedAt`, so foreign key `ON DELETE` rules do not run.
- Claims should therefore be kept as history when the parent account is soft-deleted.
- A hard delete does run the foreign key rule; prefer `RESTRICT` to protect claim history.

## Verification response (#1252)

- The response must never include a secret key, the raw token or the token hash.
- Test the serialized keys against an exact allow-list so new entity fields cannot leak.

## Initiating claims (#1251)

- `POST /claims/initiate` needs its own throttle, stricter than the global default.
- Responses should not reveal whether an account exists.
