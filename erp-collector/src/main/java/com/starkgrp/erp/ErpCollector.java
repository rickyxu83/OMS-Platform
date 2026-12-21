package com.starkgrp.erp;

import com.fasterxml.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.nio.charset.Charset;
import java.sql.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * ERP M1 瘦 JDBC 采集器（spec v2，徐拍板 AGY 方案）。
 *
 * 职责单一：连 Oracle9i（ojdbc8/JDK17）→ 驱动自动字符集转码（getString 即正确中文）→ 原样写 OMS MariaDB erp_raw_* 镜像表。
 * 零业务判断：对齐、绑定、查询、报表全部在 OMS Node 侧。
 *
 * 环境变量：
 *   ERP_SYNC_ENABLED        总开关（默认 false；false 时直接退出，容器不启动同步）
 *   ERP_JDBC_URL            例 jdbc:oracle:thin:@//172.18.8.28:1521/ORCL（只许测试库）
 *   ERP_DB_USER / ERP_DB_PASSWORD
 *   ERP_DB_ROLE             业务角色（每次建连后 SET ROLE；重连也重新执行）
 *   ERP_DB_ROLE_PASSWORD    可选（角色带密码时）
 *   ERP_TABLES              表清单 JSON：[{"source":"CUS_CUS_MAS","target":"erp_raw_customers",
 *                           "pk":"CUS_NO","nameColumn":"CUS_NAME"}]
 *                           pk 支持多列逗号分隔（拼 business_key）；target 必须在允许清单内
 *   ERP_SYNC_INTERVAL_MINUTES  默认 15
 *   MYSQL_JDBC_URL / MYSQL_USER / MYSQL_PASSWORD  OMS MariaDB
 *
 * 安全红线：只允许只读 SELECT；禁止任何写 Oracle 的语句；禁止生产库地址由部署侧把关。
 */
public final class ErpCollector {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Set<String> ALLOWED_TARGETS = Set.of(
            "erp_raw_customers", "erp_raw_inventory", "erp_raw_purchase", "erp_raw_shipment");

    record TableConf(String source, String sourceSql, String target, List<String> pk, String nameColumn) {
        String businessKey(Map<String, Object> row) {
            StringBuilder sb = new StringBuilder();
            for (String col : pk) {
                if (sb.length() > 0) sb.append('|');
                sb.append(Objects.toString(row.get(col), ""));
            }
            return sb.toString();
        }
        /** sourceSql 优先（只读 SELECT，支持 JOIN 带出品名等）；否则 SELECT * FROM source */
        String querySql() {
            return sourceSql != null && !sourceSql.isBlank() ? sourceSql : "SELECT * FROM " + source;
        }
    }

    public static void main(String[] args) throws Exception {
        // 显式注册 JDBC 驱动（uber-jar 下 ServiceLoader 双保险）
        Class.forName("oracle.jdbc.driver.OracleDriver");
        Class.forName("org.mariadb.jdbc.Driver");
        // 探测模式：只读打印实列与采样（联调用），不写 MySQL、不需要总开关
        if (args.length > 0 && args[0].equals("--probe")) {
            runProbe(args.length > 1 ? args[1] : null);
            return;
        }
        // 只读查询模式（联调诊断）：java -jar app.jar --query "SELECT ..."；仅允许 SELECT/WITH
        if (args.length > 0 && args[0].equals("--query")) {
            runQuery(args.length > 1 ? args[1] : "");
            return;
        }
        boolean once = args.length > 0 && args[0].equals("--once");
        if (!"true".equalsIgnoreCase(env("ERP_SYNC_ENABLED", "false"))) {
            System.out.println("[erp-collector] ERP_SYNC_ENABLED != true，同步未启用，退出。");
            return;
        }
        String oracleUrl = requireEnv("ERP_JDBC_URL");
        String mysqlUrl = requireEnv("MYSQL_JDBC_URL");
        String tablesJson = requireEnv("ERP_TABLES");
        int interval = Integer.parseInt(env("ERP_SYNC_INTERVAL_MINUTES", "15"));

        List<TableConf> tables = parseTables(tablesJson);
        System.out.printf("[erp-collector] 启动：%d 张表，间隔 %d 分钟%n", tables.size(), interval);

        // 启动即 ensure 全部镜像表与 runs 表（与 Oracle 是否可用无关，失败也能记运行日志）
        try (Connection mysql = openMysql(mysqlUrl)) {
            for (TableConf t : tables) ensureTargetTable(mysql, t);
        }

        // 主循环：每轮全量拉取 + row_hash 变更检测；单表失败隔离不影响其他表；--once 跑一轮退出（联调验证）
        while (true) {
            long roundStart = System.currentTimeMillis();
            for (TableConf t : tables) {
                try {
                    syncOneTable(oracleUrl, mysqlUrl, t);
                } catch (Exception e) {
                    System.err.printf("[erp-collector] 表 %s 同步失败：%s%n", t.source(), e.getMessage());
                    recordRun(mysqlUrl, t.target(), 0, 0, 1,
                            System.currentTimeMillis() - roundStart, e.getMessage());
                }
            }
            if (once) return;
            Thread.sleep(interval * 60_000L);
        }
    }

