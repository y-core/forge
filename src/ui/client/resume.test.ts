import { describe, expect, it, spyOn } from "bun:test";

import { FakeDocument, FakeElement, FakeEvent, createFakeTree } from "./dom.fixture";
import { disposeScopesIn, findScopes, hydrateState, registerScope, resume, resumeScope, scanRoot, sweepStaleScopes } from "./resume";
import { createEffect } from "./signal";

const asParent = (el: FakeElement) => el as unknown as ParentNode;

describe("hydrateState", () => {
  it("yields nothing when there is no data-state to read", () => {
    expect(hydrateState(undefined)).toEqual({});
    expect(hydrateState("")).toEqual({});
  });

  it("rebuilds each key into a signal holding its value", () => {
    const state = hydrateState('{"count":3,"open":false,"label":"go"}');
    expect(state.count?.value).toBe(3);
    expect(state.open?.value).toBe(false);
    expect(state.label?.value).toBe("go");
  });

  it("keeps a __proto__ key as an own signal, never as the record's prototype", () => {
    const state = hydrateState('{"__proto__":1,"a":2}');

    expect({ keys: Object.keys(state), proto: Object.getPrototypeOf(state) === Object.prototype }).toEqual({
      keys: ["__proto__", "a"],
      proto: true,
    });
  });

  it("throws on malformed JSON without echoing the payload, whose parse error would quote it", () => {
    let caught: unknown;
    try {
      hydrateState('{"email":"ada@example.com"');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect({ message: (caught as Error).message, cause: (caught as Error).cause }).toEqual({
      message: "[resume] data-island-state is not valid JSON (26 characters)",
      cause: undefined,
    });
  });

  it("throws on JSON that parses cleanly but is not an object, naming its type and not its content", () => {
    const messages = ["null", "5", '"ada@example.com"', '["ada@example.com"]'].map((raw) => {
      try {
        hydrateState(raw);
        return "no throw";
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(messages).toEqual([
      "[resume] data-island-state must be a JSON object, got a JSON null",
      "[resume] data-island-state must be a JSON object, got a JSON number",
      "[resume] data-island-state must be a JSON object, got a JSON string",
      "[resume] data-island-state must be a JSON object, got a JSON array",
    ]);
  });
});

describe("scanRoot", () => {
  const doc = new FakeDocument() as unknown as Document;

  it("scans the whole document when there is no walk root", () => {
    expect(scanRoot(undefined, doc)).toBe(doc as unknown as ParentNode);
  });

  it("honors a fragment or a document as the walk root", () => {
    const fragment = { nodeType: 11 } as unknown as Node;
    const other = { nodeType: 9 } as unknown as Node;
    expect(scanRoot(fragment, doc)).toBe(fragment as unknown as ParentNode);
    expect(scanRoot(other, doc)).toBe(other as unknown as ParentNode);
  });

  it("honors an element as the walk root", () => {
    const element = { nodeType: 1 } as unknown as Node;
    expect(scanRoot(element, doc)).toBe(element as unknown as ParentNode);
  });
});

function scopeTree() {
  const { el } = createFakeTree();
  const root = el("DIV", { "data-scope": "root", id: "root" });
  const child = el("DIV", { "data-scope": "child", id: "child" });
  const host = el();
  const shadow = el();
  const inner = el("DIV", { "data-scope": "inner", id: "inner" });
  shadow.append(inner);
  host.shadowRoot = shadow;
  root.append(child, host);
  return { root, host };
}

const ids = (found: HTMLElement[]) => found.map((el) => el.id);

describe("findScopes", () => {
  it("includes the walk root itself, which querySelectorAll never reports", () => {
    const { root } = scopeTree();
    expect(ids(findScopes(asParent(root)))).toContain("root");
  });

  it("drains the light tree before opening any shadow tree", () => {
    const { root } = scopeTree();
    expect(ids(findScopes(asParent(root)))).toEqual(["root", "child", "inner"]);
  });

  it("reaches a shadow root nested inside a shadow root", () => {
    const { el } = createFakeTree();
    const root = el();
    const host = el();
    const shallow = el();
    const inner = el();
    const deep = el();
    deep.append(el("DIV", { "data-scope": "deep", id: "deep" }));
    inner.shadowRoot = deep;
    shallow.append(inner);
    host.shadowRoot = shallow;
    root.append(host);
    expect(ids(findScopes(asParent(root)))).toEqual(["deep"]);
  });

  it("cannot see into a closed shadow root", () => {
    const { root, host } = scopeTree();
    host.shadowRoot = null;
    expect(ids(findScopes(asParent(root)))).toEqual(["root", "child"]);
  });

  it("queries the trees the caller supplies instead of walking for its own", () => {
    const { root } = scopeTree();
    const { el } = createFakeTree();
    const elsewhere = el();
    elsewhere.append(el("DIV", { "data-scope": "elsewhere", id: "elsewhere" }));
    expect(ids(findScopes(asParent(root), [asParent(elsewhere) as unknown as Element]))).toEqual(["root", "elsewhere"]);
  });

  it("reports nothing for a tree with no scope in it", () => {
    const { el } = createFakeTree();
    const root = el();
    root.append(el(), el());
    expect(findScopes(asParent(root))).toEqual([]);
  });
});

describe("sweepStaleScopes", () => {
  it("disposes only the scopes whose root has left its document, once, leaving the connected one active", () => {
    const disposed: string[] = [];
    registerScope("sweep-probe", {
      setup:
        ({ root }) =>
        () =>
          disposed.push(root.id),
    });
    const { doc, el } = createFakeTree();
    const connected = el("DIV", { "data-scope": "sweep-probe", id: "connected" });
    doc.body.append(connected);
    const detached = new FakeElement("DIV", { "data-scope": "sweep-probe", id: "detached" });
    new FakeElement().append(detached);
    const asRoot = (node: FakeElement) => node as unknown as HTMLElement;
    resumeScope(asRoot(connected));
    resumeScope(asRoot(detached));
    detached.remove();

    sweepStaleScopes();
    sweepStaleScopes();

    expect(disposed).toEqual(["detached"]);
    disposeScopesIn(asRoot(connected));
    expect(disposed).toEqual(["detached", "connected"]);
  });

  describe("on a root a morph gave to other markup", () => {
    const asRoot = (node: FakeElement) => node as unknown as HTMLElement;

    function mountLogged(): { root: FakeElement; log: string[] } {
      const log: string[] = [];
      for (const name of ["morph-first", "morph-second"]) {
        registerScope(name, {
          setup: () => {
            log.push(`${name} setup`);
            return () => log.push(`${name} disposed`);
          },
        });
      }
      const { doc, el } = createFakeTree();
      const root = el("DIV", { "data-scope": "morph-first", "data-island-state": '{"from":"first"}' });
      doc.body.append(root);
      resumeScope(asRoot(root));
      return { root, log };
    }

    it("disposes a connected root that lost its data-scope, once", () => {
      const { root, log } = mountLogged();
      root.removeAttribute("data-scope");

      sweepStaleScopes();
      sweepStaleScopes();

      expect(log).toEqual(["morph-first setup", "morph-first disposed"]);
    });

    it("disposes a root that names another scope and sets it up as that scope, with that scope's state", () => {
      const { root, log } = mountLogged();
      root.setAttribute("data-scope", "morph-second");
      root.setAttribute("data-island-state", '{"from":"second"}');

      const state = resumeScope(asRoot(root));
      sweepStaleScopes();

      expect({ log, from: state?.from?.value }).toEqual({
        log: ["morph-first setup", "morph-first disposed", "morph-second setup"],
        from: "second",
      });
      disposeScopesIn(asRoot(root));
    });

    it("keeps the controller and its signals on a root morphed onto another instance of the same scope", () => {
      const { root, log } = mountLogged();
      root.setAttribute("data-island-state", '{"from":"another instance"}');

      sweepStaleScopes();
      const state = resumeScope(asRoot(root));

      expect({ log, from: state?.from?.value }).toEqual({ log: ["morph-first setup"], from: "first" });
      disposeScopesIn(asRoot(root));
    });

    it("sets a scope up again when an element it follows leaves the root, for as long as each controller follows one", () => {
      const log: string[] = [];
      registerScope("following", {
        setup: ({ root, state, follow }) => {
          follow((root as unknown as FakeElement).querySelector("INPUT") as unknown as Element | null);
          log.push(`setup ${String(state.count?.value)}`);
          return () => log.push("disposed");
        },
      });
      const { doc, el } = createFakeTree();
      const root = el("DIV", { "data-scope": "following", "data-island-state": '{"count":1}' });
      const [first, second] = [el("INPUT", {}), el("INPUT", {})];
      root.append(first);
      doc.body.append(root);
      const state = resumeScope(asRoot(root));
      if (state?.count) state.count.value = 2;

      sweepStaleScopes();
      first.remove();
      root.append(second);
      sweepStaleScopes();
      sweepStaleScopes();
      doc.body.append(second);
      sweepStaleScopes();

      expect(log).toEqual(["setup 1", "disposed", "setup 2", "disposed", "setup 2"]);
      disposeScopesIn(asRoot(root));
    });

    it("leaves a scope resumable, reporting it, when its setup throws after a swap", () => {
      const reported = spyOn(console, "error").mockImplementation(() => {});
      let setups = 0;
      registerScope("throws-once", {
        setup: ({ root, follow }) => {
          setups += 1;
          if (setups === 2) throw new Error("second setup");
          follow((root as unknown as FakeElement).querySelector("INPUT") as unknown as Element | null);
        },
      });
      const { doc, el } = createFakeTree();
      const root = el("DIV", { "data-scope": "throws-once" });
      const input = el("INPUT", {});
      root.append(input);
      doc.body.append(root);
      resumeScope(asRoot(root));
      input.remove();

      sweepStaleScopes();
      resumeScope(asRoot(root));

      expect([setups, reported.mock.calls.length]).toEqual([3, 1]);
      reported.mockRestore();
      disposeScopesIn(asRoot(root));
    });

    it("leaves an unchanged connected root active", () => {
      const { root, log } = mountLogged();

      sweepStaleScopes();
      resumeScope(asRoot(root));

      expect(log).toEqual(["morph-first setup"]);
      disposeScopesIn(asRoot(root));
    });
  });
});

describe("disposeScopesIn — an active root whose data-scope a morph removed", () => {
  const asRoot = (node: FakeElement) => node as unknown as HTMLElement;

  function resumed(name: string, place: (root: FakeElement, el: ReturnType<typeof createFakeTree>["el"]) => FakeElement) {
    let runs = 0;
    registerScope(name, { setup: () => () => (runs += 1) });
    const { doc, el } = createFakeTree();
    const root = el("DIV", { "data-scope": name });
    const container = place(root, el);
    doc.body.append(container);
    resumeScope(asRoot(root));
    return { root, container, runs: () => runs };
  }

  it("runs the root's disposer once when its container is disposed", () => {
    const { root, container, runs } = resumed("lost-light", (inner, el) => el().append(inner));
    root.removeAttribute("data-scope");

    disposeScopesIn(asRoot(container));
    disposeScopesIn(asRoot(container));

    expect(runs()).toBe(1);
  });

  it("reaches one inside an open shadow root below the container", () => {
    const { root, container, runs } = resumed("lost-shadow", (inner, el) => {
      const host = el();
      const shadow = el();
      Object.defineProperty(shadow, "nodeType", { value: 11 });
      shadow.append(inner);
      host.shadowRoot = shadow;
      inner.getRootNode = () => shadow;
      return el().append(host);
    });
    root.removeAttribute("data-scope");

    disposeScopesIn(asRoot(container));

    expect(runs()).toBe(1);
  });

  it("leaves one outside the container active", () => {
    const { root, container, runs } = resumed("lost-outside", (inner, el) => el().append(inner, el("DIV", { id: "beside" })));
    root.removeAttribute("data-scope");

    disposeScopesIn(asRoot(container.querySelector("#beside") as FakeElement));
    expect(runs()).toBe(0);

    disposeScopesIn(asRoot(root));
  });
});

describe("the setup signal", () => {
  const asRoot = (node: FakeElement) => node as unknown as HTMLElement;

  function signalProbe(name: string, eager = false): Map<string, AbortSignal> {
    const handed = new Map<string, AbortSignal>();
    registerScope(name, {
      eager,
      setup: ({ root, signal }) => {
        handed.set(root.id, signal);
      },
    });
    return handed;
  }

  it("is live while the scope is mounted", () => {
    const handed = signalProbe("signal-live");
    const { el } = createFakeTree();
    const root = el("DIV", { "data-scope": "signal-live", id: "live" });

    resumeScope(asRoot(root));

    expect(handed.get("live")?.aborted).toBe(false);
    disposeScopesIn(asRoot(root));
  });

  it("aborts when disposeScopesIn reaches the scope from an ancestor", () => {
    const handed = signalProbe("signal-dispose-in");
    const { el } = createFakeTree();
    const container = el();
    const root = el("DIV", { "data-scope": "signal-dispose-in", id: "inner" });
    container.append(root);
    resumeScope(asRoot(root));

    disposeScopesIn(asRoot(container));

    expect(handed.get("inner")?.aborted).toBe(true);
  });

  it("aborts for a detached root on the sweep, and stays live for a connected one", () => {
    const handed = signalProbe("signal-sweep");
    const { doc, el } = createFakeTree();
    const connected = el("DIV", { "data-scope": "signal-sweep", id: "connected" });
    doc.body.append(connected);
    const detached = new FakeElement("DIV", { "data-scope": "signal-sweep", id: "detached" });
    new FakeElement().append(detached);
    resumeScope(asRoot(connected));
    resumeScope(asRoot(detached));
    detached.remove();

    sweepStaleScopes();

    expect({ detached: handed.get("detached")?.aborted, connected: handed.get("connected")?.aborted }).toEqual({
      detached: true,
      connected: false,
    });
    disposeScopesIn(asRoot(connected));
  });

  it("aborts for an eager scope when the disposer resume() returned runs", () => {
    const handed = signalProbe("signal-eager", true);
    const doc = new FakeDocument();
    const root = new FakeElement("DIV", { "data-scope": "signal-eager", id: "eager" });
    root.ownerDocument = doc;
    doc.root.append(root);

    const release = resume(doc as unknown as Node);
    const before = handed.get("eager")?.aborted;
    release();

    expect({ before, after: handed.get("eager")?.aborted }).toEqual({ before: false, after: true });
  });

  it("resumes only the eager scopes inside the element resume() was handed, and its disposer releases only those", () => {
    const handed = signalProbe("signal-within", true);
    const { doc, el } = createFakeTree();
    const inserted = el("SECTION");
    const inside = el("DIV", { "data-scope": "signal-within", id: "inside" });
    const outside = el("DIV", { "data-scope": "signal-within", id: "outside" });
    inserted.append(inside);
    doc.root.append(inserted, outside);

    const release = resume(inserted as unknown as Node);
    const mounted = [...handed.keys()];
    release();

    expect({ mounted, insideAborted: handed.get("inside")?.aborted }).toEqual({ mounted: ["inside"], insideAborted: true });
  });

  it("no longer resumes a scope whose remover ran, and a stale remover leaves a later registration in place", () => {
    const mounted: string[] = [];
    const remove = registerScope("removable", { eager: true, setup: ({ root }) => void mounted.push(`first:${root.id}`) });
    const staleRemove = registerScope("replaced", { eager: true, setup: ({ root }) => void mounted.push(`stale:${root.id}`) });
    const removeReplacement = registerScope("replaced", { eager: true, setup: ({ root }) => void mounted.push(`kept:${root.id}`) });
    remove();
    staleRemove();
    const { doc, el } = createFakeTree();
    doc.root.append(el("DIV", { "data-scope": "removable", id: "gone" }), el("DIV", { "data-scope": "replaced", id: "here" }));

    const release = resume(doc as unknown as Node);
    release();
    removeReplacement();

    expect(mounted).toEqual(["kept:here"]);
  });

  it("aborts after the scope's effects are disposed and before the setup's own disposer runs", () => {
    const order: string[] = [];
    registerScope("signal-order", {
      setup: ({ state, signal }) => {
        const count = state.count as { value: number };
        createEffect(() => {
          order.push(`effect saw ${count.value}`);
        });
        signal.addEventListener("abort", () => {
          count.value = 2;
          order.push("abort");
        });
        return () => {
          order.push(`setup disposer, aborted: ${signal.aborted}`);
        };
      },
    });
    const { el } = createFakeTree();
    const root = el("DIV", { "data-scope": "signal-order", "data-island-state": '{"count":1}' });
    resumeScope(asRoot(root));

    disposeScopesIn(asRoot(root));

    expect(order).toEqual(["effect saw 1", "abort", "setup disposer, aborted: true"]);
  });

  it("aborts the signal a throwing setup captured, and resumeScope rethrows", () => {
    let captured: AbortSignal | undefined;
    const failure = new Error("setup failed");
    registerScope("signal-throws", {
      setup: ({ signal }) => {
        captured = signal;
        throw failure;
      },
    });
    const { el } = createFakeTree();
    const root = el("DIV", { "data-scope": "signal-throws" });

    expect(() => resumeScope(asRoot(root))).toThrow(failure);
    expect(captured?.aborted).toBe(true);
  });
});

describe("action dispatch", () => {
  it("passes an action an inner scope does not own, an Object.prototype name included, on to the enclosing scope", () => {
    registerScope("dispatch-inner", { on: { other: () => {} } });
    const handled: string[] = [];
    registerScope("dispatch-outer", { on: { constructor: () => handled.push("outer") } });
    const { doc, el } = createFakeTree();
    const outer = el("DIV", { "data-scope": "dispatch-outer" });
    const inner = el("DIV", { "data-scope": "dispatch-inner" });
    const button = el("BUTTON", { "data-on-click": "constructor" });
    inner.append(button);
    outer.append(inner);
    doc.body.append(outer);
    const release = resume(doc as unknown as Node);

    try {
      button.dispatchEvent(new FakeEvent("click"));
    } finally {
      release();
    }

    expect(handled).toEqual(["outer"]);
  });
});
