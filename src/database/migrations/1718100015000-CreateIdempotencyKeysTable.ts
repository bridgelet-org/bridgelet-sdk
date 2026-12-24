import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateIdempotencyKeysTable1718100015000
  implements MigrationInterface
{
  name = 'CreateIdempotencyKeysTable1718100015000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "idempotency_keys" (
        "id"                  uuid                   NOT NULL DEFAULT gen_random_uuid(),
        "sender"              character varying(56)  NOT NULL,
        "key"                 character varying(128) NOT NULL,
        "requestHash"         character varying(64)  NOT NULL,
        "accountId"           uuid,
        "responseEncrypted"   text,
        "createdAt"           TIMESTAMP              NOT NULL DEFAULT now(),
        "expiresAt"           TIMESTAMP              NOT NULL,
        CONSTRAINT "PK_idempotency_keys" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_idempotency_keys_sender_key" ON "idempotency_keys" ("sender", "key")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_idempotency_keys_expiresAt" ON "idempotency_keys" ("expiresAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_idempotency_keys_expiresAt"`);
    await queryRunner.query(`DROP INDEX "UQ_idempotency_keys_sender_key"`);
    await queryRunner.query(`DROP TABLE "idempotency_keys"`);
  }
}
