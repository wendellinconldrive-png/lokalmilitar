// Fase 1 offline: base local (IndexedDB) + fila de escrita persistente.
//
// Desenho: a camada central da API (lib/api.js) grava um snapshot das
// listagens essenciais a cada GET bem-sucedido e, quando a rede/servidor
// falha (sem resposta ou 502/503/504 — ex.: Render hibernado), responde
// com o snapshot. Escritas essenciais que falham por rede entram numa
// fila persistente com idempotency key, horário e usuário; ao voltar a
// rede, a fila é enviada em ordem e cada item só sai após sucesso do
// servidor. Recusa do servidor (4xx/409) vira conflito visível, nunca
// sobrescrita silenciosa, e não trava os demais itens.

export const OFFLINE_DB_NAME = "lokal-militar-offline-v2";
const SNAPSHOT_STORE = "snapshots";
const QUEUE_STORE = "queue";

export const SNAPSHOT_PATHS = [
  "/products", "/orders", "/customers", "/categories", "/suppliers",
  "/vendors", "/settings", "/dashboard", "/stock_movements", "/vehicles",
  "/size_grids", "/expenses",
];

// Escritas que podem aguardar na fila. Fora da lista: auth, backup/reset,
// push, CEP/distância/rota (serviço externo), financeiro e exclusões
// destrutivas — essas exigem rede e avisam na tela.
const QUEUEABLE = [
  { method: "post", pattern: /^\/orders$/, label: "Novo pedido" },
  { method: "put", pattern: /^\/orders\/[^/]+$/, label: "Editar pedido" },
  { method: "post", pattern: /^\/orders\/[^/]+\/(fulfill|sync-stock-status)$/, label: "Baixa/status do pedido" },
  { method: "post", pattern: /^\/stock_movements$/, label: "Movimentação de estoque" },
  { method: "post", pattern: /^\/stock_movements\/reconcile$/, label: "Conferência de estoque" },
  { method: "post", pattern: /^\/(customers|products|suppliers|vendors|categories)$/, label: "Novo cadastro" },
  { method: "put", pattern: /^\/(customers|products|suppliers|vendors|categories)\/[^/]+$/, label: "Editar cadastro" },
];

export const queueableWrite = (method, url) => {
  const path = String(url || "").split("?")[0];
  const rule = QUEUEABLE.find(
    (item) => item.method === String(method).toLowerCase() && item.pattern.test(path),
  );
  return rule ? { ...rule, path } : null;
};

export const isSnapshotPath = (url) => {
  const path = String(url || "").split("?")[0];
  return SNAPSHOT_PATHS.includes(path);
};

// Falha de rede/servidor indisponível (não é recusa de regra de negócio).
export const isNetworkFailure = (error) =>
  !error?.response || [502, 503, 504].includes(error.response.status);

export const currentUserId = () => {
  try {
    const raw = localStorage.getItem("lokal_user") || sessionStorage.getItem("lokal_user");
    return JSON.parse(raw || "null")?.id || "";
  } catch {
    return "";
  }
};

