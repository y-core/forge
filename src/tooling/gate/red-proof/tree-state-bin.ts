import { worktreeChangeTimes, worktreeHash } from "../../cli/worktree";

// Before the hash, so an edit made in between shows at the next read.
const times = worktreeChangeTimes(process.cwd());
process.stdout.write(`${worktreeHash(process.cwd())} ${times}`);
