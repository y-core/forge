/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { attrOf, elementsOf } from "../web.fixture";
import { AuthFilterLinks } from "./filter-links";

const LINKS = [
  { key: "all", label: "All", href: "/users" },
  { key: "admins", label: "Administrators", href: "/users?filter=admins" },
];

describe("AuthFilterLinks", () => {
  it.each([
    { current: "admins", marks: ["", "page"] },
    { current: null, marks: ["", ""] },
  ])("marks $current as the current link in a named navigation", async ({ current, marks }) => {
    const html = await render(<AuthFilterLinks label='Show' links={LINKS} current={current} dataRef='user-filter' />);
    expect({
      name: attrOf(html, 'data-ref="user-filters"', "aria-label"),
      marks: elementsOf(html, "a", 'data-ref="user-filter"').map((link) => attrOf(link, 'data-ref="user-filter"', "aria-current")),
    }).toEqual({ name: "Show", marks });
  });
});
