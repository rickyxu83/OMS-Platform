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
  buildDynamicNvdQueries,
  isDellDsaNoise,
  extractDellDsaProduct,
  parsePsirtIndexHtml,
  parseDellDsaIndexHtml,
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
assert.strictEqual(vmwMatch.affectedCustomers[0].matchType, 'order_unverified_version')

// 7d. 回归测试：IBM Common Licensing Agent 软件漏洞 → 必须归类 software，绝不把 IBM 存储/磁带库客户列为受影响客户！
const ibmInventory = {
  ...inventory,
  catalogModels: [
    ...inventory.catalogModels,
    { brand: 'IBM', brandKey: 'ibm', category: 'storage', model: 'Storwize V3700' },
    { brand: 'Cisco', brandKey: 'cisco', category: 'network', model: 'Catalyst 9300' },
    { brand: 'Huawei', brandKey: 'huawei', category: 'network', model: 'S5735-S48T4XE-V2' },
  ],
  customerDevices: [
    ...inventory.customerDevices,
    {
      customerId: 101,
      customerName: '启佳通讯',
      model: 'IBM Storwize V3700',
      vendorKeys: ['ibm'],
      familyTokens: extractDeviceFamilyTokens('IBM Storwize V3700'),
    },
    {
      customerId: 102,
      customerName: '联咏科技',
      model: 'Cisco Catalyst 9300',
      vendorKeys: ['cisco'],
      familyTokens: extractDeviceFamilyTokens('Cisco Catalyst 9300'),
    },
    {
      customerId: 103,
      customerName: '京隆科技独墅湖厂',
      model: 'Huawei S5735-S48T4XE-V2',
      vendorKeys: ['huawei'],
      familyTokens: extractDeviceFamilyTokens('Huawei S5735-S48T4XE-V2'),
    },
  ],
}

const ibmSoftwareCve = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2025-15399: IBM Common Licensing Agent 9.0 allows code execution.',
  summary: 'IBM Common Licensing Agent vulnerability.',
  affectedModels: ['ibm common licensing agent (9.0)'],
  cpeParts: ['a'],
  cpeVendors: ['ibm'],
}, ibmInventory)
assert.strictEqual(ibmSoftwareCve.matched, true)
assert.strictEqual(ibmSoftwareCve.category, 'software', 'IBM Common Licensing Agent 必须归类基础软件，而非硬件设备')
assert.strictEqual(ibmSoftwareCve.affectedCustomers.length, 0, '同厂商不同产品（IBM 存储）绝不能列入受影响客户')
assert.strictEqual(ibmSoftwareCve.relatedVendorCustomers.length, 1, '同厂商其他产品只放弱参考列表')

// 7e. 回归测试：Fortinet FortiMail 漏洞绝不能把 FortiGate 防火墙客户标为受影响，且应归类 software
const fortiMailMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-104286: Fortinet FortiMail Path Traversal Vulnerability',
  summary: 'Path traversal in FortiMail.',
  affectedModels: ['fortinet fortimail (7.4.0 ~ < 7.4.9)'],
  cpeParts: ['a'],
  cpeVendors: ['fortinet'],
}, ibmInventory)
assert.strictEqual(fortiMailMatch.category, 'software')
assert.strictEqual(fortiMailMatch.affectedCustomers.length, 0, 'FortiGate 客户不受 FortiMail 漏洞影响')

// 7f. 回归测试：Cisco Catalyst SD-WAN Manager 软件不能误命中 Catalyst 9300 交换机
const sdwanMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-76504: Cisco Catalyst SD-WAN Manager Authentication Bypass',
  affectedModels: ['cisco catalyst sd-wan manager (< 20.9.10.1)'],
  cpeParts: ['a'],
  cpeVendors: ['cisco'],
}, ibmInventory)
assert.strictEqual(sdwanMatch.category, 'software')
assert.strictEqual(sdwanMatch.affectedCustomers.length, 0, 'Catalyst 9300 交换机不受 SD-WAN Manager 漏洞影响')

// 7g. 回归测试：H3C Magic NX15 家用路由器 & Makunet 第三方项目直接过滤丢弃
assert.strictEqual(matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-112370: A vulnerability was found in H3C Magic NX15 100R017.',
  affectedModels: [],
}, ibmInventory).matched, false, 'H3C 家用 Magic NX15 应被过滤')
assert.strictEqual(matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-110123: Makunet maku-boot 4.3.0 missing authentication.',
  affectedModels: [],
}, ibmInventory).matched, false, '第三方 Makunet 不应误命中华为')

