# 在 Kubernetes 上运行 Hoko Paper Trading

[English](README.md) | 中文

用 [Kustomize](https://kustomize.io)（`kubectl apply -k` 自带）写的纯清单，使用预构建镜像
`ghcr.io/hoko-finance/paper-trading-{server,gateway}`。

```
base/                  所有安装共用
  app.yaml             Deployment hoko-paper-app（gateway + api 同一个 Pod）+ Service hoko-paper
  engine.yaml          Deployment hoko-paper-engine（只能一个，Recreate）
overlays/
  external-db/         推荐：托管的 PostgreSQL 18 + Redis 8
  bundled-db/          试用：PostgreSQL + Redis 以 StatefulSet 跑在集群里
```

## 安装

```bash
cd overlays/external-db          # 或 overlays/bundled-db
cp config.env.example config.env
cp secrets.env.example secrets.env
# 两个都要改（bundled-db：secrets.env.example 里有一行命令能直接生成填好的 secrets.env）
kubectl create namespace hoko-paper
kubectl apply -n hoko-paper -k .
kubectl -n hoko-paper rollout status deploy/hoko-paper-app
```

`config.env` 与 `secrets.env` 已被 git 忽略。请保管好 `secrets.env`：没有其中的
`HOKO_MASTER_KEY` 就读不回数据。

## 登录：privy + HTTPS

两个 overlay 缺省都是 `HOKO_AUTH_MODE=privy`。别人能访问到的集群上只能用它：`local` 不需要
登录，而且 api 会拒绝所有不是来自 localhost 的请求。用 HTTPS 提供服务（见
`overlays/external-db/ingress.example.yaml`），把这个域名加进 Privy 应用的允许域名，并填到
`HOKO_PUBLIC_ORIGIN`。

`local` 只适合自己经 port-forward 使用（同时清空 `HOKO_PRIVY_` 开头的键与 `HOKO_TRUST_PROXY`）：

```bash
kubectl -n hoko-paper port-forward svc/hoko-paper 8080:80   # http://localhost:8080
```

## 各部分怎么配合

- **迁移**作为两个 Deployment 的 init container 运行，带 Postgres 咨询锁：任意多个同时启动
  （滚动更新、engine、重启）都没问题，后来的发现无事可做。数据库缺迁移时，api 与 engine
  拒绝启动。
- **gateway 与 api 在同一个 Pod**：api 只监听 `127.0.0.1:3001`，gateway 把 `/api` 代理过去。
  api 的探针用 `exec`，因为 kubelet 访问不到环回端口。
- **engine 只能跑一个**（没有 leader 选举）：`replicas: 1`、`strategy: Recreate`。不要扩容，也不要
  交给自动伸缩。存活探针（`hoko-server engine-health`）在它的事件循环被阻塞、或 2 分钟内没有
  任何任务完成时重启它。
- **Redis** 必须用 `maxmemory-policy noeviction`：被淘汰的键就是丢掉的锁和队列。

## 更新、固定版本

镜像缺省用 `latest`。要固定版本，在你的 overlay 的 `kustomization.yaml` 里给两个镜像设同一个
`newTag`（如 `0.5.0`、`0.5` 或 `sha-<7 位>`），再执行一次 `kubectl apply -n hoko-paper -k .`。
用 `latest` 时，`kubectl -n hoko-paper rollout restart deploy/hoko-paper-app
deploy/hoko-paper-engine` 会拉取最新镜像。

## 许可

Elastic License 2.0 允许你为自己或你的组织、在自己的集群上运行它；不允许把它作为托管服务
提供给他人。
