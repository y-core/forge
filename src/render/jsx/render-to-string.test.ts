import { describe, expect, it } from "bun:test";

import { OtpauthTotpUri, parseOtpauthTotpUri } from "../../html/otpauth";
import { createElement, Fragment } from "./element";
import { renderPage, renderToString } from "./render-to-string";
import type { ComponentFn, HTMLAttributes, JSX, JSXNode } from "./types";

describe("renderToString — primitives", () => {
  it("renders a string as escaped text", async () => {
    expect(String(await renderToString("hello"))).toBe("hello");
  });

  it("escapes HTML entities in text", async () => {
    expect(String(await renderToString("<b>A&B</b>"))).toBe("&lt;b&gt;A&amp;B&lt;/b&gt;");
  });

  it("escapes apostrophe in text", async () => {
    expect(String(await renderToString("it's"))).toBe("it&#39;s");
  });

  it("renders a number as a string", async () => {
    expect(String(await renderToString(42))).toBe("42");
  });

  it("renders null as empty string", async () => {
    expect(String(await renderToString(null))).toBe("");
  });

  it("renders undefined as empty string", async () => {
    expect(String(await renderToString(undefined))).toBe("");
  });

  it("renders false as empty string", async () => {
    expect(String(await renderToString(false))).toBe("");
  });

  it("renders true as empty string", async () => {
    expect(String(await renderToString(true))).toBe("");
  });

  it("renders an array of nodes", async () => {
    expect(String(await renderToString(["hello ", "world"]))).toBe("hello world");
  });

  it("renders a mixed array", async () => {
    expect(String(await renderToString(["count: ", 3, null, false, "!"]))).toBe("count: 3!");
  });
});

describe("renderToString — HTML elements", () => {
  it("renders a basic div", async () => {
    const node = createElement("div", { class: "foo" }, undefined);
    node.props.children = "Hello";
    expect(String(await renderToString(node))).toBe('<div class="foo">Hello</div>');
  });

  it("renders void elements without closing tag", async () => {
    expect(String(await renderToString(createElement("br", null)))).toBe("<br>");
    expect(String(await renderToString(createElement("input", { type: "text" })))).toBe('<input type="text">');
    expect(String(await renderToString(createElement("hr", null)))).toBe("<hr>");
    expect(String(await renderToString(createElement("img", { src: "/logo.png", alt: "logo" })))).toBe('<img src="/logo.png" alt="logo">');
    expect(String(await renderToString(createElement("meta", { charset: "utf-8" })))).toBe('<meta charset="utf-8">');
    expect(String(await renderToString(createElement("link", { rel: "stylesheet", href: "/main.css" })))).toBe(
      '<link rel="stylesheet" href="/main.css">',
    );
  });

  it("renders ins and del with their cite and datetime attributes", async () => {
    const insProps = {
      cite: "https://example.com/rev/2",
      datetime: "2026-10-02T12:00:00Z",
      children: "added",
    } satisfies JSX.IntrinsicElements["ins"];
    const delProps = { datetime: "2026-10-01", children: "removed" } satisfies JSX.IntrinsicElements["del"];
    expect(String(await renderToString(createElement("ins", insProps)))).toBe(
      '<ins cite="https://example.com/rev/2" datetime="2026-10-02T12:00:00Z">added</ins>',
    );
    expect(String(await renderToString(createElement("del", delProps)))).toBe('<del datetime="2026-10-01">removed</del>');
  });

  it("escapes attribute values", async () => {
    const node = createElement("a", { href: "/path?a=1&b=2", title: '"quoted"' });
    expect(String(await renderToString(node))).toBe('<a href="/path?a=1&amp;b=2" title="&quot;quoted&quot;"></a>');
  });

  it("omits null attribute values", async () => {
    const node = createElement("div", { class: null, id: "components" });
    node.props.children = "x";
    expect(String(await renderToString(node))).toBe('<div id="components">x</div>');
  });

  it("omits undefined attribute values", async () => {
    const node = createElement("div", { class: undefined, id: "components" });
    node.props.children = "x";
    expect(String(await renderToString(node))).toBe('<div id="components">x</div>');
  });

  it("omits false attribute values", async () => {
    const node = createElement("span", { hidden: false });
    node.props.children = "ok";
    expect(String(await renderToString(node))).toBe("<span>ok</span>");
  });

  it("emits boolean attributes as bare names when true", async () => {
    expect(String(await renderToString(createElement("input", { type: "checkbox", disabled: true, checked: true })))).toBe(
      '<input type="checkbox" disabled checked>',
    );
  });

  it("emits hidden=until-found with its value and any other truthy hidden bare", async () => {
    expect([
      String(await renderToString(createElement("div", { hidden: "until-found" }))),
      String(await renderToString(createElement("div", { hidden: true }))),
    ]).toEqual(['<div hidden="until-found"></div>', "<div hidden></div>"]);
  });

  it("omits a boolean attribute given 0", async () => {
    expect(String(await renderToString(createElement("button", { disabled: 0 })))).toBe("<button></button>");
  });

  it("emits boolean attributes only when truthy", async () => {
    expect(String(await renderToString(createElement("input", { type: "text", disabled: false, required: true })))).toBe(
      '<input type="text" required>',
    );
  });

  it("drops the style attribute (CSP forbids inline styles)", async () => {
    // @ts-expect-error -- `HTMLAttributes` has no `style`, so only an untyped props bag reaches the renderer with one
    const typed: HTMLAttributes = { style: "color: red" };
    expect(typed).toHaveProperty("style");
    const node = createElement("div", { style: { backgroundColor: "red", fontSize: 14 } });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe("<div></div>");
  });

  it("skips attributes with unsafe names (injection guard)", async () => {
    const node = createElement("div", { "x onmouseover=alert(1)": "y", id: "components" });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<div id="components"></div>');
  });

  it('emits enumerated draggable={true} as draggable="true"', async () => {
    const node = createElement("div", { draggable: true });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<div draggable="true"></div>');
  });

  it('emits enumerated draggable={false} as draggable="false"', async () => {
    const node = createElement("div", { draggable: false });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<div draggable="false"></div>');
  });

  for (const [name, whenTrue, whenFalse] of [
    ["translate", "yes", "no"],
    ["autocapitalize", "on", "off"],
  ] as const) {
    it(`spells a boolean ${name} as "${whenTrue}" and "${whenFalse}"`, async () => {
      const on = createElement("div", { [name]: true });
      on.props.children = "";
      const off = createElement("div", { [name]: false });
      off.props.children = "";

      expect([String(await renderToString(on)), String(await renderToString(off))]).toEqual([
        `<div ${name}="${whenTrue}"></div>`,
        `<div ${name}="${whenFalse}"></div>`,
      ]);
    });
  }

  it("passes an autocapitalize keyword through verbatim", async () => {
    const node = createElement("input", { autocapitalize: "words" });
    expect(String(await renderToString(node))).toBe('<input autocapitalize="words">');
  });

  it("renders nonce attribute", async () => {
    const node = createElement("script", { nonce: "abc123", src: "/main.js", type: "module" });
    expect(String(await renderToString(node))).toBe('<script nonce="abc123" src="/main.js" type="module"></script>');
  });

  it("renders data-* attributes", async () => {
    const node = createElement("div", { "data-ref": "my-el", "data-state": "open" });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<div data-ref="my-el" data-state="open"></div>');
  });

  it("skips the children prop as an attribute", async () => {
    const node = createElement("div", { children: "hello" });
    expect(String(await renderToString(node))).toBe("<div>hello</div>");
  });

  it("skips the key prop as an attribute", async () => {
    const node = createElement("li", { key: "item-1" });
    node.props.children = "item";
    expect(String(await renderToString(node))).toBe("<li>item</li>");
  });
});