// 7h. 回归测试：Dell Command / FortiPAM Chrome Extension 分类为 software；Nexus 9000 ACI 不误命中 Nexus 5548P
const nexusInventory = {
  subscriptions: [
    { keyword: 'dell', displayName: 'Dell / EMC', category: 'hardware', aliases: ['dell'], enabled: true, source: 'device' },
    { keyword: 'fortinet', displayName: 'Fortinet', category: 'hardware', aliases: ['fortinet', 'fortipam'], enabled: true, source: 'device' },
    { keyword: 'cisco', displayName: 'Cisco', category: 'hardware', aliases: ['cisco', 'nexus', 'nx-os'], enabled: true, source: 'device' },
  ],
  catalogModels: [{ brandKey: 'dell' }, { brandKey: 'fortinet' }],
  customerDevices: [
    { customerId: 50, customerName: '世正科技', model: 'Cisco Nexus 5548P', vendorKeys: ['cisco'], familyTokens: extractDeviceFamilyTokens('Cisco Nexus 5548P') },
    { customerId: 51, customerName: '新客网络', model: 'Cisco Nexus 93180YC', vendorKeys: ['cisco'], familyTokens: extractDeviceFamilyTokens('Cisco Nexus 93180YC') },
  ],
  orderKeywordCustomers: new Map(),
}
assert.strictEqual(matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-49811: Dell Command | Monitor (DCM), versions prior to 10.13.2',
  affectedModels: [],
}, nexusInventory).category, 'software')
assert.strictEqual(matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-84388: vulnerability in Fortinet FortiPAM Chrome Extension 8.0',
  affectedModels: [],
}, nexusInventory).category, 'software')
const nexus9kMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-20038: A vulnerability in the EPG contract of Cisco Nexus 9000 Series Fabric Switches in ACI Mode',
  affectedModels: [],
}, nexusInventory)
assert.deepStrictEqual(nexus9kMatch.affectedCustomers.map((c) => c.customerId), [51], 'Nexus 9000 ACI 仅命中 Nexus 9xxx，不误命中 Nexus 5548P')
const nxosMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-20173: A vulnerability in Cisco NX-OS Software',
  affectedModels: [],
}, nexusInventory)
assert.strictEqual(nxosMatch.affectedCustomers.length, 2, '通用 Cisco NX-OS 漏洞同时命中 Nexus 5548P 与 Nexus 93180YC')

// 8. 软件产品级匹配（版本未知标注待确认版本，不与硬件精确受影响混同）+ Dell PowerStore / Unity / NetApp ONTAP 精准匹配
const fullInventory = {
  subscriptions: [
    { keyword: 'dell', displayName: 'Dell / Dell EMC', category: 'hardware', nvdQuery: 'Dell', aliases: ['dell', 'powerstore', 'powerstoreos', 'unity'], enabled: true, source: 'device' },
    { keyword: 'netapp', displayName: 'NetApp', category: 'hardware', nvdQuery: 'NetApp', aliases: ['netapp', 'ontap'], enabled: true, source: 'device' },
    { keyword: 'huawei', displayName: '华为 / Huawei', category: 'hardware', nvdQuery: 'Huawei', aliases: ['huawei', 'oceanstor'], enabled: true, source: 'device' },
    { keyword: 'hpe', displayName: 'HPE', category: 'hardware', nvdQuery: 'Hewlett Packard Enterprise', aliases: ['hpe', 'nimble', 'primera'], enabled: true, source: 'device' },
    { keyword: 'vmware', displayName: 'VMware', category: 'virtualization', nvdQuery: 'VMware', aliases: ['vmware', 'esx', 'esxi', 'vcenter', 'vsphere'], enabled: true, source: 'catalog' },
    { keyword: 'veeam', displayName: 'Veeam', category: 'backup', nvdQuery: 'Veeam', aliases: ['veeam'], enabled: true, source: 'builtin' },
    { keyword: 'windows server', displayName: 'Windows Server', category: 'os', nvdQuery: 'Microsoft Windows Server', aliases: ['windows server'], enabled: true, source: 'builtin' },
    { keyword: 'zabbix', displayName: 'Zabbix', category: 'software', nvdQuery: 'Zabbix', aliases: ['zabbix'], enabled: true, source: 'order' },
  ],
  catalogModels: [],
  customerDevices: [
    { customerId: 70, customerName: '启佳通讯', model: 'Dell PowerStore 500T', vendorKeys: ['dell'], familyTokens: extractDeviceFamilyTokens('Dell PowerStore 500T') },
    { customerId: 71, customerName: '常熟精元', model: 'Dell EMC Unity XT 380', vendorKeys: ['dell'], familyTokens: extractDeviceFamilyTokens('Dell EMC Unity XT 380') },
    { customerId: 72, customerName: '京隆科技', model: 'NetApp FAS2750', vendorKeys: ['netapp'], familyTokens: extractDeviceFamilyTokens('NetApp FAS2750') },
    { customerId: 73, customerName: '京隆科技', model: 'Huawei OceanStor 5310', vendorKeys: ['huawei'], familyTokens: extractDeviceFamilyTokens('Huawei OceanStor 5310') },
    { customerId: 74, customerName: '精元电脑', model: 'HPE Nimble AF20', vendorKeys: ['hpe'], familyTokens: extractDeviceFamilyTokens('HPE Nimble AF20') },
  ],
  orderKeywordCustomers: new Map([
    ['vmware', [{ customerId: 70, customerName: '启佳通讯' }, { customerId: 75, customerName: '永大电梯' }]],
  ]),
}

