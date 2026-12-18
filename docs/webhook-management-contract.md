# Webhook management contract

Target behaviour for integrators and maintainers. This is a specification, not a record of what is implemented.

## Deleting (#1238)

- `DELETE /webhooks/:id` should deactivate the webhook (`isActive=false`) and keep its delivery history.
- Deactivated webhooks are not listed and receive no further deliveries.

## Updating (#1237)

- `PUT /webhooks/:id` should support `isActive` (pause or resume) and `secret` (rotation).
- Fields that cannot be updated should be rejected, not silently ignored.

## Signing (#1236)

- Sign the raw request body with HMAC-SHA256, using the webhook secret as the key.
- Send the hex digest in a request header, with a timestamp covered by the signature.
- Receivers should compare signatures in constant time and reject old timestamps.
- The header name must be added to `docs/webhook-events.md` before integrators rely on it.

## Secrets (#1235)

- Require at least 32 printable ASCII characters with no spaces.
- Never return the secret from list or get endpoints.
