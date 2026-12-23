'use strict'
// 新客户一键同步 ERP：挑桶/简称/长度拦验纯函数库（写库走 erp-writer sidecar，本文件不碰 DB 便于单测）
// 调研依据：docs/erp-customer-sync.md（ZHS16GBK 按字节计；分桶语义已不可考，按拼音首字母复刻录入员习惯）

const iconv = require('iconv-lite')

/** GBK 字节数（ZHS16GBK VARCHAR2(n) 按字节计；GBK 外字符 iconv 会转 '?'，拦验阶段近似即可） */
function gbkLen(str) {
  if (!str) return 0
  return iconv.encode(String(str), 'gbk').length
}

/** 按 GBK 字节上限截断（不切断多字节字符） */
function truncateGbk(str, maxBytes) {
  const out = []
  let used = 0
  for (const ch of String(str)) {
    const len = gbkLen(ch)
    if (used + len > maxBytes) break
    out.push(ch)
    used += len
  }
  return out.join('')
}

// GB2312 一级字库拼音声母边界（按编码升序；汉字 GBK 双字节码落在哪个区间就是哪个声母）
const PINYIN_BOUNDS = [
  [0xb0a1, 'A'], [0xb0c5, 'B'], [0xb2e1, 'C'], [0xb4ee, 'D'], [0xb6ea, 'E'],
  [0xb7a2, 'F'], [0xb8c1, 'G'], [0xb9fe, 'H'], [0xbbf7, 'J'], [0xbfa6, 'K'],
  [0xc0ac, 'L'], [0xc2e8, 'M'], [0xc4c3, 'N'], [0xc5b6, 'O'], [0xc5be, 'P'],
  [0xc6da, 'Q'], [0xc8bb, 'R'], [0xc8f6, 'S'], [0xcbfa, 'T'], [0xcdda, 'W'],
  [0xcef4, 'X'], [0xd1b9, 'Y'], [0xd4d1, 'Z'],
]

/** 单个汉字 → 拼音声母；拉丁字母原样转大写；数字及其他返回 null（桶为纯字母，跳过非字母字符） */
function pinyinInitial(ch) {
  if (!ch) return null
  if (/[a-zA-Z]/.test(ch)) return ch.toUpperCase()
  const buf = iconv.encode(ch, 'gbk')
  if (buf.length !== 2) return null
  const code = buf[0] * 256 + buf[1]
  let initial = null
  for (const [bound, letter] of PINYIN_BOUNDS) {
    if (code >= bound) initial = letter
    else break
  }
  return initial
}

/** 客户名取核心名：去括号内容、去公司后缀（有限公司/股份有限公司等）、去空白 */
function deriveBaseName(name) {
  return String(name || '')
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/(股份)?有限公司$/, '')
    .replace(/有限责任公司$/, '')
    .replace(/公司$/, '')
    .replace(/\s+/g, '')
    .trim()
}

/**
 * 挑桶候选（按优先级）：R + 前两个字声母（如 京隆→RJL）；不够两位时 R+前三个声母兜底。
 * ERP 分桶语义已不可考（docs/erp-customer-sync.md §5），这里复刻录入员"按简称声母挑桶"习惯。
 */
function suggestBuckets(name) {
  const base = deriveBaseName(name)
  const initials = []
  for (const ch of base) {
    const letter = pinyinInitial(ch)
    if (letter) initials.push(letter)
    if (initials.length >= 3) break
  }
  const buckets = []
  if (initials.length >= 2) buckets.push('R' + initials.slice(0, 2).join(''))
  if (initials.length >= 3) buckets.push('R' + initials.join(''))
  return buckets
}

/** ERP 简称（CUS_SN 10 GBK 字节=5 汉字）：核心名截断到上限；ERP 习惯 2~6 字简称 */
function deriveShortName(name) {
  const base = deriveBaseName(name)
  return truncateGbk(base, 10)
}

/** 长度拦验（GBK 字节，不静默截断防烂档案；返回错误消息数组，空数组=通过） */
function validateCustomerFields({ name, contactName, contactPhone, address, deliveryAddress, remark }) {
  const errors = []
  const check = (label, value, maxBytes) => {
    if (value && gbkLen(value) > maxBytes) {
      errors.push(`${label}超 ERP 上限（${maxBytes} GBK 字节）：请先精简 OMS 客户资料`)
    }
  }
  check('客户全称', name, 50)
  check('联系人', contactName, 10)
  check('联系电话', contactPhone, 25)
  check('公司地址', address, 100)
  check('送货地址', deliveryAddress, 100)
  check('备注', remark, 100)
  return errors
}

module.exports = { gbkLen, truncateGbk, pinyinInitial, deriveBaseName, suggestBuckets, deriveShortName, validateCustomerFields }
