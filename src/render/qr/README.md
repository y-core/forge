---
title: QR Code
description: "Encode text as a QR Code symbol in the Worker, with no dependency, and draw it server-side with ui/core's QrCode or into a PDF with render/pdf's QrCode."
audience: consumer
---

# `@y-core/forge/render/qr`

You show a QR Code, such as an authenticator's `otpauth://` URI, with no client script and no dependency.

```ts
import { encodeQr } from "@y-core/forge/render/qr";
```

## Getting started

Use [`QrCode`](../../ui/core/README.md#show-a-qr-code) from `@y-core/forge/ui/core`, which encodes and draws the symbol as SVG. A `value` too long
for any symbol throws a `RangeError` while rendering. To draw one into a PDF, use [`QrCode`](../pdf/README.md#drawing-a-qr-code) from
`@y-core/forge/render/pdf`.

```tsx
import { QrCode } from "@y-core/forge/ui/core";

<QrCode value={otpauthUri} label='Authenticator setup code' class='size-64' />;
```

## Encoding without drawing

`encodeQr(uri, { ecc: "M" })` returns a `Result` holding the module matrix, where `modules[y][x]` is `true` for a dark module. Draw `QR_QUIET_ZONE`
light modules of quiet zone around it.

## See also

- [`docs/NAMESPACES.md` §5j](../../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer) — why the encoder sits beside the renderers
