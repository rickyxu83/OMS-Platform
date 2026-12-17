import assert from "node:assert/strict";
import test from "node:test";
import {
  PasskeyTimeoutError,
  createPasskeyCeremonyCoordinator,
  isSilentPasskeyFallbackError,
  runWithCeremonyTimeout,
} from "../src/lib/passkey-ceremony.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("发起显式登录前先同步中止 conditional 仪式并等待其收敛，再调用显式 startAuthentication", async () => {
  const events: string[] = [];
  const conditionalAuth = deferred<any>();
  let explicitCalled = false;

  const coordinator = createPasskeyCeremonyCoordinator({
    conditionalSettleWaitMs: 200,
    explicitTimeoutMs: 500,
    startAuthentication: async ({ useBrowserAutofill }) => {
      if (useBrowserAutofill) {
        events.push("conditional:start");
        return conditionalAuth.promise;
      }
      explicitCalled = true;
      events.push("explicit:start");
      return { id: "cred-explicit" };
    },
    cancelCeremony: () => {
      events.push("cancelCeremony");
      // 模拟 Safari 收到 abort 后在下一轮微任务/定时器释放 conditional 仪式
      setTimeout(() => {
        events.push("conditional:aborted");
        const err = new Error("Aborted");
        err.name = "AbortError";
        conditionalAuth.reject(err);
      }, 20);
    },
  });

  // 1. 先挂起 conditional 自动填充
  const conditionalRun = coordinator.startConditional({
    fetchOptions: async () => ({
      challengeToken: "cond-token",
      publicKey: { challenge: "c1", allowCredentials: [] },
    }),
    verify: async () => ({ user: { id: 1 } }),
    onAuthenticated: () => {
      events.push("conditional:authed");
    },
    onError: () => {
      events.push("conditional:error");
    },
  });

  // 等待 conditional:start 真正挂起
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(events, ["conditional:start"]);

  // 2. 用户点击「继续」发起显式登录
  const result = await coordinator.runExplicitAuthentication({
    fetchOptions: async () => {
      events.push("explicit:fetchOptions");
      return {
        challengeToken: "exp-token",
        publicKey: { challenge: "c2", allowCredentials: [{ id: "cred-1" }] },
      };
    },
    verify: async (token, resp) => {
      events.push(`explicit:verify:${token}:${resp.id}`);
      return { user: { id: 7 } };
    },
    onVerifiedStart: () => {
      events.push("explicit:transition");
    },
  });

  await conditionalRun;

  assert.equal(explicitCalled, true);
  assert.deepEqual(result, { status: "authenticated", verifyResult: { user: { id: 7 } } });
  // 关键断言：cancelCeremony 同步先于 explicit:fetchOptions，且 conditional:aborted 先于 explicit:start
  assert.ok(events.indexOf("cancelCeremony") < events.indexOf("explicit:fetchOptions"));
  assert.ok(events.indexOf("conditional:aborted") < events.indexOf("explicit:start"));
  assert.equal(events.includes("conditional:authed"), false);
});

test("conditional 的 options 请求尚未返回时点继续：中止该请求并阻止迟到响应反手启动 conditional", async () => {
  const conditionalOptions = deferred<{ challengeToken: string; publicKey: any }>();
  let conditionalSignalAborted = false;
  let conditionalAuthStarted = false;

  const coordinator = createPasskeyCeremonyCoordinator({
    conditionalSettleWaitMs: 50,
    explicitTimeoutMs: 500,
    startAuthentication: async ({ useBrowserAutofill }) => {
      if (useBrowserAutofill) {
        conditionalAuthStarted = true;
        return new Promise(() => {});
      }
      return { id: "cred-explicit" };
    },
    cancelCeremony: () => {},
  });

  const condPromise = coordinator.startConditional({
    fetchOptions: async (signal) => {
      signal.addEventListener("abort", () => {
        conditionalSignalAborted = true;
      });
      return conditionalOptions.promise;
    },
    verify: async () => ({ ok: true }),
    onAuthenticated: () => {},
  });

  // 在 conditional options 还没回来时用户直接点继续
  const explicitResult = await coordinator.runExplicitAuthentication({
    fetchOptions: async () => ({
      challengeToken: "exp-token",
      publicKey: { challenge: "c2", allowCredentials: [{ id: "cred-1" }] },
    }),
    verify: async () => ({ ok: true }),
  });

  // 即使迟到的 conditional options 随后 resolve，也绝不能再启动 conditional startAuthentication
  conditionalOptions.resolve({
    challengeToken: "late-cond",
    publicKey: { challenge: "late", allowCredentials: [] },
  });
  await condPromise;

  assert.equal(conditionalSignalAborted, true);
  assert.equal(conditionalAuthStarted, false);
  assert.equal(explicitResult.status, "authenticated");
});

