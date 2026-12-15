const PENDING_DEVICE_CODE_KEY = "oms-admin:pending-device-code";

export function normalizeDeviceCode(raw: string | null | undefined): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
}

export function readDeviceCodeFromSearch(search: string): string {
  try {
    const params = new URLSearchParams(search || "");
    return normalizeDeviceCode(params.get("deviceCode") || params.get("userCode"));
  } catch {
    return "";
  }
}

export function stripDeviceCodeFromSearch(search: string): string {
  try {
    const params = new URLSearchParams(search || "");
    if (!params.has("deviceCode") && !params.has("userCode")) return search || "";
    params.delete("deviceCode");
    params.delete("userCode");
    const next = params.toString();
    return next ? `?${next}` : "";
  } catch {
    return search || "";
  }
}

export function savePendingDeviceCode(code: string): void {
  const normalized = normalizeDeviceCode(code);
  if (!normalized || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(PENDING_DEVICE_CODE_KEY, normalized);
  } catch { /* ignore storage errors */ }
}

export function peekPendingDeviceCode(): string {
  if (typeof window === "undefined") return "";
  try {
    return normalizeDeviceCode(window.sessionStorage.getItem(PENDING_DEVICE_CODE_KEY));
  } catch {
    return "";
  }
}

export function consumePendingDeviceCode(): string {
  if (typeof window === "undefined") return "";
  try {
    const value = normalizeDeviceCode(window.sessionStorage.getItem(PENDING_DEVICE_CODE_KEY));
    if (value) window.sessionStorage.removeItem(PENDING_DEVICE_CODE_KEY);
    return value;
  } catch {
    return "";
  }
}
