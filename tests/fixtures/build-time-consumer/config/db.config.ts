import { defineDbConfig, deriveForgeSchemaSpecifier } from "@y-core/forge/tooling/db/host";

export const dbConfig = defineDbConfig({ schemas: [deriveForgeSchemaSpecifier("auth"), "src/db/schema"] });
