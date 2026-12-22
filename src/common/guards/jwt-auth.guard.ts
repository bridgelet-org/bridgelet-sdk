import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { JwtRole } from './jwt-role.enum.js';
import { ROLES_KEY } from './roles.decorator.js';
import { StellarAddressValidator } from '../validators/stellar-address.validator.js';

interface JwtPayload {
  type?: string;
  role?: string;
  sub?: string;
}

export interface AuthenticatedUser {
  sub?: string;
  role: JwtRole;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector = new Reflector(),
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearerToken(request);

    if (!token) {
      throw new UnauthorizedException();
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException();
    }

    // #956: claim tokens must never authenticate general API requests.
    if (payload.type !== 'api') {
      throw new UnauthorizedException();
    }

    // #1282: legacy shared server-to-server tokens have no `role` and keep
    // admin access. Sender tokens must carry a Stellar `sub` matching the
    // address that signed the challenge.
    const roleValue = payload.role ?? JwtRole.ADMIN;
    const validRoles: string[] = Object.values(JwtRole);
    if (!validRoles.includes(roleValue)) {
      throw new UnauthorizedException();
    }
    const role = roleValue as JwtRole;
    if (
      role === JwtRole.SENDER &&
      (typeof payload.sub !== 'string' ||
        !StellarAddressValidator.isValid(payload.sub))
    ) {
      throw new UnauthorizedException();
    }

    const requiredRoles = this.reflector.getAllAndOverride<JwtRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (
      requiredRoles &&
      requiredRoles.length > 0 &&
      !requiredRoles.includes(role)
    ) {
      throw new UnauthorizedException();
    }

    request.user = { sub: payload.sub, role };
    return true;
  }

  private extractBearerToken(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
