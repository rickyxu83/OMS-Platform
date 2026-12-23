'use strict'
// 新客户一键同步 ERP：挑桶/简称/拦验纯函数测试（customer-create lib）
const assert = require('node:assert')
const {
  suggestBuckets,
  deriveShortName,
  deriveBaseName,
  gbkLen,
  truncateGbk,
  validateCustomerFields,
} = require('../src/modules/erp-integration/lib/customer-create')

// 挑桶：拼音声母 R+前两字
assert.strictEqual(suggestBuckets('京隆科技独墅湖厂')[0], 'RJL')
assert.strictEqual(suggestBuckets('京隆科技（苏州）股份有限公司')[0], 'RJL')
assert.strictEqual(suggestBuckets('精元电脑股份有限公司')[0], 'RJY')
assert.strictEqual(suggestBuckets('西交利物浦大学')[0], 'RXJ')
// 候选含 3 字母备选桶（桶满时后端换桶）
assert.deepStrictEqual(suggestBuckets('京隆科技独墅湖厂'), ['RJL', 'RJLK'])
// 拉丁/数字名直接取字符
assert.strictEqual(suggestBuckets('H3C 网络')[0], 'RHC')

// 核心名推导
assert.strictEqual(deriveBaseName('京隆科技（苏州）股份有限公司'), '京隆科技')
assert.strictEqual(deriveBaseName('淮安达方电子有限公司'), '淮安达方电子')
assert.strictEqual(deriveBaseName('ABC (Suzhou) Co., Ltd'), 'ABCCo.,Ltd')

// 简称：GBK 10 字节（5 汉字）截断不断字
assert.strictEqual(deriveShortName('京隆科技独墅湖厂'), '京隆科技独')
assert.strictEqual(deriveShortName('京隆科技（苏州）股份有限公司'), '京隆科技')
assert.strictEqual(gbkLen('京隆科技独'), 10)
assert.strictEqual(truncateGbk('京隆科技独墅湖', 10), '京隆科技独')
assert.strictEqual(truncateGbk('ab京隆', 5), 'ab京')

// 长度拦验
assert.strictEqual(gbkLen('京隆'), 4)
assert.strictEqual(gbkLen('AB12'), 4)
assert.deepStrictEqual(validateCustomerFields({ name: '京隆科技独墅湖厂', contactName: '徐坚' }), [])
assert.strictEqual(validateCustomerFields({ name: 'x'.repeat(60) }).length, 1)
assert.strictEqual(validateCustomerFields({ contactName: '很长的联系人名字超过五字' }).length, 1)

console.log('customer-create lib tests passed')
