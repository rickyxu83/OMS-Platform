import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAmapSearchUrl,
  buildTelHref,
  formatDurationSummary,
  isEmptyDetailValue,
  isForbiddenApiError,
  resolveSettledListPartition,
} from "../src/lib/detail-links.ts";

test("isEmptyDetailValue 正确识别常见空占位符", () => {
  assert.equal(isEmptyDetailValue(null), true);
  assert.equal(isEmptyDetailValue(undefined), true);
  assert.equal(isEmptyDetailValue(""), true);
  assert.equal(isEmptyDetailValue("   "), true);
  assert.equal(isEmptyDetailValue("-"), true);
  assert.equal(isEmptyDetailValue("—"), true);
  assert.equal(isEmptyDetailValue("暂无"), true);
  assert.equal(isEmptyDetailValue(0), false);
  assert.equal(isEmptyDetailValue("合肥高新区"), false);
});

test("buildTelHref 规范化电话号码并拒绝无效文本", () => {
  assert.equal(buildTelHref("138 0013 8000"), "tel:13800138000");
  assert.equal(buildTelHref("0551-62345678 / 13900001111"), "tel:0551-62345678");
  assert.equal(buildTelHref("+86 138-1234-5678"), "tel:+86138-1234-5678");
  assert.equal(buildTelHref("-"), null);
  assert.equal(buildTelHref("1234"), null);
});

test("buildAmapSearchUrl 生成高德搜索导航链接", () => {
  const url = buildAmapSearchUrl("安徽省合肥市高新区创新大道 1 号", "精龙科技");
  assert.ok(url?.startsWith("https://uri.amap.com/search?keyword="));
  assert.ok(url?.includes(encodeURIComponent("安徽省合肥市高新区创新大道 1 号 精龙科技")));
  assert.equal(buildAmapSearchUrl("-"), null);
  assert.equal(buildAmapSearchUrl(""), null);
});

test("formatDurationSummary 准确计算作业耗时", () => {
  assert.equal(formatDurationSummary("2026-12-17 09:00", "2026-12-17 11:30"), "2小时30分");
  assert.equal(formatDurationSummary("2026-12-17 09:00", "2026-12-17 09:45"), "45分钟");
  assert.equal(formatDurationSummary("2026-12-17 09:00", "2026-12-17 12:00"), "3小时");
  assert.equal(formatDurationSummary("2026-12-17 12:00", "2026-12-17 09:00"), null);
  assert.equal(formatDurationSummary("", "2026-12-17 09:00"), null);
});

test("resolveSettledListPartition 对 403 静默隐藏分区且不阻断其他分区", () => {
  const err403 = Object.assign(new Error("无权执行该操作"), { status: 403 });
  assert.equal(isForbiddenApiError(err403), true);
  assert.equal(isForbiddenApiError(new Error("网络错误")), false);

  const forbidden = resolveSettledListPartition({ status: "rejected", reason: err403 }, "加载失败");
  assert.deepEqual(forbidden, { items: [], allowed: false, error: "" });

  const skipped = resolveSettledListPartition(null, "加载失败");
  assert.deepEqual(skipped, { items: [], allowed: false, error: "" });

  const ok = resolveSettledListPartition({ status: "fulfilled", value: { items: [{ id: 1 }] } }, "加载失败");
  assert.deepEqual(ok, { items: [{ id: 1 }], allowed: true, error: "" });

  const serverErr = resolveSettledListPartition(
    { status: "rejected", reason: Object.assign(new Error("数据库超时"), { status: 500 }) },
    "加载失败",
  );
  assert.deepEqual(serverErr, { items: [], allowed: true, error: "数据库超时" });
});
