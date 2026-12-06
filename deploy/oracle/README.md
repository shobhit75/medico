# OCI Always Free staging deployment

This deployment uses one OCI Ampere A1 Ubuntu VM for the repository's existing Docker Compose topology. It is intended for **synthetic-data staging only**, not real patient information or production clinical use.

## Why OCI

The current OCI Always Free allowance includes up to 2 OCPUs and 12 GB RAM on Ampere A1, and 200 GB of combined boot/block volume storage in the tenancy's home region. The Always Free resources do not expire with the promotional trial, provided the account and resources remain within the published limits. Capacity is not guaranteed: OCI can return an out-of-host-capacity error in a home region. OCI may also reclaim Always Free compute instances it classifies as idle. Read the current official limits before creating resources:

- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

Most sign-ups require phone and payment-card verification. Oracle documents that a card is used for identity/payment verification and is not charged unless the account is upgraded; check the terms shown in the sign-up flow. Do not upgrade to Pay As You Go unless you deliberately accept possible charges.

## 1. Create the VM

1. Create an OCI Free Tier account at https://signup.oraclecloud.com.
2. Choose the home region carefully. The Always Free compute and boot/block storage allowances apply in that home region.
3. In Compute → Instances, create a VM using an **Always Free Eligible** Ubuntu 24.04 ARM/Ampere A1 image.
4. Select shape `VM.Standard.A1.Flex`, with **2 OCPUs and 12 GB memory total**. Do not exceed the Always Free aggregate allocation.
5. Use a 50 GB boot volume to leave room within the 200 GB aggregate block-storage allowance.
6. Create/use a public subnet with an Internet Gateway and assign an ephemeral public IPv4 address.
7. Add VCN Security List or Network Security Group ingress rules:
   - TCP 22 only from your current public IP/CIDR
   - TCP 80 from `0.0.0.0/0`
   - TCP 443 from `0.0.0.0/0`
   - UDP 443 from `0.0.0.0/0` (HTTP/3; optional)
   - Do not open 27017, 5432, 8001, 8002, 8003, or the Docker daemon port.
8. Download and safely store the SSH private key you created. It is not part of the repository.

If A1 capacity is unavailable in the home region, do not select a paid shape by accident. Check the availability domains in that same region and retry an Always Free-eligible allocation.

## 2. Bootstrap Ubuntu

Connect using the VM's public IP and your downloaded SSH private key. From the repository root on the VM, run:

```bash
sudo deploy/oracle/bootstrap-ubuntu.sh YOUR_PUBLIC_IP/32
```

The script installs Docker Engine and the Compose plugin, enables Docker on boot, and configures UFW to allow only the supplied SSH source plus public HTTP/HTTPS. Reconnect after it finishes so the `ubuntu` user picks up Docker group membership.

## 3. Put the repository on the VM

Clone the private repository using your own GitHub authentication (for example, GitHub CLI device login), authenticate with the GitHub CLI device flow, then check out the review branch:

```bash
gh auth login --web
git clone https://github.com/shobhit75/medico.git
cd medico
git fetch origin
git switch work/medicore-postgres-integration
git pull --ff-only
```

Do not paste a GitHub token, SSH private key, Clerk secret, or database password into chat or commit it to Git.

## 4. DNS and secret configuration

Create an A record for a domain you control pointing to the OCI public IPv4 address. Wait for DNS resolution before starting Caddy; Caddy obtains and renews HTTPS certificates automatically.

Copy `.env.oracle.example` to `.env.oracle` and replace every placeholder:

```bash
cp .env.oracle.example .env.oracle
chmod 600 .env.oracle
openssl rand -hex 32
```

Use distinct generated values for:
- PostgreSQL owner password
- Express/PostgreSQL application password
- Analytics/PostgreSQL password
- MongoDB root password
- MongoDB application password

The MongoDB application password appears in both `MONGO_APP_PASSWORD` and `MONGO_URL`. Generate hex values so they are safe inside the URI without percent-encoding.

Set `DOMAIN` to the DNS name and `CADDY_EMAIL` to an email address you control. Add the Clerk **test-mode** publishable and secret keys, and set `ADMIN_EMAIL` to the verified test admin account. Keep integrations in sandbox mode.

The PostgreSQL owner credentials are used only by the short-lived `db-migrate` service. MongoDB starts with authentication enabled on a fresh volume; the application user receives read/write access only to the MediCore database. The databases do not publish host ports.

## 5. Deploy

From the repository root:

```bash
chmod +x deploy/oracle/*.sh
./deploy/oracle/deploy.sh
```

The deployment sequence:
1. Starts MongoDB, PostgreSQL, the existing FastAPI backend and frontend.
2. Runs the versioned PostgreSQL migrations and provisions separate least-privilege logins in the one-shot maintenance container.
3. Starts Express and analytics only after PostgreSQL schema/roles are ready.
4. Starts Caddy as the only public ingress on ports 80/443.

Open `https://YOUR_DOMAIN`. The public browser app remains the existing Vite + FastAPI + MongoDB path. Express/PostgreSQL and analytics stay private parallel services until their data migration and frontend cut-over are approved.

## 6. Backup and recovery

Run the local synthetic-staging backup script:

```bash
./deploy/oracle/backup.sh
```

It writes a PostgreSQL custom dump and a BSON-preserving MongoDB logical archive into `backups/`, with checksums. These files remain on the VM: copy them to encrypted off-host storage with restricted access and retention. A VM-local copy is not an adequate disaster-recovery backup. Test restores into separate database names before relying on a backup.

OCI Always Free includes a limited Object Storage allowance; verify the current quota before using it for off-host backup. Never place real patient data in this assessment environment.

## 7. Operations

```bash
docker compose --env-file .env.oracle -f docker-compose.yml -f docker-compose.oracle.yml ps
docker compose --env-file .env.oracle -f docker-compose.yml -f docker-compose.oracle.yml logs --tail=200 frontend backend caddy
```

Updates use the same branch and deployment script. Applied SQL migrations are append-only; use reviewed forward-fix migrations instead of editing or deleting applied migrations.

## Limitations

- OCI A1 Always Free compute can be reclaimed if OCI identifies it as idle; check the current Always Free policy and keep a separate copy of backups.
- A1 capacity may not be available in the chosen home region.
- The free account generally requires identity/payment verification and may not be available to every applicant.
- This single-VM layout is a staging/demo topology, not high availability. There is one VM, no automatic failover, and no managed database HA.
- The runbook does not establish legal compliance, EHR certification, clinical safety, or authorization to process real patient data.