describe("renderToString — aria-* boolean attributes", () => {
  it('emits aria-expanded={false} as aria-expanded="false"', async () => {
    const node = createElement("button", { "aria-expanded": false });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<button aria-expanded="false"></button>');
  });

  it('emits aria-expanded={true} as aria-expanded="true"', async () => {
    const node = createElement("button", { "aria-expanded": true });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<button aria-expanded="true"></button>');
  });

  it("still omits a non-aria data-* attribute set to false", async () => {
    const node = createElement("div", { "data-x": false, id: "keep" });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<div id="keep"></div>');
  });

  it("still omits a boolean HTML attribute set to false", async () => {
    const node = createElement("button", { disabled: false, id: "keep" });
    node.props.children = "";
    expect(String(await renderToString(node))).toBe('<button id="keep"></button>');
  });
});

describe("renderToString — SafeHtml child (markSafeHtml)", () => {
  it("renders a markSafeHtml child verbatim without escaping", async () => {
    const { markSafeHtml } = await import("../../html/html");
    const node = createElement("div", null);
    node.props.children = markSafeHtml("<b>bold</b> &amp; <i>italic</i>");
    expect(String(await renderToString(node))).toBe("<div><b>bold</b> &amp; <i>italic</i></div>");
  });

  it("renders a markSafeHtml node directly (no element wrapper)", async () => {
    const { markSafeHtml } = await import("../../html/html");
    const raw = markSafeHtml("<span>raw</span>");
    expect(String(await renderToString(raw))).toBe("<span>raw</span>");
  });

  it("renders markSafeHtml alongside plain string children in an array", async () => {
    const { markSafeHtml } = await import("../../html/html");
    const parts = ["prefix: ", markSafeHtml("<em>mid</em>"), " suffix"];
    expect(String(await renderToString(parts))).toBe("prefix: <em>mid</em> suffix");
  });

  it("renders an hx-on handler inside markSafeHtml markup verbatim, the trusted bypass", async () => {
    const { markSafeHtml } = await import("../../html/html");
    const node = createElement("div", { children: markSafeHtml('<button hx-on:click="go()">go</button>') });
    expect(String(await renderToString(node))).toBe('<div><button hx-on:click="go()">go</button></div>');
  });

  it("carries a serializeScriptJson child into a script element with no < left to close it", async () => {
    const { serializeScriptJson } = await import("../../html/html");
    const node = createElement("script", { type: "application/json" });
    node.props.children = serializeScriptJson({ bio: "</script><script>alert(1)</script>" });
    expect(String(await renderToString(node))).toBe(
      '<script type="application/json">{"bio":"\\u003c/script>\\u003cscript>alert(1)\\u003c/script>"}</script>',
    );
  });

  it("carries a styleText child into a style element with no < left to close it", async () => {
    const { styleText } = await import("../../html/html");
    const node = createElement("style", null);
    node.props.children = styleText("a{}</style><script>alert(1)</script>");
    expect(String(await renderToString(node))).toBe("<style>a{}\\3c /style>\\3c script>alert(1)\\3c /script></style>");
  });
});

describe("renderToString — nested elements", () => {
  it("renders nested elements", async () => {
    const inner = createElement("span", { class: "inner" });
    inner.props.children = "hello";
    const outer = createElement("div", { class: "outer" });
    outer.props.children = inner;
    expect(String(await renderToString(outer))).toBe('<div class="outer"><span class="inner">hello</span></div>');
  });

  it("renders children array", async () => {
    const li1 = createElement("li", null);
    li1.props.children = "a";
    const li2 = createElement("li", null);
    li2.props.children = "b";
    const ul = createElement("ul", null);
    ul.props.children = [li1, li2];
    expect(String(await renderToString(ul))).toBe("<ul><li>a</li><li>b</li></ul>");
  });
});

