/**
 * 通行密钥（WebAuthn）仪式协调器：
 * 解决 Safari / WebKit 下 conditional mediation 自动填充与显式登录并存导致的永久卡死：
 * 1. 发起显式登录前先同步中止 conditional 仪式与在途 options 请求，并短暂等待 conditional 仪式退出（与显式 options 请求并行，不增加延迟）；
 * 2. 用代次号（generation）阻断「早先发起的 conditional options 迟到回来、反手覆盖显式仪式」的竞态；
 * 3. 为 options 请求、startAuthentication/startRegistration 与 verify 请求均提供超时兜底，超时立即调用 cancelCeremony() 释放浏览器 WebAuthn 锁并抛出 PasskeyTimeoutError。
 */

export const EXPLICIT_LOGIN_TIMEOUT_MS = 15_000;
export const OPTIONS_REQUEST_TIMEOUT_MS = 8_000;
export const VERIFY_REQUEST_TIMEOUT_MS = 10_000;
export const CONDITIONAL_SETTLE_WAIT_MS = 250;
export const REGISTRATION_TIMEOUT_MS = 45_000;

export class PasskeyTimeoutError extends Error {
  readonly code = "PASSKEY_TIMEOUT";
  constructor(message = "通行密钥验证超时") {
    super(message);
    this.name = "PasskeyTimeoutError";
  }
}

export function isSilentPasskeyFallbackError(error: any): boolean {
  if (!error) return false;
  const name = String(error?.name || "");
  const causeName = String(error?.cause?.name || "");
  const code = String(error?.code || "");
  if (
    name === "NotAllowedError"
    || name === "AbortError"
    || name === "PasskeyTimeoutError"
    || name === "InvalidStateError"
  ) {
    return true;
  }
  if (
    causeName === "NotAllowedError"
    || causeName === "AbortError"
    || causeName === "InvalidStateError"
  ) {
    return true;
  }
  if (code === "ERROR_CEREMONY_ABORTED" || code === "PASSKEY_TIMEOUT") {
    return true;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function runWithCeremonyTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        onTimeout?.();
      } catch { /* ignore cancel errors */ }
      reject(new PasskeyTimeoutError());
    }, timeoutMs);
  });

  // 防止原 promise 在超时后晚到 reject 触发 unhandledRejection
  promise.catch(() => {});

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (timedOut) {
      // 确保调用方感知到的就是超时，不残留定时器
    }
  }
}

