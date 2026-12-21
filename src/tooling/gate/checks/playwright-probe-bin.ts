#!/usr/bin/env bun
import { writeSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { stdin } from "bun";

import { err, ok } from "../../../result/result";
import { v } from "../../../validation/mod";
import { findPlaywrightEntries, PlaywrightProbeRequestSchema } from "./reachable-files-parse";
import type { PlaywrightEntryConfig, PlaywrightProbeAnswer } from "./types";

const decoder = new TextDecoder();
let input = "";
for await (const chunk of stdin.stream()) input += decoder.decode(chunk, { stream: true });
const request = v.parse(PlaywrightProbeRequestSchema, JSON.parse(input + decoder.decode()));

let answer: PlaywrightProbeAnswer;
try {
  const loaded = (await import(pathToFileURL(resolve(request.root, request.configFile)).href)) as { default?: PlaywrightEntryConfig };
  answer = ok(findPlaywrightEntries(request.root, request.configFile, loaded.default ?? {}, new Set(request.files)));
} catch (error) {
  answer = err(error instanceof Error ? error.message : String(error));
}

writeSync(1, `${JSON.stringify(answer)}\n`);
process.exit(answer.ok ? 0 : 1);
