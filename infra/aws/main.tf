# The first AWS deployment (ADR-0028): CORE1, private, behind WEB1, at the least cost.
#
#   terraform workspace select prod     (or dev)
#   terraform plan
#   terraform apply

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Project = "trader-platform", Env = local.mode }
  }
}

locals {
  mode         = terraform.workspace == "prod" ? "prod" : "dev"
  name         = "trader-${local.mode}"
  gateway_port = local.mode == "prod" ? 47445 : 47545
  account      = data.aws_caller_identity.me.account_id
  bucket       = "trader-platform-${local.account}-${local.mode}"
}

data "aws_caller_identity" "me" {}

# ---------------------------------------------------------------- WEB1 and its network

data "aws_instance" "web1" {
  instance_id = var.web1_instance_id
}

data "aws_subnet" "web1" {
  id = data.aws_instance.web1.subnet_id
}

# WEB1's subnet uses the VPC's whole 192.168.0.0/16, so CORE1's subnet comes from a second block
# added to the VPC (100.64.0.0/10 is the range AWS allows beside 192.168/16; no charge).
locals {
  core_cidr = coalesce(var.core_subnet_cidr, local.mode == "prod" ? "100.64.40.0/24" : "100.64.41.0/24")
}

resource "aws_vpc_ipv4_cidr_block_association" "core" {
  vpc_id     = data.aws_subnet.web1.vpc_id
  cidr_block = local.core_cidr
}

# CORE1's private subnet: no public addresses; its way out is WEB1 (no NAT Gateway).
resource "aws_subnet" "core" {
  vpc_id                  = aws_vpc_ipv4_cidr_block_association.core.vpc_id
  cidr_block              = local.core_cidr
  availability_zone       = data.aws_subnet.web1.availability_zone
  map_public_ip_on_launch = false
  tags                    = { Name = "${local.name}-core" }
}

resource "aws_route_table" "core" {
  vpc_id = data.aws_subnet.web1.vpc_id
  route {
    cidr_block           = "0.0.0.0/0"
    network_interface_id = data.aws_instance.web1.network_interface_id
  }
  tags = { Name = "${local.name}-core" }
}

resource "aws_route_table_association" "core" {
  subnet_id      = aws_subnet.core.id
  route_table_id = aws_route_table.core.id
}

# S3 without the internet, for nothing.
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = data.aws_subnet.web1.vpc_id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.core.id]
  tags              = { Name = "${local.name}-s3" }
}

