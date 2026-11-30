import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { runMemberCreatedTasks } from "@/lib/scheduler";

/** 单次批量上限（防误粘超大文本/请求过载） */
const MAX_NAMES = 200;
/** 与单个添加保持一致的姓名长度限制 */
const NAME_MAX = 30;

const batchSchema = z.object({
  orgId: z.string().min(1),
  /** 成员姓名数组（前端按空白拆分后的结果） */
  names: z.array(z.string()).min(1, "请输入至少一个成员姓名").max(MAX_NAMES, `单次最多添加 ${MAX_NAMES} 名成员`),
  /** 统一描述（可选，应用到全部新成员） */
  description: z.string().max(500).nullish(),
  active: z.boolean().default(true),
});

/**
 * 批量添加组织成员（姓名用空格/换行分隔，前端拆好传入）。
 * 输入内与组织内已有成员（含归档）同名者跳过；逐个创建，单个失败不中断。
 * 全部创建成功后逐人触发 member_created 条件任务（如新人欢迎积分/日程）。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, description, active } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.member.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    // 清洗：去首尾、去空、限长、输入内去重（保留首次出现顺序）
    const seen = new Set<string>();
    const names: string[] = [];
    const skipped: { name: string; reason: string }[] = [];
    for (const raw of parsed.data.names) {
      const name = raw.trim().slice(0, NAME_MAX);
      if (!name) continue;
      if (seen.has(name)) {
        skipped.push({ name, reason: "输入中重复" });
        continue;
      }
      seen.add(name);
      names.push(name);
    }
    if (!names.length) return fail("请输入至少一个成员姓名", 400);

    // 组织内同名（含归档成员）跳过，避免误建重复成员
    const existing = await prisma.orgMember.findMany({
      where: { orgId, name: { in: names } },
      select: { name: true },
    });
    const existingNames = new Set(existing.map((m) => m.name));

    const created: { id: string; name: string }[] = [];
    for (const name of names) {
      if (existingNames.has(name)) {
        skipped.push({ name, reason: "组织中已有同名成员" });
        continue;
      }
      try {
        const member = await prisma.orgMember.create({ data: { orgId, name, description: description || null, active } });
        created.push({ id: member.id, name: member.name });
        await recordAudit({
          ...userOperator(auth.user),
          orgId,
          scope: "orgMember",
          action: "create",
          targetType: "组织成员",
          targetId: member.id,
          targetLabel: member.name,
          detail: briefDetail({ batch: true, description: description || undefined, active }),
        });
        // 逐人触发条件任务；失败仅记录，不影响后续成员
        if (member.active) {
          try {
            await runMemberCreatedTasks(orgId, { id: member.id, name: member.name });
          } catch (e) {
            console.error("[task] member_created 触发失败:", e);
          }
        }
      } catch (e) {
        skipped.push({ name, reason: e instanceof Error ? e.message : "创建失败" });
      }
    }

    return ok({ created, skipped }, 201);
  } catch (e) {
    return handleError(e, "org/manage/user/batch");
  }
}
