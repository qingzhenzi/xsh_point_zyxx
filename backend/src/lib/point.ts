/** 从查询参数构建积分流水的 where 条件（供列表与导出共用） */
export function buildPointLogWhere(sp: URLSearchParams) {
  const orgId = sp.get("orgId") || "";
  const orgMemberId = sp.get("orgMemberId") || undefined;
  const startDate = sp.get("startDate") || undefined;
  const endDate = sp.get("endDate") || undefined;
  const type = sp.get("type"); // "active" | "archive" | undefined(全部)
  const timeSlotId = sp.get("timeSlotId") || undefined;
  const templateId = sp.get("templateId") || undefined;
  const direction = sp.get("direction"); // "plus"(加分) | "minus"(扣分) | undefined(全部)

  const createdAt: { gte?: Date; lte?: Date } = {};
  if (startDate) createdAt.gte = new Date(`${startDate}T00:00:00.000Z`);
  if (endDate) createdAt.lte = new Date(`${endDate}T23:59:59.999Z`);

  return {
    orgId,
    ...(orgMemberId ? { orgMemberId } : {}),
    ...(Object.keys(createdAt).length ? { createdAt } : {}),
    ...(type === "active" ? { active: true } : type === "archive" ? { active: false } : {}),
    ...(timeSlotId ? { timeSlotId } : {}),
    ...(templateId ? { pointTemplateId: templateId } : {}),
    ...(direction === "plus" ? { point: { gt: 0 } } : direction === "minus" ? { point: { lt: 0 } } : {}),
  };
}
