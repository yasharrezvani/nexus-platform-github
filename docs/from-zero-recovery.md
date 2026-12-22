# Rebuild Nexus Platform from zero on a new server

This guide walks you through rebuilding the entire platform on a **brand-new Ubuntu server** after the old server is deleted or lost. It covers:

1. Backing up / exporting everything from the old server before deleting it.
2. Provisioning and hardening the new server.
3. Installing dependencies and Kubernetes (kubeadm).
4. Building and importing images.
5. Deploying the application and observability stack.
6. Restoring data and credentials from backups (optional).
7. Verifying everything end-to-end.
8. Optional: adding a second node, real DNS/TLS and scheduled backups.

> All commands are written for Ubuntu 24.04 LTS and assume you have root or passwordless `sudo`. Replace `<NEW_PUBLIC_IP>` and `<BASE_DOMAIN>` with your values. For the simplest setup, use the new server's public IP with nip.io:
>
> ```text
> BASE_DOMAIN = <NEW_PUBLIC_IP>.nip.io
> App URL     = http://nexus.<NEW_PUBLIC_IP>.nip.io
> ```

---

## 0. Cheat sheet (if you just want the commands)

On the **old server**, before deleting it:

```bash
cd /opt/nexus-platform
sudo BACKUP_DIR=/var/backups/nexus scripts/backup.sh
# Copy /var/backups/nexus/* and /root/nexus-runtime/credentials.txt off-host now.
```

On the **new server**:

```bash
# 1. Install host packages (Ubuntu 24.04)
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg git jq openssl
curl -fsSL https://get.docker.com | sudo sh
curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 \
  | sudo bash -s -- --version v3.16.4

# 2. Kernel prep
printf 'vm.max_map_count=262144\nnet.ipv4.ip_forward=1\n' | sudo tee /etc/sysctl.d/99-nexus.conf
sudo sysctl --system
sudo swapoff -a
sudo sed -i '/ swap / s/^/#/' /etc/fstab

# 3. Repository + runtime env
sudo git clone git@github.com:yasharrezvani/nexus-platform-github.git /opt/nexus-platform
cd /opt/nexus-platform
export PUBLIC_IP="$(curl -4 -s https://ifconfig.me)"
export BASE_DOMAIN="${PUBLIC_IP}.nip.io"
sudo mkdir -p /root/nexus-runtime && sudo chmod 700 /root/nexus-runtime
printf 'PUBLIC_IP=%s\nBASE_DOMAIN=%s\n' "$PUBLIC_IP" "$BASE_DOMAIN" \
  | sudo tee /root/nexus-runtime/runtime.env >/dev/null
sudo chmod 600 /root/nexus-runtime/runtime.env

# 4. Kubernetes (kubeadm) node prerequisites, single-node control plane and add-ons
sudo scripts/install-kubeadm.sh
sudo scripts/bootstrap-cluster.sh

# 5. Build + import + deploy
sudo scripts/build-images.sh
sudo scripts/import-images.sh
sudo scripts/deploy-app.sh

# 6. Optional: restore PostgreSQL backup (copied to the new server)
# sudo scripts/restore.sh /var/backups/nexus/postgres-<STAMP>.sql.gz

# 7. Observability
sudo scripts/deploy-observability.sh

# 8. Verify
sudo BASE_URL="http://nexus.${BASE_DOMAIN}" tests/smoke.sh
sudo scripts/health-check.sh
```

The sections below explain every step, assumptions and troubleshooting.

---

## 1. Before you delete the old server

Do these steps **while the old server is still alive**.

### 1.1 Back up application data

```bash
cd /opt/nexus-platform
sudo BACKUP_DIR=/var/backups/nexus scripts/backup.sh
ls -lh /var/backups/nexus
```

This creates:

| File | Contents |
| --- | --- |
| `postgres-<UTC>.sql.gz` | PostgreSQL dump: products, stock, orders, reservations |
| `redis-<UTC>.tar.gz` | Valkey snapshot: streams, pending events, notifications |
| `etcd-<UTC>.db` (created by `backup.sh` on control-plane nodes) | etcd snapshot of all Kubernetes objects, PVC metadata and Secrets |

### 1.2 Save runtime credentials and secrets separately