// 8a. VMware VMSA 公告：无客户版本号也照推，且标注 possible_software + versionUnverified
const vmwareMatch = matchIntelAgainstInventory({
  source: 'broadcom_vmware',
  vendorHint: 'VMware',
  productHint: 'VMware ESXi / ESX / VMware vCenter Server',
  title: 'VMSA-2026-0011: VMware ESX, vCenter, Workstation updates address multiple vulnerabilities',
  affectedModels: ['VMware ESXi / ESX', 'VMware vCenter Server'],
}, fullInventory)
assert.strictEqual(vmwareMatch.matched, true)
assert.strictEqual(vmwareMatch.category, 'virtualization')
assert.strictEqual(vmwareMatch.matchScope, 'order_software')
assert.strictEqual(vmwareMatch.impactLevel, 'possible_software')
assert.strictEqual(vmwareMatch.versionUnverified, true)
assert.strictEqual(vmwareMatch.affectedCustomers.length, 2)
assert.strictEqual(vmwareMatch.affectedCustomers[0].matchType, 'order_unverified_version')

// 8b. Veeam 备份软件：即便历史工单 0 客户提及，仍按产品级订阅推送并标 software_product + versionUnverified
const veeamMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2025-64391: Veeam Backup & Replication remote code execution vulnerability',
  affectedModels: ['veeam backup_and_replication (< 12.3.1)'],
}, fullInventory)
assert.strictEqual(veeamMatch.matched, true)
assert.strictEqual(veeamMatch.category, 'backup')
assert.strictEqual(veeamMatch.matchScope, 'software_product')
assert.strictEqual(veeamMatch.impactLevel, 'software_baseline')
assert.strictEqual(veeamMatch.versionUnverified, true)

// 8c. Dell PowerStore 存储本体漏洞 -> 精确命中 PowerStore 500T（confirmed_hardware）；Ansible 插件 -> software 不误标硬件精确受影响
const psArrayMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-58574: Dell PowerStore contains a Missing Authentication vulnerability in PowerStoreOS',
  affectedModels: ['dell powerstoreos (< 4.1)'],
}, fullInventory)
assert.strictEqual(psArrayMatch.category, 'hardware')
assert.strictEqual(psArrayMatch.impactLevel, 'confirmed_hardware')
assert.deepStrictEqual(psArrayMatch.affectedCustomers.map((c) => c.customerId), [70], 'PowerStore 阵列漏洞应精确命中 PowerStore 500T 客户')
assert.deepStrictEqual(psArrayMatch.relatedVendorCustomers.map((c) => c.customerId), [71], 'Dell Unity 客户应放弱参考而非受影响')

const psAnsibleMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-91871: Dell Ansible Storage for PowerStore, versions prior to 3.9.0',
  affectedModels: [],
}, fullInventory)
assert.strictEqual(psAnsibleMatch.category, 'software', 'Dell Ansible 插件应归类为软件而非硬件')
assert.strictEqual(psAnsibleMatch.affectedCustomers.length, 0, 'Dell Ansible 插件不应误标 PowerStore 硬件阵列受影响')

