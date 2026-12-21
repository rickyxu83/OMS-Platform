// 工程师产品与漏洞情报：词库、动态关键词提取、解析与库存匹配纯函数层（无 DB/网络副作用，便于单测）

const BUILTIN_SUBSCRIPTIONS = [
  // ---- 主力硬件厂商（与设备型号库、客户在用设备对齐） ----
  {
    keyword: 'netapp',
    displayName: 'NetApp',
    category: 'hardware',
    nvdQuery: 'NetApp',
    aliases: ['netapp', 'ontap', 'fas2750', 'netapp fas', 'netapp aff', 'storagegrid', 'e-series', 'santricity', 'active iq', 'solidfire', 'snapcenter'],
    productTokens: ['ontap', 'storagegrid', 'santricity', 'active iq', 'snapcenter', 'netapp fas', 'netapp aff', 'e28', 'e-series', 'solidfire', 'netapp'],
  },
  {
    keyword: 'dell',
    displayName: 'Dell / Dell EMC',
    category: 'hardware',
    nvdQuery: 'Dell',
    aliases: ['dell', '戴尔', 'dell emc', 'poweredge', 'powervault', 'powerstore', 'power store', 'powerstoreos', 'powerscale', 'idrac', 'dell vnx', 'emc vnx', 'vnx 5400', 'vnx5400', 'vnx 5500', 'dell unity', 'unity xt', 'data domain', 'vxrail', 'isilon', 'openmanage', 'avamar', 'networker'],
    productTokens: ['poweredge', 'powervault', 'powerstore', 'power store', 'powerstoreos', 'powerscale', 'idrac', 'vnx', 'unity', 'unity xt', 'data domain', 'ddos', 'vxrail', 'isilon', 'openmanage', 'avamar', 'networker', 'me4', 'me5', 'dd2500'],
  },
  {
    keyword: 'hpe',
    displayName: 'HPE',
    category: 'hardware',
    nvdQuery: 'Hewlett Packard Enterprise',
    aliases: ['hpe', '惠普', 'hewlett packard enterprise', 'proliant', 'hpe ilo', 'nimble', 'nimbleos', 'alletra', 'primera', '3par', 'hpe synergy', 'oneview', 'hpe msa', 'msa 2050', 'msa2050', 'storeonce', 'storeever', 'simplivity'],
    productTokens: ['proliant', 'ilo', 'nimble', 'nimbleos', 'alletra', 'primera', '3par', 'synergy', 'oneview', 'msa', 'storeonce', 'storeever', 'simplivity', 'dl380', 'dl360', 'dl580'],
  },
  {
    keyword: 'brocade',
    displayName: 'Brocade',
    category: 'hardware',
    nvdQuery: 'Brocade',
    aliases: ['brocade', 'fabric os', 'sannav', 'brocade san'],
    productTokens: ['brocade', 'fabric os', 'sannav'],
  },
  {
    keyword: 'huawei',
    displayName: '华为 / Huawei',
    category: 'hardware',
    nvdQuery: 'Huawei',
    aliases: ['huawei', '华为', 'oceanstor', 'oceanstore', 'dorado', 'fusionserver', 'cloudengine', 'euleros', 'ibmc', 'openubmc', 'huawei usg', 'secospace', 'esight'],
    productTokens: ['oceanstor', 'oceanstore', 'dorado', 'fusionserver', 'cloudengine', 'ibmc', 'openubmc', 'usg', 'secospace', 'huawei'],
  },
  {
    keyword: 'ibm',
    displayName: 'IBM',
    category: 'hardware',
    nvdQuery: 'IBM',
    aliases: ['ibm', 'storwize', 'flashsystem', 'spectrum virtualize', 'spectrum scale', 'ibm aix', 'powervm', 'ibm hmc', 'qradar', 'san volume controller'],
    productTokens: ['storwize', 'flashsystem', 'spectrum virtualize', 'spectrum scale', 'aix', 'powervm', 'hmc', 'qradar', 'v3700', 'v5000', 'v7000', '2005-b'],
  },
  {
    keyword: 'fortinet',
    displayName: 'Fortinet',
    category: 'hardware',
    nvdQuery: 'Fortinet',
    aliases: ['fortinet', '飞塔', 'fortios', 'fortigate', 'forti gate', 'fortimanager', 'fortianalyzer', 'fortiswitch', 'fortiproxy', 'fortiweb', 'fortimail', 'forticlient'],
    productTokens: ['fortios', 'fortigate', 'fortimanager', 'fortianalyzer', 'fortiswitch', 'fortiproxy', 'fortiweb', 'fortimail', 'fg-100', '71g', '91g'],
  },
  {
    keyword: 'cisco',
    displayName: 'Cisco',
    category: 'hardware',
    nvdQuery: 'Cisco',
    aliases: ['cisco', '思科', 'cisco ios', 'ios xe', 'ios xr', 'nx-os', 'cisco catalyst', 'cisco ucs', 'cisco firepower', 'cisco asa', 'cisco ftd', 'meraki', 'cisco nexus', 'cisco ise'],
    productTokens: ['ios xe', 'ios xr', 'nx-os', 'catalyst', 'ucs', 'firepower', 'cisco asa', 'ftd', 'meraki', 'nexus', 'cisco ise', 'imc'],
  },
  {
    keyword: 'palo alto',
    displayName: 'Palo Alto Networks',
    category: 'hardware',
    nvdQuery: 'Palo Alto',
    aliases: ['palo alto', '帕洛阿尔托', 'pan-os', 'panos', 'globalprotect', 'palo alto panorama', 'cortex xdr'],
    productTokens: ['palo alto', 'pan-os', 'panos', 'globalprotect', 'panorama', 'pa-450', 'pa-460'],
  },
  {
    keyword: 'h3c',
    displayName: 'H3C',
    category: 'hardware',
    nvdQuery: 'H3C',
    aliases: ['h3c', '华三', '新华三', 'h3c comware', 'uniserver', 'h3c cas'],
    productTokens: ['h3c', 'comware', 'uniserver', 's3100'],
  },
  {
    keyword: 'aruba',
    displayName: 'Aruba',
    category: 'hardware',
    nvdQuery: 'Aruba',
    aliases: ['aruba', 'arubaos', 'clearpass', 'aruba instant', 'aos-cx'],
    productTokens: ['aruba', 'arubaos', 'clearpass', 'aos-cx'],
  },
  {
    keyword: 'lenovo',
    displayName: 'Lenovo',
    category: 'hardware',
    nvdQuery: 'Lenovo',
    aliases: ['lenovo', '联想', 'thinksystem', 'xclarity', 'thinkagile'],
    productTokens: ['lenovo', 'thinksystem', 'xclarity', 'thinkagile'],
  },
  {
    keyword: 'synology',
    displayName: 'Synology',
    category: 'hardware',
    nvdQuery: 'Synology',
    aliases: ['synology', '群晖', 'diskstation', 'rackstation', 'synology dsm'],
    productTokens: ['synology', 'diskstation', 'rackstation', 'dsm'],
  },
  {
    keyword: 'qnap',
    displayName: 'QNAP',
    category: 'hardware',
    nvdQuery: 'QNAP',
    aliases: ['qnap', '威联通', 'qnap qts', 'quts hero'],
    productTokens: ['qnap', 'qts', 'quts'],
  },
  {
    keyword: 'f5',
    displayName: 'F5',
    category: 'hardware',
    nvdQuery: 'F5 BIG-IP',
    aliases: ['f5 networks', 'big-ip', 'big-iq', 'f5 tmos'],
    productTokens: ['big-ip', 'big-iq', 'tmos', 'f5 networks'],
  },
  {
    keyword: 'check point',
    displayName: 'Check Point',
    category: 'hardware',
    nvdQuery: 'Check Point',
    aliases: ['check point', 'checkpoint', 'gaia os', 'quantum security'],
    productTokens: ['check point', 'checkpoint', 'gaia'],
  },
  {
    keyword: 'pure storage',
    displayName: 'Pure Storage',
    category: 'hardware',
    nvdQuery: 'Pure Storage',
    aliases: ['pure storage', 'flasharray', 'flashblade', 'purity//fa'],
    productTokens: ['pure storage', 'flasharray', 'flashblade', 'purity'],
  },
  {
    keyword: 'hds',
    displayName: 'Hitachi Vantara (HDS)',
    category: 'hardware',
    nvdQuery: 'Hitachi Vantara',
    aliases: ['hitachi vantara', 'hitachi vsp'],
    productTokens: ['hitachi vantara', 'hitachi vsp'],
  },

  // ---- 虚拟化 ----
  {
    keyword: 'vmware',
    displayName: 'VMware',
    category: 'virtualization',
    nvdQuery: 'VMware',
    aliases: ['vmware', 'esxi', 'esx', 'vcenter', 'vsphere', 'vmware vsan', 'vsan', 'vmware nsx', 'nsx', 'vmware tools', 'vmware aria', 'aria operations', 'vmware workstation', 'vmware cloud foundation', 'sddc manager'],
    productTokens: ['vmware', 'esxi', 'esx', 'vcenter', 'vsphere', 'vsan', 'nsx', 'aria', 'cloud foundation', 'sddc manager'],
  },
  {
    keyword: 'citrix',
    displayName: 'Citrix',
    category: 'virtualization',
    nvdQuery: 'Citrix',
    aliases: ['citrix', 'netscaler', 'xenserver', 'citrix adc', 'citrix virtual apps'],
    productTokens: ['citrix', 'netscaler', 'xenserver'],
  },
  {
    keyword: 'nutanix',
    displayName: 'Nutanix',
    category: 'virtualization',
    nvdQuery: 'Nutanix',
    aliases: ['nutanix', 'prism central', 'nutanix aos', 'nutanix ahv'],
    productTokens: ['nutanix', 'prism central'],
  },
  {
    keyword: 'proxmox',
    displayName: 'Proxmox',
    category: 'virtualization',
    nvdQuery: 'Proxmox',
    aliases: ['proxmox', 'proxmox ve', 'proxmox backup'],
    productTokens: ['proxmox'],
  },

  // ---- 各大操作系统 ----
  {
    keyword: 'windows server',
    displayName: 'Windows Server',
    category: 'os',
    nvdQuery: 'Microsoft Windows Server',
    aliases: ['windows server', 'microsoft windows', 'win server', 'active directory', 'windows 2019', 'windows 2022', 'windows 2016', 'exchange server', 'hyper-v'],
    productTokens: ['windows server', 'active directory', 'exchange server', 'hyper-v', 'microsoft windows'],
  },
  {
    keyword: 'red hat',
    displayName: 'Red Hat / RHEL',
    category: 'os',
    nvdQuery: 'Red Hat Enterprise Linux',
    aliases: ['red hat', '红帽', 'redhat', 'rhel', 'centos', 'rocky linux', 'almalinux'],
    productTokens: ['red hat', 'rhel', 'enterprise linux'],
  },
  {
    keyword: 'openshift',
    displayName: 'Red Hat OpenShift',
    category: 'software',
    nvdQuery: 'Red Hat OpenShift',
    aliases: ['openshift'],
    productTokens: ['openshift'],
  },
  {
    keyword: 'ubuntu',
    displayName: 'Ubuntu',
    category: 'os',
    nvdQuery: 'Ubuntu Linux',
    aliases: ['ubuntu', 'canonical', 'ubuntu server', 'ubuntu lts'],
    productTokens: ['ubuntu'],
  },
  {
    keyword: 'debian',
    displayName: 'Debian',
    category: 'os',
    nvdQuery: 'Debian Linux',
    aliases: ['debian', 'debian linux'],
    productTokens: ['debian'],
  },
  {
    keyword: 'suse',
    displayName: 'SUSE / SLES',
    category: 'os',
    nvdQuery: 'SUSE Linux Enterprise',
    aliases: ['suse', 'sles', 'opensuse', 'rancher'],
    productTokens: ['suse', 'sles', 'rancher'],
  },

  // ---- 备份软件 ----
  {
    keyword: 'veeam',
    displayName: 'Veeam',
    category: 'backup',
    nvdQuery: 'Veeam',
    aliases: ['veeam', 'veeam backup', 'veeam one'],
    productTokens: ['veeam'],
  },
  {
    keyword: 'veritas',
    displayName: 'Veritas / NetBackup',
    category: 'backup',
    nvdQuery: 'Veritas NetBackup',
    aliases: ['veritas', 'netbackup', 'backup exec'],
    productTokens: ['veritas', 'netbackup', 'backup exec'],
  },
  {
    keyword: 'commvault',
    displayName: 'Commvault',
    category: 'backup',
    nvdQuery: 'Commvault',
    aliases: ['commvault'],
    productTokens: ['commvault'],
  },
  {
    keyword: 'acronis',
    displayName: 'Acronis',
    category: 'backup',
    nvdQuery: 'Acronis',
    aliases: ['acronis', 'cyber protect'],
    productTokens: ['acronis'],
  },
]