```bash
sudo cat /root/nexus-runtime/credentials.txt
```

Copy it to a password manager / secure password vault. It contains the **Grafana admin password**. It is not in Git and not in backups.

If you use custom TLS or external credentials, also save:

- TLS certificates/keys (or your cert-manager configuration).
- Any custom `nexus/nexus-data-credentials` Secret values, if you created one with `credentials.existingSecret`.
- Your domain DNS settings.

### 1.3 Copy backups off-host

Use `scp`, `rsync`, or cloud object storage:

```bash
# Example from your laptop/admin machine:
scp root@<OLD_SERVER_IP>:/var/backups/nexus/postgres-*.sql.gz ./
scp root@<OLD_SERVER_IP>:/var/backups/nexus/redis-*.tar.gz ./
scp root@<OLD_SERVER_IP>:/root/nexus-runtime/credentials.txt ./
```

> Do not store database dumps or `credentials.txt` in GitHub. The repository is source code and configuration only.

### 1.4 Confirm the code is pushed to GitHub

```bash
cd /opt/nexus-platform
git status
git log --oneline -5
git push origin main
```

If the repository is already on GitHub, you can skip this; the new server will clone it.

---

## 2. Provision the new server

### Recommended specification

| Resource | Minimum | Comfortable |
| --- | --- | --- |
| OS | Ubuntu 24.04 LTS | Ubuntu 24.04 LTS |
| CPU | 2 vCPU | **4 vCPU** |
| RAM | 6 GB | **8 GB** |
| Disk | 50 GB SSD | **75–80 GB SSD** |
| Network | Public IPv4, ports 80/443 open | same |

The full observability stack (Elasticsearch + Kibana + Prometheus + Grafana + Tempo) uses roughly half of an 8 GB node. The platform was tested on 4 vCPU / 8 GB RAM.

### 2.1 DNS options

**Option A — zero DNS (default, easiest):** use nip.io:

- App: `http://nexus.<NEW_PUBLIC_IP>.nip.io`
- Grafana: `http://grafana.<NEW_PUBLIC_IP>.nip.io`
- Prometheus: `http://prometheus.<NEW_PUBLIC_IP>.nip.io`
- Alertmanager: `http://alertmanager.<NEW_PUBLIC_IP>.nip.io`
- Jaeger: `http://jaeger.<NEW_PUBLIC_IP>.nip.io`
- Tempo: `http://tempo.<NEW_PUBLIC_IP>.nip.io`
- Kibana: `http://kibana.<NEW_PUBLIC_IP>.nip.io`

No DNS records needed. Append `.nip.io` exactly — `.nip` will not resolve.

**Option B — real domain:** create A records pointing to `<NEW_PUBLIC_IP>`:

```text
nexus.example.com
grafana.example.com
prometheus.example.com
alertmanager.example.com
jaeger.example.com
tempo.example.com
kibana.example.com
```

