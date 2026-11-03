-- ============================================================
-- 远程阶段：在生产 Postgres 容器内，把 public 数据克隆到 scratch schema 并脱敏。
--
-- 安全设计：本文件通过 SSH 管道喂给远程容器，**不改生产表一个字节**。
--   1) scratch schema 用 LIKE ... INCLUDING ALL 建空表（复制索引/默认值，不复制数据）
--   2) INSERT ... SELECT 把生产数据复制进 scratch（这一步在事务里，可回滚）
--   3) 只在 scratch 上抹 PII
--   4) 后续 \copy 只导 scratch
--   5) 最后 DROP scratch（由调用方保证，即使忘了也不影响生产表）
--
-- 脱敏策略（确定性哈希，多次克隆结果一致，便于断言稳定）：
--   user.name        → 用户_<md5(id)前6位>（真实姓名不落本地）
--   user.email       → user_<md5(id)前8位>@local.test
--   user.phone       → NULL
--   user.password_hash→ 占位符（本地种子脚本会重新注入已知口令）
--   user.token_version→ 0（让旧生产会话在本地全部失效）
--   org_member.name  → 成员_<md5(id)前6位>；email/phone/gender/description 一并抹掉
--   audit_actor      → 姓名占位 + IP/UA/浏览器/OS/设备/clientId/来源 全 NULL（保留 actorKey 结构）
--   audit_log        → operator_name 占位；detail 里嵌的邮箱替换成占位符
--   mail_job         → 收件人/主题/正文/HTML/附件/错误信息 全部抹掉
--   mail_target      → 邮箱与标签抹掉
--   alert.content    → 里面嵌的邮箱替换成占位符
--   org.public_access_code / public_access_hint → NULL（真实口令不落本地）
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

DROP SCHEMA IF EXISTS clone_scratch CASCADE;
CREATE SCHEMA clone_scratch;

-- 复制结构（含索引/默认值/identity），不复制数据。
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    EXECUTE format('CREATE TABLE clone_scratch.%I (LIKE public.%I INCLUDING ALL)', t, t);
    EXECUTE format('INSERT INTO clone_scratch.%I SELECT * FROM public.%I', t, t);
  END LOOP;
END $$;

-- ===== 脱敏（只作用于 scratch）=====
-- 注意：audit_actor / mail_job 里有几个字段没写 @map，真实列名是驼峰
-- （actorKey / userId / userAgent / clientId，"to"），SQL 里必须加双引号按原样写。
UPDATE clone_scratch."user" SET
  name          = '用户_' || substr(md5(id), 1, 6),
  description   = NULL,
  email         = 'user_' || substr(md5(id), 1, 8) || '@local.test',
  phone         = NULL,
  password_hash = '__LOCAL_BCRYPT_HASH__',
  token_version = 0;

UPDATE clone_scratch.org_member SET
  name   = '成员_' || substr(md5(id), 1, 6),
  description = NULL,
  gender = NULL,
  email = CASE WHEN email IS NULL THEN NULL ELSE 'member_' || substr(md5(id), 1, 8) || '@local.test' END,
  phone = NULL;

UPDATE clone_scratch.audit_actor SET
  name        = '审计_' || substr(md5(id), 1, 6),
  ip          = NULL,
  "userAgent" = NULL,
  browser     = NULL,
  os          = NULL,
  device      = NULL,
  "clientId"  = NULL,
  referer     = NULL;

-- audit_log：detail 是 JSON，里面可能嵌了邮箱；操作人姓名也换掉
UPDATE clone_scratch.audit_log SET
  operator_name = '操作_' || substr(md5(id), 1, 6),
  detail = regexp_replace(
    COALESCE(detail::text, ''),
    '([A-Za-z0-9._%+-]+)@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',
    'redacted@local.test',
    'g'
  )::jsonb
WHERE detail IS NOT NULL;

UPDATE clone_scratch.mail_job SET
  "to"            = 'redacted@local.test',
  subject         = '[本地测试] ' || kind,
  text            = '[正文已脱敏]',
  html            = NULL,
  attachment_name = NULL,
  attachment_b64  = NULL,
  last_error      = NULL;

UPDATE clone_scratch.mail_target SET
  email = 'redacted@local.test',
  label = 'redacted';

UPDATE clone_scratch.alert SET
  content = regexp_replace(
    content,
    '([A-Za-z0-9._%+-]+)@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',
    'redacted@local.test',
    'g'
  )
WHERE content ~ '@';

UPDATE clone_scratch.org SET
  public_access_code = NULL,
  public_access_hint = NULL;

COMMIT;
