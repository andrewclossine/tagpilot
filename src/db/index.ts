import "server-only";
import path from "node:path";
import fs from "node:fs";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const migrationsFolder = path.join(/* turbopackIgnore: true */ process.cwd(), "drizzle");

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const db = drizzlePg(new Pool({ connectionString: url }), { schema });
    await migratePg(db, { migrationsFolder });
    await loadSettings(db);
    return db;
  }
  // No server configured: use PGlite, a full PostgreSQL that runs inside Node and keeps its files in ./data.
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle: drizzlePglite } = await import("drizzle-orm/pglite");
  const { migrate: migratePglite } = await import("drizzle-orm/pglite/migrator");
  const dir = process.env.PGLITE_DIR || path.join(/* turbopackIgnore: true */ process.cwd(), "data", "pglite");
  fs.mkdirSync(dir, { recursive: true });
  const db = drizzlePglite(new PGlite(dir), { schema });
  await migratePglite(db, { migrationsFolder });
  await loadSettings(db as unknown as Db);
  // Both drivers expose the same query builder; the app only uses that shared surface.
  return db as unknown as Db;
}

const g = globalThis as unknown as { __kontiDb?: Promise<Db>; __platformSettings?: Map<string, string> };

/**
 * Platform settings (lib/mail) are read once when the database opens and kept in memory, so code running inside a
 * transaction can read them without a second query (which, on PGlite, would wait for that transaction forever).
 */
async function loadSettings(db: Db) {
  const rows = await db.select().from(schema.platformSettings);
  g.__platformSettings = new Map(rows.map((r) => [r.key, r.value]));
}
export const platformSetting = (key: string) => g.__platformSettings?.get(key) ?? "";
/** Keeps the in-memory copy in step after the database row is written (or deleted, with null). */
export function rememberPlatformSetting(key: string, value: string | null) {
  g.__platformSettings ??= new Map();
  if (value === null) g.__platformSettings.delete(key); else g.__platformSettings.set(key, value);
}

export function getDb(): Promise<Db> {
  if (!g.__kontiDb) g.__kontiDb = connect().catch((e) => { g.__kontiDb = undefined; throw e; });
  return g.__kontiDb;
}

export { schema };
