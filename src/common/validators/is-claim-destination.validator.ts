import { registerDecorator, ValidationOptions } from 'class-validator';
import { isClaimAllowContractDestinationsEnabled } from '../../config/claim-destinations.util.js';
import { StellarAddressValidator } from './stellar-address.validator.js';

export const CONTRACT_DESTINATIONS_DISABLED = 'CONTRACT_DESTINATIONS_DISABLED';
export const INVALID_CLAIM_DESTINATION_MESSAGE =
  'destinationAddress must be a valid Stellar address (starts with G and is 56 characters long)';

export function IsClaimDestination(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isClaimDestination',
      target: object.constructor,
      propertyName,
      options: {
        message: (args) => {
          const value: unknown = args.value;
          if (
            typeof value === 'string' &&
            StellarAddressValidator.isContractAddress(value)
          ) {
            return CONTRACT_DESTINATIONS_DISABLED;
          }
          return INVALID_CLAIM_DESTINATION_MESSAGE;
        },
        ...validationOptions,
      },
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string') return false;
          if (
            StellarAddressValidator.isValid(value, {
              allowContractAddress: true,
            })
          ) {
            return (
              !StellarAddressValidator.isContractAddress(value) ||
              isClaimAllowContractDestinationsEnabled()
            );
          }
          return false;
        },
      },
    });
  };
}
