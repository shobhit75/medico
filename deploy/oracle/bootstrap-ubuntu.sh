#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run with sudo: sudo $0 <your-current-public-ip>/32" >&2
  exit 2
fi

SSH_ALLOWED_CIDR="${1:-}"
if [[ -z "$SSH_ALLOWED_CIDR" ]]; then
  echo "Usage: sudo $0 <SSH_ALLOWED_CIDR> (example: 203.0.113.10/32)" >&2
  exit 2
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "This bootstrap script supports Ubuntu images only." >&2
  exit 2
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git gh ufw docker.io docker-compose-v2

systemctl enable --now docker

if id ubuntu >/dev/null 2>&1; then
  usermod -aG docker ubuntu
fi

# Host firewall: SSH is restricted to the caller-supplied source CIDR.
ufw --force reset
ufw default deny incoming
ufw default allow outgoing
ufw allow from "$SSH_ALLOWED_CIDR" to any port 22 proto tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

docker --version
docker compose version
echo "Bootstrap complete. Re-login so the ubuntu user receives the docker group."
