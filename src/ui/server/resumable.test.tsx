/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../testing/render";
import { Resumable } from "./resumable";

describe("Resumable", () => {
  it("renders a div carrying data-scope set to the name", async () => {
    const out = await render(<Resumable name='show-filter'>x</Resumable>);
    expect(out).toBe('<div data-scope="show-filter">x</div>');
  });

  it("serializes state to data-island-state as JSON that decodes back to it", async () => {
    const state = { query: "a", n: 2 };
    const out = await render(
      <Resumable name='s' state={state}>
        y
      </Resumable>,
    );
    expect(out).toBe('<div data-scope="s" data-island-state="{&quot;query&quot;:&quot;a&quot;,&quot;n&quot;:2}">y</div>');

    const encoded = /data-island-state="([^"]*)"/.exec(out)?.[1] ?? "";
    expect(JSON.parse(encoded.replaceAll("&quot;", '"'))).toEqual(state);
  });

  it("omits id and data-ref entirely when neither is passed", async () => {
    const out = await render(<Resumable name='s'>z</Resumable>);
    expect(out).toBe('<div data-scope="s">z</div>');
  });

  it("emits the id attribute when passed", async () => {
    const out = await render(
      <Resumable name='s' id='root'>
        z
      </Resumable>,
    );
    expect(out).toBe('<div data-scope="s" id="root">z</div>');
  });

  it("emits ref as data-ref, after data-island-state and before class", async () => {
    const out = await render(
      <Resumable name='s' state={{ q: "" }} ref='surface' class='p-4'>
        z
      </Resumable>,
    );
    expect(out).toBe('<div data-scope="s" data-island-state="{&quot;q&quot;:&quot;&quot;}" data-ref="surface" class="p-4">z</div>');
  });

  it("emits the class attribute on the scope root when passed", async () => {
    const out = await render(
      <Resumable name='s' class='w-64 shrink-0'>
        z
      </Resumable>,
    );
    expect(out).toBe('<div data-scope="s" class="w-64 shrink-0">z</div>');
  });
});
