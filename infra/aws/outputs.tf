output "core1_instance_id" {
  value = aws_instance.core1.id
}

output "core1_private_ip" {
  value = aws_instance.core1.private_ip
}

output "bucket" {
  value = aws_s3_bucket.data.id
}

output "deploy_role_arn" {
  description = "Set as the repository variable AWS_DEPLOY_ROLE_ARN (GitHub → Settings → Secrets and variables → Actions → Variables)."
  value       = local.mode == "prod" ? aws_iam_role.deploy[0].arn : null
}

output "nginx_trader_conf" {
  description = "WEB1's /etc/nginx/conf.d/trader.conf for this deployment."
  value = templatefile("${path.module}/files/trader.conf.tftpl", {
    host         = local.mode == "prod" ? "trader.coindrivendev.com" : "trader-dev.coindrivendev.com"
    upstream     = "${aws_instance.core1.private_ip}:${local.gateway_port}"
    upstream_key = replace(local.name, "-", "_")
  })
}

output "core_subnet" {
  description = "CORE1's subnet: the block WEB1 forwards for (web1-forward.sh)."
  value       = local.core_cidr
}
