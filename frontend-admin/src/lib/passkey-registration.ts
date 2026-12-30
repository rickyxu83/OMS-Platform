import {
  OPTIONS_REQUEST_TIMEOUT_MS,
  PasskeyTimeoutError,
  REGISTRATION_TIMEOUT_MS,
  VERIFY_REQUEST_TIMEOUT_MS,
  runWithAbortTimeout,
  runWithCeremonyTimeout,
} from "./passkey-ceremony.ts";

/**
 * 通行密钥登记（WebAuthn create）预取与同步唤起辅助：
 * - 弹窗打开时后台预取 register/options（不触碰 WebAuthn 仪式），让点击「登记本设备」时
 *   有新鲜 options 可立即在同一用户手势同步调用栈内调用 startRegistration（内部直达 navigator.credentials.create），
 *   避免 Android Chrome/Credential Manager 因手势后跨网络 await 导致的激活窗口问题；
 * - challenge 一次性语义：被取走发起仪式的 options 立即从缓存移除，成功/失败均不复用；
 * - 与登录页 createPasskeyCeremonyCoordinator 完全独立，不改动其 Safari conditional 协调逻辑。
 */

export const REGISTRATION_PREFETCH_MAX_AGE_MS = 60_000; // 服务端 challenge TTL 5 分钟，预取缓存限制 60 秒内使用

export interface RegistrationOptionsPayload {
  challengeToken: string;
  publicKey: any;
}

export interface PasskeyRegistrationDeps<TResponse = any> {
  fetchOptions: (signal: AbortSignal) => Promise<RegistrationOptionsPayload>;
  startRegistration: (optionsJSON: any) => Promise<TResponse>;
  verifyRegistration: (challengeToken: string, response: TResponse, signal: AbortSignal) => Promise<any>;
  cancelCeremony: () => void;
  prefetchMaxAgeMs?: number;
  optionsTimeoutMs?: number;
  ceremonyTimeoutMs?: number;
  verifyTimeoutMs?: number;
  now?: () => number;
}

export function createPasskeyRegistrationHelper(deps: PasskeyRegistrationDeps) {
  const prefetchMaxAgeMs = deps.prefetchMaxAgeMs ?? REGISTRATION_PREFETCH_MAX_AGE_MS;
  const optionsTimeoutMs = deps.optionsTimeoutMs ?? OPTIONS_REQUEST_TIMEOUT_MS;
  const ceremonyTimeoutMs = deps.ceremonyTimeoutMs ?? REGISTRATION_TIMEOUT_MS;
  const verifyTimeoutMs = deps.verifyTimeoutMs ?? VERIFY_REQUEST_TIMEOUT_MS;
  const now = deps.now ?? (() => Date.now());

  let cache: { options: RegistrationOptionsPayload; fetchedAt: number } | null = null;
  let inFlight: { promise: Promise<RegistrationOptionsPayload>; controller: AbortController } | null = null;
  let activeRun: Promise<void> | null = null;

  function isFresh(fetchedAt: number) {
    return now() - fetchedAt < prefetchMaxAgeMs;
  }

  function requestOptions(controller: AbortController): Promise<RegistrationOptionsPayload> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const raced = Promise.race([
      deps.fetchOptions(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new PasskeyTimeoutError());
        }, optionsTimeoutMs);
      }),
    ]);
    // 防超时后晚到 reject 触发 unhandledRejection
    raced.catch(() => {});
    return raced.finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  function fetchFresh(): Promise<RegistrationOptionsPayload> {
    if (inFlight) return inFlight.promise;
    const controller = new AbortController();
    const isCurrentRequest = (): boolean => Boolean(inFlight && inFlight.controller === controller);
    const clearCurrentRequest = (): void => {
      if (isCurrentRequest()) inFlight = null;
    };
    const promise = (async () => {
      try {
        const options = await requestOptions(controller);
        if (!controller.signal.aborted && isCurrentRequest()) {
          cache = { options, fetchedAt: now() };
        }
        return options;
      } finally {
        clearCurrentRequest();
      }
    })();
    promise.catch(() => {});
    inFlight = { promise, controller };
    return promise;
  }

  /** 后台预取：只拉取 options 不碰 WebAuthn 仪式；失败静默，点击时可回退现场拉取 */
  function prefetch(): void {
    if (cache && isFresh(cache.fetchedAt)) return;
    if (inFlight) return;
    fetchFresh().catch(() => {});
  }

  /** 使缓存失效并中止在途的 HTTP 预取（不影响正在进行的 WebAuthn 仪式，仪式取消走 cancelCeremony） */
  function invalidate(): void {
    cache = null;
    if (inFlight) {
      const controller = inFlight.controller;
      inFlight = null;
      controller.abort();
    }
  }

  function dispose(): void {
    invalidate();
  }

  /** 同步取出未过期预取并立即消费缓存（防同一 challenge 被二次使用） */
  function takePrefetched(): RegistrationOptionsPayload | null {
    if (cache && isFresh(cache.fetchedAt)) {
      const taken = cache.options;
      cache = null;
      return taken;
    }
    if (cache && !isFresh(cache.fetchedAt)) cache = null;
    return null;
  }

  /**
   * 执行一次登记。注意：本函数在调用当刻同步执行到首次 startRegistration（有新鲜预取时），
   * 因此调用方应在点击事件处理函数里直接调用，不要在调用前先 await 其他请求。
   */
  async function runRegistration(): Promise<void> {
    if (activeRun) return activeRun;

    const run = (async () => {
      // 同步中止可能残留的旧仪式（与原实现一致，防 Safari 并发冲突）
      deps.cancelCeremony();

      const prefetched = takePrefetched();
      let options: RegistrationOptionsPayload | null = null;
      try {
        let startPromise: Promise<any>;
        if (prefetched) {
          options = prefetched;
          // 同步调用：startRegistration 内部在首个 await 前同步调用 navigator.credentials.create
          startPromise = deps.startRegistration(options.publicKey);
        } else {
          options = await fetchFresh();
          startPromise = deps.startRegistration(options.publicKey);
        }

        const response = await runWithCeremonyTimeout(
          startPromise,
          ceremonyTimeoutMs,
          () => deps.cancelCeremony(),
        );

        await runWithAbortTimeout(
          (signal) => deps.verifyRegistration(options!.challengeToken, response, signal),
          verifyTimeoutMs,
        );
      } finally {
        if (options && cache?.options.challengeToken === options.challengeToken) {
          cache = null;
        }
      }
    })();

    activeRun = run.finally(() => {
      activeRun = null;
    });
    return activeRun;
  }

  return {
    prefetch,
    invalidate,
    dispose,
    takePrefetched,
    runRegistration,
  };
}