// 历史工单动态发现扩展词典：一旦工程师工单里出现这些软件/产品，自动加入订阅范围并纳入抓取匹配
const ORDER_DISCOVERY_DICTIONARY = [
  { keyword: 'oracle database', displayName: 'Oracle Database', category: 'software', nvdQuery: 'Oracle Database', aliases: ['oracle db', 'oracle database', 'oracle 19c', 'oracle 11g', 'oracle rac', 'weblogic'] },
  { keyword: 'mysql', displayName: 'MySQL / MariaDB', category: 'software', nvdQuery: 'MySQL Server', aliases: ['mysql', 'mariadb'] },
  { keyword: 'sql server', displayName: 'SQL Server', category: 'software', nvdQuery: 'Microsoft SQL Server', aliases: ['sql server', 'mssql'] },
  { keyword: 'postgresql', displayName: 'PostgreSQL', category: 'software', nvdQuery: 'PostgreSQL', aliases: ['postgresql', 'postgres'] },
  { keyword: 'redis', displayName: 'Redis', category: 'software', nvdQuery: 'Redis', aliases: ['redis'] },
  { keyword: 'nginx', displayName: 'Nginx', category: 'software', nvdQuery: 'Nginx', aliases: ['nginx', 'openresty'] },
  { keyword: 'apache tomcat', displayName: 'Apache / Tomcat', category: 'software', nvdQuery: 'Apache Tomcat', aliases: ['tomcat', 'apache httpd', 'apache http'] },
  { keyword: 'openssh', displayName: 'OpenSSH', category: 'software', nvdQuery: 'OpenSSH', aliases: ['openssh'] },
  { keyword: 'openssl', displayName: 'OpenSSL', category: 'software', nvdQuery: 'OpenSSL', aliases: ['openssl'] },
  { keyword: 'kubernetes', displayName: 'Kubernetes', category: 'software', nvdQuery: 'Kubernetes', aliases: ['kubernetes', 'k8s'] },
  { keyword: 'docker', displayName: 'Docker', category: 'software', nvdQuery: 'Docker Engine', aliases: ['docker'] },
  { keyword: 'zabbix', displayName: 'Zabbix', category: 'software', nvdQuery: 'Zabbix', aliases: ['zabbix'] },
  { keyword: 'grafana', displayName: 'Grafana', category: 'software', nvdQuery: 'Grafana', aliases: ['grafana'] },
  { keyword: 'gitlab', displayName: 'GitLab', category: 'software', nvdQuery: 'GitLab', aliases: ['gitlab'] },
  { keyword: 'jenkins', displayName: 'Jenkins', category: 'software', nvdQuery: 'Jenkins', aliases: ['jenkins'] },
  { keyword: 'sangfor', displayName: '深信服 / Sangfor', category: 'hardware', nvdQuery: 'Sangfor', aliases: ['sangfor', '深信服', 'atrust', 'ngaf'] },
  { keyword: 'ruijie', displayName: '锐捷 / Ruijie', category: 'hardware', nvdQuery: 'Ruijie', aliases: ['ruijie', '锐捷'] },
  { keyword: 'juniper', displayName: 'Juniper', category: 'hardware', nvdQuery: 'Juniper', aliases: ['juniper', 'junos'] },
  { keyword: 'supermicro', displayName: 'Supermicro', category: 'hardware', nvdQuery: 'Supermicro', aliases: ['supermicro', '超微'] },
  { keyword: 'inspur', displayName: '浪潮 / Inspur', category: 'hardware', nvdQuery: 'Inspur', aliases: ['inspur', '浪潮'] },
  { keyword: 'ivanti', displayName: 'Ivanti', category: 'software', nvdQuery: 'Ivanti', aliases: ['ivanti', 'pulse secure'] },
  { keyword: 'sonicwall', displayName: 'SonicWall', category: 'hardware', nvdQuery: 'SonicWall', aliases: ['sonicwall'] },
  { keyword: 'cohesity', displayName: 'Cohesity', category: 'backup', nvdQuery: 'Cohesity', aliases: ['cohesity'] },
  { keyword: 'rubrik', displayName: 'Rubrik', category: 'backup', nvdQuery: 'Rubrik', aliases: ['rubrik'] },
  { keyword: 'splunk', displayName: 'Splunk', category: 'software', nvdQuery: 'Splunk', aliases: ['splunk'] },
  { keyword: 'solarwinds', displayName: 'SolarWinds', category: 'software', nvdQuery: 'SolarWinds', aliases: ['solarwinds'] },
  { keyword: 'oracle linux', displayName: 'Oracle Linux', category: 'os', nvdQuery: 'Oracle Linux', aliases: ['oracle linux'] },
  { keyword: 'kvm', displayName: 'KVM / QEMU', category: 'virtualization', nvdQuery: 'QEMU KVM', aliases: ['qemu', 'kvm 虚拟化', 'libvirt'] },
  { keyword: 'anybackup', displayName: '爱数 / AnyBackup', category: 'backup', nvdQuery: 'AnyBackup', aliases: ['爱数', 'anybackup'] },
  { keyword: 'vinchin', displayName: '云祺 / Vinchin', category: 'backup', nvdQuery: 'Vinchin', aliases: ['vinchin', '云祺'] },
  { keyword: 'xfusion', displayName: '超聚变 / xFusion', category: 'hardware', nvdQuery: 'xFusion', aliases: ['超聚变', 'xfusion'] },
  { keyword: 'sugon', displayName: '中科曙光 / Sugon', category: 'hardware', nvdQuery: 'Sugon', aliases: ['曙光', '中科曙光', 'sugon'] },
  { keyword: 'hillstone', displayName: '山石网科 / Hillstone', category: 'hardware', nvdQuery: 'Hillstone', aliases: ['山石', '山石网科', 'hillstone'] },
  { keyword: 'nsfocus', displayName: '绿盟 / NSFOCUS', category: 'hardware', nvdQuery: 'NSFOCUS', aliases: ['绿盟', 'nsfocus'] },
  { keyword: 'topsec', displayName: '天融信 / Topsec', category: 'hardware', nvdQuery: 'Topsec', aliases: ['天融信', 'topsec'] },
  { keyword: 'mongodb', displayName: 'MongoDB', category: 'software', nvdQuery: 'MongoDB', aliases: ['mongodb'] },
  { keyword: 'kafka', displayName: 'Apache Kafka', category: 'software', nvdQuery: 'Apache Kafka', aliases: ['kafka'] },
  { keyword: 'rabbitmq', displayName: 'RabbitMQ', category: 'software', nvdQuery: 'RabbitMQ', aliases: ['rabbitmq'] },
  { keyword: 'harbor', displayName: 'Harbor', category: 'software', nvdQuery: 'Harbor', aliases: ['harbor'] },
  { keyword: 'openvpn', displayName: 'OpenVPN', category: 'software', nvdQuery: 'OpenVPN', aliases: ['openvpn'] },
  { keyword: 'truenas', displayName: 'TrueNAS', category: 'software', nvdQuery: 'TrueNAS', aliases: ['truenas', 'freenas'] },
  { keyword: 'ceph', displayName: 'Ceph', category: 'software', nvdQuery: 'Ceph', aliases: ['ceph'] },
  { keyword: 'datacore', displayName: 'DataCore SANsymphony', category: 'virtualization', nvdQuery: 'DataCore', aliases: ['datacore', 'sansymphony'] },
]

