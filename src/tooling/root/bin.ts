#!/usr/bin/env bun
import { argv } from "node:process";

import { execute } from "../cli/execute";
import { createRootCommand, readStatedRoot } from "./root";

await execute(await createRootCommand(readStatedRoot(argv.slice(2))));
