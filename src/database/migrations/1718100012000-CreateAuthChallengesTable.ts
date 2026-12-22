import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAuthChallengesTable1718100012000
  implements MigrationInterface
{
  name = 'CreateAuthChallengesTable1718100012000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "auth_challenges" (
        "id"             uuid                   NOT NULL DEFAULT gen_random_uuid(),
        "address"        character varying(56)  NOT NULL,
        "nonce"          character varying(64)  NOT NULL,
        "challengeHash"  character varying(64)  NOT NULL,
        "expiresAt"      TIMESTAMP              NOT NULL,
        "usedAt"         TIMESTAMP,
        "createdAt"      TIMESTAMP              NOT NULL DEFAULT now(),
        CONSTRAINT "PK_auth_challenges" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_auth_challenges_nonce" ON "auth_challenges" ("nonce")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_auth_challenges_address" ON "auth_challenges" ("address")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_auth_challenges_expiresAt" ON "auth_challenges" ("expiresAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_auth_challenges_expiresAt"`);
    await queryRunner.query(`DROP INDEX "IDX_auth_challenges_address"`);
    await queryRunner.query(`DROP INDEX "IDX_auth_challenges_nonce"`);
    await queryRunner.query(`DROP TABLE "auth_challenges"`);
  }
}
