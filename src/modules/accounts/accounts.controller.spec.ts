import { Test, TestingModule } from '@nestjs/testing';
import { AccountsController } from './accounts.controller.js';
import { AccountsService } from './accounts.service.js';
import { AccountStatus } from './enums/account-status.enum.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { AccountResponseDto } from './dto/account-response.dto.js';
import {
  AuthenticatedRequest,
  JwtAuthGuard,
} from '../../common/guards/jwt-auth.guard.js';
import { JwtRole } from '../../common/guards/jwt-role.enum.js';
import { ThrottlerGuard } from '@nestjs/throttler';

const VALID_KEY = 'G' + 'A'.repeat(55);
const adminRequest = {
  user: { role: JwtRole.ADMIN },
} as AuthenticatedRequest;
const senderRequest = {
  user: { sub: VALID_KEY, role: JwtRole.SENDER },
} as AuthenticatedRequest;

const mockAccountsService = {
  create: jest.fn(),
  findOne: jest.fn(),
  findEvents: jest.fn(),
  rotateClaimLink: jest.fn(),
  findAll: jest.fn(),
};

function makeResponse(overrides = {}): AccountResponseDto {
  return {
    accountId: 'uuid-1',
    publicKey: VALID_KEY,
    claimUrl: 'https://claim.bridgelet.io/c/token',
    txHash: 'txhash',
    amount: '100',
    asset: 'native',
    status: AccountStatus.PENDING_PAYMENT,
    expiresAt: new Date('2099-01-01'),
    createdAt: new Date('2026-01-01'),
    ...overrides,
  };
}

describe('AccountsController', () => {
  let controller: AccountsController;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AccountsController],
      providers: [{ provide: AccountsService, useValue: mockAccountsService }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AccountsController>(AccountsController);
  });

  describe('create', () => {
    it('delegates to accountsService.create and returns the result', async () => {
      const dto: CreateAccountDto = {
        fundingSource: VALID_KEY,
        amount: '100',
        asset: 'native',
        expiresIn: 3600,
      };
      const response = makeResponse();
      mockAccountsService.create.mockResolvedValue(response);

      const result = await controller.create(dto, adminRequest);

      expect(mockAccountsService.create).toHaveBeenCalledWith(
        dto,
        adminRequest.user,
      );
      expect(result).toBe(response);
    });

    it('forwards the sender actor to accountsService.create', async () => {
      const dto: CreateAccountDto = {
        fundingSource: VALID_KEY,
        amount: '100',
        asset: 'native',
        expiresIn: 3600,
      };
      const response = makeResponse();
      mockAccountsService.create.mockResolvedValue(response);

      await controller.create(dto, senderRequest);

      expect(mockAccountsService.create).toHaveBeenCalledWith(
        dto,
        senderRequest.user,
      );
    });
  });

  describe('findOne', () => {
    it('delegates to accountsService.findOne with the given id', async () => {
      const response = makeResponse();
      mockAccountsService.findOne.mockResolvedValue(response);

      const result = await controller.findOne('uuid-1', senderRequest);

      expect(mockAccountsService.findOne).toHaveBeenCalledWith(
        'uuid-1',
        senderRequest.user,
      );
      expect(result).toBe(response);
    });
  });

  describe('findEvents', () => {
    it('delegates to accountsService.findEvents with the given id', async () => {
      const response = [
        {
          id: 'event-1',
          accountId: 'uuid-1',
          type: 'created',
          txHash: null,
          details: {},
          createdAt: new Date('2026-01-01'),
        },
      ];
      mockAccountsService.findEvents.mockResolvedValue(response);

      const result = await controller.findEvents('uuid-1', senderRequest);

      expect(mockAccountsService.findEvents).toHaveBeenCalledWith(
        'uuid-1',
        senderRequest.user,
      );
      expect(result).toBe(response);
    });
  });

  describe('rotateClaimLink', () => {
    it('delegates to accountsService.rotateClaimLink with the sender actor', async () => {
      const response = {
        claimUrl: 'https://claim.bridgelet.io/c/fresh-token',
      };
      mockAccountsService.rotateClaimLink.mockResolvedValue(response);

      const result = await controller.rotateClaimLink('uuid-1', senderRequest);

      expect(mockAccountsService.rotateClaimLink).toHaveBeenCalledWith(
        'uuid-1',
        senderRequest.user,
      );
      expect(result).toBe(response);
    });

    it('delegates to accountsService.rotateClaimLink with the admin actor', async () => {
      const response = {
        claimUrl: 'https://claim.bridgelet.io/c/fresh-token',
      };
      mockAccountsService.rotateClaimLink.mockResolvedValue(response);

      await controller.rotateClaimLink('uuid-1', adminRequest);

      expect(mockAccountsService.rotateClaimLink).toHaveBeenCalledWith(
        'uuid-1',
        adminRequest.user,
      );
    });

    it('configures a tighter per-account rate-limit tracker', () => {
      const tracker = Reflect.getMetadata(
        'THROTTLER:TRACKERdefault',
        AccountsController.prototype.rotateClaimLink,
      ) as (req: Record<string, unknown>) => string;
      const limit = Reflect.getMetadata(
        'THROTTLER:LIMITdefault',
        AccountsController.prototype.rotateClaimLink,
      ) as number;
      const ttl = Reflect.getMetadata(
        'THROTTLER:TTLdefault',
        AccountsController.prototype.rotateClaimLink,
      ) as number;

      expect(limit).toBe(5);
      expect(ttl).toBe(60000);
      expect(tracker({ params: { id: 'uuid-a' }, ip: '1.1.1.1' })).toBe(
        'account:uuid-a',
      );
      expect(tracker({ params: { id: 'uuid-b' }, ip: '1.1.1.1' })).toBe(
        'account:uuid-b',
      );
      expect(tracker({ ip: '1.1.1.1' })).toBe('ip:1.1.1.1');
    });
  });

  describe('findAll', () => {
    it('delegates to accountsService.findAll with default pagination', async () => {
      const response = { accounts: [makeResponse()], total: 1 };
      mockAccountsService.findAll.mockResolvedValue(response);

      const result = await controller.findAll(
        undefined,
        undefined,
        undefined,
        adminRequest,
      );

      expect(mockAccountsService.findAll).toHaveBeenCalledWith(
        {
          status: undefined,
          limit: 50,
          offset: 0,
        },
        adminRequest.user,
      );
      expect(result).toBe(response);
    });

    it('passes status filter and custom pagination params', async () => {
      const response = { accounts: [], total: 0 };
      mockAccountsService.findAll.mockResolvedValue(response);

      await controller.findAll(AccountStatus.EXPIRED, 10, 20, senderRequest);

      expect(mockAccountsService.findAll).toHaveBeenCalledWith(
        {
          status: AccountStatus.EXPIRED,
          limit: 10,
          offset: 20,
        },
        senderRequest.user,
      );
    });
  });
});
