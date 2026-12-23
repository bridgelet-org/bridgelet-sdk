import { randomBytes, webcrypto } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigService } from '@nestjs/config';
import * as StellarSdk from '@stellar/stellar-sdk';
import { SmartAccountKit, MemoryStorage } from 'smart-account-kit';
import { StellarService } from '../../dist/modules/stellar/stellar.service.js';
import { ContractProvider } from '../../dist/modules/sweeps/providers/contract.provider.js';
import { PaymentMonitorService } from '../../dist/modules/payment-monitor/payment-monitor.service.js';

const {
  Asset,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} = StellarSdk;
const { Api } = StellarSdk.rpc;

const HORIZON_URL =
  process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
const SOROBAN_RPC_URL =
  process.env.STELLAR_SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org';
const NETWORK = 'testnet';
const NETWORK_PASSPHRASE = Networks.TESTNET;
const FRIENDBOT_URL = 'https://friendbot.stellar.org';

const SWEEP_CONTROLLER_CONTRACT_ID =
  process.env.SPIKE_SWEEP_CONTROLLER_CONTRACT_ID ??
  'CAJB4RRM5JRPXLITC5JUA7Q3LU2WQJDRPXVKMORXWHJJBPZRYWDJ5V4S';
const EPHEMERAL_ACCOUNT_WASM_HASH =
  process.env.SPIKE_EPHEMERAL_WASM_HASH ??
  '5e667ea0687341bdccc81538492143b573777dd04b2450cdeb89b02cee62c58e';
const AUTHORIZED_SIGNER_SEED =
  process.env.SWEEP_SIGNING_KEY_SEED ??
  'd06108fa393494747d37380f0b8a044d641c0e8c325f622fd3dacaff7376febd';
const AUTHORIZED_SIGNER_PUBLIC_KEY =
  'GALKY6OWILRTVRUW5ARMY4LVVV652VMHVHOYW2KCMQGLXAZKDK2L7VMB';
const SMART_ACCOUNT_WASM_HASH =
  process.env.SPIKE_SMART_ACCOUNT_WASM_HASH ??
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
const WEBAUTHN_VERIFIER_ADDRESS =
  process.env.SPIKE_WEBAUTHN_VERIFIER ??
  'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const RELAYER_URL =
  process.env.SPIKE_SMART_ACCOUNT_RELAYER_URL ??
  'https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev';

const NATIVE_ASSET = Asset.native();
const NATIVE_SAC_ID = NATIVE_ASSET.contractId(NETWORK_PASSPHRASE);
const NATIVE_PAYMENT_AMOUNT = '0.5';
const ISSUED_CODE = 'SPIKE';
const ISSUED_PAYMENT_AMOUNT = '5';
const ACCOUNT_EXPIRES_IN_SECONDS = 3600;

const horizon = new StellarSdk.Horizon.Server(HORIZON_URL);
const rpc = new StellarSdk.rpc.Server(SOROBAN_RPC_URL);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const reportPath =
  process.env.SPIKE_REPORT_PATH ?? path.join(scriptDir, 'last-run.json');

function toStroops(amount) {
  const [whole, fraction = ''] = amount.split('.');
  const padded = fraction.padEnd(7, '0').slice(0, 7);
  return BigInt(whole) * 10_000_000n + BigInt(padded);
}

