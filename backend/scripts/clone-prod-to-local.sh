#!/usr/bin/env bash
# ============================================================
# 从生产库克隆一份**已脱敏**的本地测试库。
#
# 安全设计：生产凭据不离开服务器。
#   - scratch 建表、脱敏 SQL 全部在远程 Postgres 容器内执行
#   - pg_dump 只导 scratch schema，经 SSH 管道拉回本地
#   - 本地库 app_local 是唯一写入目标；脚本全程不连生产库、不落明文凭据
#   - 即使中途失败，生产表也一个字节未改（只碰 clone_scratch）
#
# 用法：
#   bash scripts/clone-prod-to-local.sh
#
# 环境变量（全部可选）：
#   LOCAL_DB_URL   本地库连接串，默认 app/app_password@127.0.0.1:5432/app_local
#   PG_CONTAINER   远程 Postgres 容器名，留空自动探测
#   KEEP_DUMP      =1 时保留中间 dump 文件，便于排查
# ============================================================
set -euo pipefail

SSH_HOST="${SSH_HOST:?请设置 SSH_HOST，例如 user@your-server}"
SSH_PORT="${SSH_PORT:-22}"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new)
# 生产库名。容器里的 POSTGRES_DB 环境变量是空的（1Panel 建库时没写），
# 所以不能靠 printenv 探测，必须显式给。
REMOTE_DB="${REMOTE_DB:-app}"

LOCAL_DB_URL="${LOCAL_DB_URL:-postgresql://app:app_password@127.0.0.1:5432/app_local}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(dirname "$SCRIPT_DIR")"
TMP_DIR="$(mktemp -d /tmp/xsh-clone.XXXXXX)"
KEEP_DUMP="${KEEP_DUMP:-0}"
trap '[ "$KEEP_DUMP" = "1" ] || rm -rf "$TMP_DIR"' EXIT

log() { printf '\033[1;36m[clone]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[clone:ERROR]\033[0m %s\n' "$*" >&2; exit 1; }

remote() { timeout 300 ssh "${SSH_OPTS[@]}" -p "$SSH_PORT" "$SSH_HOST" "$@"; }

# ------------------------------------------------------------
# 0. 连通性
# ------------------------------------------------------------
log "检查生产服务器连通性（${SSH_HOST}:${SSH_PORT}）…"
remote 'echo ok' >/dev/null 2>&1 || die "SSH 不可达。恢复连接后重跑本脚本即可。"
log "SSH 可达"

# ------------------------------------------------------------
# 1. 定位远程 Postgres 容器
# ------------------------------------------------------------
log "定位远程 Postgres 容器…"
PG_CONTAINER="${PG_CONTAINER:-$(remote 'docker ps --format "{{.Names}}" 2>/dev/null | grep -iE "postgres|pg" | head -1' || true)}"
[ -n "$PG_CONTAINER" ] || die "未找到远程 Postgres 容器；用 PG_CONTAINER=名字 指定"
log "容器：$PG_CONTAINER"

# psql 的 -U 必须在宿主机上就确定（容器 env 在 docker exec 里才生效，
# 写在 ssh 命令串里会被宿主机 shell 提前展开成空 → 变成 "-U -d"）。
REMOTE_USER="${REMOTE_USER:-$(remote "docker exec $PG_CONTAINER sh -c 'printenv POSTGRES_USER'" | tr -d '\r' || true)}"
[ -n "$REMOTE_USER" ] || REMOTE_USER="app"
log "远程角色：$REMOTE_USER"

REMOTE_VER="$(remote "docker exec $PG_CONTAINER psql -U $REMOTE_USER -d $REMOTE_DB -tAc 'SHOW server_version'" | tr -d '\r' || true)"
log "远程 PG 版本：${REMOTE_VER:-<未知>}"
LOCAL_VER=$(PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tAc 'SHOW server_version' 2>/dev/null | tr -d '\r' || true)
log "本地 PG 版本：${LOCAL_VER:-<未知>}"
case "$REMOTE_VER" in
  1[0-9].*) log "版本兼容性 OK（远程 ≥10，pg_dump 可导）" ;;
  *) log "⚠ 远程版本未知或过旧，pg_dump 可能不兼容，继续但请留意下方报错" ;;
esac

# ------------------------------------------------------------
# 1.5 生产快照（只读）：表结构签名 + 行数
#   用于两步校验：① 本地 prisma schema 是否与生产库一致（防导入列错位）
#                ② 导入后行数是否与生产一致（防静默丢数据）
# ------------------------------------------------------------
log "读取生产表结构/行数快照（只读）…"
remote "docker exec -i $PG_CONTAINER psql -U $REMOTE_USER -d $REMOTE_DB -tA" \
  > "$TMP_DIR/remote-cols.txt" <<'SQL' || die "读取生产表结构失败"
