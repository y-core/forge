/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { OtpInput } from "./otp-input";

const FRAME = 'data-slot="otp-input-wrapper"';
const EDITOR = 'data-slot="otp-input"';

const code = (props: Parameters<typeof OtpInput>[0] = {}) => render(<OtpInput name='code' {...props} />);

describe("OtpInput", () => {
  it("renders the whole frame and its editor exactly, caller class merged last and forwarded values escaped", async () => {
    expect(await render(<OtpInput name='code' value='123456' class='w-full' data-slot='pin' data-note='a&b' />)).toBe(
      '<div data-slot="otp-input-wrapper" data-scope="otp-input" data-otp-length="6" data-size="md"' +
        ' class="state-disabled inline-flex otp-cells overflow-x-clip rounded-field border-field state-invalid border-input bg-background focus-ring h-control-md [--otp-length:6] w-full">' +
        '<input data-slot="otp-input pin" type="text" inputmode="numeric" autocomplete="one-time-code" data-size="md"' +
        ' class="state-busy -my-(--border-width) otp-editor h-[calc(100%+2*var(--border-width))] shrink-0 border-0 bg-transparent font-mono text-foreground tabular-nums' +
        ' outline-none text-base" name="code" value="123456" data-note="a&amp;b"></div>',
    );
  });

  it("is one native one-time-code field, six cells wide by default, so paste and autofill still work", async () => {
    expect(readAttributes(await code(), EDITOR)).toEqual({
      "data-slot": "otp-input",
      type: "text",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      "data-size": "md",
      name: "code",
    });
  });

  it("sets both the controller's digit cap and the cell count the frame paints from the one length prop", async () => {
    const four = await code({ length: 4 });

    expect(readAttribute(four, "data-otp-length", FRAME)).toBe("4");
    expect(diffClasses(four, await code(), FRAME)).toEqual({ added: ["[--otp-length:4]"], dropped: ["[--otp-length:6]"] });
  });

  it("forwards a caller's maxlength and pattern onto the one native input, and renders neither unasked", async () => {
    const constrained = await code({ maxlength: 6, pattern: "[0-9]{6}" });
    expect({
      constrained: [readAttribute(constrained, "maxlength", EDITOR), readAttribute(constrained, "pattern", EDITOR)],
      plain: [readAttribute(await code(), "maxlength", EDITOR), readAttribute(await code(), "pattern", EDITOR)],
      inputs: constrained.match(/<input[\s>]/g)?.length,
    }).toEqual({ constrained: ["6", "[0-9]{6}"], plain: ["", ""], inputs: 1 });
  });

  it("stamps the size on both boxes, which the cell utilities read, and scales the frame height with the type", async () => {
    const scales = [
      { size: "sm", height: "h-control-sm", type: "text-sm" },
      { size: "lg", height: "h-control-lg", type: "text-lg" },
    ] as const;
    const baseline = await code();

    for (const { size, height, type } of scales) {
      const html = await code({ size });

      expect(readAttribute(html, "data-size", FRAME)).toBe(size);
      expect(readAttribute(html, "data-size", EDITOR)).toBe(size);
      expect(diffClasses(html, baseline, FRAME)).toEqual({ added: [height], dropped: ["h-control-md"] });
      expect(diffClasses(html, baseline, EDITOR)).toEqual({ added: [type], dropped: ["text-base"] });
    }
  });

  it("wires id, name and the aria-* description chain from a field descriptor, as Input does", async () => {
    expect(readAttributes(await render(<OtpInput field={{ name: "code", error: "Required", description: true }} />), EDITOR)).toEqual({
      "data-slot": "otp-input",
      type: "text",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      "data-size": "md",
      id: "field-code",
      name: "code",
      "aria-describedby": "field-code-description field-code-error",
      "aria-invalid": "true",
    });
  });

  it("stamps the invalid and busy state hooks with their ARIA twins, so the frame paints and a reader hears the same state", async () => {
    const html = await code({ invalid: true, busy: true });

    expect(readAttributes(html, EDITOR)).toEqual({
      "data-slot": "otp-input",
      type: "text",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      "data-size": "md",
      name: "code",
      "data-invalid": "",
      "data-busy": "",
      "aria-invalid": "true",
      "aria-busy": "true",
    });
    expect(readClasses(html, FRAME).filter((token) => token.startsWith("state-"))).toEqual(["state-disabled", "state-invalid"]);
    expect(readClasses(html, EDITOR).filter((token) => token.startsWith("state-"))).toEqual(["state-busy"]);
  });
});
