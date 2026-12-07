import { describe, expect, it } from "bun:test";

import { convertFormToObject } from "./to-object";
import type { ReadonlyFormData } from "./types";

/** A `ReadonlyFormData` over a fixed entry list, which unlike Bun's `FormData` yields the very `File` instance it was seeded with. */
function fakeFormData(entries: readonly [string, FormDataEntryValue][]): ReadonlyFormData {
  const matching = (name: string): FormDataEntryValue[] => entries.filter(([key]) => key === name).map(([, value]) => value);
  const fake: ReadonlyFormData = {
    get: (name) => matching(name)[0] ?? null,
    getAll: (name) => matching(name),
    has: (name) => matching(name).length > 0,
    entries: () => entries.values(),
    keys: () => entries.map(([key]) => key).values(),
    values: () => entries.map(([, value]) => value).values(),
    forEach: (callback, thisArg) => {
      for (const [key, value] of entries) callback.call(thisArg, value, key, fake);
    },
    [Symbol.iterator]: () => entries.values(),
  };
  return fake;
}

describe("convertFormToObject", () => {
  it("carries every entry the caller sent", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["name", "Jane"],
        ["email", "jane@example.com"],
      ]),
    );
    expect(body).toEqual({ name: "Jane", email: "jane@example.com" });
  });

  it("returns an empty bag for an empty form", () => {
    const body = convertFormToObject(fakeFormData([]));
    expect(Object.keys(body)).toEqual([]);
  });

  it("leaves an absent field absent rather than writing an empty string", () => {
    const body = convertFormToObject(fakeFormData([["name", "Jane"]]));
    expect(Object.keys(body)).toEqual(["name"]);
    expect(Object.hasOwn(body, "phone")).toBe(false);
    expect("phone" in body).toBe(false);
    expect(body.phone).toBeUndefined();
  });

  it("keeps a field submitted empty distinguishable from one not submitted at all", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["name", "Jane"],
        ["phone", ""],
      ]),
    );
    expect(Object.keys(body)).toEqual(["name", "phone"]);
    expect(body.phone).toBe("");
  });

  it("collects a repeated key into an array in submission order", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["tag", "a"],
        ["tag", "b"],
      ]),
    );
    expect(body.tag).toEqual(["a", "b"]);
  });

  it("keeps appending to the array for a key repeated more than twice", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["tag", "a"],
        ["tag", "b"],
        ["tag", "c"],
        ["tag", "d"],
      ]),
    );
    expect(body.tag).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves a single occurrence as a scalar rather than a one-element array", () => {
    const body = convertFormToObject(fakeFormData([["tag", "a"]]));
    expect(body.tag).toBe("a");
    expect(Array.isArray(body.tag)).toBe(false);
  });

  it("passes a File through as the same instance, uncoerced", () => {
    const file = new File(["hello"], "a.txt", { type: "text/plain" });
    const body = convertFormToObject(fakeFormData([["doc", file]]));
    expect(body.doc).toBe(file);
  });

  it("collects repeated File entries into an array of the same instances", () => {
    const first = new File(["one"], "1.txt");
    const second = new File(["two"], "2.txt");
    const body = convertFormToObject(
      fakeFormData([
        ["doc", first],
        ["doc", second],
      ]),
    );
    expect(body.doc).toEqual([first, second]);
    expect((body.doc as File[])[0]).toBe(first);
    expect((body.doc as File[])[1]).toBe(second);
  });

  it("preserves a File's name, size and bytes through a real FormData", async () => {
    const formData = new FormData();
    formData.append("doc", new File(["hello"], "a.txt", { type: "text/plain" }));
    const body = convertFormToObject(formData);

    expect(body.doc instanceof File).toBe(true);
    const doc = body.doc as File;
    expect(doc.name).toBe("a.txt");
    expect(doc.size).toBe(5);
    expect(await doc.text()).toBe("hello");
  });

  it("returns a bag with no prototype at all", () => {
    const body = convertFormToObject(fakeFormData([["name", "Jane"]]));
    expect(Object.getPrototypeOf(body)).toBe(null);
  });

  it("keeps the bag prototype-less even when the form is empty", () => {
    expect(Object.getPrototypeOf(convertFormToObject(fakeFormData([])))).toBe(null);
  });

  it("gives a caller-sent __proto__ an own key instead of mutating a prototype", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["name", "Jane"],
        ["__proto__", "polluted"],
      ]),
    );

    expect(Object.hasOwn(body, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(body, "__proto__")?.value).toBe("polluted");
    expect(Object.getPrototypeOf(body)).toBe(null);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it("reports a field named after an Object.prototype member as absent when it was not sent", () => {
    const body = convertFormToObject(fakeFormData([["name", "Jane"]]));
    for (const inherited of ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"]) {
      expect(body[inherited]).toBeUndefined();
      expect(inherited in body).toBe(false);
    }
  });

  it("carries a submitted field named after an Object.prototype member as the submitted value", () => {
    const body = convertFormToObject(fakeFormData([["constructor", "Acme Builders"]]));
    expect(body.constructor).toBe("Acme Builders");
  });

  it("omits every name in the drop set", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["_csrf", "tok"],
        ["name", "Jane"],
        ["draft", ""],
      ]),
      { drop: new Set(["_csrf", "draft"]) },
    );
    expect(Object.keys(body)).toEqual(["name"]);
  });

  it("drops every occurrence of a repeated dropped key", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["_csrf", "a"],
        ["_csrf", "b"],
        ["name", "Jane"],
      ]),
      { drop: new Set(["_csrf"]) },
    );
    expect(Object.keys(body)).toEqual(["name"]);
  });

  it("treats a drop set naming a field nobody sent as a no-op", () => {
    const body = convertFormToObject(fakeFormData([["name", "Jane"]]), { drop: new Set(["cf-turnstile-response"]) });
    expect(body).toEqual({ name: "Jane" });
  });

  it("keeps every entry when no drop set is supplied", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["_csrf", "tok"],
        ["name", "Jane"],
      ]),
    );
    expect(Object.keys(body)).toEqual(["_csrf", "name"]);
  });

  it("keeps every entry when the drop set is empty", () => {
    const body = convertFormToObject(
      fakeFormData([
        ["_csrf", "tok"],
        ["name", "Jane"],
      ]),
      { drop: new Set() },
    );
    expect(Object.keys(body)).toEqual(["_csrf", "name"]);
  });
});
