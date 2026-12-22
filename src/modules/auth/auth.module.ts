import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AuthChallenge } from './entities/auth-challenge.entity.js';
import { AuthChallengeProvider } from './providers/auth-challenge.provider.js';
import { SenderTokenProvider } from './providers/sender-token.provider.js';
import { StellarChallengeProvider } from './providers/stellar-challenge.provider.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([AuthChallenge]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('app.jwtSecret'),
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthChallengeProvider,
    SenderTokenProvider,
    StellarChallengeProvider,
  ],
  exports: [AuthService],
})
export class AuthModule {}
