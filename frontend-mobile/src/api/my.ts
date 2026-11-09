import { request } from "@/api/http";
import type { Paged } from "@/api";

/** 移动端专属接口（后端 /api/org/my/**，成员端自身数据） */

export interface MySummary {
  org: { id: string; name: string; active: boolean };
  member: {
    id: string;
    name: string;
    description: string | null;
    active: boolean;
    /** 流水聚合余额（仅未归档流水） */
    balance: number;
    logCount: number;
    pendingSchedules: number;
  };
}

export interface MyPointLog {
  id: string;
  point: number;
  active: boolean;
  note: string | null;
  /** 业务发生日期（考勤=打卡日、日程=提交日、积分申请=申请日；空=入账时间） */
  logDate?: string | null;
  createdAt: string;
  pointTemplate?: { id: string; name: string; point: number } | null;
  timeSlot?: { id: string; name: string } | null;
}

/** 个人流水详情（/org/my/point-logs/[id]）：比列表多快照/附件 */
export interface MyPointLogDetail extends MyPointLog {
  snapshot?: {
    memberName?: string;
    templateName?: string;
    timeSlotName?: string;
    groups?: { name: string; work?: string | null }[];
    balanceBefore?: number;
    balanceAfter?: number;
    operator?: { name?: string | null } | null;
  } | null;
  attachments?: { id: string; fileName: string; fileSize: number; mimeType: string; createdAt: string }[];
}

export const myApi = {
  /** 我的成员档案 + 余额/待办概要 */
  summary: (orgId: string) => request<MySummary>({ method: "GET", url: "/org/my", params: { orgId } }),
  /** 我的积分流水（分页；支持时间范围筛选；type=active 未归档 / type=archive 仅归档 / type=all 全部） */
  pointLogs: (
    orgId: string,
    params?: { page?: number; pageSize?: number; startDate?: string; endDate?: string; type?: "active" | "archive" | "all"; order?: "asc" | "desc" }
  ) =>
    request<Paged<MyPointLog>>({ method: "GET", url: "/org/my/point-logs", params: { orgId, ...params } }),
  /** 我的单条流水详情（含快照/附件；仅本人） */
  pointLogDetail: (id: string, orgId: string) =>
    request<MyPointLogDetail>({ method: "GET", url: `/org/my/point-logs/${id}`, params: { orgId } }),
};
