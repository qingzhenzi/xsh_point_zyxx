import { requireUser } from "@/lib/auth";
import { ok, fail } from "@/lib/response";

/** 当前登录用户信息 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return fail(auth.error, auth.status);

  const u = auth.user;
  return ok({
    id: u.id,
    name: u.name,
    description: u.description,
    email: u.email,
    phone: u.phone,
    prems: u.prems,
    active: u.active,
    createdAt: u.createdAt,
  });
}
