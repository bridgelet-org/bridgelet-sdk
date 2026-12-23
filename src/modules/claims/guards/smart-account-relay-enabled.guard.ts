import {
  CanActivate,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isSmartAccountSponsorshipAvailable } from '../../../config/sponsorship.util.js';

/**
 * Controls endpoint existence for #1294: when the feature flag or sponsor
 * configuration is absent, every request to the relay route is a 404 before
 * validation or handler execution.
 */
@Injectable()
export class SmartAccountRelayEnabledGuard implements CanActivate {
  constructor(@Optional() private readonly configService?: ConfigService) {}

  canActivate(): boolean {
    if (
      !this.configService ||
      !isSmartAccountSponsorshipAvailable(this.configService)
    ) {
      throw new NotFoundException('Not Found');
    }
    return true;
  }
}
