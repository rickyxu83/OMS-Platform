'use strict'
// ERP 镜像层独立查询服务（徐 2026-12-23：镜像与 OMS 解耦准备）
// 只读 erp_raw_* 镜像表，独立进程/容器部署；未来镜像放公司内网，云端 OMS 经腾讯云 VPN+FortiGate IPsec
// 直连本服务查询，OMS 后端经 ERP_MIRROR_URL 经 HTTP 访问（接口边界已在此服务固化，表结构语义不变）。
// 路由：
//   GET /health                      存活+DB 探测
//   GET /mirror/customers/:cusNo     单个客户镜像（含 raw_json）
//   GET /mirror/customers?keyword=   客户名/编号模糊搜索
//   GET /mirror/employees?keyword=   员工镜像搜索
//   GET /mirror/raw/:table?keyword=  通用镜像查询（白名单 erp_raw_inventory/purchase/shipment）
const http = require('http')
const mysql = require('mysql2/promise')

const PORT = Number(process.env.MIRROR_PORT || 8090)
const RAW_TABLES = new Set(['erp_raw_inventory', 'erp_raw_purchase', 'erp_raw_shipment'])
const KEYWORD_COLUMN = {
  erp_raw_inventory: 'raw_json',
  erp_raw_purchase: 'raw_json',
  erp_raw_shipment: 'raw_json',
}

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'oms_platform',
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 5),
  namedPlaceholders: true,
  dateStrings: true,
})

function send(res, code, data) {
  const body = JSON.stringify(data)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(body)
}

async function searchCustomers(url, res) {
  const keyword = String(url.searchParams.get('keyword') || '').trim()
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200)
  const params = { limit }
  let where = ''
  if (keyword) {
    where = 'WHERE cus_name LIKE :kw OR cus_no LIKE :kw'
    params.kw = `%${keyword}%`
  }
  const [rows] = await pool.execute(
    `SELECT cus_no AS cusNo, cus_name AS cusName, raw_json AS rawJson, last_synced_at AS lastSyncedAt
     FROM erp_raw_customers ${where} ORDER BY cus_no LIMIT :limit`,
    params,
  )
  send(res, 200, { items: rows })
}

async function getCustomer(cusNo, res) {
  const [rows] = await pool.execute(
    'SELECT cus_no AS cusNo, cus_name AS cusName, raw_json AS rawJson, last_synced_at AS lastSyncedAt FROM erp_raw_customers WHERE cus_no = :cusNo LIMIT 1',
    { cusNo },
  )
  if (!rows[0]) return send(res, 404, { error: '客户不存在' })
  send(res, 200, rows[0])
}

async function searchEmployees(url, res) {
  const keyword = String(url.searchParams.get('keyword') || '').trim()
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200)
  const params = { limit }
  let where = ''
  if (keyword) {
    where = 'WHERE raw_json LIKE :kw'
    params.kw = `%${keyword}%`
  }
  const [rows] = await pool.execute(
    `SELECT business_key AS businessKey, raw_json AS rawJson, last_synced_at AS lastSyncedAt
     FROM erp_raw_employees ${where} ORDER BY business_key LIMIT :limit`,
    params,
  )
  send(res, 200, { items: rows })
}

async function searchRaw(table, url, res) {
  if (!RAW_TABLES.has(table)) return send(res, 400, { error: '表不在白名单' })
  const keyword = String(url.searchParams.get('keyword') || '').trim()
  const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200)
  const params = { limit }
  let where = ''
  if (keyword) {
    where = `WHERE ${KEYWORD_COLUMN[table]} LIKE :kw`
    params.kw = `%${keyword}%`
  }
  const [rows] = await pool.execute(
    `SELECT business_key AS businessKey, raw_json AS rawJson, last_synced_at AS lastSyncedAt
     FROM ${table} ${where} ORDER BY business_key LIMIT :limit`,
    params,
  )
  send(res, 200, { items: rows })
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (req.method !== 'GET') return send(res, 405, { error: 'only GET' })
    if (path === '/health') {
      await pool.execute('SELECT 1')
      return send(res, 200, { ok: true, mode: 'mirror', db: 'up' })
    }
    const customerMatch = path.match(/^\/mirror\/customers\/([A-Za-z0-9]+)$/)
    if (customerMatch) return await getCustomer(customerMatch[1], res)
    if (path === '/mirror/customers') return await searchCustomers(url, res)
    if (path === '/mirror/employees') return await searchEmployees(url, res)
    const rawMatch = path.match(/^\/mirror\/raw\/([a-z_]+)$/)
    if (rawMatch) return await searchRaw(rawMatch[1], url, res)
    send(res, 404, { error: 'not found' })
  } catch (err) {
    console.error('[mirror-service]', err)
    send(res, 500, { error: String(err?.message || err) })
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[mirror-service] ERP 镜像查询服务监听 :${PORT}（只读 erp_raw_*，内网专用）`)
})
