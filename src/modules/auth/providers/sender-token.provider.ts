import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { JwtRole } from '../../../common/guards/jwt-role.enum.js';

export interface IssuedSenderToken {
  token: string;
  expiresAt: Date;
}

@Injectable()
export class SenderTokenProvider {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async issue(address: string): Promise<IssuedSenderToken> {
    const ttl =
      this.configService.get<number>('app.senderTokenTtlSeconds') ?? 3600;
    const expiresAt = new Date((Math.floor(Date.now() / 1000) + ttl) * 1000);
    const token = await this.jwtService.signAsync(
      {
        sub: address,
        role: JwtRole.SENDER,
        type: 'api',
      },
      { expiresIn: `${ttl}s` },
    );

    return { token, expiresAt };
  }
}
