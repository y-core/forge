import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({ css: [{ tool: "tailwindcss", input: "src/assets/tailwind.css", output: "styles.css" }] });
