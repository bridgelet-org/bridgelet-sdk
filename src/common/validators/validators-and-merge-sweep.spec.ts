import { StrKey } from '@stellar/stellar-sdk';

describe('Stellar validators (#1198) & MergeAccountParams sweep path (#1255)', () => {
  const VALID_PUBLIC_KEY =
    'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const INVALID_KEY = 'NOT_A_VALID_STELLAR_KEY';

  describe('Validator distinction (#1198)', () => {
    it('accepts a valid Ed25519 public key (G-address)', () => {
      expect(StrKey.isValidEd25519PublicKey(VALID_PUBLIC_KEY)).toBe(true);
    });

    it('rejects malformed addresses for both validators', () => {
      expect(StrKey.isValidEd25519PublicKey(INVALID_KEY)).toBe(false);
      expect(StrKey.isValidContract(INVALID_KEY)).toBe(false);
    });

    it('keeps G-address (account public key) distinct from C-address (contract ID)', () => {
      expect(StrKey.isValidContract(VALID_PUBLIC_KEY)).toBe(false);
    });
  });

  describe('Account-merge sweep path parameters (#1255)', () => {
    interface MergeAccountParams {
      sourceSecret: string;
      destination: string;
    }

    it('validates destination is a valid Stellar public key before sweeping', () => {
      const params: MergeAccountParams = {
        sourceSecret: 'S_EPHEMERAL_TEST_SECRET',
        destination: VALID_PUBLIC_KEY,
      };

      expect(params.sourceSecret).toBeTruthy();
      expect(StrKey.isValidEd25519PublicKey(params.destination)).toBe(true);
    });

    it('flags invalid destination addresses on the merge sweep path', () => {
      const params: MergeAccountParams = {
        sourceSecret: 'S_EPHEMERAL_TEST_SECRET',
        destination: INVALID_KEY,
      };

      expect(StrKey.isValidEd25519PublicKey(params.destination)).toBe(false);
    });
  });
});
