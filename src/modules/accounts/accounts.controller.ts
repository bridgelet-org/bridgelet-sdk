import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Headers,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiBody,
  ApiHeader,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AccountsService } from './accounts.service.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { AccountResponseDto } from './dto/account-response.dto.js';
import { AccountsListResponseDto } from './dto/accounts-list-response.dto.js';
import { ClaimLinkResponseDto } from './dto/claim-link-response.dto.js';
import { AccountStatus } from './enums/account-status.enum.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedRequest } from '../../common/guards/jwt-auth.guard.js';
import { JwtRole } from '../../common/guards/jwt-role.enum.js';
import { Roles } from '../../common/guards/roles.decorator.js';
import { AccountEventResponseDto } from '../account-events/dto/account-event-response.dto.js';

function claimLinkRateLimitTracker(req: Record<string, unknown>): string {
  const params = req.params as { id?: unknown } | undefined;
  if (typeof params?.id === 'string' && params.id.length > 0) {
    return `account:${params.id}`;
  }
  const ip = typeof req.ip === 'string' ? req.ip : 'unknown';
  return `ip:${ip}`;
}

@ApiTags('accounts')
@ApiBearerAuth()
@Controller('accounts')
@UseGuards(ThrottlerGuard, JwtAuthGuard)
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @Post()
  @Roles(JwtRole.ADMIN, JwtRole.SENDER)
  @ApiOperation({
    summary: 'Create ephemeral escrow account',
    description:
      'Creates a temporary Stellar escrow account for fund holding. ' +
      'This is NOT a user wallet — it is an ephemeral account that will be ' +
      'swept to a destination address upon claim or expire after the set duration. ' +
      'Returns claim URL for the recipient to access funds. ' +
      'Sender tokens must use their own address as fundingSource; the account is ' +
      'recorded as owned by the token subject. ' +
      'Supply an Idempotency-Key header to safely retry the request without ' +
      'creating a duplicate account.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Optional 1-128 character key (letters, digits, ".", "_", ":" or "-") ' +
      'used to replay the original response for 24 hours for the same sender ' +
      'and request body.',
  })
  @ApiResponse({
    status: 201,
    description: 'Ephemeral account created successfully',
    type: AccountResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid input parameters or Idempotency-Key',
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({
    status: 409,
    description:
      'A request with the same Idempotency-Key is already in progress ' +
      '(code: IDEMPOTENCY_REQUEST_IN_PROGRESS)',
  })
  @ApiResponse({
    status: 422,
    description:
      'Idempotency-Key was already used with a different request body ' +
      '(code: IDEMPOTENCY_KEY_REUSED)',
  })
  @ApiResponse({
    status: 429,
    description:
      'Rate limit exceeded — requests are throttled to protect funding flows',
  })
  @ApiBody({ type: CreateAccountDto })
  public async create(
    @Body() createAccountDto: CreateAccountDto,
    @Req() request?: AuthenticatedRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<AccountResponseDto> {
    if (idempotencyKey === undefined) {
      return this.accountsService.create(createAccountDto, request?.user);
    }
    return this.accountsService.create(
      createAccountDto,
      request?.user,
      idempotencyKey,
    );
  }

  @Get(':id')
  @Roles(JwtRole.ADMIN, JwtRole.SENDER)
  @ApiOperation({
    summary: 'Get ephemeral account lifecycle state',
    description:
      'Retrieves the current state of an ephemeral account including its ' +
      'status (pending_payment, pending_claim, claimed, expired, failed), ' +
      'funding details, and claim information.',
  })
  @ApiResponse({
    status: 200,
    description: 'Account details retrieved successfully',
    type: AccountResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'Account not found' })
  @ApiResponse({
    status: 429,
    description:
      'Rate limit exceeded — requests are throttled to protect funding flows',
  })
  public async findOne(
    @Param('id') id: string,
    @Req() request?: AuthenticatedRequest,
  ): Promise<AccountResponseDto> {
    return this.accountsService.findOne(id, request?.user);
  }

  @Get(':id/events')
  @Roles(JwtRole.ADMIN, JwtRole.SENDER)
  @ApiOperation({
    summary: 'Get an account lifecycle audit trail',
    description:
      'Returns append-only lifecycle events for an ephemeral account, oldest first. ' +
      'The endpoint uses the same authentication and visibility rules as GET /accounts/:id.',
  })
  @ApiResponse({
    status: 200,
    description: 'Account events retrieved successfully',
    type: [AccountEventResponseDto],
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'Account not found' })
  @ApiResponse({
    status: 429,
    description:
      'Rate limit exceeded — requests are throttled to protect funding flows',
  })
  public async findEvents(
    @Param('id') id: string,
    @Req() request?: AuthenticatedRequest,
  ): Promise<AccountEventResponseDto[]> {
    return this.accountsService.findEvents(id, request?.user);
  }

  @Post(':id/claim-link')
  @Roles(JwtRole.ADMIN, JwtRole.SENDER)
  @Throttle({
    default: {
      limit: 5,
      ttl: 60000,
      getTracker: claimLinkRateLimitTracker,
    },
  })
  @ApiOperation({
    summary: 'Rotate an account claim link',
    description:
      'Generates a fresh claim link for an account and invalidates the previous link. ' +
      'Sender tokens may rotate only accounts they own; admin tokens may rotate any account. ' +
      'Only accounts in pending_payment or pending_claim status can rotate their claim link. ' +
      'The returned claimUrl is shown once and is never exposed by GET endpoints.',
  })
  @ApiResponse({
    status: 201,
    description: 'Claim link rotated successfully',
    type: ClaimLinkResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({
    status: 404,
    description: 'Account not found or not owned by the sender',
  })
  @ApiResponse({
    status: 409,
    description:
      'Account status does not allow claim link rotation (code: ACCOUNT_NOT_ROTATABLE)',
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded for this account',
  })
  public async rotateClaimLink(
    @Param('id') id: string,
    @Req() request?: AuthenticatedRequest,
  ): Promise<ClaimLinkResponseDto> {
    return this.accountsService.rotateClaimLink(id, request?.user);
  }

  @Get()
  @Roles(JwtRole.ADMIN, JwtRole.SENDER)
  @ApiOperation({
    summary: 'List ephemeral accounts',
    description:
      'Lists ephemeral accounts with optional filtering. Admin tokens see all accounts; ' +
      'sender tokens see only accounts owned by their token subject. ' +
      'Supports filtering by status and offset-based pagination using limit/offset. ' +
      'Maximum 100 records per request.',
  })
  @ApiQuery({
    name: 'status',
    enum: AccountStatus,
    required: false,
    description:
      'Filter accounts by lifecycle status:\n' +
      '- `pending_payment`: Account created, awaiting funding\n' +
      '- `pending_claim`: Funded and ready for recipient claim\n' +
      '- `claimed`: Funds successfully transferred to recipient\n' +
      '- `expired`: Claim window closed, funds swept back\n' +
      '- `failed`: Error during creation or funding',
  })
  @ApiQuery({
    name: 'limit',
    type: Number,
    required: false,
    description: 'Maximum number of records to return (default: 50, max: 100)',
    example: 50,
  })
  @ApiQuery({
    name: 'offset',
    type: Number,
    required: false,
    description:
      'Number of records to skip for offset-based pagination. ' +
      'Use with limit to paginate through results. Not page-based.',
    example: 0,
  })
  @ApiResponse({
    status: 200,
    description: 'List of accounts retrieved successfully',
    type: AccountsListResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({
    status: 429,
    description:
      'Rate limit exceeded — requests are throttled to protect funding flows',
  })
  public async findAll(
    @Query('status') status?: AccountStatus,
    @Query('limit') limit = 50,
    @Query('offset') offset = 0,
    @Req() request?: AuthenticatedRequest,
  ): Promise<AccountsListResponseDto> {
    return this.accountsService.findAll(
      { status, limit, offset },
      request?.user,
    );
  }
}
