# SPIKE-1: payout to a `C...` destination on testnet (#1291)

## Verdict

**GO for native XLM.** On Stellar testnet, the existing Bridgelet flow created and
funded an ephemeral account and its contract, `PaymentMonitorService` detected and
recorded a native XLM payment, `SweepController.execute_sweep` accepted a
smart-account `C...` destination with a signature from the existing authorized
signer, and the native SAC `transfer` from the ephemeral classic account to that
`C...` address succeeded inside the 2 XLM funding envelope.

The optional issued-asset repeat reached `record_payment` and `execute_sweep` but
the SAC `transfer` to the trustline-less smart-account contract failed simulation
with `HostError: Error(Storage, MissingValue)`. This does not block the native-XLM
go call.

No application code was changed. The spike is standalone under `scripts/spikes/`
and imports the built `dist/` services to exercise the real SDK code paths.

## Smart-account-kit

- Version: `smart-account-kit@0.11.1`
- Spike-local `@stellar/stellar-sdk`: `17.4.0` (root app still pins `17.2.1`)
- Node: `v24.18.0`
- Config used:
  - RPC: `https://soroban-testnet.stellar.org`
  - Network passphrase: `Test SDF Network ; September 2015`
  - Account WASM hash: `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
  - WebAuthn verifier: `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`
  - Relayer proxy: `https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev`
  - Storage: `MemoryStorage`
  - `rpId`: `bridgelet-spike.local`; `allowedOrigins`: `https://bridgelet-spike.local`
  - Custom software WebAuthn callbacks returned a newly generated P-256 key as a
    65-byte uncompressed base64url public key at `response.publicKey`, with a
    random base64url credential ID.
- Deployment call: `kit.createWallet('Bridgelet Spike', 'spike@bridgelet.local', { autoSubmit: true })`
- Result:
  - Contract: `CD6FZ374QZKZVBFYR63ELSPSKG5NH2Z5SZZQIEGAWW4TXEL67WPWELSB`
  - Credential ID: `1AZp9OcoexnD8KHJg9oKgRxarCLuWIPXiSYWJaDF6Hk`
  - Deployment tx: `24c6559408f4cd5c0bfbf2e5dc924c797e6d61802e0330277fe7c9f9d8ac4927`
  - Ledger: `6397342`
  - Fee charged: `142331` stroops (`0.0142331` XLM), max fee `166569` stroops
  - Transaction source account: `GBUONZCITJ3ODYCA442IR2DDJVRP2TQGZRMCE6KKRWUE2FMKV5ZFS6CH`
  - Fee account: `GCNJB6V5YIODDSSCWXZ2VOKMRPRVZ2V723RRQS6STXE6NWTGVOJY35CN`
- Sponsorship mechanism that worked: **public relayer proxy + fee bump**. The
  relayer accepted the deployment with `autoSubmit: true`; Horizon reports a
  different fee account from the transaction source account, so the relayer paid
  the fee and the smart account required no XLM funding. `autoFund` was not used.

## Re-run

The script uses the existing testnet contracts and defaults below; override with
`SPIKE_*` env vars if needed. It creates a random master account via Friendbot and
derives all other funding from it. No `.env` or database is required.

```powershell
npm ci --prefix scripts/spikes
npm run build
node scripts/spikes/payout-to-contract-spike.mjs
```

Full machine-readable output is written to `scripts/spikes/last-run.json`.

Defaults:

- Horizon: `https://horizon-testnet.stellar.org`
- Soroban RPC: `https://soroban-testnet.stellar.org`
- SweepController: `CAJB4RRM5JRPXLITC5JUA7Q3LU2WQJDRPXVKMORXWHJJBPZRYWDJ5V4S`
- EphemeralAccount WASM hash: `5e667ea0687341bdccc81538492143b573777dd04b2450cdeb89b02cee62c58e`
- Authorized signer: `GALKY6OWILRTVRUW5ARMY4LVVV652VMHVHOYW2KCMQGLXAZKDK2L7VMB`
- Native SAC: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

## Native XLM run

- Ephemeral classic account: `GCVAEG537T6PWZPIPFZ2ZSMGRSASFWDTRWDTBTD4272NFFRPJ7EZ6JOS`
- EphemeralAccount contract: `CAXNGUAKOOECMWUIWUAFRD3GMVENZNEWELG7SB6JFG6STQWK3GESUUS3`
- Payment: `0.5` XLM; ephemeral balance `2.0` XLM before payment.

