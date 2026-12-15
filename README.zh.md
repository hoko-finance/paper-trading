# Hoko Paper Trading

加密**永续合约与期权**的模拟交易：虚拟资金，按 OKX / Bitget / Deribit 的**实时盘口**
撮合。订单不会发到交易所，由 Hoko 自己撮合：市价单沿真实盘口逐档成交，挂单要等真实
对手价越过委托价才成交。

- 每个用户一个模拟钱包：每期 10,000 USDT + 10 BTC + 100 ETH，可随时重置开新一期，
  旧的期保留可回看。
- 永续（OKX / Bitget 行情）：全仓 / 逐仓、单向持仓、止盈止损（分批、移动、保本）、
  计划委托、资金费、强平。
- 期权（OKX / Deribit 行情）：只做买方，币本位（BTC / ETH），到期按交易所公布的交割价结算。
- 图表、交易笔记、按期资金分析（权益曲线、回撤、成本拆分）。可安装的 PWA，中英双语。

本版本**不含任何实盘交易代码**：没有交易所 API Key、没有请求签名、不会在交易所下单，
只读公开行情。

「行情」页还可以看美股、ETF、外汇、期货与指数。这部分是可选的，用的是**你自己的**行情数据源
Key（Alpaca 或 Massive，都有免费档）：在「设置 › 行情数据源」里填。Key 加密保存在你这套部署的
数据库里，只会发给对应的数据源，数据只显示给你本人。Alpaca 的 Key 就是券商账户的 Key，请填它的
模拟账户（Paper）Key。

Hoko Paper Trading 是**源码公开（source-available）**，不是开源软件：代码以
[Elastic License 2.0](LICENSE) 公开，该许可限制把它作为服务提供给他人（见下文）。

[English](README.md) | 中文

