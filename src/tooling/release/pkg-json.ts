import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { parseJsoncTree } from "../cli/jsonc";
import { deriveChangelogSectionDigest, parseChangelog } from "../gate/changelog";
import { ReleaseError } from "./types";

/** Reads the `version` field from `package.json` in `cwd`, throwing a {@link ReleaseError} if it is missing or unreadable. */
export function readPackageVersion(cwd: string): string {
  const pkgPath = resolve(cwd, "package.json");
  try {
    const raw = readFileSync(pkgPath, "utf-8");
    const parsed = JSON.parse(raw) as { version?: string };
    if (!parsed.version) {
      throw new ReleaseError("invalid-version", `No version field in ${pkgPath}`);
    }
    return parsed.version;
  } catch (err) {
    if (err instanceof ReleaseError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ReleaseError("invalid-version", `Failed to read package.json: ${msg}`);
  }
}

const SHORTHAND_HOSTS: Readonly<Record<string, string>> = { github: "github.com", gitlab: "gitlab.com", bitbucket: "bitbucket.org" };
const SCP_LIKE = /^[\w.-]+@([\w.-]+):([^/].*)$/;
const SHORTHAND = /^(?:(github|gitlab|bitbucket):)?([\w.-]+\/[\w.-]+)$/;
const SSH_OR_GIT_URL = /^(?:ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\//;

function httpsRepositoryBase(declared: string): string | null {
  const bare = declared
    .replace(/^git\+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  const scp = SCP_LIKE.exec(bare);
  const shorthand = SHORTHAND.exec(bare);
  const candidate = scp
    ? `https://${scp[1]}/${scp[2]}`
    : shorthand
      ? `https://${SHORTHAND_HOSTS[shorthand[1] ?? "github"]}/${shorthand[2]}`
      : bare.replace(SSH_OR_GIT_URL, "https://$1/");
  if (!URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  return `${url.origin}${url.pathname}`;
}

/** The repository's `https:` base URL for compare links, or `null` when `package.json` carries no `repository` field in a form that has one. */
export function readRepositoryUrl(cwd: string): string | null {
  const pkgPath = resolve(cwd, "package.json");
  let parsed: { repository?: unknown };
  try {
    parsed = JSON.parse(readFileSync(pkgPath, "utf-8")) as { repository?: unknown };
  } catch {
    return null;
  }
  const repo = parsed.repository;
  const raw = typeof repo === "string" ? repo : typeof repo === "object" && repo !== null ? (repo as { url?: unknown }).url : undefined;
  if (typeof raw !== "string" || raw === "") return null;
  return httpsRepositoryBase(raw);
}

/** Reads the changelog at `file`, or returns `null` when it does not exist. */
export function readChangelog(cwd: string, file: string): string | null {
  const path = resolve(cwd, file);
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ReleaseError("pkg-update", `Failed to read ${file}: ${msg}`);
  }
}

/** Writes `source` to the changelog at `file` verbatim. */
export function writeChangelog(cwd: string, file: string, source: string): void {
  try {
    // No trailing-newline normalization: `promoteUnreleased` round-trips the document byte-for-byte,
    // and adding one here would put a spurious hunk in a file that never had one.
    writeFileSync(resolve(cwd, file), source, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ReleaseError("pkg-update", `Failed to write ${file}: ${msg}`);
  }
}

/** Puts `file` back to `source`, or removes it when `source` is `null`, the content of a file that did not exist. */
export function restoreFile(cwd: string, file: string, source: string | null): void {
  const path = resolve(cwd, file);
  if (source === null) rmSync(path, { force: true });
  else writeFileSync(path, source, "utf-8");
}

/** The digest manifest {@link writeChangelogSections} would write for the changelog `source`. */
export function changelogSectionsSource(source: string): string {
  const parsed = parseChangelog(source);
  if (!parsed.ok) throw new ReleaseError("changelog-malformed", `Cannot record section digests:\n  ${parsed.error.join("\n  ")}`);
  const sections = Object.fromEntries(parsed.data.versions.map((heading) => [heading.version, deriveChangelogSectionDigest(heading.body)]));
  return `${JSON.stringify(sections, null, 2)}\n`;
}

/** Records each released section's digest at `file`, creating its directory where the repository has none. */
export function writeChangelogSections(cwd: string, file: string, source: string): void {
  const manifest = changelogSectionsSource(source);
  try {
    const path = resolve(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, manifest, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ReleaseError("pkg-update", `Failed to write ${file}: ${msg}`);
  }
}

/** The `package.json` source `raw` becomes with only its top-level `version` value replaced, every other byte kept; throws on JSON that does not parse or that holds no single top-level `version`. */
export function packageWithVersion(raw: string, version: string): string {
  JSON.parse(raw);
  const tree = parseJsoncTree(raw);
  const members = tree.ok && tree.data.kind === "object" ? tree.data.members.filter((member) => member.key === "version") : [];
  const [member] = members;
  if (member === undefined || members.length > 1 || member.value.kind !== "string") {
    throw new ReleaseError("manifest-malformed", "package.json does not hold exactly one top-level string `version`.");
  }
  return `${raw.slice(0, member.value.start)}${JSON.stringify(version)}${raw.slice(member.value.end)}`;
}

/** Updates the `version` field in `package.json`, leaving every other byte as it was. */
export function updatePackageVersion(cwd: string, version: string): void {
  const pkgPath = resolve(cwd, "package.json");
  let raw: string;
  try {
    raw = readFileSync(pkgPath, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ReleaseError("pkg-update", `Failed to read package.json: ${msg}`);
  }
  try {
    writeFileSync(pkgPath, packageWithVersion(raw, version), "utf-8");
  } catch (err) {
    if (err instanceof ReleaseError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ReleaseError("pkg-update", `Failed to write package.json: ${msg}`);
  }
}
