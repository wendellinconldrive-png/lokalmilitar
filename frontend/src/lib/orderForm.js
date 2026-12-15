// Pure helpers for the order creation/edit form (quick-wins package).

export const ORDER_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function orderDraftKey(user, mode) {
  const owner = user?.id || user?.email || "anon";
  return `lokal-order-draft:${owner}:${mode === "trocas" ? "trocas" : "pedidos"}`;
}

export function parseOrderDraft(raw, now = Date.now()) {
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== "object" || !draft.editing || typeof draft.editing !== "object") return null;
    if (draft.editing.id) return null; // drafts are only for new orders
    if (!draft.savedAt || now - draft.savedAt > ORDER_DRAFT_TTL_MS) return null;
    return draft;
  } catch {
    return null;
  }
}

export function orderTotals(items = [], discount = 0) {
  const subtotal = items.reduce(
    (sum, item) => sum + Number(item.qty || 0) * Number(item.unit_price || 0),
    0,
  );
  const pieces = items.reduce((sum, item) => sum + Number(item.qty || 0), 0);
  const safeDiscount = Math.min(Math.max(Number(discount) || 0, 0), subtotal);
  return {
    subtotal,
    discount: safeDiscount,
    discountExceedsSubtotal: Number(discount) > subtotal,
    total: Math.max(0, subtotal - safeDiscount),
    pieces,
  };
}

// Merge lines with the same product+size, summing quantities and keeping the
// first line's price/commission. Lines without product or size are kept as-is.
export function mergeDuplicateItems(items = []) {
  const merged = [];
  const indexByKey = new Map();
  let mergedCount = 0;
  for (const item of items) {
    if (!item.product_id || !item.size) {
      merged.push(item);
      continue;
    }
    const key = `${item.product_id}::${item.size}`;
    if (indexByKey.has(key)) {
      const index = indexByKey.get(key);
      merged[index] = {
        ...merged[index],
        qty: Number(merged[index].qty || 0) + Number(item.qty || 0),
      };
      mergedCount += 1;
    } else {
      indexByKey.set(key, merged.length);
      merged.push(item);
    }
  }
  return { items: merged, mergedCount };
}

// --- Grade de tamanhos -------------------------------------------------------
// Quantidades atuais do produto no pedido, por tamanho (para abrir a grade
// já preenchida com o que está lançado).
export function gradeQuantitiesFromItems(items = [], productId) {
  const quantities = {};
  for (const item of items) {
    if (item.product_id === productId && item.size) {
      quantities[item.size] = Number(quantities[item.size] || 0) + Number(item.qty || 0);
    }
  }
  return quantities;
}

// Aplica a grade: as quantidades informadas viram o total por tamanho daquele
// produto no pedido. Tamanhos com 0/vazio não geram linha (e removem a linha
// existente daquele tamanho); linhas de outros produtos ficam intactas.
// Preço/comissão de tamanho já lançado são preservados; tamanho novo usa o
// preço/comissão do cadastro do produto.
export function applySizeGrade(items = [], product, quantities = {}) {
  if (!product?.id) return items;
  const existingBySize = new Map();
  const others = [];
  for (const item of items) {
    if (item.product_id === product.id) {
      if (item.size && !existingBySize.has(item.size)) existingBySize.set(item.size, item);
    } else {
      others.push(item);
    }
  }
  const gradeItems = [];
  for (const sizeInfo of product.sizes || []) {
    const qty = Number(quantities[sizeInfo.size] || 0);
    if (!Number.isInteger(qty) || qty <= 0) continue;
    const existing = existingBySize.get(sizeInfo.size);
    gradeItems.push(existing
      ? { ...existing, qty }
      : {
        product_id: product.id,
        name: product.name || "",
        sku: product.sku || "",
        size: sizeInfo.size,
        qty,
        unit_price: product.price || 0,
        commission_value: product.commission ?? 1,
      });
  }
  return [...others, ...gradeItems];
}

// Chave de idempotência da criação do pedido: uma por formulário novo,
// reaproveitada em retries e no rascunho restaurado.
export function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `order-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