Then set `BASE_DOMAIN=example.com` in `/root/nexus-runtime/runtime.env` instead of `<IP>.nip.io`. TLS is covered in [section 8.3](#83-optional-enable-tls-and-a-real-domain).

### 2.2 Firewall / cloud security group

Allow inbound:

- TCP `22` (or your SSH port) from your admin IP.
- TCP `80` and `443` from anywhere (Traefik ingress).
- Optional: TCP `6443` from your admin IP only if you want to run `kubectl` remotely.
- Do **not** expose `3000`, `9090`, `9200`, `5601`, `16686`, `3200` directly; Traefik publishes them on 80/443.

Allow outbound:

- TCP `80`/`443` (GitHub, Docker Hub, Helm charts, pkgs.k8s.io, download.docker.com, get.docker.com).
- DNS (`53`) and NTP (`123`).

On the host, if you want host firewall rules:

```bash
sudo ufw default deny incoming
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
# Optional: allow Kubernetes API only from your admin IP
# sudo ufw allow from <YOUR_ADMIN_IP> to any port 6443 proto tcp
sudo ufw --force enable
```

> If your SSH port is not 22, allow that port instead before enabling UFW.

---

## 3. Install host dependencies

SSH into the new server as root (or use `sudo`).

### 3.1 Base packages

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg git jq openssl conntrack socat
```

Optional for local tests/debugging (not needed to build images): Node.js 22, .NET SDK 8, ApacheBench (`apache2-utils`). Docker multi-stage builds include the toolchains.

### 3.2 Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo systemctl enable --now docker
docker version
```

### 3.3 Helm

```bash
curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 \
  | sudo bash -s -- --version v3.16.4
helm version
```

`kubelet`, `kubeadm` and `kubectl` are installed by `scripts/install-kubeadm.sh` (section 5).

### 3.4 Kernel and swap preparation

```bash
cat <<'EOF' | sudo tee /etc/sysctl.d/99-nexus.conf
vm.max_map_count=262144
net.ipv4.ip_forward=1
EOF
sudo sysctl --system
sudo modprobe overlay
sudo modprobe br_netfilter

# Recommended for Kubernetes nodes
sudo swapoff -a
sudo sed -i '/ swap / s/^/#/' /etc/fstab
free -h
```

`vm.max_map_count=262144` is required by Elasticsearch; without it Elasticsearch will fail to start.

---

## 4. Clone the repository and configure runtime environment

### 4.1 Add SSH key to GitHub (if cloning over SSH)

On the new server generate a key if needed:

```bash
ssh-keygen -t ed25519 -C "nexus-platform-new-server" -f /root/.ssh/id_ed25519_github -N ""
cat /root/.ssh/id_ed25519_github.pub
```

Add the **public** key to GitHub → **Settings → SSH and GPG keys → New SSH key** (or as a write-enabled Deploy key on the repository). If your provider blocks outbound TCP 22, configure SSH over port 443:

```bash
cat <<'EOF' >> /root/.ssh/config
Host github.com
  HostName ssh.github.com
  Port 443
  User git
  IdentityFile /root/.ssh/id_ed25519_github
  IdentitiesOnly yes
EOF
chmod 600 /root/.ssh/config
```

Test:

```bash
ssh -T git@github.com
```

You should see a greeting like `Hi <username>! You've successfully authenticated...`.

> Cloning via HTTPS also works: `git clone https://github.com/yasharrezvani/nexus-platform-github.git /opt/nexus-platform` (use a PAT if the repo is private).

### 4.2 Clone

```bash
sudo git clone git@github.com:yasharrezvani/nexus-platform-github.git /opt/nexus-platform
cd /opt/nexus-platform
sudo chown -R "$(id -u)":"$(id -g)" /opt/nexus-platform 2>/dev/null || true
ls
```

### 4.3 Create runtime env outside Git

`scripts/deploy-app.sh`, `scripts/deploy-observability.sh` and `scripts/health-check.sh` automatically load `/root/nexus-runtime/runtime.env`.

```bash
export PUBLIC_IP="$(curl -4 -s https://ifconfig.me)"
export BASE_DOMAIN="${PUBLIC_IP}.nip.io"   # or change to your real domain

sudo mkdir -p /root/nexus-runtime
sudo chmod 700 /root/nexus-runtime
printf 'PUBLIC_IP=%s\nBASE_DOMAIN=%s\n' "${PUBLIC_IP}" "${BASE_DOMAIN}" \
  | sudo tee /root/nexus-runtime/runtime.env >/dev/null
sudo chmod 600 /root/nexus-runtime/runtime.env
cat /root/nexus-runtime/runtime.env
```

> If you are restoring the old server's Grafana password, copy the saved `credentials.txt` now:
>
> ```bash
> sudo cp /path/to/saved/credentials.txt /root/nexus-runtime/credentials.txt
> sudo chmod 600 /root/nexus-runtime/credentials.txt
> ```
>
> If you skip this, `deploy-observability.sh` generates a new random Grafana password and writes it to that file.

---

## 5. Install Kubernetes (kubeadm control plane) and add-ons

The repository's helper scripts install and configure upstream Kubernetes on Ubuntu 24.04:

```bash
cd /opt/nexus-platform
sudo scripts/install-kubeadm.sh      # sysctl/modules, swap off, containerd, kubelet, kubeadm, kubectl
sudo scripts/bootstrap-cluster.sh    # kubeadm init (stacked etcd, node-1) + add-ons
```

What `bootstrap-cluster.sh` does:

- Runs `kubeadm init` with `--control-plane-endpoint` `<PUBLIC_IP>:6443`, the public IP as a certificate SAN, pod CIDR `10.244.0.0/16`, containerd CRI and the hostname as node name.
- Copies `/etc/kubernetes/admin.conf` to `/root/.kube/config`.
- Labels `node-1` with `nexus.io/ingress=true` so Traefik binds host ports 80/443 there.
- Calls `scripts/install-addons.sh`, which installs:
  - **Flannel** CNI (pod network),
  - **local-path-provisioner** (default `local-path` StorageClass),
  - **metrics-server** (with `--kubelet-insecure-tls` for kubeadm self-signed kubelet certs),
  - **Traefik** ingress controller via Helm (ClusterIP Service + hostPort 80/443, nodeSelector `nexus.io/ingress=true`).

Wait for the node and system pods:

```bash
kubectl get nodes -o wide
kubectl get pods -A
```

Expected: `node-1 Ready`, CoreDNS, kube-proxy, Flannel, local-path-provisioner, metrics-server and Traefik pods Running.

The kubeconfig is `/etc/kubernetes/admin.conf` (also copied to `/root/.kube/config`). All scripts use `KUBECONFIG` when set and otherwise fall back to `/etc/kubernetes/admin.conf`.

> **Secrets at rest (optional):** kubeadm does not encrypt Secrets in etcd by default. To enable it, configure a kube-apiserver `EncryptionConfiguration` and mount it into the static pod; see the Kubernetes documentation. It is not required for this lab profile.

---

## 6. Build and import application images

The platform does not require a container registry. Images are built locally with Docker and imported into the node's containerd.

```bash
cd /opt/nexus-platform
sudo scripts/build-images.sh
sudo scripts/import-images.sh
```

Verify the images are present in containerd:

```bash
sudo ctr -n k8s.io images ls | grep 'docker.io/nexus\|nexus/'
```

Expected images:

```text
nexus/frontend:0.1.0
nexus/order-api:0.1.0
nexus/inventory-api:0.1.0
nexus/notification-worker:0.1.0
```

If you use a registry instead:

```bash
REGISTRY_PREFIX=registry.example.com/nexus TAG=0.1.0 PUSH=true sudo -E scripts/build-images.sh
REGISTRY_PREFIX=registry.example.com/nexus TAG=0.1.0 sudo -E scripts/import-images.sh
```

And pass `REGISTRY_PREFIX` when deploying (`deploy-app.sh` uses `nexus` by default).

---

## 7. Deploy the application

```bash
cd /opt/nexus-platform
sudo scripts/deploy-app.sh
```

What it does:

1. Creates namespace `nexus` and labels it Pod Security `restricted`.
2. Runs `helm upgrade --install nexus-platform helm/nexus-platform` with:
   - ingress host `nexus.<BASE_DOMAIN>`,
   - image registry/tag from env,
   - `REPLICAS=2` for each stateless service (both fit on a single node; spread across two nodes when available).
3. Generates `nexus/nexus-data-credentials` Secret with random `POSTGRES_PASSWORD` and `REDIS_PASSWORD` on first install and preserves it on upgrades.
4. Waits for all workloads and prints pods/services/ingress/PVC.

Check:

```bash
kubectl -n nexus get pods,svc,ingress,pvc -o wide
curl -sS "http://nexus.${BASE_DOMAIN}/api/health" | jq
```

Expected health: `"status": "ok"` with `postgres`, `redis` and `inventoryApi` all `up`.

### 7.1 Optional: restore data from the old server

**Fresh demo install:** skip this section. The inventory API automatically seeds six products on an empty database.

**Disaster recovery with existing orders:** copy the PostgreSQL dump to the new server and restore it **after** the app pods are running:

```bash
sudo mkdir -p /var/backups/nexus
# Copy via scp/rsync from your admin machine or object storage, for example:
# scp postgres-<STAMP>.sql.gz root@<NEW_PUBLIC_IP>:/var/backups/nexus/

sudo scripts/restore.sh /var/backups/nexus/postgres-<STAMP>.sql.gz
```

`restore.sh` streams the dump into `postgres-0` with `psql -v ON_ERROR_STOP=1`, restarts `order-api` and `inventory-api`, and waits for readiness.

Verify restored data:

```bash
curl -sS "http://nexus.${BASE_DOMAIN}/api/orders?limit=5" | jq '.count'
curl -sS "http://nexus.${BASE_DOMAIN}/api/inventory" | jq '.items | length'
```

**Restore Valkey (only if you need queued/processed notifications):** follow the Valkey section in [docs/backup-recovery.md](backup-recovery.md). For a fresh start the stream is empty and the worker will recreate consumer groups automatically.

**Restoring etcd instead of redeploying:** not recommended for a new server with a different IP or fresh domain. It is only needed when recovering Kubernetes cluster state on the same topology. Prefer redeploying from Git + restoring PostgreSQL; see [docs/backup-recovery.md](backup-recovery.md) for etcd restore commands.

---

## 8. Deploy observability

```bash
cd /opt/nexus-platform
sudo scripts/deploy-observability.sh
```

This deploys and configures:

- kube-prometheus-stack (Prometheus Operator, Prometheus, Alertmanager, Grafana, node-exporter, kube-state-metrics).
- Tempo, Jaeger, OpenTelemetry Collector, Elasticsearch, Kibana, Fluent Bit.
- Prometheus ServiceMonitors and alert rules.
- Grafana datasources and the **Nexus Platform — Operations Overview** dashboard.
- Public ingresses for Grafana, Prometheus, Alertmanager, Jaeger, Tempo and Kibana.
- Kibana data view `nexus-logs-*`, saved search and **Nexus Platform Logs** dashboard from `observability/efk/kibana-nexus-dashboard.ndjson`.

Runtime credentials:

```bash
sudo cat /root/nexus-runtime/credentials.txt
# GRAFANA_ADMIN_USER=admin
# GRAFANA_ADMIN_PASSWORD=<generated or restored>
```

Observability UI links (no Traefik basic auth; Grafana needs its own login):

- Grafana: `http://grafana.${BASE_DOMAIN}`
- Prometheus: `http://prometheus.${BASE_DOMAIN}`
- Alertmanager: `http://alertmanager.${BASE_DOMAIN}`
- Jaeger: `http://jaeger.${BASE_DOMAIN}`
- Tempo: `http://tempo.${BASE_DOMAIN}` (API-only; `/ready` returns 200, `/` returns 404 by design)
- Kibana: `http://kibana.${BASE_DOMAIN}` → **Dashboards → Nexus Platform Logs**

### 8.1 Verify ingestion

```bash
# Fluent Bit / ELK logs are flowing
kubectl -n observability get pods -o wide
kubectl -n observability logs deploy/fluent-bit --tail=20 2>/dev/null || true

# Kibana status
curl -sS "http://kibana.${BASE_DOMAIN}/api/status" | jq -r '.status.overall.level'

# Trace UI / API
curl -sS "http://tempo.${BASE_DOMAIN}/ready"
curl -sS "http://jaeger.${BASE_DOMAIN}/" -o /dev/null -w 'jaeger %{http_code}\n'
```

### 8.2 Run the full verification

```bash
sudo BASE_URL="http://nexus.${BASE_DOMAIN}" tests/smoke.sh
sudo scripts/health-check.sh
```

Expected: all smoke tests pass and all health checks report `OK`.

### 8.3 Optional: enable TLS and a real domain

1. Point DNS A records (`nexus`, `grafana`, `prometheus`, `alertmanager`, `jaeger`, `tempo`, `kibana`) to `<NEW_PUBLIC_IP>`.
2. Set `BASE_DOMAIN=example.com` in `/root/nexus-runtime/runtime.env` and re-run deploy scripts (or pass env vars).
3. Install cert-manager or create TLS Secrets manually and update ingress TLS values:
   - app chart: `ingress.tls.enabled=true`, `ingress.tls.secretName=nexus-tls`;
   - observability ingresses: add `websecure` entrypoint/TLS sections and secrets (see [docs/security.md](security.md)).

For most lab/resume demos, HTTP + nip.io is sufficient.

---

## 9. Optional: add a second Kubernetes node

The platform works on a single node. If you add a second server and your provider firewall allows node-to-node traffic, join it as a **worker**:

Required ports between nodes: TCP `6443` (API), TCP `10250` (kubelet), UDP `8472` (Flannel VXLAN); optionally TCP `22` for admin. Add TCP `2379-2380` only for a server/etcd member (not recommended with just two nodes).

```bash
# On node-1: print the worker join command (contains the token and CA cert hash)
sudo kubeadm token create --print-join-command

# On node-2: clone this repo and install prerequisites (Docker not required for a worker),
# then run the join script. If node-2 reaches GitHub only over HTTPS, clone with HTTPS.
git clone git@github.com:yasharrezvani/nexus-platform-github.git /opt/nexus-platform
cd /opt/nexus-platform
sudo scripts/install-kubeadm.sh

SERVER_URL="https://<NODE_1_IP>:6443" \
NODE_ROLE=worker \
NODE_IP="<NODE_2_IP>" \
NODE_TOKEN="<token>" \
CA_CERT_HASH="sha256:<hash>" \
sudo -E scripts/join-node.sh

# Back on node-1: import locally built images into node-2
sudo IMPORT_HOSTS="root@<NODE_2_IP>" scripts/import-images.sh

# Re-run deploy-app with replicas=2 so topology spread places one replica per node
sudo REPLICAS=2 scripts/deploy-app.sh
```

If your provider firewall allows only web ports (TCP 80/443), follow the SSH Layer-3 tunnel procedure in [docs/runbooks/node-join.md](runbooks/node-join.md). In that web-only setup, pass the tunnel IP as `NODE_IP`; Traefik only schedules on nodes labelled `nexus.io/ingress=true` (node-1 only), so SSH on port 443 keeps working on node-2. Both `ssh` and `IMPORT_HOSTS` must use the node-2 SSH alias/port 443 configuration described in the runbook instead of plain `root@<NODE_2_IP>`.

Finally, drain the scheduler onto node-2 by rolling the stateless deployments so one replica lands on each node:

```bash
kubectl -n nexus rollout restart deployment/frontend deployment/order-api deployment/inventory-api deployment/notification-worker
kubectl -n nexus get pods -o wide
```

---

## 10. Schedule backups on the new server

```bash
sudo mkdir -p /var/backups/nexus /var/log
sudo crontab -e
```

Add:

```cron
17 2 * * * root BACKUP_DIR=/var/backups/nexus /opt/nexus-platform/scripts/backup.sh >> /var/log/nexus-backup.log 2>&1
```

Copy backups off-host regularly (object storage, another server, or your laptop) and test a restore periodically. Keep `/root/nexus-runtime/credentials.txt` in a password manager.

---

## 11. Post-rebuild checklist

- [ ] `kubectl get nodes -o wide` shows `node-1 Ready` (and `node-2 Ready` if added).
- [ ] `kubectl -n nexus get pods` — all app and stateful pods `Running` and Ready.
- [ ] `kubectl -n observability get pods` — Prometheus, Grafana, Alertmanager, Jaeger, Tempo, OTel Collector, Elasticsearch, Kibana, Fluent Bit Ready.
- [ ] `curl http://nexus.<BASE_DOMAIN>/api/health` returns `status: ok`.
- [ ] `BASE_URL=http://nexus.<BASE_DOMAIN> tests/smoke.sh` passes.
- [ ] `scripts/health-check.sh` prints `All health checks passed.`
- [ ] Grafana opens, admin login from `/root/nexus-runtime/credentials.txt` works, dashboards show data.
- [ ] Jaeger UI lists `order-api`, `inventory-api`, `notification-worker` services and traces.
- [ ] Kibana shows **Nexus Platform Logs** dashboard and recent logs from `nexus-logs-*`.
- [ ] Prometheus targets are `up` and Alertmanager is reachable.
- [ ] If restored from backup: existing orders/products are present.
- [ ] Backups are scheduled and copied off-host.
- [ ] DNS updated to the new server IP (if using a real domain) and TLS configured.

---

## 12. Troubleshooting during a rebuild

| Problem | Fix |
| --- | --- |
| `git clone` hangs / SSH timeout | Provider blocks outbound TCP 22. Configure GitHub SSH over `ssh.github.com:443` (section 4.1) or use HTTPS clone with a PAT |
| `git clone` permission denied | Add the server's public key to GitHub account/Deploy key (with write access) or use HTTPS |
| `kubectl` cannot connect | Use `sudo kubectl` or copy `/etc/kubernetes/admin.conf` to `/root/.kube/config`; scripts default to `/etc/kubernetes/admin.conf` |
| `scripts/import-images.sh` fails `containerd ctr binary (ctr) not found` | Run on a Kubernetes node with containerd installed, as root/sudo; `ctr` must be in PATH |
| `ErrImagePull` / `ImagePullBackOff` | Images not imported into that node's containerd. Re-run `sudo scripts/import-images.sh` (and `IMPORT_HOSTS` for other nodes) |
| Pods Pending after adding node-2 | Node lacks images, resources or has taints. Run `kubectl describe pod <pod>` and `kubectl top nodes` |
| Elasticsearch CrashLoopBackOff | Set `vm.max_map_count=262144` and restart Elasticsearch pod |
| Order API health fails Postgres/Redis | Wait for StatefulSet PVC binding and pod readiness; check `kubectl -n nexus get pods,pvc` and logs |
| Smoke test 404 / wrong page | Use the exact hostname with `.nip.io`; confirm `BASE_DOMAIN` matches `/root/nexus-runtime/runtime.env` |
| Grafana login fails | Use the **Grafana admin password** from `/root/nexus-runtime/credentials.txt`, not any old basic-auth password. Refresh/clear cookies |
| Tempo shows 404 at `/` | Expected — Tempo is API-only. Use Jaeger UI or Grafana Explore; check `http://tempo.<domain>/ready` returns 200 |
| Kibana has no dashboard | Check `observability/efk/kibana-nexus-dashboard.ndjson` was imported: `curl -X POST -H 'kbn-xsrf: true' -F file=@observability/efk/kibana-nexus-dashboard.ndjson 'http://kibana.<domain>/api/saved_objects/_import?overwrite=true'` |
| Node-2 `kubectl logs/exec` or pod-to-API calls fail | Tunnel/kubelet issue; check `nexus-ssh-tunnel` on node-1, `nexus-tunnel-net`, `kubelet` and `containerd` on node-2, and policy routing per node-join runbook |
| Traefik logs `service not found` | Duplicate ingress for same host; `kubectl -n observability get ingress` should show Grafana/Prometheus/Alertmanager from chart only plus Jaeger/Tempo/Kibana from `observability/ingress/ingress.yaml` |
| Disk filling up | Prune old backups (`RETENTION_DAYS`), old Elasticsearch indices, and unused containerd images (`crictl rmi --prune`) |

More detailed runbooks:

- [Node join / SSH tunnel](runbooks/node-join.md)
- [Node failure / recovery](runbooks/node-failure.md)
- [Observability recovery](runbooks/observability-recovery.md)
- [Application rollback](runbooks/application-rollback.md)
- [Backup and recovery](backup-recovery.md)

---

## 13. Expected timeline

| Phase | Approx. time |
| --- | --- |
| Provision server + firewall + DNS | 3–5 min |
| Install packages + Docker + Helm + Kubernetes (kubeadm) | 5–10 min |
| Clone repo + runtime env | 1–2 min |
| Build + import images (first build downloads base images/layers) | 5–15 min |
| Deploy app + restore PostgreSQL (optional) | 3–5 min |
| Deploy observability (Helm + pod startup + ES readiness) | 8–15 min |
| Verification + Kibana import/checks | 2–5 min |
| **Total** | **~15–30 min on a fresh prepared host** (longer on slow networks) |

Once rebuilt, open:

```text
http://nexus.<BASE_DOMAIN>          # Storefront
http://grafana.<BASE_DOMAIN>        # Grafana (admin password in /root/nexus-runtime/credentials.txt)
http://prometheus.<BASE_DOMAIN>     # Prometheus
http://alertmanager.<BASE_DOMAIN>   # Alertmanager
http://jaeger.<BASE_DOMAIN>         # Jaeger trace UI
http://tempo.<BASE_DOMAIN>/ready    # Tempo health (API-only)
http://kibana.<BASE_DOMAIN>         # Kibana logs dashboard
```
