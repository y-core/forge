import type { EditorState, Transaction, TransactionSpec } from "@codemirror/state";
import type { EditorView, WidgetType } from "@codemirror/view";

interface FakeElement {
  readonly tag: string;
  className: string;
  textContent: string;
  title: string;
  type: string;
  checked: boolean;
  disabled: boolean;
  readonly attributes: Record<string, string>;
  readonly listeners: string[];
  readonly handlers: Record<string, (event: FakeMouseEvent) => void>;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, handler: (event: FakeMouseEvent) => void): void;
}

interface FakeMouseEvent {
  readonly button: number;
  preventDefault(): void;
}

function createFakeElement(tag: string): FakeElement {
  const attributes: Record<string, string> = {};
  const listeners: string[] = [];
  const handlers: Record<string, (event: FakeMouseEvent) => void> = {};
  return {
    tag,
    className: "",
    textContent: "",
    title: "",
    type: "",
    checked: false,
    disabled: false,
    attributes,
    listeners,
    handlers,
    setAttribute: (name, value) => {
      attributes[name] = value;
    },
    addEventListener: (type, handler) => {
      listeners.push(type);
      handlers[type] = handler;
    },
  };
}

const FAKE_VIEW = { dom: { ownerDocument: { createElement: createFakeElement } } } as unknown as EditorView;

/** What a widget's `toDOM` builds, read off a DOM-free fake; an input also reports its state and the sorted event types it listens for. */
export function renderedWidget(widget: WidgetType): Record<string, unknown> {
  const dom = widget.toDOM(FAKE_VIEW) as unknown as FakeElement;
  const shown: Record<string, unknown> = { tag: dom.tag, class: dom.className, text: dom.textContent };
  if (dom.title !== "") shown.title = dom.title;
  if (dom.tag === "input")
    Object.assign(shown, {
      type: dom.type,
      checked: dom.checked,
      disabled: dom.disabled,
      attributes: dom.attributes,
      listeners: dom.listeners.toSorted(),
    });
  return shown;
}

/** Presses a mouse button on what a widget's `toDOM` builds over `state`, at `pos`; answers what the press dispatched and whether it prevented the default. */
export function pressWidget(
  widget: WidgetType,
  state: EditorState,
  pos: number,
  button: number,
): { readonly dispatched: readonly (Transaction | TransactionSpec)[]; readonly prevented: boolean } {
  const dispatched: (Transaction | TransactionSpec)[] = [];
  const view = { ...FAKE_VIEW, state, posAtDOM: () => pos, dispatch: (spec: Transaction | TransactionSpec) => dispatched.push(spec) };
  const dom = widget.toDOM(view as unknown as EditorView) as unknown as FakeElement;
  let prevented = false;
  dom.handlers["mousedown"]?.({ button, preventDefault: () => (prevented = true) });
  return { dispatched, prevented };
}
