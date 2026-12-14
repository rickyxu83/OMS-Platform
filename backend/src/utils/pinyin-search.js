const { customerNameKey, toSimplified, toTraditional } = require('./chinese')

let pinyinFn = null
try {
  pinyinFn = require('pinyin-pro').pinyin
} catch {
  pinyinFn = null
}

function hasChinese(value) {
  return /[\u3400-\u9fff]/u.test(String(value || ''))
}

function pinyinSyllables(value) {
  if (!pinyinFn) return []
  try {
    return pinyinFn(String(value || ''), { toneType: 'none', type: 'array' })
      .map((item) => String(item || '').toLowerCase().replace(/[^a-z0-9]/g, ''))
      .filter(Boolean)
  } catch {
    return []
  }
}

function containsSyllableSequence(haystack, needle) {
  if (!needle.length || haystack.length < needle.length) return false
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return true
  }
  return false
}

function searchVariants(value) {
  const text = String(value ?? '').trim()
  if (!text) return []
  return [...new Set([
    text,
    toSimplified(text),
    toTraditional(text),
    toTraditional(toSimplified(text)),
    toSimplified(toTraditional(text)),
  ].map((item) => String(item || '').toLowerCase().replace(/\s+/g, '').trim()).filter(Boolean))]
}

function matchesTextKeyword(value, keyword) {
  const keywordVariants = searchVariants(keyword)
  if (!keywordVariants.length) return true
  const valueVariants = searchVariants(value)
  return valueVariants.some((valueVariant) => keywordVariants.some((keywordVariant) => (
    valueVariant.includes(keywordVariant) || keywordVariant.includes(valueVariant)
  )))
}

// 语音口述同音字兜底匹配（例如语音识别将「精元」听成「晶圆」，两者拼音序列均为 ['jing', 'yuan']）。
// 仅在中文关键词至少包含 2 个音节时生效，按连续音节序列匹配，避免跨音节误命中。
function matchesPinyinKeyword(value, keyword) {
  const rawKeyword = String(keyword || '').trim()
  if (!rawKeyword || !hasChinese(rawKeyword)) return false
  const needle = pinyinSyllables(rawKeyword)
  if (needle.length < 2) return false
  const haystack = pinyinSyllables(value)
  return containsSyllableSequence(haystack, needle)
}

function parseFormerNames(raw) {
  let list = []
  if (Array.isArray(raw)) {
    list = raw
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) list = parsed
    } catch {
      list = raw.split(/[\r\n,，;；]+/)
    }
  }
  const seen = new Set()
  const result = []
  for (const item of list) {
    const cleaned = String(item || '').trim()
    if (!cleaned) continue
    const key = customerNameKey(cleaned) || cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(cleaned)
  }
  return result
}

function customerMatchesTextKeyword(row, keyword) {
  if (!String(keyword || '').trim()) return true
  const formerNames = parseFormerNames(row.former_names ?? row.formerNames)
  const keywordKey = customerNameKey(keyword)
  if (keywordKey) {
    for (const alias of formerNames) {
      const aliasKey = customerNameKey(alias)
      if (aliasKey && (aliasKey.includes(keywordKey) || keywordKey.includes(aliasKey))) {
        return true
      }
    }
  }
  return [
    row.name,
    row.name_key,
    ...formerNames,
    row.code,
    row.contact_name,
    row.contact_phone,
    row.salesperson,
    row.address,
    row.remark,
    row.map_poi_name,
    row.map_address,
  ].some((value) => matchesTextKeyword(value, keyword))
}

function customerMatchesPinyinKeyword(row, keyword) {
  if (!String(keyword || '').trim()) return false
  const formerNames = parseFormerNames(row.former_names ?? row.formerNames)
  return [
    row.name,
    ...formerNames,
    row.map_poi_name,
    row.contact_name,
  ].some((value) => matchesPinyinKeyword(value, keyword))
}

module.exports = {
  hasChinese,
  pinyinSyllables,
  containsSyllableSequence,
  matchesTextKeyword,
  matchesPinyinKeyword,
  parseFormerNames,
  customerMatchesTextKeyword,
  customerMatchesPinyinKeyword,
}
