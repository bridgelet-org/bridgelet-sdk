import * as StellarSdk from '@stellar/stellar-sdk';

export const SMART_ACCOUNT_RELAY_MAX_XDR_BYTES = 100 * 1024;
export const SMART_ACCOUNT_RELAY_MAX_XDR_CHARS = 140_000;
export const SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS = 1_000_000n;

export class InvalidSmartAccountDeploymentError extends Error {
  constructor() {
    super('Invalid smart-account deployment transaction');
    this.name = 'InvalidSmartAccountDeploymentError';
  }
}

interface CreateContractV2Shape {
  executable?: {
    type?: string;
    wasmHash?: {
      toBytes?: () => Uint8Array;
    };
  };
}

export interface SmartAccountDeploymentFunction {
  func: string;
  auth: string[];
}

function assertCreateContractV2Wasm(
  func: {
    type?: string;
    createContractV2?: CreateContractV2Shape;
  },
  allowedWasmHash: string,
): void {
  if (func?.type !== 'hostFunctionTypeCreateContractV2') {
    throw new InvalidSmartAccountDeploymentError();
  }

  const create = func.createContractV2;
  const executable = create?.executable;
  if (executable?.type !== 'contractExecutableWasm') {
    throw new InvalidSmartAccountDeploymentError();
  }

  let deployedWasmHash: string;
  try {
    deployedWasmHash = Buffer.from(
      executable.wasmHash?.toBytes?.() ?? [],
    ).toString('hex');
  } catch {
    throw new InvalidSmartAccountDeploymentError();
  }

  if (deployedWasmHash !== allowedWasmHash.trim().toLowerCase()) {
    throw new InvalidSmartAccountDeploymentError();
  }
}

function decodeBase64Xdr(value: unknown): Buffer {
  if (typeof value !== 'string') {
    throw new InvalidSmartAccountDeploymentError();
  }
  const xdr = value.trim();
  if (
    xdr.length === 0 ||
    xdr.length > SMART_ACCOUNT_RELAY_MAX_XDR_CHARS ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(xdr)
  ) {
    throw new InvalidSmartAccountDeploymentError();
  }
  const bytes = Buffer.from(xdr, 'base64');
  if (bytes.length === 0 || bytes.length > SMART_ACCOUNT_RELAY_MAX_XDR_BYTES) {
    throw new InvalidSmartAccountDeploymentError();
  }
  return bytes;
}

/**
 * Validates the shared-deployer `{ func, auth }` deployment payload emitted by
 * smart-account-kit. The channels relayer constructs and fee-bumps the envelope,
 * so there is no transaction fee envelope to inspect here; its max-fee policy
 * is configured on the relayer side.
 */
export function validateSmartAccountDeploymentFunction(
  { func, auth }: SmartAccountDeploymentFunction,
  allowedWasmHash: string,
): { estimatedFeeStroops: bigint } {
  if (!isNonEmptyString(func) || !Array.isArray(auth) || auth.length === 0) {
    throw new InvalidSmartAccountDeploymentError();
  }
  if (auth.length > 16) {
    throw new InvalidSmartAccountDeploymentError();
  }

  const funcBytes = decodeBase64Xdr(func);
  let totalBytes = funcBytes.length;
  let hostFunction: StellarSdk.xdr.HostFunction | null;
  try {
    hostFunction = StellarSdk.xdr.HostFunction.fromXdr(funcBytes);
  } catch {
    throw new InvalidSmartAccountDeploymentError();
  }
  if (
    hostFunction === null ||
    hostFunction.type !== 'hostFunctionTypeCreateContractV2'
  ) {
    throw new InvalidSmartAccountDeploymentError();
  }
  assertCreateContractV2Wasm(hostFunction, allowedWasmHash);

  for (const entry of auth) {
    const entryBytes = decodeBase64Xdr(entry);
    totalBytes += entryBytes.length;
    if (totalBytes > SMART_ACCOUNT_RELAY_MAX_XDR_BYTES) {
      throw new InvalidSmartAccountDeploymentError();
    }
    try {
      StellarSdk.xdr.SorobanAuthorizationEntry.fromXdr(entryBytes);
    } catch {
      throw new InvalidSmartAccountDeploymentError();
    }
  }

  return { estimatedFeeStroops: 0n };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

interface OperationShape {
  type?: string;
  func?: {
    type?: string;
    createContractV2?: CreateContractV2Shape;
  };
}

/**
 * Validates a submitted transaction against the SPIKE-1 deployment allowlist:
 * one CreateContractV2 operation deploying the configured smart-account WASM,
 * within the size and fee bounds. Returns the projected fee-bump cost.
 */
export function validateSmartAccountDeployment(
  transactionXdr: string,
  allowedWasmHash: string,
  networkPassphrase: string,
): { estimatedFeeStroops: bigint } {
  if (typeof transactionXdr !== 'string') {
    throw new InvalidSmartAccountDeploymentError();
  }

  const xdr = transactionXdr.trim();
  if (
    xdr.length === 0 ||
    xdr.length > SMART_ACCOUNT_RELAY_MAX_XDR_CHARS ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(xdr)
  ) {
    throw new InvalidSmartAccountDeploymentError();
  }

  const rawBytes = Buffer.from(xdr, 'base64');
  if (
    rawBytes.length === 0 ||
    rawBytes.length > SMART_ACCOUNT_RELAY_MAX_XDR_BYTES
  ) {
    throw new InvalidSmartAccountDeploymentError();
  }

  let parsed: StellarSdk.Transaction | StellarSdk.FeeBumpTransaction;
  try {
    parsed = StellarSdk.TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch {
    throw new InvalidSmartAccountDeploymentError();
  }

  // Only a plain signed transaction is accepted; callers cannot submit an
  // outer fee-bump envelope for the platform to sponsor again.
  if (!(parsed instanceof StellarSdk.Transaction)) {
    throw new InvalidSmartAccountDeploymentError();
  }

  if (parsed.operations.length !== 1) {
    throw new InvalidSmartAccountDeploymentError();
  }

  const operation = parsed.operations[0] as unknown as OperationShape;
  if (operation.type !== 'invokeHostFunction') {
    throw new InvalidSmartAccountDeploymentError();
  }

  const func = operation.func;
  if (func?.type !== 'hostFunctionTypeCreateContractV2') {
    throw new InvalidSmartAccountDeploymentError();
  }

  const create = func.createContractV2;
  const executable = create?.executable;
  if (executable?.type !== 'contractExecutableWasm') {
    throw new InvalidSmartAccountDeploymentError();
  }

  let deployedWasmHash: string;
  try {
    deployedWasmHash = Buffer.from(
      executable.wasmHash?.toBytes?.() ?? [],
    ).toString('hex');
  } catch {
    throw new InvalidSmartAccountDeploymentError();
  }

  if (deployedWasmHash !== allowedWasmHash.trim().toLowerCase()) {
    throw new InvalidSmartAccountDeploymentError();
  }

  let fee: bigint;
  try {
    fee = BigInt(parsed.fee);
  } catch {
    throw new InvalidSmartAccountDeploymentError();
  }

  if (fee < 0n || fee > SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS) {
    throw new InvalidSmartAccountDeploymentError();
  }

  // Fee-bump outer envelopes include the inner fee plus base fees for the
  // inner operation(s) and the outer fee-bump operation.
  const estimatedFeeStroops =
    fee + BigInt(StellarSdk.BASE_FEE) * BigInt(parsed.operations.length + 1);
  if (estimatedFeeStroops > SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS) {
    throw new InvalidSmartAccountDeploymentError();
  }

  return { estimatedFeeStroops };
}