const SEVERITY_ORDER = { critical: 4, high: 3, medium: 2, low: 1, info: 0 }

const SEVERITY_LABELS = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '公告',
}

const CATEGORY_LABELS = {
  hardware: '硬件设备',
  virtualization: '虚拟化',
  os: '操作系统',
  backup: '备份软件',
  software: '基础软件',
}

// 品牌同义词归一化（将设备型号库/在用设备里的多种拼写映射回规范 keyword）
const BRAND_NORMALIZATION_MAP = {
  'dell emc': 'dell',
  'emc': 'dell',
  'dell technologies': 'dell',
  'dell': 'dell',
  'hewlett packard enterprise': 'hpe',
  'hewlett-packard': 'hpe',
  'hp': 'hpe',
  'hpe': 'hpe',
  'netapp': 'netapp',
  'brocade': 'brocade',
  'huawei': 'huawei',
  '华为': 'huawei',
  'ibm': 'ibm',
  'fortinet': 'fortinet',
  'fortigate': 'fortinet',
  'cisco': 'cisco',
  'palo alto networks': 'palo alto',
  'palo alto': 'palo alto',
  'h3c': 'h3c',
  '新华三': 'h3c',
  'aruba': 'aruba',
  'lenovo': 'lenovo',
  'synology': 'synology',
  'qnap': 'qnap',
  'f5': 'f5',
  'f5 networks': 'f5',
  'check point': 'check point',
  'checkpoint': 'check point',
  'pure storage': 'pure storage',
  'hds': 'hds',
  'hitachi': 'hds',
  'hitachi vantara': 'hds',
  'vmware': 'vmware',
  'broadcom': 'vmware',
  'sangfor': 'sangfor',
  'inspur': 'inspur',
}

function normalizeVendorKey(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!cleaned) return ''
  return BRAND_NORMALIZATION_MAP[cleaned] || cleaned
}

function cvssToSeverity(score, fallbackLabel = '') {
  const num = Number(score)
  if (Number.isFinite(num) && num > 0) {
    if (num >= 9.0) return 'critical'
    if (num >= 7.0) return 'high'
    if (num >= 4.0) return 'medium'
    return 'low'
  }
  const label = String(fallbackLabel || '').trim().toLowerCase()
  if (label.includes('critical') || label.includes('严重')) return 'critical'
  if (label.includes('high') || label.includes('important') || label.includes('高危')) return 'high'
  if (label.includes('medium') || label.includes('moderate') || label.includes('中危')) return 'medium'
  if (label.includes('low') || label.includes('低危')) return 'low'
  return 'info'
}

