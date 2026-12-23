import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import * as StellarSdk from '@stellar/stellar-sdk';
import { ClaimSponsorship } from '../entities/claim-sponsorship.entity.js';
import {
  SMART_ACCOUNT_RELAY_INVALID_TRANSACTION_MESSAGE,
  SmartAccountRelayProvider,
} from './smart-account-relay.provider.js';

const NETWORK_HASH = 'ab'.repeat(32);
const ACCOUNT_ID = 'account-1';
const keypair = StellarSdk.Keypair.random();
const sourceAccount = new StellarSdk.Account(keypair.publicKey(), '1');
const VALID_XDR = new StellarSdk.TransactionBuilder(sourceAccount, {
  fee: StellarSdk.BASE_FEE,
  networkPassphrase: StellarSdk.Networks.TESTNET,
})
  .addOperation(
    StellarSdk.Operation.createCustomContract({
      address: StellarSdk.Address.fromString(keypair.publicKey()),
      wasmHash: Buffer.from(NETWORK_HASH, 'hex'),
      salt: Buffer.alloc(32, 3),
    }),
  )
  .setTimeout(30)
  .build()
  .toXDR();
const VALID_FUNC = StellarSdk.xdr.HostFunction.hostFunctionTypeCreateContractV2(
  new StellarSdk.xdr.CreateContractArgsV2({
    contractIdPreimage:
      StellarSdk.xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new StellarSdk.xdr.ContractIdPreimageFromAddress({
          address: StellarSdk.Address.fromString(
            keypair.publicKey(),
          ).toScAddress(),
          salt: Buffer.alloc(32, 5),
        }),
      ),
    executable: StellarSdk.xdr.ContractExecutable.contractExecutableWasm(
      Buffer.from(NETWORK_HASH, 'hex'),
    ),
    constructorArgs: [],
  }),
).toXDR('base64');
const VALID_AUTH = new StellarSdk.xdr.SorobanAuthorizationEntry({
  credentials:
    StellarSdk.xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
  rootInvocation: new StellarSdk.xdr.SorobanAuthorizedInvocation({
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
  }),
}).toXDR('base64');