    private static void syncOneTable(String oracleUrl, String mysqlUrl, TableConf t) throws Exception {
        long start = System.currentTimeMillis();
        int fetched = 0, changed = 0;
        try (Connection oracle = openOracle(oracleUrl);
             Connection mysql = openMysql(mysqlUrl)) {
            ensureTargetTable(mysql, t);
            String sql = t.querySql(); // 源表/只读 SQL 来自部署配置（非用户输入）
            try (Statement st = oracle.createStatement();
                 ResultSet rs = st.executeQuery(sql)) {
                ResultSetMetaData md = rs.getMetaData();
                int cols = md.getColumnCount();
                String upsert = upsertSql(t);
                try (PreparedStatement ps = mysql.prepareStatement(upsert)) {
                    while (rs.next()) {
                        Map<String, Object> row = new LinkedHashMap<>();
                        for (int i = 1; i <= cols; i++) {
                            row.put(md.getColumnLabel(i), readValue(rs, md, i));
                        }
                        String rawJson = JSON.writeValueAsString(row);
                        String hash = sha256(rawJson);
                        String key = t.businessKey(row);
                        if (key.isBlank()) continue; // 无主键行跳过（防御）
                        if ("erp_raw_customers".equals(t.target())) {
                            ps.setString(1, key);
                            ps.setString(2, Objects.toString(row.get(t.nameColumn()), null));
                            ps.setString(3, rawJson);
                            ps.setString(4, hash);
                        } else {
                            ps.setString(1, key);
                            ps.setString(2, rawJson);
                            ps.setString(3, hash);
                        }
                        int affected = ps.executeUpdate();
                        fetched++;
                        if (affected > 0) changed++; // insert=1 / 内容变更 update=2；无变化=0
                    }
                }
            }
        }
        recordRun(mysqlUrl, t.target(), fetched, changed, 0, System.currentTimeMillis() - start, null);
        System.out.printf("[erp-collector] %s → %s：读取 %d 行，变更 %d 行，耗时 %dms%n",
                t.source() == null ? "custom-sql" : t.source(), t.target(), fetched, changed, System.currentTimeMillis() - start);
    }

    /** 每次建连后必须 SET ROLE（连接断开重连也要重新执行，否则报表或视图不存在） */
    private static Connection openOracle(String url) throws SQLException {
        return openOracle(url, true);
    }

    private static Connection openOracle(String url, boolean requireRole) throws SQLException {
        Connection c = DriverManager.getConnection(url,
                requireEnv("ERP_DB_USER"), requireEnv("ERP_DB_PASSWORD"));
        String role = System.getenv("ERP_DB_ROLE");
        if (role != null && !role.isBlank()) {
            String rolePw = System.getenv("ERP_DB_ROLE_PASSWORD");
            try (Statement st = c.createStatement()) {
                st.execute("SET ROLE " + role + (rolePw != null && !rolePw.isBlank()
                        ? " IDENTIFIED BY " + rolePw : ""));
            }
        } else if (requireRole) {
            throw new IllegalStateException("缺少环境变量 ERP_DB_ROLE");
        }
        c.setReadOnly(true);
        return c;
    }

    /** 只读 SQL 诊断（联调用）：仅允许 SELECT/WITH 开头，打印结果集 */
    private static void runQuery(String sql) throws Exception {
        String normalized = sql.trim().toUpperCase();
        if (!normalized.startsWith("SELECT") && !normalized.startsWith("WITH")) {
            throw new IllegalArgumentException("--query 仅允许只读 SELECT/WITH");
        }
        try (Connection oracle = openOracle(requireEnv("ERP_JDBC_URL"), false);
             Statement st = oracle.createStatement();
             ResultSet rs = st.executeQuery(sql)) {
            ResultSetMetaData md = rs.getMetaData();
            int cols = md.getColumnCount();
            while (rs.next()) {
                Map<String, Object> row = new LinkedHashMap<>();
                for (int i = 1; i <= cols; i++) row.put(md.getColumnLabel(i), readValue(rs, md, i));
                System.out.println(JSON.writeValueAsString(row));
            }
        }
    }

