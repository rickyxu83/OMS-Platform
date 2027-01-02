import assert from "node:assert/strict";
import test from "node:test";
import {
  LOGIN_HOLIDAY_SCHEDULES,
  formatLocalDateKey,
  msUntilNextLocalMidnight,
  resolveLoginHoliday,
} from "../src/lib/login-holiday.ts";

test("元旦档期：2027-01-01 至 2027-01-06 全天显示「新年快乐」，1/7 起自动消失", () => {
  assert.equal(resolveLoginHoliday(new Date(2026, 11, 31, 23, 59, 59)), null);

  const jan1 = resolveLoginHoliday(new Date(2027, 0, 1, 0, 0, 0));
  assert.equal(jan1?.id, "new-year-2027");
  assert.equal(jan1?.sealText, "新年快乐");

  const jan2 = resolveLoginHoliday(new Date(2027, 0, 2, 19, 30, 0));
  assert.equal(jan2?.id, "new-year-2027");

  const jan6End = resolveLoginHoliday(new Date(2027, 0, 6, 23, 59, 59));
  assert.equal(jan6End?.id, "new-year-2027");
  assert.equal(jan6End?.sealText, "新年快乐");

  assert.equal(resolveLoginHoliday(new Date(2027, 0, 7, 0, 0, 0)), null);
});

test("春节档期：2027-02-05（除夕）至 2027-02-16（含2/14周日上班）全天显示「剪纸迎春」，2/17 起自动消失", () => {
  assert.equal(resolveLoginHoliday(new Date(2027, 1, 4, 23, 59, 59)), null);

  const feb5 = resolveLoginHoliday(new Date(2027, 1, 5, 0, 0, 0));
  assert.equal(feb5?.id, "spring-festival-2027");
  assert.equal(feb5?.sealText, "迎春");
  assert.match(feb5?.caption || "", /剪纸迎春/);

  const feb14 = resolveLoginHoliday(new Date(2027, 1, 14, 9, 0, 0));
  assert.equal(feb14?.id, "spring-festival-2027");

  const feb16End = resolveLoginHoliday(new Date(2027, 1, 16, 23, 59, 59));
  assert.equal(feb16End?.id, "spring-festival-2027");

  assert.equal(resolveLoginHoliday(new Date(2027, 1, 17, 0, 0, 0)), null);
});

test("非节日日期完全不命中，且本地日期按年-月-日补零格式计算", () => {
  assert.equal(formatLocalDateKey(new Date(2027, 0, 5, 0, 5, 0)), "2027-01-05");
  assert.equal(resolveLoginHoliday(new Date(2027, 5, 1, 12, 0, 0)), null);
  assert.equal(LOGIN_HOLIDAY_SCHEDULES.length, 2);
  assert.ok(msUntilNextLocalMidnight(new Date(2027, 0, 6, 23, 59, 50)) >= 1_000);
});