describe("renderToString — Fragment", () => {
  it("renders a Fragment without a wrapper element", async () => {
    const frag = createElement(Fragment, { children: ["hello ", "world"] });
    expect(String(await renderToString(frag))).toBe("hello world");
  });

  it("renders nested fragments", async () => {
    const inner = createElement(Fragment, { children: ["b", "c"] });
    const outer = createElement(Fragment, { children: ["a", inner] });
    expect(String(await renderToString(outer))).toBe("abc");
  });
});

describe("renderToString — function components", () => {
  it("renders a synchronous function component", async () => {
    function Greeting({ name }: { name: string }) {
      const node = createElement("p", null);
      node.props.children = `Hello, ${name}!`;
      return node;
    }

    expect(String(await renderToString(createElement(Greeting as unknown as ComponentFn, { name: "World" })))).toBe("<p>Hello, World!</p>");
  });

  it("renders an async function component", async () => {
    async function AsyncBox({ id }: { id: number }) {
      await Promise.resolve();
      const node = createElement("div", { "data-id": String(id) });
      node.props.children = String(id);
      return node;
    }

    expect(String(await renderToString(createElement(AsyncBox as unknown as ComponentFn, { id: 42 })))).toBe('<div data-id="42">42</div>');
  });

  it("awaits a component that returns a non-Promise thenable", async () => {
    function Deferred() {
      // eslint-disable-next-line unicorn/no-thenable -- the case proves a non-Promise thenable is awaited, so it must build one.
      return { then: (resolve: (value: unknown) => void) => resolve(createElement("b", { id: "t" })) };
    }

    expect(String(await renderToString(createElement(Deferred as unknown as ComponentFn, {})))).toBe('<b id="t"></b>');
  });

  it("awaits a non-Promise thenable that settles later and returns nothing from then, beneath an element and resolving to a component", async () => {
    function Leaf() {
      return createElement("i", { children: "leaf" });
    }
    function Deferred({ to }: { to: unknown }) {
      return {
        // eslint-disable-next-line unicorn/no-thenable -- the case proves a non-Promise thenable is awaited, so it must build one.
        then(resolve: (value: unknown) => void): void {
          queueMicrotask(() => resolve(to));
        },
      };
    }
    const deferred = (to: unknown): unknown => createElement(Deferred as unknown as ComponentFn, { to });

    const tree = createElement("p", {
      children: [deferred(createElement("b", { id: "t" })), deferred(createElement(Leaf as unknown as ComponentFn, {}))],
    });
    expect(String(await renderToString(tree))).toBe('<p><b id="t"></b><i>leaf</i></p>');
  });

  it("renders nested components", async () => {
    function Inner({ text }: { text: string }) {
      const s = createElement("span", null);
      s.props.children = text;
      return s;
    }

    function Outer({ text }: { text: string }) {
      const d = createElement("div", null);
      d.props.children = createElement(Inner as unknown as ComponentFn, { text });
      return d;
    }

    expect(String(await renderToString(createElement(Outer as unknown as ComponentFn, { text: "hi" })))).toBe("<div><span>hi</span></div>");
  });
});

describe("renderToString — html tagged template", () => {
  it("escapes interpolated strings", async () => {
    const { html } = await import("../../html/html");
    const result = html`<div>${"<script>"}</div>`;
    expect(String(result)).toBe("<div>&lt;script&gt;</div>");
  });

  it("allows raw HTML via markSafeHtml", async () => {
    const { html, markSafeHtml } = await import("../../html/html");
    const raw = "<span>raw</span>";
    const result = html`<div>${markSafeHtml(raw)}</div>`;
    expect(String(result)).toBe("<div><span>raw</span></div>");
  });

  it("composes doctype + rendered content via html tag", async () => {
    const { html } = await import("../../html/html");
    const node = createElement("title", null);
    node.props.children = "My Page";
    const rendered = await renderToString(node);
    const result = html`<!DOCTYPE html>${rendered}`;
    expect(String(result)).toBe("<!DOCTYPE html><title>My Page</title>");
  });
});

describe("renderToString — mixed sync/async arrays and components", () => {
  it("renders a mixed array of sync and async elements preserving order", async () => {
    async function AsyncSpan({ text }: { text: string }) {
      await Promise.resolve();
      const s = createElement("span", null);
      s.props.children = text;
      return s;
    }
    const syncNode = createElement("em", null);
    syncNode.props.children = "sync";
    const asyncNode = createElement(AsyncSpan as unknown as ComponentFn, { text: "async" });
    expect(String(await renderToString([syncNode, asyncNode]))).toBe("<em>sync</em><span>async</span>");
  });

  it("renders sync children under an async parent component", async () => {
    async function Wrapper({ children }: { children?: unknown }) {
      await Promise.resolve();
      const d = createElement("div", null);
      d.props.children = children;
      return d;
    }
    const inner = createElement("span", null);
    inner.props.children = "inner";
    const node = createElement(Wrapper as unknown as ComponentFn, { children: inner });
    expect(String(await renderToString(node))).toBe("<div><span>inner</span></div>");
  });

  it("renders an array of elements in order", async () => {
    const li1 = createElement("li", null);
    li1.props.children = "a";
    const li2 = createElement("li", null);
    li2.props.children = "b";
    const li3 = createElement("li", null);
    li3.props.children = "c";
    expect(String(await renderToString([li1, li2, li3]))).toBe("<li>a</li><li>b</li><li>c</li>");
  });
});