function severityRank(severity) {
  return SEVERITY_ORDER[String(severity || 'info').toLowerCase()] ?? 0
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 词边界匹配：纯 ASCII 短词用边界防误判（如 "ilo" 不匹配 "kilo"，"f5" 不匹配 "af500"）
function containsToken(haystackLower, token) {
  const kw = String(token || '').trim().toLowerCase()
  if (!kw || !haystackLower) return false
  // 中文字符直接 includes
  if (/[\u4e00-\u9fff]/.test(kw)) {
    return haystackLower.includes(kw)
  }
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(kw)}(?:$|[^a-z0-9])`, 'i')
  return re.test(haystackLower)
}

// 从设备型号字符串推断所属品牌（支持 OEM 关系，如 IBM 2005-B16 同时归属 ibm 与 brocade）
function inferVendorsFromModelText(modelText) {
  const text = String(modelText || '').trim().toLowerCase()
  if (!text) return []
  const vendors = new Set()
  if (/\bforti\s*gate\b|\bfg-\d|\bfortinet\b|\bforti(?:switch|analyzer|manager|os)\b/.test(text)) vendors.add('fortinet')
  if (/\bdell\b|\bemc\b|\bpoweredge\b|\bpowervault\b|\bpowerstore\b|\bpowerscale\b|\bvnx\b|\bdata\s*domain\b|\bdd\d{3,4}\b|\bvxrail\b|\bme4\d{3}\b|\bme5\d{3}\b/.test(text)) vendors.add('dell')
  if (/\bnetapp\b|\bfas\d{3,4}\b|\baff\b|\be28\d{2}\b|\bontap\b|\bstoragegrid\b/.test(text)) vendors.add('netapp')
  if (/\bhpe\b|\bproliant\b|\bnimble\b|\balletra\b|\bprimera\b|\b3par\b|\bdl\d{3}\s*gen\d\b|\bml\d{3}\b|\bsynergy\b/.test(text)) vendors.add('hpe')
  if (/\bcisco\b|\bcatalyst\b|\bucs\b|\bnexus\b|\bfirepower\b|\bmeraki\b/.test(text)) vendors.add('cisco')
  if (/\bpalo\s*alto\b|\bpa-\d{3,4}\b|\bpan-os\b/.test(text)) vendors.add('palo alto')
  if (/\bibm\b|\bstorwize\b|\bflashsystem\b|\b2005-b\d+\b|\b2498-b\d+\b/.test(text)) vendors.add('ibm')
  if (/\bbrocade\b|\b2005-b\d+\b|\b2498-b\d+\b|\bg6\d{2}\b|\bds-\d{4}b\b/.test(text)) vendors.add('brocade')
  if (/\bh3c\b|新华三|\bcomware\b|\buniserver\b/.test(text) || (/\bs3100\b/.test(text) && !/\bhuawei\b|华为/.test(text))) vendors.add('h3c')
  if (/\bhuawei\b|华为|\boceanstor\b|\bfusionserver\b|\bcloudengine\b/.test(text)) vendors.add('huawei')
  if (/\baruba\b|\bclearpass\b/.test(text)) vendors.add('aruba')
  if (/\blenovo\b|\bthinksystem\b|\bthinkagile\b/.test(text)) vendors.add('lenovo')
  if (/\bsynology\b|群晖|\bds\d{3,4}\+?\b|\brs\d{3,4}\b/.test(text)) vendors.add('synology')
  if (/\bqnap\b|威联通|\bts-\d{3,4}\b/.test(text)) vendors.add('qnap')
  if (/\bf5\b|\bbig-ip\b/.test(text)) vendors.add('f5')
  if (/\bcheck\s*point\b|\bcheckpoint\b/.test(text)) vendors.add('check point')
  if (/\bpure\s*storage\b|\bflasharray\b|\bflashblade\b/.test(text)) vendors.add('pure storage')
  if (/\bhds\b|\bhitachi\b|\bvsp\b/.test(text)) vendors.add('hds')
  if (/\bvmware\b|\besxi\b|\bvcenter\b|\bvsphere\b/.test(text)) vendors.add('vmware')
  if (/\bsangfor\b|深信服/.test(text)) vendors.add('sangfor')
  if (/\binspur\b|浪潮/.test(text)) vendors.add('inspur')
  return [...vendors]
}

// 从客户设备型号提取精确产品线/系列词（严禁写入裸厂商名，防止同厂商不同产品跨线误报）
function extractDeviceFamilyTokens(modelText) {
  const lower = String(modelText || '').trim().toLowerCase()
  if (!lower) return []
  const tokens = new Set()
  const isHuawei = /\bhuawei\b|华为/.test(lower)
  const isH3c = /\bh3c\b|新华三|华三|\bcomware\b/.test(lower)

  // 严格产品线映射（每个 token 必须指向具体产品/设备操作系统，不含泛厂商名）
  const familyRules = [
    [/forti\s*gate|fg-\d+/, ['fortigate', 'fortios']],
    [/forti\s*switch/, ['fortiswitch', 'fortiswitchos']],
    [/forti\s*manager/, ['fortimanager']],
    [/forti\s*analyzer/, ['fortianalyzer']],
    [/forti\s*mail/, ['fortimail']],
    [/forti\s*web/, ['fortiweb']],
    [/\bvnx\b/, ['dell emc vnx', 'vnx oe', 'vnx2', 'vnx5400', 'vnx5500']],
    [/powervault|me4\d{3}|me5\d{3}/, ['powervault', 'me4', 'me5']],
    [/poweredge|\br\d{3,4}x?d?\b/, ['poweredge', 'idrac']],
    [/data\s*domain|\bdd\d{3,4}\b/, ['data domain', 'ddos']],
    [/power\s*store/, ['powerstore', 'power store', 'powerstoreos', 'dell powerstore']],
    [/\bunity\b/, ['dell unity', 'dell emc unity', 'unity xt', 'unity oe', 'unityos']],
    [/powerscale|isilon/, ['powerscale', 'isilon', 'onefs']],
    [/\bfas\d{3,4}\b|\baff\b/, ['ontap', 'netapp fas', 'netapp aff']],
    [/\be28\d{2}\b|\be5\d{3}\b|e-series/, ['e-series', 'santricity']],
    [/proliant|dl\d{3}\s*gen\d/, ['proliant', 'hpe ilo', 'ilo 4', 'ilo 5', 'ilo 6']],
    [/nimble/, ['nimbleos', 'nimble storage', 'hpe nimble']],
    [/alletra/, ['alletra', 'hpe alletra']],
    [/primera|3par/, ['primera', '3par', 'hpe primera']],
    [/\bmsa\s*\d{4}\b/, ['hpe msa', 'msa 2050']],
    [/storeever/, ['storeever', 'hpe storeever']],
    // Catalyst 交换机只匹配 IOS XE / Catalyst 交换机系列，绝不用裸词 "catalyst" 或 "ios" 防止误命中 SD-WAN Manager / Apple iOS
    [/catalyst/, ['ios xe', 'cisco ios', 'catalyst 9', 'catalyst 2960', 'catalyst 3850', 'catalyst 3650']],
    [/\bucs\b/, ['cisco ucs', 'ucs manager', 'ucs central', 'cisco imc']],
    [/nexus\s*9/, ['nx-os', 'cisco nexus 9000', 'nexus 9000']],
    [/nexus\s*7/, ['nx-os', 'cisco nexus 7000', 'nexus 7000']],
    [/nexus\s*5/, ['nx-os', 'cisco nexus 5000', 'nexus 5000']],
    [/nexus\s*3/, ['nx-os', 'cisco nexus 3000', 'nexus 3000']],
    [/\bnexus\b(?!\s*[3579])/, ['nx-os', 'cisco nexus']],
    [/\basa\b|firepower|\bftd\b/, ['cisco asa', 'firepower', 'cisco ftd']],
    [/pa-\d{3,4}/, ['pan-os', 'panos', 'globalprotect']],
    [/storwize|v3700|v5000|v7000|flashsystem/, ['storwize', 'spectrum virtualize', 'flashsystem']],
    [/\bts\d{4}\b|\b3573\b|tape\s*library/, ['ibm tape', 'ltfs', 'ts3100', 'ts3200', 'ts4300']],
    [/2005-b|2498-b|brocade|ds-\d{4}b/, ['fabric os', 'brocade fabric', 'brocade san']],
    [/ocean\s*stor/, ['oceanstor', 'oceanstore', 'huawei oceanstor', 'dorado']],
    [/fusionserver/, ['fusionserver', 'ibmc']],
    [/cloudengine/, ['cloudengine', 'huawei vrp']],
    [/\bvsp\b/, ['hitachi vsp', 'svos', 'hitachi storage']],
    [/aruba/, ['arubaos', 'aruba instant', 'aos-cx']],
    [/thinksystem/, ['thinksystem', 'xclarity']],
    [/synology|群晖/, ['synology dsm', 'diskstation manager']],
    [/qnap|威联通/, ['qnap qts', 'quts hero']],
    [/big-ip|\bf5\b/, ['big-ip', 'f5 tmos']],
    [/check\s*point|checkpoint/, ['check point gaia', 'security gateway']],
  ]
  for (const [re, familyList] of familyRules) {
    if (re.test(lower)) {
      for (const f of familyList) tokens.add(f)
    }
  }
  if (isH3c && /s\d{4}|comware/.test(lower)) {
    tokens.add('h3c comware')
    tokens.add('comware')
  }
  if (isHuawei && /s\d{4}/.test(lower)) {
    tokens.add('huawei vrp')
    tokens.add('cloudengine')
  }
  // 同时也提取具体的型号代码（如 FG-100E, FAS2750, VNX5400, DL380, PA-450, ME4012, S5735）
  const modelCodes = lower.match(/[a-z]{2,6}[-]?\d{2,5}[a-z0-9]*/g) || []
  for (const code of modelCodes) {
    if (code.length >= 4 && !/^gen\d+$/.test(code) && !/^s\d{4}$/.test(code)) {
      tokens.add(code)
    } else if (/^s\d{4}$/.test(code)) {
      // 交换机数字型号需带厂商前缀，防华为 S5735 与华三 S5130 串台
      if (isHuawei) tokens.add(`huawei ${code}`)
      else if (isH3c) tokens.add(`h3c ${code}`)
    }
  }
  return [...tokens]
}

// 从历史工单文本动态提取产品与软件关键词（既识别扩展词典，也识别未知高频「产品+版本」模式）
const IGNORED_UNKNOWN_TOKENS = new Set([
  'case', 'http', 'https', 'html', 'json', 'uuid', 'version', 'test', 'demo', 'admin', 'server', 'client',
  'system', 'network', 'switch', 'router', 'storage', 'backup', 'update', 'upgrade', 'patch', 'error',
  'alert', 'check', 'status', 'normal', 'active', 'online', 'offline', 'config', 'device', 'model',
  'serial', 'raid', 'disk', 'port', 'vlan', 'ipmi', 'snmp', 'smtp', 'ldap', 'dhcp', 'bios', 'uefi',
  'oms', 'api', 'pdf', 'csv', 'xlsx', 'docx', 'slot', 'node', 'host', 'guest', 'user', 'role',
])

function extractOrderKeywords(orderRows = []) {
  const allEntries = [...BUILTIN_SUBSCRIPTIONS, ...ORDER_DISCOVERY_DICTIONARY]
  const foundMap = new Map() // keyword -> { keyword, displayName, category, nvdQuery, aliases, count, customerIds: Set, sampleContext }

  const unknownCandidates = new Map() // tokenLower -> { display, count, customerIds: Set, sampleContext }

  for (const row of orderRows) {
    const rawText = [
      row.issueDescription,
      row.workContent,
      row.resultDescription,
      row.workEntriesText,
      row.deviceName,
      row.deviceModel,
    ]
      .filter(Boolean)
      .join(' ')
      .trim()
    if (!rawText) continue
    const lower = rawText.toLowerCase()
    const snippet = rawText.replace(/\s+/g, ' ').slice(0, 60)
    const customerId = row.customerId ? Number(row.customerId) : null
    const customerName = row.customerName ? String(row.customerName).trim() : ''

    for (const entry of allEntries) {
      const matched = entry.aliases.some((alias) => containsToken(lower, alias))
      if (!matched) continue
      let rec = foundMap.get(entry.keyword)
      if (!rec) {
        rec = {
          keyword: entry.keyword,
          displayName: entry.displayName,
          category: entry.category,
          nvdQuery: entry.nvdQuery || entry.displayName,
          aliases: [...entry.aliases],
          count: 0,
          customers: new Map(),
          sampleContext: snippet,
          isBuiltin: BUILTIN_SUBSCRIPTIONS.some((b) => b.keyword === entry.keyword),
          isPatternCandidate: false,
        }
        foundMap.set(entry.keyword, rec)
      }
      rec.count += 1
      if (customerId && customerName) {
        rec.customers.set(customerId, customerName)
      }
    }

    // 动态发现未知软件/产品：匹配 "BrandName v7.2" / "ProductName 12.x" 这类带版本号的专有名词
    // 治理门槛（2026-12-17 佬拍板）：品牌词必须在已知厂商词典里才纳入，防「Apple iOS」误提取为「iOS」
    const knownVendorWords = new Set()
    for (const entry of allEntries) {
      knownVendorWords.add(entry.keyword)
      knownVendorWords.add(entry.displayName.toLowerCase())
      for (const alias of entry.aliases) knownVendorWords.add(alias.toLowerCase())
    }
    const verMatches = rawText.matchAll(/\b([A-Z][A-Za-z0-9_-]{3,20})\s+(?:v|ver\.?)?\d+\.\d+(?:\.\d+)?\b/g)
    for (const m of verMatches) {
      const rawName = m[1]
      const key = rawName.toLowerCase()
      if (IGNORED_UNKNOWN_TOKENS.has(key)) continue
      // 已在内置或扩展词典中的跳过
      if (allEntries.some((e) => e.keyword === key || e.aliases.includes(key))) continue
      // 品牌词必须在已知厂商词典里才纳入（防「Apple iOS」误提取为「iOS」）
      if (!knownVendorWords.has(key)) continue
      let cand = unknownCandidates.get(key)
      if (!cand) {
        cand = {
          keyword: key,
          displayName: rawName,
          category: 'software',
          nvdQuery: rawName,
          aliases: [key],
          count: 0,
          customers: new Map(),
          sampleContext: snippet,
          isBuiltin: false,
          isPatternCandidate: true,
        }
        unknownCandidates.set(key, cand)
      }
      cand.count += 1
      if (customerId && customerName) cand.customers.set(customerId, customerName)
    }
  }

  // 未知候选词需要出现 >= 2 次才纳入，防止一次性拼写噪音污染订阅表
  // 同产品不同版本合并（2026-12-17 佬拍板）：去掉版本号后缀归并（如「VMware vSphere 7.0」与「VMware vSphere 8.0」合并为「VMware vSphere」）
  const normalizedCandidates = new Map()
  for (const cand of unknownCandidates.values()) {
    const normalized = cand.keyword.replace(/\s+(?:v|ver\.?)?\d+\.\d+(?:\.\d+)?\s*$/, '').trim()
    if (!normalized || normalized === cand.keyword) {
      normalizedCandidates.set(cand.keyword, cand)
      continue
    }
    const existing = normalizedCandidates.get(normalized)
    if (existing) {
      existing.count += cand.count
      for (const [cid, cname] of cand.customers) existing.customers.set(cid, cname)
      if (!existing.aliases.includes(cand.keyword)) existing.aliases.push(cand.keyword)
    } else {
      normalizedCandidates.set(normalized, { ...cand, keyword: normalized, aliases: [normalized, cand.keyword] })
    }
  }
  for (const cand of normalizedCandidates.values()) {
    if (cand.count >= 2 && !foundMap.has(cand.keyword)) {
      foundMap.set(cand.keyword, cand)
    }
  }

  return [...foundMap.values()].map((item) => ({
    ...item,
    customers: [...item.customers.entries()].map(([customerId, customerName]) => ({ customerId, customerName })),
  }))
}

// 轻量 XML / RSS / Atom / RDF 解析器（零依赖）
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractXmlTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i')
  const match = block.match(re)
  return match ? decodeXmlEntities(match[1]) : ''
}

function parseRssXml(xmlText) {
  const text = String(xmlText || '')
  if (!text) return []
  const items = []
  const itemMatches = text.match(/<item\b[\s\S]*?<\/item>/gi) || text.match(/<entry\b[\s\S]*?<\/entry>/gi) || []
  for (const block of itemMatches) {
    const title = extractXmlTag(block, 'title')
    let link = extractXmlTag(block, 'link')
    if (!link) {
      const hrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/i)
      if (hrefMatch) link = hrefMatch[1].trim()
    }
    const description = extractXmlTag(block, 'description') || extractXmlTag(block, 'summary') || extractXmlTag(block, 'content')
    const pubDate = extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'dc:date') || extractXmlTag(block, 'updated') || extractXmlTag(block, 'published')
    const guid = extractXmlTag(block, 'guid') || extractXmlTag(block, 'id') || link || title
    if (!title) continue
    const cveMatches = `${title} ${description}`.match(/CVE-\d{4}-\d{4,7}/gi) || []
    const uniqueCves = [...new Set(cveMatches.map((c) => c.toUpperCase()))]
    items.push({
      guid,
      title,
      url: link || null,
      summary: description.slice(0, 600),
      publishedAt: pubDate ? safeParseDate(pubDate) : null,
      cves: uniqueCves,
    })
  }
  return items
}

function safeParseDate(value) {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

// 解析 NVD 2.0 单条 CVE 对象，提取 CVSS、受影响产品/型号、修复版本、官方厂商链接
function parseNvdCve(vulnWrapper) {
  const cve = vulnWrapper?.cve || vulnWrapper
  if (!cve?.id) return null

  const metrics = cve.metrics || {}
  const cvss40 = metrics.cvssMetricV40?.[0]?.cvssData
  const cvss31 = metrics.cvssMetricV31?.[0]?.cvssData
  const cvss30 = metrics.cvssMetricV30?.[0]?.cvssData
  const cvss2 = metrics.cvssMetricV2?.[0]?.cvssData
  const cvssData = cvss40 || cvss31 || cvss30 || cvss2 || null
  const cvssScore = cvssData?.baseScore != null ? Number(cvssData.baseScore) : null
  const baseSeverity = cvssData?.baseSeverity || metrics.cvssMetricV2?.[0]?.baseSeverity || ''
  const severity = cvssToSeverity(cvssScore, baseSeverity)

  const descriptions = Array.isArray(cve.descriptions) ? cve.descriptions : []
  const zhDesc = descriptions.find((d) => String(d.lang || '').startsWith('zh'))?.value
  const enDesc = descriptions.find((d) => d.lang === 'en')?.value || descriptions[0]?.value || ''
  const summary = String(zhDesc || enDesc).replace(/\s+/g, ' ').trim()

  // 从 CPE 配置提取受影响产品/版本范围 + 修复版本 + CPE 类别（h=硬件/o=系统固件/a=软件应用）与权威厂商
  const affectedModels = []
  const fixedVersions = []
  const cpeParts = new Set()
  const cpeVendors = new Set()
  const seenModels = new Set()
  const seenFixes = new Set()
  const configs = Array.isArray(cve.configurations) ? cve.configurations : []
  for (const cfg of configs) {
    for (const node of (cfg.nodes || [])) {
      for (const match of (node.cpeMatch || [])) {
        if (match.vulnerable === false) continue
        const parts = String(match.criteria || '').split(':')
        if (parts.length < 6) continue
        if (parts[2]) cpeParts.add(parts[2].toLowerCase())
        const vendor = parts[3].replace(/_/g, ' ')
        const product = parts[4].replace(/_/g, ' ')
        if (vendor && vendor !== '*') cpeVendors.add(vendor.toLowerCase())
        const ver = parts[5]
        let rangeText = ''
        if (match.versionStartIncluding && match.versionEndExcluding) {
          rangeText = `${match.versionStartIncluding} ~ < ${match.versionEndExcluding}`
        } else if (match.versionStartIncluding && match.versionEndIncluding) {
          rangeText = `${match.versionStartIncluding} ~ ${match.versionEndIncluding}`
        } else if (match.versionEndExcluding) {
          rangeText = `< ${match.versionEndExcluding}`
        } else if (match.versionEndIncluding) {
          rangeText = `<= ${match.versionEndIncluding}`
        } else if (ver && ver !== '*' && ver !== '-') {
          rangeText = ver
        }
        const label = `${vendor} ${product}${rangeText ? ` (${rangeText})` : ''}`.trim()
        if (label && !seenModels.has(label.toLowerCase()) && affectedModels.length < 10) {
          seenModels.add(label.toLowerCase())
          affectedModels.push(label)
        }
        if (match.versionEndExcluding) {
          const fixLabel = `${product} >= ${match.versionEndExcluding}`
          if (!seenFixes.has(fixLabel.toLowerCase()) && fixedVersions.length < 6) {
            seenFixes.add(fixLabel.toLowerCase())
            fixedVersions.push(fixLabel)
          }
        }
      }
    }
  }

  // 优先选择带 Vendor Advisory / Patch 标签的官方厂商链接
  const refs = Array.isArray(cve.references) ? cve.references : []
  const vendorAdvisoryRef = refs.find((r) => Array.isArray(r.tags) && r.tags.includes('Vendor Advisory'))
    || refs.find((r) => Array.isArray(r.tags) && r.tags.includes('Patch'))
    || refs.find((r) => r.url && !String(r.url).includes('nvd.nist.gov'))
    || refs[0]
  const vendorUrl = vendorAdvisoryRef?.url || `https://nvd.nist.gov/vuln/detail/${cve.id}`

  // 生成简明标题
  const firstSentence = summary.split(/(?<=[.。!！])\s+/)[0] || summary
  const titleBody = firstSentence.length > 140 ? `${firstSentence.slice(0, 137)}...` : firstSentence

  return {
    dedupKey: cve.id,
    cveId: cve.id,
    intelType: 'vulnerability',
    title: titleBody ? `${cve.id}: ${titleBody}` : cve.id,
    summary: summary.slice(0, 1200),
    cvssScore,
    severity,
    isKev: false,
    affectedModels,
    cpeParts: [...cpeParts],
    cpeVendors: [...cpeVendors],
    fixedVersions: fixedVersions.length ? fixedVersions.join('；') : null,
    vendorUrl,
    source: 'nvd',
    sourceName: 'NIST NVD 漏洞库',
    publishedAt: safeParseDate(cve.published || cve.lastModified),
  }
}

