import type { PdfElement } from "./types";

export { Fragment, jsx, jsxs } from "../jsx/jsx-runtime";

export declare namespace JSX {
  interface Element {
    type: unknown;
    props: Record<string, unknown>;
  }

  type ElementType = (props: never) => PdfElement;

  interface ElementChildrenAttribute {
    // eslint-disable-next-line typescript/no-empty-object-type -- TypeScript JSX convention — {} is required by the spec to declare the children slot
    children: {};
  }

  interface ElementAttributesProperty {
    // eslint-disable-next-line typescript/no-empty-object-type -- TypeScript JSX convention — {} is required by the spec to declare the props slot
    props: {};
  }

  interface IntrinsicAttributes {
    key?: unknown | undefined;
  }

  // eslint-disable-next-line typescript/no-empty-object-type -- the absence of host elements is the declaration
  interface IntrinsicElements {}
}
