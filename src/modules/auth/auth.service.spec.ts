import { UnauthorizedException } from '@nestjs/common';
import { AuthService, INVALID_CHALLENGE_MESSAGE } from './auth.service.js';
import { AuthChallengeProvider } from './providers/auth-challenge.provider.js';
import { SenderTokenProvider } from './providers/sender-token.provider.js';
import { StellarChallengeProvider } from './providers/stellar-challenge.provider.js';
import { AuthChallenge } from './entities/auth-challenge.entity.js';

const ADDRESS = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NONCE = 'a'.repeat(64);
const CHALLENGE_HASH = 'b'.repeat(64);

describe('AuthService', () => {
  let service: AuthService;
  let stellarChallengeProvider: jest.Mocked<StellarChallengeProvider>;
  let authChallengeProvider: jest.Mocked<AuthChallengeProvider>;
  let senderTokenProvider: jest.Mocked<SenderTokenProvider>;

  const unexpiredStoredChallenge = (): AuthChallenge => ({
    id: 'challenge-1',
    address: ADDRESS,
    nonce: NONCE,
    challengeHash: CHALLENGE_HASH,
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    createdAt: new Date(),
  });

  beforeEach(() => {
    stellarChallengeProvider = {
      buildChallenge: jest.fn(),
      verifySignedChallenge: jest.fn(),
    } as unknown as jest.Mocked<StellarChallengeProvider>;
    authChallengeProvider = {
      create: jest.fn(),
      findByAddressAndNonce: jest.fn(),
      consume: jest.fn(),
    } as unknown as jest.Mocked<AuthChallengeProvider>;
    senderTokenProvider = {
      issue: jest.fn(),
    } as unknown as jest.Mocked<SenderTokenProvider>;
    service = new AuthService(
      stellarChallengeProvider,
      authChallengeProvider,
      senderTokenProvider,
    );
  });

  describe('createChallenge', () => {
    it('stores the challenge server-side and returns challenge + expiry', async () => {
      const expiresAt = new Date('2030-01-01T00:05:00.000Z');
      stellarChallengeProvider.buildChallenge.mockReturnValue({
        nonce: NONCE,
        challenge: 'signed-xdr',
        challengeHash: CHALLENGE_HASH,
        expiresAt,
      });

      await expect(service.createChallenge(ADDRESS)).resolves.toEqual({
        challenge: 'signed-xdr',
        expiresAt,
      });
      expect(authChallengeProvider.create).toHaveBeenCalledWith({
        address: ADDRESS,
        nonce: NONCE,
        challengeHash: CHALLENGE_HASH,
        expiresAt,
      });
    });
  });

  describe('verifyChallenge', () => {
    const arrangeValidSignature = (): void => {
      stellarChallengeProvider.verifySignedChallenge.mockReturnValue({
        nonce: NONCE,
        challengeHash: CHALLENGE_HASH,
      });
    };

    it('issues a sender token for a valid signature and consumes the nonce', async () => {
      arrangeValidSignature();
      authChallengeProvider.findByAddressAndNonce.mockResolvedValue(
        unexpiredStoredChallenge(),
      );
      authChallengeProvider.consume.mockResolvedValue(true);
      const issued = {
        token: 'sender.jwt',
        expiresAt: new Date('2030-01-01T01:00:00.000Z'),
      };
      senderTokenProvider.issue.mockResolvedValue(issued);

      await expect(
        service.verifyChallenge(ADDRESS, 'signed-xdr'),
      ).resolves.toEqual(issued);
      expect(authChallengeProvider.consume).toHaveBeenCalledWith('challenge-1');
      expect(senderTokenProvider.issue).toHaveBeenCalledWith(ADDRESS);
    });

    it('rejects a bad signature with a generic 401', async () => {
      stellarChallengeProvider.verifySignedChallenge.mockReturnValue(null);

      await expect(service.verifyChallenge(ADDRESS, 'bad-xdr')).rejects.toThrow(
        new UnauthorizedException(INVALID_CHALLENGE_MESSAGE),
      );
      expect(authChallengeProvider.consume).not.toHaveBeenCalled();
      expect(senderTokenProvider.issue).not.toHaveBeenCalled();
    });

    it('rejects a challenge for another address or unknown nonce', async () => {
      arrangeValidSignature();
      authChallengeProvider.findByAddressAndNonce.mockResolvedValue(null);

      await expect(
        service.verifyChallenge(ADDRESS, 'signed-xdr'),
      ).rejects.toThrow(new UnauthorizedException(INVALID_CHALLENGE_MESSAGE));
      expect(senderTokenProvider.issue).not.toHaveBeenCalled();
    });

    it('rejects a reused challenge', async () => {
      arrangeValidSignature();
      const reused = {
        ...unexpiredStoredChallenge(),
        usedAt: new Date(),
      } as AuthChallenge;
      authChallengeProvider.findByAddressAndNonce.mockResolvedValue(reused);

      await expect(
        service.verifyChallenge(ADDRESS, 'signed-xdr'),
      ).rejects.toThrow(new UnauthorizedException(INVALID_CHALLENGE_MESSAGE));
      expect(authChallengeProvider.consume).not.toHaveBeenCalled();
    });

    it('rejects an expired challenge', async () => {
      arrangeValidSignature();
      const expired = {
        ...unexpiredStoredChallenge(),
        expiresAt: new Date(Date.now() - 60_000),
      };
      authChallengeProvider.findByAddressAndNonce.mockResolvedValue(expired);

      await expect(
        service.verifyChallenge(ADDRESS, 'signed-xdr'),
      ).rejects.toThrow(new UnauthorizedException(INVALID_CHALLENGE_MESSAGE));
      expect(authChallengeProvider.consume).not.toHaveBeenCalled();
    });

    it('rejects a signed transaction whose hash does not match the stored challenge', async () => {
      stellarChallengeProvider.verifySignedChallenge.mockReturnValue({
        nonce: NONCE,
        challengeHash: 'c'.repeat(64),
      });
      authChallengeProvider.findByAddressAndNonce.mockResolvedValue(
        unexpiredStoredChallenge(),
      );

      await expect(
        service.verifyChallenge(ADDRESS, 'signed-xdr'),
      ).rejects.toThrow(new UnauthorizedException(INVALID_CHALLENGE_MESSAGE));
      expect(authChallengeProvider.consume).not.toHaveBeenCalled();
    });

    it('rejects when the nonce was consumed concurrently', async () => {
      arrangeValidSignature();
      authChallengeProvider.findByAddressAndNonce.mockResolvedValue(
        unexpiredStoredChallenge(),
      );
      authChallengeProvider.consume.mockResolvedValue(false);

      await expect(
        service.verifyChallenge(ADDRESS, 'signed-xdr'),
      ).rejects.toThrow(new UnauthorizedException(INVALID_CHALLENGE_MESSAGE));
      expect(senderTokenProvider.issue).not.toHaveBeenCalled();
    });
  });
});