// 过滤消费级/移动端/无关第三方开源噪音（如 H3C 家用 Magic NX、Cisco Jabber for Android、misp-modules、EV 充电栈等）
const NOISE_EXCLUSION_PATTERNS = [
  /\bmagic\s+nx\d+/i,
  /\bjabber\s+for\s+(?:android|ios|iphone|ipad)\b/i,
  /\bmisp-modules\b/i,
  /\beverest\b.*\bev\s+charg/i,
  /\bmaku-boot\b|\bmakunet\b/i,
  /\bneutralizing\s+php2shell\b/i,
  /\b(?:android|ios)\s+app\b/i,
]

function isNoiseIntel(item) {
  const text = `${item.title || ''} ${(item.affectedModels || []).join(' ')}`
  return NOISE_EXCLUSION_PATTERNS.some((re) => re.test(text))
}

// 精准分类：区分「硬件设备」「虚拟化」「操作系统」「备份软件」「基础软件」，防止软件漏洞错标为硬件设备
function classifyIntelCategory(item, fallbackCategory = 'hardware') {
  const text = [
    item.productHint || '',
    item.title || '',
    item.summary || '',
    ...(Array.isArray(item.affectedModels) ? item.affectedModels : []),
  ].join(' ').toLowerCase()

  // 1) 备份软件优先
  if (/\b(?:veeam|veritas|netbackup|backup\s*exec|commvault|acronis|cohesity|rubrik|data\s*domain|avamar|networker|anybackup|vinchin|storeonce)\b/.test(text)) {
    return 'backup'
  }
  // 2) 虚拟化优先（含 H3C CVM、VMware ESXi/ESX/vCenter/vSphere/NSX/vSAN/VCF/SDDC Manager、Citrix、Nutanix、Proxmox、Hyper-V、KVM、DataCore）
  if (/\b(?:vmware|esxi|vmware\s+esx\b|vcenter|vsphere|vsan|nsx|sddc\s+manager|cloud\s+foundation|citrix|xenserver|nutanix|proxmox|hyper-v|kvm|qemu|cloud\s+virtualization|h3c\s+cvm|datacore)\b/.test(text)) {
    return 'virtualization'
  }
  // 2.5) 容器/私有云平台 OpenShift 独立归类为 software（避免标题含 "Red Hat OpenShift" 误落入 os 并关联 RHEL 客户）
  if (/\bopenshift\b/.test(text)) {
    return 'software'
  }
  // 3) 操作系统
  if (/\b(?:windows\s+server|microsoft\s+windows|red\s*hat|rhel|ubuntu|debian|suse|sles|oracle\s+linux|ibm\s+aix|euleros|linux\s+kernel)\b/.test(text)) {
    return 'os'
  }
  // 4) 明确的软件/客户端/管理平台/网关应用/自动化插件/浏览器插件（即使厂商是 IBM/Cisco/Fortinet/Dell/HPE 也不得标为硬件设备！）
  const softwareProductRe = /\b(?:licensing\s+agent|common\s+licensing|websphere|db2|qradar|cognos|maximo|spss|ibm\s+mq|sd-wan\s+manager|catalyst\s+center|dna\s+center|management\s+center|cisco\s+ise|license\s+on-prem|smart\s+software\s+manager|application\s+policy\s+infrastructure\s+controller|\bapic\b|jabber|anyconnect|secure\s+client|fortimail|fortiweb|forticlient|fortimanager|fortianalyzer|fortisiem|fortisoar|fortiproxy|fortipam|fortisandbox|fortiems|fortiauthenticator|fortiportal|fortivoice|fortirecorder|fortiappsec|fortindr|openmanage|supportassist|dell\s+command|inventory\s+collector|secure\s+connect\s+gateway|dell\s+system\s+update|\bdsu\b|powersh(?:e|a)ll\s+provider|integration\s+suite|ansible\s+storage|terraform\s+(?:provider|for)|oneview|sannav|clearpass|migration\s+tool|active\s+iq|snapcenter|panorama|cortex|zabbix|docker|kubernetes|nginx|tomcat|apache|mysql|mariadb|postgresql|redis|mongodb|kafka|rabbitmq|harbor|openvpn|gitlab|jenkins|splunk|solarwinds|ivanti|chrome\s+extension|browser\s+extension|software\s+agent|desktop\s+client|web\s+application|portal|plugin|sdk)\b/
  if (softwareProductRe.test(text)) {
    return 'software'
  }
  // 5) 真正的硬件设备或嵌入式网络/存储/服务器固件 OS
  const hardwareApplianceRe = /\b(?:fortios|fortigate|fortiswitch|nx-os|ios\s*xe|cisco\s+ios|cisco\s+ucs|cisco\s+asa|firepower|cisco\s+ftd|pan-os|panos|ontap|santricity|fabric\s+os|arubaos|comware|idrac|ilo\s*\d?|openubmc|ibmc|poweredge|powervault|powerstoreos|power\s*store|powerscale|unity\s+xt|unity\s+oe|dell\s+unity|vnx|proliant|nimble|alletra|primera|3par|hpe\s+msa|storeever|storwize|flashsystem|oceanstor|oceanstore|dorado|fusionserver|cloudengine|thinksystem|synology\s+dsm|qnap\s+qts|big-ip|gaia\s+os|hitachi\s+vsp|svos)\b/
  if (hardwareApplianceRe.test(text)) {
    return 'hardware'
  }
  // 6) 若 NVD CPE 明确全为应用软件（cpe:2.3:a:）且无硬件/固件 CPE，归为基础软件
  const cpeParts = Array.isArray(item.cpeParts) ? item.cpeParts : []
  if (cpeParts.length > 0 && cpeParts.every((p) => p === 'a')) {
    return 'software'
  }
  return fallbackCategory || 'software'
}

