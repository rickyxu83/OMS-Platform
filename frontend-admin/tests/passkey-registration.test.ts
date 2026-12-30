import assert from "node:assert/strict";
import test from "node:test";
import { PasskeyTimeoutError } from "../src/lib/passkey-ceremony.ts";
import {
  createPasskeyRegistrationHelper,
  getPasskeyRegistrationErrorInfo,
  isPasskeyAlreadyRegisteredError,
  serializePasskeyErrorChain,
} from "../src/lib/passkey-registration.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("预取就绪：点击调用的同一同步调用栈内立即调用 startRegistration，不再发起 options 网络请求", async () => {
  const events: string[] = [];
  let clock = 1000;
  let fetchCount = 0;
  const helper = createPasskeyRegistrationHelper({
    now: () => clock,
    fetchOptions: async () => {
      fetchCount += 1;
      events.push("fetchOptions");
      return { challengeToken: "ch-1", publicKey: { challenge: "pub-1" } };
    },
    startRegistration: (optionsJSON: any) => {
      events.push(`startRegistration:${optionsJSON.challenge}`);
      return Promise.resolve({ id: "new-cred" });
    },
    verifyRegistration: async (token: string) => {
      events.push(`verify:${token}`);
      return { ok: true };
    },
    cancelCeremony: () => { events.push("cancelCeremony"); },
  });

  helper.prefetch();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetchCount, 1);

  const running = helper.runRegistration();
  // 关键断言：在 await 任何微任务之前，startRegistration 已经在同一同步栈内被调用
  assert.deepEqual(events, ["fetchOptions", "cancelCeremony", "startRegistration:pub-1"]);

  await running;
  assert.equal(fetchCount, 1);
  assert.ok(events.includes("verify:ch-1"));
});

test("challenge 一次性：被预取消费的 options 不会在第二次登记中复用", async () => {
  let counter = 0;
  const tokens: string[] = [];
  const helper = createPasskeyRegistrationHelper({
    fetchOptions: async () => {
      counter += 1;
      return { challengeToken: `ch-${counter}`, publicKey: { challenge: `pub-${counter}` } };
    },
    startRegistration: async () => ({ id: "cred" }),
    verifyRegistration: async (token: string) => { tokens.push(token); return { ok: true }; },
    cancelCeremony: () => {},
  });

  helper.prefetch();
  await new Promise((r) => setTimeout(r, 0));
  await helper.runRegistration();
  await helper.runRegistration();
  assert.deepEqual(tokens, ["ch-1", "ch-2"]);
});

test("预取超过 maxAge 视为过期：点击时重新拉取新 options", async () => {
  let clock = 0;
  const tokens: string[] = [];
  let seq = 0;
  const helper = createPasskeyRegistrationHelper({
    now: () => clock,
    prefetchMaxAgeMs: 60_000,
    fetchOptions: async () => {
      seq += 1;
      return { challengeToken: `ch-${seq}`, publicKey: {} };
    },
    startRegistration: async () => ({ id: "c" }),
    verifyRegistration: async (token: string) => { tokens.push(token); return {}; },
    cancelCeremony: () => {},
  });

  helper.prefetch();
  await new Promise((r) => setTimeout(r, 0));
  clock = 61_000; // 超过 60s 预取有效期
  await helper.runRegistration();
  assert.deepEqual(tokens, ["ch-2"]);
});

test("预取请求在途时点击：复用同一个在途 HTTP 请求，不重复拉取 options", async () => {
  const pending = deferred<{ challengeToken: string; publicKey: any }>();
  let fetchCount = 0;
  const helper = createPasskeyRegistrationHelper({
    fetchOptions: () => { fetchCount += 1; return pending.promise; },
    startRegistration: async () => ({ id: "c" }),
    verifyRegistration: async () => ({ ok: true }),
    cancelCeremony: () => {},
  });

  helper.prefetch();
  const running = helper.runRegistration();
  setTimeout(() => pending.resolve({ challengeToken: "shared", publicKey: {} }), 10);
  await running;
  assert.equal(fetchCount, 1);
});

test("后台预取失败静默（无 unhandledRejection），点击时自动回退现场拉取并成功", async () => {
  let fetchCount = 0;
  const helper = createPasskeyRegistrationHelper({
    fetchOptions: async () => {
      fetchCount += 1;
      if (fetchCount === 1) throw new Error("network down");
      return { challengeToken: "ok-token", publicKey: {} };
    },
    startRegistration: async () => ({ id: "c" }),
    verifyRegistration: async (token: string) => ({ token }),
    cancelCeremony: () => {},
  });

  helper.prefetch();
  await new Promise((r) => setTimeout(r, 10));
  await helper.runRegistration();
  assert.equal(fetchCount, 2);
});

test("invalidate/dispose 中止在途 HTTP 预取且迟到响应不污染缓存", async () => {
  const pending = deferred<{ challengeToken: string; publicKey: any }>();
  let observedSignal: AbortSignal | null = null;
  let nextToken = 1;
  const tokens: string[] = [];
  const helper = createPasskeyRegistrationHelper({
    fetchOptions: (signal) => {
      if (nextToken === 1) {
        nextToken += 1;
        observedSignal = signal;
        return pending.promise;
      }
      return Promise.resolve({ challengeToken: "fresh-token", publicKey: {} });
    },
    startRegistration: async () => ({ id: "c" }),
    verifyRegistration: async (token: string) => { tokens.push(token); return {}; },
    cancelCeremony: () => {},
  });

  helper.prefetch();
  helper.dispose();
  assert.equal(observedSignal?.aborted, true);
  pending.resolve({ challengeToken: "stale-token", publicKey: {} });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(observedSignal?.aborted, true);
  await helper.runRegistration();
  assert.deepEqual(tokens, ["fresh-token"]);
});