| Step                                           | Tx hash                                                            |  Ledger | Fee charged (XLM) |
| ---------------------------------------------- | ------------------------------------------------------------------ | ------: | ----------------: |
| Create ephemeral account                       | `710673907822c49f97f3d753ab983517c874c354d9bc15e4f79e51e0163a23f8` | 6397346 |         0.0000100 |
| Deploy contract                                | `fe53e2bdbfbbda8811d207eb60f5564ceb31b642272d3f1452052acd862b8891` | 6397347 |         0.0017972 |
| Initialize contract                            | `aa047fd408addc6c2214db7a0fb672131a859687c11463d7009bab53cd42a28a` | 6397348 |         0.0090048 |
| Inbound 0.5 XLM payment                        | `dc6fe9bb3ac46021ce04271cf89cf2accde224e10863e05cba5d867978102c62` | 6397349 |         0.0000100 |
| `record_payment` via `PaymentMonitorService`   | `c2baffafcf44ff1bb1c140637cb51f2ebda295828a064283a8ec01ddaf446b`   | 6397350 |         0.0031234 |
| `execute_sweep` to `C...` via signer           | `859368ba27fbd4f6736f79eb44c087b4c8d8b515c2d57e350d157cf4aed76ea4` | 6397351 |         0.0048657 |
| Native SAC `transfer` from ephemeral to `C...` | `13530d8d631a66ea137a8318272518d6bc9d371d875b50411aacd724b2f7f75a` | 6397353 |         0.0128816 |

Check results:

- Monitor detected the inbound payment and `processPayment` called the real
  `StellarService.recordPayment`; account state became `payment_received: true`,
  `payment_count: 1`, status `1`.
- `SweepController` accepted `CD6F...` using nonce `14` and the existing signer;
  nonce advanced to `15` (then `16` after the issued-asset sweep), and the
  ephemeral account status became `2` (swept).
- Native SAC transfer used `simulate -> assemble -> sign -> send -> poll`, ended
  `SUCCESS`.
  - Simulation/resource estimate: `242286` CPU instructions, disk read `144`
    bytes, write `368` bytes, read-only footprint `1`, read-write footprint `2`,
    min resource fee `151967` stroops (`0.0151967` XLM).
  - Actual fee charged: `128816` stroops (`0.0128816` XLM); transaction max fee
    `152067` stroops.
- SAC balance read for the destination contract went from `0` to `0.5` XLM.
- Ephemeral balance: `2.5` XLM before the SAC transfer (2.0 initial + 0.5
  payment), `1.9871184` XLM after paying the 0.5 XLM transfer and
  `0.0128816` XLM fee. The fee fits well inside the 2 XLM funding and leaves
  ~`0.987` XLM above the 1 XLM base reserve. The ephemeral account paid only the
  SAC transfer fee; creation/sweep/resource fees were paid by the funding and
  signer accounts.

## Issued-asset attempt (optional)

- Custom test asset: `SPIKE:GDOLTTBBMXB6MAJLXBPLMIWKH4CEJWYGC4WUZCSM7KFOZUCNQE5FU6AI`
- Ephemeral contract: `CCPNU4PHZM3QK4JFWKOYKCLHDUU2IQLALL2FUYWDXGLK3O3DLHFTRX6Y`
- Ephemeral trustline was created and sender paid `5` SPIKE; the monitor detected
  it, `record_payment` succeeded
  (`237a5449f33b74cad54472b7d599021cfcc5a15126da256ea33d14041c336a70`), and
  `execute_sweep` to the `C...` destination succeeded
  (`8a2582ab36a0d084c05f786be703a80f0d8f2d14e408dd6f5a069c0df7f1ccac`, nonce
  15 -> 16).
- The SAC `transfer` of `5` SPIKE from the ephemeral account to the smart-account
  contract failed during simulation with
  `HostError: Error(Storage, MissingValue)`. The ephemeral account held `5`
  SPIKE and the destination contract had no SPIKE balance/trustline entry, which
  matches the issue's note that the contract destination holds no trustline.
  This is the recorded failure; it does not affect the native-XLM go decision.

## Go criteria

- Controller accepts a `C...` destination: **PASS** (`execute_sweep` tx
  `859368...` succeeded; nonce incremented).
- Native SAC transfer from temporary account to `C...` succeeds and fee fits
  inside 2 XLM reserve with room to spare: **PASS** (tx `13530d...` succeeded;
  fee `0.0128816` XLM; remaining `1.9871184` XLM).
- Smart account can be deployed with sponsored fees: **PASS** (tx `24c655...`,
  relayer fee bump, fee account differed from source account).
- Optional issued-asset transfer to trustline-less `C...` destination: **FAIL**
  at SAC transfer simulation with `Storage, MissingValue`; not a native-XLM go
  blocker.