export async function runWithAbortTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await work(controller.signal);
  } catch (err) {
    if (timedOut) throw new PasskeyTimeoutError();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export interface PasskeyLoginOptionsResponse {
  challengeToken: string;
  publicKey: any;
}

export interface PasskeyCeremonyDeps {
  startAuthentication: (options: { optionsJSON: any; useBrowserAutofill?: boolean }) => Promise<any>;
  cancelCeremony: () => void;
  conditionalSettleWaitMs?: number;
  explicitTimeoutMs?: number;
  optionsTimeoutMs?: number;
  verifyTimeoutMs?: number;
}

export type ExplicitPasskeyAuthResult<TVerify> =
  | { status: "no_credentials" }
  | { status: "authenticated"; verifyResult: TVerify };

export function createPasskeyCeremonyCoordinator(deps: PasskeyCeremonyDeps) {
  const conditionalSettleWaitMs = deps.conditionalSettleWaitMs ?? CONDITIONAL_SETTLE_WAIT_MS;
  const explicitTimeoutMs = deps.explicitTimeoutMs ?? EXPLICIT_LOGIN_TIMEOUT_MS;
  const optionsTimeoutMs = deps.optionsTimeoutMs ?? OPTIONS_REQUEST_TIMEOUT_MS;
  const verifyTimeoutMs = deps.verifyTimeoutMs ?? VERIFY_REQUEST_TIMEOUT_MS;

  let conditionalGeneration = 0;
  let conditionalFetchController: AbortController | null = null;
  let conditionalInFlight: Promise<void> | null = null;

  function abortConditionalSync(): Promise<void> | null {
    conditionalGeneration += 1;
    if (conditionalFetchController) {
      conditionalFetchController.abort();
      conditionalFetchController = null;
    }
    deps.cancelCeremony();
    return conditionalInFlight;
  }

  async function stopConditional(): Promise<void> {
    const pending = abortConditionalSync();
    if (pending) {
      await Promise.race([pending, sleep(conditionalSettleWaitMs)]);
    }
  }

  async function startConditional<TVerify>(params: {
    fetchOptions: (signal: AbortSignal) => Promise<PasskeyLoginOptionsResponse>;
    verify: (challengeToken: string, response: any, signal: AbortSignal) => Promise<TVerify>;
    onVerifiedStart?: () => void;
    onAuthenticated: (verifyResult: TVerify) => void;
    onError?: (error: unknown) => void;
  }): Promise<void> {
    const gen = ++conditionalGeneration;
    if (conditionalFetchController) {
      conditionalFetchController.abort();
    }
    const fetchController = new AbortController();
    conditionalFetchController = fetchController;

    try {
      const options = await params.fetchOptions(fetchController.signal);
      if (gen !== conditionalGeneration) return;
      if (conditionalFetchController === fetchController) {
        conditionalFetchController = null;
      }

      const authPromise = deps.startAuthentication({
        optionsJSON: options.publicKey,
        useBrowserAutofill: true,
      });

      const tracked = authPromise
        .then(() => {})
        .catch(() => {})
        .finally(() => {
          if (conditionalInFlight === tracked) {
            conditionalInFlight = null;
          }
        });
      conditionalInFlight = tracked;

      const response = await authPromise;
      if (gen !== conditionalGeneration) return;

      params.onVerifiedStart?.();
      const verifyResult = await runWithAbortTimeout(
        (signal) => params.verify(options.challengeToken, response, signal),
        verifyTimeoutMs,
      );
      if (gen !== conditionalGeneration) return;
      params.onAuthenticated(verifyResult);
    } catch (error) {
      if (conditionalFetchController === fetchController) {
        conditionalFetchController = null;
      }
      params.onError?.(error);
    }
  }

  async function runExplicitAuthentication<TVerify>(params: {
    fetchOptions: (signal: AbortSignal) => Promise<PasskeyLoginOptionsResponse>;
    verify: (challengeToken: string, response: any, signal: AbortSignal) => Promise<TVerify>;
    onVerifiedStart?: () => void;
  }): Promise<ExplicitPasskeyAuthResult<TVerify>> {
    // 1. 同步中止 conditional 仪式与在途 options 请求，避免 Safari 同 tick 并存卡死
    const pendingConditional = abortConditionalSync();
    const settleConditional = pendingConditional
      ? Promise.race([pendingConditional, sleep(conditionalSettleWaitMs)])
      : Promise.resolve();

    // 2. 与显式 options 请求并行等待 conditional 退出，既给 WebKit 释放 IPC 的窗口，又不增加额外等待
    const [options] = await Promise.all([
      runWithAbortTimeout((signal) => params.fetchOptions(signal), optionsTimeoutMs),
      settleConditional,
    ]);

    if (!(options?.publicKey?.allowCredentials || []).length) {
      return { status: "no_credentials" };
    }

    // 3. 发起显式生物识别并加超时兜底（默认 15s）：超时强制 cancelCeremony 并抛出 PasskeyTimeoutError
    const response = await runWithCeremonyTimeout(
      deps.startAuthentication({ optionsJSON: options.publicKey }),
      explicitTimeoutMs,
      () => deps.cancelCeremony(),
    );

    params.onVerifiedStart?.();

    const verifyResult = await runWithAbortTimeout(
      (signal) => params.verify(options.challengeToken, response, signal),
      verifyTimeoutMs,
    );

    return { status: "authenticated", verifyResult };
  }

  function dispose(): void {
    abortConditionalSync();
  }

  return {
    startConditional,
    stopConditional,
    runExplicitAuthentication,
    dispose,
  };
}
