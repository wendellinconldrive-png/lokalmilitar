// Pure helpers for the stock conference (grouping, progress, divergences, draft).

export const RECONCILIATION_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function reconciliationDraftKey(user) {
  const owner = user?.id || user?.email || "anon";
  return `lokal-stock-reconciliation-draft:${owner}`;
}

export function serializeReconciliationDraft(countedQuantities, savedAt = Date.now()) {
  const quantities = Object.fromEntries(
    Object.entries(countedQuantities || {}).filter(([, v]) => String(v ?? "").trim() !== ""),
  );
  if (!Object.keys(quantities).length) return null;
  return JSON.stringify({ savedAt, quantities });
}

export function parseReconciliationDraft(raw, now = Date.now()) {
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== "object" || !draft.quantities || typeof draft.quantities !== "object") return null;
    if (!draft.savedAt || now - draft.savedAt > RECONCILIATION_DRAFT_TTL_MS) return null;
    const quantities = Object.fromEntries(
      Object.entries(draft.quantities).filter(([, v]) => String(v ?? "").trim() !== ""),
    );
    return Object.keys(quantities).length ? { savedAt: draft.savedAt, quantities } : null;
  } catch {
    return null;
  }
}

const isCounted = (quantities, row) => String(quantities?.[row.id] ?? "").trim() !== "";

export function groupReconciliationRows(rows = [], countedQuantities = {}, search = "") {
  const term = search.trim().toLocaleLowerCase();
  const visible = term
    ? rows.filter((row) => `${row.name} ${row.sku} ${row.size} ${row.cat} ${row.subcategory || ""}`
      .toLocaleLowerCase().includes(term))
    : rows;
  const categories = new Map();
  visible.forEach((row) => {
    const categoryName = row.cat && row.cat !== "-" ? row.cat : "Sem categoria";
    if (!categories.has(categoryName)) categories.set(categoryName, new Map());
    const subName = row.subcategory || "";
    const subs = categories.get(categoryName);
    if (!subs.has(subName)) subs.set(subName, []);
    subs.get(subName).push(row);
  });
  return [...categories.entries()].map(([name, subs]) => {
    const subcategories = [...subs.entries()].map(([subName, subRows]) => ({
      name: subName,
      rows: subRows,
      counted: subRows.filter((row) => isCounted(countedQuantities, row)).length,
      total: subRows.length,
    }));
    const all = subcategories.flatMap((sub) => sub.rows);
    return {
      name,
      subcategories,
      counted: all.filter((row) => isCounted(countedQuantities, row)).length,
      total: all.length,
    };
  });
}

export function reconciliationProgress(rows = [], countedQuantities = {}) {
  return {
    counted: rows.filter((row) => isCounted(countedQuantities, row)).length,
    total: rows.length,
  };
}

export function reconciliationDivergences(rows = [], countedQuantities = {}) {
  return rows.flatMap((row) => {
    const raw = countedQuantities?.[row.id];
    if (raw === undefined || String(raw).trim() === "") return [];
    const counted = Number(raw);
    if (!Number.isInteger(counted) || counted < 0) return [{ ...row, counted: null, invalid: true, diff: null }];
    return [{ ...row, counted, invalid: false, diff: counted - Number(row.stock || 0) }];
  });
}
