const STOCK_APPLIED_ORDER_STATUSES = new Set(["Separado", "Entregue", "Retirado"]);
const STOCK_ORDER_TYPES = new Set(["VENDA", "TROCA", "DEVOLUCAO"]);
const ORDER_DISASSEMBLY_KINDS = new Set([
  "DESMONTAGEM_SAIDA",
  "DESMONTAGEM_ENTRADA",
  "MONTAGEM_SAIDA",
  "MONTAGEM_ENTRADA",
]);
const STOCK_RECONCILIATION_REASON = "Ajuste por conferência de estoque";

const itemKey = (orderId, productId, size) => JSON.stringify([orderId, productId, size]);
const quantitiesMatch = (first, second) => Math.abs(first - second) < 1e-9;

export const getStockHistoryRows = (movements, orders) => {
  const ordersById = new Map(orders.map((order) => [order.id, order]));
  const expectedSales = new Map();
  const returnedItems = new Set();

  orders.filter((order) => (
    STOCK_APPLIED_ORDER_STATUSES.has(order.status) && STOCK_ORDER_TYPES.has(order.type || "VENDA")
  )).forEach((order) => {
    (order.items || []).forEach((item) => {
      if (!item.product_id) return;
      const key = itemKey(order.id, item.product_id, item.size);
      const expected = expectedSales.get(key) || {
        order,
        product_id: item.product_id,
        product_name: item.name,
        sku: item.sku,
        size: item.size,
        qty: 0,
      };
      expected.qty += Number(item.qty || 1);
      expectedSales.set(key, expected);
    });
    (order.returned_items || []).forEach((item) => {
      if (item.product_id) returnedItems.add(itemKey(order.id, item.product_id, item.size));
    });
  });

  const rows = new Map();
  movements.forEach((movement) => {
    const isReversed = Boolean(movement.reversed_at);
    const isReversal = movement.kind === "ESTORNO";
    if (isReversal || isReversed) {
      const order = movement.order_id ? ordersById.get(movement.order_id) : null;
      const returned = movement.kind === "ENTRADA"
        && returnedItems.has(itemKey(movement.order_id, movement.product_id, movement.size));
      rows.set(movement.id, {
        ...movement,
        kind: returned ? "DEVOLVIDO" : movement.kind,
        qty: Number(movement.qty || 0),
        groupedCount: 1,
        order_number: order?.number,
        expectedQty: null,
        reconciliation: null,
        isReversed,
        isReversal,
      });
      return;
    }
    if (movement.order_id && movement.kind === "SAIDA") {
      const key = movement.stock_sync_ignored
        ? JSON.stringify(["ignored", movement.id])
        : itemKey(movement.order_id, movement.product_id, movement.size);
      const existing = rows.get(key);
      if (existing) {
        existing.qty += Number(movement.qty || 0);
        existing.groupedCount += 1;
        existing.previous_quantity = null;
        existing.quantity_after = null;
        existing.created_by_name = null;
        existing.reconciliation = existing.expectedQty == null
          ? null
          : quantitiesMatch(existing.qty, existing.expectedQty) ? "matched" : "mismatch";
        return;
      }

      const expected = expectedSales.get(key);
      const order = ordersById.get(movement.order_id);
      const expectedQty = movement.stock_sync_ignored ? null : expected?.qty ?? (order ? 0 : null);
      const qty = Number(movement.qty || 0);
      rows.set(key, {
        ...movement,
        qty,
        groupedCount: 1,
        order_number: order?.number,
        expectedQty,
        reconciliation: expectedQty === null ? null : quantitiesMatch(qty, expectedQty) ? "matched" : "mismatch",
        isReversed: false,
        isReversal: false,
      });
      return;
    }

    if (
      movement.order_id
      && movement.kind === "ENTRADA"
      && returnedItems.has(itemKey(movement.order_id, movement.product_id, movement.size))
    ) {
      rows.set(movement.id, {
        ...movement,
        kind: "DEVOLVIDO",
        qty: Number(movement.qty || 0),
        groupedCount: 1,
        order_number: ordersById.get(movement.order_id)?.number,
        expectedQty: null,
        reconciliation: null,
        isReversed: false,
        isReversal: false,
      });
      return;
    }

    const isOrderDisassembly = movement.order_id && ORDER_DISASSEMBLY_KINDS.has(movement.kind);
    const key = isOrderDisassembly
      ? JSON.stringify([movement.order_id, movement.product_id, movement.size, movement.kind, movement.reason])
      : movement.id;
    const existing = rows.get(key);
    if (existing) {
      existing.qty += Number(movement.qty || 0);
      existing.groupedCount += 1;
      existing.previous_quantity = null;
      existing.quantity_after = null;
      existing.created_by_name = null;
    } else {
      rows.set(key, {
        ...movement,
        qty: Number(movement.qty || 0),
        groupedCount: 1,
        order_number: movement.order_id ? ordersById.get(movement.order_id)?.number : undefined,
        expectedQty: null,
        reconciliation: null,
        isReversed: false,
        isReversal: false,
      });
    }
  });

  expectedSales.forEach((expected, key) => {
    if (rows.has(key)) return;
    rows.set(key, {
      id: `missing:${key}`,
      order_id: expected.order.id,
      order_number: expected.order.number,
      product_id: expected.product_id,
      product_name: expected.product_name,
      sku: expected.sku,
      size: expected.size,
      created_at: expected.order.fulfilled_at || expected.order.created_at,
      kind: "SEM_BAIXA",
      qty: 0,
      expectedQty: expected.qty,
      groupedCount: 0,
      reconciliation: "missing",
      reason: "Pedido separado/concluído sem saída no histórico",
    });
  });

  return [...rows.values()].map((row) => ({
    ...row,
    historyKind: row.reason === STOCK_RECONCILIATION_REASON ? "BALANCO" : row.kind,
  })).sort((first, second) => (
    (second.created_at || "").localeCompare(first.created_at || "")
  ));
};

