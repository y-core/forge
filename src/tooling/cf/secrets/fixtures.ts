import { dirname, join, resolve } from "node:path";

import { loadConfigModule } from "../../cli/config-module";

/** Where an app declares its secrets unless `--secrets` or the `secrets.module` option names another module. @public */
export const SECRETS_MODULE_DEFAULT = "src/app/secrets.ts";

const FIXTURES_FILE = "secrets.fixtures.ts";

function asFixtures(value: unknown, path: string): Readonly<Record<string, string>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`\`${path}\` does not export an object of fixture values as \`fixtures\`.`);
  }
  const notString = Object.entries(value).find(([, fixture]) => typeof fixture !== "string");
  if (notString !== undefined) throw new Error(`\`${path}\` holds a fixture for \`${notString[0]}\` that is not a string.`);
  return value as Readonly<Record<string, string>>;
}

/** The fixtures module committed beside a secrets declaration. @internal */
export function deriveSecretFixturesPath(module: string = SECRETS_MODULE_DEFAULT): string {
  return join(dirname(module), FIXTURES_FILE);
}

/** Loads the committed `secrets.fixtures.ts` beside the secrets declaration, resolved from the wrangler config's directory, or `undefined` when there is none. @public */
export async function loadSecretFixtures(configPath: string, module?: string): Promise<Readonly<Record<string, string>> | undefined> {
  const path = deriveSecretFixturesPath(module);
  const loaded = await loadConfigModule<unknown>({
    root: dirname(resolve(configPath)),
    path,
    explicit: false,
    what: "secrets fixtures",
    exportName: "fixtures",
    option: "--secrets",
  });
  return loaded === undefined ? undefined : asFixtures(loaded.value, path);
}
