import { describe, expect, it } from "bun:test";

import { CSRF_FIELD_DEFAULT } from "../../form/constants";
import { csrfFieldCtx } from "../../form/csrf-context";
import { createTestContext } from "../../testing/context";
import { readAttribute, readAttributes, readClasses, findTag } from "../../testing/markup";
import { render } from "../../testing/render";
import { Form } from "./form";

const CSRF_FIELD = 'data-slot="form-csrf"';

const bodyOf = (html: string): string => /<form[^>]*>(.*)<\/form>/s.exec(html)?.[1] ?? "";

describe("Form component", () => {
  it("renders the whole protected form exactly, the header JSON and the hidden field both escaped", async () => {
    expect(
      await render(
        <Form csrfToken='abc123'>
          <input name='x' />
        </Form>,
      ),
    ).toBe(
      '<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}">' +
        '<input data-slot="form-csrf" type="hidden" name="_csrf" value="abc123"><input name="x"></form>',
    );
  });

  it("defaults to post, which is the method its CSRF protection assumes", async () => {
    expect(readAttributes(await render(<Form />))).toEqual({ "data-slot": "form", method: "post" });
  });

  it("renders the children it was given and nothing around them", async () => {
    expect(
      bodyOf(
        await render(
          <Form>
            <input name='message' id='msg' />
          </Form>,
        ),
      ),
    ).toBe('<input name="message" id="msg">');
  });

  it("forwards an id and the htmx attributes a caller drives the submit with", async () => {
    expect(readAttributes(await render(<Form id='contact-form' hx-post='/api/contact' hx-target='#result' />))).toEqual({
      "data-slot": "form",
      method: "post",
      id: "contact-form",
      "hx-post": "/api/contact",
      "hx-target": "#result",
    });
  });

  it("merges the CSRF header into an hx-headers object the caller already wrote", async () => {
    expect(readAttribute(await render(<Form csrfToken='abc123' hx-headers='{"X-Custom":"val"}' />), "hx-headers")).toBe(
      "{&quot;X-Custom&quot;:&quot;val&quot;,&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}",
    );
  });

  it("keeps a non-string header entry, which htmx serializes just as it does a string", async () => {
    expect(readAttribute(await render(<Form csrfToken='abc123' hx-headers='{"X-Retry":3,"X-Live":true}' />), "hx-headers")).toBe(
      "{&quot;X-Retry&quot;:3,&quot;X-Live&quot;:true,&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}",
    );
  });

  it("throws rather than dropping the CSRF token into an hx-headers value it cannot merge into", () => {
    expect(() => Form({ csrfToken: "abc123", "hx-headers": "js:window.headers", children: null })).toThrow(/cannot merge its csrfToken/);
  });

  it("still passes a non-JSON hx-headers string through, injecting no field, when there is no token to lose", async () => {
    const html = await render(
      <Form hx-headers='js:window.headers'>
        <input name='x' />
      </Form>,
    );

    expect(readAttribute(html, "hx-headers")).toBe("js:window.headers");
    expect(bodyOf(html)).toBe('<input name="x">');
  });

  it("writes the app's own header name into hx-headers when it renamed one, on its own or merged", async () => {
    expect(readAttribute(await render(<Form csrfToken='abc123' csrfHeader='X-App-Csrf' />), "hx-headers")).toBe(
      "{&quot;X-App-Csrf&quot;:&quot;abc123&quot;}",
    );
    expect(readAttribute(await render(<Form csrfToken='abc123' csrfHeader='X-App-Csrf' hx-headers='{"X-Custom":"val"}' />), "hx-headers")).toBe(
      "{&quot;X-Custom&quot;:&quot;val&quot;,&quot;X-App-Csrf&quot;:&quot;abc123&quot;}",
    );
  });

  it("names the app's own header in the unmergeable-value error, since that is the one to add", () => {
    expect(() => Form({ csrfToken: "abc123", csrfHeader: "X-App-Csrf", "hx-headers": "js:window.headers", children: null })).toThrow(
      'Add "X-App-Csrf" to that value yourself',
    );
  });

  it("names the CSRF input after the constant the form parser validates", async () => {
    expect(readAttributes(await render(<Form csrfToken='abc123' />), CSRF_FIELD)).toEqual({
      "data-slot": "form-csrf",
      type: "hidden",
      name: CSRF_FIELD_DEFAULT,
      value: "abc123",
    });
  });

  it("an explicit csrfField overrides the default", async () => {
    expect(readAttribute(await render(<Form csrfToken='abc123' csrfField='authenticity_token' />), "name", CSRF_FIELD)).toBe("authenticity_token");
  });

  it("names the hidden field after a policy's renamed tokenField when given csrfFieldCtx", async () => {
    const c = createTestContext(new Request("https://example.test/contact"));
    csrfFieldCtx.set(c, "my_csrf");
    expect(readAttribute(await render(<Form csrfToken='abc123' csrfField={csrfFieldCtx.getOptional(c)} />), "name", CSRF_FIELD)).toBe("my_csrf");
  });

  it("passes through hx-disable and novalidate, the selector's quotes escaped", async () => {
    expect(readAttributes(await render(<Form hx-disable="find [data-ref='submit']" novalidate={true} />))).toEqual({
      "data-slot": "form",
      method: "post",
      "hx-disable": "find [data-ref=&#39;submit&#39;]",
      novalidate: "",
    });
  });
});

