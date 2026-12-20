#!/usr/bin/env bash
# Convenience wrapper: runs the end-to-end smoke test.
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec "${ROOT_DIR}/tests/smoke.sh" "$@"