function stroopsToXlm(stroops) {
  const value = BigInt(stroops);
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 10_000_000n;
  const fraction = (absolute % 10_000_000n).toString().padStart(7, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function jsonReplacer(_key, value) {
  return typeof value === 'bigint' ? value.toString() : value;
}

function findHash(value, seen = new Set()) {
  if (typeof value === 'string') {
    return /^[0-9a-f]{64}$/i.test(value) ? value : undefined;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return undefined;
  seen.add(value);
  for (const nested of Object.values(value)) {
    const found = findHash(nested, seen);
    if (found) return found;
  }
  return undefined;
}

async function serverGetAccount(publicKey) {
  try {
    return await horizon.loadAccount(publicKey);
  } catch (error) {
    if (error instanceof StellarSdk.NotFoundError) return null;
    throw error;
  }
}

async function submitClassic(sourceKeypair, buildOperation) {
  const source = await horizon.loadAccount(sourceKeypair.publicKey());
  const transaction = new TransactionBuilder(source, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(buildOperation())
    .setTimeout(60)
    .build();
  transaction.sign(sourceKeypair);
  return horizon.submitTransaction(transaction);
}

async function fundWithFriendbot(publicKey) {
  const response = await fetch(
    `${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`,
  );
  if (!response.ok) {
    throw new Error(
      `Friendbot failed for ${publicKey}: ${response.status} ${await response.text()}`,
    );
  }
  const body = await response.json();
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await serverGetAccount(publicKey)) {
      return { hash: body.hash ?? null, ledger: body.ledger ?? null };
    }
    await sleep(1000);
  }
  throw new Error(`Friendbot-funded account ${publicKey} did not appear`);
}

async function ensureCreatedFromMaster(master, destination, startingBalance) {
  if (await serverGetAccount(destination)) return null;
  const result = await submitClassic(master, () =>
    Operation.createAccount({ destination, startingBalance }),
  );
  return result.hash;
}

async function accountBalances(publicKey) {
  const account = await serverGetAccount(publicKey);
  if (!account) return null;
  return account.balances.map((balance) => ({
    assetType: balance.asset_type,
    assetCode: balance.asset_code ?? 'XLM',
    assetIssuer: balance.asset_issuer ?? null,
    balance: balance.balance,
  }));
}

async function latestTransactionForAccount(publicKey) {
  const page = await horizon
    .transactions()
    .forAccount(publicKey)
    .order('desc')
    .limit(5)
    .call();
  return page.records[0]?.hash ?? null;
}

async function collectNewTransactions(
  publicKey,
  previousHash,
  minimumCount,
  timeoutMs = 45_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = await horizon
      .transactions()
      .forAccount(publicKey)
      .order('desc')
      .limit(20)
      .call();
    const collected = [];
    for (const record of page.records) {
      if (record.hash === previousHash) break;
      collected.push(record);
    }
    if (collected.length >= minimumCount) {
      return collected.reverse();
    }
    await sleep(1000);
  }
  throw new Error(
    `Expected ${minimumCount} new Horizon transactions for ${publicKey} within ${timeoutMs}ms`,
  );
}

async function waitForNewTransaction(
  publicKey,
  previousHash,
  timeoutMs = 45_000,
) {
  const collected = await collectNewTransactions(
    publicKey,
    previousHash,
    1,
    timeoutMs,
  );
  return collected[collected.length - 1];
}

async function transactionSummary(hash) {
  if (!hash) return null;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const record = await horizon.transactions().transaction(hash).call();
      return {
        hash: record.hash,
        ledger: record.ledger_attr ?? record.ledger,
        successful: record.successful,
        sourceAccount: record.source_account ?? null,
        feeAccount: record.fee_account ?? null,
        maxFeeStroops:
          record.max_fee === undefined ? null : String(record.max_fee),
        feeChargedStroops: String(record.fee_charged),
        feeChargedXlm: stroopsToXlm(record.fee_charged),
        operationCount: record.operation_count,
      };
    } catch (error) {
      if (!(error instanceof StellarSdk.NotFoundError)) throw error;
      await sleep(1000);
    }
  }
  return { hash, horizonStatus: 'not_found_after_retries' };
}

