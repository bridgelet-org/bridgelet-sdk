import {
  Injectable,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Horizon,
  Keypair,
  TransactionBuilder,
  Operation,
  Asset,
  BASE_FEE,
  Networks,
  Address,
  nativeToScVal,
  rpc as SorobanRpc,
} from '@stellar/stellar-sdk';
import { StellarAddressValidator } from '../../../common/validators/stellar-address.validator.js';
import { parseAmountToStroops } from '../../../common/utils/stellar-asset.util.js';
import type { ExecuteTransactionParams } from '../interfaces/execute-transaction-params.interface.js';
import type { TransactionResult } from '../interfaces/transaction-result.interface.js';
import type { MergeAccountParams } from '../interfaces/merge-account-params.interface.js';
import type { RemoveTrustlineParams } from '../interfaces/remove-trustline-params.interface.js';
import type { StellarAccountSnapshot } from '../interfaces/stellar-account-snapshot.interface.js';

/**
 * Fee-bump metadata Horizon returns on a submission.
 *
 * The SDK declares these fields on the wider `TransactionResponse` but not on
 * `SubmitTransactionResponse`, which is what `submitTransaction()` is typed to
 * return - even though Horizon includes them in the submission response for a
 * fee-bumped transaction. Narrowed here so the values can be read without
 * casting to `any`. This is the same SDK-versus-wire gap already documented
 * for `ledger` in transaction-result.interface.ts (#649).
 */
interface FeeBumpSubmitFields {
  fee_bump_transaction?: { hash: string };
  inner_transaction?: { hash: string };
}

interface HorizonErrorResponse {
  response?: {
    status?: number;
    data?: {
      extras?: unknown;
    };
  };
  message: string;
  stack?: string;
}

const CONTRACT_TRANSFER_TIMEOUT_MS = 30_000;
const CONTRACT_TRANSFER_POLL_INTERVAL_MS = 1_000;
const CONTRACT_TRANSFER_RETRY_DELAY_MS = 500;
const CONTRACT_TRANSFER_MAX_SUBMIT_ATTEMPTS = 3;

@Injectable()
export class TransactionProvider {
  private readonly logger = new Logger(TransactionProvider.name);
  private readonly server: Horizon.Server;
  private readonly networkPassphrase: string;
  private sorobanServer?: SorobanRpc.Server;

  constructor(private readonly configService: ConfigService) {
    const horizonUrl =
      this.configService.getOrThrow<string>('stellar.horizonUrl');
    this.server = new Horizon.Server(horizonUrl);

    const network = this.configService.getOrThrow<string>('stellar.network');
    this.networkPassphrase =
      network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

    this.logger.log('Initialized TransactionProvider');
  }

