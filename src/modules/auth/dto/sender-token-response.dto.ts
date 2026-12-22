import { ApiProperty } from '@nestjs/swagger';

export class SenderTokenResponseDto {
  @ApiProperty({
    example:
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJHQUJD...sender-token',
    description:
      'Short-lived sender JWT. Send it as Authorization: Bearer <token>. ' +
      'The token carries sub set to the Stellar address and role set to sender.',
  })
  token: string;

  @ApiProperty({
    example: '2026-12-22T11:00:00.000Z',
    description:
      'ISO-8601 expiry timestamp of the sender token (about 1 hour by default)',
  })
  expiresAt: Date;
}
