import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Account } from '../../accounts/entities/account.entity.js';

export type ClaimSponsorshipStatus = 'pending' | 'submitted' | 'failed';

@Entity('claim_sponsorships')
@Index('UQ_claim_sponsorships_accountId', ['accountId'], { unique: true })
@Index('IDX_claim_sponsorships_createdAt', ['createdAt'])
export class ClaimSponsorship {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  accountId: string;

  @ManyToOne(() => Account, { eager: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'accountId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'FK_claim_sponsorships_accountId',
  })
  account: Account;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: ClaimSponsorshipStatus;

  @Column({ type: 'bigint', default: 0 })
  estimatedFeeStroops: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  transactionHash: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  relayerTransactionId: string | null;

  /** SHA-256 of the requester IP — never store the raw address. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  ipHash: string | null;

  /** Stable, sanitized failure code. Never store relayer response bodies. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  failureCode: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
