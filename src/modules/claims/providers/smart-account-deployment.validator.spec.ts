import * as StellarSdk from '@stellar/stellar-sdk';
import {
  InvalidSmartAccountDeploymentError,
  SMART_ACCOUNT_RELAY_MAX_XDR_BYTES,
  SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS,
  validateSmartAccountDeployment,
  validateSmartAccountDeploymentFunction,
} from './smart-account-deployment.validator.js';

const NETWORK = StellarSdk.Networks.TESTNET;
const WASM_HASH = 'ab'.repeat(32);
const keypair = StellarSdk.Keypair.random();
const account = new StellarSdk.Account(keypair.publicKey(), '1');

function buildTransaction(
  operation: StellarSdk.xdr.Operation,
  fee = StellarSdk.BASE_FEE,
): string {
  return new StellarSdk.TransactionBuilder(account, {
    fee,
    networkPassphrase: NETWORK,
  })
    .addOperation(operation)
    .setTimeout(30)
    .build()
    .toXDR();
}

function deploymentOperation(
  wasmHash: Buffer = Buffer.from(WASM_HASH, 'hex'),
): StellarSdk.xdr.Operation {
  return StellarSdk.Operation.createCustomContract({
    address: StellarSdk.Address.fromString(keypair.publicKey()),
    wasmHash,
    salt: Buffer.alloc(32, 7),
  });
}

