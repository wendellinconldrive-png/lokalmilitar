import { getStockHistoryRows } from "./stockHistory";

describe("getStockHistoryRows", () => {
  it("consolidates item movements and compares their total with the separated sale", () => {
    const rows = getStockHistoryRows(
      [
        { id: "movement-1", order_id: "order-1", product_id: "product-1", product_name: "Bota", size: "42", kind: "SAIDA", qty: 4, created_at: "2026-10-29T16:00:00" },
        { id: "movement-2", order_id: "order-1", product_id: "product-1", product_name: "Bota", size: "42", kind: "SAIDA", qty: 2, created_at: "2026-10-29T16:01:00" },
      ],
      [{
        id: "order-1",
        number: 4,
        status: "Entregue",
        items: [
          { product_id: "product-1", name: "Bota", size: "42", qty: 4 },
          { product_id: "product-1", name: "Bota", size: "42", qty: 2 },
        ],
      }],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      qty: 6,
      expectedQty: 6,
      groupedCount: 2,
      reconciliation: "matched",
      order_number: 4,
    });
  });

  it("flags extra and missing stock movements against stock-applied sales", () => {
    const rows = getStockHistoryRows(
      [{
        id: "movement-1",
        order_id: "order-1",
        product_id: "product-1",
        product_name: "Bota",
        size: "42",
        kind: "SAIDA",
        qty: 6,
      }],
      [{
        id: "order-1",
        number: 4,
        status: "Retirado",
        items: [{ product_id: "product-1", name: "Bota", size: "42", qty: 4 }],
      }, {
        id: "order-2",
        number: 5,
        status: "Entregue",
        fulfilled_at: "2026-10-29T16:05:00",
        items: [{ product_id: "product-2", name: "Calça", size: "M", qty: 3 }],
      }],
    );

    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ order_id: "order-1", qty: 6, expectedQty: 4, reconciliation: "mismatch" }),
      expect.objectContaining({ order_id: "order-2", kind: "SEM_BAIXA", qty: 0, expectedQty: 3, reconciliation: "missing" }),
    ]));
  });

  it("ignores annotated orders and expects stock movements for separated orders", () => {
    const rows = getStockHistoryRows(
      [],
      [{
        id: "annotated",
        status: "Anotado",
        items: [{ product_id: "product-1", name: "Bota", size: "42", qty: 1 }],
      }, {
        id: "separated",
        status: "Separado",
        items: [{ product_id: "product-2", name: "Calça", size: "M", qty: 2 }],
      }],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      order_id: "separated",
      kind: "SEM_BAIXA",
      expectedQty: 2,
    });
  });

  it("keeps ignored order movements in history without comparing them to current stock", () => {
    const rows = getStockHistoryRows(
      [{
        id: "preserved-movement",
        order_id: "order-1",
        product_id: "product-1",
        product_name: "Bota",
        size: "42",
        kind: "SAIDA",
        qty: 2,
        stock_sync_ignored: true,
      }],
      [{
        id: "order-1",
        number: 4,
        status: "Anotado",
        items: [{ product_id: "product-1", name: "Bota", size: "42", qty: 2 }],
      }],
    );

    expect(rows).toEqual([
      expect.objectContaining({
        id: "preserved-movement",
        qty: 2,
        expectedQty: null,
        reconciliation: null,
      }),
    ]);
  });

  it("does not combine an ignored movement with a later active movement for the same order", () => {
    const rows = getStockHistoryRows(
      [{
        id: "new-movement",
        order_id: "order-1",
        product_id: "product-1",
        product_name: "Bota",
        size: "42",
        kind: "SAIDA",
        qty: 2,
      }, {
        id: "old-movement",
        order_id: "order-1",
        product_id: "product-1",
        product_name: "Bota",
        size: "42",
        kind: "SAIDA",
        qty: 2,
        stock_sync_ignored: true,
      }],
      [{
        id: "order-1",
        number: 4,
        status: "Separado",
        items: [{ product_id: "product-1", name: "Bota", size: "42", qty: 2 }],
      }],
    );

    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "new-movement", qty: 2, expectedQty: 2, reconciliation: "matched" }),
      expect.objectContaining({ id: "old-movement", qty: 2, expectedQty: null, reconciliation: null }),
    ]));
  });

  it("labels returned products from completed orders as returned", () => {
    const rows = getStockHistoryRows(
      [
        {
          id: "return-movement",
          order_id: "order-1",
          product_id: "product-1",
          product_name: "Bota",
          size: "42",
          kind: "ENTRADA",
          qty: 1,
          reason: "Devolução pedido #4",
        },
        {
          id: "manual-entry",
          order_id: null,
          product_id: "product-2",
          product_name: "Camisa",
          size: "M",
          kind: "ENTRADA",
          qty: 3,
        },
      ],
      [{
        id: "order-1",
        number: 4,
        status: "Entregue",
        items: [],
        returned_items: [{ product_id: "product-1", name: "Bota", size: "42", qty: 1 }],
      }],
    );

    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "return-movement", kind: "DEVOLVIDO", qty: 1 }),
      expect.objectContaining({ id: "manual-entry", kind: "ENTRADA", qty: 3 }),
    ]));
  });

  it("labels stock reconciliation movements as balance without changing their direction", () => {
    const rows = getStockHistoryRows([
      {
        id: "reconciliation-entry",
        product_id: "product-1",
        product_name: "Bota",
        size: "42",
        kind: "ENTRADA",
        qty: 2,
        previous_quantity: 2,
        quantity_after: 4,
        reason: "Ajuste por conferência de estoque",
      },
      {
        id: "reconciliation-exit",
        product_id: "product-2",
        product_name: "Calça",
        size: "M",
        kind: "SAIDA",
        qty: 1,
        previous_quantity: 5,
        quantity_after: 4,
        reason: "Ajuste por conferência de estoque",
      },
      {
        id: "manual-entry",
        kind: "ENTRADA",
        qty: 1,
        reason: "Compra",
      },
    ], []);

    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "reconciliation-entry", kind: "ENTRADA", historyKind: "BALANCO", previous_quantity: 2, quantity_after: 4 }),
      expect.objectContaining({ id: "reconciliation-exit", kind: "SAIDA", historyKind: "BALANCO" }),
      expect.objectContaining({ id: "manual-entry", kind: "ENTRADA", historyKind: "ENTRADA" }),
    ]));
  });
  it("keeps reversed originals and reversals visible without counting them as active sales", () => {
    const rows = getStockHistoryRows(
      [
        {
          id: "sale-movement",
          order_id: "order-1",
          product_id: "product-1",
          product_name: "Bota",
          size: "42",
          kind: "SAIDA",
          qty: 2,
          previous_quantity: 5,
          quantity_after: 3,
          created_by_name: "Wendel",
          reversed_at: "2026-12-16T12:00:00",
          reversed_by_name: "Admin",
          created_at: "2026-12-16T11:00:00",
        },
        {
          id: "reversal-movement",
          order_id: "order-1",
          product_id: "product-1",
          product_name: "Bota",
          size: "42",
          kind: "ESTORNO",
          qty: 2,
          previous_quantity: 3,
          quantity_after: 5,
          created_by_name: "Admin",
          reversal_of: "sale-movement",
          created_at: "2026-12-16T12:00:00",
        },
      ],
      [{
        id: "order-1",
        number: 4,
        status: "Cancelado",
        items: [{ product_id: "product-1", name: "Bota", size: "42", qty: 2 }],
      }],
    );

    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "sale-movement",
        isReversed: true,
        expectedQty: null,
        reconciliation: null,
        created_by_name: "Wendel",
        previous_quantity: 5,
        quantity_after: 3,
      }),
      expect.objectContaining({
        id: "reversal-movement",
        kind: "ESTORNO",
        historyKind: "ESTORNO",
        isReversal: true,
        expectedQty: null,
        reconciliation: null,
      }),
    ]));
    expect(rows.some((row) => row.kind === "SEM_BAIXA")).toBe(false);
  });

  it("does not attribute one balance or user to grouped movements", () => {
    const rows = getStockHistoryRows(
      [
        { id: "m1", order_id: "order-1", product_id: "p1", size: "G", kind: "SAIDA", qty: 1, previous_quantity: 5, quantity_after: 4, created_by_name: "A" },
        { id: "m2", order_id: "order-1", product_id: "p1", size: "G", kind: "SAIDA", qty: 1, previous_quantity: 4, quantity_after: 3, created_by_name: "B" },
      ],
      [{ id: "order-1", status: "Separado", items: [{ product_id: "p1", size: "G", qty: 2 }] }],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      qty: 2,
      groupedCount: 2,
      previous_quantity: null,
      quantity_after: null,
      created_by_name: null,
    });
  });

  it("keeps legacy movements without user or balance readable", () => {
    const rows = getStockHistoryRows([
      { id: "legacy", product_id: "p1", product_name: "Bota", size: "42", kind: "ENTRADA", qty: 3 },
    ], []);
    expect(rows[0]).toMatchObject({ id: "legacy", kind: "ENTRADA", qty: 3, groupedCount: 1 });
    expect(rows[0].created_by_name).toBeUndefined();
    expect(rows[0].previous_quantity).toBeUndefined();
  });
});
