import { describe, expect, it } from "bun:test";

import type { BuildOptions, BuildResult, Metafile } from "esbuild";
import type { Blob, Face } from "harfbuzzjs";

import { v } from "../../validation/validation";
import { AssetsConfigSchema, siteOutputs } from "./types";
import type { EsbuildBuildOptions, EsbuildBuildResult, EsbuildMetafile, EsbuildModule, HarfbuzzModule, SharpRasterizer } from "./types";

const parse = (value: unknown) => v.safeParse(AssetsConfigSchema, value);

describe("siteOutputs", () => {
  it("names the site files a site block writes into its outDir, relative to it", () => {
    expect(siteOutputs).toEqual(["robots.txt", "sitemap.xml"]);
  });
});

describe("AssetsConfigSchema — shape", () => {
  it("accepts an empty config, since every block is optional", () => {
    expect(parse({}).output).toEqual({});
  });

  it("rejects a null, string or numeric config", () => {
    for (const value of [null, "config", 1]) {
      expect(parse(value).success).toBe(false);
    }
  });

  it("accepts a paths block with every field omitted, and one fully specified", () => {
    expect(parse({ paths: {} }).success).toBe(true);
    const paths = { sourceDir: "src", publicDir: "public", publicPrefix: "/assets" };
    expect(parse({ paths }).output).toEqual({ paths });
  });

  it.each(["/", "/assets", "/assets/", "/static/v1", "https://cdn.example.com", "https://cdn.example.com/", "https://cdn.example.com:8443"])(
    "accepts the publicPrefix %p",
    (publicPrefix) => {
      expect(parse({ paths: { publicPrefix } }).output).toEqual({ paths: { publicPrefix } });
    },
  );

  it.each([
    "",
    "assets",
    "./assets",
    "/assets//",
    "//cdn.example.com",
    "/a/./b",
    "/a/../b",
    "/..",
    "/a b",
    "/assets\n  X-Injected: 1",
    "/a\u0000",
    "http://cdn.example.com",
    "https://cdn.example.com/a",
    "https://user@cdn.example.com",
    "https://cdn.example.com?x",
    "https://",
  ])("refuses the publicPrefix %j, naming both forms it takes", (publicPrefix) => {
    const { issues } = parse({ paths: { publicPrefix } });
    expect(issues?.map((issue) => issue.message)).toEqual([
      `paths.publicPrefix ${JSON.stringify(publicPrefix)} is neither an absolute path such as "/assets", with no empty, "." or ".." segment and no whitespace or control character, nor an https:// origin such as "https://cdn.example.com", with no path`,
    ]);
  });

  it("rejects a non-string path field", () => {
    expect(parse({ paths: { sourceDir: 1 } }).success).toBe(false);
  });
});

describe("AssetsConfigSchema — js bundles", () => {
  it("accepts a bundle with only entry and outdir", () => {
    expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "out" }] } }).success).toBe(true);
  });

  it("rejects a bundle missing outdir", () => {
    expect(parse({ js: { bundles: [{ entry: "a.ts" }] } }).success).toBe(false);
  });

  it("accepts every supported output format", () => {
    for (const format of ["esm", "cjs", "iife"]) {
      expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "out", format }] } }).success).toBe(true);
    }
  });

  it("rejects an unsupported output format", () => {
    expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "out", format: "umd" }] } }).success).toBe(false);
  });

  it("accepts each define value kind, including the deferred env and flag reads", () => {
    const define = { S: "s", N: 1, B: true, NUL: null, E: { __env: "API_URL" }, F: { __flag: "DEBUG" } };
    expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "out", define }] } }).output).toEqual({
      js: { bundles: [{ entry: "a.ts", outdir: "out", define }] },
    });
  });

  it("rejects a define value that is neither a literal nor a deferred read", () => {
    expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "out", define: { X: { __other: "y" } } }] } }).success).toBe(false);
  });

  it("accepts a list of export conditions", () => {
    const bundle = { entry: "a.ts", outdir: "out", conditions: ["worker"] };
    expect(parse({ js: { bundles: [bundle] } }).output).toEqual({ js: { bundles: [bundle] } });
  });

  it("rejects a non-string or empty export condition", () => {
    for (const conditions of [[1], [""], "worker"]) {
      expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "out", conditions }] } }).success).toBe(false);
    }
  });

  it("refuses two bundles that build one manifest key, naming both, and accepts them in two outdirs", () => {
    const bundles = (outdir: string) => ({
      js: {
        bundles: [
          { entry: "a/main.ts", outdir: "js" },
          { entry: "b/main.ts", outdir },
        ],
      },
    });
    expect(parse(bundles("js")).issues?.[0]?.message).toContain('"a/main.ts" and "b/main.ts" both build "js/main.js"');
    expect(parse(bundles("admin")).success).toBe(true);
  });

  it("accepts a nested outdir", () => {
    expect(parse({ js: { bundles: [{ entry: "a.ts", outdir: "js/islands" }] } }).success).toBe(true);
  });

  it("rejects an outdir that is the asset root, empty, upward or absolute", () => {
    for (const outdir of [".", "", "..", "../elsewhere", "/etc", "js/../.."]) {
      expect(parse({ js: { bundles: [{ entry: "a.ts", outdir }] } }).success).toBe(false);
    }
  });
});