// 8d. NetApp ONTAP 漏洞 -> 精确命中 NetApp FAS2750
const ontapMatch = matchIntelAgainstInventory({
  source: 'nvd',
  title: 'CVE-2026-103674: Invocation of the NetApp ONTAP special admin endpoint allows privilege escalation',
  affectedModels: [],
}, fullInventory)
assert.strictEqual(ontapMatch.category, 'hardware')
assert.strictEqual(ontapMatch.impactLevel, 'confirmed_hardware')
assert.deepStrictEqual(ontapMatch.affectedCustomers.map((c) => c.customerId), [72])

// 8e. buildDynamicNvdQueries 必须同时覆盖 PowerStore / Unity / NetApp ONTAP / Huawei OceanStor + VMware / Veeam / Windows Server + 工单词
const plannedQueries = buildDynamicNvdQueries(fullInventory, { maxQueries: 16 }).map((q) => q.query)
assert.ok(plannedQueries.includes('Dell PowerStore'), '应包含 Dell PowerStore 定向查询')
assert.ok(plannedQueries.includes('Dell Unity'), '应包含 Dell Unity 定向查询')
assert.ok(plannedQueries.includes('NetApp ONTAP'), '应包含 NetApp ONTAP 定向查询')
assert.ok(plannedQueries.includes('Huawei OceanStor'), '应包含 Huawei OceanStor 定向查询')
assert.ok(plannedQueries.includes('VMware'), '应包含 VMware 保底查询')
assert.ok(plannedQueries.includes('Veeam'), '应包含 Veeam 保底查询')
assert.ok(plannedQueries.includes('Zabbix'), '应包含工单自动发现词 Zabbix')

// 9. Dell DSA & 通用 PSIRT 索引页解析回归（含 DSA-2026-553 真实样例）
const dellSampleHtml = `
<table>
  <tr><th>Date</th><th>ID</th><th>Title</th><th>CVEs</th></tr>
  <tr data-t="dsa-2026-565">
    <td class="ex-table-ago" title="2026-12-18">2d ago</td>
    <td><span class="adv-id"><a href="/advisory/DSA-2026-565/">DSA-2026-565</a></span></td>
    <td class="adv-title" title="Security Update for Dell ThinOS 10 for Multiple Third-Party Component Vulnerabilities">Security Update for Dell ThinOS 10...</td>
    <td class="adv-cves"><a href="/cve/CVE-2026-11111">CVE-2026-11111</a></td>
  </tr>
  <tr data-t="dsa-2026-553">
    <td class="ex-table-ago" title="2026-12-16">4d ago</td>
    <td><span class="adv-id"><a href="/advisory/DSA-2026-553/">DSA-2026-553</a></span></td>
    <td class="adv-title" title="Security update for Dell System Update (DSU) Vulnerabilities">Security update for Dell System Update (DSU) Vulnerabilities</td>
    <td class="adv-cves"><a href="/cve/CVE-2026-128949">CVE-2026-128949</a> <a href="/cve/CVE-2026-128937">CVE-2026-128937</a></td>
  </tr>
</table>`
const dellParsed = parseDellDsaIndexHtml(dellSampleHtml, { limit: 10 })
assert.strictEqual(dellParsed.length, 2)
assert.strictEqual(dellParsed[1].dsaId, 'DSA-2026-553')
assert.strictEqual(dellParsed[1].publishedDate, '2026-12-16')
assert.deepStrictEqual(dellParsed[1].cves, ['CVE-2026-128949', 'CVE-2026-128937'])
assert.strictEqual(isDellDsaNoise(dellParsed[0].title), true, 'Dell ThinOS 应过滤为消费级/瘦客户机噪音')
assert.strictEqual(isDellDsaNoise(dellParsed[1].title), false, 'DSU 不应被过滤')
assert.strictEqual(extractDellDsaProduct(dellParsed[1].title), 'Dell System Update (DSU)')
const dsuMatch = matchIntelAgainstInventory({
  source: 'dell_dsa',
  vendorHint: 'Dell',
  productHint: 'Dell System Update (DSU)',
  title: 'DSA-2026-553: Security update for Dell System Update (DSU) Vulnerabilities',
  affectedModels: ['Dell System Update (DSU)', 'Dell Security Advisory'],
}, fullInventory)
assert.strictEqual(dsuMatch.matched, true)
assert.strictEqual(dsuMatch.category, 'software', 'DSU 应归类为软件而非硬件')
assert.strictEqual(dsuMatch.affectedCustomers.length, 0, 'DSU 不应误标 Dell PowerStore/Unity 硬件阵列受影响')
assert.strictEqual(dsuMatch.relatedVendorCustomers.length, 0, '软件类通告不再填充同厂商硬件客户弱参考')

