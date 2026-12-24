import { BadRequestException } from '@nestjs/common';
import { CreateAccountDto } from './dto/create-account.dto.js';
import {
  assertValidIdempotencyKey,
  hashCreateAccountRequest,
  IDEMPOTENCY_KEY_MAX_LENGTH,
} from './idempotency.util.js';

const SENDER = 'G' + 'A'.repeat(55);
const RECOVERY = 'G' + 'B'.repeat(55);

const BASE_DTO: CreateAccountDto = {
  fundingSource: SENDER,
  recovery_address: RECOVERY,
  amount: '100',
  asset_code: 'XLM',
  expiresIn: 3600,
  metadata: { integration_id: 'test', customer_reference: '123' },
};

describe('idempotency.util', () => {
  describe('assertValidIdempotencyKey', () => {
    it('accepts safe characters up to the maximum length', () => {
      expect(() =>
        assertValidIdempotencyKey('a'.repeat(IDEMPOTENCY_KEY_MAX_LENGTH)),
      ).not.toThrow();
      expect(() =>
        assertValidIdempotencyKey('retry:abc_123-456.7'),
      ).not.toThrow();
    });

    it.each(['', 'has space', 'bad/slash', 'a'.repeat(129)])(
      'rejects an invalid key %p',
      (key) => {
        expect(() => assertValidIdempotencyKey(key)).toThrow(
          BadRequestException,
        );
      },
    );
  });

  describe('hashCreateAccountRequest', () => {
    it('is stable when metadata object keys are ordered differently', () => {
      const reordered: CreateAccountDto = {
        ...BASE_DTO,
        metadata: { customer_reference: '123', integration_id: 'test' },
      };

      expect(hashCreateAccountRequest(reordered)).toBe(
        hashCreateAccountRequest(BASE_DTO),
      );
    });

    it('changes when any request body field changes', () => {
      expect(hashCreateAccountRequest({ ...BASE_DTO, amount: '101' })).not.toBe(
        hashCreateAccountRequest(BASE_DTO),
      );
    });
  });
});