describe("AssetsConfigSchema — css, copy and fonts", () => {
  it("accepts a css build for the one supported tool", () => {
    expect(parse({ css: [{ tool: "tailwindcss", input: "in.css", output: "out.css" }] }).success).toBe(true);
  });

  it("rejects a css build naming another tool", () => {
    expect(parse({ css: [{ tool: "postcss", input: "in.css", output: "out.css" }] }).success).toBe(false);
  });

  it("accepts a copy entry and rejects one missing its target", () => {
    expect(parse({ copy: [{ from: "a", to: "b" }] }).success).toBe(true);
    expect(parse({ copy: [{ from: "a" }] }).success).toBe(false);
  });

  it("accepts a font download and rejects one missing its url", () => {
    expect(parse({ fonts: { downloads: [{ url: "https://f/x.woff2", to: "fonts/x.woff2", sha256: "a".repeat(64) }] } }).success).toBe(true);
    expect(parse({ fonts: { downloads: [{ to: "fonts/x.woff2", sha256: "a".repeat(64) }] } }).success).toBe(false);
  });

  it("rejects a font download that pins no digest", () => {
    expect(parse({ fonts: { downloads: [{ url: "https://f/x.woff2", to: "fonts/x.woff2" }] } }).success).toBe(false);
  });
});

describe("AssetsConfigSchema — rasters", () => {
  it("accepts an entry giving width alone, height alone, or both", () => {
    for (const dims of [{ width: 32 }, { height: 32 }, { width: 32, height: 16 }]) {
      expect(parse({ rasters: [{ from: "a.svg", to: "a.png", ...dims }] }).success).toBe(true);
    }
  });

  it("rejects an entry giving neither dimension, naming the reason", () => {
    const result = parse({ rasters: [{ from: "a.svg", to: "a.png" }] });
    expect(result.success).toBe(false);
    expect(result.issues?.[0]?.message).toBe("raster entry needs width or height");
  });

  it("rejects a non-numeric dimension", () => {
    expect(parse({ rasters: [{ from: "a.svg", to: "a.png", width: "32" }] }).success).toBe(false);
  });
});

