const isSockProduct = (name) =>
  String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes("meia");

const stockKey = (productId, size) => JSON.stringify([productId, size ?? null]);

export const buildCommissionReportRows = (commissions, orders, stockMovements) => {
  const orderById = new Map(orders.map((order) => [order.id, order]));
  const returnsByOriginalOrder = new Map();

  orders.forEach((order) => {
    if (
      order.original_order_id
      && ["TROCA", "DEVOLUCAO"].includes(order.type)
    ) {
      const returnOrderIds = returnsByOriginalOrder.get(order.original_order_id) || new Set();
      returnOrderIds.add(order.id);
      returnsByOriginalOrder.set(order.original_order_id, returnOrderIds);
    }
  });

  return commissions.map((commission) => {
    const order = orderById.get(commission.order_id);
    const returnOrderIds = new Set([
      commission.order_id,
      ...(returnsByOriginalOrder.get(commission.order_id) || []),
    ]);
    const returnedQuantities = new Map();

    stockMovements.forEach((movement) => {
      if (movement.kind !== "ENTRADA" || !returnOrderIds.has(movement.order_id)) return;
      const key = stockKey(movement.product_id, movement.size);
      returnedQuantities.set(key, (returnedQuantities.get(key) || 0) + Number(movement.qty || 0));
    });

    let soldUnits = 0;
    let excludedSockUnits = 0;
    let discountedReturnUnits = 0;
    let commissionableUnits = 0;

    (order?.items || []).forEach((item) => {
      const quantity = Math.max(Number(item.qty || 0), 0);
      soldUnits += quantity;
      if (isSockProduct(item.name)) {
        excludedSockUnits += quantity;
        return;
      }

      const key = stockKey(item.product_id, item.size);
      const returned = Math.min(quantity, Math.max(returnedQuantities.get(key) || 0, 0));
      returnedQuantities.set(key, Math.max((returnedQuantities.get(key) || 0) - returned, 0));
      discountedReturnUnits += returned;
      commissionableUnits += quantity - returned;
    });

    return {
      commission,
      order,
      soldUnits,
      excludedSockUnits,
      eligibleUnits: soldUnits - excludedSockUnits,
      discountedReturnUnits,
      commissionableUnits,
    };
  });
};

export const summarizeCommissionReport = (rows) => rows.reduce((summary, row) => ({
  ordersAnalyzed: summary.ordersAnalyzed + 1,
  soldUnits: summary.soldUnits + row.soldUnits,
  excludedSockUnits: summary.excludedSockUnits + row.excludedSockUnits,
  eligibleUnits: summary.eligibleUnits + row.eligibleUnits,
  discountedReturnUnits: summary.discountedReturnUnits + row.discountedReturnUnits,
  zeroCommissionOrders: summary.zeroCommissionOrders + (Number(row.commission.amount || 0) <= 0 ? 1 : 0),
  commissionableUnits: summary.commissionableUnits + row.commissionableUnits,
  commissionTotal: Math.round((summary.commissionTotal + Number(row.commission.amount || 0)) * 100) / 100,
}), {
  ordersAnalyzed: 0,
  soldUnits: 0,
  excludedSockUnits: 0,
  eligibleUnits: 0,
  discountedReturnUnits: 0,
  zeroCommissionOrders: 0,
  commissionableUnits: 0,
  commissionTotal: 0,
});
