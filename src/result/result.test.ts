import { describe, expect, it } from "bun:test";

import { err, ok, captureResult, convertToError } from "./result";
import type { Result } from "./types";
import type { GuardResult, ValidationResult } from "./types";

describe("result — sync success", () => {
  it("returns { ok: true, data } for a primitive", () => {
    expect(captureResult(() => 42)).toEqual({ ok: true, data: 42 });
  });

  it("returns { ok: true, data } for an object", () => {
    const obj = { a: 1 };
    expect(captureResult(() => obj)).toEqual({ ok: true, data: { a: 1 } });
  });

  it("returns { ok: true, data: 0 } for falsy zero", () => {
    expect(captureResult(() => 0)).toEqual({ ok: true, data: 0 });
  });

  it("returns { ok: true, data: '' } for falsy empty string", () => {
    expect(captureResult(() => "")).toEqual({ ok: true, data: "" });
  });

  it("returns { ok: true, data: false } for falsy false", () => {
    expect(captureResult(() => false)).toEqual({ ok: true, data: false });
  });
});

describe("result — sync error", () => {
  it("returns { ok: false, error } for a thrown Error", () => {
    const cause = new Error("boom");
    const r = captureResult(() => {
      throw cause;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(cause);
  });

  it("returns { ok: false, error } for a thrown string", () => {
    const r = captureResult(() => {
      throw "oops";
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(Error);
      expect(r.error.message).toBe("oops");
    }
  });

  it("returns { ok: false, error } for thrown undefined", () => {
    const r = captureResult(() => {
      throw undefined;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(Error);
      expect(r.error.message).toBe("undefined");
    }
  });

  it("returns { ok: false, error } for thrown null", () => {
    const r = captureResult(() => {
      throw null;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(Error);
      expect(r.error.message).toBe("null");
    }
  });
});

describe("result — async success", () => {
  it("resolves to { ok: true, data } for an async function", async () => {
    const r = await captureResult(async () => "hello");
    expect(r).toEqual({ ok: true, data: "hello" });
  });

  it("resolves to { ok: true, data } for a promise-returning function", async () => {
    const r = await captureResult(() => Promise.resolve(99));
    expect(r).toEqual({ ok: true, data: 99 });
  });
});

describe("result — async error", () => {
  it("resolves to { ok: false, error } for a rejected promise", async () => {
    const cause = new Error("async fail");
    const r = await captureResult(() => Promise.reject(cause));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(cause);
  });

  it("resolves to { ok: false, error } for an async throw", async () => {
    const r = await captureResult(async () => {
      throw new Error("async throw");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(Error);
      expect(r.error.message).toBe("async throw");
    }
  });
});

describe("result — bare promise", () => {
  it("resolves to { ok: true, data } for a bare resolved promise", async () => {
    const r = await captureResult(Promise.resolve("bare"));
    expect(r).toEqual({ ok: true, data: "bare" });
  });

  it("resolves to { ok: false, error } for a bare rejected promise", async () => {
    const cause = new Error("bare reject");
    const r = await captureResult(Promise.reject(cause));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(cause);
  });
});

describe("result — error coercion", () => {
  it("wraps thrown number with new Error(String(x))", () => {
    const r = captureResult(() => {
      throw 404;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(Error);
      expect(r.error.message).toBe("404");
    }
  });

  it("wraps thrown object with new Error(String(x))", () => {
    const r = captureResult(() => {
      throw { code: 1 };
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBeInstanceOf(Error);
      expect(r.error.message).toBe("[object Object]");
    }
  });

  it("captures a thrown value String() refuses as a failed Result carrying it as the cause", () => {
    const thrown = Object.create(null) as object;
    const r = captureResult(() => {
      throw thrown;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toEqual(new Error("a thrown value with no string form", { cause: thrown }));
  });

  it("captures a rejection whose toString throws as a failed Result", async () => {
    const thrown = {
      toString(): string {
        throw new Error("no");
      },
    };
    const r = await captureResult(Promise.reject(thrown));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toEqual(new Error("a thrown value with no string form", { cause: thrown }));
  });

  it("preserves Error instances without wrapping", () => {
    const original = new TypeError("type err");
    const r = captureResult(() => {
      throw original;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(original);
  });
});

describe("result — type narrowing", () => {
  it("narrows to error branch on ok: false", () => {
    const r: Result<string> = { ok: false, error: new Error("x") };
    if (!r.ok) {
      const _: Error = r.error;
      expect(_).toBeInstanceOf(Error);
    }
  });

  it("types the failure channel as the Error it always carries, refusing a caller-chosen failure type", () => {
    // @ts-expect-error -- captureResult takes no failure type: a thrown value is always converted to an Error.
    const r = captureResult<number, "timeout">(() => {
      throw "timeout";
    });
    expect(r).toEqual({ ok: false, error: new Error("timeout") });
  });

  it("narrows to data branch on ok: true", () => {
    const r: Result<string> = { ok: true, data: "hello" };
    if (r.ok) {
      const _: string = r.data;
      expect(_).toBe("hello");
    }
  });
});

describe("ok constructor", () => {
  it("returns { ok: true, data: undefined } when called with no argument", () => {
    expect(ok()).toEqual({ ok: true, data: undefined });
  });

  it("exposes an explicit undefined data property for the void overload", () => {
    const r = ok();
    expect(r.ok).toBe(true);
    expect("data" in r).toBe(true);
    if (r.ok) expect(r.data).toBeUndefined();
  });

  it("returns { ok: true, data } for a primitive", () => {
    expect(ok(42)).toEqual({ ok: true, data: 42 });
  });

  it("returns { ok: true, data } for an object", () => {
    const value = { a: 1 };
    const r = ok(value);
    expect(r).toEqual({ ok: true, data: { a: 1 } });
    if (r.ok) expect(r.data).toBe(value);
  });

  it("preserves falsy data values", () => {
    expect(ok(0)).toEqual({ ok: true, data: 0 });
    expect(ok("")).toEqual({ ok: true, data: "" });
    expect(ok(false)).toEqual({ ok: true, data: false });
    expect(ok(null)).toEqual({ ok: true, data: null });
  });
});

describe("err constructor", () => {
  it("returns { ok: false, error } for a reason-code string", () => {
    expect(err("cross-site")).toEqual({ ok: false, error: "cross-site" });
  });

  it("returns { ok: false, error } for a message list", () => {
    expect(err(["name is required"])).toEqual({ ok: false, error: ["name is required"] });
  });

  it("returns { ok: false, error } for an Error instance", () => {
    const boom = new Error("boom");
    const r = err(boom);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(boom);
  });
});

describe("GuardResult / ValidationResult narrowing", () => {
  it("narrows a GuardResult failure to its reason code via .ok", () => {
    const g: GuardResult<"missing" | "cross-site"> = err("missing");
    expect(g.ok).toBe(false);
    if (!g.ok) {
      const reason: "missing" | "cross-site" = g.error;
      expect(reason).toBe("missing");
    }
  });

  it("narrows a passing GuardResult to its void success branch via .ok", () => {
    const g: GuardResult = ok();
    expect(g.ok).toBe(true);
    if (g.ok) {
      expect(g.data).toBeUndefined();
    }
  });

  it("exposes .error as a readonly string[] on a ValidationResult failure", () => {
    const v: ValidationResult<{ name: string }> = err(["name is required", "name too short"]);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const messages: readonly string[] = v.error;
      expect(messages).toEqual(["name is required", "name too short"]);
    }
  });

  it("narrows a ValidationResult success to its data via .ok", () => {
    const v: ValidationResult<{ name: string }> = ok({ name: "Jane" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.data.name).toBe("Jane");
  });
});

describe("convertToError", () => {
  it("returns an Error instance unchanged", () => {
    const cause = new Error("original");
    expect(convertToError(cause)).toBe(cause);
  });

  it("wraps a thrown string into an Error with that message", () => {
    const wrapped = convertToError("plain string failure");
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe("plain string failure");
  });

  it("wraps a non-string, non-Error value into an Error", () => {
    const wrapped = convertToError({ code: 42 });
    expect(wrapped).toBeInstanceOf(Error);
    expect(typeof wrapped.message).toBe("string");
  });
});
