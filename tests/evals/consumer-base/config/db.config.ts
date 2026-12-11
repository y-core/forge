import { defineDbConfig } from "@y-core/forge/tooling/db/host";

export const dbConfig = defineDbConfig({ schemas: ["config/db/schema.sql"] });
