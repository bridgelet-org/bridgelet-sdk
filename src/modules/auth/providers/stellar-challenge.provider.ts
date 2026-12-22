import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { randomBytes } from 'crypto';

const NONCE_REGEX = /^[0-9a-f]{64}$/;

export interface BuiltChallenge {
  nonce: string;
  challenge: string;
  challengeHash: string;
  expiresAt: Date;
}

export interface VerifiedChallenge {
  nonce: string;
  challengeHash: string;
}

@Injectable()
export class StellarChallengeProvider {
  constructor(private readonly configService: ConfigService) {}

  buildChallenge(address: string): BuiltChallenge {
    const nonce = randomBytes(32).toString('hex');
    const nowSeconds = Math.floor(Date.now() / 1000);
    const ttl =
      this.configService.get<number>('app.authChallengeTtlSeconds') ?? 300;
    const expiresAtSeconds = nowSeconds + ttl;
    const expiresAt = new Date(expiresAtSeconds * 1000);
    const networkPassphrase = this.getNetworkPassphrase();
    const domain = this.getAuthDomain();

    // Sequence "-1" makes TransactionBuilder emit transaction sequence 0, the
    // SEP-10 challenge convention. The transaction is never submitted: it only
    // binds the nonce, address, domain and expiry to the wallet signature.
    const transaction = new TransactionBuilder(new Account(address, '-1'), {
      fee: BASE_FEE,
      networkPassphrase,
      timebounds: {
        minTime: nowSeconds,
        maxTime: expiresAtSeconds,
      },
    })
      .addOperation(
        Operation.manageData({
          name: `${domain} auth`,
          value: nonce,
          source: address,
        }),
      )
      .build();

    return {
      nonce,
      challenge: transaction.toXDR(),
      challengeHash: this.hashTransaction(transaction),
      expiresAt,
    };
  }

  verifySignedChallenge(
    address: string,
    signedChallenge: string,
  ): VerifiedChallenge | null {
    try {
      const transaction = TransactionBuilder.fromXdr(
        signedChallenge,
        this.getNetworkPassphrase(),
      );
      if (!(transaction instanceof Transaction)) {
        return null;
      }
      if (transaction.source !== address || transaction.sequence !== '0') {
        return null;
      }
      if (transaction.operations.length !== 1) {
        return null;
      }

      const operation = transaction.operations[0];
      if (
        operation.type !== 'manageData' ||
        operation.source !== address ||
        operation.name !== `${this.getAuthDomain()} auth` ||
        !operation.value
      ) {
        return null;
      }

      const nonce = Buffer.from(operation.value).toString('utf8');
      if (!NONCE_REGEX.test(nonce)) {
        return null;
      }

      const transactionHash = transaction.hash();
      const keypair = Keypair.fromPublicKey(address);
      const hasValidSignature = transaction.signatures.some((signature) =>
        keypair.verify(transactionHash, signature.signature),
      );
      if (!hasValidSignature) {
        return null;
      }

      return {
        nonce,
        challengeHash: this.hashBytes(transactionHash),
      };
    } catch {
      return null;
    }
  }

  private hashTransaction(transaction: Transaction): string {
    return this.hashBytes(transaction.hash());
  }

  private hashBytes(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString('hex');
  }

  private getNetworkPassphrase(): string {
    const network = this.configService.get<string>('stellar.network');
    return network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
  }

  private getAuthDomain(): string {
    const domain = this.configService.get<string>('app.authDomain')?.trim();
    return domain || 'bridgelet.io';
  }
}
