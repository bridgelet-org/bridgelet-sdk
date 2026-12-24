import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FindOperator } from 'typeorm';
import { IdempotencyKey } from '../entities/idempotency-key.entity.js';
import { IdempotencyCleanupService } from './idempotency-cleanup.service.js';

describe('IdempotencyCleanupService', () => {
  const repository = { delete: jest.fn() };
  let service: IdempotencyCleanupService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdempotencyCleanupService,
        {
          provide: getRepositoryToken(IdempotencyKey),
          useValue: repository,
        },
      ],
    }).compile();
    service = module.get(IdempotencyCleanupService);
  });

  it('deletes rows whose expiresAt is at or before now', async () => {
    repository.delete.mockResolvedValue({ affected: 3 });
    const now = new Date('2026-12-23T12:00:00.000Z');

    await expect(service.purgeExpired(now)).resolves.toBe(3);
    expect(repository.delete).toHaveBeenCalledWith({
      expiresAt: expect.any(FindOperator),
    });
    const criteria = repository.delete.mock.calls[0][0] as {
      expiresAt: FindOperator<Date>;
    };
    expect(criteria.expiresAt.value).toEqual(now);
  });

  it('returns zero when delete reports no affected rows', async () => {
    repository.delete.mockResolvedValue({ affected: undefined });
    await expect(service.purgeExpired()).resolves.toBe(0);
  });
});