function simulationSummary(simulation) {
  if (!simulation || Api.isSimulationError(simulation)) return null;
  const rawTransactionData = simulation.transactionData?._data;
  const resources =
    rawTransactionData?.resources ?? simulation.transactionData?.resources;
  const instructions =
    simulation.cost?.cpuInsns ??
    resources?.instructions ??
    resources?.instructions_count ??
    null;
  const memBytes =
    simulation.cost?.memBytes ??
    resources?.memory_bytes ??
    resources?.mem_bytes ??
    null;
  return {
    cpuInsns: instructions === null ? null : String(instructions),
    memBytes: memBytes === null ? null : String(memBytes),
    diskReadBytes:
      resources?.diskReadBytes === undefined &&
      resources?.disk_read_bytes === undefined
        ? null
        : String(resources.diskReadBytes ?? resources.disk_read_bytes ?? 0),
    writeBytes:
      resources?.writeBytes === undefined &&
      resources?.write_bytes === undefined
        ? null
        : String(resources.writeBytes ?? resources.write_bytes ?? 0),
    footprintReadOnly:
      resources?.footprint?.read_only?.length ??
      resources?.footprint?.readOnly?.length ??
      null,
    footprintReadWrite:
      resources?.footprint?.read_write?.length ??
      resources?.footprint?.readWrite?.length ??
      null,
    minResourceFeeStroops: simulation.minResourceFee ?? null,
    minResourceFeeXlm: simulation.minResourceFee
      ? stroopsToXlm(simulation.minResourceFee)
      : null,
  };
}

async function simulateInvocation({
  sourcePublicKey,
  contractId,
  method,
  args,
}) {
  const source = await rpc.getAccount(sourcePublicKey);
  const transaction = new TransactionBuilder(source, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const simulation = await rpc.simulateTransaction(transaction);
  if (Api.isSimulationError(simulation)) {
    throw new Error(`Simulation of ${method} failed: ${simulation.error}`);
  }
  const summary = simulationSummary(simulation);
  return { simulation, summary };
}

async function sendAssetPayment({ from, to, asset, amount }) {
  const result = await submitClassic(from, () =>
    Operation.payment({ destination: to, asset, amount }),
  );
  return result.hash;
}

async function ensureTrustline(keypair, asset) {
  const account = await horizon.loadAccount(keypair.publicKey());
  const hasLine = account.balances.some(
    (balance) =>
      balance.asset_code === asset.getCode() &&
      balance.asset_issuer === asset.getIssuer(),
  );
  if (hasLine) return null;
  const result = await submitClassic(keypair, () =>
    Operation.changeTrust({ asset }),
  );
  return result.hash;
}

async function deploySmartAccount() {
  if (process.env.SPIKE_SMART_ACCOUNT_ID) {
    return {
      contractId: process.env.SPIKE_SMART_ACCOUNT_ID,
      reused: true,
      credentialId: process.env.SPIKE_SMART_ACCOUNT_CREDENTIAL_ID ?? null,
      deploymentTxHash: process.env.SPIKE_SMART_ACCOUNT_DEPLOY_TX_HASH ?? null,
      deploymentTx: null,
      sponsorship: 'reused pre-deployed smart account',
    };
  }

  const base64url = (value) =>
    Buffer.from(value)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

  const keyPair = await webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const rawPublicKey = new Uint8Array(
    await webcrypto.subtle.exportKey('raw', keyPair.publicKey),
  );
  const credentialId = base64url(randomBytes(32));

  const webAuthn = {
    async startRegistration() {
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: base64url(
            JSON.stringify({ type: 'webauthn.create', challenge: 'c3Bpa2U' }),
          ),
          attestationObject: base64url(new Uint8Array()),
          publicKey: base64url(rawPublicKey),
          transports: ['internal'],
        },
      };
    },
    async startAuthentication() {
      throw new Error(
        'Software WebAuthn authentication is not implemented in the deployment-only spike',
      );
    },
  };

  const kit = new SmartAccountKit({
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    accountWasmHash: SMART_ACCOUNT_WASM_HASH,
    webauthnVerifierAddress: WEBAUTHN_VERIFIER_ADDRESS,
    relayerUrl: RELAYER_URL,
    storage: new MemoryStorage(),
    webAuthn,
    rpId: 'bridgelet-spike.local',
    allowedOrigins: ['https://bridgelet-spike.local'],
  });

  const result = await kit.createWallet(
    'Bridgelet Spike',
    'spike@bridgelet.local',
    { autoSubmit: true },
  );
  const deploymentTxHash =
    result.submitResult?.hash ??
    result.submitResult?.txHash ??
    findHash(result.submitResult) ??
    result.creationTransactionHash ??
    null;

  return {
    contractId: result.contractId,
    reused: false,
    credentialId: result.credentialId ?? credentialId,
    deploymentTxHash,
    deploymentTx: await transactionSummary(deploymentTxHash),
    submission: 'relayer proxy via createWallet({ autoSubmit: true })',
  };
}

