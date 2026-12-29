import type { D1Database } from "../../storage/db/types";
import { openInHome } from "./home";
import { applyTestMigrations, dropAppObjects, readTestMigrations } from "./migrations";
import { disposeOnSignal } from "./signal";
import type { OpenTestD1Options, PlatformD1, TestD1 } from "./types";

/** Opens the `DB` binding `configPath` declares, its state under `persistPath`, swept if the run is interrupted. @internal */
export async function openPlatformD1(configPath: string, persistPath: string): Promise<PlatformD1> {
  // Loaded here, so the optional peer is needed only where a database is opened.
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath, persist: { path: persistPath }, remoteBindings: false, envFiles: [] });
  return { binding: proxy.env.DB, dispose: disposeOnSignal(() => proxy.dispose()) };
}

/** The wrangler config a test database runs under: one `DB` binding and nothing else. @internal */
export function testD1Config(): string {
  return `${JSON.stringify(
    {
      name: "forge-test-d1",
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "forge-test-d1", database_id: "forge-test-d1" }],
    },
    null,
    2,
  )}\n`;
}

/** Opens a private local D1 on wrangler's engine and applies every migration in wrangler's order. @public */
export async function openTestD1(options: OpenTestD1Options = {}): Promise<TestD1> {
  const migrations = await readTestMigrations(options, "openTestD1");

  const { binding: db, dispose } = await openInHome(testD1Config(), openPlatformD1);

  try {
    await applyTestMigrations(db, migrations, "openTestD1");
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    binding: db,
    rows: async <T>(query: string): Promise<T[]> => (await db.prepare(query).all<T>()).results,
    async reset() {
      await dropAppObjects(db);
      await applyTestMigrations(db, migrations, "openTestD1");
    },
    dispose,
  };
}
