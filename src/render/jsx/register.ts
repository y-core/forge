import { createElement, Fragment } from "./element";

function h(type: string | ((...a: unknown[]) => unknown), props?: Record<string, unknown> | null, ...children: unknown[]) {
  const merged: Record<string, unknown> = { ...props };
  if (children.length === 1) merged.children = children[0];
  else if (children.length > 1) merged.children = children;
  return createElement(type as never, merged);
}

// esbuild's zero-config JSX fallback emits `React.createElement` and `React.Fragment`, so the React global points at forge's runtime.
(globalThis as { React?: unknown }).React = { createElement: h, Fragment };