describe("AssetsConfigSchema — sprites and cursors", () => {
  it("accepts a sprite source file as a bare name or as a key/file pair", () => {
    const sprites = { icons: { target: "sprite.svg", prefix: "i-", sources: [{ path: "svg", files: ["a.svg", { key: "b", file: "b.svg" }] }] } };
    expect(parse({ sprites }).output).toEqual({ sprites });
  });

  it("rejects a sprite file entry that is an object without both key and file", () => {
    expect(parse({ sprites: { icons: { target: "s.svg", sources: [{ path: "svg", files: [{ key: "b" }] }] } } }).success).toBe(false);
  });

  it("accepts a remote sprite source whose every file pins a digest", () => {
    const sources = [{ path: "https://cdn.example.com/icons/", files: [{ key: "a", file: "a.svg", sha256: "a".repeat(64) }] }];
    expect(parse({ sprites: { icons: { target: "s.svg", sources } } }).success).toBe(true);
  });

  it("rejects a remote sprite source with a bare filename or an unpinned entry", () => {
    const bare = [{ path: "https://cdn.example.com/icons/", files: ["a.svg"] }];
    const unpinned = [{ path: "https://cdn.example.com/icons/", files: [{ key: "a", file: "a.svg" }] }];
    expect(parse({ sprites: { icons: { target: "s.svg", sources: bare } } }).success).toBe(false);
    expect(parse({ sprites: { icons: { target: "s.svg", sources: unpinned } } }).success).toBe(false);
  });

  it("rejects a sprite target that is not an .svg file, naming the rule", () => {
    const result = parse({ sprites: { ui: { target: "sprites/ui", sources: [] } } });
    expect(result.issues?.map((issue) => issue.message)).toEqual(["a sprite target is an `.svg` file"]);
  });

  it("rejects a sprite group key that cannot name an export, and two keys naming the same one", () => {
    const group = { target: "s.svg", sources: [] };
    expect(parse({ sprites: { "24px": group } }).success).toBe(false);
    const twins = parse({ sprites: { "ui-x": group, ui_x: { target: "t.svg", sources: [] } } });
    expect(twins.issues?.map((issue) => issue.message)).toEqual(['sprite group keys "ui-x" and "ui_x" generate the same export name']);
  });

  it("rejects a sprite group missing its target", () => {
    expect(parse({ sprites: { icons: { sources: [] } } }).success).toBe(false);
  });

  it("accepts a cursors block with no target, since nothing reads one", () => {
    const cursors = { themes: { light: ":root" }, sources: [{ path: "cur", files: ["a.svg"], template: { path: "tpl", file: "t.svg" } }] };
    expect(parse({ cursors }).success).toBe(true);
  });

  it("accepts a cursors block with themes, per-theme vars and a template", () => {
    const cursors = {
      css: "cursors.css",
      themes: { light: "#000" },
      sources: [{ path: "cur", files: ["a.svg"], template: { path: "tpl", file: "t.svg" } }],
      vars: { size: "32", palette: { fg: "#000" } },
    };
    expect(parse({ cursors }).output).toEqual({ cursors });
  });

  it("rejects a cursor source with no template", () => {
    expect(parse({ cursors: { themes: {}, sources: [{ path: "cur", files: [] }] } }).success).toBe(false);
  });
});

describe("AssetsConfigSchema — icons", () => {
  const icons = (outputs: unknown[]) => ({ icons: { src: "logo.svg", outDir: "public", lightColor: "#fff", outputs } });

  it("accepts each output kind in its own required shape", () => {
    const outputs = [
      { kind: "svg", file: "icon.svg" },
      { kind: "png", file: "icon.png", size: 192, manifest: true },
      { kind: "ico", file: "favicon.ico", sizes: [16, 32] },
      { kind: "manifest", file: "site.webmanifest" },
    ];
    expect(parse(icons(outputs)).output).toEqual(icons(outputs));
  });

  it("rejects a png output with no size", () => {
    expect(parse(icons([{ kind: "png", file: "icon.png" }])).success).toBe(false);
  });

  it("rejects an ico output with no sizes list", () => {
    expect(parse(icons([{ kind: "ico", file: "favicon.ico" }])).success).toBe(false);
  });

  it("rejects an unknown output kind", () => {
    expect(parse(icons([{ kind: "webp", file: "icon.webp" }])).success).toBe(false);
  });

  it("accepts the optional dark color and app block", () => {
    const config = {
      icons: {
        src: "logo.svg",
        outDir: "public",
        lightColor: "#fff",
        darkColor: "#000",
        app: { name: "App", shortName: "A", backgroundColor: "#fff" },
        outputs: [],
      },
    };
    expect(parse(config).output).toEqual(config);
  });

  it("accepts the color notations an icon may carry", () => {
    for (const color of ["#fff", "#ffff", "#163030", "#16303080", "currentColor", "rebeccapurple", "rgb(1 2 3 / 40%)", "hsla(210,50%,40%,.5)"]) {
      expect(parse({ icons: { src: "a.svg", outDir: "p", lightColor: color, outputs: [] } }).success).toBe(true);
    }
  });

  it("rejects a color that could break out of the style block it is interpolated into", () => {
    for (const color of ["#000}</style><script>alert(1)</script>", "red;}", "url(javascript:alert(1))", "#12345"]) {
      expect(parse({ icons: { src: "a.svg", outDir: "p", lightColor: color, outputs: [] } }).success).toBe(false);
      expect(parse({ icons: { src: "a.svg", outDir: "p", lightColor: "#fff", darkColor: color, outputs: [] } }).success).toBe(false);
    }
  });

  it("rejects an app block missing shortName", () => {
    expect(
      parse({ icons: { src: "a.svg", outDir: "p", lightColor: "#fff", app: { name: "App", backgroundColor: "#fff" }, outputs: [] } }).success,
    ).toBe(false);
  });
});

