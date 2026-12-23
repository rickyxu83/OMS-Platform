# ERP 镜像层独立查询服务（mirror-service）

徐 2026-12-23 拍板「镜像与 OMS 解耦」的准备件：未来 OMS 在云端、ERP 镜像放公司内网，
经腾讯云 VPN 网关 + FortiGate IPsec 连接。本服务把镜像查询从 OMS 后端剥离成独立 HTTP 接口，
先在本地测试环境（VM120）以独立容器形态验证接口边界，**不改 erp_raw_* 镜像表结构语义**。

- 只读 `erp_raw_*` 镜像表（客户/员工/库存/采购/出货），独立进程，故障不影响 OMS 主库写入链路
- OMS 后端经 `ERP_MIRROR_URL`（默认空=直连 MySQL 旧路径）切换；已接通消费方：
  - `GET /erp/mirror-health`（后端探测接口边界是否可用，管理面可观测）
  - 新客户一键同步 ERP 的挑桶镜像查询（设了 `ERP_MIRROR_URL` 走本服务，否则直连回退）
- 路由见 server.js 头注释；无鉴权，仅限 compose 内网（不 expose 出宿主机）

## 本地跑

```bash
DB_HOST=127.0.0.1 DB_USER=... DB_PASSWORD=... DB_NAME=oms_platform node server.js
```

## VM120 部署

compose 加服务（`docker-compose.yml` 不在 git，改前备份）：

```yaml
  mirror-service:
    build: ./app/mirror-service
    container_name: oms-dev-mirror-service
    restart: unless-stopped
    env_file: [./config/backend.env]  # 与 backend 同一 DB 配置
    expose: ["8090"]
```

后端容器环境加 `ERP_MIRROR_URL=http://mirror-service:8090`。
