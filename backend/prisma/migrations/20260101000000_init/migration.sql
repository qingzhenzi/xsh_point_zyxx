-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "mail_target" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "org_id" TEXT,
    "email" TEXT NOT NULL,
    "label" TEXT,
    "categories" TEXT NOT NULL DEFAULT '*',
    "report_mode" TEXT NOT NULL DEFAULT 'digest',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "config" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cfg" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cfg_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert" (
    "id" TEXT NOT NULL,
    "org_id" TEXT,
    "content" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "is_popup" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_read" (
    "id" TEXT NOT NULL,
    "alert_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_read_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_attachment" (
    "id" TEXT NOT NULL,
    "alert_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "password_hash" TEXT NOT NULL,
    "prems" TEXT NOT NULL DEFAULT 'user',
    "permissions" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notify_pref" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "pointChange" TEXT NOT NULL DEFAULT '1',
    "schedule" TEXT NOT NULL DEFAULT '1',
    "reviewPending" TEXT NOT NULL DEFAULT '1',
    "reviewResult" TEXT NOT NULL DEFAULT '1',
    "notice" TEXT NOT NULL DEFAULT '1',
    "clockProxy" TEXT NOT NULL DEFAULT '1',
    "quiet_start" TEXT,
    "quiet_end" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notify_pref_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_job" (
    "id" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "html" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'generic',
    "orgId" TEXT,
    "userId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attachment_name" TEXT,
    "attachment_b64" TEXT,
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "owner_user_id" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "public_stats" BOOLEAN NOT NULL DEFAULT false,
    "altcha_strength" INTEGER,
    "public_verify_ttl_min" INTEGER,
    "public_access_code" TEXT,
    "public_access_hint" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_member" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "gender" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "permissions" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_user" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "permissions" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_template" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "work_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_preset" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "group_preset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_member" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "org_member_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "work_template_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "group_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_template" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "point" DOUBLE PRECISION NOT NULL,
    "min_point" DOUBLE PRECISION,
    "max_point" DOUBLE PRECISION,
    "description" TEXT,
    "work_template_id" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "org_member_id" TEXT NOT NULL,
    "point" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_log" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "org_member_id" TEXT NOT NULL,
    "point" DOUBLE PRECISION NOT NULL,
    "note" TEXT,
    "log_date" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "snapshot" JSONB,
    "point_template_id" TEXT,
    "time_slot_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_log_event" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "log_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT,
    "operator_user_id" TEXT,
    "operator_member_id" TEXT,
    "operator_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "point_log_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_log_attachment" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "point_log_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_log_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "time_slot" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "start_time" TEXT,
    "end_time" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "time_slot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_request" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "org_member_id" TEXT NOT NULL,
    "submitter_user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "point_template_id" TEXT,
    "point" DOUBLE PRECISION NOT NULL,
    "content" TEXT,
    "log_date" TIMESTAMP(3),
    "review_content" TEXT,
    "issued_point" DOUBLE PRECISION,
    "point_log_id" TEXT,
    "reviewer_org_member_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_request_attachment" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_request_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "title" TEXT NOT NULL,
    "content" TEXT,
    "time_slot_id" TEXT,
    "org_member_id" TEXT,
    "batch_id" TEXT,
    "work_template_id" TEXT,
    "point_template_id" TEXT,
    "fail_point_template_id" TEXT,
    "expire_time" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_proxy_submitter" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "org_member_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_proxy_submitter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_slot" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "time_slot_id" TEXT NOT NULL,
    "reward_issued_at" TIMESTAMP(3),
    "punish_issued_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_slot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_task_slot" (
    "id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "time_slot_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scheduled_task_slot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_task_target" (
    "id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "org_member_id" TEXT,
    "group_id" TEXT,
    "work_template_id" TEXT,
    "point_template_id" TEXT,
    "fail_point_template_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scheduled_task_target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_event" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'create',
    "title" TEXT NOT NULL,
    "content" TEXT,
    "time_slot_id" TEXT,
    "org_member_id" TEXT,
    "work_template_id" TEXT,
    "point_template_id" TEXT,
    "fail_point_template_id" TEXT,
    "expire_time" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "status_note" TEXT,
    "snapshot" JSONB,
    "slots" JSONB,
    "operator_user_id" TEXT,
    "operatorName" TEXT,
    "schedule_slot_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_change_request" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "schedule_slot_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_change_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_change_event" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "schedule_slot_id" TEXT,
    "put_active" TEXT NOT NULL,
    "get_active" TEXT,
    "title" TEXT,
    "content" TEXT,
    "review_content" TEXT,
    "point" DOUBLE PRECISION,
    "issued_point" DOUBLE PRECISION,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "submitter_user_id" TEXT,
    "submitterName" TEXT,
    "reviewer_user_id" TEXT,
    "reviewerName" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_change_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_change_event_attachment" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_change_event_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachment_staging" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "hash" TEXT,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachment_staging_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_task" (
    "id" TEXT NOT NULL,
    "org_id" TEXT,
    "name" TEXT NOT NULL,
    "trigger_type" TEXT NOT NULL,
    "run_time" TEXT,
    "weekday" INTEGER,
    "day_of_month" INTEGER,
    "month" INTEGER,
    "once_at" TIMESTAMP(3),
    "action_type" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_user_id" TEXT,
    "target_group_id" TEXT,
    "title" TEXT,
    "content" TEXT,
    "time_slot_id" TEXT,
    "work_template_id" TEXT,
    "point_template_id" TEXT,
    "fail_point_template_id" TEXT,
    "point" DOUBLE PRECISION,
    "expire_hours" INTEGER,
    "proxy_member_ids" TEXT[],
    "backup_scope" TEXT,
    "backup_format" TEXT,
    "backup_org_id" TEXT,
    "backup_dataset" TEXT,
    "backup_target_scope" TEXT,
    "next_run_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_task_run" (
    "id" TEXT NOT NULL,
    "org_id" TEXT,
    "task_id" TEXT NOT NULL,
    "scheduled_at" TIMESTAMP(3) NOT NULL,
    "executed_at" TIMESTAMP(3) NOT NULL,
    "result" TEXT NOT NULL,
    "detail" JSONB,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_task_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" TEXT NOT NULL,
    "org_id" TEXT,
    "scope" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "target_label" TEXT,
    "operator_type" TEXT NOT NULL,
    "operator_user_id" TEXT,
    "operator_name" TEXT,
    "operator_actor_id" TEXT,
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_actor" (
    "id" TEXT NOT NULL,
    "actorKey" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "browser" TEXT,
    "os" TEXT,
    "device" TEXT,
    "clientId" TEXT,
    "referer" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "audit_actor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_counter" (
    "key" TEXT NOT NULL,
    "window" BIGINT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rate_counter_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "attendance_setting" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "workdays" TEXT NOT NULL DEFAULT '1,2,3,4,5',
    "workStart" TEXT NOT NULL DEFAULT '08:00',
    "workEnd" TEXT NOT NULL DEFAULT '17:00',
    "late_after_min" INTEGER NOT NULL DEFAULT 10,
    "early_leave_min" INTEGER NOT NULL DEFAULT 10,
    "retro_days" INTEGER NOT NULL DEFAULT 1,
    "use_time_slots" BOOLEAN NOT NULL DEFAULT false,
    "slot_ids" TEXT,
    "require_note" BOOLEAN NOT NULL DEFAULT true,
    "out_template_id" TEXT,
    "out_questioned_template_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_setting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_record" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "org_member_id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "slot_key" TEXT NOT NULL DEFAULT '-',
    "time_slot_id" TEXT,
    "slot_name" TEXT,
    "clock_in_at" TIMESTAMP(3),
    "clock_in_by_member_id" TEXT,
    "clock_out_at" TIMESTAMP(3),
    "clock_out_by_member_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'normal',
    "review_status" TEXT NOT NULL DEFAULT 'pending',
    "review_target" TEXT,
    "review_note" TEXT,
    "reviewed_by_member_id" TEXT,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "point_log_id" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archive_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_event" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT,
    "issued_point" DOUBLE PRECISION,
    "point_log_id" TEXT,
    "operator_user_id" TEXT,
    "operator_member_id" TEXT,
    "operator_name" TEXT,
    "proxy" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_event_attachment" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_event_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mail_target_org_id_idx" ON "mail_target"("org_id");

-- CreateIndex
CREATE INDEX "mail_target_scope_idx" ON "mail_target"("scope");

-- CreateIndex
CREATE UNIQUE INDEX "config_key_key" ON "config"("key");

-- CreateIndex
CREATE UNIQUE INDEX "cfg_key_key" ON "cfg"("key");

-- CreateIndex
CREATE INDEX "alert_read_user_id_idx" ON "alert_read"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "alert_read_alert_id_user_id_key" ON "alert_read"("alert_id", "user_id");

-- CreateIndex
CREATE INDEX "alert_attachment_alert_id_idx" ON "alert_attachment"("alert_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "notify_pref_user_id_key" ON "notify_pref"("user_id");

-- CreateIndex
CREATE INDEX "mail_job_status_next_attempt_at_idx" ON "mail_job"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "mail_job_kind_idx" ON "mail_job"("kind");

-- CreateIndex
CREATE UNIQUE INDEX "org_member_org_id_user_id_key" ON "org_member"("org_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "org_user_org_id_user_id_key" ON "org_user"("org_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "group_member_org_member_id_group_id_work_template_id_key" ON "group_member"("org_member_id", "group_id", "work_template_id");

-- CreateIndex
CREATE UNIQUE INDEX "point_org_member_id_key" ON "point"("org_member_id");

-- CreateIndex
CREATE INDEX "point_log_org_id_active_created_at_idx" ON "point_log"("org_id", "active", "created_at");

-- CreateIndex
CREATE INDEX "point_log_org_member_id_active_created_at_idx" ON "point_log"("org_member_id", "active", "created_at");

-- CreateIndex
CREATE INDEX "point_log_event_log_id_idx" ON "point_log_event"("log_id");

-- CreateIndex
CREATE INDEX "point_log_event_org_id_created_at_idx" ON "point_log_event"("org_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "point_request_point_log_id_key" ON "point_request"("point_log_id");

-- CreateIndex
CREATE INDEX "point_request_org_id_status_idx" ON "point_request"("org_id", "status");

-- CreateIndex
CREATE INDEX "point_request_org_member_id_created_at_idx" ON "point_request"("org_member_id", "created_at");

-- CreateIndex
CREATE INDEX "point_request_submitter_user_id_created_at_idx" ON "point_request"("submitter_user_id", "created_at");

-- CreateIndex
CREATE INDEX "point_request_attachment_request_id_idx" ON "point_request_attachment"("request_id");

-- CreateIndex
CREATE INDEX "schedule_org_id_status_idx" ON "schedule"("org_id", "status");

-- CreateIndex
CREATE INDEX "schedule_org_member_id_idx" ON "schedule"("org_member_id");

-- CreateIndex
CREATE INDEX "schedule_batch_id_idx" ON "schedule"("batch_id");

-- CreateIndex
CREATE INDEX "schedule_proxy_submitter_org_member_id_idx" ON "schedule_proxy_submitter"("org_member_id");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_proxy_submitter_schedule_id_org_member_id_key" ON "schedule_proxy_submitter"("schedule_id", "org_member_id");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_slot_schedule_id_time_slot_id_key" ON "schedule_slot"("schedule_id", "time_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "scheduled_task_slot_task_id_time_slot_id_key" ON "scheduled_task_slot"("task_id", "time_slot_id");

-- CreateIndex
CREATE INDEX "scheduled_task_target_task_id_idx" ON "scheduled_task_target"("task_id");

-- CreateIndex
CREATE INDEX "schedule_event_schedule_id_idx" ON "schedule_event"("schedule_id");

-- CreateIndex
CREATE INDEX "schedule_change_request_schedule_id_idx" ON "schedule_change_request"("schedule_id");

-- CreateIndex
CREATE INDEX "schedule_change_request_org_id_status_idx" ON "schedule_change_request"("org_id", "status");

-- CreateIndex
CREATE INDEX "schedule_change_request_schedule_slot_id_idx" ON "schedule_change_request"("schedule_slot_id");

-- CreateIndex
CREATE INDEX "schedule_change_event_request_id_idx" ON "schedule_change_event"("request_id");

-- CreateIndex
CREATE INDEX "attachment_staging_org_id_user_id_idx" ON "attachment_staging"("org_id", "user_id");

-- CreateIndex
CREATE INDEX "attachment_staging_org_id_user_id_hash_idx" ON "attachment_staging"("org_id", "user_id", "hash");

-- CreateIndex
CREATE INDEX "attachment_staging_created_at_idx" ON "attachment_staging"("created_at");

-- CreateIndex
CREATE INDEX "scheduled_task_next_run_at_idx" ON "scheduled_task"("next_run_at");

-- CreateIndex
CREATE INDEX "scheduled_task_org_id_idx" ON "scheduled_task"("org_id");

-- CreateIndex
CREATE INDEX "scheduled_task_run_task_id_idx" ON "scheduled_task_run"("task_id");

-- CreateIndex
CREATE INDEX "audit_log_org_id_created_at_idx" ON "audit_log"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_log_scope_created_at_idx" ON "audit_log"("scope", "created_at");

-- CreateIndex
CREATE INDEX "audit_log_operator_user_id_idx" ON "audit_log"("operator_user_id");

-- CreateIndex
CREATE INDEX "audit_log_operator_actor_id_idx" ON "audit_log"("operator_actor_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_actor_actorKey_key" ON "audit_actor"("actorKey");

-- CreateIndex
CREATE INDEX "audit_actor_userId_idx" ON "audit_actor"("userId");

-- CreateIndex
CREATE INDEX "audit_actor_ip_idx" ON "audit_actor"("ip");

-- CreateIndex
CREATE INDEX "rate_counter_updated_at_idx" ON "rate_counter"("updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_setting_org_id_key" ON "attendance_setting"("org_id");

-- CreateIndex
CREATE INDEX "attendance_record_org_member_id_date_slot_key_idx" ON "attendance_record"("org_member_id", "date", "slot_key");

-- CreateIndex
CREATE INDEX "attendance_record_org_id_date_idx" ON "attendance_record"("org_id", "date");

-- CreateIndex
CREATE INDEX "attendance_record_org_member_id_date_idx" ON "attendance_record"("org_member_id", "date");

-- CreateIndex
CREATE INDEX "attendance_record_org_id_review_status_idx" ON "attendance_record"("org_id", "review_status");

-- CreateIndex
CREATE INDEX "attendance_event_record_id_idx" ON "attendance_event"("record_id");

-- CreateIndex
CREATE INDEX "attendance_event_org_id_created_at_idx" ON "attendance_event"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "attendance_event_attachment_event_id_idx" ON "attendance_event_attachment"("event_id");

-- AddForeignKey
ALTER TABLE "mail_target" ADD CONSTRAINT "mail_target_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert" ADD CONSTRAINT "alert_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_read" ADD CONSTRAINT "alert_read_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "alert"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_read" ADD CONSTRAINT "alert_read_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_attachment" ADD CONSTRAINT "alert_attachment_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "alert"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notify_pref" ADD CONSTRAINT "notify_pref_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org" ADD CONSTRAINT "org_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_member" ADD CONSTRAINT "org_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_member" ADD CONSTRAINT "org_member_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_user" ADD CONSTRAINT "org_user_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_user" ADD CONSTRAINT "org_user_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_template" ADD CONSTRAINT "work_template_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_preset" ADD CONSTRAINT "group_preset_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_member" ADD CONSTRAINT "group_member_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_member" ADD CONSTRAINT "group_member_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_member" ADD CONSTRAINT "group_member_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "group_preset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_member" ADD CONSTRAINT "group_member_work_template_id_fkey" FOREIGN KEY ("work_template_id") REFERENCES "work_template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_template" ADD CONSTRAINT "point_template_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_template" ADD CONSTRAINT "point_template_work_template_id_fkey" FOREIGN KEY ("work_template_id") REFERENCES "work_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point" ADD CONSTRAINT "point_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point" ADD CONSTRAINT "point_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log" ADD CONSTRAINT "point_log_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log" ADD CONSTRAINT "point_log_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log" ADD CONSTRAINT "point_log_point_template_id_fkey" FOREIGN KEY ("point_template_id") REFERENCES "point_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log" ADD CONSTRAINT "point_log_time_slot_id_fkey" FOREIGN KEY ("time_slot_id") REFERENCES "time_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log_event" ADD CONSTRAINT "point_log_event_log_id_fkey" FOREIGN KEY ("log_id") REFERENCES "point_log"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log_event" ADD CONSTRAINT "point_log_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log_attachment" ADD CONSTRAINT "point_log_attachment_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_log_attachment" ADD CONSTRAINT "point_log_attachment_point_log_id_fkey" FOREIGN KEY ("point_log_id") REFERENCES "point_log"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_slot" ADD CONSTRAINT "time_slot_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request" ADD CONSTRAINT "point_request_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request" ADD CONSTRAINT "point_request_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request" ADD CONSTRAINT "point_request_submitter_user_id_fkey" FOREIGN KEY ("submitter_user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request" ADD CONSTRAINT "point_request_point_template_id_fkey" FOREIGN KEY ("point_template_id") REFERENCES "point_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request" ADD CONSTRAINT "point_request_point_log_id_fkey" FOREIGN KEY ("point_log_id") REFERENCES "point_log"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request" ADD CONSTRAINT "point_request_reviewer_org_member_id_fkey" FOREIGN KEY ("reviewer_org_member_id") REFERENCES "org_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_request_attachment" ADD CONSTRAINT "point_request_attachment_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "point_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule" ADD CONSTRAINT "schedule_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule" ADD CONSTRAINT "schedule_time_slot_id_fkey" FOREIGN KEY ("time_slot_id") REFERENCES "time_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule" ADD CONSTRAINT "schedule_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule" ADD CONSTRAINT "schedule_work_template_id_fkey" FOREIGN KEY ("work_template_id") REFERENCES "work_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule" ADD CONSTRAINT "schedule_point_template_id_fkey" FOREIGN KEY ("point_template_id") REFERENCES "point_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule" ADD CONSTRAINT "schedule_fail_point_template_id_fkey" FOREIGN KEY ("fail_point_template_id") REFERENCES "point_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_proxy_submitter" ADD CONSTRAINT "schedule_proxy_submitter_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_proxy_submitter" ADD CONSTRAINT "schedule_proxy_submitter_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_slot" ADD CONSTRAINT "schedule_slot_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_slot" ADD CONSTRAINT "schedule_slot_time_slot_id_fkey" FOREIGN KEY ("time_slot_id") REFERENCES "time_slot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task_slot" ADD CONSTRAINT "scheduled_task_slot_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "scheduled_task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task_slot" ADD CONSTRAINT "scheduled_task_slot_time_slot_id_fkey" FOREIGN KEY ("time_slot_id") REFERENCES "time_slot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task_target" ADD CONSTRAINT "scheduled_task_target_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "scheduled_task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task_target" ADD CONSTRAINT "scheduled_task_target_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task_target" ADD CONSTRAINT "scheduled_task_target_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "group_preset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_event" ADD CONSTRAINT "schedule_event_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_event" ADD CONSTRAINT "schedule_event_schedule_slot_id_fkey" FOREIGN KEY ("schedule_slot_id") REFERENCES "schedule_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_change_request" ADD CONSTRAINT "schedule_change_request_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_change_request" ADD CONSTRAINT "schedule_change_request_schedule_slot_id_fkey" FOREIGN KEY ("schedule_slot_id") REFERENCES "schedule_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_change_event" ADD CONSTRAINT "schedule_change_event_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "schedule_change_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_change_event" ADD CONSTRAINT "schedule_change_event_schedule_slot_id_fkey" FOREIGN KEY ("schedule_slot_id") REFERENCES "schedule_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_change_event_attachment" ADD CONSTRAINT "schedule_change_event_attachment_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "schedule_change_event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_target_group_id_fkey" FOREIGN KEY ("target_group_id") REFERENCES "group_preset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_time_slot_id_fkey" FOREIGN KEY ("time_slot_id") REFERENCES "time_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_work_template_id_fkey" FOREIGN KEY ("work_template_id") REFERENCES "work_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_point_template_id_fkey" FOREIGN KEY ("point_template_id") REFERENCES "point_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_fail_point_template_id_fkey" FOREIGN KEY ("fail_point_template_id") REFERENCES "point_template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_task_run" ADD CONSTRAINT "scheduled_task_run_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "scheduled_task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_operator_actor_id_fkey" FOREIGN KEY ("operator_actor_id") REFERENCES "audit_actor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_setting" ADD CONSTRAINT "attendance_setting_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_org_member_id_fkey" FOREIGN KEY ("org_member_id") REFERENCES "org_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_clock_in_by_member_id_fkey" FOREIGN KEY ("clock_in_by_member_id") REFERENCES "org_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_clock_out_by_member_id_fkey" FOREIGN KEY ("clock_out_by_member_id") REFERENCES "org_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_time_slot_id_fkey" FOREIGN KEY ("time_slot_id") REFERENCES "time_slot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_point_log_id_fkey" FOREIGN KEY ("point_log_id") REFERENCES "point_log"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_event" ADD CONSTRAINT "attendance_event_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "attendance_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_event" ADD CONSTRAINT "attendance_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_event" ADD CONSTRAINT "attendance_event_point_log_id_fkey" FOREIGN KEY ("point_log_id") REFERENCES "point_log"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_event" ADD CONSTRAINT "attendance_event_operator_user_id_fkey" FOREIGN KEY ("operator_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_event" ADD CONSTRAINT "attendance_event_operator_member_id_fkey" FOREIGN KEY ("operator_member_id") REFERENCES "org_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_event_attachment" ADD CONSTRAINT "attendance_event_attachment_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "attendance_event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

