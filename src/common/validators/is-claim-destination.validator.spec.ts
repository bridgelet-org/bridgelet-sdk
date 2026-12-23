import { ValidationError, validate } from 'class-validator';
import { StrKey } from '@stellar/stellar-sdk';
import {
  CONTRACT_DESTINATIONS_DISABLED,
  INVALID_CLAIM_DESTINATION_MESSAGE,
  IsClaimDestination,
} from './is-claim-destination.validator.js';
import { claimDestinationValidationExceptionFactory } from './claim-destination-validation-exception.factory.js';

const VALID_ACCOUNT_DESTINATION =
  'GBULQKZ7SA56UKRI6LX2IB6XH3GJW2L34BMTOWMQFJBAQNPSHJJNOTGN';
const VALID_CONTRACT_DESTINATION =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

class ClaimDestinationDto {
  @IsClaimDestination()
  destinationAddress!: string;
}

async function validateDestination(destinationAddress: string) {
  const dto = new ClaimDestinationDto();
  dto.destinationAddress = destinationAddress;
  return validate(dto);
}

describe('IsClaimDestination', () => {
  const originalFlag = process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS;

  beforeEach(() => {
    delete process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS;
  });

  afterAll(() => {
    if (originalFlag === undefined) {
      delete process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS;
    } else {
      process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS = originalFlag;
    }
  });

  it('accepts a classic account destination with the flag off', async () => {
    await expect(
      validateDestination(VALID_ACCOUNT_DESTINATION),
    ).resolves.toEqual([]);
  });

  it('accepts a contract destination when the flag is enabled', async () => {
    process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS = 'true';

    await expect(
      validateDestination(VALID_CONTRACT_DESTINATION),
    ).resolves.toEqual([]);
  });

  it('rejects a contract destination when the flag is unset or off', async () => {
    delete process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS;
    const unsetErrors = await validateDestination(VALID_CONTRACT_DESTINATION);
    expect(unsetErrors[0]?.constraints).toEqual({
      isClaimDestination: CONTRACT_DESTINATIONS_DISABLED,
    });

    process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS = 'false';
    const offErrors = await validateDestination(VALID_CONTRACT_DESTINATION);
    expect(offErrors[0]?.constraints).toEqual({
      isClaimDestination: CONTRACT_DESTINATIONS_DISABLED,
    });
  });

  it('still rejects muxed and malformed destinations with the existing message', async () => {
    process.env.CLAIM_ALLOW_CONTRACT_DESTINATIONS = 'true';
    const muxedId = Buffer.alloc(8);
    muxedId.writeBigUInt64BE(12345n);
    const muxedAccount = StrKey.encodeMed25519PublicKey(
      Buffer.concat([Buffer.alloc(32, 9), muxedId]),
    );

    for (const destination of [
      muxedAccount,
      'GSHORT',
      'not-a-stellar-address',
      'GDV3BRGE2BXK5JMGAEDGE5QWAY2DBK5V2KEG762Y5GH4LPC5RSPRPTTA',
    ]) {
      const errors = await validateDestination(destination);
      expect(errors[0]?.constraints).toEqual({
        isClaimDestination: INVALID_CLAIM_DESTINATION_MESSAGE,
      });
    }
  });
});

describe('claimDestinationValidationExceptionFactory', () => {
  it('maps the disabled contract sentinel to a coded 400 response', () => {
    const errors = [
      {
        property: 'destinationAddress',
        constraints: {
          isClaimDestination: CONTRACT_DESTINATIONS_DISABLED,
        },
      },
    ] as ValidationError[];

    const exception = claimDestinationValidationExceptionFactory(errors);

    expect(exception.getResponse()).toEqual({
      statusCode: 400,
      error: CONTRACT_DESTINATIONS_DISABLED,
      code: CONTRACT_DESTINATIONS_DISABLED,
      message: 'Contract destinations are disabled',
    });
  });

  it('leaves other validation failures in the default message-array shape', () => {
    const errors = [
      {
        property: 'destinationAddress',
        constraints: {
          isClaimDestination: INVALID_CLAIM_DESTINATION_MESSAGE,
        },
      },
    ] as ValidationError[];

    const exception = claimDestinationValidationExceptionFactory(errors);

    expect(exception.getResponse()).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: [INVALID_CLAIM_DESTINATION_MESSAGE],
    });
  });
});
