import type { AgentContext } from "./types";

/**
 * 工具注册表的纯逻辑部分（不 import 业务 API，便于单测）。
 *
 * 权限模型沿用 AgentContext：
 * - `perms: string[]` 存当前组织权限键；
 * - owner / superadmin 的 perms 是空数组，靠 isOwner=true 视为全权。
 *
 * 一个工具声明 `permission?: string[]`（任一满足即可），分发前用 hasAnyPerm 预检，
 * 避免 403 从业务 API 深处冒出来、模型看到裸网络错误。
 */

/** 判断当前上下文是否满足任一权限键（owner/超管自动放行） */
export function hasAnyPerm(ctx: Pick<AgentContext, "perms" | "isOwner" | "isOwnerAnywhere">, keys: string[]): boolean {
  if (ctx.isOwner || ctx.isOwnerAnywhere) return true;
  if (!keys.length) return true;
  return keys.some((k) => ctx.perms.includes(k));
}

/** 未通过预检时返回给模型的统一错误对象：据实说明缺哪个权限键 */
export function deniedToolResult(keys: string[]): { error: string; permission: string[] } {
  return {
    error: `你没有查看该数据的权限（需要 ${keys.join(" 或 ")} 之一）`,
    permission: keys,
  };
}
