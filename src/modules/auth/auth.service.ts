import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthChallengeProvider } from './providers/auth-challenge.provider.js';
import { SenderTokenProvider } from './providers/sender-token.provider.js';
import { StellarChallengeProvider } from './providers/stellar-challenge.provider.js';
import { ChallengeResponseDto } from './dto/challenge-response.dto.js';
import { SenderTokenResponseDto } from './dto/sender-token-response.dto.js';

export const INVALID_CHALLENGE_MESSAGE = 'Invalid or expired challenge';

@Injectable()
export class AuthService {
  constructor(
    private readonly stellarChallengeProvider: StellarChallengeProvider,
    private readonly authChallengeProvider: AuthChallengeProvider,
    private readonly senderTokenProvider: SenderTokenProvider,
  ) {}

  async createChallenge(address: string): Promise<ChallengeResponseDto> {
    const built = this.stellarChallengeProvider.buildChallenge(address);
    await this.authChallengeProvider.create({
      address,
      nonce: built.nonce,
      challengeHash: built.challengeHash,
      expiresAt: built.expiresAt,
    });

    return {
      challenge: built.challenge,
      expiresAt: built.expiresAt,
    };
  }

  async verifyChallenge(
    address: string,
    signedChallenge: string,
  ): Promise<SenderTokenResponseDto> {
    const verified = this.stellarChallengeProvider.verifySignedChallenge(
      address,
      signedChallenge,
    );
    if (!verified) {
      throw new UnauthorizedException(INVALID_CHALLENGE_MESSAGE);
    }

    const stored = await this.authChallengeProvider.findByAddressAndNonce(
      address,
      verified.nonce,
    );
    if (!stored) {
      throw new UnauthorizedException(INVALID_CHALLENGE_MESSAGE);
    }
    if (
      stored.usedAt !== null ||
      stored.expiresAt.getTime() <= Date.now() ||
      stored.challengeHash !== verified.challengeHash
    ) {
      throw new UnauthorizedException(INVALID_CHALLENGE_MESSAGE);
    }

    // Conditional update on usedAt keeps the nonce single-use even when two
    // verification requests race with the same signed challenge.
    const consumed = await this.authChallengeProvider.consume(stored.id);
    if (!consumed) {
      throw new UnauthorizedException(INVALID_CHALLENGE_MESSAGE);
    }

    return this.senderTokenProvider.issue(address);
  }
}
