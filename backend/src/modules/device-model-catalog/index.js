const { query } = require('../../config/db')
const { ensureDeviceModelCatalogTable, ensureDeviceModelAliasesTable, ensureDeviceModelCatalogPendingTable } = require('./schema')
const { normalizeAlias, deduplicateAliases, resolveAlias, isAmbiguous } = require('./normalize')
const FIXTURE_DATA = require('./fixture-data')
const { ingestFixtureData } = require('./ingest')

async function initializeDeviceModelCatalog() {
  await ensureDeviceModelCatalogTable()
  await ensureDeviceModelAliasesTable()
  await ensureDeviceModelCatalogPendingTable()
  await ingestFixtureData(query, FIXTURE_DATA, 'approved-v1', { deactivateMissingFixtures: true })
  console.log('[device-model-catalog] Tables ensured')
}

module.exports = {
  initializeDeviceModelCatalog,
  ensureDeviceModelCatalogTable,
  ensureDeviceModelAliasesTable,
  ensureDeviceModelCatalogPendingTable,
  normalizeAlias,
  deduplicateAliases,
  resolveAlias,
  isAmbiguous,
}
