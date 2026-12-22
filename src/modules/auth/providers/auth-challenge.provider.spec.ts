import { AuthChallengeProvider } from './auth-challenge.provider.js';
import { AuthChallenge } from '../entities/auth-challenge.entity.js';
import { IsNull, Repository } from 'typeorm';

describe('AuthChallengeProvider', () => {
  let provider: AuthChallengeProvider;
  let repository: jest.Mocked<Repository<AuthChallenge>>;

  beforeEach(() => {
    repository = {
      create: jest.fn(),
      save: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
    } as unknown as jest.Mocked<Repository<AuthChallenge>>;
    provider = new AuthChallengeProvider(repository);
  });

  it('persists a newly created challenge', async () => {
    const params = {
      address: 'GADDRESS',
      nonce: 'a'.repeat(64),
      challengeHash: 'b'.repeat(64),
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    };
    const entity = { id: 'challenge-1', ...params } as AuthChallenge;
    repository.create.mockReturnValue(entity);
    repository.save.mockResolvedValue(entity);

    await expect(provider.create(params)).resolves.toBe(entity);
    expect(repository.create).toHaveBeenCalledWith(params);
    expect(repository.save).toHaveBeenCalledWith(entity);
  });

  it('looks a challenge up by address and nonce', async () => {
    const entity = { id: 'challenge-1' } as AuthChallenge;
    repository.findOne.mockResolvedValue(entity);

    await expect(
      provider.findByAddressAndNonce('GADDRESS', 'a'.repeat(64)),
    ).resolves.toBe(entity);
    expect(repository.findOne).toHaveBeenCalledWith({
      where: { address: 'GADDRESS', nonce: 'a'.repeat(64) },
    });
  });

  it('returns true when the challenge was consumed', async () => {
    repository.update.mockResolvedValue({
      affected: 1,
      raw: [],
      generatedMaps: [],
    });

    await expect(provider.consume('challenge-1')).resolves.toBe(true);
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'challenge-1', usedAt: IsNull() },
      { usedAt: expect.any(Date) as Date },
    );
  });

  it('returns false when the challenge was already consumed', async () => {
    repository.update.mockResolvedValue({
      affected: 0,
      raw: [],
      generatedMaps: [],
    });

    await expect(provider.consume('challenge-1')).resolves.toBe(false);
  });

  it('returns false when update reports no affected rows', async () => {
    repository.update.mockResolvedValue({
      affected: undefined,
      raw: [],
      generatedMaps: [],
    });

    await expect(provider.consume('challenge-1')).resolves.toBe(false);
  });
});
