# Documentation and audit checklist

Repeatable checks to run before each release. Unticked items have not been verified.

## Webhook events (#1206)

- [ ] Every event name passed to `webhooksService.triggerEvent(...)` is listed in `docs/webhook-events.md`.
- [ ] Each listed event has its payload shape documented.

## API reference (#1205)

- [ ] Every route in the README "Key Endpoints" table has a section in `docs/api-reference.md`.
- [ ] Each section has request and response examples, including `PUT /webhooks/:id` and `POST /claims/initiate`.

## Security audit findings (#1204)

- [ ] Every finding in `SECURITY_AUDIT.md` links to an issue or pull request.
- [ ] `SECURITY.md` shows the date of the last completed review.
- Suggested cadence: every six months, and after any change to crypto, auth or sweeps.

## Metrics specs (#1203)

- [ ] Specs read the resulting value from the Prometheus registry with `.get()`.
- [ ] Label values and histogram buckets are asserted, not only that `.inc()` or `.observe()` was called.