**欢迎提想法、提问和报问题**——
[开一个 issue](https://github.com/hoko-finance/paper-trading/issues/new/choose)
（见[反馈与想法](#反馈与想法)）。

## 用 Docker 运行

需要 Docker（含 Compose v2）。镜像提供 `linux/amd64` 与 `linux/arm64`（Apple 芯片、
树莓派 4/5、Graviton）两种架构。

### 快速开始（预构建镜像）

不需要源码、不用构建：下载两个文件、填两个秘密、启动。

```bash
mkdir hoko-paper && cd hoko-paper
curl -fsSLo docker-compose.yml https://github.com/hoko-finance/paper-trading/releases/latest/download/docker-compose.yml
curl -fsSLo .env https://github.com/hoko-finance/paper-trading/releases/latest/download/env.example
```

在 `.env` 里填上数据库密码与加密主密钥（只做一次；请保管好，见下文）：

```bash
sed -i.bak \
  -e "s|^POSTGRES_PASSWORD=$|POSTGRES_PASSWORD=$(openssl rand -hex 16)|" \
  -e "s|^HOKO_MASTER_KEY=$|HOKO_MASTER_KEY=$(openssl rand -base64 32)|" \
  .env && rm .env.bak
```

```bash
docker compose up -d
```

然后打开 <http://localhost:8080>（端口是 `.env` 里的 `HOKO_PORT`）。首次启动会先跑数据库迁移，
再起 api。

#### 更新、固定版本、回滚

```bash
docker compose pull && docker compose up -d
```

`.env` 里的 `HOKO_VERSION` 决定镜像标签：`latest`（默认）、`0.5.0` / `0.5` 这样的版本号，
或 `sha-<7 位>` 指定某一次构建。改完再跑上面两条命令即可固定或回滚。更新会重启应用，
有几秒访问不到。

### Kubernetes

同一套镜像的 Kustomize 清单在 [`deploy/k8s/`](deploy/k8s/README.zh.md)：一个 overlay
接托管的 PostgreSQL / Redis，另一个把两者都跑在集群里，适合试用。

### 云平台

同一套镜像部署到你自己账户里的指南（这些地方一律用 `privy` 登录，见[登录与对外访问](#登录与对外访问)）：
[Railway](deploy/railway/README.zh.md)、
[AWS ECS / Fargate](deploy/aws-ecs/README.zh.md)（Terraform）、
[Google Cloud Run](deploy/gcp-cloud-run/README.zh.md)。

### 从源码构建（进阶）

适合要改代码、或希望更新全程不中断的情况。另需 Git。

```bash
git clone https://github.com/hoko-finance/paper-trading.git hoko-paper && cd hoko-paper
./update.sh
```

首次运行会生成 `.env`（自动生成数据库密码与加密主密钥）、构建镜像并启动全部服务，
然后打开 <http://localhost:8080>。用预构建镜像起的实例随时可以换成这种方式：把原来的
`.env` 放进克隆下来的目录即可，数据 volume 是同一套。

```bash
./update.sh            # 拉代码、重新构建、滚动重启
./update.sh --no-pull  # 只按当前检出的代码重建
```

更新期间服务不停：新镜像在旧版本运行时构建，前端以新版本目录发布后原子切换，
api / engine 先在另一个槽位（blue / green）起来，再停旧槽位。打开着的页面实时连接会重连一次。

例外是网关本身有变化的那次更新：改了它的设置（`HOKO_AUTH_MODE`、`HOKO_PRIVY_APP_ID`、
`HOKO_BIND`、`HOKO_PORT`），或新版本改了它的 nginx 配置。这时网关会重建，新槽位起来之前有几秒访问不到。

### 常用命令

```bash
docker compose ps
docker compose logs -f api engine              # 预构建镜像
docker compose logs -f api-blue engine-blue    # 从源码构建（更新后可能是 -green 槽位）
docker compose down                            # 停止（数据留在 volume 里）
```

PostgreSQL 与 Redis 的数据在 `hoko-paper_pgdata` / `hoko-paper_redisdata` 两个 volume 里。
请保管好 `.env`：`HOKO_MASTER_KEY` 与 `POSTGRES_PASSWORD` 丢了就读不回这些数据。

### 登录与对外访问

- **`HOKO_AUTH_MODE=local`**（默认）：免登录、单一本地用户，只绑定 `127.0.0.1`。
  能访问到它的人就是这个用户，所以不要对外暴露。
- **`HOKO_AUTH_MODE=privy`**：用 [Privy](https://privy.io) 登录，每人独立账户。凡是别人能
  访问到（例如经 Cloudflare Tunnel 或反向代理）就必须用它：在 `.env` 填 `HOKO_PRIVY_*`、
  设 `HOKO_TRUST_PROXY=1`，用 **HTTPS** 提供服务（Privy 嵌入式钱包除 `localhost` 外拒绝
  http），把这个 HTTPS 域名加进 Privy 后台的允许域名并填到 `HOKO_PUBLIC_ORIGIN`，然后
  `docker compose up -d`（预构建镜像）或 `./update.sh --no-pull`（从源码构建）。

所以只要部署到服务器、Kubernetes 或云上的容器平台给别人访问，就一定是 HTTPS + `privy`：
`local` 只接受来自本机的请求，而且是唯一一个谁都不用登录的模式。

#### 经 tunnel / 反向代理访问时提示「模拟交易账户暂时准备不了」

页面能打开，但本该显示模拟钱包的地方出现这句提示（英文界面是 "Paper trading accounts
unavailable right now"）。这说明应用仍在 `local` 模式。该模式下，凡是不是从本机发起的请求，
api 一律返回 **403**：

- `Host` 或 `Origin` 不是 `localhost` / `127.0.0.1`（经 tunnel 时是你的公网域名）；或
- `X-Forwarded-For`、`X-Real-IP`、`CF-Connecting-IP`、`Forwarded` 里带了外部地址
  （Cloudflare Tunnel 与多数反向代理都会加）。

第一个失败的请求就是准备模拟账户的那个，页面把它报成上面这句提示。确认方法：在 gateway
日志里找 403：

```bash
docker compose logs gateway | grep '" 403 '
```

这些 403 响应体里的 `reason` 字段（浏览器开发者工具 → Network，例如
`POST /api/paper/ensure`）写着是哪一项检查没过。

解决：按上面的说明改成 `HOKO_AUTH_MODE=privy`。不要在 tunnel 或代理上改写 `Host`、
删掉转发头来绕过检查：`local` 没有登录，那样所有拿到网址的人都会共用你的账户。

## 图表

在 Vela 之上写的图表代码（`apps/web/src/lib/vela/`）以**编译产物**发布（压缩后的 `.js`
加 `.d.ts` 声明），不含源码。图表功能完全一样，但无法接受修改这个目录的 PR，图表问题请提 issue。

## 反馈与想法

这个项目跟着用它的人一起长，issue 是参与进来最简单的方式——不一定非得是遇到了 bug。
[开一个 issue](https://github.com/hoko-finance/paper-trading/issues/new/choose)，选一种：

- **💡 想法与建议**——缺的功能、可以更顺手的地方、想练习的品种或交易所、更好的复盘方式。
  一句话、没想成熟的想法也欢迎，细节我们在 issue 里一起讨论。
- **🐛 问题反馈**——哪里坏了、数字不对、看不懂的报错。
- **❓ 提问与反馈**——某个功能怎么用、为什么这样，或者只是说说哪里好用、哪里别扭。

中文、英文都可以。提之前先搜一下[已有的 issue](https://github.com/hoko-finance/paper-trading/issues)
会更快——在已有的 issue 下点个 👍 或补充你的用法也同样有用。安全问题请按
[SECURITY.md](SECURITY.md) 私下报告，不要公开提 issue。

## 架构

```
apps/
  web       React 19 + Vite + Tailwind，PWA —— 交易界面
  api       Hono on Bun —— 面向界面的 REST + WebSocket、鉴权、下单入口
  engine    常驻 Bun 进程 —— 挂单与触发单撮合、止盈止损、资金费、强平、到期结算
packages/   共享代码：模拟撮合规则、模拟盘存储、公开行情适配、schema、数据库、
            止盈止损领域逻辑、风险计算、UI
docker/     docker-compose.yml 用到的镜像与 nginx 网关
```

数据存在 PostgreSQL 18 与 Redis 8。行情来自各交易所的公开 API（填了 Key 的话，还有用这把 Key 取的
Alpaca / Massive 数据），不会向 Hoko 发送任何数据。

## 开发

需要 [Bun](https://bun.sh)（版本见 `package.json` 的 `packageManager`）。

```bash
bun install
bun run typecheck && bun test && bun run lint
```

提 PR 前请先看 [CONTRIBUTING.md](CONTRIBUTING.md)，代码约定见 [AGENTS.md](AGENTS.md)。
本仓库由 Hoko 的上游仓库导出；被接受的 PR 会在上游应用，随下一次导出回到这里。

## 许可摘要

以下摘要仅为方便阅读，以 [LICENSE](LICENSE) 文件为准。

- **自用免费。** 可以运行、研究、修改，供你自己或所在组织内部使用，不收费。
- **改动归你。** 不必公开你的修改。
- **不得托管给他人。** 不得把本软件作为托管或代管服务提供给第三方——收费免费都不行。
- 再分发代码时保留许可与版权声明，并标明你修改过的文件。

## 商标

**Hoko** 名称与 Hoko logo **不在** Elastic License 2.0 或本仓库任何许可的范围内，
不得用于你的 fork、产品或服务的命名与品牌。

## 第三方声明

图表库 [Vela](https://velacharts.dev)（`@luxalgo/vela`，LuxAlgo 出品）以 Apache License 2.0
授权。它的 LICENSE 与 NOTICE 放在 [`apps/web/public/licenses/vela/`](apps/web/public/licenses/vela/)，
并由 web 应用在 `/licenses/vela/` 提供。NOTICE 要求每个显示图表的界面都有可见的 Vela 署名：
保留内置标识，或在同一界面换成等效的署名。

## 免责声明

模拟交易结果不代表实盘表现：成交是按公开盘口推算的，你的订单并不真正进入盘口，
也不模拟排队位置、延迟与冲击成本。按「现状」提供，不作任何担保（见 [LICENSE](LICENSE)）。
