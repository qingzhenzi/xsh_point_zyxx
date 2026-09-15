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
  note: string | null;
  createdAt: string;
  pointTemplate?: { id: string; name: string; point: number } | null;
  timeSlot?: { id: string; name: string } | null;
}

export const myApi = {
  /** 我的成员档案 + 余额/待办概要 */
  summary: (orgId: string) => request<MySummary>({ method: "GET", url: "/org/my", params: { orgId } }),
  /** 我的积分流水（分页；支持时间范围筛选） */
  pointLogs: (orgId: string, params?: { page?: number; pageSize?: number; startDate?: string; endDate?: string }) =>
    request<Paged<MyPointLog>>({ method: "GET", url: "/org/my/point-logs", params: { orgId, ...params } }),
};
