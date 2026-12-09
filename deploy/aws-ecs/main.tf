# Hoko Paper Trading on ECS Fargate (deploy/aws-ecs/README.md).
#
#   ALB (HTTPS) -> service "app": one task = gateway + api (+ migrate, run
#                  first, then exits)
#                  service "engine": exactly one task (+ migrate)
#   RDS PostgreSQL, ElastiCache (Valkey, noeviction), secrets in Secrets
#   Manager, logs in CloudWatch.

locals {
  server_image  = "${var.image_registry}/paper-trading-server:${var.image_tag}"
  gateway_image = "${var.image_registry}/paper-trading-gateway:${var.image_tag}"
  log_group     = "/ecs/${var.name}"

  # Plain settings shared by every server container
  server_env = [
    { name = "HOKO_AUTH_MODE", value = "privy" },
    { name = "HOKO_PRIVY_APP_ID", value = var.privy_app_id },
    { name = "HOKO_TRUST_PROXY", value = "1" },
    { name = "HOKO_PUBLIC_ORIGIN", value = var.public_origin },
  ]
  server_secrets = [
    for k in ["DATABASE_URL", "REDIS_URL", "HOKO_MASTER_KEY", "HOKO_PRIVY_APP_SECRET", "HOKO_PRIVY_VERIFICATION_KEY"] :
    { name = k, valueFrom = "${aws_secretsmanager_secret.app.arn}:${k}::" }
  ]

  # Schema migrations under a Postgres advisory lock: in both task
  # definitions, so whichever starts first migrates and the other finds
  # nothing to do. The other containers start only after it succeeded.
  migrate_container = {
    name        = "migrate"
    image       = local.server_image
    essential   = false
    command     = ["migrate"]
    environment = local.server_env
    secrets     = local.server_secrets
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = local.log_group
        awslogs-region        = var.region
        awslogs-stream-prefix = "migrate"
      }
    }
  }
}

# --- secrets ---

resource "random_password" "db" {
  length  = 32
  special = false
}

# HOKO_MASTER_KEY: 32 random bytes, base64. Losing it makes the paper
# accounts' sealed data unreadable; the Secrets Manager entry is its copy
resource "random_bytes" "master_key" {
  length = 32
}

resource "aws_secretsmanager_secret" "app" {
  name = "${var.name}/app"
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id
  secret_string = jsonencode({
    DATABASE_URL                = "postgres://hoko:${random_password.db.result}@${aws_db_instance.this.address}:5432/hoko?sslmode=require"
    REDIS_URL                   = "rediss://${aws_elasticache_replication_group.this.primary_endpoint_address}:6379"
    HOKO_MASTER_KEY             = random_bytes.master_key.base64
    HOKO_PRIVY_APP_SECRET       = var.privy_app_secret
    HOKO_PRIVY_VERIFICATION_KEY = var.privy_verification_key
  })
}

# --- security groups ---

resource "aws_security_group" "alb" {
  name   = "${var.name}-alb"
  vpc_id = var.vpc_id
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "tasks" {
  name   = "${var.name}-tasks"
  vpc_id = var.vpc_id
  # Only the gateway's port, only from the load balancer; the api listens on
  # the task's loopback
  ingress {
    from_port       = 80
    to_port         = 80
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "data" {
  name   = "${var.name}-data"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.tasks.id]
  }
  ingress {
    from_port       = 6379
    to_port         = 6379
    protocol        = "tcp"
    security_groups = [aws_security_group.tasks.id]
  }
}

# --- PostgreSQL ---

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.private_subnet_ids
}

resource "aws_db_instance" "this" {
  identifier                = var.name
  engine                    = "postgres"
  engine_version            = var.db_engine_version
  instance_class            = var.db_instance_class
  allocated_storage         = 20
  max_allocated_storage     = 100
  storage_encrypted         = true
  db_name                   = "hoko"
  username                  = "hoko"
  password                  = random_password.db.result
  db_subnet_group_name      = aws_db_subnet_group.this.name
  vpc_security_group_ids    = [aws_security_group.data.id]
  backup_retention_period   = 7
  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "${var.name}-final"
}

# --- Redis-compatible cache (Valkey) ---

# noeviction: the app keeps locks and queues in Redis, not a cache; evicted
# keys would be lost work
resource "aws_elasticache_parameter_group" "this" {
  name   = var.name
  family = "valkey8"
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}

