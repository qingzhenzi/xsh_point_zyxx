import { z } from "zod";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { verifyAltcha } from "@/lib/altcha";
import { issuePublicToken, publicBindingFromRequest } from "@/lib/publicToken";
import { guardPublic, clientIp, hit } from "@/lib/ratelimit";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { getSetting } from "@/lib/settings";

const schema = z.object({
  altcha: z.string().min(1, "缺少人机验证数据"),
  /** 公开页访问密码（组织开启密码访问时必填） */
  code: z.string().min(1).max(64).optional(),
  /** 非浏览器客户端可显式传绑定值；官方前端由 x-public-nonce / x-client-id 头提供 */
  nonce: z.string().min(8).max(128).optional(),
});

/** 公开页密码哈希：组织 id 作盐，防彩虹表 */
function accessCodeHash(orgId: string, code: string): string {
  return createHash("sha256").update(`pub:${orgId}:${code}`).digest("hex");
}

/**
 * 公示页人机验证：访客完成 altcha 工作量证明后，凭 payload 换取短时访问令牌。
 * 令牌通过请求头 x-public-token 访问 /org/public/* 接口，有效期可分组织设置（组织覆盖 > 系统设置，默认 30 分钟）。
 * 难度由 challenge 发放端决定（?org= → 组织覆盖 > 系统设置），此处只校验解。
 */
export async function POST(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    // 防止拿验证端点刷 verifySolution（轻量但也没必要放任）：同 IP 5 分钟 60 次
    if (!(await hit(`altcha-a:${clientIp(req)}`, 60, 5 * 60_000))) {
      return fail("请求过于频繁，请稍后再试", 429);
    }

    const { orgId } = await params;
    const org = await prisma.org.findUnique({
      where: { id: orgId },
      select: { active: true, publicStats: true, publicVerifyTtlMin: true, publicAccessCode: true, publicAccessHint: true },
    });
    if (!org || !org.active || !org.publicStats) return fail("该组织未公开分析页", 404);

    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    // 密码门：先于 PoW 校验（缺密码不消耗人机验证，访客输入后重新 PoW 一次即可）
    if (org.publicAccessCode && !parsed.data.code) {
      return fail("本公示页需要访问密码", 401, { needCode: true, hint: org.publicAccessHint ?? null });
    }

    if (!(await verifyAltcha(parsed.data.altcha))) {
      return fail("人机验证失败，请重试", 401);
    }

    // 密码校验（在 PoW 之后：每猜一次都要过一次人机验证，提高爆破成本）
    if (org.publicAccessCode && accessCodeHash(orgId, parsed.data.code!) !== org.publicAccessCode) {
      return fail("访问密码不正确", 401, { needCode: true, hint: org.publicAccessHint ?? null });
    }

    // 浏览器绑定：优先新 nonce 头，旧页面回退 x-client-id；两者都没有则拒绝，避免签发可随意转移的 token
    const binding = publicBindingFromRequest(req, parsed.data.nonce);
    if (!binding) return fail("缺少浏览器标识，请刷新页面后重试", 400);

    // 验证有效期：组织覆盖 > 系统设置 > 默认（设置层已做范围与默认值校验）
    const rawSys = await getSetting("public_verify_ttl_min");
    const sysMin = rawSys === "" ? 30 : Number(rawSys);
    return ok(issuePublicToken(orgId, org.publicVerifyTtlMin ?? (Number.isFinite(sysMin) ? sysMin : 30), binding));
  } catch (e) {
    return handleError(e, "org/public/access");
  }
}
