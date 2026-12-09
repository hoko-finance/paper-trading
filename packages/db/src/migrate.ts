import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

export const MIGRATION_LOCK_KEY = 0x484f4b4f_4d494721n;

export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../drizzle', import.meta.url),
);

export interface MigrationTarget {
  migrationsFolder?: string;
  migrationsSchema?: string;
  migrationsTable?: string;
  lockKey?: bigint;
}

function resolved(t: MigrationTarget) {
  return {
    migrationsFolder: t.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER,
    migrationsSchema: t.migrationsSchema ?? 'drizzle',
    migrationsTable: t.migrationsTable ?? '__drizzle_migrations',
    lockKey: t.lockKey ?? MIGRATION_LOCK_KEY,
  };
}

export async function pendingMigrations(
  url: string,
  target: MigrationTarget = {},
): Promise<string[]> {
  const t = resolved(target);
  const files = readMigrationFiles({ migrationsFolder: t.migrationsFolder });
  const tags = journalTags(t.migrationsFolder);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [table] = await sql<{ exists: boolean }[]>`
      select to_regclass(${`${t.migrationsSchema}.${t.migrationsTable}`}) is not null as exists`;
    let last = -1;
    if (table?.exists) {
      const [row] = await sql<{ created_at: string | null }[]>`
        select max(created_at)::text as created_at
        from ${sql(t.migrationsSchema)}.${sql(t.migrationsTable)}`;
      if (row?.created_at) last = Number(row.created_at);
    }
    return files.flatMap((m, i) =>
      m.folderMillis > last ? [tags[i] ?? String(m.folderMillis)] : [],
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function migrateWithLock(
  url: string,
  target: MigrationTarget = {},
): Promise<void> {
  const t = resolved(target);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${t.lockKey.toString()}::bigint)`;
    try {
      await migrate(drizzle(sql), {
        migrationsFolder: t.migrationsFolder,
        migrationsSchema: t.migrationsSchema,
        migrationsTable: t.migrationsTable,
      });
    } finally {
      await sql`select pg_advisory_unlock(${t.lockKey.toString()}::bigint)`;
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function journalTags(folder: string): string[] {
  const journal = JSON.parse(
    readFileSync(`${folder}/meta/_journal.json`, 'utf8'),
  ) as { entries: { tag: string }[] };
  return journal.entries.map((e) => e.tag);
}
