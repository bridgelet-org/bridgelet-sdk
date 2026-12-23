import { ApiProperty } from '@nestjs/swagger';

export class SmartAccountRelayResponseDto {
  @ApiProperty({
    description:
      'Whether the sponsored transaction was accepted by the relayer',
  })
  success: boolean;

  @ApiProperty({
    required: false,
    description:
      'Submitted Stellar transaction hash, when returned by the relayer',
  })
  txHash?: string;

  @ApiProperty({
    required: false,
    description: 'Opaque relayer transaction identifier',
  })
  transactionId?: string;

  @ApiProperty({
    required: false,
    description: 'Relayer-reported transaction status',
  })
  status?: string;
}
