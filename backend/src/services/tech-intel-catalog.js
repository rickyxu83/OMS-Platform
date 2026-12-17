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
    aliases: ['dell', '戴尔', 'dell emc', 'poweredge', 'powervault', 'powerstore', 'powerscale', 'idrac', 'dell vnx', 'emc vnx', 'vnx 5400', 'vnx5400', 'vnx 5500', 'dell unity', 'data domain', 'vxrail', 'isilon', 'openmanage', 'avamar', 'networker'],
    productTokens: ['poweredge', 'powervault', 'powerstore', 'powerscale', 'idrac', 'vnx', 'unity', 'data domain', 'ddos', 'vxrail', 'isilon', 'openmanage', 'avamar', 'networker', 'me4', 'me5', 'dd2500'],
  },
  {
    keyword: 'hpe',
    displayName: 'HPE',
    category: 'hardware',
    nvdQuery: 'Hewlett Packard Enterprise',
    aliases: ['hpe', '惠普', 'hewlett packard enterprise', 'proliant', 'hpe ilo', 'nimble', 'alletra', 'primera', '3par', 'hpe synergy', 'oneview', 'hpe msa', 'storeonce', 'simplivity'],
    productTokens: ['proliant', 'ilo', 'nimble', 'alletra', 'primera', '3par', 'synergy', 'oneview', 'msa', 'storeonce', 'simplivity', 'dl380', 'dl360', 'dl580'],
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
    aliases: ['huawei', '华为', 'oceanstor', 'fusionserver', 'cloudengine', 'euleros', 'ibmc', 'huawei usg', 'secospace', 'esight'],
    productTokens: ['oceanstor', 'fusionserver', 'cloudengine', 'ibmc', 'usg', 'secospace', 'huawei'],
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
    aliases: ['vmware', 'esxi', 'vcenter', 'vsphere', 'vmware vsan', 'vmware nsx', 'vmware tools', 'vmware aria', 'vmware workstation', 'vmware cloud foundation'],
    productTokens: ['vmware', 'esxi', 'vcenter', 'vsphere', 'vsan', 'nsx', 'aria', 'cloud foundation'],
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
    aliases: ['red hat', '红帽', 'redhat', 'rhel', 'centos', 'rocky linux', 'almalinux', 'openshift'],
    productTokens: ['red hat', 'rhel', 'enterprise linux', 'openshift'],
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
  if (/\bh3c\b|\bs3100\b|\bs5\d{3}\b|\bcomware\b|\buniserver\b/.test(text)) vendors.add('h3c')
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

// 从客户设备型号提取关键产品线/系列词（用于精确比对漏洞受影响型号，如 "Forti Gate FG-100E" → ["fortigate", "fortios", "fg-100e"]）
function extractDeviceFamilyTokens(modelText) {
  const lower = String(modelText || '').trim().toLowerCase()
  if (!lower) return []
  const tokens = new Set()
  // 常见产品线映射
  const familyRules = [
    [/forti\s*gate|fg-\d+/, ['fortigate', 'fortios']],
    [/forti\s*switch/, ['fortiswitch']],
    [/forti\s*manager/, ['fortimanager']],
    [/forti\s*analyzer/, ['fortianalyzer']],
    [/\bvnx\b/, ['vnx', 'vnx2', 'dell emc vnx']],
    [/powervault|me4\d{3}|me5\d{3}/, ['powervault', 'me4', 'me5']],
    [/poweredge|r\d{3,4}x?d?\b/, ['poweredge', 'idrac']],
    [/data\s*domain|\bdd\d{3,4}\b/, ['data domain', 'ddos']],
    [/powerstore/, ['powerstore']],
    [/powerscale|isilon/, ['powerscale', 'isilon', 'onefs']],
    [/\bfas\d{3,4}\b|\baff\b/, ['ontap', 'fas', 'aff']],
    [/\be28\d{2}\b|\be5\d{3}\b|e-series/, ['e-series', 'santricity']],
    [/proliant|dl\d{3}\s*gen\d/, ['proliant', 'ilo', 'oneview']],
    [/nimble/, ['nimble', 'nimbleos']],
    [/alletra/, ['alletra']],
    [/primera|3par/, ['primera', '3par']],
    [/catalyst/, ['catalyst', 'ios xe', 'ios']],
    [/\bucs\b/, ['ucs', 'cisco ucs']],
    [/nexus/, ['nexus', 'nx-os']],
    [/pa-\d{3,4}|palo\s*alto/, ['pan-os', 'globalprotect', 'palo alto']],
    [/storwize|v3700|v5000|v7000/, ['storwize', 'spectrum virtualize', 'flashsystem']],
    [/2005-b|2498-b|brocade/, ['fabric os', 'brocade', 'sannav']],
    [/s3100|s5\d{3}|h3c/, ['comware', 'h3c']],
    [/oceanstor/, ['oceanstor']],
    [/fusionserver/, ['fusionserver', 'ibmc']],
    [/aruba/, ['arubaos', 'aruba', 'clearpass']],
    [/thinksystem/, ['thinksystem', 'xclarity']],
    [/synology/, ['dsm', 'synology']],
    [/qnap/, ['qts', 'quts', 'qnap']],
  ]
  for (const [re, familyList] of familyRules) {
    if (re.test(lower)) {
      for (const f of familyList) tokens.add(f)
    }
  }
  // 同时也提取具体的型号代码（如 FG-100E, FAS2750, VNX5400, DL380, PA-450, ME4012）
  const modelCodes = lower.match(/[a-z]{2,6}[-]?\d{2,5}[a-z0-9]*/g) || []
  for (const code of modelCodes) {
    if (code.length >= 4 && !/^gen\d+$/.test(code)) tokens.add(code)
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
    const verMatches = rawText.matchAll(/\b([A-Z][A-Za-z0-9_-]{3,20})\s+(?:v|ver\.?)?\d+\.\d+(?:\.\d+)?\b/g)
    for (const m of verMatches) {
      const rawName = m[1]
      const key = rawName.toLowerCase()
      if (IGNORED_UNKNOWN_TOKENS.has(key)) continue
      // 已在内置或扩展词典中的跳过
      if (allEntries.some((e) => e.keyword === key || e.aliases.includes(key))) continue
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
  for (const cand of unknownCandidates.values()) {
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

  // 从 CPE 配置提取受影响产品/版本范围 + 修复版本
  const affectedModels = []
  const fixedVersions = []
  const seenModels = new Set()
  const seenFixes = new Set()
  const configs = Array.isArray(cve.configurations) ? cve.configurations : []
  for (const cfg of configs) {
    for (const node of (cfg.nodes || [])) {
      for (const match of (node.cpeMatch || [])) {
        if (match.vulnerable === false) continue
        const parts = String(match.criteria || '').split(':')
        if (parts.length < 6) continue
        const vendor = parts[3].replace(/_/g, ' ')
        const product = parts[4].replace(/_/g, ' ')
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
    fixedVersions: fixedVersions.length ? fixedVersions.join('；') : null,
    vendorUrl,
    source: 'nvd',
    sourceName: 'NIST NVD 漏洞库',
    publishedAt: safeParseDate(cve.published || cve.lastModified),
  }
}

/**
 * 严格「命中才推」匹配器：将单条原始情报与订阅池 + 型号库 + 客户在用设备 + 工单软件映射做比对
 * @param {object} item 原始情报
 * @param {object} inventory
 *   - subscriptions: Array<{ keyword, displayName, category, aliases, source }>
 *   - catalogModels: Array<{ brand, brandKey, category, model }>
 *   - customerDevices: Array<{ customerId, customerName, model, vendorKeys, familyTokens }>
 *   - orderKeywordCustomers: Map<keyword, Array<{ customerId, customerName }>>
 */
function matchIntelAgainstInventory(item, inventory) {
  // 优先匹配结构化厂商/产品/标题/CPE，避免长英文摘要中的偶然提及造成误归属（如 Google Brotli 误标 Cisco）
  const hasStructuredTarget = Boolean(
    item.source === 'cisa_kev'
      || (Array.isArray(item.affectedModels) && item.affectedModels.length > 0),
  )
  const primaryMatchText = [
    item.source === 'nvd' ? '' : (item.vendorHint || ''),
    item.productHint || '',
    item.title || '',
    ...(Array.isArray(item.affectedModels) ? item.affectedModels : []),
  ].join(' ').toLowerCase()
  const haystack = hasStructuredTarget
    ? primaryMatchText
    : `${primaryMatchText} ${item.summary || ''}`.toLowerCase()
  const fullContextForModel = `${primaryMatchText} ${item.summary || ''}`.toLowerCase()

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
    if (sub.enabled === false || sub.enabled === 0) continue
    const aliases = Array.isArray(sub.aliases) && sub.aliases.length ? sub.aliases : [sub.keyword, sub.displayName]
    // 若情报自带明确 vendorHint（如 CISA KEV 的 vendorProject），优先校验
    const hit = aliases.some((alias) => containsToken(haystack, alias))
    if (hit) matchedSubs.push(sub)
  }

  if (!matchedSubs.length) {
    return { matched: false }
  }

  // 主归属订阅：优先客户在用硬件 > 型号库硬件 > 虚拟化/备份/OS/工单软件
  matchedSubs.sort((a, b) => {
    const scoreOf = (s) => {
      if (customerVendorSet.has(s.keyword)) return 40
      if (catalogBrandSet.has(s.keyword)) return 30
      if (s.source === 'order') return 25
      if (s.category !== 'hardware') return 20
      return 10
    }
    return scoreOf(b) - scoreOf(a)
  })

  const primary = matchedSubs[0]
  const matchedKeywordSet = new Set(matchedSubs.map((s) => s.keyword))

  // 硬件类情报：必须在客户在用设备、型号库、或工单发现的硬件关键词中命中才推送（严格「命中才推」）
  if (primary.category === 'hardware') {
    const inCustomer = [...matchedKeywordSet].some((k) => customerVendorSet.has(k))
    const inCatalog = [...matchedKeywordSet].some((k) => catalogBrandSet.has(k))
    const inOrder = matchedSubs.some((s) => s.source === 'order')
    if (!inCustomer && !inCatalog && !inOrder) {
      return { matched: false }
    }
  }

  // 1) 匹配设备型号库
  const matchedCatalog = []
  const seenCatalog = new Set()
  for (const cm of catalogModels) {
    if (!matchedKeywordSet.has(cm.brandKey)) continue
    const familyTokens = extractDeviceFamilyTokens(cm.model)
    const exactHit = familyTokens.some((tok) => containsToken(fullContextForModel, tok))
    if (exactHit && !seenCatalog.has(cm.model)) {
      seenCatalog.add(cm.model)
      matchedCatalog.push({ brand: cm.brand, model: cm.model, category: cm.category, exact: true })
    }
    if (matchedCatalog.length >= 8) break
  }

  // 2) 匹配客户在用设备（先按具体产品线/型号精确命中，退而按厂商在用设备兜底标注）
  const exactCustomerMap = new Map()
  const vendorCustomerMap = new Map()
  for (const dev of customerDevices) {
    const hasVendor = (dev.vendorKeys || []).some((vk) => matchedKeywordSet.has(vk))
    if (!hasVendor) continue
    const familyHit = (dev.familyTokens || []).some((tok) => containsToken(fullContextForModel, tok))
    const targetMap = familyHit ? exactCustomerMap : vendorCustomerMap
    let rec = targetMap.get(dev.customerId)
    if (!rec) {
      rec = {
        customerId: dev.customerId,
        customerName: dev.customerName,
        deviceCount: 0,
        models: [],
        matchType: familyHit ? 'model' : 'vendor',
      }
      targetMap.set(dev.customerId, rec)
    }
    rec.deviceCount += 1
    if (dev.model && !rec.models.includes(dev.model)) rec.models.push(dev.model)
  }

  // 软件/虚拟化/OS/备份类：结合历史工单中出现过该软件关键词的客户，提示可能涉及客户
  const orderCustomerMap = new Map()
  for (const kw of matchedKeywordSet) {
    const list = orderKeywordCustomers.get(kw) || []
    for (const c of list) {
      if (!orderCustomerMap.has(c.customerId)) {
        orderCustomerMap.set(c.customerId, {
          customerId: c.customerId,
          customerName: c.customerName,
          deviceCount: 0,
          models: [`历史工单涉及 ${primary.displayName}`],
          matchType: 'order',
        })
      }
    }
  }

  let affectedCustomers = []
  let matchScope = primary.category === 'hardware' ? 'catalog' : 'order_software'
  if (exactCustomerMap.size > 0) {
    affectedCustomers = [...exactCustomerMap.values()]
    matchScope = 'customer_model'
  } else if (vendorCustomerMap.size > 0) {
    affectedCustomers = [...vendorCustomerMap.values()]
    matchScope = 'customer_vendor'
  } else if (orderCustomerMap.size > 0) {
    affectedCustomers = [...orderCustomerMap.values()]
    matchScope = 'order_software'
  }

  affectedCustomers.sort((a, b) => b.deviceCount - a.deviceCount || a.customerName.localeCompare(b.customerName, 'zh-CN'))

  return {
    matched: true,
    vendor: primary.displayName,
    vendorKey: primary.keyword,
    category: primary.category,
    matchScope,
    matchedKeywords: matchedSubs.map((s) => s.displayName),
    matchedCatalogModels: matchedCatalog,
    affectedCustomers: affectedCustomers.slice(0, 20),
  }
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
  matchIntelAgainstInventory,
}
