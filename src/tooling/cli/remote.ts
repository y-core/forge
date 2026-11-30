import { statSync } from "node:fs";
import { isAbsolute } from "node:path";

import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { captureStreams } from "./proc";
import type { SpawnSync } from "./types";

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The absolute local directory a git remote URL names, or why it names none. */
export function localRemoteDir(url: string): Result<string, string> {
  if (url === "") return err("the URL is empty");
  let path = url;
  if (url.startsWith("file://")) {
    path = url.slice("file://".length);
    if (!path.startsWith("/") || path.includes("%")) return err(`${url} is not a file:/// URL naming an absolute path without escapes`);
  } else {
    if (SCHEME.test(url)) return err(`${url} names another machine`);
    const colon = url.indexOf(":");
    const slash = url.indexOf("/");
    if (colon !== -1 && (slash === -1 || colon < slash)) return err(`${url} names another machine`);
    if (!isAbsolute(url)) return err(`${url} is relative, so it names a different directory from each worktree`);
  }
  return isDirectory(path) ? ok(path) : err(`${path} is not a directory here`);
}

/** The local directories `git push <remote>` from `cwd` writes to — every pushurl, else every url — or why one is not local. */
export function localPushTargets(cwd: string, remote: string, spawn?: SpawnSync): Result<readonly string[], string> {
  const read = (key: string): Result<string | undefined, string> => {
    const r = captureStreams("git", ["config", "--get-all", `remote.${remote}.${key}`], { cwd }, spawn);
    if (r.code === 0) return ok(r.stdout);
    if (r.code === 1 && r.exited) return ok(undefined);
    return err(`git config could not read ${remote}'s URL: ${r.stderr.trim() || `exit ${r.code}`}`);
  };
  const pushurl = read("pushurl");
  if (!pushurl.ok) return pushurl;
  const listed = pushurl.data === undefined ? read("url") : pushurl;
  if (!listed.ok) return listed;
  if (listed.data === undefined) return err(`${remote} has no URL`);
  const dirs: string[] = [];
  for (const url of listed.data.split("\n").map((line) => line.trim())) {
    if (url === "") continue;
    const dir = localRemoteDir(url);
    if (!dir.ok) return err(`${remote} is not a local directory: ${dir.error}`);
    dirs.push(dir.data);
  }
  return ok(dirs);
}
