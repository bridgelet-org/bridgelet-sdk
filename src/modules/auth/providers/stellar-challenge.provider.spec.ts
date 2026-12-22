import { ConfigService } from '@nestjs/config';
import {
  Account,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { StellarChallengeProvider } from './stellar-challenge.provider.js';

const buildConfigService = (overrides: Record<string, unknown> = {}) => {
  const values: Record<string, unknown> = {
    'stellar.network': 'testnet',
    'app.authDomain': 'bridgelet.io',
    'app.authChallengeTtlSeconds': 300,
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
};

describe('StellarChallengeProvider', () => {
  it('builds a SEP-10-style challenge bound to address, domain and nonce', () => {
    const provider = new StellarChallengeProvider(buildConfigService());
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const before = Date.now();

    const built = provider.buildChallenge(address);

    expect(built.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(built.challengeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(built.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 299 * 1000,
    );
    expect(built.expiresAt.getTime()).toBeLessThanOrEqual(before + 301 * 1000);

    const transaction = TransactionBuilder.fromXdr(
      built.challenge,
      Networks.TESTNET,
    );
    expect(transaction).toBeInstanceOf(Transaction);
    if (!(transaction instanceof Transaction)) {
      throw new Error('Expected a Transaction');
    }
    expect(transaction.source).toBe(address);
    expect(transaction.sequence).toBe('0');
    expect(transaction.timeBounds?.maxTime).toBe(
      String(Math.floor(built.expiresAt.getTime() / 1000)),
    );
    expect(transaction.operations).toHaveLength(1);
    const operation = transaction.operations[0];
    expect(operation.type).toBe('manageData');
    if (operation.type !== 'manageData') {
      throw new Error('Expected a manageData operation');
    }
    expect(operation.source).toBe(address);
    expect(operation.name).toBe('bridgelet.io auth');
    expect(Buffer.from(operation.value ?? []).toString('utf8')).toBe(
      built.nonce,
    );
  });

  it('uses the mainnet passphrase when stellar.network is mainnet', () => {
    const provider = new StellarChallengeProvider(
      buildConfigService({ 'stellar.network': 'mainnet' }),
    );
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const built = provider.buildChallenge(address);
    const transaction = TransactionBuilder.fromXdr(
      built.challenge,
      Networks.PUBLIC,
    );
    transaction.sign(keypair);

    expect(
      provider.verifySignedChallenge(address, transaction.toXDR()),
    ).toEqual({
      nonce: built.nonce,
      challengeHash: built.challengeHash,
    });

    const testnetProvider = new StellarChallengeProvider(
      buildConfigService({ 'stellar.network': 'testnet' }),
    );
    expect(
      testnetProvider.verifySignedChallenge(address, transaction.toXDR()),
    ).toBeNull();
  });

  it('falls back to defaults when config values are absent', () => {
    const provider = new StellarChallengeProvider(
      buildConfigService({
        'stellar.network': undefined,
        'app.authDomain': undefined,
        'app.authChallengeTtlSeconds': undefined,
      }),
    );
    const built = provider.buildChallenge(Keypair.random().publicKey());
    const transaction = TransactionBuilder.fromXdr(
      built.challenge,
      Networks.TESTNET,
    );
    expect(transaction).toBeInstanceOf(Transaction);
    if (!(transaction instanceof Transaction)) {
      throw new Error('Expected a Transaction');
    }
    const operation = transaction.operations[0];
    expect(operation.type).toBe('manageData');
    if (operation.type !== 'manageData') {
      throw new Error('Expected a manageData operation');
    }
    expect(operation.name).toBe('bridgelet.io auth');
  });

  it('accepts a challenge signed by the matching Stellar address', () => {
    const provider = new StellarChallengeProvider(buildConfigService());
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const built = provider.buildChallenge(address);
    const transaction = TransactionBuilder.fromXdr(
      built.challenge,
      Networks.TESTNET,
    );
    transaction.sign(keypair);

    const verified = provider.verifySignedChallenge(
      address,
      transaction.toXDR(),
    );

    expect(verified).toEqual({
      nonce: built.nonce,
      challengeHash: built.challengeHash,
    });
  });

  it('rejects a challenge signed by a different keypair', () => {
    const provider = new StellarChallengeProvider(buildConfigService());
    const address = Keypair.random().publicKey();
    const built = provider.buildChallenge(address);
    const transaction = TransactionBuilder.fromXdr(
      built.challenge,
      Networks.TESTNET,
    );
    transaction.sign(Keypair.random());

    expect(
      provider.verifySignedChallenge(address, transaction.toXDR()),
    ).toBeNull();
  });

  it('rejects an unsigned challenge', () => {
    const provider = new StellarChallengeProvider(buildConfigService());
    const address = Keypair.random().publicKey();
    const built = provider.buildChallenge(address);

    expect(provider.verifySignedChallenge(address, built.challenge)).toBeNull();
  });

  it('rejects a challenge presented for another address', () => {
    const provider = new StellarChallengeProvider(buildConfigService());
    const signer = Keypair.random();
    const otherAddress = Keypair.random().publicKey();
    const built = provider.buildChallenge(signer.publicKey());
    const transaction = TransactionBuilder.fromXdr(
      built.challenge,
      Networks.TESTNET,
    );
    transaction.sign(signer);

    expect(
      provider.verifySignedChallenge(otherAddress, transaction.toXDR()),
    ).toBeNull();
  });

  it('rejects malformed challenge XDR', () => {
    const provider = new StellarChallengeProvider(buildConfigService());

    expect(
      provider.verifySignedChallenge(
        Keypair.random().publicKey(),
        'not-a-valid-transaction',
      ),
    ).toBeNull();
  });

  it('rejects a transaction with an unexpected operation', () => {
    const provider = new StellarChallengeProvider(buildConfigService());
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const now = Math.floor(Date.now() / 1000);
    const transaction = new TransactionBuilder(new Account(address, '-1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
      timebounds: { minTime: now, maxTime: now + 300 },
    })
      .addOperation(
        Operation.manageData({
          name: 'other-domain auth',
          value: 'a'.repeat(64),
          source: address,
        }),
      )
      .build();
    transaction.sign(keypair);

    expect(
      provider.verifySignedChallenge(address, transaction.toXDR()),
    ).toBeNull();
  });
});
