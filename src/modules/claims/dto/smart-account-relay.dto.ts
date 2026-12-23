import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class SmartAccountRelayDto {
  @ApiProperty({
    description: 'JWT claim token for an account in pending_claim',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  @IsString()
  @IsNotEmpty()
  claimToken: string;

  @ApiProperty({
    description:
      'Base64-encoded Stellar transaction XDR deploying the smart-account WASM; only the allowlisted CreateContractV2 deployment is accepted.',
  })
  @IsString()
  @IsNotEmpty()
  transactionXdr: string;
}
