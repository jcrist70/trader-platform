variable "region" {
  type    = string
  default = "us-east-1"
}

variable "web1_instance_id" {
  description = "The edge instance (nginx, Let's Encrypt) in front of CORE1, and its way out to the internet."
  type        = string
  default     = "i-033f38916f828cd3f"
}

variable "core_subnet_cidr" {
  description = "CORE1's private subnet. WEB1's subnet fills the VPC's whole 192.168.0.0/16, so CORE1 gets a block added to the VPC from 100.64.0.0/10 (allowed beside 192.168/16, free). Default: 100.64.40.0/24 for prod, 100.64.41.0/24 for dev."
  type        = string
  default     = null
}

variable "instance_type" {
  description = "CORE1's size: start small, measure, raise (t4g.small 2 GB; t4g.medium 4 GB) or lower (t4g.micro 1 GB)."
  type        = string
  default     = "t4g.small"
}

variable "root_gb" {
  description = "CORE1's own disk: the working copy (S3 keeps the lasting one)."
  type        = number
  default     = 20
}

variable "schedule_enabled" {
  description = "Start and stop CORE1 on the hours below."
  type        = bool
  default     = true
}

variable "start_cron" {
  description = "When CORE1 starts (EventBridge Scheduler, in var.timezone)."
  type        = string
  default     = "cron(0 6 * * ? *)"
}

variable "stop_cron" {
  description = "When CORE1 stops (it pushes its data to S3 first)."
  type        = string
  default     = "cron(0 18 * * ? *)"
}

variable "timezone" {
  type    = string
  default = "America/New_York"
}

variable "github_repo" {
  description = "owner/name: PROD deploys from its main branch through GitHub Actions (OIDC, no stored AWS keys)."
  type        = string
  default     = "jcrist70/trader-platform"
}

variable "github_repo_ids" {
  description = "owner id/repository id of github_repo (api.github.com/repos/<owner/name>: owner.id, id). Repositories created after 2026-07-15 sign their jobs with these ids in the subject."
  type        = string
  default     = "10572785/1505856874"
}

variable "create_github_oidc_provider" {
  description = "false if this AWS account already has the GitHub Actions OIDC provider."
  type        = bool
  default     = true
}

variable "node_version" {
  type    = string
  default = "22.23.5"
}
