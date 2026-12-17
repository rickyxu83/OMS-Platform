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