const newId = () =>
  (typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `off-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

// ---- armazenamento (IndexedDB, com memória como reserva p/ testes) ----
const memory = { snapshots: new Map(), queue: new Map() };
let dbPromise = null;

const openDb = () => {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      const request = indexedDB.open(OFFLINE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE);
        if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
  }
  return dbPromise;
};

const idb = async (store, mode, run) => {
  const db = await openDb();
  if (!db) return run(null);
  return new Promise((resolve) => {
    const tx = db.transaction(store, mode);
    const request = run(tx.objectStore(store));
    if (!request) { resolve(undefined); return; }
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
  });
};

export const storage = {
  async putSnapshot(key, value) {
    memory.snapshots.set(key, value);
    await idb(SNAPSHOT_STORE, "readwrite", (store) => store?.put(value, key));
  },
  async getSnapshot(key) {
    const fromDb = await idb(SNAPSHOT_STORE, "readonly", (store) => store?.get(key));
    return fromDb ?? memory.snapshots.get(key);
  },
  async putQueueItem(item) {
    memory.queue.set(item.id, item);
    await idb(QUEUE_STORE, "readwrite", (store) => store?.put(item));
  },
  async deleteQueueItem(id) {
    memory.queue.delete(id);
    await idb(QUEUE_STORE, "readwrite", (store) => store?.delete(id));
  },
  async listQueue() {
    const fromDb = await idb(QUEUE_STORE, "readonly", (store) => store?.getAll());
    const items = Array.isArray(fromDb) && fromDb.length ? fromDb : [...memory.queue.values()];
    return items.sort((a, b) => a.createdAt - b.createdAt);
  },
  async clearAll() {
    memory.snapshots.clear();
    memory.queue.clear();
    await idb(SNAPSHOT_STORE, "readwrite", (store) => store?.clear());
    await idb(QUEUE_STORE, "readwrite", (store) => store?.clear());
  },
};

// ---- estado observável (indicador no topo) ----
const listeners = new Set();
let state = { online: true, syncing: false, pending: 0, conflicts: 0, snapshotAt: null };

export const getOfflineState = () => state;
export const subscribeOffline = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const emit = (patch) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener(state));
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("lokal-offline-state", { detail: state }));
  }
};

export const refreshQueueCounts = async () => {
  const userId = currentUserId();
  const items = (await storage.listQueue()).filter((item) => item.userId === userId);
  emit({
    pending: items.filter((item) => item.status === "pending").length,
    conflicts: items.filter((item) => item.status === "conflict").length,
  });
  return items;
};

export const setOnline = (online) => emit({ online });

// ---- snapshots ----
const snapshotKey = (url) => `${currentUserId()}|${String(url).split("?")[0]}`;

export const saveSnapshot = async (url, data) => {
  if (!currentUserId() || !isSnapshotPath(url)) return;
  const at = Date.now();
  await storage.putSnapshot(snapshotKey(url), { data, at });
  emit({ snapshotAt: at });
};

export const readSnapshot = async (url) => {
  if (!currentUserId() || !isSnapshotPath(url)) return null;
  const snapshot = await storage.getSnapshot(snapshotKey(url));
  if (!snapshot) return null;
  emit({ online: false, snapshotAt: snapshot.at });
  return snapshot;
};

// ---- fila ----
export const enqueueWrite = async ({ method, url, payload, headers }) => {
  const rule = queueableWrite(method, url);
  if (!rule) return null;
  const item = {
    id: newId(),
    // Reaproveita a idempotency key do formulário quando existe (pedido,
    // conferência, movimentação) para o retry não duplicar no servidor.
    idempotencyKey:
      headers?.["Idempotency-Key"] || payload?.idempotency_key || newId(),
    method: String(method).toLowerCase(),
    url: rule.path,
    label: rule.label,
    payload: payload ?? null,
    userId: currentUserId(),
    createdAt: Date.now(),
    status: "pending",
    error: "",
  };
  await storage.putQueueItem(item);
  await refreshQueueCounts();
  return item;
};

// Resposta otimista para a tela seguir o fluxo offline. O registro real
// (número do pedido, baixa de estoque) só nasce na sincronização.
export const optimisticResponse = (item) => ({
  data: {
    ...(item.payload || {}),
    id: item.payload?.id || `offline-${item.id}`,
    number: item.payload?.number ?? "offline",
    offline_pending: true,
    updated: Array.isArray(item.payload?.items) ? item.payload.items.length : undefined,
  },
  status: 202,
  headers: { "x-lokal-offline": "queued" },
  offlineQueued: item,
});

// Envia a fila em ordem. `send(item)` deve resolver em sucesso e rejeitar
// com o erro do axios. Falha de rede para o processo (tenta depois);
// recusa do servidor marca conflito e segue para os próximos.
export const processQueue = async (send) => {
  if (state.syncing) return { sent: 0, conflicts: 0, remaining: state.pending };
  emit({ syncing: true });
  let sent = 0;
  let conflicts = 0;
  try {
    const userId = currentUserId();
    const items = (await storage.listQueue()).filter(
      (item) => item.userId === userId && item.status === "pending",
    );
    for (const item of items) {
      try {
        await send(item);
        await storage.deleteQueueItem(item.id);
        sent += 1;
      } catch (error) {
        if (isNetworkFailure(error)) {
          emit({ online: false });
          break;
        }
        conflicts += 1;
        await storage.putQueueItem({
          ...item,
          status: "conflict",
          error:
            error.response?.data?.detail ||
            `Servidor recusou (${error.response?.status || "erro"})`,
          conflictAt: Date.now(),
        });
      }
    }
    if (sent > 0) emit({ online: true });
  } finally {
    emit({ syncing: false });
    await refreshQueueCounts();
  }
  return { sent, conflicts, remaining: state.pending };
};

export const retryConflict = async (id) => {
  const items = await storage.listQueue();
  const item = items.find((entry) => entry.id === id);
  if (!item) return;
  await storage.putQueueItem({ ...item, status: "pending", error: "" });
  await refreshQueueCounts();
};

export const discardQueueItem = async (id) => {
  await storage.deleteQueueItem(id);
  await refreshQueueCounts();
};

export const listQueueForUser = async () => {
  const userId = currentUserId();
  return (await storage.listQueue()).filter((item) => item.userId === userId);
};

// Logout: base local e fila somem do navegador (outro usuário no mesmo
// desktop não vê dados de quem saiu). Pendências não sincronizadas são
// avisadas antes pela tela de pendências/indicador.
export const clearOfflineData = async () => {
  await storage.clearAll();
  emit({ pending: 0, conflicts: 0, snapshotAt: null });
};
