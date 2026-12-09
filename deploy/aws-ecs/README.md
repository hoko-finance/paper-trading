# Hoko Paper Trading on AWS ECS Fargate

English | [中文](README.zh.md)

A Terraform example that runs the prebuilt images on ECS Fargate (ARM64) in
your own AWS account, with RDS PostgreSQL and ElastiCache. Read it before
applying: it creates billable resources, and it is a starting point to adapt,
not a managed product. The Elastic License 2.0 lets you run it for yourself
or your organization; it does not let you offer it to others as a hosted
service.

```
Internet -> ALB (HTTPS, idle timeout 3600s for the WebSocket)
  -> ECS service "app"     1 task: migrate (exits) -> api + gateway
     ECS service "engine"  exactly 1 task: migrate (exits) -> engine
  -> RDS PostgreSQL 18, ElastiCache Valkey 8 (noeviction, TLS)
     Secrets Manager: DATABASE_URL, REDIS_URL, HOKO_MASTER_KEY, Privy secrets
```

## Before you start

- A VPC with two public subnets (for the load balancer) and two private
  subnets with a **NAT gateway**: the tasks pull images from ghcr.io and read
  the exchanges' public market data.
- An ACM certificate in the same region for the domain users will open.
- A [Privy](https://privy.io) app, with `https://<that domain>` in its
  allowed origins. **Login is always privy here**: on AWS the app is on the
  internet, and `local` mode (no login) refuses every request that does not
  come from localhost.

## Apply

```bash
cp terraform.tfvars.example terraform.tfvars   # edit
export TF_VAR_privy_app_secret=...
export TF_VAR_privy_verification_key="$(cat privy-verification-key.pem)"
terraform init
terraform apply
```

Then point the domain at the `alb_dns_name` output (CNAME, or a Route 53
alias). The first task migrates the database; the target group turns healthy
once `/api/health` answers through the gateway.

**Keep a copy of `HOKO_MASTER_KEY`** (in the Secrets Manager entry, output
`secret_arn`): without it the paper accounts' data cannot be read again. The
Terraform state contains the secrets too; keep it in an encrypted backend.

## Why it looks like this

- **gateway + api in one task**: the api listens on the task's loopback only
  (`127.0.0.1:3001`), and the gateway proxies `/api` there, exactly as in the
  Docker Compose setup. Only port 80 of the gateway is reachable, only from
  the load balancer.
- **Migrations** run as a non-essential `migrate` container that the others
  wait for (`dependsOn: SUCCESS`), in both task definitions. It takes a
  Postgres advisory lock, so two at once are safe.
- **The engine runs exactly once**: it has no leader election, so two would
  both act on the same orders. Its service has `desired_count = 1` and
  `deployment_minimum_healthy_percent = 0` / `maximum_percent = 100`: a
  deployment stops the old task before starting the new one. Never put it
  under autoscaling. Its container health check (`hoko-server
  engine-health`) makes ECS replace a stuck engine.
- **The app service also runs one task**: the api keeps some per-process
  state that assumes a single instance. Deployments briefly overlap old and
  new (100 / 200), as the Compose blue / green update does.
- **Valkey** is the Redis-compatible engine ElastiCache offers in version 8;
  the app only needs Redis commands. `maxmemory-policy noeviction`: the keys
  are locks and queues, not a cache.
- **RDS** requires TLS from PostgreSQL 15 on; `DATABASE_URL` carries
  `sslmode=require`.

## Not App Runner

App Runner throttles CPU between requests, and the engine is a long-running
process with no requests of its own (market data streams, timers). The api and
gateway would run there, but the engine would still need ECS, so this example
keeps everything on ECS.

## Update, pin a version

Set `image_tag` (`0.5.0`, `0.5` or `sha-<7 chars>`; both images share it) and
`terraform apply`. With `latest`, force a new deployment of both services to
pull the newest images:

```bash
aws ecs update-service --cluster hoko-paper --service hoko-paper-app --force-new-deployment
aws ecs update-service --cluster hoko-paper --service hoko-paper-engine --force-new-deployment
```

## Removing it

`deletion_protection` is on for the database, and destroying takes a final
snapshot. Turn protection off (`terraform apply` with it set to `false`)
before `terraform destroy`.
