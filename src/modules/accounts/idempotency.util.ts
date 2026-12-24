import * as crypto from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { CreateAccountDto } from './dto/create-account.dto.js';

export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function assertValidIdempotencyKey(key: string): void {
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'INVALID_IDEMPOTENCY_KEY',
      errorCode: 'INVALID_IDEMPOTENCY_KEY',
      message:
        'Idempotency-Key must be 1-128 characters of letters, digits, ".", "_", ":" or "-"',
    });
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        const nested = record[key];
        if (nested !== undefined) {
          result[key] = canonicalize(nested);
        }
        return result;
      }, {});
  }
  return value;
}

export function hashCreateAccountRequest(dto: CreateAccountDto): string {
  const payload = {
    fundingSource: dto.fundingSource,
    recovery_address: dto.recovery_address,
    amount: dto.amount,
    asset_code: dto.asset_code,
    asset_issuer: dto.asset_issuer,
    expiresIn: dto.expiresIn,
    metadata: dto.metadata,
  };

  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize(payload)))
    .digest('hex');
}
