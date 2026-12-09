# 在 Google Cloud Run 上运行 Hoko Paper Trading

[English](README.md) | 中文

在你自己的 Google Cloud 项目里跑预构建镜像：

```
Internet -> Cloud Run 服务 "hoko-paper"（1 个实例，CPU 始终分配）
              gateway（入口容器，端口 80）+ api sidecar（共享 localhost）
            Cloud Run worker pool "hoko-paper-engine"（只能 1 个实例）
         -> Cloud SQL for PostgreSQL 18、Memorystore（Valkey / Redis，noeviction）
            经 Direct VPC egress 访问；秘密放在 Secret Manager
```

Elastic License 2.0 允许你为自己或你的组织运行；不允许把它作为托管服务提供给他人。

## 登录：必须用 privy

在 Cloud Run 上应用就在公网上，所以始终以 `HOKO_AUTH_MODE=privy` 运行：`local`（不需要登录）
会拒绝所有不是来自 localhost 的请求。建一个 [Privy](https://privy.io) 应用，把用户访问的地址
（`run.app` 网址或你映射的域名）加进它的允许域名。Cloud Run 提供 HTTPS，满足 Privy 嵌入式钱包
的要求。

## 为什么这样搭

- **gateway 与 api 在同一个服务**：Cloud Run 同一实例里的容器共享 localhost，所以 api 只监听
  `127.0.0.1:3001`，gateway 把 `/api` 代理过去，和 Docker Compose 的做法一样。`--scaling 1` 固定
  一个实例（api 有按单实例设计的进程内状态），`--no-cpu-throttling` 让 WebSocket 与定时器在请求
  之间也能运行，`--timeout 3600` 让 WebSocket 可以连一小时再重连。
- **engine 放在 worker pool**：它不处理请求（行情流、定时器、撮合循环），而且只能跑一个
  （没有 leader 选举）。worker pool 正是 Cloud Run 为这类负载提供的资源：没有入口流量，实例数
  固定（`--instances 1`）。Cloud Run *服务*需要 HTTP 端口和按请求伸缩，这两样 engine 都没有。
- **迁移**：api 与 engine 都设 `HOKO_MIGRATE_ON_START=1`；迁移会取 Postgres 咨询锁，先启动的那个
  执行迁移，另一个等锁后发现无事可做。
- **镜像**：Cloud Run 从 Artifact Registry 拉镜像。`deploy.sh` 会建一个远程仓库
  （`--mode remote-repository`，上游 `https://ghcr.io`），代理并缓存
  `ghcr.io/hoko-finance/paper-trading-*`。

### 需要知道的限制

- Cloud Run 的健康检查只有 HTTP、gRPC 或 TCP，没有 exec 探针，所以 engine 的存活检查
  （`hoko-server engine-health`）接不上。engine 崩溃会被重启，卡住则不会。如果在意，把 engine
  放到 GKE Autopilot 上用 `deploy/k8s`（它的存活探针用了这个检查），或放到一台小的 Compute
  Engine 虚拟机上。
- Cloud Run 会不时重启实例（更新、维护）：打开着的页面实时连接会重连一次。

## 准备

1. **网络**：一个 VPC，在你的区域里有一个子网，用于 Direct VPC egress。
2. **Cloud SQL for PostgreSQL 18**：在这个 VPC 上开私有 IP（private services access），建数据库
   `hoko` 和用户 `hoko`。
3. **Memorystore**（Valkey 8 或 Redis）：同一个 VPC，`maxmemory-policy` 设为 `noeviction`
   （这些键是锁和队列，不是缓存）。
4. **Secret Manager 里的秘密**（名称就是 `deploy.sh` 用的）：

   | 秘密 | 值 |
   | --- | --- |
   | `hoko-database-url` | `postgres://hoko:PASSWORD@PRIVATE_IP:5432/hoko`（实例强制 TLS 时加 `?sslmode=require`） |
   | `hoko-redis-url` | `redis://PRIVATE_IP:6379`，开了传输加密则用 `rediss://` |
   | `hoko-master-key` | `openssl rand -base64 32`；请另存一份，丢了就读不回数据 |
   | `hoko-privy-app-secret` | 取自 Privy |
   | `hoko-privy-verification-key` | Privy 后台 -> Settings -> Basics（PEM） |

   给 Compute Engine 默认服务账号（或你部署时用的那个）授予这些秘密的
   `roles/secretmanager.secretAccessor`。
5. **部署**：

   ```bash
   export PROJECT=my-project REGION=asia-northeast1
   export NETWORK=default SUBNET=default
   export PRIVY_APP_ID=... PUBLIC_ORIGIN=https://paper.example.com
   ./deploy.sh
   ```

6. 把你的域名映射到这个服务（或直接用它的 `run.app` 网址作为 `PUBLIC_ORIGIN`），然后打开。

## 更新、固定版本

```bash
HOKO_VERSION=0.5.0 ./deploy.sh     # 或 0.5、sha-<7 位>、latest
```

两个镜像总是共用一个标签。api 与 engine 启动时会自动迁移数据库。