// Agrupamento visual do histórico (pedido do Wendel, 2026-12-18):
// - movimentações do mesmo pedido viram um grupo com seta expandir/recolher;
// - balanço/conferência do mesmo dia e horário vira um grupo: mesma sessão
//   quando os ajustes estão a no máximo 10 minutos um do outro (a conferência
//   grava tudo no mesmo instante; a tolerância cobre registros legados com
//   segundos/minutos de diferença), sem atravessar o dia;
// - movimentação avulsa continua linha única.
// A ordem cronológica é mantida pela movimentação mais recente de cada grupo.
// A busca filtra antes de agrupar: o grupo mostra só os itens que casaram.
export const BALANCE_GROUP_GAP_MS = 10 * 60 * 1000;

const localDayKey = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

const predominantKind = (rows) => {
  const counts = new Map();
  rows.forEach((row) => counts.set(row.historyKind, (counts.get(row.historyKind) || 0) + 1));
  let best = rows[0]?.historyKind;
  let bestCount = 0;
  counts.forEach((count, kind) => {
    if (count > bestCount) { best = kind; bestCount = count; }
  });
  return best;
};

const groupSummary = (rows) => ({
  itemCount: rows.length,
  totalPieces: rows.reduce((sum, row) => sum + Number(row.qty || 0), 0),
  historyKind: predominantKind(rows),
  users: [...new Set(rows.map((row) => row.created_by_name).filter(Boolean))],
  hasMismatch: rows.some((row) => row.reconciliation === "mismatch" || row.reconciliation === "missing"),
  created_at: rows[0]?.created_at,
});

export const groupStockHistoryRows = (rows) => {
  const orderGroups = new Map();
  rows.forEach((row) => {
    if (!row.order_id) return;
    const group = orderGroups.get(row.order_id) || [];
    group.push(row);
    orderGroups.set(row.order_id, group);
  });

  // Clusters de balanço: percorre do mais recente ao mais antigo ligando
  // ajustes próximos (gap <= 10 min) dentro do mesmo dia local.
  const balanceClusterOf = new Map();
  let cluster = null;
  rows.filter((row) => !row.order_id && row.historyKind === "BALANCO").forEach((row) => {
    const time = new Date(row.created_at).getTime();
    const joins = cluster
      && localDayKey(row.created_at) === cluster.day
      && Number.isFinite(time)
      && cluster.lastTime - time <= BALANCE_GROUP_GAP_MS;
    if (!joins) {
      cluster = { id: `balance:${row.id}`, day: localDayKey(row.created_at), lastTime: time, rows: [] };
    }
    cluster.rows.push(row);
    cluster.lastTime = time;
    balanceClusterOf.set(row.id, cluster);
  });

  const entries = [];
  const emitted = new Set();
  rows.forEach((row) => {
    if (row.order_id && orderGroups.get(row.order_id).length > 1) {
      const id = `order:${row.order_id}`;
      if (emitted.has(id)) return;
      emitted.add(id);
      const groupRows = orderGroups.get(row.order_id);
      entries.push({
        type: "group", groupKind: "order", id,
        order_id: row.order_id,
        order_number: groupRows.find((item) => item.order_number != null)?.order_number,
        rows: groupRows,
        ...groupSummary(groupRows),
      });
      return;
    }
    const balance = balanceClusterOf.get(row.id);
    if (balance && balance.rows.length > 1) {
      if (emitted.has(balance.id)) return;
      emitted.add(balance.id);
      entries.push({
        type: "group", groupKind: "balance", id: balance.id,
        rows: balance.rows,
        ...groupSummary(balance.rows),
      });
      return;
    }
    entries.push({ type: "single", id: row.id, row, rows: [row] });
  });
  return entries;
};
