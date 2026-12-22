import { ApiProperty } from '@nestjs/swagger';

export class ClaimLinkResponseDto {
  @ApiProperty({
    description:
      'Fresh claim URL for this account. Returned once; the previous claim URL is no longer valid.',
    example: 'https://bridgelet.app/claim/eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    format: 'uri',
    readOnly: true,
  })
  claimUrl: string;
}
