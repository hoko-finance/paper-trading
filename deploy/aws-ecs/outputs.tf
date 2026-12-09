output "alb_dns_name" {
  description = "Point the domain of public_origin here (CNAME or Route 53 alias)"
  value       = aws_lb.this.dns_name
}

output "secret_arn" {
  description = "Secrets Manager entry holding DATABASE_URL, REDIS_URL and HOKO_MASTER_KEY: keep a copy of HOKO_MASTER_KEY"
  value       = aws_secretsmanager_secret.app.arn
}

output "log_group" {
  value = aws_cloudwatch_log_group.this.name
}
