import { clearSessionCookie } from "@/lib/session";
import { ok } from "@/lib/response";

export async function POST() {
  await clearSessionCookie();
  return ok(null);
}
