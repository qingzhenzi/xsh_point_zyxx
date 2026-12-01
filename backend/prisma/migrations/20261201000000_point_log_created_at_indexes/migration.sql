-- PointLog：支撑“全部状态 + 按 createdAt 排序”的列表查询。
-- 生产大表建议先手工 CREATE INDEX CONCURRENTLY（同名），再执行 migrate deploy/db push，
-- 迁移里的 IF NOT EXISTS 会变成 no-op，避免启动时持锁建索引。
CREATE INDEX IF NOT EXISTS "point_log_org_id_created_at_id_idx" ON "point_log"("org_id", "created_at", "id");
CREATE INDEX IF NOT EXISTS "point_log_org_member_id_created_at_id_idx" ON "point_log"("org_member_id", "created_at", "id");
