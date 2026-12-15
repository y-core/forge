---
title: QR Code
description: "Encode text as a QR Code symbol in the Worker, with no dependency, and draw it server-side with ui/core's QrCode."
audience: consumer
---

# `@y-core/forge/render/qr`

You show a QR Code, such as an authenticator's `otpauth://` setup URI, without a client script, an image request or a dependency. `encodeQr`
turns text into the symbol's module matrix in the Worker; [`QrCode`][ui-core] in `@y-core/forge/ui/core` draws that matrix as one SVG path.

```ts
import { encodeQr } from "@y-core/forge/render/qr";
import type { QrMatrix } from "@y-core/forge/render/qr";
```

---

## Getting started

Use the component; it encodes and draws in one step, and a page with a strict CSP needs nothing more.

```tsx
import { QrCode } from "@y-core/forge/ui/core";

<QrCode value={otpauthUri} label='Authenticator setup code' />;
```

`QrCode` renders an `<svg role="img">` named by `label`, with a four-module quiet zone on every side. The modules are `currentColor` on a
`bg-background` plate pinned to the light scheme with `scheme-light`, so the code stays dark on light under a dark theme too: reading a
reflectance-reversed symbol is optional in ISO/IEC 18004, and some scanners do not. A `class` you pass comes after the defaults, so
`class='size-64'` resizes it. A `value` too long for any symbol throws a `RangeError` while rendering: the value is yours, so that is a bug to
fix, not a case to handle.

---

## Encoding without drawing

`encodeQr(text, { ecc })` returns a `Result`. The text is encoded as its UTF-8 bytes in one byte-mode segment, at error correction level `ecc`
(`"L"`, `"M"`, `"Q"` or `"H"`; `"M"` when absent), in the smallest version from 1 to 40 that holds it, with the data mask whose penalty score is
lowest.

```ts
import { encodeQr } from "@y-core/forge/render/qr";
import type { QrMatrix } from "@y-core/forge/render/qr";

function readSetupMatrix(uri: string): QrMatrix | null {
  const encoded = encodeQr(uri, { ecc: "M" });
  if (!encoded.ok) return null; // encoded.error is { reason: "too-long", bytes, maxBytes }
  return encoded.data; // modules[y][x] is true for a dark module
}
```

The matrix excludes the quiet zone: leave four light modules around it wherever you draw it. Level M holds 2,331 bytes at version 40; a
typical `otpauth://` URI needs version 5 to 8, 37 to 49 modules a side.

---

## See also

- [`docs/NAMESPACES.md`][n-5j] §5j — why the encoder is a leaf beside the renderers, and why it writes byte mode only
- [`src/render/README.md`][render-readme] — the other renderers

[n-5j]: ../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
[render-readme]: ../README.md
[ui-core]: ../../ui/README.md#show-a-qr-code
