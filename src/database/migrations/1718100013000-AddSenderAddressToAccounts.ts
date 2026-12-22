import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSenderAddressToAccounts1718100013000
  implements MigrationInterface
{
  name = 'AddSenderAddressToAccounts1718100013000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "accounts"
        ADD COLUMN "senderAddress" character varying(56)
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_accounts_senderAddress" ON "accounts" ("senderAddress")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_accounts_senderAddress"`);
    await queryRunner.query(
      `ALTER TABLE "accounts" DROP COLUMN "senderAddress"`,
    );
  }
}
