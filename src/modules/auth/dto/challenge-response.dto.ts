import { ApiProperty } from '@nestjs/swagger';

export class ChallengeResponseDto {
  @ApiProperty({
    example: 'AAAAAgAAAAB...base64-encoded-transaction-xdr...AAAAAA==',
    description:
      'Base64-encoded Stellar transaction XDR challenge. Sign it with the ' +
      'wallet transaction signer (for example Freighter signTransaction) for ' +
      'the configured Stellar network. The transaction is never submitted.',
  })
  challenge: string;

  @ApiProperty({
    example: '2026-12-22T10:05:00.000Z',
    description:
      'ISO-8601 expiry timestamp of the one-time challenge (5 minutes by default)',
  })
  expiresAt: Date;
}