describe("renderToString — URL attribute sanitization", () => {
  it("neutralizes a javascript: href to '#'", async () => {
    const node = createElement("a", { href: "javascript:alert(1)", children: "click" });
    expect(String(await renderToString(node))).toBe('<a href="#">click</a>');
  });

  it("neutralizes a javascript: src to '#'", async () => {
    expect(String(await renderToString(createElement("img", { src: "javascript:alert(1)" })))).toBe('<img src="#">');
  });

  it("neutralizes a javascript: formaction to '#'", async () => {
    const node = createElement("button", { formaction: "javascript:alert(1)", children: "go" });
    expect(String(await renderToString(node))).toBe('<button formaction="#">go</button>');
  });

  it("neutralizes a javascript: URL under an attribute name in any casing", async () => {
    expect(String(await renderToString(createElement("button", { formAction: "javascript:alert(1)" })))).toBe('<button formAction="#"></button>');
    expect(String(await renderToString(createElement("a", { HREF: "javascript:alert(1)" })))).toBe('<a HREF="#"></a>');
  });

  it("leaves a safe relative href unchanged", async () => {
    const node = createElement("a", { href: "/safe/path?a=1&b=2", children: "x" });
    expect(String(await renderToString(node))).toBe('<a href="/safe/path?a=1&amp;b=2">x</a>');
  });

  it("leaves an https href unchanged", async () => {
    const node = createElement("a", { href: "https://example.com", children: "x" });
    expect(String(await renderToString(node))).toBe('<a href="https://example.com">x</a>');
  });

  it("does not sanitize non-URL attributes", async () => {
    const node = createElement("div", { id: "javascript:notaurl" });
    expect(String(await renderToString(node))).toBe('<div id="javascript:notaurl"></div>');
  });

  it("double-escapes `srcdoc` so a script payload reaches the frame as text", async () => {
    const node = createElement("iframe", { srcdoc: "<script>alert(1)</script>" });
    expect(String(await renderToString(node))).toBe('<iframe srcdoc="&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;"></iframe>');
  });

  it("leaves a benign `srcdoc` readable after the browser's one decoding pass", async () => {
    const node = createElement("iframe", { srcdoc: "<p>hi</p>" });
    expect(String(await renderToString(node))).toBe('<iframe srcdoc="&amp;lt;p&amp;gt;hi&amp;lt;/p&amp;gt;"></iframe>');
  });

  it("single-escapes a `SafeHtml` `srcdoc`, so trusted markup reaches the frame as a document", async () => {
    const { markSafeHtml } = await import("../../html/html");
    const node = createElement("iframe", { srcdoc: markSafeHtml("<p>hi</p>") });
    expect(String(await renderToString(node))).toBe('<iframe srcdoc="&lt;p&gt;hi&lt;/p&gt;"></iframe>');
  });

  it("neutralizes a javascript: `object` `data` to '#'", async () => {
    const node = createElement("object", { data: "javascript:alert(1)" });
    expect(String(await renderToString(node))).toBe('<object data="#"></object>');
  });

  it("leaves a safe `object` `data` URL unchanged", async () => {
    const node = createElement("object", { data: "/assets/doc.pdf" });
    expect(String(await renderToString(node))).toBe('<object data="/assets/doc.pdf"></object>');
  });

  it("neutralizes xlink:href with javascript: scheme to '#'", async () => {
    const node = createElement("a", { "xlink:href": "javascript:alert(1)", children: "icon" });
    expect(String(await renderToString(node))).toBe('<a xlink:href="#">icon</a>');
  });

  it("passes a benign xlink:href fragment reference unchanged", async () => {
    const node = createElement("a", { "xlink:href": "#icon", children: "x" });
    expect(String(await renderToString(node))).toBe('<a xlink:href="#icon">x</a>');
  });

  it("neutralizes xml:base with javascript: scheme to '#'", async () => {
    const node = createElement("image", { "xml:base": "javascript:void(0)" });
    expect(String(await renderToString(node))).toBe('<image xml:base="#"></image>');
  });

  it("passes a safe xml:base URL unchanged", async () => {
    const node = createElement("image", { "xml:base": "https://cdn.example.com" });
    expect(String(await renderToString(node))).toBe('<image xml:base="https://cdn.example.com"></image>');
  });

  it("drops a javascript: hx-get rather than collapsing it to '#'", async () => {
    const node = createElement("div", { "hx-get": "javascript:alert(1)" });
    expect(String(await renderToString(node))).toBe("<div></div>");
  });

  it("drops an htmx request attribute whose scheme hides behind braces, and keeps a URL that carries them", async () => {
    for (const value of ["{js:alert(1)}", "j{}s:alert(1)", "{ javascript:alert(1)"]) {
      expect([value, String(await renderToString(createElement("div", { "hx-get:inherited": value })))]).toEqual([value, "<div></div>"]);
    }
    expect(String(await renderToString(createElement("div", { "hx-get": "/items/{id}" })))).toBe('<div hx-get="/items/{id}"></div>');
  });

  it("drops an hx-confirm whose value begins js: or javascript:, in any prefix, modifier suffix, casing or surrounding space", async () => {
    for (const [name, value] of [
      ["hx-confirm", "js:fetch('/admin/purge',{method:'POST'})"],
      ["hx-confirm", "  JavaScript:alert(1)"],
      ["data-hx-confirm", "JS:alert(1)"],
      ["hx-confirm:inherited", "javascript:alert(1)"],
      ["hx-confirm-inherited", "js:alert(1)"],
      ["data-hx-confirm_inherited", "javascript:alert(1)"],
      ["hx-confirm", "{js:alert(1)}"],
      ["hx-confirm:inherited", "j{}s:alert(1)"],
      ["hx-confirm", "{ javascript:alert(1)"],
    ] as const) {
      const out = String(await renderToString(createElement("button", { [name]: value, children: "Delete" })));
      expect([name, value, out]).toEqual([name, value, "<button>Delete</button>"]);
    }
  });

  it("drops an hx-boost or hx-config whose config carries a value htmx runs as script, however htmx's config syntax spells it", async () => {
    for (const [name, value] of [
      ["hx-boost", 'confirm:"js:alert(1)"'],
      ["hx-boost:inherited", "swap:outerHTML confirm:'javascript:alert(1)'"],
      ["data-hx-boost", "confirm:js:alert(1)"],
      ["hx-boost", '{"confirm":"\\u006as:alert(1)"}'],
      ["hx-boost", 'request.action:"js:alert(1)"'],
      ["hx-boost", 'confirm:"j{}s:alert(1)"'],
      ["hx-config", 'action:"js:alert(1)"'],
      ["data-hx-config:inherited", '{"action":"javascript:alert(1)"}'],
      ["hx-boost-inherited", 'confirm:"js:alert(1)"'],
      ["hx-config_inherited", 'action:"js:alert(1)"'],
    ] as const) {
      const out = String(await renderToString(createElement("nav", { [name]: value, children: "x" })));
      expect([name, value, out]).toEqual([name, value, "<nav>x</nav>"]);
    }
  });

  it("drops an hx-config whose js: value stands in htmx's angle-bracket form", async () => {
    expect(String(await renderToString(createElement("div", { "hx-config": "confirm:<js:alert(1)/>" })))).toBe("<div></div>");
  });

  it("keeps an hx-boost whose config carries no script", async () => {
    const node = createElement("nav", { "hx-boost:inherited": 'true swap:outerHTML confirm:"Leave js: notes?"', children: "x" });
    expect(String(await renderToString(node))).toBe('<nav hx-boost:inherited="true swap:outerHTML confirm:&quot;Leave js: notes?&quot;">x</nav>');
  });

  it("keeps an hx-config whose config carries no script", async () => {
    const node = createElement("form", { "hx-config": "timeout:5000 credentials:include", children: "x" });
    expect(String(await renderToString(node))).toBe('<form hx-config="timeout:5000 credentials:include">x</form>');
  });

  it("keeps an hx-confirm that only mentions a scheme after its start", async () => {
    const node = createElement("button", { "hx-confirm": "Delete js:notes?", children: "Delete" });
    expect(String(await renderToString(node))).toBe('<button hx-confirm="Delete js:notes?">Delete</button>');
  });

  it("sanitizes href but not hx-push-url when both carry the same value", async () => {
    const node = createElement("a", { href: "javascript:alert(1)", "hx-push-url": "javascript:alert(1)", children: "x" });
    expect(String(await renderToString(node))).toBe('<a href="#" hx-push-url="javascript:alert(1)">x</a>');
  });

  it("drops every hx-on spelling htmx compiles, in any casing", async () => {
    const names = [
      "hx-on:click",
      "hx-on-click",
      "hx-on::load",
      "hx-on_click",
      "hx-on",
      "hx-on--before-request",
      "hx-on:htmx:before-request",
      "data-hx-on:click",
      "data-hx-on-click",
      "HX-ON:CLICK",
      "Data-Hx-On:Click",
    ];
    for (const name of names) {
      const out = String(await renderToString(createElement("button", { [name]: "alert(1)", children: "go" })));
      expect([name, out]).toEqual([name, "<button>go</button>"]);
    }
  });

  it("drops an hx-on attribute whose value is SafeHtml, since the name alone decides", async () => {
    const { markSafeHtml } = await import("../../html/html");
    const node = createElement("button", { "hx-on:click": markSafeHtml("alert(1)"), children: "go" });
    expect(String(await renderToString(node))).toBe("<button>go</button>");
  });

  it("drops bare and hx-on handlers from one spread props bag and keeps the request attribute", async () => {
    const props = {
      onclick: "a()",
      ONLOAD: "b()",
      "hx-on:click": "alert(1)",
      "hx-on--before-request": "alert(2)",
      "hx-get": "/items",
      children: "t",
    };
    expect(String(await renderToString(createElement("div", props)))).toBe('<div hx-get="/items">t</div>');
  });

  it("still renders hx-vals, hx-headers and hx-trigger beside a dropped hx-on", async () => {
    const node = createElement("button", {
      "hx-on:click": "alert(1)",
      "hx-vals": '{"a":1}',
      "hx-headers": '{"X-A":"1"}',
      "hx-trigger": "click[ctrlKey]",
      children: "go",
    });
    expect(String(await renderToString(node))).toBe(
      '<button hx-vals="{&quot;a&quot;:1}" hx-headers="{&quot;X-A&quot;:&quot;1&quot;}" hx-trigger="click[ctrlKey]">go</button>',
    );
  });

  it("drops a bare onclick attribute", async () => {
    const node = createElement("button", { onclick: "alert(1)", children: "go" });
    expect(String(await renderToString(node))).toBe("<button>go</button>");
  });

  it("drops a bare onerror attribute", async () => {
    expect(String(await renderToString(createElement("img", { src: "/x.png", onerror: "alert(1)" })))).toBe('<img src="/x.png">');
  });

  it("drops a mixed-case ONCLICK spread key", async () => {
    const node = createElement("button", { ONCLICK: "alert(1)", children: "go" });
    expect(String(await renderToString(node))).toBe("<button>go</button>");
  });

  it("drops a mixed-case STYLE spread key, as it drops the lowercase one", async () => {
    const node = createElement("div", { STYLE: "background:url(javascript:alert(1))", children: "x" });
    expect(String(await renderToString(node))).toBe("<div>x</div>");
  });

  it("keeps an attribute that merely begins with the letters of a handler name", async () => {
    const node = createElement("div", { "data-online": "yes", children: "x" });
    expect(String(await renderToString(node))).toBe('<div data-online="yes">x</div>');
  });

  it("keeps a data- attribute whose remainder begins on", async () => {
    const node = createElement("div", { "data-onclick": "x", children: "x" });
    expect(String(await renderToString(node))).toBe('<div data-onclick="x">x</div>');
  });
});