async function pollTransaction(hash, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await rpc.getTransaction(hash);
    if (result.status === Api.GetTransactionStatus.SUCCESS) return result;
    if (result.status === Api.GetTransactionStatus.FAILED) {
      throw new Error(`Soroban transaction ${hash} failed`);
    }
    await sleep(1000);
  }
  throw new Error(
    `Soroban transaction ${hash} not confirmed in ${timeoutMs}ms`,
  );
}

async function invokeSacTransfer({ fromSecret, toAddress, sacId, amount }) {
  const from = Keypair.fromSecret(fromSecret);
  const amountStroops = toStroops(amount);
  const source = await rpc.getAccount(from.publicKey());
  const transaction = new TransactionBuilder(source, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      new Contract(sacId).call(
        'transfer',
        Address.fromString(from.publicKey()).toScVal(),
        Address.fromString(toAddress).toScVal(),
        StellarSdk.nativeToScVal(amountStroops, { type: 'i128' }),
      ),
    )
    .setTimeout(60)
    .build();

  const simulation = await rpc.simulateTransaction(transaction);
  if (Api.isSimulationError(simulation)) {
    throw new Error(`SAC transfer simulation failed: ${simulation.error}`);
  }
  const simulationResult = simulationSummary(simulation);
  const assembled = StellarSdk.rpc
    .assembleTransaction(transaction, simulation)
    .build();
  assembled.sign(from);
  const sendResult = await rpc.sendTransaction(assembled);
  if (sendResult.status === 'ERROR') {
    throw new Error(
      `SAC transfer submission failed: ${JSON.stringify(sendResult.errorResult ?? sendResult.status)}`,
    );
  }
  const finalResult = await pollTransaction(sendResult.hash);
  return {
    hash: sendResult.hash,
    status: finalResult.status,
    simulation: simulationResult,
    transaction: await transactionSummary(sendResult.hash),
  };
}

