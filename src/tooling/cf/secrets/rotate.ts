import { basename, dirname, relative, resolve } from "node:path";
import process from "node:process";

import { SECRET_ROOT_MAX_AGE_MS } from "../../../config/secrets";
import type { GuardAssertions, RootGuard, RootSecretDefinition, SecretDefinitions } from "../../../config/types";
import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { CliError } from "../../cli/errors";
import type { CliContext } from "../../cli/types";
import { renderTable } from "../../term/table";
import { createCfClient } from "../api/client";
import {
  CF_ERROR_CODES,
  WORKERS_SCRIPTS_EDIT_PERMISSION,
  WORKERS_SCRIPTS_READ_PERMISSION,
  workerDeployments,
  workerVersion,
} from "../api/endpoints";
import { classifyCfError, describeCfFailure } from "../api/errors";
import { CF_OPERATIONS } from "../api/operations";
import type { CfApiClientError, CfClient, CfWorkerBinding, CfWorkerDeployment } from "../api/types";
import { resolveCfAuth } from "../auth";
import { loadWranglerConfig } from "../config/parse";
import type { LoadedWranglerConfig, PreparedConfigWrite } from "../config/types";
import { commitWranglerConfigWrite, prepareWranglerConfigWrite } from "../config/write";
import { locateWorkerConfig } from "../dev/deploy";
import type { WranglerConfig } from "../types";
import { describeSecretsProblem, flipSelectorConfig, assessSecretsConfig, isSelectorValue } from "./config";
import { SECRETS_MODULE_DEFAULT } from "./fixtures";
import { localSecretPaths, rotateGeneratedSlot } from "./local";
import { generateSecret } from "./random";
import { LOCAL_ENVIRONMENT, describeSecretsWriteFailure, loadDeclaredSecrets, resolveSecretsTargets, writeSecrets } from "./remote";
import { describeLocalSecretsProblem } from "./set";
import { BUILD_DEPLOY_STEP, describeSyncCommand } from "./status";
import type {
  DeployedRootRefusal,
  DeployedRootState,
  GuardVerdict,
  RootAge,
  RotateFlags,
  SecretCommandDeps,
  SecretsConfigProblem,
  SecretsTarget,
  SecretsWriteFailure,
  SelectorFlip,
  SelectorSample,
} from "./types";

type Slot = "A" | "B";

type VersionRead =
  | { readonly kind: "bindings"; readonly bindings: readonly CfWorkerBinding[] }
  | { readonly kind: "deleted"; readonly error: CfApiClientError }
  | { readonly kind: "failed"; readonly error: CfApiClientError };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function other(slot: Slot): Slot {
  return slot === "A" ? "B" : "A";
}

function hasCode(error: CfApiClientError, codes: readonly number[]): boolean {
  return error.cfErrors?.some((entry) => codes.includes(entry.code)) ?? false;
}

function selectorOf(root: string): string {
  return `${root}_ACTIVE`;
}

function boundSelector(bindings: readonly CfWorkerBinding[], root: string): Slot | undefined {
  const text = bindings.find((binding) => binding.type === "plain_text" && binding.name === selectorOf(root))?.text;
  return isSelectorValue(text) ? text : undefined;
}

function hasSecret(bindings: readonly CfWorkerBinding[], name: string): boolean {
  return bindings.some((binding) => binding.type === "secret_text" && binding.name === name);
}

function versionReader(client: CfClient, accountId: string, scriptName: string): (versionId: string) => Promise<VersionRead> {
  const cache = new Map<string, Promise<VersionRead>>();
  const read = async (versionId: string): Promise<VersionRead> => {
    const got = await client.get(workerVersion(accountId, scriptName, versionId), CF_OPERATIONS.getWorkerVersion);
    if (got.ok) return { kind: "bindings", bindings: got.data.resources.bindings };
    const deleted = got.error.statusCode === 404 || hasCode(got.error, CF_ERROR_CODES.notFound);
    return { kind: deleted ? "deleted" : "failed", error: got.error };
  };
  return (versionId) => {
    const cached = cache.get(versionId) ?? read(versionId);
    cache.set(versionId, cached);
    return cached;
  };
}

