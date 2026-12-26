/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { attrOf, attrsOf, elementsOf, textOf } from "../web.fixture";
import { AuthConfirm } from "./confirm";

const confirm = (refusedBy?: string, fields?: Readonly<Record<string, string>>) =>
  render(
    <AuthConfirm
      id='wipe'
      name='wipe'
      title='Wipe it'
      description='This cannot be undone.'
      submit='Wipe'
      action='/wipe'
      csrfToken='csrf-1'
      fields={fields}
      refusedBy={refusedBy}
    />,
  );

describe("AuthConfirm", () => {
  it("opens its own dialog from a button that submits nothing, and posts from inside it alone", async () => {
    const html = await confirm();
    const dialog = elementsOf(html, "dialog", 'id="wipe"')[0] ?? "";
    const opener = attrsOf(html, 'data-ref="wipe-open"');
    const form = elementsOf(dialog, "form", 'action="/wipe"')[0] ?? "";
    expect({
      opener: [opener["type"], opener["command"], opener["commandfor"], opener["disabled"]],
      named: textOf(dialog, "h2", 'id="wipe-title"'),
      described: attrOf(dialog, 'id="wipe"', "aria-describedby"),
      token: attrOf(form, 'name="_csrf"', "value"),
      submit: attrOf(form, 'data-ref="wipe-submit"', "type"),
      forms: elementsOf(html, "form", 'action="/wipe"').length,
    }).toEqual({
      opener: ["button", "show-modal", "wipe", undefined],
      named: "Wipe it",
      described: "wipe-description",
      token: "csrf-1",
      submit: "submit",
      forms: 1,
    });
  });

  it("posts the fields it is given beside the token, inside the dialog's form alone", async () => {
    const html = await confirm(undefined, { status: "gone" });
    const form = elementsOf(html, "form", 'action="/wipe"')[0] ?? "";
    expect([attrsOf(form, 'name="status"')["type"], attrOf(form, 'name="status"', "value"), attrsOf(html, 'name="status"')["value"]]).toEqual([
      "hidden",
      "gone",
      "gone",
    ]);
  });

  it("draws a disabled button described by the reason, and no dialog, where the write is refused", async () => {
    const html = await confirm("why");
    const opener = attrsOf(html, 'data-ref="wipe-open"');
    expect([opener["disabled"], opener["aria-describedby"], elementsOf(html, "dialog", 'id="wipe"')]).toEqual(["", "why", []]);
  });
});
