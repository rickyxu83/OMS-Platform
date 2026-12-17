const assert = require('assert')
const {
  BUILTIN_SUBSCRIPTIONS,
  cvssToSeverity,
  severityRank,
  inferVendorsFromModelText,
  extractDeviceFamilyTokens,
  extractOrderKeywords,
  parseRssXml,
  parseNvdCve,
  matchIntelAgainstInventory,
} = require('../src/services/tech-intel-catalog')

// 1. CVSS 分级与排序权重
assert.strictEqual(cvssToSeverity(9.8), 'critical')
assert.strictEqual(cvssToSeverity(9.0), 'critical')
assert.strictEqual(cvssToSeverity(8.8), 'high')
assert.strictEqual(cvssToSeverity(7.0), 'high')
assert.strictEqual(cvssToSeverity(5.3), 'medium')
assert.strictEqual(cvssToSeverity(2.5), 'low')
assert.strictEqual(cvssToSeverity(null, 'Important'), 'high')
assert.strictEqual(cvssToSeverity(null, 'Critical'), 'critical')
assert.ok(severityRank('critical') > severityRank('high'))
assert.ok(severityRank('high') > severityRank('medium'))

// 2. 设备型号推断品牌（含 IBM 2005-B16 OEM Brocade）
assert.deepStrictEqual(inferVendorsFromModelText('NetApp FAS2750'), ['netapp'])
assert.deepStrictEqual(inferVendorsFromModelText('Forti Gate FG-100E'), ['fortinet'])
assert.deepStrictEqual(inferVendorsFromModelText('Dell EMC Data Domain DD2500'), ['dell'])
const ibmBrocade = inferVendorsFromModelText('IBM 2005-B16')
assert.ok(ibmBrocade.includes('ibm') && ibmBrocade.includes('brocade'))

// 3. 型号族提取
const fgTokens = extractDeviceFamilyTokens('Forti Gate FG-100E')
assert.ok(fgTokens.includes('fortios') && fgTokens.includes('fortigate'))
const ontapTokens = extractDeviceFamilyTokens('NetApp FAS2750')
assert.ok(ontapTokens.includes('ontap') && ontapTokens.includes('fas2750'))

// 4. 历史工单动态提取产品/软件关键词（词典命中 + 未知产品版本号 ≥2 次自动发现）
const discoveries = extractOrderKeywords([
  { customerId: 10, customerName: '京隆科技', issueDescription: 'VMware ESXi 8.0 升级及 vCenter 备份异常', workContent: '调整 Veeam Backup 任务与 Zabbix 监控告警', deviceName: '飞塔91G防火墙' },
  { customerId: 11, customerName: '常熟精元', issueDescription: '部署 Acronis 与 Zabbix 代理', workContent: '升级 CephGuard v4.2 集群，排查爱数备份', resultDescription: '超聚变服务器状态正常' },
  { customerId: 12, customerName: '颀中科技', issueDescription: '巡检 CephGuard v4.2 存储网关', workEntriesText: 'PA-460_PANOS版本升级完成' },
])
const kwMap = new Map(discoveries.map((d) => [d.keyword, d]))
assert.ok(kwMap.has('vmware'), '应提取 VMware')
assert.ok(kwMap.has('veeam'), '应提取 Veeam')
assert.ok(kwMap.has('fortinet'), '应通过中文别名飞塔提取 Fortinet')
assert.ok(kwMap.has('palo alto'), '应通过无连字符 PANOS 提取 Palo Alto')
assert.ok(kwMap.has('anybackup'), '应通过中文爱数动态发现 AnyBackup')
assert.ok(kwMap.has('xfusion'), '应通过 resultDescription 动态发现超聚变')
assert.ok(kwMap.has('zabbix') && kwMap.get('zabbix').isPatternCandidate === false, '词典词应标记非正则候选')
assert.strictEqual(kwMap.get('zabbix').count, 2)
assert.ok(kwMap.has('cephguard') && kwMap.get('cephguard').isPatternCandidate === true, '正则发现未知词应标 isPatternCandidate=true 先入待确认')
assert.strictEqual(kwMap.get('cephguard').count, 2)

// 5. RSS / XML 解析
const rssSample = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item>
    <title><![CDATA[Cisco IOS XE Web UI Vulnerability (CVE-2026-12345)]]></title>
    <link>https://sec.cloudapps.cisco.com/security/center/content/CiscoSecurityAdvisory/cisco-sa-test</link>
    <description>CVSS Score 9.8 Critical vulnerability affecting Catalyst 9300.</description>
    <pubDate>Wed, 16 Dec 2026 10:00:00 GMT</pubDate>
  </item>
