import { defineSecrets } from "../../../config/secrets";
import type { DeclaredSecrets, SecretDefinitions } from "../../../config/types";
import { configExportName, loadConfigModule } from "../../cli/config-module";
import { SECRETS_MODULE_DEFAULT } from "./fixtures";

function definitionsOf(value: unknown): SecretDefinitions | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { definitions } = value as Partial<DeclaredSecrets>;
  return definitions !== null && typeof definitions === "object" ? definitions : undefined;
}

/** Loads the app's secrets declaration and re-checks it, or `undefined` when no path is given and the default module is absent. @public */
export async function loadSecretDeclaration(root: string, path?: string): Promise<SecretDefinitions | undefined> {
  const module = path ?? SECRETS_MODULE_DEFAULT;
  const loaded = await loadConfigModule<unknown>({
    root,
    path: module,
    explicit: path !== undefined,
    what: "secrets declaration",
    exportName: configExportName(defineSecrets.name),
    option: "--secrets",
  });
  if (loaded === undefined) return undefined;
  const definitions = definitionsOf(loaded.value);
  if (definitions === undefined) {
    throw new Error(`\`${module}\` does not export a \`defineSecrets(…)\` result as \`secrets\`, so it declares no secrets.`);
  }
  return defineSecrets(definitions).definitions;
}