async function readSacBalance({ sacId, accountAddress, sourcePublicKey }) {
  let simulated;
  try {
    simulated = await simulateInvocation({
      sourcePublicKey,
      contractId: sacId,
      method: 'balance',
      args: [Address.fromString(accountAddress).toScVal()],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('MissingValue')) {
      return {
        stroops: '0',
        amount: '0.0000000',
        balanceEntryMissing: true,
        simulation: null,
      };
    }
    throw error;
  }
  const { simulation, summary } = simulated;
  const retval = simulation.result?.retval;
  if (!retval) throw new Error(`balance() returned no value for ${sacId}`);
  return {
    stroops: StellarSdk.scValToBigInt(retval).toString(),
    amount: stroopsToXlm(StellarSdk.scValToBigInt(retval)),
    balanceEntryMissing: false,
    simulation: summary,
  };
}

function createRuntime(fundingSecret) {
  const signerKeypair = Keypair.fromRawEd25519Seed(
    Buffer.from(AUTHORIZED_SIGNER_SEED, 'hex'),
  );
  if (signerKeypair.publicKey() !== AUTHORIZED_SIGNER_PUBLIC_KEY) {
    throw new Error(
      `Signer seed derived ${signerKeypair.publicKey()}, expected ${AUTHORIZED_SIGNER_PUBLIC_KEY}`,
    );
  }

  const configValues = {
    stellar: {
      network: NETWORK,
      horizonUrl: HORIZON_URL,
      sorobanRpcUrl: SOROBAN_RPC_URL,
      fundingSecret,
      sweepSigningKeySeed: AUTHORIZED_SIGNER_SEED,
      sweepSignerProvider: 'env-seed',
      sweepAuthorizedSigner: AUTHORIZED_SIGNER_PUBLIC_KEY,
      contracts: {
        sweepController: SWEEP_CONTROLLER_CONTRACT_ID,
        ephemeralAccountWasmHash: EPHEMERAL_ACCOUNT_WASM_HASH,
        ephemeralAccountVersion: 'spike',
      },
    },
    app: {
      paymentPollIntervalMs: 30_000,
    },
  };
  const configService = new ConfigService(configValues);
  const metricStub = { startTimer: () => () => {} };
  const stellarService = new StellarService(configService, metricStub);
  const contractProvider = new ContractProvider(configService);

  const updates = [];
  const eventRecords = [];
  const repositoryStub = {
    async update(criteria, partial) {
      updates.push({ criteria, partial });
      return { affected: 1 };
    },
  };
  const healthStub = {
    refreshGauge() {},
    recordProcessedEvent() {},
  };
  const eventsStub = {
    async record(event) {
      eventRecords.push(event);
    },
  };
  const paymentMonitor = new PaymentMonitorService(
    repositoryStub,
    stellarService,
    configService,
    healthStub,
    eventsStub,
  );

  return {
    signerKeypair,
    configService,
    stellarService,
    contractProvider,
    paymentMonitor,
    repositoryStub,
    updates,
    eventRecords,
  };
}

async function runScenario({
  label,
  assetString,
  paymentAsset,
  sender,
  issuer,
  master,
  smartAccountId,
  runtime,
}) {
  const result = {
    label,
    asset: assetString,
    checks: {},
    transactions: {},
    balances: {},
    failureStage: null,
    failureMessage: null,
    errors: [],
  };
  let stage = 'initializing';

  try {
    stage = 'create_ephemeral_account';
    const ephemeral = Keypair.random();
    const scenarioStartedAt = new Date(Date.now() - 1000);
    result.ephemeralPublicKey = ephemeral.publicKey();

    const beforeCreateHash = await latestTransactionForAccount(
      master.publicKey(),
    );
    const created = await runtime.stellarService.createEphemeralAccount({
      publicKey: ephemeral.publicKey(),
      amount: paymentAsset.amount,
      asset: assetString,
      expiresIn: ACCOUNT_EXPIRES_IN_SECONDS,
      recoveryAddress: sender.publicKey(),
      sweepControllerContractId: SWEEP_CONTROLLER_CONTRACT_ID,
      fundingKeypairSecret: master.secret(),
      ephemeralSecret: ephemeral.secret(),
    });
    result.ephemeralContractId = created.contractId;
    const createCycle = await collectNewTransactions(
      master.publicKey(),
      beforeCreateHash,
      3,
    );
    const createCycleSummaries = await Promise.all(
      createCycle.map((transaction) => transactionSummary(transaction.hash)),
    );
    result.transactions.createAccount =
      createCycleSummaries.find(
        (transaction) => transaction.hash === created.txHash,
      ) ?? (await transactionSummary(created.txHash));
    result.transactions.createEphemeralAccountCycle = createCycleSummaries;
    result.transactions.deployContract = createCycleSummaries.find(
      (transaction) => transaction.hash !== created.txHash,
    );
    result.transactions.initializeContract = createCycleSummaries
      .filter((transaction) => transaction.hash !== created.txHash)
      .at(-1);

    result.balances.ephemeralBeforePayment = await accountBalances(
      ephemeral.publicKey(),
    );
    result.checks.ephemeralCreated = Boolean(created.contractId);

    stage = 'send_inbound_payment';
    let paymentHash;
    if (paymentAsset.isNative) {
      paymentHash = await sendAssetPayment({
        from: sender,
        to: ephemeral.publicKey(),
        asset: Asset.native(),
        amount: paymentAsset.amount,
      });
    } else {
      paymentHash = await sendAssetPayment({
        from: sender,
        to: ephemeral.publicKey(),
        asset: new Asset(paymentAsset.code, paymentAsset.issuer),
        amount: paymentAsset.amount,
      });
    }
    result.transactions.inboundPayment = await transactionSummary(paymentHash);

    const accountRow = {
      id: `spike-${label}-${Date.now()}`,
      publicKey: ephemeral.publicKey(),
      contractId: created.contractId,
      asset: assetString,
      amount: paymentAsset.amount,
      status: 'pending_payment',
      createdAt: scenarioStartedAt,
      expiresAt: new Date(Date.now() + ACCOUNT_EXPIRES_IN_SECONDS * 1000),
    };

    stage = 'detect_payment_with_monitor';
    const monitorDeadline = Date.now() + 45_000;
    let inboundPayment = null;
    while (Date.now() < monitorDeadline && !inboundPayment) {
      inboundPayment =
        await runtime.paymentMonitor.findInboundPayment(accountRow);
      if (!inboundPayment) await sleep(1000);
    }
    if (!inboundPayment) {
      throw new Error('PaymentMonitorService did not find the inbound payment');
    }
    result.checks.monitorDetectedPayment = true;
    result.transactions.monitorObservedPayment = {
      hash: inboundPayment.transaction_hash,
      amount: inboundPayment.amount,
      assetType: inboundPayment.asset_type,
      assetCode: inboundPayment.asset_code ?? null,
      assetIssuer: inboundPayment.asset_issuer ?? null,
    };

    const sacId = paymentAsset.isNative
      ? NATIVE_SAC_ID
      : new Asset(paymentAsset.code, paymentAsset.issuer).contractId(
          NETWORK_PASSPHRASE,
        );
    result.assetSacId = sacId;
    stage = 'simulate_record_payment';
    result.transactions.recordPaymentSimulation = (
      await simulateInvocation({
        sourcePublicKey: master.publicKey(),
        contractId: created.contractId,
        method: 'record_payment',
        args: [
          StellarSdk.nativeToScVal(toStroops(paymentAsset.amount), {
            type: 'i128',
          }),
          Address.fromString(sacId).toScVal(),
        ],
      })
    ).summary;

    stage = 'record_payment_through_monitor';
    const beforeRecordHash = await latestTransactionForAccount(
      master.publicKey(),
    );
    await runtime.paymentMonitor.processPayment(accountRow, inboundPayment);
    const recordTx = await waitForNewTransaction(
      master.publicKey(),
      beforeRecordHash,
    );
    result.transactions.recordPayment = await transactionSummary(recordTx.hash);
    result.transactions.recordPaymentSimulation =
      result.transactions.recordPaymentSimulation;
    result.checks.monitorRecordedPayment =
      runtime.updates.some(
        (update) =>
          update.criteria?.id === accountRow.id &&
          update.partial?.status === 'pending_claim',
      ) && runtime.eventRecords.some((event) => event.type === 'funded');

    const infoAfterRecord = await runtime.stellarService.getAccountInfo(
      created.contractId,
    );
    result.checks.accountInfoAfterRecord = infoAfterRecord;

    stage = 'authorize_sweep';
    const nonce = await runtime.stellarService.getSweepNonce(
      SWEEP_CONTROLLER_CONTRACT_ID,
    );
    result.sweepNonceBefore = nonce.toString();
    const authSignature = await runtime.contractProvider.generateAuthSignature({
      contractId: created.contractId,
      ephemeralPublicKey: ephemeral.publicKey(),
      destinationAddress: smartAccountId,
      nonce,
    });
    result.authSignatureHex = Buffer.from(authSignature).toString('hex');

    result.transactions.executeSweepSimulation = (
      await simulateInvocation({
        sourcePublicKey: runtime.signerKeypair.publicKey(),
        contractId: SWEEP_CONTROLLER_CONTRACT_ID,
        method: 'execute_sweep',
        args: [
          Address.fromString(created.contractId).toScVal(),
          Address.fromString(smartAccountId).toScVal(),
          StellarSdk.xdr.ScVal.scvBytes(authSignature),
        ],
      })
    ).summary;

    const beforeSweepHash = await latestTransactionForAccount(
      runtime.signerKeypair.publicKey(),
    );
    await runtime.stellarService.executeSweep({
      sweepControllerContractId: SWEEP_CONTROLLER_CONTRACT_ID,
      ephemeralAccountContractId: created.contractId,
      destination: smartAccountId,
      authSignature,
      signerSecret: runtime.signerKeypair.secret(),
    });
    const sweepTx = await waitForNewTransaction(
      runtime.signerKeypair.publicKey(),
      beforeSweepHash,
    );
    result.transactions.executeSweep = await transactionSummary(sweepTx.hash);
    result.checks.controllerAcceptedContractDestination = true;

    const nonceAfter = await runtime.stellarService.getSweepNonce(
      SWEEP_CONTROLLER_CONTRACT_ID,
    );
    result.sweepNonceAfter = nonceAfter.toString();
    result.checks.sweepNonceIncremented = nonceAfter === nonce + 1n;

    const infoAfterSweep = await runtime.stellarService.getAccountInfo(
      created.contractId,
    );
    result.checks.accountInfoAfterSweep = infoAfterSweep;

    stage = 'read_destination_balance_before_transfer';
    result.balances.destinationBeforeTransfer = await readSacBalance({
      sacId,
      accountAddress: smartAccountId,
      sourcePublicKey: runtime.signerKeypair.publicKey(),
    });
    result.balances.ephemeralBeforeTransfer = await accountBalances(
      ephemeral.publicKey(),
    );

    stage = 'sac_transfer_to_contract_destination';
    const transfer = await invokeSacTransfer({
      fromSecret: ephemeral.secret(),
      toAddress: smartAccountId,
      sacId,
      amount: paymentAsset.amount,
    });
    result.transactions.sacTransfer = transfer;

    stage = 'read_destination_balance_after_transfer';
    result.balances.destinationAfterTransfer = await readSacBalance({
      sacId,
      accountAddress: smartAccountId,
      sourcePublicKey: runtime.signerKeypair.publicKey(),
    });
    result.balances.ephemeralAfterTransfer = await accountBalances(
      ephemeral.publicKey(),
    );

    const beforeStroops = BigInt(
      result.balances.destinationBeforeTransfer.stroops,
    );
    const afterStroops = BigInt(
      result.balances.destinationAfterTransfer.stroops,
    );
    const expectedDelta = toStroops(paymentAsset.amount);
    result.checks.sacTransferSucceeded =
      transfer.status === Api.GetTransactionStatus.SUCCESS &&
      transfer.transaction?.successful === true;
    result.checks.destinationBalanceIncreasedByPayment =
      afterStroops - beforeStroops === expectedDelta;
    result.checks.finalAccountInfo =
      await runtime.stellarService.getAccountInfo(created.contractId);
  } catch (error) {
    result.failureStage = stage;
    result.failureMessage =
      error instanceof Error ? error.message : String(error);
    result.errors.push(error instanceof Error ? error.stack : String(error));
  }

  return result;
}

async function main() {
  const startedAt = new Date();
  await mkdir(scriptDir, { recursive: true });

  const master = process.env.SPIKE_FUNDING_SECRET
    ? Keypair.fromSecret(process.env.SPIKE_FUNDING_SECRET)
    : Keypair.random();
  const sender = Keypair.random();
  const issuer = Keypair.random();

  const runtime = createRuntime(master.secret());
  await runtime.contractProvider.onModuleInit();

  const fundingSetup = {};
  if (await serverGetAccount(master.publicKey())) {
    fundingSetup.masterFriendbot = { reused: true };
  } else {
    fundingSetup.masterFriendbot = await fundWithFriendbot(master.publicKey());
  }
  for (const [name, keypair] of [
    ['signer', runtime.signerKeypair],
    ['sender', sender],
    ['issuer', issuer],
  ]) {
    fundingSetup[name] = await ensureCreatedFromMaster(
      master,
      keypair.publicKey(),
      '100',
    );
  }
  fundingSetup.masterBalances = await accountBalances(master.publicKey());

  const smartAccount = await deploySmartAccount();

  const issuedAsset = new Asset(ISSUED_CODE, issuer.publicKey());
  const issuedSetup = {};
  issuedSetup.senderTrustline = await ensureTrustline(sender, issuedAsset);
  issuedSetup.issuerFunding = await sendAssetPayment({
    from: issuer,
    to: sender.publicKey(),
    asset: issuedAsset,
    amount: '100',
  });
  issuedSetup.issuerFunding = await transactionSummary(
    issuedSetup.issuerFunding,
  );

  const nativeScenario = await runScenario({
    label: 'native-xlm',
    assetString: 'native',
    paymentAsset: {
      isNative: true,
      code: 'XLM',
      amount: NATIVE_PAYMENT_AMOUNT,
    },
    sender,
    issuer,
    master,
    smartAccountId: smartAccount.contractId,
    runtime,
  });

  const issuedScenario = await runScenario({
    label: 'issued-asset',
    assetString: `${ISSUED_CODE}:${issuer.publicKey()}`,
    paymentAsset: {
      isNative: false,
      code: ISSUED_CODE,
      issuer: issuer.publicKey(),
      amount: ISSUED_PAYMENT_AMOUNT,
    },
    sender,
    issuer,
    master,
    smartAccountId: smartAccount.contractId,
    runtime,
  });

  const nativePass =
    nativeScenario.errors.length === 0 &&
    nativeScenario.checks.monitorDetectedPayment === true &&
    nativeScenario.checks.monitorRecordedPayment === true &&
    nativeScenario.checks.controllerAcceptedContractDestination === true &&
    nativeScenario.checks.sacTransferSucceeded === true &&
    nativeScenario.checks.destinationBalanceIncreasedByPayment === true;

  const issuedPass =
    issuedScenario.errors.length === 0 &&
    issuedScenario.checks.monitorDetectedPayment === true &&
    issuedScenario.checks.monitorRecordedPayment === true &&
    issuedScenario.checks.controllerAcceptedContractDestination === true &&
    issuedScenario.checks.sacTransferSucceeded === true &&
    issuedScenario.checks.destinationBalanceIncreasedByPayment === true;

  const report = {
    issue: '#1291',
    generatedAt: new Date().toISOString(),
    durationSeconds: (Date.now() - startedAt.getTime()) / 1000,
    environment: {
      node: process.version,
      stellarSdk: '17.4.0 (spike package)',
      smartAccountKit: '0.11.1',
      network: NETWORK,
      horizonUrl: HORIZON_URL,
      sorobanRpcUrl: SOROBAN_RPC_URL,
      nativeSacId: NATIVE_SAC_ID,
      sweepControllerContractId: SWEEP_CONTROLLER_CONTRACT_ID,
      ephemeralAccountWasmHash: EPHEMERAL_ACCOUNT_WASM_HASH,
      smartAccountWasmHash: SMART_ACCOUNT_WASM_HASH,
      webauthnVerifierAddress: WEBAUTHN_VERIFIER_ADDRESS,
      relayerUrl: RELAYER_URL,
      configuredSigner: AUTHORIZED_SIGNER_PUBLIC_KEY,
      fundingSecretSource: 'ephemeral master account funded by Friendbot',
    },
    funding: fundingSetup,
    smartAccount,
    issuedSetup,
    scenarios: {
      native: nativeScenario,
      issued: issuedScenario,
    },
    decision: {
      nativeXlmGo: nativePass,
      issuedAssetGo: issuedPass,
      issuedAssetRequiredForGo: false,
      issuedAssetFailure: issuedScenario.failureMessage,
      overallGo: nativePass,
    },
  };

  await writeFile(reportPath, JSON.stringify(report, jsonReplacer, 2));

  console.log(
    JSON.stringify(
      {
        reportPath,
        smartAccountId: smartAccount.contractId,
        native: {
          pass: nativePass,
          ephemeralContractId: nativeScenario.ephemeralContractId,
          transactions: nativeScenario.transactions,
          checks: nativeScenario.checks,
          errors: nativeScenario.errors,
        },
        issued: {
          pass: issuedPass,
          ephemeralContractId: issuedScenario.ephemeralContractId,
          transactions: issuedScenario.transactions,
          checks: issuedScenario.checks,
          errors: issuedScenario.errors,
        },
        decision: report.decision,
      },
      jsonReplacer,
      2,
    ),
  );

  if (!nativePass) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