const TOTP_URI = "otpauth://totp/Forge:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Forge&algorithm=SHA1&digits=6&period=30";

const totpHref = TOTP_URI.replaceAll("&", "&amp;");

function vettedTotpUri(): OtpauthTotpUri {
  const parsed = parseOtpauthTotpUri(TOTP_URI);
  if (parsed === null) throw new Error("the fixture URI is not of the factor's shape");
  return parsed;
}

describe("renderToString — a vetted otpauth URI", () => {
  it("is emitted verbatim, entity-escaped, as an <a href>", async () => {
    const node = createElement("a", { href: vettedTotpUri(), children: "Open" });
    expect(String(await renderToString(node))).toBe(`<a href="${totpHref}">Open</a>`);
  });

  it("collapses to '#' as the same URI in a plain string href", async () => {
    const node = createElement("a", { href: TOTP_URI, children: "Open" });
    expect(String(await renderToString(node))).toBe('<a href="#">Open</a>');
  });

  it.each([
    { tag: "area", attr: "href", expected: '<area href="#">' },
    { tag: "link", attr: "href", expected: '<link href="#">' },
    { tag: "base", attr: "href", expected: '<base href="#">' },
    { tag: "img", attr: "src", expected: '<img src="#">' },
    { tag: "iframe", attr: "src", expected: '<iframe src="#"></iframe>' },
    { tag: "form", attr: "action", expected: '<form action="#"></form>' },
    { tag: "button", attr: "formaction", expected: '<button formaction="#"></button>' },
    { tag: "a", attr: "xlink:href", expected: '<a xlink:href="#"></a>' },
  ])("collapses to '#' on <$tag $attr>, which is not a link's destination", async ({ tag, attr, expected }) => {
    expect(String(await renderToString(createElement(tag, { [attr]: vettedTotpUri() })))).toBe(expected);
  });

  it("collapses to '#' as an <animate> value written into an href", async () => {
    const node = createElement("animate", { attributeName: "href", to: vettedTotpUri() });
    expect(String(await renderToString(node))).toBe('<animate attributeName="href" to="#"></animate>');
  });

  it("refuses to render an object copied off its prototype rather than built by the parser", async () => {
    const forged = Object.create(OtpauthTotpUri.prototype) as OtpauthTotpUri;
    await expect(renderToString(createElement("a", { href: forged, children: "Open" }))).rejects.toThrow(TypeError);
  });
});