function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe('SmartAccountRelayProvider', () => {
  const savedSponsorship = {
    id: 'sponsorship-1',
    accountId: ACCOUNT_ID,
    status: 'pending',
  } as ClaimSponsorship;

  let config: Record<string, unknown>;
  let configService: { get: jest.Mock };
  let tokenVerificationProvider: { verifyClaimToken: jest.Mock };
  let rateLimiter: { consume: jest.Mock };
  let manager: {
    query: jest.Mock;
    findOne: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let dataSource: { transaction: jest.Mock };
  let sponsorshipRepository: { update: jest.Mock };
  let requestsCounter: { inc: jest.Mock };
  let rejectionsCounter: { inc: jest.Mock };
  let spendCounter: { inc: jest.Mock };
  let fetchMock: jest.Mock;
  let provider: SmartAccountRelayProvider;

  beforeEach(() => {
    config = {
      'app.claimAllowContractDestinations': true,
      'app.smartAccountWasmHash': NETWORK_HASH,
      'app.relayerUrl': 'https://relayer.example.com/transactions',
      'app.relayerApiKey': 'relayer-secret-key',
      'app.sponsorshipDailyLimit': 2,
      'stellar.network': 'testnet',
    };
    configService = { get: jest.fn((key: string) => config[key]) };
    tokenVerificationProvider = {
      verifyClaimToken: jest.fn().mockResolvedValue({ accountId: ACCOUNT_ID }),
    };
    rateLimiter = { consume: jest.fn().mockReturnValue(true) };
    manager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest
        .fn()
        .mockImplementation((_entity: unknown, value: object) => value),
      save: jest.fn().mockImplementation((value: object) =>
        Promise.resolve({
          ...value,
          id: savedSponsorship.id,
        }),
      ),
    };
    dataSource = {
      transaction: jest
        .fn()
        .mockImplementation((callback: (m: typeof manager) => unknown) =>
          Promise.resolve(callback(manager)),
        ),
    };
    sponsorshipRepository = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    requestsCounter = { inc: jest.fn() };
    rejectionsCounter = { inc: jest.fn() };
    spendCounter = { inc: jest.fn() };
    fetchMock = jest.fn();
    global.fetch = fetchMock;

    provider = new SmartAccountRelayProvider(
      configService as never,
      tokenVerificationProvider as never,
      rateLimiter as never,
      dataSource as never,
      sponsorshipRepository as never,
      requestsCounter as never,
      rejectionsCounter as never,
      spendCounter as never,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('hides the endpoint when configuration is incomplete', async () => {
    config['app.relayerApiKey'] = undefined;

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(requestsCounter.inc).not.toHaveBeenCalled();
    expect(tokenVerificationProvider.verifyClaimToken).not.toHaveBeenCalled();
  });

  it('rejects an invalid claim token before validation or reservation', async () => {
    tokenVerificationProvider.verifyClaimToken.mockRejectedValue(
      new Error('Unauthorized'),
    );

    await expect(
      provider.relaySmartAccountDeployment(
        'bad-token',
        'bad-xdr',
        '203.0.113.1',
      ),
    ).rejects.toThrow('Unauthorized');
    expect(requestsCounter.inc).toHaveBeenCalledTimes(1);
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'invalid_claim',
    });
    expect(rateLimiter.consume).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces the per-claim attempt limit', async () => {
    rateLimiter.consume.mockReturnValue(false);

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toBeInstanceOf(ThrottlerException);
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'rate_limited',
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('returns generic 400 for disallowed transactions', async () => {
    await expect(
      provider.relaySmartAccountDeployment('token', 'AAAA', '203.0.113.1'),
    ).rejects.toThrow(
      new BadRequestException(SMART_ACCOUNT_RELAY_INVALID_TRANSACTION_MESSAGE),
    );
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'invalid_transaction',
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serializes reservation and returns 409 for an already sponsored account', async () => {
    manager.findOne.mockResolvedValue({ id: 'existing' });

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(manager.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock($1)',
      [1_294_001],
    );
    expect(manager.count).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'already_sponsored',
    });
  });

  it('maps a unique violation race to 409', async () => {
    dataSource.transaction.mockRejectedValue({ code: '23505' });

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'already_sponsored',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces the daily sponsorship cap before contacting the relayer', async () => {
    manager.count.mockResolvedValue(2);

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toBeInstanceOf(HttpException);
    expect(manager.save).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'daily_limit',
    });
  });

  it('forwards the official relayer payload, persists submission, and records spend', async () => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        success: true,
        data: {
          id: 'relayer-tx-1',
          hash: 'CD'.repeat(32),
          status: 'submitted',
        },
      }),
    );

    const result = await provider.relaySmartAccountDeployment(
      'token',
      VALID_XDR,
      '203.0.113.9',
    );

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(manager.count).toHaveBeenCalledWith(
      ClaimSponsorship,
      expect.objectContaining({
        where: { createdAt: expect.any(Object) },
      }),
    );
    expect(manager.create).toHaveBeenCalledWith(
      ClaimSponsorship,
      expect.objectContaining({
        accountId: ACCOUNT_ID,
        status: 'pending',
        estimatedFeeStroops: String(BigInt(StellarSdk.BASE_FEE) * 3n),
        ipHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        failureCode: null,
      }),
    );
    expect(manager.create.mock.calls[0][1].ipHash).not.toContain('203.0.113.9');
    expect(fetchMock).toHaveBeenCalledWith(
      config['app.relayerUrl'],
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer relayer-secret-key',
        },
      }),
    );
    const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(requestInit.body as string)).toEqual({
      transaction_xdr: VALID_XDR,
      fee_bump: true,
      max_fee: 1_000_000,
    });
    expect(sponsorshipRepository.update).toHaveBeenCalledWith(
      savedSponsorship.id,
      expect.objectContaining({
        status: 'submitted',
        transactionHash: 'cd'.repeat(32),
        relayerTransactionId: 'relayer-tx-1',
      }),
    );
    expect(spendCounter.inc).toHaveBeenCalledWith(
      Number(BigInt(StellarSdk.BASE_FEE) * 3n),
    );
    expect(result).toEqual({
      success: true,
      txHash: 'cd'.repeat(32),
      transactionId: 'relayer-tx-1',
      status: 'submitted',
    });
    expect(rejectionsCounter.inc).not.toHaveBeenCalled();
  });

  it('marks the reservation failed and hides relayer response details on rejection', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    fetchMock.mockResolvedValue(
      mockResponse(500, {
        success: false,
        error: 'TOP_SECRET_RELAYER_BODY relayer-secret-key',
      }),
    );

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toThrow(new BadGatewayException('Sponsorship relay failed'));

    expect(sponsorshipRepository.update).toHaveBeenCalledWith(
      savedSponsorship.id,
      { status: 'failed', failureCode: 'RELAYER_REJECTED_500' },
    );
    expect(spendCounter.inc).not.toHaveBeenCalled();
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'relayer_failed',
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('TOP_SECRET_RELAYER_BODY');
    expect(logged).not.toContain('relayer-secret-key');
  });

  it('marks the reservation failed on network errors without logging secrets', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    fetchMock.mockRejectedValue(
      new Error(
        'connect failed https://relayer.example.com?key=relayer-secret-key',
      ),
    );

    await expect(
      provider.relaySmartAccountDeployment('token', VALID_XDR, '203.0.113.1'),
    ).rejects.toBeInstanceOf(BadGatewayException);

    expect(sponsorshipRepository.update).toHaveBeenCalledWith(
      savedSponsorship.id,
      { status: 'failed', failureCode: 'NETWORK_ERROR' },
    );
    expect(spendCounter.inc).not.toHaveBeenCalled();
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('relayer-secret-key');
    expect(logged).not.toContain(config['app.relayerUrl']);
  });

  it('forwards a smart-account-kit func/auth deployment unchanged', async () => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        success: true,
        data: {
          id: 'relayer-kit-1',
          hash: 'EF'.repeat(32),
          status: 'submitted',
        },
      }),
    );

    const result = await provider.relaySmartAccountDeployment(
      'token',
      undefined,
      '203.0.113.9',
      VALID_FUNC,
      [VALID_AUTH],
    );

    expect(manager.create).toHaveBeenCalledWith(
      ClaimSponsorship,
      expect.objectContaining({
        accountId: ACCOUNT_ID,
        status: 'pending',
        estimatedFeeStroops: '0',
        ipHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    );
    const requestInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(requestInit.body as string)).toEqual({
      func: VALID_FUNC,
      auth: [VALID_AUTH],
    });
    expect(requestInit.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer relayer-secret-key',
    });
    expect(sponsorshipRepository.update).toHaveBeenCalledWith(
      savedSponsorship.id,
      expect.objectContaining({
        status: 'submitted',
        transactionHash: 'ef'.repeat(32),
        relayerTransactionId: 'relayer-kit-1',
      }),
    );
    expect(result).toEqual({
      success: true,
      txHash: 'ef'.repeat(32),
      transactionId: 'relayer-kit-1',
      status: 'submitted',
    });
  });

  it('rejects ambiguous or incomplete deployment payloads before reservation', async () => {
    const attempts: Array<
      Parameters<SmartAccountRelayProvider['relaySmartAccountDeployment']>
    > = [
      ['token', VALID_XDR, '203.0.113.1', VALID_FUNC, [VALID_AUTH]],
      ['token', undefined, '203.0.113.1', VALID_FUNC],
      ['token', undefined, '203.0.113.1', undefined, [VALID_AUTH]],
      ['token', undefined, '203.0.113.1'],
    ];

    for (const args of attempts) {
      await expect(
        provider.relaySmartAccountDeployment(...args),
      ).rejects.toThrow(
        new BadRequestException(
          SMART_ACCOUNT_RELAY_INVALID_TRANSACTION_MESSAGE,
        ),
      );
    }
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejectionsCounter.inc).toHaveBeenCalledWith({
      reason: 'invalid_transaction',
    });
  });

  it('accepts only normalized response fields from the relayer', async () => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        success: true,
        data: {
          id: '<script>',
          hash: 'not-a-hash',
          status: 'bad status value!',
        },
      }),
    );

    const result = await provider.relaySmartAccountDeployment(
      'token',
      VALID_XDR,
      '203.0.113.9',
    );

    expect(result).toEqual({ success: true });
  });
});
