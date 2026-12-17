/**
 * 详情抽屉通用交互与展示工具函数
 */

const EMPTY_SENTINELS = new Set(["", "-", "—", "暂无", "无"]);

/** 判断详情字段是否为空值（空值不占网格位） */
export function isEmptyDetailValue(value?: string | number | null): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return Number.isNaN(value);
  return EMPTY_SENTINELS.has(value.trim());
}

/** 从电话文本生成可点击的 tel: 链接 */
export function buildTelHref(phone?: string | null): string | null {
  const raw = String(phone || "").trim();
  if (!raw) return null;
  // 提取首个可拨打号码（兼容“138xxxx / 139xxxx”或带分机、空格、横杠）
  const firstPart = raw.split(/[/、,;，；]/)[0]?.trim() || raw;
  const cleaned = firstPart.replace(/[^\d+()-]/g, "").replace(/[()]/g, "");
  const digitsOnly = cleaned.replace(/\D/g, "");
  if (digitsOnly.length < 7) return null;
  return `tel:${cleaned}`;
}

/** 生成高德地图导航/搜索链接（移动端自动唤起高德，桌面端打开网页地图） */
export function buildAmapSearchUrl(address?: string | null, fallbackName?: string | null): string | null {
  const addr = String(address || "").trim();
  if (!addr || EMPTY_SENTINELS.has(addr)) return null;
  const name = String(fallbackName || "").trim();
  const keyword = name && !addr.includes(name) ? `${addr} ${name}` : addr;
  return `https://uri.amap.com/search?keyword=${encodeURIComponent(keyword)}&src=oms&callnative=1`;
}

/** 计算两个时间点之间的可读耗时（如“2小时30分”、“45分钟”） */
export function formatDurationSummary(start?: string | null, end?: string | null): string | null {
  if (!start || !end) return null;
  const parseTs = (value: string) => {
    const normalized = value.includes("T") ? value : value.replace(" ", "T");
    const ms = Date.parse(normalized);
    return Number.isNaN(ms) ? null : ms;
  };
  const s = parseTs(start);
  const e = parseTs(end);
  if (s === null || e === null || e <= s) return null;
  const totalMinutes = Math.round((e - s) / 60000);
  if (totalMinutes <= 0) return null;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}小时${minutes}分`;
  if (hours > 0) return `${hours}小时`;
  return `${minutes}分钟`;
}

/** 判断 API 异常是否为 403 无权访问 */
export function isForbiddenApiError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  return status === 403;
}

/**
 * 解析 Promise.allSettled 的单个分区结果：
 * - fulfilled：返回数据，允许展示
 * - rejected(403)：静默降级为无权，隐藏该分区、不抛错误条
 * - rejected(其他)：保留空数组并透出错误，由上层按需提示（不阻断其余分区）
 */
export function resolveSettledListPartition<T>(
  result: PromiseSettledResult<{ items?: T[] } | null> | null,
  fallbackError: string,
): { items: T[]; allowed: boolean; error: string } {
  if (!result) {
    return { items: [], allowed: false, error: "" };
  }
  if (result.status === "fulfilled") {
    return { items: Array.isArray(result.value?.items) ? result.value.items : [], allowed: true, error: "" };
  }
  if (isForbiddenApiError(result.reason)) {
    return { items: [], allowed: false, error: "" };
  }
  const message = result.reason instanceof Error && result.reason.message ? result.reason.message : fallbackError;
  return { items: [], allowed: true, error: message };
}
