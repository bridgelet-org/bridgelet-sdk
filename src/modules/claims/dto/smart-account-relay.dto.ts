import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class SmartAccountRelayDto {
  @ApiProperty({
    description: 'JWT claim token for an account in pending_claim',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  @IsString()
  @IsNotEmpty()
  claimToken: string;

  @ApiPropertyOptional({
    description:
      'Base64-encoded Stellar transaction XDR deploying the smart-account WASM; only the allowlisted CreateContractV2 deployment is accepted. Provide either this or func + auth.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(140_000)
  transactionXdr?: string;

  @ApiPropertyOptional({
    description:
      'Base64-encoded CreateContractV2 host-function XDR from smart-account-kit. Provide with auth instead of transactionXdr.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(140_000)
  func?: string;

  @ApiPropertyOptional({
    description:
      'Base64-encoded Soroban authorization entries from smart-account-kit. Provide with func instead of transactionXdr.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(140_000, { each: true })
  auth?: string[];
}