/**
 * 严格「命中才推」+「产品级精确受影响客户」匹配器
 * - affectedCustomers：只收录产品线/型号精确命中客户在用设备（或软件类历史工单命中）的客户；同厂商不同产品绝不列入！
 * - relatedVendorCustomers：同厂商其他在用设备单独存放，仅作弱参考，不计入 affectedCustomerCount。
 */
function matchIntelAgainstInventory(item, inventory) {
  if (isNoiseIntel(item)) {
    return { matched: false }
  }

  // NVD 条目若带 CPE 权威厂商，只匹配 CPE/产品/标题，绝不因摘要中顺带提到某厂商词而误归属（杜绝 Makunet/EVerest 误标华为）
  const hasCpeVendors = Array.isArray(item.cpeVendors) && item.cpeVendors.length > 0
  const hasStructuredTarget = Boolean(
    item.source === 'cisa_kev'
      || item.source === 'nvd'
      || (Array.isArray(item.affectedModels) && item.affectedModels.length > 0),
  )
  const primaryMatchText = [
    item.source === 'nvd' ? '' : (item.vendorHint || ''),
    item.productHint || '',
    item.title || '',
    ...(Array.isArray(item.affectedModels) ? item.affectedModels : []),
    ...(hasCpeVendors ? item.cpeVendors : []),
  ].join(' ').toLowerCase()
  const haystack = hasStructuredTarget
    ? primaryMatchText
    : `${primaryMatchText} ${item.summary || ''}`.toLowerCase()
  // 产品型号比对仅看结构化产品名与标题（避免长摘要里“such as ...”误命中）
  const productMatchText = [
    item.productHint || '',
    item.title || '',
    ...(Array.isArray(item.affectedModels) ? item.affectedModels : []),
  ].join(' ').toLowerCase()

  const subscriptions = inventory?.subscriptions || []
  const catalogModels = inventory?.catalogModels || []
  const customerDevices = inventory?.customerDevices || []
  const orderKeywordCustomers = inventory?.orderKeywordCustomers || new Map()

  const catalogBrandSet = new Set(catalogModels.map((m) => m.brandKey).filter(Boolean))
  const customerVendorSet = new Set()
  for (const dev of customerDevices) {
    for (const vk of (dev.vendorKeys || [])) customerVendorSet.add(vk)
  }

  const matchedSubs = []
  for (const sub of subscriptions) {
    if (sub.enabled === false || sub.enabled === 0 || sub.reviewStatus === 'blocked') continue
    const aliases = Array.isArray(sub.aliases) && sub.aliases.length ? sub.aliases : [sub.keyword, sub.displayName]
    const hit = aliases.some((alias) => containsToken(haystack, alias))
    if (hit) matchedSubs.push(sub)
  }

  if (!matchedSubs.length) {
    return { matched: false }
  }

  // 先基于初步分类确定是否为软件/OS/虚拟化类通告，再选主归属订阅：
  // 软件类通告必须以软件订阅为主，标题里带到的硬件载体厂商（如 "on Dell Private Cloud"）不得抢占 primary！
  const preCategory = classifyIntelCategory(item, matchedSubs[0].category)
  const isNonHardwareItem = preCategory !== 'hardware'
  matchedSubs.sort((a, b) => {
    const scoreOf = (s) => {
      // 当条目本身是软件/OS/虚拟化/备份类时，非硬件订阅优先于硬件厂商订阅
      if (isNonHardwareItem) {
        if (s.category === preCategory && s.keyword === 'openshift') return 110
        if (s.category === preCategory) return 100
        if (s.category !== 'hardware') return 80
        return 10
      }
      if (customerVendorSet.has(s.keyword)) return 40
      if (catalogBrandSet.has(s.keyword)) return 30
      if (s.source === 'order' || s.source === 'manual') return 25
      if (s.category !== 'hardware') return 20
      return 10
    }
    return scoreOf(b) - scoreOf(a)
  })

  const primary = matchedSubs[0]
  const matchedKeywordSet = new Set(matchedSubs.map((s) => s.keyword))
  const resolvedCategory = classifyIntelCategory(item, primary.category)

  // 硬件类情报：必须在客户在用设备、型号库、或工单/手动订阅中命中才推送
  if (primary.category === 'hardware') {
    const inCustomer = [...matchedKeywordSet].some((k) => customerVendorSet.has(k))
    const inCatalog = [...matchedKeywordSet].some((k) => catalogBrandSet.has(k))
    const inOrderOrManual = matchedSubs.some((s) => s.source === 'order' || s.source === 'manual')
    if (!inCustomer && !inCatalog && !inOrderOrManual) {
      return { matched: false }
    }
  }

  // 1) 匹配设备型号库（严格产品线比对）
  const matchedCatalog = []
  const seenCatalog = new Set()
  if (resolvedCategory === 'hardware' || resolvedCategory === 'backup') {
    for (const cm of catalogModels) {
      if (!matchedKeywordSet.has(cm.brandKey)) continue
      const familyTokens = extractDeviceFamilyTokens(cm.model)
      const exactHit = familyTokens.some((tok) => containsToken(productMatchText, tok))
      if (exactHit && !seenCatalog.has(cm.model)) {
        seenCatalog.add(cm.model)
        matchedCatalog.push({ brand: cm.brand, model: cm.model, category: cm.category, exact: true })
      }
      if (matchedCatalog.length >= 8) break
    }
  }

  // 2) 产品级精确匹配客户在用设备：
  // 2026-12-21 徐拍板：软件/OS/虚拟化类通告不再填充同厂商硬件客户弱参考（relatedVendorCustomers），避免 OpenShift 等通告底部满屏列出 Dell EMC 存储/服务器！
  const exactCustomerMap = new Map()
  const relatedVendorCustomerMap = new Map()
  const allowHardwareDeviceMatch = resolvedCategory === 'hardware' || resolvedCategory === 'backup'
  const allowRelatedVendorRef = resolvedCategory === 'hardware'
  if (allowHardwareDeviceMatch) {
    for (const dev of customerDevices) {
      const hasVendor = (dev.vendorKeys || []).some((vk) => matchedKeywordSet.has(vk))
      if (!hasVendor) continue
      const familyHit = (dev.familyTokens || []).some((tok) => containsToken(productMatchText, tok))
      if (!familyHit && !allowRelatedVendorRef) continue
      const targetMap = familyHit ? exactCustomerMap : relatedVendorCustomerMap
      let rec = targetMap.get(dev.customerId)
      if (!rec) {
        rec = {
          customerId: dev.customerId,
          customerName: dev.customerName,
          deviceCount: 0,
          models: [],
          matchType: familyHit ? 'model' : 'vendor_ref',
        }
        targetMap.set(dev.customerId, rec)
      }
      rec.deviceCount += 1
      if (dev.model && !rec.models.includes(dev.model)) rec.models.push(dev.model)
    }
  }
  // 已在精确受影响列表里的客户，不再重复出现在弱参考列表
  for (const cid of exactCustomerMap.keys()) {
    relatedVendorCustomerMap.delete(cid)
  }

  // 3) 非硬件类（虚拟化/操作系统/备份/基础软件）：工单通常不登记精确小版本，按产品级关联历史工单客户，明确标注「待确认版本」不与硬件精确受影响混同
  const isSoftwareCategory = resolvedCategory !== 'hardware'
  const hasOpenshift = matchedKeywordSet.has('openshift')
  const orderCustomerMap = new Map()
  if (isSoftwareCategory) {
    for (const sub of matchedSubs) {
      // 关键防误报：硬件厂商订阅（如 ibm/cisco/fortinet）的历史工单记录的是硬件设备，不能拿来给软件标受影响客户！
      if (sub.category === 'hardware') continue
      // 关键防误报：Red Hat OpenShift 单独订阅，不连带将只用 RHEL 的客户归入可能受影响
      if (hasOpenshift && sub.keyword === 'red hat') continue
      const list = orderKeywordCustomers.get(sub.keyword) || []
      for (const c of list) {
        if (!orderCustomerMap.has(c.customerId)) {
          orderCustomerMap.set(c.customerId, {
            customerId: c.customerId,
            customerName: c.customerName,
            deviceCount: 0,
            models: [`历史工单涉及 ${sub.displayName}（版本待确认）`],
            matchType: 'order_unverified_version',
          })
        }
      }
    }
  }

  let affectedCustomers = []
  let matchScope = 'catalog'
  let impactLevel = 'catalog_watch'
  let versionUnverified = false

  if (exactCustomerMap.size > 0) {
    affectedCustomers = [...exactCustomerMap.values()]
    matchScope = 'customer_model'
    impactLevel = 'confirmed_hardware'
  } else if (orderCustomerMap.size > 0) {
    affectedCustomers = [...orderCustomerMap.values()]
    matchScope = 'order_software'
    impactLevel = 'possible_software'
    versionUnverified = true
  } else if (isSoftwareCategory && matchedSubs.some((s) => s.category !== 'hardware')) {
    // 产品级软件订阅命中（如 VMware / Veeam / Veritas / Windows Server / RHEL / Debian）：即使近期工单未提及或无版本号也照推，标「产品级订阅 · 待确认版本」
    matchScope = 'software_product'
    impactLevel = 'software_baseline'
    versionUnverified = true
  } else if (relatedVendorCustomerMap.size > 0) {
    // 重要：同厂商不同产品不计入 affectedCustomers！仅在 relatedVendorCustomers 保留弱参考
    matchScope = 'catalog'
    impactLevel = 'catalog_watch'
  }

  const relatedVendorCustomers = [...relatedVendorCustomerMap.values()]
    .sort((a, b) => b.deviceCount - a.deviceCount || a.customerName.localeCompare(b.customerName, 'zh-CN'))
    .slice(0, 12)
  affectedCustomers.sort((a, b) => b.deviceCount - a.deviceCount || a.customerName.localeCompare(b.customerName, 'zh-CN'))

  return {
    matched: true,
    vendor: primary.displayName,
    vendorKey: primary.keyword,
    category: resolvedCategory,
    matchScope,
    impactLevel,
    versionUnverified,
    matchedKeywords: matchedSubs.map((s) => s.displayName),
    matchedCatalogModels: matchedCatalog,
    affectedCustomers: affectedCustomers.slice(0, 20),
    relatedVendorCustomers,
  }
}

