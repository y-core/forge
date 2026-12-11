import { describe, expect, it } from "bun:test";

import { ok } from "../../../result/result";
import { createFakeAuthServicesResolver } from "../../web/web.fixture";
import { createAuthBackChannelService } from "./back-channel";
import { createAuthBackChannelEntrypoint } from "./entrypoint";
import type { AuthBackChannelCall, AuthBackChannelService } from "./types";

interface FakeEnv {
  readonly DB: string;
}

const ENV: FakeEnv = { DB: "d1" };

abstract class FakeEntrypoint {
  readonly constructedWith: readonly [ExecutionContext, FakeEnv];

  constructor(ctx: ExecutionContext, env: FakeEnv) {
    this.constructedWith = [ctx, env];
  }
}

function createFakeContext() {
  const deferred: Promise<unknown>[] = [];
  const ctx = { waitUntil: (work: Promise<unknown>) => void deferred.push(work), passThroughOnException() {} } as unknown as ExecutionContext;
  return { ctx, deferred };
}

interface RecordedCall {
  readonly method: string;
  readonly input: unknown;
  readonly call: AuthBackChannelCall<FakeEnv>;
}

function createFakeRecordingService() {
  const calls: RecordedCall[] = [];
  const answering = (method: string) => (input: unknown, call: AuthBackChannelCall<FakeEnv>) => {
    calls.push({ method, input, call });
    return Promise.resolve(ok({ method }) as never);
  };
  const service: AuthBackChannelService<FakeEnv> = {
    token: answering("token"),
    resolve: answering("resolve"),
    revoke: answering("revoke"),
    deletions: answering("deletions"),
    userExists: answering("userExists"),
  };
  return { service, calls };
}

const METHODS = [
  { method: "token", input: { code: "c-1" } },
  { method: "resolve", input: { hash: "h-2" } },
  { method: "revoke", input: { hash: "h-3" } },
  { method: "deletions", input: { since: 4 } },
  { method: "userExists", input: { userId: "u-5" } },
] as const;

function construct(env: FakeEnv = ENV) {
  const { service, calls } = createFakeRecordingService();
  const { ctx, deferred } = createFakeContext();
  const AuthBackChannel = createAuthBackChannelEntrypoint(FakeEntrypoint, service);
  return { instance: new AuthBackChannel(ctx, env), ctx, deferred, calls, AuthBackChannel };
}

describe("createAuthBackChannelEntrypoint", () => {
  it("delegates every method of the real back-channel service, and declares no other", () => {
    const real = createAuthBackChannelService({ db: () => ({}) as never, services: createFakeAuthServicesResolver() });
    const { AuthBackChannel } = construct();
    const declared = Object.getOwnPropertyNames(AuthBackChannel.prototype).filter((name) => name !== "constructor");
    expect(declared.toSorted()).toEqual(Object.keys(real).toSorted());
  });

  it.each(METHODS)("hands $method its input, the constructed env and a waitUntil deferring to the context", async ({ method, input }) => {
    const { instance, deferred, calls } = construct();
    await instance[method](input);
    const work = Promise.resolve("deferred");
    const [recorded] = calls;
    recorded?.call.waitUntil(work);
    expect([calls.length, recorded?.method, recorded?.input, deferred.length]).toEqual([1, method, input, 1]);
    expect(recorded?.call.env).toBe(ENV);
    expect(deferred[0]).toBe(work);
  });

  it.each([{ method: "token" }, { method: "userExists" }] as const)("answers what the service answered for $method", async ({ method }) => {
    const { instance } = construct();
    expect(await instance[method]({})).toEqual(ok({ method }) as never);
  });

  it("declares no fetch handler", () => {
    const { instance } = construct();
    expect("fetch" in instance).toBe(false);
  });

  it("extends the base it is given, constructed with the call's context and env", () => {
    const { instance, ctx } = construct();
    expect(instance).toBeInstanceOf(FakeEntrypoint);
    const { constructedWith } = instance as unknown as FakeEntrypoint;
    expect(constructedWith[0]).toBe(ctx);
    expect(constructedWith[1]).toBe(ENV);
  });

  it("hands each instance's own env to the service, sharing no call state between instances", async () => {
    const { service, calls } = createFakeRecordingService();
    const AuthBackChannel = createAuthBackChannelEntrypoint(FakeEntrypoint, service);
    const first: FakeEnv = { DB: "first" };
    const second: FakeEnv = { DB: "second" };
    const firstInstance = new AuthBackChannel(createFakeContext().ctx, first);
    const secondInstance = new AuthBackChannel(createFakeContext().ctx, second);
    await secondInstance.revoke({});
    await firstInstance.revoke({});
    expect(calls.map((recorded) => recorded.call.env)).toEqual([second, first]);
  });
});
