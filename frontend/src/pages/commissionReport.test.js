import { buildCommissionReportRows, summarizeCommissionReport } from "./commissionReport";

test("commission report excludes socks and subtracts returned units from eligible products", () => {
  const rows = buildCommissionReportRows(
    [{ id: "commission-1", order_id: "sale-1", amount: 2 }],
    [
      {
        id: "sale-1",
        items: [
          { product_id: "socks", name: "MEIAS esportivas", size: "U", qty: 3 },
          { product_id: "shirt", name: "Camisa", size: "M", qty: 3 },
        ],
      },
      { id: "return-1", original_order_id: "sale-1", type: "DEVOLUCAO" },
    ],
    [
      { order_id: "return-1", kind: "ENTRADA", product_id: "shirt", size: "M", qty: 1 },
      { order_id: "return-1", kind: "ENTRADA", product_id: "shirt", size: "M", qty: 1 },
      { order_id: "sale-1", kind: "SAIDA", product_id: "shirt", size: "M", qty: 3 },
    ],
  );

  expect(rows[0]).toMatchObject({
    soldUnits: 6,
    excludedSockUnits: 3,
    eligibleUnits: 3,
    discountedReturnUnits: 2,
    commissionableUnits: 1,
  });
  expect(summarizeCommissionReport(rows)).toMatchObject({
    ordersAnalyzed: 1,
    zeroCommissionOrders: 0,
    commissionTotal: 2,
  });
});
