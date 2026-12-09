# 在 Railway 上运行 Hoko Paper Trading

[English](README.md) | 中文

在你自己的 [Railway](https://railway.com) 账户里，用一个项目、五个服务跑预构建镜像。
Elastic License 2.0 允许这样做（为自己或你的组织运行）；不允许把它作为托管服务提供给他人。

| 服务 | 来源 | 说明 |
| --- | --- | --- |
| `Postgres` | PostgreSQL **18** | Railway 的 PostgreSQL 服务（18 版），或 `postgres:18-alpine` 镜像 + volume |
| `Redis` | `redis:8-alpine` | 启动命令见下：必须 `noeviction` |
| `api` | `ghcr.io/hoko-finance/paper-trading-server` | 只在内网 |
| `engine` | `ghcr.io/hoko-finance/paper-trading-server` | **只能 1 个副本**，只在内网 |
| `gateway` | `ghcr.io/hoko-finance/paper-trading-gateway` | 唯一对公网开放的服务 |

<!-- 从跑通的项目发布模板（Project settings -> Templates）后，把按钮放在这里：
[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/<template-code>)
-->

## 登录：必须用 privy

在 Railway 上应用就在公网上，所以 `HOKO_AUTH_MODE` 必须是 `privy`：`local` 不需要登录，
而且 api 会拒绝所有不是来自 localhost 的请求。先在 [Privy](https://privy.io) 建一个应用，
把 gateway 的公网域名 `https://…up.railway.app`（或你的自定义域名）加进它的允许域名。
Railway 以 HTTPS 提供该域名，满足 Privy 嵌入式钱包的要求。

## 手动配置

1. **Postgres**：添加一个 PostgreSQL 18 服务。Railway 的 PostgreSQL 服务提供 18 版就用它；
   否则用 `postgres:18-alpine` 镜像，在 `/var/lib/postgresql` 挂 volume，并设
   `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB`（第 4 步用它们拼出 `DATABASE_URL`）。
2. **Redis**：用 Docker 镜像 `redis:8-alpine` 添加服务，在 `/data` 挂 volume，启动命令设为

   ```
   redis-server --appendonly yes --maxmemory-policy noeviction
   ```

   （不论用哪种 Redis，都不能淘汰键：这里存的是锁和队列，不是缓存。）
3. **共享变量**（Project settings -> Shared variables），供 `api` 与 `engine` 引用：

   | 变量 | 值 |
   | --- | --- |
   | `HOKO_MASTER_KEY` | `openssl rand -base64 32`；请另存一份，丢了就读不回数据 |
   | `HOKO_AUTH_MODE` | `privy` |
   | `HOKO_PRIVY_APP_ID` | 取自 Privy |
   | `HOKO_PRIVY_APP_SECRET` | 取自 Privy |
   | `HOKO_PRIVY_VERIFICATION_KEY` | Privy 后台 -> Settings -> Basics，写成一行，换行用 `\n` |

4. **api**：用镜像 `ghcr.io/hoko-finance/paper-trading-server:latest`（或固定版本）新建服务，
   不开公网域名。变量：

   ```
   HOKO_ROLE=api
   HOKO_MIGRATE_ON_START=1
   HOST=::
   PORT=3001
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   REDIS_URL=${{Redis.REDIS_URL}}        # 或 redis://${{Redis.RAILWAY_PRIVATE_DOMAIN}}:6379
   HOKO_TRUST_PROXY=1
   HOKO_PUBLIC_ORIGIN=https://${{gateway.RAILWAY_PUBLIC_DOMAIN}}
   ```

   再加上对五个共享变量的引用。`HOST=::` 同时监听 IPv6 与 IPv4：Railway 较早建的环境内网只有 IPv6。
5. **engine**：同一个镜像，不开公网域名，**副本数 1**（没有 leader 选举：两个 engine 会同时
   处理同一批订单）。变量与 `api` 相同，但 `HOKO_ROLE=engine`，不要 `HOST` / `PORT`。两边都设
   `HOKO_MIGRATE_ON_START=1` 是安全的：迁移会取 Postgres 咨询锁。
6. **gateway**：用 `ghcr.io/hoko-finance/paper-trading-gateway` 新建服务，标签与另外两个相同。变量：

   ```
   HOKO_AUTH_MODE=privy
   HOKO_PRIVY_APP_ID=${{shared.HOKO_PRIVY_APP_ID}}
   HOKO_API_UPSTREAM=${{api.RAILWAY_PRIVATE_DOMAIN}}:3001
   ```

   生成公网域名，**目标端口填 80**。
7. 打开 gateway 的域名并登录。

## 更新、固定版本

`api`、`engine`、`gateway` 三个服务用同一个标签（`latest`、`0.5.0`、`0.5` 或 `sha-<7 位>`），
然后重新部署这三个。api 与 engine 启动时会自动迁移数据库。

## 备注

- api 的健康检查：gateway 域名上的 `/api/health`。
- engine 的存活检查：容器内执行 `hoko-server engine-health`。Railway 的健康检查是 HTTP 请求，
  engine 不提供 HTTP；把它的重启策略设为失败时重启。
- 请保管好 `HOKO_MASTER_KEY` 并备份 Postgres 的 volume：丢了任何一个，模拟账户就没了。
