import type { AgentImage, AgentMessage, AgentPlan } from "./types";

/**
 * 会话持久化（IndexedDB）。
 * 只存在本机：对话文本 + 图片 Blob + 已确认的执行结果；不上传服务器。
 * 最多保留 120 条 / 30 天，清空按钮会同时清掉 IndexedDB。
 */

const DB_NAME = "xsh-agent";
const DB_VERSION = 1;
const STORE = "messages";
const MAX_MESSAGES = 120;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface StoredImage {
  id: string;
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

interface StoredMessage extends Omit<AgentMessage, "images"> {
  /** 归属用户：防止同一设备换账号后看到上一个人的对话/图片 */
  owner?: string;
  images?: StoredImage[];
}

/** 把运行时消息转成可持久化结构（图片只存 Blob，不存 object URL） */
function toStored(m: AgentMessage, owner: string): StoredMessage {
  return {
    id: m.id,
    role: m.role,
    text: m.text,
    at: m.at,
    owner,
    ...(m.engine && { engine: m.engine }),
    ...(m.visionSource && { visionSource: m.visionSource }),
    // m.plan 可能是 Vue 的 reactive Proxy：IndexedDB structured clone 会抛 DataCloneError，
    // 必须先转成普通对象，否则确认后的状态更新会静默丢失（重开浮层又回到“待确认”）。
    ...(m.plan && { plan: JSON.parse(JSON.stringify(m.plan)) as AgentPlan }),
    ...(m.planStatus && { planStatus: m.planStatus }),
    ...(m.resultText && { resultText: m.resultText }),
    ...(m.error && { error: true }),
    ...(m.warning && { warning: m.warning }),
    ...(m.images?.length && {
      images: m.images.map((img) => ({
        id: img.id,
        name: img.name,
        type: img.type,
        size: img.size,
        blob: img.blob,
      })),
    }),
  };
}

/** 增量保存一条消息：状态更新时只覆盖这一行，避免每发一条就重写全部图片 */
export async function saveMessage(m: AgentMessage, owner: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(toStored(m, owner));
    await txDone(tx);
  } catch (e) {
    if (import.meta.env.DEV) console.warn("[agent] 保存消息失败", e);
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("at", "at");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function loadMessages(owner: string): Promise<AgentMessage[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const rows = await new Promise<StoredMessage[]>((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result ?? []) as StoredMessage[]);
      req.onerror = () => reject(req.error);
    });
    await txDone(tx);
    const cutoff = Date.now() - MAX_AGE_MS;
    const ownerRows = rows.filter((m) => m.owner === owner);
    const filtered = ownerRows.filter((m) => m.at >= cutoff).sort((a, b) => a.at - b.at);
    const kept = filtered.slice(-MAX_MESSAGES);
    // 只清理当前用户自己的过期数据，绝不碰同设备其他账号的行
    if (kept.length !== ownerRows.length) {
      const keptIds = new Set(kept.map((k) => k.id));
      const delTx = db.transaction(STORE, "readwrite");
      const delStore = delTx.objectStore(STORE);
      for (const row of ownerRows) if (!keptIds.has(row.id)) delStore.delete(row.id);
      await txDone(delTx).catch(() => {});
    }
    return kept.map((m) => ({
      ...m,
      images: m.images?.map((img) => ({
        id: img.id,
        name: img.name,
        type: img.type,
        size: img.size,
        blob: img.blob,
        url: URL.createObjectURL(img.blob),
      })),
    }));
  } catch {
    return [];
  }
}

export async function saveMessages(messages: AgentMessage[], owner: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const kept = messages.slice(-MAX_MESSAGES);
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    store.clear();
    for (const m of kept) store.put(toStored(m, owner));
    await txDone(tx);
  } catch {
    /* 存储失败不影响聊天 */
  }
}

/** 轻量统计待确认方案数（不创建图片 object URL，不加载图片数据） */
export async function countPendingActions(owner: string): Promise<number> {
  const db = await openDb();
  if (!db) return 0;
  try {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const rows = await new Promise<StoredMessage[]>((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result ?? []) as StoredMessage[]);
      req.onerror = () => reject(req.error);
    });
    await txDone(tx);
    return rows.filter(
      (m) =>
        m.owner === owner &&
        m.planStatus === "pending" &&
        (m.plan?.kind === "point.adjust" || m.plan?.kind === "schedule.submit")
    ).length;
  } catch {
    return 0;
  }
}

export async function clearMessages(owner?: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    if (!owner) {
      store.clear();
    } else {
      const rows = await new Promise<StoredMessage[]>((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result ?? []) as StoredMessage[]);
        req.onerror = () => reject(req.error);
      });
      for (const row of rows) if (row.owner === owner) store.delete(row.id);
    }
    await txDone(tx);
  } catch {
    /* 忽略 */
  }
}

export function revokeImageUrls(images?: AgentImage[]) {
  for (const img of images ?? []) {
    try {
      URL.revokeObjectURL(img.url);
    } catch {
      /* 忽略 */
    }
  }
}
