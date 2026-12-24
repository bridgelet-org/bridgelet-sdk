import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { IdempotencyKey } from '../entities/idempotency-key.entity.js';
import { IntervalJobRunner } from '../../../common/utils/interval-job-runner.js';

export const IDEMPOTENCY_PURGE_INTERVAL_MS = 60 * 60 * 1000;

@Injectable()
export class IdempotencyCleanupService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(IdempotencyCleanupService.name);
  private purgeRunner: IntervalJobRunner | null = null;

  constructor(
    @InjectRepository(IdempotencyKey)
    private readonly idempotencyRepository: Repository<IdempotencyKey>,
  ) {}

  onModuleInit(): void {
    this.purgeRunner = new IntervalJobRunner({
      intervalMs: IDEMPOTENCY_PURGE_INTERVAL_MS,
      jitterMs: Math.min(
        Math.floor(IDEMPOTENCY_PURGE_INTERVAL_MS * 0.1),
        5_000,
      ),
      task: async () => {
        const removed = await this.purgeExpired();
        if (removed > 0) {
          this.logger.debug(
            `Purged ${removed} expired idempotency key record(s)`,
          );
        }
      },
      onError: (error) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Idempotency key purge failed: ${message}`);
      },
    });
    this.purgeRunner.start();
    this.logger.log(
      `Idempotency key purge started (interval: ${IDEMPOTENCY_PURGE_INTERVAL_MS}ms)`,
    );
  }

  onModuleDestroy(): void {
    this.purgeRunner?.stop();
    this.purgeRunner = null;
  }

  async purgeExpired(now: Date = new Date()): Promise<number> {
    const result = await this.idempotencyRepository.delete({
      expiresAt: LessThanOrEqual(now),
    });
    return result.affected ?? 0;
  }
}