describe("Form — data-hx-headers", () => {
  it("merges the CSRF header into a caller's data-hx-headers, which an emitted hx-headers would otherwise shadow", async () => {
    const html = await render(<Form csrfToken='abc123' {...{ "data-hx-headers": '{"X-Trace":"1"}' }} />);

    expect(readAttributes(html)).toEqual({
      "data-slot": "form",
      method: "post",
      "hx-headers": "{&quot;X-Trace&quot;:&quot;1&quot;,&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}",
    });
  });

  it("throws when given both spellings with a token, rather than dropping one set of headers", () => {
    expect(() => Form({ csrfToken: "abc123", "hx-headers": { "X-A": "1" }, ...{ "data-hx-headers": '{"X-B":"2"}' } })).toThrow(
      "both hx-headers and data-hx-headers",
    );
  });

  it("passes data-hx-headers through untouched when there is no token to merge", async () => {
    const html = await render(<Form {...{ "data-hx-headers": '{"X-Trace":"1"}' }} />);

    expect(readAttributes(html)).toEqual({ "data-slot": "form", method: "post", "data-hx-headers": "{&quot;X-Trace&quot;:&quot;1&quot;}" });
  });
});

describe("Form — method=get", () => {
  it("emits method=get verbatim and injects no fields of its own", async () => {
    const html = await render(
      <Form method='get'>
        <input name='q' />
      </Form>,
    );

    expect(readAttributes(html)).toEqual({ "data-slot": "form", method: "get" });
    expect(bodyOf(html)).toBe('<input name="q">');
  });

  it("renders nothing at all inside when given no children", async () => {
    expect(bodyOf(await render(<Form method='get' />))).toBe("");
  });

  it("passes htmx attributes through on GET just as it does on POST", async () => {
    expect(readAttributes(await render(<Form method='get' hx-get='/search' hx-target='#results' />))).toEqual({
      "data-slot": "form",
      method: "get",
      "hx-get": "/search",
      "hx-target": "#results",
    });
  });
});

describe("Form — class composition", () => {
  it("emits no class attribute at all when no class is passed", async () => {
    expect(findTag(await render(<Form />))).toBe('<form data-slot="form" method="post">');
  });

  it("emits a caller's class verbatim when it holds no conflict", async () => {
    expect(readClasses(await render(<Form class='p-8' />))).toEqual(["p-8"]);
  });

  it("resolves a conflict within the caller's own class, proving the prop passes through cn", async () => {
    expect(readClasses(await render(<Form class='p-4 p-8' />))).toEqual(["p-8"]);
  });
});