    /** 联调探测：打印表实列（列名:类型）与最多 2 行采样（GBK 解码验证），只读不写任何库 */
    private static void runProbe(String singleTable) throws Exception {
        String oracleUrl = requireEnv("ERP_JDBC_URL");
        List<String> tables = singleTable != null
                ? List.of(singleTable)
                : parseTables(requireEnv("ERP_TABLES")).stream().map(TableConf::source).filter(Objects::nonNull).toList();
        try (Connection oracle = openOracle(oracleUrl, false)) {
            for (String table : tables) {
                System.out.println("=== " + table + " ===");
                try (Statement st = oracle.createStatement();
                     ResultSet rs = st.executeQuery("SELECT * FROM " + table + " WHERE ROWNUM <= 2")) {
                    ResultSetMetaData md = rs.getMetaData();
                    int cols = md.getColumnCount();
                    for (int i = 1; i <= cols; i++) {
                        System.out.printf("  %s : %s(%d)%n", md.getColumnLabel(i),
                                md.getColumnTypeName(i), md.getColumnDisplaySize(i));
                    }
                    while (rs.next()) {
                        Map<String, Object> row = new LinkedHashMap<>();
                        for (int i = 1; i <= cols; i++) row.put(md.getColumnLabel(i), readValue(rs, md, i));
                        System.out.println("  SAMPLE " + JSON.writeValueAsString(row));
                    }
                } catch (SQLException e) {
                    System.out.println("  ERROR: " + e.getMessage());
                }
            }
        }
    }

    private static Connection openMysql(String url) throws SQLException {
        // useAffectedRows=true：ON DUPLICATE 无内容变化时返回 0（否则 FOUND_ROWS 下 update 恒返 2，changed 统计失真）
        String full = url + (url.contains("?") ? "&" : "?") + "useAffectedRows=true";
        return DriverManager.getConnection(full,
                requireEnv("MYSQL_USER"), env("MYSQL_PASSWORD", ""));
    }

