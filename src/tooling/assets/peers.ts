import { fileURLToPath } from "node:url";

import { CliError } from "../cli/errors";
import type { EsbuildModule, HarfbuzzModule, SharpRasterizer } from "./types";

function namesMissingPeer(pkg: string, cause: unknown): boolean {
  if (!(cause instanceof Error) || (cause as { code?: unknown }).code !== "ERR_MODULE_NOT_FOUND") return false;
  return cause.message.includes(`'${pkg}'`) || cause.message.includes(`'${pkg}/`);
}

function explainPeerFailure(pkg: string, configKey: string, demand: string, cause: unknown): CliError {
  if (namesMissingPeer(pkg, cause)) {
    const message = `[forge-assets] ${configKey} asks for ${demand}, which needs the optional peer "${pkg}". Install it: bun add -d ${pkg}`;
    return new CliError("external", message, { cause });
  }
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new CliError("external", `[forge-assets] ${configKey} asks for ${demand}, and the optional peer "${pkg}" failed to load: ${reason}`, {
    cause,
  });
}

/** Loads an optional peer, failing with the config that demanded it and, when the peer is not installed, the command that installs it, else the load error. @internal */
export async function peer<T>(pkg: string, configKey: string, demand: string): Promise<T> {
  try {
    // A dynamic import is what keeps the peer optional — a config asking for none loads none.
    return (await import(pkg)) as T;
  } catch (cause) {
    throw explainPeerFailure(pkg, configKey, demand, cause);
  }
}

/** Locates a file an optional peer ships, failing the same way a missing peer import does. @internal */
export function peerFile(pkg: string, subpath: string, configKey: string, demand: string): string {
  try {
    // From this module, not the working directory, so the file is found wherever the installer put the peer.
    return fileURLToPath(import.meta.resolve(`${pkg}/${subpath}`));
  } catch (cause) {
    throw explainPeerFailure(pkg, configKey, demand, cause);
  }
}

/** Loads the optional `sharp` peer, naming the config that demanded it when it is not installed. @internal */
export async function rasterizer(configKey: string): Promise<SharpRasterizer> {
  const mod = await peer<{ default: SharpRasterizer }>("sharp", configKey, "a rasterized PNG");
  return mod.default;
}

/** Loads the optional `esbuild` peer, naming the config that demanded it when it is not installed. @internal */
export async function bundler(configKey: string): Promise<EsbuildModule> {
  return peer<EsbuildModule>("esbuild", configKey, "a JavaScript bundle");
}

/** Loads the optional `harfbuzzjs` peer, naming the config that demanded it when it is not installed. @internal */
export async function shaper(configKey: string): Promise<HarfbuzzModule> {
  return peer<HarfbuzzModule>("harfbuzzjs", configKey, "a subset font");
}

/** Locates the subsetter module `harfbuzzjs` ships, which is a `.wasm` file rather than an import. @internal */
export function subsetWasm(configKey: string): string {
  return peerFile("harfbuzzjs", "dist/harfbuzz-subset.wasm", configKey, "a subset font");
}
