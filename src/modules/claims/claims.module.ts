import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClaimsController } from './claims.controller.js';
import { ClaimsService } from './claims.service.js';
import { Claim } from './entities/claim.entity.js';
import { Account } from '../accounts/entities/account.entity.js';
import { ClaimAuditLog } from './entities/claim-audit-log.entity.js';
import { ClaimSponsorship } from './entities/claim-sponsorship.entity.js';

import { ClaimLookupProvider } from './providers/claim-lookup.provider.js';
import { TokenVerificationProvider } from './providers/token-verification.provider.js';
import { ClaimRedemptionProvider } from './providers/claim-redemption.provider.js';
import { ClaimAuditProvider } from './providers/claim-audit.provider.js';
import { SmartAccountRelayProvider } from './providers/smart-account-relay.provider.js';
import { SmartAccountRelayRateLimiter } from './providers/smart-account-relay-rate-limiter.js';
import { SmartAccountRelayEnabledGuard } from './guards/smart-account-relay-enabled.guard.js';
import { SweepsModule } from '../sweeps/sweeps.module.js';
import { WebhooksModule } from '../webhooks/webhooks.module.js';
import { AccountEventsModule } from '../account-events/account-events.module.js';
import { makeCounterProvider } from '@willsoto/nestjs-prometheus';

const claimRedemptionCounter = makeCounterProvider({
  name: 'claim_redemption_total',
  help: 'Total number of claims redeemed',
});

const smartAccountRelayRequestsCounter = makeCounterProvider({
  name: 'smart_account_relay_requests_total',
  help: 'Total number of smart-account deployment relay requests',
});

const smartAccountRelayRejectionsCounter = makeCounterProvider({
  name: 'smart_account_relay_rejections_total',
  help: 'Total number of rejected smart-account deployment relay requests',
  labelNames: ['reason'],
});

const smartAccountRelaySpendCounter = makeCounterProvider({
  name: 'smart_account_relay_spend_stroops_total',
  help: 'Projected stroops sponsored for accepted smart-account deployments',
});

@Module({
  imports: [
    TypeOrmModule.forFeature([Claim, Account, ClaimAuditLog, ClaimSponsorship]),
    SweepsModule,
    WebhooksModule,
    AccountEventsModule,
  ],
  controllers: [ClaimsController],
  providers: [
    ClaimsService,
    ClaimLookupProvider,
    ClaimRedemptionProvider,
    TokenVerificationProvider,
    claimRedemptionCounter,
    ClaimAuditProvider,
    SmartAccountRelayRateLimiter,
    SmartAccountRelayProvider,
    SmartAccountRelayEnabledGuard,
    smartAccountRelayRequestsCounter,
    smartAccountRelayRejectionsCounter,
    smartAccountRelaySpendCounter,
  ],
  exports: [ClaimsService],
})
export class ClaimsModule {}
