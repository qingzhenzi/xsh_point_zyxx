import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { applyPointLogChange, PointLogChangeError } from "@/lib/point-log-change";

const itemSchema = z.object({
  id: z.string().min(1),
  /** 以下字段仅 action=restore/correct 时生效；不传 = 保持原值 */
  point: z.number().optional(),
  pointTemplateId: z.string().optional(),
  timeSlotId: z.string().optional(),
  note: z.string().max(500).optional(),
  logDate: z.string().optional(),
});

/** 旧协议：{ ids, active, reason }（保持兼容，移动端归档弹窗仍在用） */
const legacySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  /** false 批量归档（需原因）/ true 批量恢复（需原因） */
  active: z.boolean(),
  reason: z.string().trim().min(1).max(100),
});

/** 新协议：一次请求完成批量归档/恢复/修正，逐条可带覆盖字段 */
const actionSchema = z.object({
  action: z.enum(["archive", "restore", "correct"]),
  /** 归档/恢复必填；修正选填（作为统一修正说明） */
  reason: z.string().trim().max(100).optional(),
  items: z.array(itemSchema).min(1).max(200),
});

const batchSchema = z.union([actionSchema, legacySchema]);

interface ItemResult {
  id: string;
  ok: boolean;
  skipped?: boolean;
  eventType?: string;
  error?: string;
}

/**
 * 批量归档/恢复/修正积分流水（逐条独立事务）。
 *
 * - 新协议 action + items：恢复/修正可逐条覆盖分值、模板、时段、日期、备注；
 * - 旧协议 ids + active + reason：等价于不带覆盖字段的归档/恢复；
 * - 修正时若某条已被并发归档，自动按「恢复 + 更正」处理（原因缺失时用默认原因），
 *   结果里通过 eventType=restore 与 autoRestored 计数体现；
 * - 逐条审计在服务层跳过，这里统一记一条批量审计；事件留痕仍逐条写入。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const parsed = batchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const body = parsed.data;

    const action = "action" in body ? body.action : body.active ? "restore" : "archive";
    const reason = body.reason?.trim() || undefined;
    if ((action === "archive" || action === "restore") && !reason) {
      return fail(action === "archive" ? "归档必须填写原因" : "恢复必须填写原因", 400);
    }

    // 去重（同 id 保留最后一次覆盖），保持提交顺序
    const rawItems: Array<z.infer<typeof itemSchema>> =
      "action" in body ? body.items : body.ids.map((id) => ({ id }));
    const byId = new Map<string, z.infer<typeof itemSchema>>();
    for (const it of rawItems) byId.set(it.id, it);
    const items = [...byId.values()];
    if (!items.length) return fail("没有可操作的流水", 400);

    // 组织权限预检（同时用于批量审计的 orgId）
    const logs = await prisma.pointLog.findMany({
      where: { id: { in: items.map((it) => it.id) } },
      select: { id: true, orgId: true },
    });
    const orgIds = [...new Set(logs.map((l) => l.orgId))];
    for (const orgId of orgIds) {
      const wr = await canWriteOrg(auth.user, orgId, "org.point.log");
      if (!wr.ok) return fail(wr.error, wr.status);
    }
    // 操作人成员档案（按组织缓存，避免逐条查询）
    const operatorByOrg = new Map<string, string | null>();
    for (const orgId of orgIds) {
      operatorByOrg.set(
        orgId,
        (await prisma.orgMember.findFirst({ where: { orgId, userId: auth.user.id }, select: { id: true } }))?.id ?? null
      );
    }
    const orgByLogId = new Map(logs.map((l) => [l.id, l.orgId]));

    const results: ItemResult[] = [];
    let autoRestored = 0;

    for (const it of items) {
      const orgId = orgByLogId.get(it.id);
      if (!orgId) {
        results.push({ id: it.id, ok: false, error: "流水不存在" });
        continue;
      }
      try {
        const overrides =
          action === "archive"
            ? {}
            : {
                point: it.point,
                pointTemplateId: it.pointTemplateId,
                timeSlotId: it.timeSlotId,
                note: it.note,
                logDate: it.logDate,
              };
        const res = await applyPointLogChange({
          user: auth.user,
          logId: it.id,
          active: action !== "archive",
          archiveReason: action === "archive" ? reason : undefined,
          restoreReason: action === "archive" ? undefined : reason,
          ...overrides,
          archivedFallbackReason:
            action === "correct" ? reason || "批量修正（原流水已归档，自动恢复）" : undefined,
          skipAudit: true,
          operatorMemberId: operatorByOrg.get(orgId) ?? null,
        });
        if (action === "correct" && res.eventType === "restore") autoRestored++;
        results.push({ id: it.id, ok: true, skipped: res.skipped, eventType: res.eventType });
      } catch (e) {
        results.push({
          id: it.id,
          ok: false,
          error: e instanceof PointLogChangeError || e instanceof Error ? e.message : "操作失败",
        });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    await recordAudit({
      ...userOperator(auth.user),
      orgId: orgIds[0] ?? null,
      scope: "pointLog",
      action,
      targetType: "积分流水",
      targetId: "batch",
      detail: briefDetail({
        batch: true,
        action,
        total: items.length,
        ok: okCount,
        fail: items.length - okCount,
        autoRestored,
        reason,
      }),
    });

    return ok({ results, okCount, failCount: items.length - okCount, autoRestored });
  } catch (e) {
    return handleError(e, "org/manage/point/log/batch");
  }
}