/**
 * 构建均衡分层的 NVD 定向查询计划：
 * - 解决原有 12 槽位硬上限饿死 VMware/Veeam/NetApp 的问题
 * - 解决泛厂商词（如 "Dell" / "Huawei"）被客户端/消费级 CVE 淹没导致 PowerStore/Unity/OceanStor/ONTAP 零命中的问题
 */
function buildDynamicNvdQueries(inventory, { maxQueries = 18 } = {}) {
  const subscriptions = inventory?.subscriptions || []
  const customerDevices = inventory?.customerDevices || []
  const subByKey = new Map(subscriptions.map((s) => [s.keyword, s]))
  const targets = []
  const seenQuery = new Set()

  const pushTarget = (keyword, query, options = {}) => {
    const q = String(query || '').trim()
    if (!q) return
    const norm = q.toLowerCase()
    if (seenQuery.has(norm)) return
    if (targets.length >= maxQueries) return
    seenQuery.add(norm)
    targets.push({
      keyword,
      query: q,
      resultsPerPage: options.resultsPerPage || 15,
      preferLatest: options.preferLatest !== false,
    })
  }

  // 1) 从客户真实在用存储设备自动派生高价值产品线定向查询（避免泛厂商词被客户端工具淹没）
  const deviceModelsLower = customerDevices.map((d) => String(d.model || '').toLowerCase())
  const hasDeviceMatching = (re) => deviceModelsLower.some((m) => re.test(m))

  if (subByKey.has('dell') && hasDeviceMatching(/power\s*store/)) {
    pushTarget('dell', 'Dell PowerStore', { resultsPerPage: 15, preferLatest: true })
  }
  if (subByKey.has('dell') && hasDeviceMatching(/\bunity\b/)) {
    pushTarget('dell', 'Dell Unity', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('dell') && hasDeviceMatching(/power\s*edge/)) {
    pushTarget('dell', 'Dell PowerEdge', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('dell') && hasDeviceMatching(/power\s*vault/)) {
    pushTarget('dell', 'Dell PowerVault', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('netapp') && hasDeviceMatching(/\bfas\d|\baff\b|\be28/)) {
    pushTarget('netapp', 'NetApp ONTAP', { resultsPerPage: 12, preferLatest: true })
  }
  if (subByKey.has('netapp') && hasDeviceMatching(/e-series|santricity|e28/)) {
    pushTarget('netapp', 'NetApp E-Series', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('huawei') && hasDeviceMatching(/ocean\s*stor/)) {
    pushTarget('huawei', 'Huawei OceanStor', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('huawei') && hasDeviceMatching(/cloud\s*engine/)) {
    pushTarget('huawei', 'Huawei CloudEngine', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('hpe') && hasDeviceMatching(/nimble|primera|alletra|3par|msa\s*20/)) {
    pushTarget('hpe', 'Hewlett Packard Enterprise', { resultsPerPage: 15, preferLatest: true })
  }
  if (subByKey.has('hpe') && hasDeviceMatching(/proliant|dl\d{3}/)) {
    pushTarget('hpe', 'HPE ProLiant', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('ibm') && hasDeviceMatching(/storwize|flashsystem|v\d{4}/)) {
    pushTarget('ibm', 'IBM Storwize', { resultsPerPage: 10, preferLatest: true })
  }
  if (subByKey.has('veeam')) {
    pushTarget('veeam', 'Veeam', { resultsPerPage: 15, preferLatest: true })
  }

  // 2) 核心软件基线（虚拟化 / 备份 / OS）：强制保底槽位，绝不被硬件厂商挤掉
  const coreSoftwareKeys = ['vmware', 'veeam', 'windows server', 'veritas']
  for (const key of coreSoftwareKeys) {
    const sub = subByKey.get(key)
    if (!sub || sub.enabled === 0 || sub.reviewStatus === 'blocked') continue
    pushTarget(sub.keyword, sub.nvdQuery || sub.displayName, { resultsPerPage: 15, preferLatest: true })
  }

  // 3) 人工新增 & 工单自动发现的软件/产品订阅（优先保证动态扩充词立即生效）
  for (const sub of subscriptions.filter((s) => s.source === 'manual' || s.source === 'order')) {
    if (sub.enabled === 0 || sub.reviewStatus === 'blocked') continue
    pushTarget(sub.keyword, sub.nvdQuery || sub.displayName, { resultsPerPage: 10, preferLatest: true })
  }

  // 4) 客户在用主力硬件厂商（按在用台数排序补足剩余槽位）
  const hardwarePriority = ['cisco', 'fortinet', 'netapp', 'huawei', 'ibm', 'brocade', 'palo alto', 'h3c', 'dell', 'hpe', 'aruba', 'lenovo', 'check point']
  for (const key of hardwarePriority) {
    const sub = subByKey.get(key)
    if (!sub || sub.enabled === 0 || sub.reviewStatus === 'blocked') continue
    if (sub.source !== 'device' && sub.source !== 'manual') continue
    pushTarget(sub.keyword, sub.nvdQuery || sub.displayName, { resultsPerPage: 12, preferLatest: true })
  }

  return targets
}

// ========== 厂商 PSIRT 通告索引中继（notcve.org）通用解析 ==========
// 背景（2026-12-19/21 实测）：Dell / NetApp / HPE / Huawei / IBM / F5 / Check Point / Palo Alto 官网普遍有 Akamai 403、SPA 壳或停更 RSS；
// 通过统一表格结构的 PSIRT 索引页中继解析通告编号/标题/发布日期/CVE；结构变更解析为 0 条时抓取层抛错进源健康红灯。

// 消费级/外设类通告与客户机房无关，入索引即过滤
const DELL_DSA_NOISE_RE = /\b(?:alienware|inspiron|\bxps\b|latitude|optiplex|precision|vostro|chromebook|dell\s+dock|keyboard|mouse|webcam|dell\s+speaker|dell\s+monitor|dell\s+cinema|mobile\s+connect|supportassist\s+for\s+(?:home\s+)?pcs?|thinos)\b/i

function isDellDsaNoise(title) {
  return DELL_DSA_NOISE_RE.test(String(title || ''))
}

// 从 DSA 标题提取产品名："Security update for Dell System Update (DSU) Vulnerabilities" → "Dell System Update (DSU)"
function extractDellDsaProduct(title) {
  let t = String(title || '')
    .replace(/\bDSA-\d{4}-\d+\s*:?\s*/i, '')
    .replace(/\bsecurity\s+updates?\s+for\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  t = t.replace(/^for\s+/i, '')
  t = t.split(/\s+(?:for\s+)?(?:multiple\s+)?(?:third[- ]party\s+component\s+)?vulnerabilit(?:y|ies)\b/i)[0]
  t = t.split(/\s+for\s+(?:a|an|multiple)\b/i)[0]
  return t.replace(/[\s,:;·-]+$/, '').trim()
}

// 通用解析 PSIRT 通告索引页（表格行：发布日期 / 通告编号 / 标题 / CVE）
function parsePsirtIndexHtml(html, { idPattern, limit = 25 } = {}) {
  const text = String(html || '')
  if (!text) return []
  const rows = []
  const seen = new Set()
  const rowBlocks = text.match(/<tr\b[\s\S]*?<\/tr>/gi) || []
  const fallbackIdRe = idPattern || /\b([A-Za-z][A-Za-z0-9._-]{1,24}-\d{4}[-:]\d+(?:-\d+)?|\bNTAP-\d{8}-\d{4}|\bHPESB[A-Z]{2}\d{4,6}|\bIBM-PSIRT-\d+|\bsk\d{5,8}|\bK\d{6,10})\b/i
  for (const block of rowBlocks) {
    const advIdCellMatch = block.match(/class=["']adv-id["'][^>]*>\s*<a[^>]*>([^<]+)<\/a>/i)
    let advisoryId = advIdCellMatch ? decodeXmlEntities(advIdCellMatch[1]).trim() : ''
    if (!advisoryId) {
      const idMatch = block.match(fallbackIdRe)
      if (!idMatch) continue
      advisoryId = String(idMatch[0]).trim()
    }
    if (!advisoryId || seen.has(advisoryId)) continue
    const dateMatch = block.match(/title=["'](\d{4}-\d{2}-\d{2})["']/i)
      || block.match(/\b(\d{4}-\d{2}-\d{2})\b/)
    const titleMatch = block.match(/class=["']adv-title["'][^>]*\btitle=["']([^"']+)["']/i)
      || block.match(/class=["']adv-title["'][^>]*>([\s\S]*?)<\/td>/i)
    let title = titleMatch ? decodeXmlEntities(titleMatch[1]) : ''
    if (!title) {
      const cells = (block.match(/<td\b[\s\S]*?<\/td>/gi) || []).map((c) => decodeXmlEntities(c))
      title = cells.sort((a, b) => b.length - a.length)[0] || ''
    }
    if (!title) continue
    const cves = [...new Set((block.match(/CVE-\d{4}-\d{4,7}/gi) || []).map((c) => c.toUpperCase()))]
    seen.add(advisoryId)
    rows.push({
      advisoryId,
      title: title.trim(),
      publishedDate: dateMatch ? dateMatch[1] : null,
      cves,
    })
    if (rows.length >= limit) break
  }
  return rows
}

// 解析 Dell PSIRT 通告索引页（保留向后兼容导出）
function parseDellDsaIndexHtml(html, { limit = 25 } = {}) {
  return parsePsirtIndexHtml(html, {
    idPattern: /\bDSA-(\d{4})-(\d{1,5})\b/i,
    limit,
  }).map((row) => ({
    dsaId: row.advisoryId.toUpperCase(),
    title: row.title,
    publishedDate: row.publishedDate,
    cves: row.cves,
  }))
}

module.exports = {
  BUILTIN_SUBSCRIPTIONS,
  ORDER_DISCOVERY_DICTIONARY,
  SEVERITY_ORDER,
  SEVERITY_LABELS,
  CATEGORY_LABELS,
  normalizeVendorKey,
  cvssToSeverity,
  severityRank,
  containsToken,
  inferVendorsFromModelText,
  extractDeviceFamilyTokens,
  extractOrderKeywords,
  parseRssXml,
  parseNvdCve,
  isNoiseIntel,
  classifyIntelCategory,
  matchIntelAgainstInventory,
  buildDynamicNvdQueries,
  isDellDsaNoise,
  extractDellDsaProduct,
  parsePsirtIndexHtml,
  parseDellDsaIndexHtml,
}
