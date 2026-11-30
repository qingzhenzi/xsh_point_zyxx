#!/usr/bin/env bash
# APISIX 一键初始化：仅移动端公网方案
#   /api/*  → backend:3000
#   /*      → frontend-mobile:80
# 用法：cd 部署目录 && bash apisix/setup.sh
# 可选 SSL：把证书放 apisix/certs/fullchain.pem + privkey.pem（Nginx 格式），重跑本脚本自动挂上
set -euo pipefail
cd "$(dirname "$0")/.."

# 从 config.yaml 读 admin key（与网关同一份，免两处维护）
KEY=$(awk '/name: admin/{f=1;next} f && /key:/{sub(/^ *key: */,""); print; exit}' apisix/config.yaml)
if [ -z "$KEY" ] || [ "$KEY" = "replace-me-with-random-hex" ]; then
  echo "✗ 先编辑 apisix/config.yaml 替换 admin key（openssl rand -hex 16）"; exit 1
fi

ADMIN=${ADMIN:-http://127.0.0.1:9180}
put() { curl -fsS -H "X-API-KEY: $KEY" -X PUT "$ADMIN/apisix/admin/$1" -d "$2" >/dev/null && echo "✓ $1"; }

put "upstreams/backend" '{"type":"roundrobin","nodes":{"backend:3000":1}}'
put "upstreams/mobile"  '{"type":"roundrobin","nodes":{"frontend-mobile:80":1}}'

# /api/* 优先于 /*（radixtree 按前缀长度自动优先，无需手动 priority）
# client-control：网关层先挡超大请求体（应用层还有逐接口上限作为兜底）
put "routes/api" '{"uri":"/api/*","upstream_id":"backend","plugins":{"client-control":{"max_body_size":8388608}}}'
put "routes/web" '{"uri":"/*","upstream_id":"mobile"}'

# 可选：HTTPS 证书（snis 与你的域名一致，需要改请同时改下面两处）
DOMAIN=${DOMAIN:-edu.example.com}
if [ -f "apisix/certs/fullchain.pem" ] && [ -f "apisix/certs/privkey.pem" ]; then
  put "ssls/site" "$(jq -n --rawfile c apisix/certs/fullchain.pem --rawfile k apisix/certs/privkey.pem \
    --arg d "$DOMAIN" '{cert:$c,key:$k,snis:[$d]}')"
  echo "✓ HTTPS 证书已挂载（$DOMAIN）"
else
  echo "ℹ 未找到 apisix/certs/{fullchain,privkey}.pem，跳过 HTTPS（当前仅 HTTP）"
fi

echo "完成。验证：curl -s http://127.0.0.1/api/system/cfg"
