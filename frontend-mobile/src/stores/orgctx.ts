import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { orgApi, attendanceApi, type AttendanceSetting, type Org } from "@/api";

/**
 * 移动端组织上下文：登录后拉取我参与的组织，多组织可切换（localStorage 记忆）。
 * 桌面端是 URL 带 orgId；移动端全局单组织上下文，更贴近手机使用习惯。
 * 同时缓存组织级权限快照（/org/my/perms），供管理入口按 RBAC 渲染。
 */
export const useOrgCtx = defineStore("orgctx", () => {
  const orgs = ref<Org[]>([]);
  const org = ref<Org | null>(null);
  const loaded = ref(false);

  /** orgId → { owner, perms }；perms=["*"] 表示 owner/superadmin 全权 */
  const permsMap = ref<Record<string, { owner: boolean; perms: string[] }>>({});
  const isSuper = ref(false);

  const orgId = computed(() => org.value?.id ?? "");

  /** 是否 owner/superadmin（对应桌面 canManage：归档/组织用户/组织设置） */
  const canManage = computed(() => {
    if (!org.value) return false;
    const rec = permsMap.value[org.value.id];
    return isSuper.value || !!rec?.owner;
  });

  /** 组织级权限判定：owner/superadmin 全通过；否则精确匹配授权键（与后端 permsAllow 一致） */
  function perm(key: string): boolean {
    if (!org.value) return false;
    const rec = permsMap.value[org.value.id];
    if (!rec) return false;
    if (isSuper.value || rec.owner) return true;
    return rec.perms.includes(key);
  }

  /** 管理者总判定：任一组织级管理权限即视为管理者（显示管理区） */
  const isAdminHere = computed(() => {
    if (canManage.value) return true;
    const rec = org.value ? permsMap.value[org.value.id] : null;
    return !!rec && rec.perms.length > 0;
  });

  /** 任一组织是 owner / 超管（决定「组织管理」入口可见性，不随当前组织切换消失） */
  const isOwnerAnywhere = computed(() => isSuper.value || Object.values(permsMap.value).some((r) => r.owner));

  /** 竞态守卫：快速连发/切组织时，旧响应后到不得覆盖新状态 */
  let loadSeq = 0;
  let attSeq = 0;

  async function load(force = false) {
    if (loaded.value && !force) return;
    const s = ++loadSeq;
    const [data, perms] = await Promise.all([
      orgApi.myOrgs({ page: 1, pageSize: 50 }),
      orgApi.myPerms().catch(() => null),
    ]);
    if (s !== loadSeq) return; // 已有更新的 load 在途，丢弃本次（防旧快照拨回旧组织）
    orgs.value = (data.list ?? []).filter((o) => o.active !== false);
    if (perms) {
      isSuper.value = perms.superadmin;
      permsMap.value = perms.orgs ?? {};
    }
    const saved = localStorage.getItem("m:orgId");
    org.value = orgs.value.find((o) => o.id === saved) ?? orgs.value[0] ?? null;
    loaded.value = true;
  }

  /** 当前组织考勤配置（懒加载缓存；组织切换后由 loadAttendance 刷新） */
  const attendSetting = ref<AttendanceSetting | null>(null);
  const attendLoaded = ref(false);
  /** 是否启用上班打卡（首页入口门控；未配置视为未启用） */
  const attendEnabled = computed(() => !!attendSetting.value?.enabled);
  /** 考勤审核权限（审核动作/审核面板；owner/super 全过） */
  const attendReview = computed(() => perm("org.attendance.review"));
  async function loadAttendance(force = false) {
    if (!org.value) return;
    if (attendLoaded.value && !force && attendSetting.value?.orgId === org.value.id) return;
    const targetOrg = org.value.id;
    const s = ++attSeq;
    attendLoaded.value = true;
    const d = await attendanceApi.getSetting(targetOrg).catch(() => null);
    // 发起后已切走或已有更新的请求：丢弃，防旧组织配置覆盖当前组织
    if (s !== attSeq || org.value?.id !== targetOrg) return;
    attendSetting.value = d;
  }

  function select(id: string) {
    const found = orgs.value.find((o) => o.id === id);
    if (!found) return;
    org.value = found;
    localStorage.setItem("m:orgId", id);
    loadAttendance(true).catch(() => {});
  }

  function clear() {
    orgs.value = [];
    org.value = null;
    permsMap.value = {};
    isSuper.value = false;
    attendSetting.value = null;
    attendLoaded.value = false;
    loaded.value = false;
    localStorage.removeItem("m:orgId");
  }

  return { orgs, org, orgId, loaded, load, select, clear, perm, canManage, isAdminHere, isOwnerAnywhere, permsMap, isSuper, attendSetting, attendEnabled, attendReview, attendLoaded, loadAttendance };
});
