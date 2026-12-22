import { SetMetadata } from '@nestjs/common';
import { JwtRole } from './jwt-role.enum.js';

export const ROLES_KEY = 'auth:roles';

export const Roles = (...roles: JwtRole[]) => SetMetadata(ROLES_KEY, roles);