describe('validateSmartAccountDeployment', () => {
  it('accepts a single CreateContractV2 for the configured WASM hash', () => {
    const result = validateSmartAccountDeployment(
      buildTransaction(deploymentOperation()),
      WASM_HASH,
      NETWORK,
    );

    expect(result.estimatedFeeStroops).toBe(BigInt(StellarSdk.BASE_FEE) * 3n);
  });

  it('accepts an uppercase configured hash', () => {
    expect(() =>
      validateSmartAccountDeployment(
        buildTransaction(deploymentOperation()),
        WASM_HASH.toUpperCase(),
        NETWORK,
      ),
    ).not.toThrow();
  });

  it('rejects deployment of a different WASM hash', () => {
    expect(() =>
      validateSmartAccountDeployment(
        buildTransaction(deploymentOperation(Buffer.alloc(32, 1))),
        WASM_HASH,
        NETWORK,
      ),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects outer fee-bump envelopes', () => {
    const inner = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE,
      networkPassphrase: NETWORK,
    })
      .addOperation(deploymentOperation())
      .setTimeout(30)
      .build();
    const feeBump = StellarSdk.TransactionBuilder.buildFeeBumpTransaction(
      keypair,
      '200',
      inner,
      NETWORK,
    );

    expect(() =>
      validateSmartAccountDeployment(feeBump.toXDR(), WASM_HASH, NETWORK),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects a transaction with more than one operation', () => {
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE,
      networkPassphrase: NETWORK,
    })
      .addOperation(deploymentOperation())
      .addOperation(
        StellarSdk.Operation.payment({
          destination: keypair.publicKey(),
          asset: StellarSdk.Asset.native(),
          amount: '1',
        }),
      )
      .setTimeout(30)
      .build();

    expect(() =>
      validateSmartAccountDeployment(tx.toXDR(), WASM_HASH, NETWORK),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects non-invoke operations and non-CreateContractV2 host functions', () => {
    const payment = buildTransaction(
      StellarSdk.Operation.payment({
        destination: keypair.publicKey(),
        asset: StellarSdk.Asset.native(),
        amount: '1',
      }),
    );
    const invokeHost = StellarSdk.Operation.invokeHostFunction({
      func: StellarSdk.xdr.HostFunction.hostFunctionTypeInvokeContract(
        new StellarSdk.xdr.InvokeContractArgs({
          contractAddress: StellarSdk.Address.fromString(
            keypair.publicKey(),
          ).toScAddress(),
          functionName: 'deploy',
          args: [],
        }),
      ),
      auth: [],
    });

    expect(() =>
      validateSmartAccountDeployment(payment, WASM_HASH, NETWORK),
    ).toThrow(InvalidSmartAccountDeploymentError);
    expect(() =>
      validateSmartAccountDeployment(
        buildTransaction(invokeHost),
        WASM_HASH,
        NETWORK,
      ),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects non-WASM executables', () => {
    const op = StellarSdk.Operation.invokeHostFunction({
      func: StellarSdk.xdr.HostFunction.hostFunctionTypeCreateContractV2(
        new StellarSdk.xdr.CreateContractArgsV2({
          contractIdPreimage:
            StellarSdk.xdr.ContractIdPreimage.contractIdPreimageFromAddress(
              new StellarSdk.xdr.ContractIdPreimageFromAddress({
                address: StellarSdk.Address.fromString(
                  keypair.publicKey(),
                ).toScAddress(),
                salt: Buffer.alloc(32, 1),
              }),
            ),
          executable:
            StellarSdk.xdr.ContractExecutable.contractExecutableStellarAsset(),
          constructorArgs: [],
        }),
      ),
      auth: [],
    });

    expect(() =>
      validateSmartAccountDeployment(buildTransaction(op), WASM_HASH, NETWORK),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects an inner fee above the sponsorship cap', () => {
    const op = deploymentOperation();
    const tx = buildTransaction(
      op,
      (BigInt(SMART_ACCOUNT_SPONSORSHIP_MAX_FEE_STROOPS) + 1n).toString(),
    );

    expect(() =>
      validateSmartAccountDeployment(tx, WASM_HASH, NETWORK),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects malformed, empty, non-base64, and oversized XDR', () => {
    const oversized = Buffer.alloc(
      SMART_ACCOUNT_RELAY_MAX_XDR_BYTES + 1,
    ).toString('base64');

    for (const value of ['', 'not xdr!', 'AAAA', oversized]) {
      expect(() =>
        validateSmartAccountDeployment(value, WASM_HASH, NETWORK),
      ).toThrow(InvalidSmartAccountDeploymentError);
    }
  });

  it('does not expose parser error details', () => {
    expect(() =>
      validateSmartAccountDeployment('AAAA', WASM_HASH, NETWORK),
    ).toThrow(new Error('Invalid smart-account deployment transaction'));
  });
});

describe('validateSmartAccountDeploymentFunction', () => {
  function deploymentFuncXdr(
    wasmHash: Buffer = Buffer.from(WASM_HASH, 'hex'),
  ): string {
    return StellarSdk.xdr.HostFunction.hostFunctionTypeCreateContractV2(
      new StellarSdk.xdr.CreateContractArgsV2({
        contractIdPreimage:
          StellarSdk.xdr.ContractIdPreimage.contractIdPreimageFromAddress(
            new StellarSdk.xdr.ContractIdPreimageFromAddress({
              address: StellarSdk.Address.fromString(
                keypair.publicKey(),
              ).toScAddress(),
              salt: Buffer.alloc(32, 9),
            }),
          ),
        executable:
          StellarSdk.xdr.ContractExecutable.contractExecutableWasm(wasmHash),
        constructorArgs: [],
      }),
    ).toXDR('base64');
  }

  function authorizationEntryXdr(): string {
    const invocation = new StellarSdk.xdr.SorobanAuthorizedInvocation({
      function:
        StellarSdk.xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new StellarSdk.xdr.InvokeContractArgs({
            contractAddress: StellarSdk.Address.fromString(
              keypair.publicKey(),
            ).toScAddress(),
            functionName: 'deploy',
            args: [],
          }),
        ),
      subInvocations: [],
    });
    return new StellarSdk.xdr.SorobanAuthorizationEntry({
      credentials:
        StellarSdk.xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: invocation,
    }).toXDR('base64');
  }

  it('accepts a CreateContractV2 func for the configured WASM hash with auth entries', () => {
    const result = validateSmartAccountDeploymentFunction(
      {
        func: deploymentFuncXdr(),
        auth: [authorizationEntryXdr()],
      },
      WASM_HASH,
    );
    expect(result.estimatedFeeStroops).toBe(0n);
  });

  it('rejects a different WASM hash', () => {
    expect(() =>
      validateSmartAccountDeploymentFunction(
        {
          func: deploymentFuncXdr(Buffer.alloc(32, 1)),
          auth: [authorizationEntryXdr()],
        },
        WASM_HASH,
      ),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });

  it('rejects malformed func, empty or oversized auth, and malformed auth entries', () => {
    const validFunc = deploymentFuncXdr();
    const validAuth = authorizationEntryXdr();
    const invalidPayloads = [
      { func: 'not xdr!', auth: [validAuth] },
      { func: validFunc, auth: [] },
      { func: validFunc, auth: Array.from({ length: 17 }, () => validAuth) },
      { func: validFunc, auth: ['AAAA'] },
      { func: validFunc, auth: ['not base64!'] },
    ];

    for (const payload of invalidPayloads) {
      expect(() =>
        validateSmartAccountDeploymentFunction(payload, WASM_HASH),
      ).toThrow(InvalidSmartAccountDeploymentError);
    }
  });

  it('rejects a non-CreateContractV2 host function', () => {
    const invoke = StellarSdk.xdr.HostFunction.hostFunctionTypeInvokeContract(
      new StellarSdk.xdr.InvokeContractArgs({
        contractAddress: StellarSdk.Address.fromString(
          keypair.publicKey(),
        ).toScAddress(),
        functionName: 'deploy',
        args: [],
      }),
    ).toXDR('base64');

    expect(() =>
      validateSmartAccountDeploymentFunction(
        { func: invoke, auth: [authorizationEntryXdr()] },
        WASM_HASH,
      ),
    ).toThrow(InvalidSmartAccountDeploymentError);
  });
});