    /** 镜像表结构与 OMS backend erp-integration/schema.js 保持一致（两边均幂等 ensure） */
    private static void ensureTargetTable(Connection mysql, TableConf t) throws SQLException {
        String ddl;
        if ("erp_raw_customers".equals(t.target())) {
            ddl = "CREATE TABLE IF NOT EXISTS erp_raw_customers ("
                    + "cus_no VARCHAR(32) NOT NULL, cus_name VARCHAR(255) NULL,"
                    + "raw_json LONGTEXT NOT NULL, row_hash CHAR(64) NOT NULL,"
                    + "last_synced_at DATETIME NOT NULL, PRIMARY KEY (cus_no),"
                    + "KEY idx_erp_raw_customers_name (cus_name(100))"
                    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";
        } else {
            ddl = "CREATE TABLE IF NOT EXISTS " + t.target() + " ("
                    + "id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
                    + "business_key VARCHAR(192) NOT NULL, raw_json LONGTEXT NOT NULL,"
                    + "row_hash CHAR(64) NOT NULL, last_synced_at DATETIME NOT NULL,"
                    + "PRIMARY KEY (id), UNIQUE KEY uk_" + t.target() + "_bkey (business_key),"
                    + "KEY idx_" + t.target() + "_synced (last_synced_at)"
                    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";
        }
        try (Statement st = mysql.createStatement()) {
            st.execute(ddl);
            st.execute("CREATE TABLE IF NOT EXISTS erp_sync_runs ("
                    + "id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, table_name VARCHAR(64) NOT NULL,"
                    + "run_at DATETIME NOT NULL, mode VARCHAR(16) NOT NULL DEFAULT 'full',"
                    + "fetched INT NOT NULL DEFAULT 0, changed INT NOT NULL DEFAULT 0,"
                    + "errors INT NOT NULL DEFAULT 0, duration_ms INT NOT NULL DEFAULT 0,"
                    + "error_message TEXT NULL, PRIMARY KEY (id),"
                    + "KEY idx_erp_sync_runs_table_time (table_name, run_at)"
                    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
        }
    }

    private static String upsertSql(TableConf t) {
        // 注意 SET 顺序：IF(row_hash=...) 必须排在 row_hash=VALUES(row_hash) 之前（否则永远判等成立）；
        // last_synced_at=内容最后变更时间（数据截至）；采集器存活由 erp_sync_runs.run_at 表达。
        if ("erp_raw_customers".equals(t.target())) {
            return "INSERT INTO erp_raw_customers (cus_no, cus_name, raw_json, row_hash, last_synced_at)"
                    + " VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE"
                    + " cus_name=VALUES(cus_name),"
                    + " last_synced_at=IF(row_hash=VALUES(row_hash),last_synced_at,NOW()),"
                    + " raw_json=IF(row_hash=VALUES(row_hash),raw_json,VALUES(raw_json)),"
                    + " row_hash=VALUES(row_hash)";
        }
        return "INSERT INTO " + t.target() + " (business_key, raw_json, row_hash, last_synced_at)"
                + " VALUES (?,?,?,NOW()) ON DUPLICATE KEY UPDATE"
                + " last_synced_at=IF(row_hash=VALUES(row_hash),last_synced_at,NOW()),"
                + " raw_json=IF(row_hash=VALUES(row_hash),raw_json,VALUES(raw_json)),"
                + " row_hash=VALUES(row_hash)";
    }

    private static void recordRun(String mysqlUrl, String table, int fetched, int changed,
                                  int errors, long durationMs, String errorMessage) {
        try (Connection mysql = openMysql(mysqlUrl);
             PreparedStatement ps = mysql.prepareStatement(
                     "INSERT INTO erp_sync_runs (table_name, run_at, mode, fetched, changed, errors, duration_ms, error_message)"
                             + " VALUES (?,NOW(),'full',?,?,?,?,?)")) {
            ps.setString(1, table);
            ps.setInt(2, fetched);
            ps.setInt(3, changed);
            ps.setInt(4, errors);
            ps.setLong(5, durationMs);
            ps.setString(6, errorMessage);
            ps.executeUpdate();
        } catch (Exception e) {
            System.err.println("[erp-collector] 写运行日志失败：" + e.getMessage());
        }
    }

    /** VARCHAR 直接 getString：ojdbc8 驱动按数据库字符集自动转 Unicode（实测 AL32UTF8 下 getBytes+GBK 反而乱码）；NUMBER→BigDecimal；DATE/TIMESTAMP→ISO 字符串 */
    private static Object readValue(ResultSet rs, ResultSetMetaData md, int i) throws SQLException {
        int type = md.getColumnType(i);
        return switch (type) {
            case Types.VARCHAR, Types.CHAR, Types.LONGVARCHAR -> rs.getString(i);
            case Types.NUMERIC, Types.DECIMAL -> {
                BigDecimal v = rs.getBigDecimal(i);
                yield v == null ? null : v;
            }
            case Types.DATE, Types.TIMESTAMP -> {
                Timestamp v = rs.getTimestamp(i);
                yield v == null ? null : v.toInstant().toString();
            }
            default -> {
                Object v = rs.getObject(i);
                yield v == null ? null : Objects.toString(v);
            }
        };
    }

    private static List<TableConf> parseTables(String json) throws Exception {
        List<TableConf> out = new ArrayList<>();
        List<Map<String, Object>> entries = JSON.readValue(json, List.class);
        for (Map<String, Object> m : entries) {
            String target = String.valueOf(m.get("target"));
            if (!ALLOWED_TARGETS.contains(target)) {
                throw new IllegalArgumentException("target 不在允许镜像表清单：" + target);
            }
            List<String> pk = Arrays.stream(String.valueOf(m.get("pk")).split(","))
                    .map(String::trim).filter(s -> !s.isEmpty()).toList();
            out.add(new TableConf(m.get("source") == null ? null : String.valueOf(m.get("source")),
                    m.get("sourceSql") == null ? null : String.valueOf(m.get("sourceSql")),
                    target, pk,
                    m.get("nameColumn") == null ? null : String.valueOf(m.get("nameColumn"))));
        }
        return out;
    }

    private static String sha256(String s) throws Exception {
        var digest = java.security.MessageDigest.getInstance("SHA-256");
        return HexFormat.of().formatHex(digest.digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }

    private static String env(String key, String def) {
        String v = System.getenv(key);
        return v == null || v.isBlank() ? def : v;
    }

    private static String requireEnv(String key) {
        String v = System.getenv(key);
        if (v == null || v.isBlank()) throw new IllegalStateException("缺少环境变量 " + key);
        return v;
    }
}
