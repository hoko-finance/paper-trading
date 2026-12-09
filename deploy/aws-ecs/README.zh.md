# 在 AWS ECS Fargate 上运行 Hoko Paper Trading

[English](README.md) | 中文

一个 Terraform 样例：在你自己的 AWS 账户里用 ECS Fargate（ARM64）跑预构建镜像，数据库用
RDS PostgreSQL，缓存用 ElastiCache。apply 之前请先读完：它会创建收费资源，而且是需要你按需
修改的起点，不是托管产品。Elastic License 2.0 允许你为自己或你的组织运行；不允许把它作为
托管服务提供给他人。

```
Internet -> ALB（HTTPS，为 WebSocket 设空闲超时 3600s）
  -> ECS 服务 "app"     1 个 task：migrate（跑完退出）-> api + gateway
     ECS 服务 "engine"  只能 1 个 task：migrate（跑完退出）-> engine
  -> RDS PostgreSQL 18、ElastiCache Valkey 8（noeviction、TLS）
     Secrets Manager：DATABASE_URL、REDIS_URL、HOKO_MASTER_KEY、Privy 的秘密
```

## 开始之前

- 一个 VPC：两个公有子网（给负载均衡器）和两个带 **NAT 网关**的私有子网（task 要从 ghcr.io
  拉镜像、读取交易所的公开行情）。
- 同一区域里、覆盖用户访问域名的 ACM 证书。
- 一个 [Privy](https://privy.io) 应用，把 `https://<该域名>` 加进它的允许域名。**这里登录一律用
  privy**：在 AWS 上应用就在公网上，而 `local` 模式（不需要登录）会拒绝所有不是来自
  localhost 的请求。

## 部署

```bash
cp terraform.tfvars.example terraform.tfvars   # 编辑
export TF_VAR_privy_app_secret=...
export TF_VAR_privy_verification_key="$(cat privy-verification-key.pem)"
terraform init
terraform apply
```

然后把域名指向输出的 `alb_dns_name`（CNAME，或 Route 53 别名记录）。第一个 task 会迁移数据库；
等 `/api/health` 经 gateway 有响应，目标组就会变成健康。

**请另存一份 `HOKO_MASTER_KEY`**（在 Secrets Manager 条目里，见输出 `secret_arn`）：没有它，
模拟账户的数据就读不回来。Terraform 的 state 里也有这些秘密，请放在加密的后端。

## 为什么这样设计

- **gateway 与 api 在同一个 task**：api 只监听 task 的环回地址（`127.0.0.1:3001`），gateway 把
  `/api` 代理过去，和 Docker Compose 的做法一样。只有 gateway 的 80 端口可访问，而且只对负载
  均衡器开放。
- **迁移**由一个非 essential 的 `migrate` 容器执行，其他容器等它成功后才启动
  （`dependsOn: SUCCESS`），两个 task 定义里都有。它会取 Postgres 咨询锁，两个同时跑也安全。
- **engine 只跑一个**：没有 leader 选举，两个会同时处理同一批订单。它的服务设
  `desired_count = 1`，`deployment_minimum_healthy_percent = 0` / `maximum_percent = 100`：部署时先停
  旧 task 再起新 task。不要给它配自动伸缩。容器健康检查（`hoko-server engine-health`）让 ECS
  换掉卡住的 engine。
- **app 服务也只跑一个 task**：api 有一些按单实例设计的进程内状态。部署时新旧短暂重叠
  （100 / 200），和 Compose 的蓝绿更新一样。
- **Valkey** 是 ElastiCache 在 8 版提供的 Redis 兼容引擎；应用只用到 Redis 命令。
  `maxmemory-policy noeviction`：这些键是锁和队列，不是缓存。
- **RDS** 从 PostgreSQL 15 起强制 TLS；`DATABASE_URL` 带了 `sslmode=require`。

## 为什么不用 App Runner

App Runner 在请求之间会限制 CPU，而 engine 是没有自己请求的常驻进程（行情流、定时器）。
api 与 gateway 能跑在那里，但 engine 仍然需要 ECS，所以这个样例全部放在 ECS 上。

## 更新、固定版本

设 `image_tag`（`0.5.0`、`0.5` 或 `sha-<7 位>`；两个镜像共用）再 `terraform apply`。用 `latest`
时，强制两个服务重新部署以拉取最新镜像：

```bash
aws ecs update-service --cluster hoko-paper --service hoko-paper-app --force-new-deployment
aws ecs update-service --cluster hoko-paper --service hoko-paper-engine --force-new-deployment
```

## 删除

数据库开着 `deletion_protection`，销毁时会留最终快照。`terraform destroy` 之前先把删除保护关掉
（把它设为 `false` 后 `terraform apply`）。
