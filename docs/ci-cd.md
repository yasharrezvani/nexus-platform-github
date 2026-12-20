# CI/CD

## Pipeline overview

[`.gitlab-ci.yml`](../.gitlab-ci.yml) implements:

```text
validate:helm
   │
test:order-api ─┐
test:notification-worker ─┤
test:frontend ─┤
test:inventory-api ─┘
   │
build:images (Docker-in-Docker, only default branch and tags)
   │
deploy:staging (manual)  deploy:production (manual)  deploy:observability (manual)
```

### Validate

- `helm lint` with default and production values.
- `helm template` with a registry prefix and CI tag, asserting Deployments and NetworkPolicies render.

### Test

- `order-api`: `npm ci`, `npm test` (Vitest), `npm run build`.
- `notification-worker`: `npm ci`, `npm run build`.
- `frontend`: `npm ci`, `npm run typecheck`, `npm run build`; `dist/` kept as artifact 3 days.
- `inventory-api`: `dotnet restore` and `dotnet build -c Release`.

No real external services are needed for unit/build stages.

### Build

- Uses `docker:27.5.1-cli` with `docker:27.5.1-dind`, TLS enabled.
- Logs in to `$CI_REGISTRY` with job token credentials.
- Builds and pushes each component to `${CI_REGISTRY_IMAGE}/<component>:${CI_COMMIT_SHORT_SHA}`.
- On the default branch also tags/pushes `:latest`.
- Map to deployment: chart values use `global.imageRegistry` + short repository names, so `--set global.imageRegistry="${CI_REGISTRY_IMAGE}"` yields `${CI_REGISTRY_IMAGE}/frontend:<tag>` etc.

### Deploy

Manual jobs use `alpine/helm:3.16.4` with kubectl installed in `before_script`.

Required CI/CD variables (Settings → CI/CD → Variables):

| Variable | Type | Purpose |
| --- | --- | --- |
| `KUBE_CONFIG` | File | kubeconfig for the target cluster (use a dedicated deploy ServiceAccount with limited RBAC) |
| `STAGING_BASE_DOMAIN` | Variable | staging base domain |
| `PRODUCTION_BASE_DOMAIN` | Variable | production base domain |
| `IMAGE_PULL_SECRET` | Variable (optional) | name of a pre-created `kubernetes.io/dockerconfigjson` Secret in the namespace |
| `OBSERVABILITY_CREDENTIALS` | Variable (masked/protected, optional) | credentials file contents for the observability job |

Deploy steps create the namespace if absent and run `helm upgrade --install` with `--wait --timeout 10m`, then `kubectl rollout status` for all four Deployments. `deploy:staging` targets namespace `nexus-staging`; `deploy:production` targets `nexus`.

Observability is a separate manual job because it installs cluster-scoped CRDs and needs runtime dashboard credentials. On a self-managed runner, running `scripts/deploy-observability.sh` directly is equivalent.

## Local validation performed

Because no GitLab project, runner, or registry credentials exist in this environment, the pipeline was validated locally instead of executed:

- `helm lint` and `helm template` run against the chart with default and production values.
- `npm test` / builds and `dotnet publish` (inside Docker build) run locally.
- Image builds run locally and images were imported into K3s for live deployment.
- YAML syntax of `.gitlab-ci.yml` checked with `python3 -c 'import yaml; yaml.safe_load(open(".gitlab-ci.yml"))'`.

## Release and rollback

1. Merge to default branch after tests pass.
2. Pipeline builds immutable `<short-sha>` images.
3. Trigger `deploy:staging` manually; run `tests/smoke.sh` against staging.
4. Trigger `deploy:production` manually.
5. Rollback: `helm -n nexus rollback nexus-platform <revision>` (see runbook).

## Runner prerequisites

- GitLab Runner with Docker executor and privileged mode allowed (required by dind) for the build job.
- Network access from the deploy runner to the K3s API server (6443).
- Protected/masked variables scoped to protected branches.
- Optional: add container scanning (`docker scout`/Trivy) and SAST stages in a follow-up.
