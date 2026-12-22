import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';
import { IsStellarPublicKey } from '../../../common/validators/is-stellar-public-key.validator.js';

export class VerifyChallengeDto {
  @ApiProperty({
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    description:
      'Stellar public key (G..., 56 characters) that signed the challenge',
  })
  @IsString()
  @IsNotEmpty()
  @IsStellarPublicKey()
  address: string;

  @ApiProperty({
    example: 'AAAAAgAAAAB...base64-encoded-signed-transaction-xdr...AAAAAA==',
    description:
      'Base64-encoded Stellar transaction XDR returned by the wallet after ' +
      'signing the challenge transaction',
  })
  @IsString()
  @IsNotEmpty()
  signedChallenge: string;
}
