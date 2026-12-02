import { parseDayParam, INVALID_DATE_MESSAGE } from "./date-param";

export type PublicDateField = "createdAt" | "logDate";

export interface PublicDateFilter {
  /** 直接拼进 Prisma where 的日期条件（空 = 不限） */
  where: Record<string, unknown>;
  /** 是否设置了 startDate/endDate */
  inRange: boolean;
  startDate?: string;
  endDate?: string;
  dateField: PublicDateField;
  startAt: Date | null;
  endAt: Date | null;
}

/**
 * 公示接口的日期口径：
 * - createdAt（默认，兼容旧调用）：按入账时间；
 * - logDate：按业务发生日期；logDate 为空的旧流水回退 createdAt。
 * 这样“截至 11/28”能包含 12-01 补记的 11/27、11/28，也能排除 11/29 之后。
 */
export function buildPublicDateFilter(sp: URLSearchParams): PublicDateFilter | { error: string } {
  const startDate = sp.get("startDate") || undefined;
  const endDate = sp.get("endDate") || undefined;
  const dateField: PublicDateField = sp.get("dateField") === "logDate" ? "logDate" : "createdAt";
  const parsedStart = parseDayParam(startDate, false);
  const parsedEnd = parseDayParam(endDate, true);
  if (parsedStart === null || parsedEnd === null) return { error: INVALID_DATE_MESSAGE };
  const startAt = parsedStart ?? null;
  const endAt = parsedEnd ?? null;

  const entryRange: { gte?: Date; lte?: Date } = {};
  if (startAt) entryRange.gte = startAt;
  if (endAt) entryRange.lte = endAt;
  const inRange = Object.keys(entryRange).length > 0;

  let where: Record<string, unknown> = {};
  if (dateField === "logDate") {
    if (inRange) {
      // 业务日：logDate 是服务器本地零点；空值历史数据回退入账时间
      where = {
        OR: [
          { logDate: entryRange },
          { logDate: null, createdAt: entryRange },
        ],
      };
    }
  } else if (inRange) {
    where = { createdAt: entryRange };
  }

  return { where, inRange, startDate, endDate, dateField, startAt, endAt };
}
