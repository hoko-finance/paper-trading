variable "region" {
  description = "AWS region, e.g. ap-northeast-1"
  type        = string
}

variable "name" {
  description = "Prefix of every resource name"
  type        = string
  default     = "hoko-paper"
}

# --- network: an existing VPC ---

variable "vpc_id" {
  description = "VPC to run in"
  type        = string
}

variable "public_subnet_ids" {
  description = "At least two public subnets (different AZs) for the load balancer"
  type        = list(string)
}

variable "private_subnet_ids" {
  description = "At least two private subnets (different AZs) for the tasks, the database and Redis. They need outbound internet (a NAT gateway): the tasks pull images from ghcr.io and read the exchanges' public market data"
  type        = list(string)
}

# --- HTTPS ---

variable "certificate_arn" {
  description = "ACM certificate for the domain users open (same region). HTTPS is required: Privy's embedded wallet refuses plain http except on localhost"
  type        = string
}

variable "public_origin" {
  description = "The HTTPS origin users open, e.g. https://paper.example.com (point its DNS at the load balancer, output alb_dns_name)"
  type        = string
}

# --- images ---

variable "image_tag" {
  description = "Tag of both images: latest, a version (0.5.0, 0.5) or sha-<7 chars>"
  type        = string
  default     = "latest"
}

variable "image_registry" {
  description = "Registry and owner of the images"
  type        = string
  default     = "ghcr.io/hoko-finance"
}

# --- login (privy is the only mode reachable from the internet) ---

variable "privy_app_id" {
  description = "Privy app ID"
  type        = string
}

variable "privy_app_secret" {
  description = "Privy app secret"
  type        = string
  sensitive   = true
}

variable "privy_verification_key" {
  description = "Privy ES256 verification key (dashboard -> Settings -> Basics), PEM"
  type        = string
  sensitive   = true
}

# --- sizes ---

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "db_engine_version" {
  description = "PostgreSQL major version: 18 is what the app is tested on"
  type        = string
  default     = "18"
}

variable "cache_node_type" {
  type    = string
  default = "cache.t4g.micro"
}