resource "aws_security_group" "core" {
  name        = "${local.name}-core"
  description = "CORE1: only WEB1 may reach it (the gateway, and SSH)"
  vpc_id      = data.aws_subnet.web1.vpc_id

  ingress {
    description     = "the gateway, from nginx on WEB1"
    from_port       = local.gateway_port
    to_port         = local.gateway_port
    protocol        = "tcp"
    security_groups = data.aws_instance.web1.vpc_security_group_ids
  }
  ingress {
    description     = "SSH through WEB1"
    from_port       = 22
    to_port         = 22
    protocol        = "tcp"
    security_groups = data.aws_instance.web1.vpc_security_group_ids
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# WEB1 accepts CORE1's outbound traffic to forward it.
resource "aws_security_group_rule" "web1_forwards_core" {
  type                     = "ingress"
  description              = "${local.name}: outbound traffic from CORE1, forwarded by WEB1"
  security_group_id        = tolist(data.aws_instance.web1.vpc_security_group_ids)[0]
  from_port                = 0
  to_port                  = 0
  protocol                 = "-1"
  source_security_group_id = aws_security_group.core.id
}

# ---------------------------------------------------------------- data: S3

resource "aws_s3_bucket" "data" {
  bucket = local.bucket
}

resource "aws_s3_bucket_versioning" "data" {
  bucket = aws_s3_bucket.data.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "data" {
  bucket = aws_s3_bucket.data.id
  rule {
    id     = "keep-14-days-of-changes"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 14
    }
  }
  rule {
    id     = "releases-30-days"
    status = "Enabled"
    filter {
      prefix = "releases/"
    }
    expiration {
      days = 30
    }
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "data" {
  bucket = aws_s3_bucket.data.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "data" {
  bucket                  = aws_s3_bucket.data.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "data" {
  bucket = aws_s3_bucket.data.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "TLSOnly"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.data.arn, "${aws_s3_bucket.data.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

# ---------------------------------------------------------------- CORE1's role: its keys, its bucket, SSM

resource "aws_iam_role" "core" {
  name = "${local.name}-core"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "core" {
  name = "keys-and-data"
  role = aws_iam_role.core.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "OwnKeysOnly"
        Effect   = "Allow"
        Action   = ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:GetParameters", "ssm:PutParameter", "ssm:DeleteParameter"]
        Resource = ["arn:aws:ssm:${var.region}:${local.account}:parameter/trader-platform/${local.mode}", "arn:aws:ssm:${var.region}:${local.account}:parameter/trader-platform/${local.mode}/*"]
      },
      {
        Sid      = "OwnBucketOnly"
        Effect   = "Allow"
        Action   = ["s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = [aws_s3_bucket.data.arn, "${aws_s3_bucket.data.arn}/*"]
      },
    ]
  })
}

# Run Command and Session Manager: deploys and a shell without SSH or open ports.
resource "aws_iam_role_policy_attachment" "core_ssm" {
  role       = aws_iam_role.core.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "core" {
  name = "${local.name}-core"
  role = aws_iam_role.core.name
}

# ---------------------------------------------------------------- CORE1

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-arm64-server-*"]
  }
}

resource "aws_instance" "core1" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  subnet_id              = aws_subnet.core.id
  vpc_security_group_ids = [aws_security_group.core.id]
  iam_instance_profile   = aws_iam_instance_profile.core.name

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.root_gb
    encrypted   = true
  }

  user_data = templatefile("${path.module}/files/core1-init.sh.tftpl", {
    mode         = local.mode
    bucket       = local.bucket
    region       = var.region
    gateway_port = local.gateway_port
    web1_ip      = data.aws_instance.web1.private_ip
    node_version = var.node_version
    update_sh    = file("${path.module}/files/update.sh")
    data_sh      = file("${path.module}/files/data.sh")
    public_url   = "https://${local.mode == "prod" ? "trader" : "trader-dev"}.coindrivendev.com"
  })

  tags = { Name = "CORE1-${local.name}" }

  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

# ---------------------------------------------------------------- on only when used

resource "aws_iam_role" "scheduler" {
  count = var.schedule_enabled ? 1 : 0
  name  = "${local.name}-scheduler"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "scheduler.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  count = var.schedule_enabled ? 1 : 0
  name  = "start-stop-core1"
  role  = aws_iam_role.scheduler[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["ec2:StartInstances", "ec2:StopInstances"], Resource = aws_instance.core1.arn }]
  })
}

resource "aws_scheduler_schedule" "start" {
  count                        = var.schedule_enabled ? 1 : 0
  name                         = "${local.name}-start"
  schedule_expression          = var.start_cron
  schedule_expression_timezone = var.timezone
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ec2:startInstances"
    role_arn = aws_iam_role.scheduler[0].arn
    input    = jsonencode({ InstanceIds = [aws_instance.core1.id] })
  }
}

resource "aws_scheduler_schedule" "stop" {
  count                        = var.schedule_enabled ? 1 : 0
  name                         = "${local.name}-stop"
  schedule_expression          = var.stop_cron
  schedule_expression_timezone = var.timezone
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ec2:stopInstances"
    role_arn = aws_iam_role.scheduler[0].arn
    input    = jsonencode({ InstanceIds = [aws_instance.core1.id] })
  }
}

# ---------------------------------------------------------------- deploys from GitHub (PROD: main)

resource "aws_iam_openid_connect_provider" "github" {
  count           = var.create_github_oidc_provider && local.mode == "prod" ? 1 : 0
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1", "1c58a3a8518e8759bf075b76b750d4f2df264fcd"]
}

locals {
  github_oidc_arn = "arn:aws:iam::${local.account}:oidc-provider/token.actions.githubusercontent.com"
  # GitHub names a job by owner and repository; for repositories created after 2026-07-15 (this one: 2026-12-21)
  # it adds their fixed ids: repo:owner@ownerid/name@repoid:environment:prod. Both forms, each exact (0.24.4).
  github_subjects = [
    "repo:${var.github_repo}:environment:prod",
    "repo:${split("/", var.github_repo)[0]}@${split("/", var.github_repo_ids)[0]}/${split("/", var.github_repo)[1]}@${split("/", var.github_repo_ids)[1]}:environment:prod",
  ]
}

resource "aws_iam_role" "deploy" {
  count = local.mode == "prod" ? 1 : 0
  name  = "${local.name}-deploy"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.github_oidc_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          # The workflow's ship job runs in the GitHub environment "prod" (limit that environment to the
          # main branch in GitHub's settings); GitHub then names the job by its environment, not its branch.
          "token.actions.githubusercontent.com:sub" = local.github_subjects
        }
      }
    }]
  })
  depends_on = [aws_iam_openid_connect_provider.github]
}

resource "aws_iam_role_policy" "deploy" {
  count = local.mode == "prod" ? 1 : 0
  name  = "ship-to-core1"
  role  = aws_iam_role.deploy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:PutObject", "s3:GetObject"], Resource = "${aws_s3_bucket.data.arn}/releases/*" },
      { Effect = "Allow", Action = ["ssm:SendCommand"], Resource = [aws_instance.core1.arn, "arn:aws:ssm:${var.region}::document/AWS-RunShellScript"] },
      { Effect = "Allow", Action = ["ssm:GetCommandInvocation", "ec2:DescribeInstances"], Resource = "*" },
      { Effect = "Allow", Action = ["ec2:StartInstances"], Resource = aws_instance.core1.arn },
      { Effect = "Allow", Action = ["sts:GetCallerIdentity"], Resource = "*" },
    ]
  })
}
