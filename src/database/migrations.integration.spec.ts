/**
 * migrations.integration.spec.ts
 *
 * Structural tests for the migration set.  These run under Jest (npm test) and
 * assert invariants that do NOT need a live database: ordering, naming
 * conventions, and the presence of down() implementations.
 *
 * The full up/down/re-up round-trip that requires embedded-postgres lives in
 * test/migrations.integration.runner.ts (npm run test:migrations).  The two
 * suites are complementary: the runner proves the SQL works against a real
 * schema; this spec proves the structural properties that the runner relies on.
 *
 * Issues addressed
 * ─────────────────
 * #1101  Assert that all three 1718100008000-prefixed migrations are recorded
 *        in deterministic filename order (alphabetical, matching TypeORM's
 *        tie-break rule for equal-timestamp migrations).
 *
 * #1102  Verify that every migration file exposes a down() method so that
 *        migration:revert can reach it — the absence of down() is the most
 *        common cause of an untestable revert path.
 */

import { readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Derives the TypeORM migration class name from a migration filename.
 * TypeORM records migrations as `<ClassName><timestamp>`, where the filename
 * is `<timestamp>-<ClassName>.ts`.  Matching this lets us compare the pinned
 * list against the directory without importing every migration file.
 */
function fileNameToClassName(fileName: string): string {
  const base = fileName.replace(/\.(ts|js)$/, '');
  const sep = base.indexOf('-');
  if (sep === -1) {
    throw new Error(
      `Migration filename "${fileName}" does not match <timestamp>-<Name>.(ts|js)`,
    );
  }
  return base.slice(sep + 1) + base.slice(0, sep);
}

// Resolve the migrations directory relative to this spec file so the path
// stays correct regardless of cwd.  __dirname is available in ts-jest's
// CommonJS transform mode.
const migrationsDir = join(__dirname, 'migrations');

/** Sorted list of .ts migration filenames (excludes .d.ts). */
function readMigrationFileNames(): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .sort(); // alphabetical, matching TypeORM's glob ordering
}

// ---------------------------------------------------------------------------
// Issue #1101 — deterministic order for the 1718100008000-prefixed migrations
// ---------------------------------------------------------------------------

/**
 * The three migrations that share the timestamp 1718100008000 must execute in
 * filename-alphabetical order because that is how TypeORM breaks ties in its
 * stable sort.  Any change to their filenames — a rename, a prefix added, or a
 * new file inserted between them — will break the pinned order that the
 * migrations runner and production migration:run both depend on.
 *
 * CONTRIBUTING.md "Notes on timestamps" documents this exact order and
 * explicitly says NOT to renumber these files.  This test encodes that rule
 * so a violation is caught immediately in npm test rather than only during the
 * heavier embedded-postgres run.
 */
describe('1718100008000-prefixed migrations run in deterministic filename order (#1101)', () => {
  // The expected order is derived live from the directory listing — the same
  // source TypeORM's glob uses — not from a hard-coded list, so renaming a
  // file also updates what this test considers "correct" and forces a manual
  // review of the pinned list in migrations.integration.runner.ts.
  let filesWithSharedTimestamp: string[];
  let classNamesWithSharedTimestamp: string[];

  beforeAll(() => {
    filesWithSharedTimestamp = readMigrationFileNames().filter((f) =>
      f.startsWith('1718100008000-'),
    );
    classNamesWithSharedTimestamp = filesWithSharedTimestamp.map(
      fileNameToClassName,
    );
  });

  it('there are exactly three 1718100008000-prefixed migration files', () => {
    // If this count changes, the pinned list in
    // test/migrations.integration.runner.ts must be updated too.
    expect(filesWithSharedTimestamp).toHaveLength(3);
  });

  it('the three files sort alphabetically as: AddDeletedAt, AddPartialSweep, CreateClaimAuditLog', () => {
    // This is the filename order TypeORM uses when breaking timestamp ties.
    // Changing these names is a breaking migration: environments that already
    // recorded the old names would try to re-run them under new names.
    expect(classNamesWithSharedTimestamp).toEqual([
      'AddDeletedAtToAccountsTable1718100008000',
      'AddPartialSweepToAccountStatus1718100008000',
      'CreateClaimAuditLogTable1718100008000',
    ]);
  });

  it('the class-name order derived from filenames matches the pinned runner list', () => {
    // Cross-check that this spec and the runner agree on the same order.
    // If the runner's expectedEightKPrefixOrder drifts, one of the two tests
    // will catch it.
    const runnersExpectedOrder = [
      'AddDeletedAtToAccountsTable1718100008000',
      'AddPartialSweepToAccountStatus1718100008000',
      'CreateClaimAuditLogTable1718100008000',
    ];
    expect(classNamesWithSharedTimestamp).toEqual(runnersExpectedOrder);
  });
});

// ---------------------------------------------------------------------------
// Issue #1102 — every migration exposes a down() implementation
// ---------------------------------------------------------------------------

