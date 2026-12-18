# Account state and claim invariants

Intended behaviour. The diagram is a proposed model and should be checked against the code.

## Status transitions (#1247)

```mermaid
stateDiagram-v2
  INITIALIZING --> PENDING_PAYMENT
  INITIALIZING --> FAILED
  PENDING_PAYMENT --> CLAIMING: funded, redemption started
  CLAIMING --> PARTIAL_SWEEP
  CLAIMING --> FAILED
```

Other statuses, including the successful end state, are still to be added from `AccountStatus`.

## Metadata limits (#1248)

- Cap size and nesting depth in `CreateAccountDto`, before `sanitizeMetadata()` runs.

## Sweep webhooks (#1249)

- Each redemption fires exactly one of `sweep.completed` or `sweep.failed`, exactly once.

## Claim lookup (#1250)

- Lookups by `claimTokenHash` should use an index. Check with `EXPLAIN` on a populated table.
- Small tables may still show a sequential scan, because the planner finds it cheaper.