describe("Form — a verb htmx sends its fields in the URL for", () => {
  for (const verb of ["hx-delete", "hx-get", "data-hx-delete", "data-hx-get"] as const) {
    it(`renders no hidden token on an ${verb} form, and still sends the token as a header`, async () => {
      const html = await render(<Form csrfToken='abc123' {...{ [verb]: "/items/1" }} />);

      expect(bodyOf(html)).toBe("");
      expect(readAttribute(html, "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}");
    });
  }

  it("sends the token on the app's renamed header when it drops the field", async () => {
    const html = await render(<Form csrfToken='abc123' csrfHeader='X-App-Csrf' hx-delete='/items/1' />);

    expect(bodyOf(html)).toBe("");
    expect(readAttribute(html, "hx-headers")).toBe("{&quot;X-App-Csrf&quot;:&quot;abc123&quot;}");
  });

  for (const [prefix, method] of [
    ["hx-", "delete"],
    ["hx-", "get"],
    ["data-hx-", "delete"],
    ["data-hx-", "get"],
    ["hx-", "DELETE"],
    ["data-hx-", "GET"],
  ] as const) {
    it(`renders no hidden token on a ${prefix}method="${method}" form beside ${prefix}action, and still sends the token as a header`, async () => {
      const html = await render(<Form csrfToken='abc123' {...{ [`${prefix}action`]: "/items/1", [`${prefix}method`]: method }} />);

      expect(bodyOf(html)).toBe("");
      expect(readAttribute(html, "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}");
    });
  }

  it("renders no hidden token on a method=get form the browser submits, and still sends the token as a header", async () => {
    const html = await render(<Form method='get' csrfToken='abc123' />);

    expect(bodyOf(html)).toBe("");
    expect(readAttribute(html, "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}");
  });

  it("renders no hidden token on a method=get form whose htmx verb is post, since the browser submits it by GET without script", async () => {
    const html = await render(<Form method='get' csrfToken='abc123' hx-post='/search' />);

    expect(bodyOf(html)).toBe("");
    expect(readAttribute(html, "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}");
  });

  it("keeps the hidden token when hx-post sits beside hx-method=delete without hx-action, because the verb attribute wins", async () => {
    const html = await render(<Form csrfToken='abc123' hx-post='/items/1' {...{ "hx-method": "delete" }} />);
    expect(readAttribute(html, "value", CSRF_FIELD)).toBe("abc123");
  });

  it("keeps the hidden token when hx-action sets hx-delete aside and the form's own method is post", async () => {
    const html = await render(<Form csrfToken='abc123' method='post' hx-delete='/items/1' {...{ "hx-action": "/items/1" }} />);
    expect(readAttribute(html, "value", CSRF_FIELD)).toBe("abc123");
  });

  it("keeps the hidden token on an hx-query form, whose fields travel in the body", async () => {
    expect(readAttribute(await render(<Form csrfToken='abc123' {...{ "hx-query": "/items" }} />), "value", CSRF_FIELD)).toBe("abc123");
  });

  for (const verb of ["hx-get:inherited", "data-hx-delete:inherited"] as const) {
    it(`renders no hidden token on an ${verb} form, which htmx reads as the element's own verb`, async () => {
      const html = await render(<Form csrfToken='abc123' {...{ [verb]: "/items/1" }} />);

      expect(bodyOf(html)).toBe("");
      expect(readAttribute(html, "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;abc123&quot;}");
    });
  }

  it("renders no hidden token on an hx-method:inherited=get form beside hx-action", async () => {
    const html = await render(<Form csrfToken='abc123' {...{ "hx-action": "/items", "hx-method:inherited": "get" }} />);

    expect(bodyOf(html)).toBe("");
  });

  for (const verb of ["hx-post", "hx-patch"] as const) {
    it(`keeps the hidden token on an ${verb} form, whose fields travel in the body`, async () => {
      expect(readAttribute(await render(<Form csrfToken='abc123' {...{ [verb]: "/items/1" }} />), "value", CSRF_FIELD)).toBe("abc123");
    });
  }
});
