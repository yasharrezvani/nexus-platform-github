# CI/CD

## Pipeline overview

[`.gitlab-ci.yml`](../.gitlab-ci.yml) is designed for a **self-hosted GitLab Runner on node-1** using the `shell` executor and tag `nexus-local`. All building, importing and deploying happens locally on the cluster node. No GitLab Container Registry and no Docker-in-Docker are used.

```text
validate:helm
   │
test:order-api ─┐
test:notification-worker ─┤
test:frontend ─┤
test:inventory-api ─┘
   │
build:images (local Docker build + containerd import; default branch and tags)
   │
deploy:production (manual)  deploy:observability (manual)
```

### Validate

- `validate:helm` uses the local `helm` binary.
- Runs `helm lint` with default and production values.
- Runs `helm template` and asserts that Deployments and NetworkPolicies render.

### Test

Tests run in local Docker containers on node-1 with host networking; no external services are required.

- `order-api`: `npm ci`, `npm test` (Vitest), `npm run build`.
- `notification-worker`: `npm ci`, `npm run build`.
- `frontend`: `npm ci`, `npm run typecheck`, `npm run build`; `dist/` kept as artifact 3 days.
- `inventory-api`: `dotnet restore` and `dotnet build -c Release` in the .NET 8 SDK container.

### Build

- Runs only on the default branch and tags.
- Calls `scripts/build-images.sh` with `TAG=$CI_COMMIT_SHORT_SHA`, building:
  - `nexus/frontend:<tag>`
  - `nexus/order-api:<tag>`
  - `nexus/inventory-api:<tag>`
  - `nexus/notification-worker:<tag>`
- Calls `scripts/import-images.sh` to import the images into the local containerd namespace `k8s.io`.
- Optionally set CI variable `IMPORT_HOSTS` (for example `root@node-2` or the node-2 SSH alias) so the same images are imported on node-2 over SSH.
- Nothing is pushed to a remote registry.

### Deploy

- `deploy:production` is manual and depends on `build:images`. It runs `scripts/deploy-app.sh` with `TAG=$CI_COMMIT_SHORT_SHA` and `REPLICAS` (default `2`). The script runs `helm upgrade --install --wait` and waits for the application rollouts.
- `deploy:observability` is manual and runs `scripts/deploy-observability.sh` on node-1. It uses the runtime credentials in `/root/nexus-runtime/credentials.txt`.
- Both jobs share `resource_group: nexus-deploy` so they do not run at the same time.

### CI/CD variables

Because the runner runs directly on node-1, `KUBE_CONFIG` and registry credentials are **not required**.

| Variable | Default | Purpose |
| --- | --- | --- |
| `IMPORT_HOSTS` | empty | Optional space-separated SSH targets for node-2 image import |
| `REPLICAS` | `2` | Replicas per stateless service during local deployment |

`BASE_DOMAIN` and `PUBLIC_IP` are read by the scripts from `/root/nexus-runtime/runtime.env`.

## Runner host prerequisites

The local runner needs:

- `docker`, `ctr` (containerd), `kubectl`, `helm`, `bash`, `curl`, `jq`, `openssl`, `git`
- permission to use the host Docker daemon
- permission to access containerd (as root or with sudo) for `scripts/import-images.sh`
- read/write access to `/root/nexus-runtime` for deployment and observability credentials
- access to `/etc/kubernetes/admin.conf` (or a `KUBECONFIG` readable by the runner user)
- outbound internet access for Docker Hub / MCR base images, Helm charts and GitHub

The simplest lab setup is to run the GitLab Runner service as `root` on the dedicated node. A non-root runner can work if it is added to the `docker` group and has passwordless sudo for the import/deploy scripts.

### Register the local runner

1. Create the GitLab project and enable a project runner in **Settings → CI/CD → Runners**.
2. Install GitLab Runner on node-1, for example on Ubuntu:

```bash
curl -L "https://packages.gitlab.com/install/repositories/runner/gitlab-runner/script.deb.sh" | sudo bash
sudo apt-get install -y gitlab-runner
```

3. Register the runner using the project runner authentication token (never commit it):

```bash
sudo gitlab-runner register \
  --url https://gitlab.com \
  --token <GITLAB_RUNNER_AUTHENTICATION_TOKEN> \
  --executor shell \
  --description "node-1-local" \
  --tag-list "nexus-local"
```

4. Ensure the runner service user can access Docker/containerd and the runtime directory. For a lab node, running the service as `root` avoids permission issues; otherwise grant the runner user Docker access and passwordless sudo for the scripts.
5. Confirm the runner appears online in **Settings → CI/CD → Runners** with the tag `nexus-local`.
6. Push a branch/MR and open **Build → Pipelines** in GitLab.

Until a GitLab project and runner are registered, the pipeline cannot execute, but the same commands can always be run manually on node-1.

## Local validation performed

Because no GitLab project, runner or token exists in this environment, the pipeline was validated locally instead of executed in GitLab:

- `helm lint` and `helm template` run against the chart with default and production values.
- `npm test` / builds and `dotnet publish` (inside Docker build) run locally.
- Image builds run locally and images were imported into containerd for live deployment.
- YAML syntax of `.gitlab-ci.yml` checked with `python3 -c 'import yaml; yaml.safe_load(open(".gitlab-ci.yml"))'`.

## Release and rollback

1. Merge to the default branch after tests pass.
2. Pipeline builds immutable `<short-sha>` images locally and imports them into containerd.
3. Trigger `deploy:production` manually.
4. Verify with `scripts/health-check.sh` and `BASE_URL=http://nexus.<BASE_DOMAIN> tests/smoke.sh`.
5. Rollback: `helm -n nexus rollback nexus-platform <revision>` (see the rollback runbook), or re-run the pipeline for the previous commit and deploy its imported tag.

## Optional hardening

- Add Trivy image scanning in the local `build:images` job.
- Add a protected-branch rule and manual approval for `deploy:production`.
- Keep runner authentication tokens in GitLab CI/CD settings or a secret manager, never in Git.
