import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleAgentTools } from "./tools";
import type { AgentContext } from "./types";

/**
 * 回归护栏：工具下发预算必须小于后端代理的硬上限。
 *
 * 背景：`/api/ai/chat` 用 zod 给 tools/messages 设了上限，工具表从 10 个扩到 30 个时
 * 忘了同步 —— 全权限用户一发消息就 400「tools: Too big」，助手等于完全不可用。
 * 这两个上限在 backend/src/app/api/ai/chat/route.ts（MAX_TOOL_DEFS / MAX_TOOLS_JSON /
 * MAX_MESSAGES），改任何一边都要同步这里。
 */
const BACKEND_MAX_TOOL_DEFS = 40;
const BACKEND_MAX_TOOLS_JSON = 80_000;
const BACKEND_MAX_MESSAGES = 60;
/** 工具循环最多 5 轮（toolLoop.ts MAX_ROUNDS），每轮 assistant 最多 8 个 tool_call */
const MAX_ROUNDS = 5;
const MAX_TOOL_CALLS_PER_ROUND = 8;

const fullCtx = { perms: [], isOwner: true, isOwnerAnywhere: true } as unknown as AgentContext;

test("全权限用户可见工具数不超过后端代理上限", () => {
  const tools = visibleAgentTools(fullCtx);
  assert.ok(tools.length > 0, "全权限用户至少应看到一些工具");
  assert.ok(
    tools.length <= BACKEND_MAX_TOOL_DEFS,
    `可见工具 ${tools.length} 个 > 后端上限 ${BACKEND_MAX_TOOL_DEFS}，会在 /api/ai/chat 被 400 拒绝`
  );
});

test("工具定义 JSON 体积不超过后端代理上限", () => {
  const bytes = JSON.stringify(visibleAgentTools(fullCtx)).length;
  assert.ok(bytes <= BACKEND_MAX_TOOLS_JSON, `工具 JSON ${bytes} 字节 > 上限 ${BACKEND_MAX_TOOLS_JSON}`);
});

test("最坏情况的工具循环消息条数不超过后端上限", () => {
  // 初始 system + user，之后每轮 assistant(带 tool_calls) + 每条工具结果
  const worst = 2 + MAX_ROUNDS * (1 + MAX_TOOL_CALLS_PER_ROUND);
  assert.ok(worst <= BACKEND_MAX_MESSAGES, `最坏 ${worst} 条消息 > 后端上限 ${BACKEND_MAX_MESSAGES}`);
});