SELECT table_name || '|' || column_name || '|' || data_type || '|' || is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY 1;
SQL

remote "docker exec -i $PG_CONTAINER psql -U $REMOTE_USER -d $REMOTE_DB -tA" \
  > "$TMP_DIR/remote-counts.txt" <<'SQL' || die "读取生产行数失败"
SELECT format('SELECT %L || ''|'' || count(*) FROM public.%I', relname, relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY relname \gexec
SQL
log "快照完成：$(wc -l < "$TMP_DIR/remote-counts.txt" | tr -d ' ') 张表、生产共 $(awk -F'|' '{s+=$2} END {print s+0}' "$TMP_DIR/remote-counts.txt") 行"

# ------------------------------------------------------------
# 2. 远程：建 scratch schema + 脱敏（生产表零修改）
#    SQL 文件通过 stdin 管道送入容器，避免任何引号嵌套。
# ------------------------------------------------------------
log "远程建立脱敏副本（clone_scratch schema）…"
if ! remote "docker exec -i $PG_CONTAINER psql -U $REMOTE_USER -d $REMOTE_DB -v ON_ERROR_STOP=1 -f -" \
     < "$SCRIPT_DIR/local-db-clone-remote.sql" >/dev/null; then
  die "远程脱敏失败。生产表未被修改；请检查 SQL 与容器权限。"
fi
log "脱敏完成（仅 clone_scratch）"

# ------------------------------------------------------------
# 3. 远程 pg_dump scratch → 本地文件（管道，凭据不落本地）
# ------------------------------------------------------------
log "导出脱敏副本（pg_dump -n clone_scratch）…"
remote "docker exec $PG_CONTAINER pg_dump -U $REMOTE_USER -d $REMOTE_DB -n clone_scratch --data-only --no-owner --no-privileges --file=/tmp/clone.dump >/dev/null 2>&1 && docker cp $PG_CONTAINER:/tmp/clone.dump /tmp/clone.dump >/dev/null && cat /tmp/clone.dump && rm -f /tmp/clone.dump" \
  > "$TMP_DIR/clone.sql" || die "远程 pg_dump 失败"

DUMP_BYTES=$(wc -c < "$TMP_DIR/clone.sql")
grep -q '^COPY ' "$TMP_DIR/clone.sql" || die "dump 里没有 COPY 段，导出可能为空（$DUMP_BYTES 字节）"
log "dump 完成：$DUMP_BYTES 字节，$(grep -c '^COPY ' "$TMP_DIR/clone.sql") 张表"

# ------------------------------------------------------------
# 4. 本地：重建 schema + 导入脱敏数据 + 注入测试账号
# ------------------------------------------------------------
log "本地重建 schema（prisma db push --force-reset）…"
# ⚠ 用显式 --schema，不靠 DATABASE_URL 环境变量：backend/.env 里的 DATABASE_URL
#   指向生产隧道（127.0.0.1:15432）。prisma 一旦发现 .env + schema 文件就会读 .env，
#   忽略我们在命令行 export 的 DATABASE_URL —— 那样 --force-reset 会打到生产库。
#   显式 schema 指定后，连接串只能来自下面这条 env，不会被 .env 覆盖。
rm -f "$TMP_DIR/local-schema.prisma"
sed "s#url *= *env(\"DATABASE_URL\")#url = \"$LOCAL_DB_URL\"#" \
  "$BACKEND_DIR/prisma/schema.prisma" > "$TMP_DIR/local-schema.prisma"
grep -q "url = \"$LOCAL_DB_URL\"" "$TMP_DIR/local-schema.prisma" \
  || die "生成本地 schema 失败（未能替换 datasource url）"
(cd "$BACKEND_DIR" && env -u DATABASE_URL npx prisma db push \
    --schema "$TMP_DIR/local-schema.prisma" \
    --skip-generate --accept-data-loss --force-reset >/dev/null) \
  || die "本地 schema 重建失败"
log "schema 就绪；校验本地 schema 与生产库是否一致…"
LOCAL_DB_NAME=$(PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tAc 'SELECT current_database()' | tr -d '\r')
[ "$LOCAL_DB_NAME" = "app_local" ] || die "目标库不是 app_local（实际：$LOCAL_DB_NAME），中止"
log "目标库确认：$LOCAL_DB_NAME"

PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tA \
  > "$TMP_DIR/local-cols.txt" <<'SQL'
SELECT table_name || '|' || column_name || '|' || data_type || '|' || is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY 1;
SQL
# 生产库若落后/超前于代码里的 prisma schema，COPY 的列就对不上。
# 宁可在这里中止，也不要导入出半张表。
if ! diff -q "$TMP_DIR/remote-cols.txt" "$TMP_DIR/local-cols.txt" >/dev/null; then
  diff -u "$TMP_DIR/remote-cols.txt" "$TMP_DIR/local-cols.txt" | head -40 >&2 || true
  die "本地 prisma schema 与生产库结构不一致（见上方 diff），已中止（本地库刚被重置，无数据损失）"
fi
log "结构一致：$(wc -l < "$TMP_DIR/local-cols.txt" | tr -d ' ') 个字段"

# 本地也建一份 clone_scratch 承接导入：pg_dump 的 COPY 目标写死是 clone_scratch.xxx，
# 不建 schema 会直接 "relation does not exist"。
log "本地建立 clone_scratch 承接 schema…"
PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local \
  -v ON_ERROR_STOP=1 -q <<'SQL' || die "本地 clone_scratch 建立失败"
BEGIN;
DROP SCHEMA IF EXISTS clone_scratch CASCADE;
CREATE SCHEMA clone_scratch;
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    EXECUTE format('CREATE TABLE clone_scratch.%I (LIKE public.%I INCLUDING ALL)', t, t);
  END LOOP;
END $$;
COMMIT;
SQL

log "本地导入脱敏数据（进 clone_scratch）…"
PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local \
  -v ON_ERROR_STOP=1 -q -f "$TMP_DIR/clone.sql" || die "本地导入失败"

# pg_dump 导的是 clone_scratch，搬到 public 才能被应用读到。
# clone_scratch 表没有外键（LIKE 不复制 FK），按表名顺序搬进 public 必然先插子表；
# 用 session_replication_role=replica 临时关掉外键触发器（本地库账号是超管，允许）。
log "把数据从 clone_scratch 移到 public…"
cat > "$TMP_DIR/move.sql" <<'SQL'
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL session_replication_role = replica;
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'clone_scratch' LOOP
    EXECUTE format('DELETE FROM public.%I', t);
    EXECUTE format('INSERT INTO public.%I SELECT * FROM clone_scratch.%I', t, t);
  END LOOP;
END $$;
DROP SCHEMA clone_scratch CASCADE;
COMMIT;
SQL
PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local \
  -v ON_ERROR_STOP=1 -q -f "$TMP_DIR/move.sql" || die "数据搬迁失败"

# 逐表行数与生产快照比对：这是"数据真的全了"的硬证据。
PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tA \
  > "$TMP_DIR/local-counts.txt" <<'SQL'
SELECT format('SELECT %L || ''|'' || count(*) FROM public.%I', relname, relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY relname \gexec
SQL
if ! diff -q "$TMP_DIR/remote-counts.txt" "$TMP_DIR/local-counts.txt" >/dev/null; then
  diff -u "$TMP_DIR/remote-counts.txt" "$TMP_DIR/local-counts.txt" | head -40 >&2 || true
  KEEP_DUMP=1
  die "导入行数与生产不一致（见上方 diff）；为便于排查已保留中间文件：$TMP_DIR"
fi
log "行数校验通过：$(wc -l < "$TMP_DIR/local-counts.txt" | tr -d ' ') 张表、$(awk -F'|' '{s+=$2} END {print s+0}' "$TMP_DIR/local-counts.txt") 行与生产一致"

log "注入本地测试账号（admin@example.com / admin123）…"
npx tsx "$SCRIPT_DIR/local-db-seed.mjs" "$LOCAL_DB_URL"

# ------------------------------------------------------------
# 5. 清理远程 scratch
# ------------------------------------------------------------
log "清理远程 scratch schema…"
remote "docker exec -i $PG_CONTAINER psql -U $REMOTE_USER -d $REMOTE_DB -c 'DROP SCHEMA IF EXISTS clone_scratch CASCADE;'" >/dev/null 2>&1 \
  || log "（清理失败不影响本地库；可手动 DROP SCHEMA clone_scratch CASCADE）"

# ------------------------------------------------------------
# 6. 摘要
# ------------------------------------------------------------
TABLES=$(PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")
USERS=$(PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tAc 'SELECT count(*) FROM "user"')
MEMBERS=$(PGPASSWORD=app_password psql -h 127.0.0.1 -p 5432 -U app -d app_local -tAc 'SELECT count(*) FROM org_member' || echo '?')

log "完成。本地库：app_local"
log "  连接串：$LOCAL_DB_URL"
log "  表：$TABLES｜用户：$USERS｜组织成员：$MEMBERS"
log "  登录：admin@example.com / admin123"
log "  隐私：姓名/邮箱/手机号/密码/IP/UA/邮件正文已全部脱敏"
