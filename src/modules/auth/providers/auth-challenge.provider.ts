import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { AuthChallenge } from '../entities/auth-challenge.entity.js';

export interface CreateAuthChallengeParams {
  address: string;
  nonce: string;
  challengeHash: string;
  expiresAt: Date;
}

@Injectable()
export class AuthChallengeProvider {
  constructor(
    @InjectRepository(AuthChallenge)
    private readonly challengeRepository: Repository<AuthChallenge>,
  ) {}

  async create(params: CreateAuthChallengeParams): Promise<AuthChallenge> {
    const challenge = this.challengeRepository.create(params);
    return this.challengeRepository.save(challenge);
  }

  async findByAddressAndNonce(
    address: string,
    nonce: string,
  ): Promise<AuthChallenge | null> {
    return this.challengeRepository.findOne({
      where: { address, nonce },
    });
  }

  async consume(id: string): Promise<boolean> {
    const result = await this.challengeRepository.update(
      { id, usedAt: IsNull() },
      { usedAt: new Date() },
    );
    return (result.affected ?? 0) > 0;
  }
}
