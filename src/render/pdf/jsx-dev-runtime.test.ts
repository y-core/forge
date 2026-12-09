import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { spawn } from "bun";

const root = realpathSync(resolve(import.meta.dir, "../../.."));
const appDir = realpathSync(mkdtempSync(join(tmpdir(), "forge-pdf-jsxdev-")));
mkdirSync(join(appDir, "node_modules/@y-core"), { recursive: true });
symlinkSync(root, join(appDir, "node_modules/@y-core/forge"));
writeFileSync(
  join(appDir, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { jsx: "react-jsxdev", jsxImportSource: "@y-core/forge/render/pdf" } }),
);
writeFileSync(
  join(appDir, "app.tsx"),
  [
    'import { createPdfRenderer, Stack, Text } from "@y-core/forge/render/pdf";',
    'const rendered = await createPdfRenderer().render({ title: "Dev", content: <><Stack><Text>Dev transform</Text></Stack></> });',
    'console.log(rendered.ok ? "rendered" : rendered.error.kind);',
  ].join("\n"),
);

afterAll(() => rmSync(appDir, { recursive: true, force: true }));

describe("the PDF pragma under the development JSX transform", () => {
  test("an app on react-jsxdev renders a document written in PDF components, fragment included", async () => {
    const run = spawn([process.execPath, "app.tsx"], { cwd: appDir, stdout: "pipe", stderr: "pipe" });
    const [code, out, error] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()]);
    expect({ code, out: out.trim(), error }).toEqual({ code: 0, out: "rendered", error: "" });
  });
});
