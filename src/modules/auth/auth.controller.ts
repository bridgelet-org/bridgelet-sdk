import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AuthService } from './auth.service.js';
import { ChallengeRequestDto } from './dto/challenge-request.dto.js';
import { ChallengeResponseDto } from './dto/challenge-response.dto.js';
import { VerifyChallengeDto } from './dto/verify-challenge.dto.js';
import { SenderTokenResponseDto } from './dto/sender-token-response.dto.js';

@ApiTags('auth')
@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('challenge')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Request a Stellar wallet sign-in challenge',
    description:
      'Creates a one-time, 5-minute SEP-10-style challenge transaction bound ' +
      'to the supplied Stellar address and the SDK domain. The challenge is ' +
      'stored server-side and must be signed with the wallet transaction ' +
      'signer (for example Freighter signTransaction). It is never submitted ' +
      'to the network.',
  })
  @ApiBody({ type: ChallengeRequestDto })
  @ApiResponse({
    status: 201,
    description: 'One-time challenge created',
    type: ChallengeResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid Stellar address' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  public async challenge(
    @Body() dto: ChallengeRequestDto,
  ): Promise<ChallengeResponseDto> {
    return this.authService.createChallenge(dto.address);
  }

  @Post('verify')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary: 'Verify a signed challenge and issue a sender token',
    description:
      'Verifies the Ed25519 signature over the stored one-time challenge, ' +
      'consumes the nonce, and returns a short-lived sender JWT. The token ' +
      'carries sub set to the signing Stellar address and role set to sender, ' +
      'and expires after about 1 hour.',
  })
  @ApiBody({ type: VerifyChallengeDto })
  @ApiResponse({
    status: 201,
    description: 'Challenge verified and sender token issued',
    type: SenderTokenResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid, expired, reused or mismatched challenge signature',
  })
  @ApiResponse({ status: 400, description: 'Invalid request body' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  public async verify(
    @Body() dto: VerifyChallengeDto,
  ): Promise<SenderTokenResponseDto> {
    return this.authService.verifyChallenge(dto.address, dto.signedChallenge);
  }
}
