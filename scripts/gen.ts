import { CLASS_GROUPS_OPTIONS, DESIGN_SCALE_OPTIONS, ICC_PROFILE_OPTIONS } from "../config/paths";
import { writeClassGroups } from "../src/tooling/gate/checks/class-groups";
import { writeDesignScale } from "../src/tooling/gate/checks/design-scale";
import { writeIccModule } from "../src/tooling/gate/checks/icc-profile";

const GENERATORS: Record<string, () => Promise<string>> = {
  "class-groups": async () => {
    await writeClassGroups(CLASS_GROUPS_OPTIONS);
    return CLASS_GROUPS_OPTIONS.table;
  },
  "design-scale": async () => {
    await writeDesignScale(DESIGN_SCALE_OPTIONS);
    return DESIGN_SCALE_OPTIONS.table;
  },
  icc: async () => {
    writeIccModule(ICC_PROFILE_OPTIONS);
    return ICC_PROFILE_OPTIONS.module;
  },
};

const name = process.argv[2] ?? "";
const generate = Object.hasOwn(GENERATORS, name) ? GENERATORS[name] : undefined;
if (generate === undefined) throw new Error(`scripts/gen.ts generates one of ${Object.keys(GENERATORS).join(", ")} — got \`${name}\``);
console.log(`wrote ${await generate()}`);
