import type { User } from "@prisma/client";

/** 脱敏用户对象（去掉 passwordHash） */
export function safeUser(u: User) {
  const { passwordHash: _ph, ...rest } = u;
  return rest;
}