const multiPsirtHtml = `
<table>
  <tr>
    <td class="ex-table-ago" title="2026-12-18">3d ago</td>
    <td><span class="adv-id"><a href="/advisory/NTAP-20261218-0001/">NTAP-20261218-0001</a></span></td>
    <td class="adv-title" title="MySQL Server Vulnerability in NetApp Products">MySQL Server Vulnerability in NetApp Products</td>
    <td class="adv-cves"><a href="/cve/CVE-2026-99999">CVE-2026-99999</a></td>
  </tr>
  <tr>
    <td class="ex-table-ago" title="2026-12-19">2d ago</td>
    <td><span class="adv-id"><a href="/advisory/huawei-sa-NRIUViSHP-64986709/">huawei-sa-NRIUViSHP-64986709</a></span></td>
    <td class="adv-title" title="NGINX2Root Integer Underflow Vulnerability in Some Huawei Products">NGINX2Root Integer Underflow Vulnerability in Some Huawei Products</td>
    <td class="adv-cves"></td>
  </tr>
</table>`
const multiParsed = parsePsirtIndexHtml(multiPsirtHtml, { limit: 10 })
assert.strictEqual(multiParsed.length, 2)
assert.strictEqual(multiParsed[0].advisoryId, 'NTAP-20261218-0001')
assert.strictEqual(multiParsed[1].advisoryId, 'huawei-sa-NRIUViSHP-64986709')
assert.strictEqual(multiParsed[1].publishedDate, '2026-12-19')

// 10. DSA-2026-563 回归测试：Red Hat OpenShift on Dell Private Cloud
const ocpInventory = {
  subscriptions: [
    { keyword: 'dell', displayName: 'Dell / Dell EMC', category: 'hardware', nvdQuery: 'Dell', aliases: ['dell'], enabled: true, source: 'device' },
    { keyword: 'red hat', displayName: 'Red Hat / RHEL', category: 'os', nvdQuery: 'Red Hat Enterprise Linux', aliases: ['red hat', 'rhel'], enabled: true, source: 'builtin' },
    { keyword: 'openshift', displayName: 'Red Hat OpenShift', category: 'software', nvdQuery: 'Red Hat OpenShift', aliases: ['openshift'], enabled: true, source: 'builtin' },
  ],
  catalogModels: [],
  customerDevices: [
    { customerId: 70, customerName: '启佳通讯', model: 'Dell PowerStore 500T', vendorKeys: ['dell'], familyTokens: extractDeviceFamilyTokens('Dell PowerStore 500T') },
    { customerId: 71, customerName: '常熟精元', model: 'Dell EMC Unity XT 380', vendorKeys: ['dell'], familyTokens: extractDeviceFamilyTokens('Dell EMC Unity XT 380') },
  ],
  orderKeywordCustomers: new Map([
    ['red hat', [{ customerId: 1, customerName: '京隆科技' }, { customerId: 70, customerName: '启佳通讯' }]],
  ]),
}
const ocpMatch = matchIntelAgainstInventory({
  source: 'dell_dsa',
  vendorHint: 'Dell',
  productHint: 'Red Hat OpenShift on Dell Private Cloud',
  title: 'DSA-2026-563: Security Update for Red Hat OpenShift on Dell Private Cloud for Multiple Third-Party Component Vulnerabilities',
  affectedModels: ['Red Hat OpenShift on Dell Private Cloud', 'Dell Security Advisory'],
}, ocpInventory)
assert.strictEqual(ocpMatch.matched, true)
assert.strictEqual(ocpMatch.vendor, 'Red Hat OpenShift', '软件类通告应以软件厂商/产品为主，Dell 不得抢占 primary')
assert.strictEqual(ocpMatch.vendorKey, 'openshift')
assert.strictEqual(ocpMatch.category, 'software')
assert.strictEqual(ocpMatch.affectedCustomers.length, 0, 'RHEL 客户不得被 OpenShift 通告归入可能受影响')
assert.strictEqual(ocpMatch.relatedVendorCustomers.length, 0, 'OpenShift 通告底部不得再列出 Dell EMC 存储客户弱参考')

console.log('tech-intel.test.js PASSED (all precision, software, storage & PSIRT relay suites)')
