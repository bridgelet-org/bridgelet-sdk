import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsNotEmpty } from 'class-validator';
import { IsClaimDestination } from '../../../common/validators/is-claim-destination.validator.js';

export class RedeemClaimDto {
  @ApiProperty({
    example:
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJhY2NvdW50SWQiOiI0ZWJhZTMzYi01YjkzLTQyNGMtODU4ZC1kNzlhZmM3MDhhZjUiLCJjbGFpbVRva2VuSGFzaCI6ImQzZjJhMjhjOWE5YzQ5NTQ2MzA0YWE3ZjA4YmQ2YjkxIn0.P7z6qW8xYzK3mN2vP5rS9tU4vW1xY3zK7mN9oP2qR5',
    description: 'JWT claim token extracted from the claim URL',
  })
  @IsString({
    message: 'claimToken must be a string',
  })
  @IsNotEmpty({
    message: 'claimToken is required',
  })
  claimToken: string;

  @ApiProperty({
    example: 'GBBD47UZQ5YLQYYTWTCB7X3DUEEVZMDVGFBRNZPMZDWQWKCFN3EOZQKQ',
    description:
      'Stellar destination address. Classic G addresses are always accepted. C contract addresses require CLAIM_ALLOW_CONTRACT_DESTINATIONS=true.',
  })
  @IsString({
    message: 'destinationAddress must be a string',
  })
  @IsNotEmpty({
    message: 'destinationAddress is required',
  })
  @IsClaimDestination()
  destinationAddress: string;
}