test("仪式超时触发 cancelCeremony 并抛 PasskeyTimeoutError（沿用超时兜底）", async () => {
  let cancelled = 0;
  const helper = createPasskeyRegistrationHelper({
    ceremonyTimeoutMs: 20,
    fetchOptions: async () => ({ challengeToken: "t", publicKey: {} }),
    startRegistration: () => new Promise(() => {}),
    verifyRegistration: async () => ({}),
    cancelCeremony: () => { cancelled += 1; },
  });

  await assert.rejects(helper.runRegistration(), (err: any) => err instanceof PasskeyTimeoutError);
  assert.ok(cancelled >= 2); // 首次清理 1 次 + 超时 onTimeout 1 次
});

test("isPasskeyAlreadyRegisteredError：准确识别查重命中，不混淆用户取消或超时", () => {
  assert.equal(isPasskeyAlreadyRegisteredError({ name: "InvalidStateError", code: "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED", cause: { name: "InvalidStateError", code: "11" } }), true);
  assert.equal(isPasskeyAlreadyRegisteredError({ name: "WebAuthnError", cause: { name: "InvalidStateError" } }), true);
  assert.equal(isPasskeyAlreadyRegisteredError({ name: "NotAllowedError", code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY", cause: { name: "NotAllowedError" } }), false);
  assert.equal(isPasskeyAlreadyRegisteredError(new PasskeyTimeoutError()), false);
  assert.equal(isPasskeyAlreadyRegisteredError(null), false);
  assert.equal(isPasskeyAlreadyRegisteredError(undefined), false);
});

test("错误诊断采集：准确标记 phase、耗时、非敏感元数据与 cause 链（不改动原 error）", async () => {
  const nativeErr: any = new Error("Android native cancel");
  nativeErr.name = "NotAllowedError";
  const wrappedErr: any = new Error("wrapped passkey error");
  wrappedErr.name = "NotAllowedError";
  wrappedErr.code = "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY";
  wrappedErr.cause = nativeErr;
  Object.freeze(wrappedErr); // 冻结对象也不影响 WeakMap 采集

  const helper = createPasskeyRegistrationHelper({
    fetchOptions: async () => ({ challengeToken: "t", publicKey: { rp: { id: "oms.tinypanel.de" }, authenticatorSelection: { userVerification: "required", residentKey: "preferred" }, excludeCredentials: [{ id: "x", transports: ["hybrid"] }, { id: "y" }] } }),
    startRegistration: () => Promise.reject(wrappedErr),
    verifyRegistration: async () => ({}),
    cancelCeremony: () => {},
  });

  await assert.rejects(helper.runRegistration(), (err: any) => err === wrappedErr);
  const info = getPasskeyRegistrationErrorInfo(wrappedErr);
  assert.ok(info);
  assert.equal(info!.phase, "startRegistration");
  assert.equal(info!.excludeCount, 2);
  assert.equal(info!.transportsArrayCount, 1);
  assert.equal(info!.rpId, "oms.tinypanel.de");

  const chain = serializePasskeyErrorChain(wrappedErr);
  assert.equal(chain.length, 2);
  assert.equal(chain[0].code, "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY");
  assert.equal(chain[1].name, "NotAllowedError");
  assert.equal(chain[1].message, "Android native cancel");

  // options 阶段失败
  const helperOpt = createPasskeyRegistrationHelper({
    fetchOptions: async () => { throw new Error("options 500"); },
    startRegistration: async () => ({}),
    verifyRegistration: async () => ({}),
    cancelCeremony: () => {},
  });
  let optErr: any = null;
  try { await helperOpt.runRegistration(); } catch (e) { optErr = e; }
  assert.equal(getPasskeyRegistrationErrorInfo(optErr)?.phase, "options");

  // verify 阶段失败
  const helperVerify = createPasskeyRegistrationHelper({
    fetchOptions: async () => ({ challengeToken: "t", publicKey: {} }),
    startRegistration: async () => ({ id: "ok" }),
    verifyRegistration: async () => { throw new Error("verify 400"); },
    cancelCeremony: () => {},
  });
  let verErr: any = null;
  try { await helperVerify.runRegistration(); } catch (e) { verErr = e; }
  assert.equal(getPasskeyRegistrationErrorInfo(verErr)?.phase, "verify");
});

test("并发重复点击防重入：同一时刻只跑一次登记仪式", async () => {
  let startCount = 0;
  const helper = createPasskeyRegistrationHelper({
    fetchOptions: async () => ({ challengeToken: "t", publicKey: {} }),
    startRegistration: async () => {
      startCount += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { id: "c" };
    },
    verifyRegistration: async () => ({}),
    cancelCeremony: () => {},
  });

  await Promise.all([helper.runRegistration(), helper.runRegistration()]);
  assert.equal(startCount, 1);
});
