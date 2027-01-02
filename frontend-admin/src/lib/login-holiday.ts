export type LoginHolidayTheme = "papercut";

export interface LoginHolidaySchedule {
  id: string;
  theme: LoginHolidayTheme;
  /** 本地日期起止（YYYY-MM-DD，含首尾当日全天） */
  startDate: string;
  endDate: string;
  sealText: string;
  caption: string;
}

/**
 * 登录页节日装扮配置表：按浏览器本地日期自动生效与消失；后续新增节日只需追加一行。
 */
export const LOGIN_HOLIDAY_SCHEDULES: readonly LoginHolidaySchedule[] = [
  { id: "new-year-2027", theme: "papercut", startDate: "2027-01-01", endDate: "2027-01-06", sealText: "新年快乐", caption: "2027 · 岁序更新 万事顺意" },
  { id: "spring-festival-2027", theme: "papercut", startDate: "2027-02-05", endDate: "2027-02-16", sealText: "迎春", caption: "2027 · 剪纸迎春 万事顺意" },
];

/** 格式化为本地日历日期 YYYY-MM-DD（禁止用 UTC toISOString 避免 +08 跨日偏移）。 */
export function formatLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 返回当前本地日期命中的节日配置；非节日日期返回 null（登录页保持原样）。 */
export function resolveLoginHoliday(
  date: Date = new Date(),
  schedules: readonly LoginHolidaySchedule[] = LOGIN_HOLIDAY_SCHEDULES,
): LoginHolidaySchedule | null {
  const dateKey = formatLocalDateKey(date);
  return schedules.find((item) => dateKey >= item.startDate && dateKey <= item.endDate) ?? null;
}

/** 计算距离本地次日 00:00:01 的毫秒数，用于跨零点时自动切换装扮状态。 */
export function msUntilNextLocalMidnight(date: Date = new Date()): number {
  const nextMidnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1_000, nextMidnight.getTime() - date.getTime());
}
