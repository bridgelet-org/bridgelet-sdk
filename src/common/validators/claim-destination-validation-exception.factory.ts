import { BadRequestException, ValidationError } from '@nestjs/common';
import { CONTRACT_DESTINATIONS_DISABLED } from './is-claim-destination.validator.js';

function flattenValidationMessages(errors: ValidationError[]): string[] {
  return errors.flatMap((error) =>
    flattenValidationMessages(error.children ?? []).concat(
      Object.values(error.constraints ?? {}),
    ),
  );
}

export function claimDestinationValidationExceptionFactory(
  errors: ValidationError[],
): BadRequestException {
  const messages = flattenValidationMessages(errors);
  if (messages.includes(CONTRACT_DESTINATIONS_DISABLED)) {
    return new BadRequestException({
      statusCode: 400,
      error: CONTRACT_DESTINATIONS_DISABLED,
      code: CONTRACT_DESTINATIONS_DISABLED,
      message: 'Contract destinations are disabled',
    });
  }
  return new BadRequestException(messages);
}