async function sampleDeployment(
  deployment: CfWorkerDeployment,
  root: string,
  read: (versionId: string) => Promise<VersionRead>,
): Promise<Result<SelectorSample, CfApiClientError>> {
  const selectors = new Set<SelectorSample["selector"]>();
  for (const version of deployment.versions) {
    const answer = await read(version.version_id);
    if (answer.kind === "failed") return err(answer.error);
    selectors.add(answer.kind === "deleted" ? "deleted" : (boundSelector(answer.bindings, root) ?? "absent"));
  }
  const [only] = selectors;
  const selector = selectors.has("deleted") ? "deleted" : selectors.has("absent") ? "absent" : selectors.size === 1 && only ? only : "mixed";
  return ok({ createdOn: deployment.created_on, selector });
}

async function readRootFlip(
  deployments: readonly CfWorkerDeployment[],
  root: string,
  current: Slot,
  read: (versionId: string) => Promise<VersionRead>,
): Promise<Result<SelectorFlip, CfApiClientError>> {
  const samples: SelectorSample[] = [];
  for (const deployment of deployments) {
    const sample = await sampleDeployment(deployment, root, read);
    if (!sample.ok) return sample;
    samples.push(samples.length === 0 ? { ...sample.data, selector: current } : sample.data);
    if (sample.data.selector !== current) break;
  }
  return ok(findSelectorFlip(samples as [SelectorSample, ...SelectorSample[]]));
}

/** The selector each root's serving deployment binds and when it last changed, read from Cloudflare's deployment history. @internal */
export async function readDeployedRoots(
  client: CfClient,
  accountId: string,
  scriptName: string,
  roots: readonly string[],
): Promise<Result<ReadonlyMap<string, DeployedRootState>, DeployedRootRefusal>> {
  const listed = await client.list(workerDeployments(accountId, scriptName), CF_OPERATIONS.listWorkerDeployments);
  if (!listed.ok) return err(hasCode(listed.error, CF_ERROR_CODES.workerMissing) ? { kind: "not-deployed" } : { kind: "api", error: listed.error });
  const undated = listed.data.find((deployment) => !Number.isFinite(Date.parse(deployment.created_on)));
  if (undated !== undefined) return err({ kind: "undated", deployment: undated.id, createdOn: undated.created_on });
  const deployments = [...listed.data].sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on));
  const serving = deployments[0]?.versions;
  if (serving === undefined || serving[0] === undefined) return err({ kind: "not-deployed" });
  if (serving.length > 1) return err({ kind: "gradual", versions: serving.length });
  const read = versionReader(client, accountId, scriptName);
  const newest = await read(serving[0].version_id);
  if (newest.kind !== "bindings") return err({ kind: "api", error: newest.error });
  const states = new Map<string, DeployedRootState>();
  for (const root of roots) {
    const selector = boundSelector(newest.bindings, root);
    if (selector === undefined) return err({ kind: "no-selector", selector: selectorOf(root) });
    const missing = [`${root}_A`, `${root}_B`].find((slot) => !hasSecret(newest.bindings, slot));
    if (missing !== undefined) return err({ kind: "missing-slot", slot: missing });
    const flip = await readRootFlip(deployments, root, selector, read);
    if (!flip.ok) return err({ kind: "api", error: flip.error });
    states.set(root, { root, selector, flip: flip.data });
  }
  return ok(states);
}

async function readServingSelector(client: CfClient, accountId: string, scriptName: string, root: string): Promise<Slot | undefined> {
  const listed = await client.list(workerDeployments(accountId, scriptName), CF_OPERATIONS.listWorkerDeployments);
  if (!listed.ok) return undefined;
  const serving = [...listed.data].sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0]?.versions;
  if (serving?.length !== 1 || serving[0] === undefined) return undefined;
  const newest = await versionReader(client, accountId, scriptName)(serving[0].version_id);
  return newest.kind === "bindings" ? boundSelector(newest.bindings, root) : undefined;
}