describe("AssetsConfigSchema — icons share target", () => {
  const withShareTarget = (shareTarget: unknown) =>
    parse({
      icons: {
        src: "a.svg",
        outDir: "p",
        lightColor: "#fff",
        app: { name: "App", shortName: "A", backgroundColor: "#fff", shareTarget },
        outputs: [],
      },
    });
  const params = { title: "title", text: "text", url: "url" };

  it("accepts a GET share target and defaults an omitted method to GET", () => {
    const config = {
      icons: {
        src: "a.svg",
        outDir: "p",
        lightColor: "#fff",
        app: { name: "App", shortName: "A", backgroundColor: "#fff", shareTarget: { action: "/capture", params } },
        outputs: [],
      },
    };
    expect(v.parse(AssetsConfigSchema, config).icons?.app?.shareTarget).toEqual({ action: "/capture", method: "GET", params });
  });

  it("accepts a POST share target with each enctype", () => {
    for (const enctype of ["application/x-www-form-urlencoded", "multipart/form-data"]) {
      expect(withShareTarget({ action: "/share", method: "POST", enctype, params }).success).toBe(true);
    }
  });

  it("accepts a params block naming only one field", () => {
    expect(withShareTarget({ action: "/capture", params: { url: "link" } }).success).toBe(true);
  });

  it("rejects an action that is not a same-origin path", () => {
    for (const action of [
      "//evil.com/x",
      "/\\evil.com",
      "https://evil.com/capture",
      "capture",
      "/..//evil.com/x",
      "/cap\nture",
      "/cap\u0000ture",
      "",
    ]) {
      expect(withShareTarget({ action, params }).success).toBe(false);
    }
  });

  it("rejects an action the parser would rewrite, since the manifest would carry a different path", () => {
    expect(withShareTarget({ action: "/a/../capture", params }).success).toBe(false);
  });

  it("rejects an enctype on a GET share target, naming the reason", () => {
    for (const method of ["GET", undefined]) {
      const result = withShareTarget({ action: "/capture", method, enctype: "multipart/form-data", params });
      expect(result.success).toBe(false);
      expect(result.issues?.[0]?.message).toBe("a share target enctype needs method POST");
    }
  });

  it("rejects a method or enctype outside the two each allows", () => {
    expect(withShareTarget({ action: "/capture", method: "PUT", params }).success).toBe(false);
    expect(withShareTarget({ action: "/capture", method: "POST", enctype: "text/plain", params }).success).toBe(false);
  });

  it("rejects an empty params block, naming the reason", () => {
    const result = withShareTarget({ action: "/capture", params: {} });
    expect(result.success).toBe(false);
    expect(result.issues?.[0]?.message).toBe("a share target needs at least one of params title, text or url");
  });

  it("rejects an empty param name and a missing params block", () => {
    expect(withShareTarget({ action: "/capture", params: { title: "" } }).success).toBe(false);
    expect(withShareTarget({ action: "/capture" }).success).toBe(false);
  });
});

describe("AssetsConfigSchema — site", () => {
  const siteConfig = { origin: "https://example.com", pages: ["/"], robots: { rules: [{ userAgent: "*" }] } };

  it("accepts a site block carrying a valid site config", () => {
    expect(parse({ site: { outDir: "public", config: siteConfig } }).success).toBe(true);
  });

  it("rejects a site block whose nested config is invalid", () => {
    expect(parse({ site: { outDir: "public", config: { ...siteConfig, origin: "https://example.com/" } } }).success).toBe(false);
  });

  it("rejects a site block with no outDir, since the two files are only meaningful at a known root", () => {
    expect(parse({ site: { config: siteConfig } }).success).toBe(false);
  });
});

describe("optional peer surfaces", () => {
  it("are met by the installed esbuild", async () => {
    const esbuild: EsbuildModule = await import("esbuild");
    expect(typeof esbuild.build).toBe("function");
  });

  it("are met by the installed esbuild's options, metafile and result", () => {
    const pinned: [
      EsbuildBuildOptions extends BuildOptions ? true : false,
      Metafile extends EsbuildMetafile ? true : false,
      BuildResult extends EsbuildBuildResult ? true : false,
    ] = [true, true, true];
    expect(pinned).toEqual([true, true, true]);
  });

  it("are met by the installed sharp's default export", async () => {
    const sharp: SharpRasterizer = (await import("sharp")).default;
    expect(typeof sharp).toBe("function");
  });

  it("are met by the installed harfbuzzjs", async () => {
    const harfbuzz: HarfbuzzModule<Blob, Face> = await import("harfbuzzjs");
    expect([harfbuzz.Blob, harfbuzz.Face, harfbuzz.Font, harfbuzz.Buffer, harfbuzz.shape].every((member) => typeof member === "function")).toBe(
      true,
    );
  });
});