resource "aws_elasticache_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.private_subnet_ids
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id       = var.name
  description                = "Hoko Paper Trading"
  engine                     = "valkey"
  engine_version             = "8.0"
  node_type                  = var.cache_node_type
  num_cache_clusters         = 1
  parameter_group_name       = aws_elasticache_parameter_group.this.name
  subnet_group_name          = aws_elasticache_subnet_group.this.name
  security_group_ids         = [aws_security_group.data.id]
  transit_encryption_enabled = true
  at_rest_encryption_enabled = true
}

# --- load balancer ---

resource "aws_lb" "this" {
  name               = var.name
  load_balancer_type = "application"
  subnets            = var.public_subnet_ids
  security_groups    = [aws_security_group.alb.id]
  # The app keeps a WebSocket open under /api/ws
  idle_timeout = 3600
}

resource "aws_lb_target_group" "app" {
  name        = var.name
  port        = 80
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id
  # Through the gateway to the api: unhealthy while either is not serving
  health_check {
    path    = "/api/health"
    matcher = "200"
  }
  deregistration_delay = 30
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

# --- ECS ---

resource "aws_cloudwatch_log_group" "this" {
  name              = local.log_group
  retention_in_days = 30
}

resource "aws_ecs_cluster" "this" {
  name = var.name
}

data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Pulls the images (public on ghcr.io: no registry credentials), writes logs
# and reads the one secret
resource "aws_iam_role" "execution" {
  name               = "${var.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "read_secret" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.app.arn]
  }
}

resource "aws_iam_role_policy" "read_secret" {
  name   = "read-app-secret"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.read_secret.json
}

resource "aws_ecs_task_definition" "app" {
  family                   = "${var.name}-app"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([
    local.migrate_container,
    {
      name      = "api"
      image     = local.server_image
      essential = true
      command   = ["api"]
      # On the task's loopback: the gateway reaches it at 127.0.0.1:3001
      environment = concat(local.server_env, [
        { name = "HOST", value = "127.0.0.1" },
        { name = "PORT", value = "3001" },
      ])
      secrets   = local.server_secrets
      dependsOn = [{ containerName = "migrate", condition = "SUCCESS" }]
      healthCheck = {
        command     = ["CMD", "bun", "-e", "fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
        interval    = 15
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = local.log_group
          awslogs-region        = var.region
          awslogs-stream-prefix = "api"
        }
      }
    },
    {
      name         = "gateway"
      image        = local.gateway_image
      essential    = true
      portMappings = [{ containerPort = 80, protocol = "tcp" }]
      environment = [
        { name = "HOKO_AUTH_MODE", value = "privy" },
        { name = "HOKO_PRIVY_APP_ID", value = var.privy_app_id },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = local.log_group
          awslogs-region        = var.region
          awslogs-stream-prefix = "gateway"
        }
      }
    },
  ])
}

resource "aws_ecs_task_definition" "engine" {
  family                   = "${var.name}-engine"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([
    local.migrate_container,
    {
      name        = "engine"
      image       = local.server_image
      essential   = true
      command     = ["engine"]
      environment = local.server_env
      secrets     = local.server_secrets
      dependsOn   = [{ containerName = "migrate", condition = "SUCCESS" }]
      # Unhealthy (event loop blocked, or no task completed for 2 minutes)
      # -> ECS replaces the task
      healthCheck = {
        command     = ["CMD", "hoko-server", "engine-health"]
        interval    = 15
        timeout     = 5
        retries     = 3
        startPeriod = 90
      }
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = local.log_group
          awslogs-region        = var.region
          awslogs-stream-prefix = "engine"
        }
      }
    },
  ])
}

resource "aws_ecs_service" "app" {
  name            = "${var.name}-app"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.app.arn
  launch_type     = "FARGATE"
  # One: the api keeps per-process state that assumes a single instance. A
  # deployment briefly runs the old and the new task side by side
  desired_count                      = 1
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = 120
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.tasks.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "gateway"
    container_port   = 80
  }
  depends_on = [aws_lb_listener.https]
}

resource "aws_ecs_service" "engine" {
  name            = "${var.name}-engine"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.engine.arn
  launch_type     = "FARGATE"
  # EXACTLY one: the engine has no leader election, two would both act on
  # the same orders. 0 / 100 stops the old task before the new one starts
  desired_count                      = 1
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.tasks.id]
  }
}