describe("renderToString — htmx request attributes carrying a script URL", () => {
  const verbs = ["get", "post", "put", "patch", "delete", "action", "query"];
  const spellings = (verb: string) => [
    `hx-${verb}`,
    `HX-${verb.toUpperCase()}`,
    `data-hx-${verb}`,
    `Data-Hx-${verb}`,
    `hx-${verb}:inherited`,
    `data-hx-${verb}:inherited:append`,
  ];
  const scriptValues = [
    "javascript:alert(1)",
    "js:alert(1)",
    "JaVaScRiPt:alert(1)",
    "JS:alert(1)",
    "   javascript:alert(1)",
    "\tjs:alert(1)",
    "\u0000javascript:alert(1)",
    "java\tscript:alert(1)",
    "j\ns:alert(1)",
    "\u0085js:alert(1)",
  ];

  it("drops every request verb, in every spelling, whose value is a script URL", async () => {
    for (const verb of verbs) {
      for (const name of spellings(verb)) {
        for (const value of scriptValues) {
          const out = String(await renderToString(createElement("button", { [name]: value, children: "go" })));
          expect([name, value, out]).toEqual([name, value, "<button>go</button>"]);
        }
      }
    }
  });

  it("renders a safe value on every request verb unchanged", async () => {
    const cases = [
      { value: "/items?id=1", expected: "/items?id=1" },
      { value: "https://api.example.com/items", expected: "https://api.example.com/items" },
      { value: "/items?a=1&b=2", expected: "/items?a=1&amp;b=2" },
      { value: "js/app", expected: "js/app" },
      { value: "/javascript:x", expected: "/javascript:x" },
      { value: "", expected: "" },
    ];
    for (const verb of verbs) {
      for (const name of spellings(verb)) {
        for (const { value, expected } of cases) {
          const out = String(await renderToString(createElement("button", { [name]: value, children: "go" })));
          expect([name, out]).toEqual([name, `<button ${name}="${expected}">go</button>`]);
        }
      }
    }
  });

  it("keeps the rest of the element when only the request verb is dropped", async () => {
    const node = createElement("button", { type: "button", "hx-post": "javascript:alert(1)", "hx-target": "#out", children: "go" });
    expect(String(await renderToString(node))).toBe('<button type="button" hx-target="#out">go</button>');
  });

  it("renders an entity-spelled script URL escaped, so it reaches htmx as literal text", async () => {
    const node = createElement("button", { "hx-get": "&#106;s:alert(1)", children: "go" });
    expect(String(await renderToString(node))).toBe('<button hx-get="&amp;#106;s:alert(1)">go</button>');
  });

  it("renders hx-push-url and hx-replace-url carrying javascript: unchanged", async () => {
    for (const name of ["hx-push-url", "hx-replace-url", "data-hx-push-url", "hx-replace-url:inherited"]) {
      const out = String(await renderToString(createElement("a", { [name]: "javascript:alert(1)", children: "x" })));
      expect([name, out]).toEqual([name, `<a ${name}="javascript:alert(1)">x</a>`]);
    }
  });

  it("drops the javascript: hx-get from a spread bag that also carries handlers", async () => {
    const props = {
      onclick: "a()",
      ONLOAD: "b()",
      "hx-on:click": "alert(1)",
      "hx-on--before-request": "alert(2)",
      "hx-get": "javascript:alert(3)",
      children: "t",
    };
    expect(String(await renderToString(createElement("div", props)))).toBe("<div>t</div>");
  });
});

