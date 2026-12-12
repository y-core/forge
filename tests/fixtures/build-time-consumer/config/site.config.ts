// `resolveIconTarget` takes the icons config as written, whose share target leaves `method` to the schema's default.
import { defineAssetsConfig, resolveIconTarget } from "@y-core/forge/tooling/assets";

const { icons } = defineAssetsConfig({
  icons: {
    src: "icon.svg",
    outDir: "public",
    publicPrefix: "/static",
    lightColor: "#000",
    app: { name: "Demo", shortName: "D", backgroundColor: "#fff", shareTarget: { action: "/share", params: { text: "body" } } },
    outputs: [{ kind: "svg", file: "favicon.svg" }],
  },
});

export const iconPaths: readonly string[] = icons === undefined ? [] : icons.outputs.map((output) => resolveIconTarget(icons, output).path);
