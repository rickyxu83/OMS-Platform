// ERP 整合 M1：镜像层与绑定数据模型（spec v2，徐拍板 AGY 方案）
// 设计要点：
// - erp_raw_* 镜像表 = 主键 + 少量索引列 + raw_json（整行原文）+ row_hash + last_synced_at
//   采集器通用写入、零业务判断；业务查询由 OMS 侧读 raw_json 解析，新增字段不用改表结构。
// - 所有表 CREATE TABLE IF NOT EXISTS / 条件 ALTER（惰性迁移，幂等）。
const { query } = require('../../config/db')

let ready = false

async function ensureErpIntegrationSchema() {
  if (ready) return

  // 客户全量镜像（~890 家）：cus_no 主键 + cus_name 索引列 + 整行 JSON
  await query(`CREATE TABLE IF NOT EXISTS erp_raw_customers (
    cus_no VARCHAR(32) NOT NULL COMMENT 'ERP 客户编号（CUS_CUS_MAS.CUS_NO）',
    cus_name VARCHAR(255) NULL COMMENT 'ERP 客户名（GBK 解码后）',
    raw_json LONGTEXT NOT NULL COMMENT '整行原始字段 JSON（采集器原样写入，含全部 ERP 列）',
    row_hash CHAR(64) NOT NULL COMMENT '行内容 SHA-256（变更检测，不变不写库）',
    last_synced_at DATETIME NOT NULL,
    PRIMARY KEY (cus_no),
    KEY idx_erp_raw_customers_name (cus_name(100))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)

  // 库存/采购/出货/员工通用镜像：business_key 由采集器按配置主键列拼接
  // erp_raw_employees = COM_SEC 员工镜像（工号自动匹配底座；采集器 sourceSql 已剔除 PASSWD 并列带 COM_DEP 部门名）
  for (const table of ['erp_raw_inventory', 'erp_raw_purchase', 'erp_raw_shipment', 'erp_raw_employees']) {
    await query(`CREATE TABLE IF NOT EXISTS ${table} (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      business_key VARCHAR(192) NOT NULL COMMENT '业务主键（采集器按配置主键列拼接）',
      raw_json LONGTEXT NOT NULL COMMENT '整行原始字段 JSON',
      row_hash CHAR(64) NOT NULL,
      last_synced_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_${table}_bkey (business_key),
      KEY idx_${table}_synced (last_synced_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  }

  // 同步运行健康（借鉴 tech-intel 源健康灯）：每表每次运行一行
  await query(`CREATE TABLE IF NOT EXISTS erp_sync_runs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    table_name VARCHAR(64) NOT NULL COMMENT '镜像表名或源表名',
    run_at DATETIME NOT NULL,
    mode VARCHAR(16) NOT NULL DEFAULT 'full',
    fetched INT NOT NULL DEFAULT 0,
    changed INT NOT NULL DEFAULT 0,
    errors INT NOT NULL DEFAULT 0,
    duration_ms INT NOT NULL DEFAULT 0,
    error_message TEXT NULL,
    PRIMARY KEY (id),
    KEY idx_erp_sync_runs_table_time (table_name, run_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)

  // 首次对齐人工确认清单
  await query(`CREATE TABLE IF NOT EXISTS erp_customer_align (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    erp_customer_no VARCHAR(32) NOT NULL,
    erp_name VARCHAR(255) NOT NULL,
    oms_customer_id BIGINT UNSIGNED NULL COMMENT '候选 OMS 客户',
    match_type ENUM('exact','fuzzy','none') NOT NULL,
    score DECIMAL(5,2) NULL,
    status ENUM('pending','confirmed','rejected') NOT NULL DEFAULT 'pending',
    confirmed_by BIGINT UNSIGNED NULL,
    confirmed_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_erp_align_no_oms (erp_customer_no, oms_customer_id),
    KEY idx_erp_align_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)

  // OMS customers 加绑定列（只绑定不灌入；uk_customers_name_key 重名保护在对齐逻辑里处理）
  const cols = await query(
    `SELECT column_name AS columnName FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'customers' AND column_name IN ('erp_customer_no','erp_synced_at')`,
  )
  const existing = new Set(cols.map((c) => c.columnName))
  if (!existing.has('erp_customer_no')) {
    await query('ALTER TABLE customers ADD COLUMN erp_customer_no VARCHAR(32) NULL')
    await query('ALTER TABLE customers ADD UNIQUE KEY uk_customers_erp_no (erp_customer_no)')
  }
  if (!existing.has('erp_synced_at')) {
    await query('ALTER TABLE customers ADD COLUMN erp_synced_at DATETIME NULL')
  }

  // 允许多对一绑定（徐 2026-12-21：OMS 同法人多厂区（如矽品苏州一厂/二厂）可绑同一 ERP 编号）
  // 绑定仅映射不覆盖，唯一索引非必需；改为普通索引
  const idx = await query(
    `SELECT index_name AS name, non_unique AS nonUnique FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'customers' AND index_name = 'uk_customers_erp_no'`,
  )
  if (idx.length && Number(idx[0].nonUnique) === 0) {
    await query('ALTER TABLE customers DROP INDEX uk_customers_erp_no, ADD KEY idx_customers_erp_no (erp_customer_no)')
  }

  ready = true
}

module.exports = { ensureErpIntegrationSchema }
