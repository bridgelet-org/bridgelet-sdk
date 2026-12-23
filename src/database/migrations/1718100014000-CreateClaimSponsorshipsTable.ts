import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateClaimSponsorshipsTable1718100014000
  implements MigrationInterface
{
  name = 'CreateClaimSponsorshipsTable1718100014000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "claim_sponsorships" (
        "id"                    uuid                   NOT NULL DEFAULT gen_random_uuid(),
        "accountId"             uuid                   NOT NULL,
        "status"                character varying(16)  NOT NULL DEFAULT 'pending',
        "estimatedFeeStroops"   bigint                 NOT NULL DEFAULT 0,
        "transactionHash"       character varying(64),
        "relayerTransactionId"  character varying(255),
        "ipHash"                character varying(64),
        "failureCode"           character varying(64),
        "createdAt"             TIMESTAMP              NOT NULL DEFAULT now(),
        "updatedAt"             TIMESTAMP              NOT NULL DEFAULT now(),
        CONSTRAINT "PK_claim_sponsorships" PRIMARY KEY ("id"),
        CONSTRAINT "FK_claim_sponsorships_accountId"
          FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_claim_sponsorships_accountId" ON "claim_sponsorships" ("accountId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_claim_sponsorships_createdAt" ON "claim_sponsorships" ("createdAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_claim_sponsorships_createdAt"`);
    await queryRunner.query(`DROP INDEX "UQ_claim_sponsorships_accountId"`);
    await queryRunner.query(`DROP TABLE "claim_sponsorships"`);
  }
}
