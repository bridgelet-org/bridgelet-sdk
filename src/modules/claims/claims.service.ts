import { Injectable } from '@nestjs/common';
import { ClaimLookupProvider } from './providers/claim-lookup.provider.js';
import { TokenVerificationProvider } from './providers/token-verification.provider.js';
import { ClaimDetailsDto } from './dto/claim-details.dto.js';
import { ClaimVerificationResponseDto } from './dto/claim-verification-response.dto.js';
import { ClaimRedemptionProvider } from './providers/claim-redemption.provider.js';
import { ClaimRedemptionResponseDto } from './dto/claim-redemption-response.dto.js';
import { SmartAccountRelayProvider } from './providers/smart-account-relay.provider.js';
import { SmartAccountRelayResponseDto } from './dto/smart-account-relay-response.dto.js';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter } from 'prom-client';

@Injectable()
export class ClaimsService {
  constructor(
    private readonly claimLookupProvider: ClaimLookupProvider,
    private readonly tokenVerificationProvider: TokenVerificationProvider,
    private claimRedemptionProvider: ClaimRedemptionProvider,
    private readonly smartAccountRelayProvider: SmartAccountRelayProvider,
    @InjectMetric('claim_redemption_total')
    private readonly claimRedemptionCounter: Counter<string>,
  ) {}

  public async findClaimById(id: string): Promise<ClaimDetailsDto> {
    return this.claimLookupProvider.findClaimById(id);
  }

  public async verifyClaimToken(
    token: string,
  ): Promise<ClaimVerificationResponseDto> {
    return this.tokenVerificationProvider.verifyClaimToken(token);
  }
  public async redeemClaim(
    token: string,
    destinationAddress: string,
  ): Promise<ClaimRedemptionResponseDto> {
    this.claimRedemptionCounter.inc();
    return this.claimRedemptionProvider.redeemClaim(token, destinationAddress);
  }

  public async relaySmartAccountDeployment(
    claimToken: string,
    transactionXdr: string | undefined,
    ip?: string | null,
    kitFunc?: string,
    kitAuth?: string[],
  ): Promise<SmartAccountRelayResponseDto> {
    if (kitFunc !== undefined || kitAuth !== undefined) {
      return this.smartAccountRelayProvider.relaySmartAccountDeployment(
        claimToken,
        transactionXdr,
        ip,
        kitFunc,
        kitAuth,
      );
    }
    return this.smartAccountRelayProvider.relaySmartAccountDeployment(
      claimToken,
      transactionXdr,
      ip,
    );
  }
}
