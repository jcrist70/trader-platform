#!/bin/bash
# On WEB1, once (ADR-0028): forward CORE1's outbound traffic to the internet, instead of a NAT Gateway.
#   sudo bash web1-forward.sh 100.64.40.0/24      (CORE1's subnet: terraform output core_subnet)
# AWS must also let WEB1 forward:
#   aws ec2 modify-instance-attribute --instance-id i-033f38916f828cd3f --no-source-dest-check
# Touches nothing of WEB1's own: only traffic from that one block is forwarded. The rules are applied
# by a small systemd unit at every boot (not iptables-persistent, which would remove ufw).
set -euo pipefail
CIDR="${1:?CORE1 subnet, e.g. 100.64.40.0/24}"
[[ "$CIDR" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ ]] || { echo "not a CIDR block: $CIDR" >&2; exit 1; }

cat > /etc/sysctl.d/99-trader-forward.conf <<'EOF'
net.ipv4.ip_forward=1
EOF
sysctl -q -p /etc/sysctl.d/99-trader-forward.conf

cat > /usr/local/sbin/trader-forward <<EOF
#!/bin/bash
set -eu
CIDR="$CIDR"
OUT="\$(ip route show default | awk '{print \$5; exit}')"
iptables -t nat -C POSTROUTING -s "\$CIDR" -o "\$OUT" -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -s "\$CIDR" -o "\$OUT" -j MASQUERADE
iptables -C FORWARD -s "\$CIDR" -o "\$OUT" -j ACCEPT 2>/dev/null || iptables -I FORWARD -s "\$CIDR" -o "\$OUT" -j ACCEPT
iptables -C FORWARD -d "\$CIDR" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || iptables -I FORWARD -d "\$CIDR" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
echo "WEB1 forwards \$CIDR through \$OUT."
EOF
chmod 755 /usr/local/sbin/trader-forward

cat > /etc/systemd/system/trader-forward.service <<'EOF'
[Unit]
Description=Forward CORE1's outbound traffic (trader-platform, ADR-0028)
Wants=network-online.target
After=network-online.target ufw.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/trader-forward

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now trader-forward.service
systemctl restart trader-forward.service
journalctl -u trader-forward.service -n 1 --no-pager -o cat