/** When the selector of `samples[0]`, the serving deployment, last changed, walking its history newest first. @internal */
export function findSelectorFlip(samples: readonly [SelectorSample, ...SelectorSample[]]): SelectorFlip {
  const [first, ...rest] = samples;
  let oldest = first;
  for (const sample of rest) {
    if (sample.selector === "deleted") return { kind: "before", at: oldest.createdOn };
    if (sample.selector !== first.selector) return { kind: "flipped", at: oldest.createdOn };
    oldest = sample;
  }
  return { kind: "never", since: oldest.createdOn };
}

/** How long the active slot has been live at `now`: exact from a known flip, else a lower bound from the oldest readable deployment. @internal */
export function computeRootAge(flip: SelectorFlip, now: number): RootAge {
  return { ms: now - Date.parse(flip.kind === "never" ? flip.since : flip.at), lowerBound: flip.kind !== "flipped" };
}

function formatDuration(ms: number): string {
  const clamped = Math.max(0, ms);
  const days = Math.floor(clamped / DAY_MS);
  const hours = Math.floor((clamped % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((clamped % HOUR_MS) / MINUTE_MS);
  return `${days}d ${hours}h ${minutes}m`;
}

type DatedFlip = Exclude<SelectorFlip, { kind: "never" }>;

function deployedAt(flip: DatedFlip): string {
  return `${flip.kind === "before" ? "at or before" : "at"} ${flip.at}`;
}

function datedFlip(flip: SelectorFlip): DatedFlip {
  return flip.kind === "never" ? { kind: "before", at: flip.since } : flip;
}

function ttlVerdict(guard: Extract<RootGuard, { kind: "ttl" }>, readFlip: SelectorFlip, now: number, force: boolean): GuardVerdict {
  const flip = datedFlip(readFlip);
  const wait = Math.max(...guard.ttlMs);
  const age = computeRootAge(flip, now);
  if (age.ms >= wait) {
    return {
      kind: "ttl",
      met: true,
      waived: false,
      detail: `the longest TTL, ${formatDuration(wait)}, has passed since the flip deployed ${deployedAt(flip)}`,
    };
  }
  const left = `${age.lowerBound ? "at most " : ""}${formatDuration(wait - age.ms)}`;
  const detail = `${left} left of ${formatDuration(wait)} since the flip deployed ${deployedAt(flip)}`;
  return force ? { kind: "ttl", met: true, waived: true, detail } : { kind: "ttl", met: false, forceable: true, detail };
}

interface AssertionGuard {
  readonly kind: "at-rest" | "pseudonym";
  readonly field: "swept" | "reindexed";
  readonly assertions: GuardAssertions | undefined;
  readonly done: string;
  readonly until: string;
}

function assertionVerdict(guard: AssertionGuard, scriptName: string, readFlip: SelectorFlip, now: number): GuardVerdict {
  const { kind, field, assertions, done } = guard;
  const flip = datedFlip(readFlip);
  const instant = assertions !== undefined && Object.hasOwn(assertions, scriptName) ? assertions[scriptName] : undefined;
  if (instant === undefined) {
    return {
      kind,
      met: false,
      forceable: false,
      detail: `no ${field} instant recorded for ${scriptName}; set \`${field}: { "${scriptName}": "<ISO instant>" }\` once ${guard.until}`,
    };
  }
  const at = Date.parse(instant);
  if (!(at <= now)) return { kind, met: false, forceable: false, detail: `${field} for ${scriptName} is dated in the future, ${instant}` };
  if (at < Date.parse(flip.at)) {
    return { kind, met: false, forceable: false, detail: `${done} at ${instant}, before the flip deployed ${deployedAt(flip)}` };
  }
  return { kind, met: true, waived: false, detail: `${done} at ${instant}, after the flip deployed ${deployedAt(flip)}` };
}

function atRestUntil(definition: RootSecretDefinition): string {
  return definition.domain === "auth"
    ? "`checkAuthKeysRetirable` answers true in that Worker; `purgeStaleTotpSecrets` bounds the wait"
    : "the app's `deriveAtRestKeyId` sweep finds no row under the inactive key in that Worker";
}

/** Each declared guard's verdict for rotating `root` on `scriptName`, judged against the deployed flip; `force` waives an unmet `ttl` and nothing else. @internal */
export function assessRootGuards(input: {
  readonly root: string;
  readonly definition: RootSecretDefinition;
  readonly scriptName: string;
  readonly flip: SelectorFlip;
  readonly now: number;
  readonly force: boolean;
}): readonly GuardVerdict[] {
  const { definition, scriptName, flip, now, force } = input;
  return definition.guards.map((guard): GuardVerdict => {
    switch (guard.kind) {
      case "ttl":
        return ttlVerdict(guard, flip, now, force);
      case "at-rest":
        return assertionVerdict(
          { kind: guard.kind, field: "swept", assertions: guard.swept, done: "swept", until: atRestUntil(definition) },
          scriptName,
          flip,
          now,
        );
      case "pseudonym":
        return assertionVerdict(
          {
            kind: guard.kind,
            field: "reindexed",
            assertions: guard.reindexed,
            done: "re-indexed",
            until: "every pseudonym in that Worker's store is under the active key",
          },
          scriptName,
          flip,
          now,
        );
    }
  });
}

/** One line naming why `root` cannot be rotated on the target's deployed Worker and what settles it. @internal */
export function describeDeployedRefusal(refusal: DeployedRootRefusal, root: string, target: SecretsTarget): string {
  const { scriptName } = target;
  const sync = describeSyncCommand(target.env);
  const head = `${root} cannot be rotated on ${scriptName}`;
  switch (refusal.kind) {
    case "not-deployed":
      return `${head}: it is not deployed; run \`${sync}\`, then deploy it: ${BUILD_DEPLOY_STEP}`;
    case "gradual":
      return `${head}: a gradual deployment is in progress across ${refusal.versions} versions; finish it in the dashboard by sending 100% of traffic to the version that should serve`;
    case "no-selector":
      return `${head}: its serving version does not bind ${refusal.selector} to "A" or "B"; deploy the selector first: ${BUILD_DEPLOY_STEP}`;
    case "missing-slot":
      return `${head}: its serving version holds no secret ${refusal.slot}; run \`${sync}\``;
    case "undated":
      return `${head}: Cloudflare lists its deployment ${JSON.stringify(refusal.deployment)} as created on ${JSON.stringify(refusal.createdOn)}, which is not a time, so no guard or age can be judged from its history`;
    case "api":
      return `${head}: reading its deployments failed: ${describeCfFailure(refusal.error, scriptName, { redactMessage: true })}`;
  }
}

interface LoadedRotation {
  readonly configPath: string;
  readonly loaded: LoadedWranglerConfig;
  readonly definitions: SecretDefinitions;
}

async function loadRotation(deps: SecretCommandDeps, flags: RotateFlags): Promise<LoadedRotation> {
  const root = deps.cwd ?? process.cwd();
  const located = locateWorkerConfig(root, flags.config);
  if ("message" in located) refuse([located.message, ...located.detail].join("\n"));
  const configPath = resolve(root, located.file);
  const loaded = loadWranglerConfig(configPath);
  const definitions = await loadDeclaredSecrets(configPath, flags.secrets);
  if (definitions === undefined)
    refuse(`no secrets declaration at ${flags.secrets ?? SECRETS_MODULE_DEFAULT} beside the config, so no key root is declared`);
  return { configPath, loaded, definitions };
}

function rootNames(definitions: SecretDefinitions): string[] {
  return Object.keys(definitions).filter((name) => definitions[name]?.kind === "root");
}

function declaredRoot(name: string, definitions: SecretDefinitions): RootSecretDefinition {
  const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined;
  if (definition?.kind === "root") return definition;
  const roots = rootNames(definitions);
  return refuse(`${name} is not a key root the declaration holds; it declares ${roots.length === 0 ? "none" : roots.join(", ")}`);
}

function resolveTarget(config: WranglerConfig, flags: RotateFlags): SecretsTarget {
  const targets = resolveSecretsTargets(config, flags.env ?? null);
  const target = targets.ok ? targets.data[0] : undefined;
  return target ?? refuse(`\`${flags.env}\` is not an environment the wrangler config declares`);
}

function concernsRoot(problem: SecretsConfigProblem, root: string): boolean {
  switch (problem.kind) {
    case "no-secrets-block":
      return true;
    case "missing-slot":
      return problem.root === root;
    case "bad-selector":
      return problem.selector === selectorOf(root);
    case "var-shadows-secret":
      return problem.name === `${root}_A` || problem.name === `${root}_B`;
    case "unrequired":
    case "undeclared":
    case "optional-required":
      return false;
  }
}

function refuseCommittedProblems(
  config: WranglerConfig,
  definitions: SecretDefinitions,
  roots: readonly string[],
  target: SecretsTarget,
  keepSelectors: boolean,
): void {
  const problems = assessSecretsConfig(config, definitions).filter(
    (problem) =>
      problem.prefix === target.prefix && roots.some((root) => concernsRoot(problem, root)) && !(keepSelectors && problem.kind === "bad-selector"),
  );
  if (problems.length > 0) refuse(`${problems.map(describeSecretsProblem).join("; ")}; run \`forge cf sync --commit\``);
}

function committedSelector(config: WranglerConfig, prefix: string, root: string): Slot | undefined {
  const block = prefix === "" ? config : config.env?.[prefix.slice("env.".length, -1)];
  const value = (block?.vars as Readonly<Record<string, unknown>> | undefined)?.[selectorOf(root)];
  return isSelectorValue(value) ? value : undefined;
}

async function readDeployedOrRefuse(
  client: CfClient,
  accountId: string,
  target: SecretsTarget,
  roots: readonly string[],
): Promise<ReadonlyMap<string, DeployedRootState>> {
  const deployed = await readDeployedRoots(client, accountId, target.scriptName, roots);
  if (deployed.ok) return deployed.data;
  const message = describeDeployedRefusal(deployed.error, roots.length === 1 ? (roots[0] as string) : roots.join(", "), target);
  throw new CliError(deployed.error.kind === "api" || deployed.error.kind === "undated" ? "external" : "invalid-args", message);
}

function outputs(ctx: CliContext | undefined): { stdout: (message: string) => void; stderr: (message: string) => void } {
  return {
    stdout: ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`)),
    stderr: ctx?.io.stderr ?? ((message: string) => process.stderr.write(`${message}\n`)),
  };
}

function refuseUnmetGuards(root: string, verdicts: readonly GuardVerdict[]): void {
  const unmet = verdicts.filter((verdict) => !verdict.met);
  if (unmet.length === 0) return;
  const lines = unmet.map((verdict) => `  ${verdict.kind}: ${verdict.detail}`);
  const forceable = unmet.some((verdict) => !verdict.met && verdict.forceable);
  const hint = forceable ? ["`--force` overrides the ttl guard only, for leak recovery"] : [];
  refuse([`${root} cannot be rotated yet; nothing was written:`, ...lines, ...hint].join("\n"));
}

function prepareOrRefuse(loaded: LoadedWranglerConfig, updated: WranglerConfig): PreparedConfigWrite {
  const prepared = prepareWranglerConfigWrite(loaded, updated);
  if (!prepared.ok) throw prepared.error;
  return prepared.data;
}

function blockName(prefix: string): string {
  return prefix === "" ? "the top level" : prefix.slice(0, -1);
}

function mayHaveLanded(failure: SecretsWriteFailure): boolean {
  if (failure.kind !== "api" || failure.step !== "write") return false;
  const status = failure.error.statusCode;
  return classifyCfError(failure.error) === "network" || (status !== undefined && status >= 500);
}

async function runRemoteRotate(name: string, flags: RotateFlags, deps: SecretCommandDeps, ctx: CliContext | undefined): Promise<void> {
  const { loaded, definitions } = await loadRotation(deps, flags);
  const definition = declaredRoot(name, definitions);
  const target = resolveTarget(loaded.config, flags);
  refuseCommittedProblems(loaded.config, definitions, [name], target, false);
  const auth = await resolveCfAuth({
    env: deps.env ?? process.env,
    scope: WORKERS_SCRIPTS_EDIT_PERMISSION,
    accountId: target.accountId,
    fetch: deps.fetch,
  });
  const client = createCfClient(auth, deps.fetch);
  const state = (await readDeployedOrRefuse(client, auth.accountId, target, [name])).get(name) as DeployedRootState;
  const file = basename(loaded.path);
  const committed = committedSelector(loaded.config, target.prefix, name);
  if (committed !== state.selector) {
    refuse(
      `a rotation of ${name} is waiting for a deploy: ${file} names "${committed}", the deployed Worker "${state.selector}". Deploy it, or revert the selector`,
    );
  }
  const now = deps.now?.() ?? Date.now();
  const verdicts = assessRootGuards({ root: name, definition, scriptName: target.scriptName, flip: state.flip, now, force: flags.force });
  refuseUnmetGuards(name, verdicts);
  const to = other(state.selector);
  const slot = `${name}_${to}`;
  const selector = selectorOf(name);
  const prepared = prepareOrRefuse(loaded, flipSelectorConfig(loaded.config, [target.prefix], selector, to));
  const serving = await readServingSelector(client, auth.accountId, target.scriptName, name);
  if (serving !== state.selector) {
    const seen = serving === undefined ? "could not be read again" : `now names "${serving}"`;
    refuse(
      `${target.scriptName}'s deployed ${selector} ${seen} before ${slot} was written, so a deploy may have landed; nothing was written. Re-run the rotation`,
    );
  }
  const written = await writeSecrets(client, auth.accountId, target, { [slot]: generateSecret() }, { draft: false });
  if (!written.ok) {
    const detail = describeSecretsWriteFailure(written.error, target);
    const message = mayHaveLanded(written.error)
      ? `${slot} may have been written to ${target.scriptName}; ${file} is unchanged: ${detail}. Re-run the rotation: it writes ${slot} afresh and flips the selector`
      : `${slot} was not written to ${target.scriptName}; ${file} is unchanged: ${detail}`;
    throw new CliError("external", message);
  }
  try {
    commitWranglerConfigWrite(prepared);
  } catch {
    throw new CliError(
      "external",
      `the key was written, but ${file} was not: set \`${target.prefix}vars.${selector}\` to "${to}" in ${file} by hand`,
    );
  }
  const { stdout, stderr } = outputs(ctx);
  stdout(`wrote a fresh ${slot} to ${target.scriptName} in one write; it verifies and opens now, and signs once the flip deploys`);
  stdout(
    `flipped ${selector} to "${to}" for ${blockName(target.prefix)} in ${file}: commit it; the Workers Builds deploy of that commit activates it`,
  );
  if (verdicts.some((verdict) => verdict.met && verdict.waived)) {
    stderr(`--force waived the ttl guard: every token still in flight under the key ${slot} held dies now`);
  }
}

async function runLocalRotate(name: string, flags: RotateFlags, deps: SecretCommandDeps, ctx: CliContext | undefined): Promise<void> {
  const { configPath, loaded, definitions } = await loadRotation(deps, flags);
  declaredRoot(name, definitions);
  const selector = selectorOf(name);
  const prefix = `env.${LOCAL_ENVIRONMENT}.`;
  const file = basename(loaded.path);
  const environments = loaded.config.env;
  if (environments === undefined || !Object.hasOwn(environments, LOCAL_ENVIRONMENT)) {
    refuse(
      `${file} declares no \`env.${LOCAL_ENVIRONMENT}\`, the block a local rotation flips: declare \`env.${LOCAL_ENVIRONMENT}\` in ${file}, then run \`forge cf sync --commit\` to set its \`${selector}\``,
    );
  }
  const current =
    committedSelector(loaded.config, prefix, name) ??
    refuse(`${describeSecretsProblem({ kind: "bad-selector", prefix, selector })}; run \`forge cf sync --commit\``);
  const to = other(current);
  const slot = `${name}_${to}`;
  const prepared = prepareOrRefuse(loaded, flipSelectorConfig(loaded.config, [prefix], selector, to));
  const appDir = dirname(configPath);
  const rotated = rotateGeneratedSlot(configPath, definitions, slot);
  if (!rotated.ok) refuse(`nothing was written: ${rotated.error.map((problem) => describeLocalSecretsProblem(problem, appDir)).join("; ")}`);
  try {
    commitWranglerConfigWrite(prepared);
  } catch {
    throw new CliError(
      "external",
      `${slot} was regenerated, but ${file} was not written: set \`${prefix}vars.${selector}\` to "${to}" in ${file} by hand`,
    );
  }
  const { stdout } = outputs(ctx);
  stdout(`regenerated ${slot} in ${relative(appDir, localSecretPaths(configPath).generated)}`);
  stdout(`flipped ${selector} to "${to}" in env.${LOCAL_ENVIRONMENT} in ${file}`);
  stdout("guards skipped: local values are throwaway");
}

function ageCell(age: RootAge, flip: SelectorFlip): string {
  const duration = formatDuration(age.ms);
  if (flip.kind === "flipped") return duration;
  if (flip.kind === "before") return `≥ ${duration} (history before ${flip.at} is deleted)`;
  return `≥ ${duration} (no flip since ${flip.since}, the oldest readable deployment)`;
}

async function runRotateCheck(name: string | undefined, flags: RotateFlags, deps: SecretCommandDeps, ctx: CliContext | undefined): Promise<void> {
  const { loaded, definitions } = await loadRotation(deps, flags);
  const roots = name === undefined ? rootNames(definitions) : [name];
  for (const root of roots) declaredRoot(root, definitions);
  if (roots.length === 0) refuse("the secrets declaration holds no key root to check");
  const target = resolveTarget(loaded.config, flags);
  refuseCommittedProblems(loaded.config, definitions, roots, target, true);
  const auth = await resolveCfAuth({
    env: deps.env ?? process.env,
    scope: WORKERS_SCRIPTS_READ_PERMISSION,
    accountId: target.accountId,
    fetch: deps.fetch,
  });
  const deployed = await readDeployedOrRefuse(createCfClient(auth, deps.fetch), auth.accountId, target, roots);
  const now = deps.now?.() ?? Date.now();
  let overdue = false;
  const rows = roots.map((root) => {
    const state = deployed.get(root) as DeployedRootState;
    const committed = committedSelector(loaded.config, target.prefix, root);
    const pending = committed !== state.selector;
    const age = computeRootAge(state.flip, now);
    const maxAge = (definitions[root] as RootSecretDefinition).maxAgeMs ?? SECRET_ROOT_MAX_AGE_MS;
    const late = age.ms > maxAge;
    overdue ||= late;
    return {
      root,
      deployed: state.selector,
      committed: committed ?? "unset",
      pending: pending ? "yes" : "no",
      age: ageCell(age, state.flip),
      "max age": formatDuration(maxAge),
      state: late ? "overdue" : pending ? "pending" : "ok",
    };
  });
  outputs(ctx).stdout(renderTable(rows, ctx === undefined ? {} : { width: ctx.width, wrap: ["age"] }));
  if (overdue) (ctx?.io.exit ?? process.exit)(1);
}

function checkArgs(args: readonly string[], flags: RotateFlags): void {
  if (args.length > 1) refuse("`forge cf secret rotate` takes one key root");
  if (flags.env !== undefined && flags.remote) refuse("--env names an environment's Worker and --remote the top level's; pass one");
  const remote = flags.env !== undefined || flags.remote;
  if (flags.check && flags.force) refuse("--check reads only, so --force means nothing with it");
  if (flags.check && !remote) refuse("--check judges a deployed Worker; pass --env X, or --remote for the top level");
  if (!flags.check && args[0] === undefined) refuse("name the key root to rotate");
  if (!remote && flags.force) refuse("local rotation checks no guard; --force means something only for a deployed Worker");
}

/** `forge cf secret rotate ROOT`: refreshes the slot the deployed selector does not name and flips the committed selector. @internal */
export async function runSecretRotate(args: readonly string[], flags: RotateFlags, deps: SecretCommandDeps, ctx?: CliContext): Promise<void> {
  checkArgs(args, flags);
  if (flags.check) return runRotateCheck(args[0], flags, deps, ctx);
  const name = args[0] as string;
  if (flags.env === undefined && !flags.remote) return runLocalRotate(name, flags, deps, ctx);
  if ((deps.env ?? process.env).IS_SANDBOX === "1") {
    refuse(
      "a deployed Worker's key is rotated on the host or in its pipeline, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret rotate ROOT` runs",
    );
  }
  return runRemoteRotate(name, flags, deps, ctx);
}
