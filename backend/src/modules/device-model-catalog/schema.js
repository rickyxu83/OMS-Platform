const { query } = require('../../config/db')

let deviceModelCatalogTableReady = false
let deviceModelAliasesTableReady = false
let deviceModelPendingTableReady = false

async function ensureDeviceModelCatalogTable(connection = null) {
  if (!connection && deviceModelCatalogTableReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql) => [await query(sql)]
  await execute(
    `CREATE TABLE IF NOT EXISTS device_model_catalog (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      brand VARCHAR(100) NOT NULL,
      category ENUM('server','storage','network') NOT NULL,
      canonical_model VARCHAR(255) NOT NULL,
      part_number VARCHAR(255) DEFAULT NULL,
      source_provider VARCHAR(50) NOT NULL DEFAULT 'fixture',
      source_reference VARCHAR(255) DEFAULT NULL,
      priority INT NOT NULL DEFAULT 0,
      confidence DECIMAL(3,2) NOT NULL DEFAULT 1.00,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      synced_at TIMESTAMP NULL DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_catalog_brand_cat_model (brand, category, canonical_model)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  const [catalogColumns] = await execute(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'device_model_catalog'
       AND column_name = 'part_number'`,
  )
  if (!catalogColumns.length) {
    await execute('ALTER TABLE device_model_catalog ADD COLUMN part_number VARCHAR(255) DEFAULT NULL AFTER canonical_model')
  }
  if (!connection) {
    deviceModelCatalogTableReady = true
  }
}

async function ensureDeviceModelAliasesTable(connection = null) {
  if (!connection && deviceModelAliasesTableReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql) => [await query(sql)]
  await execute(
    `CREATE TABLE IF NOT EXISTS device_model_aliases (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      catalog_id INT UNSIGNED NOT NULL,
      normalized_alias VARCHAR(255) NOT NULL,
      provider_scope VARCHAR(50) NOT NULL DEFAULT 'approved-v1',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_alias_cat_scope (catalog_id, normalized_alias, provider_scope),
      INDEX idx_alias_norm_scope (normalized_alias, provider_scope),
      CONSTRAINT fk_alias_catalog FOREIGN KEY (catalog_id) REFERENCES device_model_catalog(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  if (!connection) {
    deviceModelAliasesTableReady = true
  }
}

// harvest 待审清单（一期 A）：出现 1 次或品牌/类别推断没把握的型号落表存起来，周报列出，不静默丢弃
async function ensureDeviceModelCatalogPendingTable(connection = null) {
  if (!connection && deviceModelPendingTableReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql) => [await query(sql)]
  await execute(
    `CREATE TABLE IF NOT EXISTS device_model_catalog_pending (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      observed_model VARCHAR(255) NOT NULL,
      occurrences INT NOT NULL DEFAULT 1,
      inferred_brand VARCHAR(100) DEFAULT NULL,
      inferred_category VARCHAR(32) DEFAULT NULL,
      inferred_model VARCHAR(255) DEFAULT NULL,
      reason VARCHAR(64) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      first_seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_pending_model (observed_model)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  if (!connection) {
    deviceModelPendingTableReady = true
  }
}

// netbox 近似待审需要候选条目 id（三期）：存量表惰性补列
async function ensurePendingCandidateColumn() {
  await query(`ALTER TABLE device_model_catalog_pending ADD COLUMN IF NOT EXISTS candidate_catalog_id INT UNSIGNED DEFAULT NULL`)
}

module.exports = {
  ensureDeviceModelCatalogTable,
  ensureDeviceModelAliasesTable,
  ensureDeviceModelCatalogPendingTable,
  ensurePendingCandidateColumn,
}