</channel></rss>`
const rssItems = parseRssXml(rssSample)
assert.strictEqual(rssItems.length, 1)
assert.deepStrictEqual(rssItems[0].cves, ['CVE-2026-12345'])
assert.ok(rssItems[0].url.includes('sec.cloudapps.cisco.com'))

// 6. NVD 2.0 CVE 解析（CVSS + 受影响型号 + 修复版本 + Vendor Advisory 优先）
const nvdParsed = parseNvdCve({
  cve: {
    id: 'CVE-2026-99999',
    published: '2026-12-10T12:00:00.000',
    descriptions: [{ lang: 'en', value: 'Authentication bypass in Fortinet FortiOS allows remote code execution.' }],
    metrics: {
      cvssMetricV31: [{ cvssData: { baseScore: 9.8, baseSeverity: 'CRITICAL' } }],
    },
    configurations: [{
      nodes: [{
        cpeMatch: [{
          vulnerable: true,
          criteria: 'cpe:2.3:o:fortinet:fortios:*:*:*:*:*:*:*:*',
          versionStartIncluding: '7.4.0',
          versionEndExcluding: '7.4.6',
        }],
      }],
    }],
    references: [
      { url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-99999', tags: ['Third Party Advisory'] },
      { url: 'https://fortiguard.com/psirt/FG-IR-26-001', tags: ['Vendor Advisory', 'Patch'] },
    ],
  },
})
assert.strictEqual(nvdParsed.severity, 'critical')
assert.strictEqual(nvdParsed.cvssScore, 9.8)
assert.ok(nvdParsed.affectedModels[0].includes('fortios') && nvdParsed.affectedModels[0].includes('7.4.6'))
assert.ok(nvdParsed.fixedVersions.includes('7.4.6'))
assert.strictEqual(nvdParsed.vendorUrl, 'https://fortiguard.com/psirt/FG-IR-26-001')

// 7. 严格「命中才推」匹配与受影响客户标注
const inventory = {
  subscriptions: BUILTIN_SUBSCRIPTIONS.map((s) => ({ ...s, enabled: 1, source: s.keyword === 'fortinet' ? 'device' : 'builtin' })),
  catalogModels: [
    { brand: 'Fortinet', brandKey: 'fortinet', category: 'network', model: 'FortiGate 100E' },
    { brand: 'NetApp', brandKey: 'netapp', category: 'storage', model: 'FAS2750' },
  ],
  customerDevices: [
    {
      customerId: 1,
      customerName: '京隆科技(苏州)股份有限公司',
      model: 'Forti Gate FG-100E',
      vendorKeys: ['fortinet'],
      familyTokens: extractDeviceFamilyTokens('Forti Gate FG-100E'),
    },
    {
      customerId: 2,
      customerName: '常熟精元电脑有限公司',
      model: 'NetApp FAS2750',
      vendorKeys: ['netapp'],
      familyTokens: extractDeviceFamilyTokens('NetApp FAS2750'),
    },
  ],
  orderKeywordCustomers: new Map([
    ['vmware', [{ customerId: 3, customerName: '颀中科技(苏州)有限公司' }]],
  ]),
}

// 7a. 无关消费级产品/第三方库漏洞 → 必须被过滤不推送（防短词误命中 Cisco/VMware）
const irrelevant = matchIntelAgainstInventory({
  title: 'CVE-2026-00001: Tenda AC15 Router Stack Overflow',
  summary: 'Buffer overflow in Tenda home router firmware.',
  affectedModels: ['tenda ac15'],
}, inventory)
assert.strictEqual(irrelevant.matched, false, '非订阅消费级设备不应推送')

const brotliFalsePos = matchIntelAgainstInventory({
  source: 'cisa_kev',
  vendorHint: 'Google',
  productHint: 'Brotli',
  title: 'CVE-2026-111497 · Google Brotli Unchecked Return Value Vulnerability',
  summary: 'Affects products integrating brotli such as cisco catalyst or vmware tools.',
  affectedModels: ['Google Brotli'],
}, inventory)
assert.strictEqual(brotliFalsePos.matched, false, 'CISA KEV Google Brotli 不应因正文误命中 Cisco/VMware')

// 7b. Fortinet FortiOS 严重漏洞 → 精确命中京隆科技 FG-100E
const fgMatch = matchIntelAgainstInventory(nvdParsed, inventory)
assert.strictEqual(fgMatch.matched, true)
assert.strictEqual(fgMatch.matchScope, 'customer_model')
assert.strictEqual(fgMatch.affectedCustomers.length, 1)
assert.strictEqual(fgMatch.affectedCustomers[0].customerName, '京隆科技(苏州)股份有限公司')
assert.strictEqual(fgMatch.affectedCustomers[0].matchType, 'model')

// 7c. VMware ESXi 漏洞 → 通过历史工单关联颀中科技
const vmwMatch = matchIntelAgainstInventory({
  title: 'CVE-2026-88888: VMware ESXi Sandbox Escape',
  summary: 'Heap overflow in VMware ESXi and vSphere.',
  affectedModels: ['vmware esxi (< 8.0u3)'],
}, inventory)
assert.strictEqual(vmwMatch.matched, true)
assert.strictEqual(vmwMatch.category, 'virtualization')
assert.strictEqual(vmwMatch.affectedCustomers.length, 1)
assert.strictEqual(vmwMatch.affectedCustomers[0].customerName, '颀中科技(苏州)有限公司')
assert.strictEqual(vmwMatch.affectedCustomers[0].matchType, 'order')

console.log('tech-intel.test.js PASSED (all 7 suites)')