  /**
   * Execute sweep transaction: transfer all funds to destination
   */
  public async executeSweepTransaction(
    params: ExecuteTransactionParams,
  ): Promise<TransactionResult> {
    this.logger.log(
      `Executing sweep transaction to ${params.destinationAddress}`,
    );

    try {
      // Create keypair from ephemeral secret
      const sourceKeypair = Keypair.fromSecret(params.ephemeralSecret);

      if (
        StellarAddressValidator.isContractAddress(params.destinationAddress)
      ) {
        const contractResult = await this.executeContractSweepTransaction(
          params,
          sourceKeypair,
        );
        this.logger.log(
          `Contract sweep transaction successful: ${contractResult.hash}`,
        );
        return contractResult;
      }

      // Load source account
      const sourceAccount = await this.server.loadAccount(
        sourceKeypair.publicKey(),
      );

      // Parse asset (format: "CODE:ISSUER" or "native")
      const asset = this.parseAsset(params.asset);

      // Build payment transaction
      const transaction = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          Operation.payment({
            destination: params.destinationAddress,
            asset: asset,
            amount: params.amount,
          }),
        )
        .setTimeout(30)
        .build();

      // Sign with ephemeral account
      transaction.sign(sourceKeypair);

      // Submit transaction
      const result = await this.server.submitTransaction(transaction);

      this.logger.log(`Sweep transaction successful: ${result.hash}`);

      const ledger = this.toLedgerNumber(result.ledger);

      return {
        hash: result.hash,
        ledger: ledger,
        successful: result.successful,
        timestamp: new Date(),
        ...this.describeFeeBump(result),
      };
    } catch (error) {
      const typedError = error as HorizonErrorResponse;
      this.logger.error(
        `Sweep transaction failed: ${typedError.message}`,
        typedError.stack,
      );

      // Extract more details from Horizon error
      if (typedError.response?.data) {
        const extras = typedError.response.data.extras;
        this.logger.error(`Transaction extras: ${JSON.stringify(extras)}`);
      }

      throw new InternalServerErrorException(
        `Sweep transaction failed: ${typedError.message}`,
      );
    }
  }

  private async executeContractSweepTransaction(
    params: ExecuteTransactionParams,
    sourceKeypair: Keypair,
  ): Promise<TransactionResult> {
    const sorobanServer = this.getSorobanServer();
    const sourceAccount = await sorobanServer.getAccount(
      sourceKeypair.publicKey(),
    );
    const asset = this.parseAsset(params.asset);
    const contractId = asset.contractId(this.networkPassphrase);
    const stroops = parseAmountToStroops(params.amount);

    const transaction = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: contractId,
          function: 'transfer',
          args: [
            Address.fromString(sourceKeypair.publicKey()).toScVal(),
            Address.fromString(params.destinationAddress).toScVal(),
            nativeToScVal(stroops, { type: 'i128' }),
          ],
        }),
      )
      .setTimeout(30)
      .build();

    const preparedTransaction =
      await sorobanServer.prepareTransaction(transaction);
    preparedTransaction.sign(sourceKeypair);

    return this.submitAndConfirmContractTransfer(
      sorobanServer,
      preparedTransaction,
    );
  }

  private getSorobanServer(): SorobanRpc.Server {
    if (!this.sorobanServer) {
      const sorobanRpcUrl = this.configService.getOrThrow<string>(
        'stellar.sorobanRpcUrl',
      );
      this.sorobanServer = new SorobanRpc.Server(sorobanRpcUrl);
    }

    return this.sorobanServer;
  }

  private async submitAndConfirmContractTransfer(
    sorobanServer: SorobanRpc.Server,
    transaction: Awaited<ReturnType<SorobanRpc.Server['prepareTransaction']>>,
  ): Promise<TransactionResult> {
    const hash = Buffer.from(transaction.hash()).toString('hex');
    const deadline = Date.now() + CONTRACT_TRANSFER_TIMEOUT_MS;
    let lastError: unknown;

    for (
      let attempt = 0;
      attempt < CONTRACT_TRANSFER_MAX_SUBMIT_ATTEMPTS;
      attempt++
    ) {
      if (attempt > 0) {
        let existing: SorobanRpc.Api.GetTransactionResponse | undefined;
        try {
          existing = await sorobanServer.getTransaction(hash);
        } catch (error) {
          lastError = error;
        }

        if (existing?.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
          return this.buildContractTransferResult(hash, existing.ledger);
        }
        if (existing?.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
          throw new Error(`Contract transfer transaction ${hash} failed`);
        }
      }

      let sendResult: SorobanRpc.Api.SendTransactionResponse;
      try {
        sendResult = await sorobanServer.sendTransaction(transaction);
      } catch (error) {
        lastError = error;
        if (attempt + 1 >= CONTRACT_TRANSFER_MAX_SUBMIT_ATTEMPTS) {
          throw error;
        }
        await this.wait(CONTRACT_TRANSFER_RETRY_DELAY_MS);
        continue;
      }

      if (sendResult.status === 'ERROR') {
        throw new Error(
          `Contract transfer transaction rejected: ${JSON.stringify(
            sendResult.errorResult ?? 'unknown',
          )}`,
        );
      }

      if (sendResult.status === 'TRY_AGAIN_LATER') {
        lastError = new Error('Soroban RPC requested a retry');
        if (attempt + 1 >= CONTRACT_TRANSFER_MAX_SUBMIT_ATTEMPTS) {
          throw lastError;
        }
        await this.wait(CONTRACT_TRANSFER_RETRY_DELAY_MS);
        continue;
      }

      return this.waitForContractTransfer(
        sorobanServer,
        sendResult.hash || hash,
        deadline,
      );
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Contract transfer transaction submission failed');
  }

  private async waitForContractTransfer(
    sorobanServer: SorobanRpc.Server,
    hash: string,
    deadline: number,
  ): Promise<TransactionResult> {
    let lastError: unknown;

    while (Date.now() < deadline) {
      let transaction: SorobanRpc.Api.GetTransactionResponse | undefined;
      try {
        transaction = await sorobanServer.getTransaction(hash);
      } catch (error) {
        lastError = error;
      }

      if (transaction?.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        return this.buildContractTransferResult(hash, transaction.ledger);
      }
      if (transaction?.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Contract transfer transaction ${hash} failed`);
      }

      await this.wait(CONTRACT_TRANSFER_POLL_INTERVAL_MS);
    }

    const detail = lastError instanceof Error ? `: ${lastError.message}` : '';
    throw new Error(
      `Contract transfer transaction ${hash} was not confirmed before timeout${detail}`,
    );
  }

  private buildContractTransferResult(
    hash: string,
    rawLedger: number | string,
  ): TransactionResult {
    return {
      hash,
      ledger: this.toLedgerNumber(rawLedger),
      successful: true,
      timestamp: new Date(),
      feeBump: false,
    };
  }

  private wait(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  /**
   * Merge ephemeral account into destination to reclaim base reserve
   */
  public async mergeAccount(
    params: MergeAccountParams,
  ): Promise<TransactionResult> {
    try {
      // Create keypair from ephemeral secret
      const sourceKeypair = Keypair.fromSecret(params.ephemeralSecret);

      this.logger.log(
        `Merging account ${sourceKeypair.publicKey()} into ${params.destinationAddress}`,
      );

      // Load source account
      const sourceAccount = await this.server.loadAccount(
        sourceKeypair.publicKey(),
      );

      // Build account merge transaction
      const transaction = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          Operation.accountMerge({
            destination: params.destinationAddress,
          }),
        )
        .setTimeout(30)
        .build();

      // Sign with ephemeral account
      transaction.sign(sourceKeypair);

      // Submit transaction
      const result = await this.server.submitTransaction(transaction);

      this.logger.log(`Account merge successful: ${result.hash}`);

      return {
        hash: result.hash,
        ledger: this.toLedgerNumber(result.ledger),
        successful: result.successful,
        timestamp: new Date(),
        ...this.describeFeeBump(result),
      };
    } catch (error) {
      // Account merge can fail if account still has offers or trustlines
      // This is non-critical as the main sweep was successful
      const typedError = error as HorizonErrorResponse;
      this.logger.warn(
        `Account merge failed (non-critical): ${typedError.message}`,
      );

      throw error; // Re-throw so caller can handle
    }
  }

  /**
   * Coerce Horizon's `ledger` to a number (#647).
   *
   * transaction-result.interface.ts documents that the wire value can be a
   * string even though the SDK types it as `number`. Both submission paths go
   * through this helper so they cannot drift apart again - mergeAccount
   * previously returned `result.ledger` unconverted, so a string ledger would
   * reach consumers typed as a number.
   */
  private toLedgerNumber(rawLedger: number | string): number {
    const ledger = Number(rawLedger);

    if (Number.isNaN(ledger)) {
      throw new Error(`Invalid ledger value: ${rawLedger}`);
    }

    return ledger;
  }

  /**
   * Derive the fee-bump audit fields from a Horizon submission response (#649).
   *
   * Returns `feeBump: false` when Horizon reports no fee-bump envelope, so the
   * field is always populated rather than merely absent.
   */
  private describeFeeBump(
    result: Horizon.HorizonApi.SubmitTransactionResponse,
  ): {
    feeBump: boolean;
    innerTransactionHash?: string;
  } {
    const feeBumpFields = result as FeeBumpSubmitFields;
    const innerTransactionHash = feeBumpFields.inner_transaction?.hash;

    return {
      feeBump: Boolean(feeBumpFields.fee_bump_transaction),
      ...(innerTransactionHash !== undefined ? { innerTransactionHash } : {}),
    };
  }

  /**
   * Parse asset string into Stellar Asset object
   */
  private parseAsset(assetString: string): Asset {
    if (assetString === 'native' || assetString === 'XLM') {
      return Asset.native();
    }

    // Format: "CODE:ISSUER"
    const parts = assetString.split(':');
    if (parts.length !== 2) {
      throw new Error(`Invalid asset format: ${assetString}`);
    }

    const [code, issuer] = parts;
    return new Asset(code, issuer);
  }

  /**
   * Read the full classic-account state needed by the reclamation job.
   *
   * Returns `null` when Horizon reports that the account no longer exists,
   * which is how a run resumes after a crash that happened after AccountMerge
   * was submitted but before the database was updated.
   */
  public async getAccountSnapshot(
    publicKey: string,
  ): Promise<StellarAccountSnapshot | null> {
    try {
      const account = await this.server.loadAccount(publicKey);
      const nativeBalance = account.balances.find(
        (balance) => balance.asset_type === 'native',
      );

      if (!nativeBalance) {
        throw new Error(`Account ${publicKey} has no native balance entry`);
      }

      const trustlines = account.balances
        .filter(
          (balance) =>
            balance.asset_type !== 'native' &&
            'asset_code' in balance &&
            'asset_issuer' in balance,
        )
        .map((balance) => ({
          asset: `${balance.asset_code}:${balance.asset_issuer}`,
          code: balance.asset_code,
          issuer: balance.asset_issuer,
          balance: balance.balance,
        }));

      return {
        publicKey,
        nativeBalance: nativeBalance.balance,
        trustlines,
      };
    } catch (error) {
      const typedError = error as HorizonErrorResponse;
      if (typedError.response?.status === 404) {
        return null;
      }

      this.logger.error(
        `Failed to get account snapshot: ${typedError.message}`,
        typedError.stack,
      );
      throw error;
    }
  }

  /**
   * Remove a non-native trustline before AccountMerge. Stellar rejects a merge
   * while any trustline remains, even one with a zero balance.
   */
  public async removeTrustline(
    params: RemoveTrustlineParams,
  ): Promise<TransactionResult> {
    this.logger.log(`Removing trustline for asset: ${params.asset}`);

    try {
      const sourceKeypair = Keypair.fromSecret(params.ephemeralSecret);
      const sourceAccount = await this.server.loadAccount(
        sourceKeypair.publicKey(),
      );
      const asset = this.parseAsset(params.asset);

      if (asset.isNative()) {
        throw new Error('Cannot remove the native asset trustline');
      }

      const transaction = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          Operation.changeTrust({
            asset,
            limit: '0',
          }),
        )
        .setTimeout(30)
        .build();

      transaction.sign(sourceKeypair);
      const result = await this.server.submitTransaction(transaction);

      this.logger.log(`Trustline removal successful: ${result.hash}`);

      return {
        hash: result.hash,
        ledger: this.toLedgerNumber(result.ledger),
        successful: result.successful,
        timestamp: new Date(),
        ...this.describeFeeBump(result),
      };
    } catch (error) {
      const typedError = error as HorizonErrorResponse;
      this.logger.error(
        `Trustline removal failed: ${typedError.message}`,
        typedError.stack,
      );
      throw error;
    }
  }

  /**
   * Get account balance for verification
   */
  public async getAccountBalance(
    publicKey: string,
    asset: string,
  ): Promise<string> {
    try {
      const account = await this.server.loadAccount(publicKey);
      const parsedAsset = this.parseAsset(asset);
      const balance = account.balances.find((b) => {
        if (parsedAsset.isNative()) {
          return b.asset_type === 'native';
        }
        return (
          b.asset_type !== 'native' &&
          'asset_code' in b &&
          'asset_issuer' in b &&
          b.asset_code === parsedAsset.getCode() &&
          b.asset_issuer === parsedAsset.getIssuer()
        );
      });
      return balance?.balance || '0';
    } catch (error) {
      const typedError = error as HorizonErrorResponse;
      this.logger.error(`Failed to get account balance: ${typedError.message}`);
      throw error;
    }
  }
}
