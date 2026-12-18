#!/usr/bin/env bash
# Catálogo de demonstração do inventory (US-22, ADR-011). Idempotente.
# Usa `prisma db execute`, que não precisa de psql no host.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

POSTGRES_HOST="${POSTGRES_HOST:-localhost}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-tap}"

DEFAULT_INVENTORY_URL="postgresql://${POSTGRES_USER}:postgres@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}?schema=inventory"
DATABASE_URL_INVENTORY="${DATABASE_URL_INVENTORY:-$DEFAULT_INVENTORY_URL}"

echo "==> inventory: seed do catálogo demo"
(
  cd repos/inventory
  DATABASE_URL="$DATABASE_URL_INVENTORY" bunx prisma db execute --file prisma/seed/demo-catalog.sql
)
echo "==> seed aplicado"
