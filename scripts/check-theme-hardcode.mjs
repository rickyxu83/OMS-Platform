#!/usr/bin/env node
/**
 * 防回归检查：禁止在 frontend-admin/src 中新增硬编码中性背景色（bg-white / bg-slate-* / bg-gray-* / bg-zinc-* / bg-[#...]）
 *
 * 用法：
 *   cd frontend-admin && npm run check:theme
 *   或 node scripts/check-theme-hardcode.mjs
 *
 * 白名单机制：
 *   1. 文件级白名单（见 FILE_WHITELIST，如正式 A4 打印页 MrPrintPage.tsx）
 *   2. 行级豁免：在当前行或上一行写注释 `theme-allow` 并说明理由（如 QR 码白底、手写签名白纸画布、PDF 纸面、深色图片灯箱）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, "../frontend-admin/src");

const FILE_WHITELIST = new Set([
  // 正式 A4 打印文档视图：无论用户深浅主题，纸面必须保持纯白黑字
  "packages/mr/lib/MrPrintPage.tsx",
]);

const FORBIDDEN_BG_REGEX = /\b(?:hover:|focus:|focus-visible:|active:|disabled:|sm:|md:|lg:|xl:)*(?:bg-white(?:\/[0-9.\[\]]+)?|bg-(?:slate|gray|zinc)-[0-9]+(?:\/[0-9.\[\]]+)?|bg-\[#[0-9a-fA-F]{3,8}\])\b/g;

function walk(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, results);
    } else if (/\.(tsx|ts|jsx|js)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const files = walk(SRC_ROOT);
const violations = [];
let allowedCount = 0;

for (const file of files) {
  const rel = path.relative(SRC_ROOT, file).split(path.sep).join("/");
  if (FILE_WHITELIST.has(rel)) continue;

  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const matches = line.match(FORBIDDEN_BG_REGEX);
    if (!matches) continue;

    const prevLine = i > 0 ? lines[i - 1] : "";
    if (line.includes("theme-allow") || prevLine.includes("theme-allow")) {
      allowedCount += 1;
      continue;
    }

    violations.push({
      file: `frontend-admin/src/${rel}`,
      line: i + 1,
      matches: [...new Set(matches)],
      snippet: line.trim().slice(0, 120),
    });
  }
}

if (violations.length > 0) {
  console.error(`❌ 发现 ${violations.length} 处未豁免的硬编码中性背景色（请改用 bg-card / bg-background / bg-muted / bg-popover 等语义 token，确需固定白底/黑底请在上一行加 // theme-allow: 理由）：\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  [${v.matches.join(", ")}]`);
    console.error(`    ${v.snippet}`);
  }
  process.exit(1);
}

console.log(`✓ 主题硬编码检查通过：扫描 ${files.length} 个源码文件，0 处违规（白名单文件 ${FILE_WHITELIST.size} 个，行级豁免 ${allowedCount} 处）`);