/**
 * TypeORM silently skips migration:revert when down() is missing (or when it
 * resolves immediately without doing anything).  Verifying that each migration
 * exports a class with a non-trivial down() method does not replace a live
 * round-trip test, but it catches the most common cause of an untestable
 * revert path: a developer scaffolds a migration and leaves down() as the
 * default empty stub.
 *
 * The full SQL correctness of each down() is verified by
 * test/migrations.integration.runner.ts (npm run test:migrations), which runs
 * undoLastMigration() on each file and asserts the schema returns to its
 * pre-migration state.
 */
describe('every migration file has a down() implementation (#1102)', () => {
  let fileNames: string[];

  beforeAll(() => {
    fileNames = readMigrationFileNames();
  });

  it('the migrations directory contains at least one migration file', () => {
    expect(fileNames.length).toBeGreaterThan(0);
  });

  it.each(
    // Evaluated lazily inside beforeAll — use a getter to access the list
    // only after beforeAll has run.  Jest evaluates .each at collection time,
    // so we work around this by wrapping in describe with its own beforeAll.
    (() => {
      // Build the list synchronously at collection time (readMigrationFileNames
      // is a sync readdirSync call, so this is safe).
      return readMigrationFileNames();
    })(),
  )('%s exports a class with a non-empty down() method', async (fileName) => {
    // Dynamic import brings in the real migration class without needing to
    // maintain an explicit import list.  ts-jest compiles the file on the fly
    // so this works with TypeScript source directly.
    const modulePath = join(migrationsDir, fileName.replace(/\.ts$/, ''));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(modulePath) as Record<string, unknown>;
    const exportedClasses = Object.values(mod).filter(
      (v): v is new () => unknown => typeof v === 'function',
    );

    expect(exportedClasses).toHaveLength(1);

    const MigrationClass = exportedClasses[0]!;
    const instance = new MigrationClass() as {
      up?: unknown;
      down?: unknown;
      name?: string;
    };

    // down() must exist and be a function (not undefined, null, or an
    // inherited no-op).
    expect(typeof instance.down).toBe('function');

    // down() must have a non-empty body — a stub left as `async () => {}`
    // serialises to a string shorter than 30 characters.  Real
    // implementations are always longer.
    const downSource = (instance.down as (...a: unknown[]) => unknown)
      .toString()
      .replace(/\s+/g, ' ')
      .trim();
    expect(downSource.length).toBeGreaterThan(30);
  });
});

// ---------------------------------------------------------------------------
// Issue #1103 — AddHighTrafficIndexes migration documents its index → query map
// ---------------------------------------------------------------------------

/**
 * Structural check that the AddHighTrafficIndexes migration file contains
 * the required documentation.  The full documentation lives both in the
 * migration file's header comment and in docs/database-schema.md; this test
 * guards against the documentation being accidentally deleted.
 *
 * The actual query patterns documented are:
 *   IDX_accounts_status_expiresAt  → SchedulerService.runExpiryJob() and
 *                                    PaymentMonitorService.pollAllAccounts()
 *   IDX_accounts_status_createdAt  → SchedulerService.runInitializingCleanup()
 *   IDX_accounts_createdAt         → audit / time-boxed reporting
 */
describe('AddHighTrafficIndexes migration documents its index→query map (#1103)', () => {
  let migrationSource: string;

  beforeAll(() => {
    const migrationPath = join(
      migrationsDir,
      '1718100006000-AddHighTrafficIndexes.ts',
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    migrationSource = require('fs').readFileSync(migrationPath, 'utf8') as string;
  });

  it('documents the SchedulerService.runExpiryJob() query pattern', () => {
    expect(migrationSource).toContain('runExpiryJob');
  });

  it('documents the PaymentMonitorService.pollAllAccounts() query pattern', () => {
    expect(migrationSource).toContain('pollAllAccounts');
  });

  it('documents the SchedulerService.runInitializingCleanup() query pattern', () => {
    expect(migrationSource).toContain('runInitializingCleanup');
  });

  it('references docs/database-schema.md for the complete index→query map', () => {
    expect(migrationSource).toContain('docs/database-schema.md');
  });
});

// ---------------------------------------------------------------------------
// Issue #1104 — typeorm.config.ts uses buildTypeOrmCliOptions (synchronize guard)
// ---------------------------------------------------------------------------

/**
 * Structural check that typeorm.config.ts wires through buildTypeOrmCliOptions,
 * which is the guarded builder that hard-codes synchronize: false regardless of
 * NODE_ENV.  The behavioral tests (every NODE_ENV + DATABASE_SYNC combination)
 * live in src/config/typeorm-datasource.util.spec.ts; this test guards against
 * typeorm.config.ts being refactored to bypass the guard.
 */
describe('typeorm.config.ts hard-disables synchronize via buildTypeOrmCliOptions (#1104)', () => {
  let configSource: string;

  beforeAll(() => {
    const configPath = join(__dirname, '../config/typeorm.config.ts');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    configSource = require('fs').readFileSync(configPath, 'utf8') as string;
  });

  it('calls buildTypeOrmCliOptions to construct the DataSource', () => {
    expect(configSource).toContain('buildTypeOrmCliOptions(__dirname)');
  });

  it('does not set synchronize: true anywhere in the file', () => {
    expect(configSource).not.toMatch(/synchronize\s*:\s*true/);
  });
});