test("显式 startAuthentication 在 Safari 永久挂起时触发超时、自动 cancelCeremony 并归类为静默落密码步", async () => {
  let cancelCount = 0;

  const coordinator = createPasskeyCeremonyCoordinator({
    explicitTimeoutMs: 60,
    startAuthentication: () => new Promise(() => {}), // 永不 resolve/reject，模拟 Safari 卡死
    cancelCeremony: () => {
      cancelCount += 1;
    },
  });

  await assert.rejects(
    () =>
      coordinator.runExplicitAuthentication({
        fetchOptions: async () => ({
          challengeToken: "exp-token",
          publicKey: { challenge: "c2", allowCredentials: [{ id: "cred-1" }] },
        }),
        verify: async () => ({ ok: true }),
      }),
    (err: any) => {
      assert.ok(err instanceof PasskeyTimeoutError);
      assert.equal(isSilentPasskeyFallbackError(err), true);
      return true;
    },
  );

  // 第 1 次是开始前清理 conditional，第 2 次是超时回调强制中止卡死的显式仪式
  assert.equal(cancelCount, 2);
});

test("options 接口超时同样抛出 PasskeyTimeoutError 并可静默落密码步", async () => {
  const coordinator = createPasskeyCeremonyCoordinator({
    optionsTimeoutMs: 50,
    startAuthentication: async () => ({ id: "never" }),
    cancelCeremony: () => {},
  });

  await assert.rejects(
    () =>
      coordinator.runExplicitAuthentication({
        fetchOptions: (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => {
              const e = new Error("aborted");
              e.name = "AbortError";
              reject(e);
            });
          }),
        verify: async () => ({ ok: true }),
      }),
    (err: any) => err instanceof PasskeyTimeoutError && isSilentPasskeyFallbackError(err),
  );
});

test("账号未登记通行密钥（allowCredentials 为空）直接返回 no_credentials，不唤起认证器", async () => {
  let startAuthCalls = 0;
  const coordinator = createPasskeyCeremonyCoordinator({
    startAuthentication: async () => {
      startAuthCalls += 1;
      return { id: "should-not-run" };
    },
    cancelCeremony: () => {},
  });

  const outcome = await coordinator.runExplicitAuthentication({
    fetchOptions: async () => ({
      challengeToken: "empty",
      publicKey: { challenge: "c0", allowCredentials: [] },
    }),
    verify: async () => ({ ok: true }),
  });

  assert.deepEqual(outcome, { status: "no_credentials" });
  assert.equal(startAuthCalls, 0);
});

test("Chrome/Safari conditional 自动填充正常选择凭证时流程保持不变", async () => {
  let authedPayload: any = null;
  let transitionCalled = false;

  const coordinator = createPasskeyCeremonyCoordinator({
    startAuthentication: async ({ useBrowserAutofill }) => {
      assert.equal(useBrowserAutofill, true);
      return { id: "cred-autofill" };
    },
    cancelCeremony: () => {},
  });

  await coordinator.startConditional({
    fetchOptions: async () => ({
      challengeToken: "cond-tok",
      publicKey: { challenge: "c1", allowCredentials: [] },
    }),
    verify: async (token, resp) => ({ token, credId: resp.id }),
    onVerifiedStart: () => {
      transitionCalled = true;
    },
    onAuthenticated: (res) => {
      authedPayload = res;
    },
  });

  assert.equal(transitionCalled, true);
  assert.deepEqual(authedPayload, { token: "cond-tok", credId: "cred-autofill" });
});

test("runWithCeremonyTimeout 登记超时会触发 cancelCeremony，isSilentPasskeyFallbackError 区分业务报错", async () => {
  let cancelled = false;
  await assert.rejects(
    () => runWithCeremonyTimeout(new Promise(() => {}), 40, () => { cancelled = true; }),
    (err: any) => err instanceof PasskeyTimeoutError,
  );
  assert.equal(cancelled, true);

  assert.equal(isSilentPasskeyFallbackError({ name: "NotAllowedError" }), true);
  assert.equal(isSilentPasskeyFallbackError({ name: "AbortError" }), true);
  assert.equal(isSilentPasskeyFallbackError({ code: "ERROR_CEREMONY_ABORTED" }), true);
  assert.equal(isSilentPasskeyFallbackError({ cause: { name: "NotAllowedError" } }), true);
  assert.equal(isSilentPasskeyFallbackError(new Error("操作过于频繁，请稍后再试")), false);
});