describe("renderToString — SVG animation of a URL attribute", () => {
  it("neutralizes a script URL in to, from and each values entry when the animation targets href", async () => {
    const cases = [
      { node: createElement("set", { attributeName: "href", to: "javascript:alert(1)" }), expected: '<set attributeName="href" to="#"></set>' },
      {
        node: createElement("animate", { attributeName: "href", from: "javascript:alert(1)", to: "/next" }),
        expected: '<animate attributeName="href" from="#" to="/next"></animate>',
      },
      {
        node: createElement("animate", { attributeName: "xlink:href", values: "/a;javascript:alert(1);https://example.com/b" }),
        expected: '<animate attributeName="xlink:href" values="/a;#;https://example.com/b"></animate>',
      },
      { node: createElement("SET", { attributeName: "HREF", to: " JaVaScRiPt:alert(1)" }), expected: '<SET attributeName="HREF" to="#"></SET>' },
      {
        node: createElement("Animate", { attributename: "XLink:Href", values: "data:text/html,x;java\tscript:x" }),
        expected: '<Animate attributename="XLink:Href" values="#;#"></Animate>',
      },
      {
        node: createElement("animate", { to: "javascript:alert(1)", attributeName: "href" }),
        expected: '<animate to="#" attributeName="href"></animate>',
      },
    ];
    for (const { node, expected } of cases) {
      expect(String(await renderToString(node))).toBe(expected);
    }
  });

  it("renders safe values on an href animation unchanged", async () => {
    const node = createElement("animate", {
      attributeName: "href",
      from: "#a",
      to: "https://example.com/b",
      values: "/a; /b;mailto:x@example.com",
    });
    expect(String(await renderToString(node))).toBe(
      '<animate attributeName="href" from="#a" to="https://example.com/b" values="/a; /b;mailto:x@example.com"></animate>',
    );
  });

  it("leaves to, from and values untouched when the animation targets a non-URL attribute", async () => {
    const node = createElement("animate", { attributeName: "fill", from: "javascript:x", to: "red", values: "javascript:x;blue" });
    expect(String(await renderToString(node))).toBe(
      '<animate attributeName="fill" from="javascript:x" to="red" values="javascript:x;blue"></animate>',
    );
  });

  it("reads attributeName as it renders, so a non-string or a skipped case-variant cannot hide an href target", async () => {
    const cases = [
      { node: createElement("set", { attributeName: ["href"], to: "javascript:alert(1)" }), expected: '<set attributeName="href" to="#"></set>' },
      ...[undefined, null, false].map((skipped) => ({
        node: createElement("animate", { attributename: skipped, attributeName: "href", to: "javascript:alert(1)", values: "javascript:a;/b" }),
        expected: '<animate attributeName="href" to="#" values="#;/b"></animate>',
      })),
      {
        node: createElement("set", { attributeName: "fill", ATTRIBUTENAME: "href", to: "javascript:alert(1)" }),
        expected: '<set attributeName="fill" ATTRIBUTENAME="href" to="#"></set>',
      },
    ];
    for (const { node, expected } of cases) {
      expect(String(await renderToString(node))).toBe(expected);
    }
  });

  it("trims attributeName as the browser does, so padding cannot hide an href target", async () => {
    const html = String(await renderToString(createElement("set", { attributeName: " href ", to: "javascript:alert(1)" })));
    expect(html).toBe('<set attributeName=" href " to="#"></set>');
  });

  it("sanitizes the values of an animation with no rendered attributeName", async () => {
    const node = createElement("set", { attributeName: null, to: "javascript:alert(1)" });
    expect(String(await renderToString(node))).toBe('<set to="#"></set>');
  });
});

