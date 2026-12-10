import { describe, expect, it } from "bun:test";

import { installLoopbackLookup } from "./loopback";

type LookupHost = Parameters<typeof installLoopbackLookup>[0];

const ANSWER = { address: "192.0.2.1", family: 4 };

function createFakeLookupHost() {
  const calls: { hostname: string; options: unknown }[] = [];
  const dnsWithPromisesLookupOnly = {
    promises: {
      lookup: async (hostname: string, options?: unknown) => {
        calls.push({ hostname, options });
        return ANSWER;
      },
    },
  };
  const host = dnsWithPromisesLookupOnly as unknown as NonNullable<LookupHost>;
  return { host, calls, lookup: (hostname: string, options?: unknown) => host.promises.lookup(hostname, options as never) };
}

describe("installLoopbackLookup", () => {
  for (const hostname of ["app.localhost", "a.b.localhost", "localhost", "APP.LOCALHOST", "Localhost"]) {
    it(`delegates ${hostname} as localhost, passing the options and the answer through`, async () => {
      const { host, calls, lookup } = createFakeLookupHost();
      installLoopbackLookup(host);
      const options = { all: false, family: 4 };
      const answer = await lookup(hostname, options);
      expect([calls.length, calls[0]?.hostname, calls[0]?.options === options, answer === ANSWER]).toEqual([1, "localhost", true, true]);
    });
  }

  for (const hostname of ["example.com", "localhost.example.com", "notlocalhost", "localhost-app.test"]) {
    it(`delegates ${hostname} unchanged`, async () => {
      const { host, calls, lookup } = createFakeLookupHost();
      installLoopbackLookup(host);
      const options = { all: true };
      await lookup(hostname, options);
      expect([calls.length, calls[0]?.hostname, calls[0]?.options === options]).toEqual([1, hostname, true]);
    });
  }

  it("leaves the same wrapper on a second install, and one lookup calls the original once", async () => {
    const { host, calls, lookup } = createFakeLookupHost();
    const original = host.promises.lookup;
    installLoopbackLookup(host);
    const wrapper = host.promises.lookup;
    installLoopbackLookup(host);
    await lookup("app.localhost");
    expect([wrapper !== original, host.promises.lookup === wrapper, calls.map((call) => call.hostname)]).toEqual([true, true, ["localhost"]]);
  });
});
