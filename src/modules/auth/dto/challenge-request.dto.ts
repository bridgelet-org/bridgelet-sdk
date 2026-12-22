import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';
import { IsStellarPublicKey } from '../../../common/validators/is-stellar-public-key.validator.js';

export class ChallengeRequestDto {
  @ApiProperty({
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    description:
      'Stellar public key (G..., 56 characters) of the wallet requesting sign-in',
  })
  @IsString()
  @IsNotEmpty()
  @IsStellarPublicKey()
  address: string;
}