describe("renderPage", () => {
  it("returns a full-page Response with a leading doctype and html content-type", async () => {
    const res = await renderPage(createElement("main", { children: "hi" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe("<!DOCTYPE html><main>hi</main>");
  });

  it("applies a custom status and headers", async () => {
    const res = await renderPage(createElement("p", { children: "gone" }), { status: 410, headers: { "cache-control": "no-store" } });
    expect(res.status).toBe(410);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("writes exactly one doctype", async () => {
    const res = await renderPage(createElement("main", { children: "hi" }));
    expect((await res.text()).match(/<!DOCTYPE html>/gi)).toHaveLength(1);
  });

  it("throws on a content-type header, since the HTML type is fixed", async () => {
    await expect(renderPage(createElement("p", {}), { headers: { "Content-Type": "text/plain" } })).rejects.toThrow(/content-type is fixed/);
  });
});

describe("renderToString — forged elements", () => {
  it("escapes the string an object child answers from toString", async () => {
    const child = { toString: () => "<img src=x onerror=alert(1)>" };
    expect(String(await renderToString(createElement("p", { children: child as never })))).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
  });

  it("renders a forged element as escaped text, not markup", async () => {
    const forged = { type: "img src=x onerror=alert(1)", props: {}, $jsx: true };
    expect(String(await renderToString(forged))).toBe("[object Object]");
  });
});

describe("renderToString — tag name validation", () => {
  it("throws on a genuine element whose tag is not a tag name", async () => {
    await expect(renderToString(createElement("img src=x onerror=alert(1)", {}))).rejects.toThrow(
      'Invalid JSX tag name: "img src=x onerror=alert(1)"',
    );
  });

  it("closes no void element, whatever its casing", async () => {
    expect(String(await renderToString(createElement("BR", null)))).toBe("<BR>");
  });

  it("renders a camelCase SVG filter primitive", async () => {
    expect(String(await renderToString(createElement("feGaussianBlur", { stdDeviation: "2" })))).toBe(
      '<feGaussianBlur stdDeviation="2"></feGaussianBlur>',
    );
  });
});

describe("the newline the HTML parser drops after a start tag", () => {
  for (const tag of ["textarea", "pre", "listing", "TEXTAREA"]) {
    it(`writes a second newline in <${tag}> when its content begins with one, so the first survives`, async () => {
      const render = async (children: JSXNode) => String(await renderToString(createElement(tag, { children })));
      expect([
        await render("\n\nfoo"),
        await render("\r\nfoo"),
        await render(["", "\nfoo"]),
        await render(createElement(async () => "\nfoo", {})),
        await render("foo\n"),
        await render(""),
      ]).toEqual([
        `<${tag}>\n\n\nfoo</${tag}>`,
        `<${tag}>\n\r\nfoo</${tag}>`,
        `<${tag}>\n\nfoo</${tag}>`,
        `<${tag}>\n\nfoo</${tag}>`,
        `<${tag}>foo\n</${tag}>`,
        `<${tag}></${tag}>`,
      ]);
    });
  }

  it("leaves a leading newline in any other element as it is", async () => {
    expect(String(await renderToString(createElement("div", { children: "\nfoo" })))).toBe("<div>\nfoo</div>");
  });
});

describe("the textarea attribute types", () => {
  it("type no value, which a textarea carries as its children", async () => {
    const typesValue: "value" extends keyof JSX.IntrinsicElements["textarea"] ? true : false = false;
    expect(typesValue).toBe(false);
    expect(String(await renderToString(createElement("textarea", { name: "bio", children: "Hello" })))).toBe(
      '<textarea name="bio">Hello</textarea>',
    );
  });
});

describe("renderToString — attribute fast path", () => {
  it("drops every data-hx-on spelling as a handler", async () => {
    const props = { "data-hx-on::after-request": "alert(1)", "DATA-HX-ON--AFTER-REQUEST": "alert(1)", "data-hx-on:htmx:after-request": "alert(1)" };
    expect(String(await renderToString(createElement("button", { ...props, children: "go" })))).toBe("<button>go</button>");
  });

  it("drops a js: request URL on a data-hx request attribute with modifiers", async () => {
    expect(String(await renderToString(createElement("b", { "DATA-HX-GET:INHERITED": "js:alert(1)", children: "t" })))).toBe("<b>t</b>");
    expect(String(await renderToString(createElement("b", { "data-hx-post_append": "js:alert(1)", children: "t" })))).toBe("<b>t</b>");
  });

  it("renders verbatim a name htmx does not read", async () => {
    for (const name of ["data-data-hx-on:click", "xhx-on:click", "hx_on:click", "data-data-hx-get"]) {
      expect(String(await renderToString(createElement("b", { [name]: "js:alert(1)", children: "t" })))).toBe(`<b ${name}="js:alert(1)">t</b>`);
    }
  });

  it("renders own props only", async () => {
    const props = Object.assign(Object.create({ title: "inh" }) as Record<string, unknown>, { id: "own" });
    expect(String(await renderToString(createElement("i", props)))).toBe('<i id="own"></i>');
  });

  it("renders null-prototype props", async () => {
    const props = Object.assign(Object.create(null) as Record<string, unknown>, { id: "np", children: "c" });
    expect(String(await renderToString(createElement("i", props)))).toBe('<i id="np">c</i>');
  });

  it("renders a sparse children array with its holes empty, sync and async", async () => {
    const Later: ComponentFn = async () => "a";
    // eslint-disable-next-line no-sparse-arrays -- the hole is the case under test
    expect(String(await renderToString(["a", , "b"]))).toBe("ab");
    // eslint-disable-next-line no-sparse-arrays -- the hole is the case under test
    expect(String(await renderToString([createElement(Later, null), , "b"]))).toBe("ab");
  });

  it("renders async members between sync ones in order", async () => {
    const Later =
      (text: string): ComponentFn =>
      async () =>
        text;
    const nodes = ["a", createElement(Later("b"), null), "c", createElement(Later("d"), null), "e"];
    expect(String(await renderToString(nodes))).toBe("abcde");
  });

  it("calls every component in an array before an earlier async sibling settles", async () => {
    const log: string[] = [];
    const Slow: ComponentFn = async () => {
      log.push("async");
      await Promise.resolve();
      return "s";
    };
    const Quick: ComponentFn = () => {
      log.push("sync");
      return "q";
    };
    const rendered = renderToString([createElement(Slow, null), createElement(Quick, null)]);
    expect(log).toEqual(["async", "sync"]);
    expect(String(await rendered)).toBe("sq");
  });
});

describe("renderToString — a sync throw beside an async sibling", () => {
  it("rejects with the sync error and leaves the sibling's rejection handled", async () => {
    const unhandled: unknown[] = [];
    let recording = true;
    process.on("unhandledRejection", (reason) => {
      if (recording) unhandled.push(reason);
    });
    try {
      const Rejects: ComponentFn = async () => {
        await Promise.resolve();
        throw new Error("late");
      };
      const Throws: ComponentFn = () => {
        throw new Error("now");
      };
      await expect(renderToString([createElement(Rejects, null), "b", createElement(Throws, null)])).rejects.toThrow("now");
      await new Promise((done) => setTimeout(done, 5));
      expect(unhandled).toEqual([]);
    } finally {
      recording = false;
    }
  });
});
