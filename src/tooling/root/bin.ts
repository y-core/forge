#!/usr/bin/env bun
import { argv } from "node:process";

import { execute } from "../cli/execute";
import { createRootCommand, statedRoot } from "./root";

await execute(await createRootCommand(statedRoot(argv.slice(2))));
