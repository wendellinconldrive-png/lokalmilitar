import { applySizeGrade, gradeQuantitiesFromItems, mergeDuplicateItems, newIdempotencyKey, orderDraftKey, orderTotals, parseOrderDraft } from "./orderForm";

describe("orderTotals", () => {
  it("never returns a negative total and flags discount above subtotal", () => {
    const totals = orderTotals([{ qty: 2, unit_price: 130 }], 300);
    expect(totals.subtotal).toBe(260);
    expect(totals.total).toBe(0);
    expect(totals.discount).toBe(260);
    expect(totals.discountExceedsSubtotal).toBe(true);
    expect(totals.pieces).toBe(2);
  });

  it("computes a normal total", () => {
    const totals = orderTotals(
      [{ qty: 2, unit_price: 100 }, { qty: 1, unit_price: 50 }],
      30,
    );
    expect(totals).toMatchObject({ subtotal: 250, discount: 30, total: 220, pieces: 3 });
    expect(totals.discountExceedsSubtotal).toBe(false);
  });
});

describe("mergeDuplicateItems", () => {
  it("sums quantities for the same product+size keeping the first price", () => {
    const { items, mergedCount } = mergeDuplicateItems([
      { product_id: "p1", size: "M", qty: 2, unit_price: 100 },
      { product_id: "p1", size: "G", qty: 1, unit_price: 100 },
      { product_id: "p1", size: "M", qty: 3, unit_price: 90 },
      { product_id: "", size: "", qty: 1, unit_price: 0 },
    ]);
    expect(mergedCount).toBe(1);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ size: "M", qty: 5, unit_price: 100 });
  });
});

describe("order draft", () => {
  it("keys drafts per user and mode", () => {
    expect(orderDraftKey({ id: "u1" }, undefined)).toBe("lokal-order-draft:u1:pedidos");
    expect(orderDraftKey({ email: "a@b.c" }, "trocas")).toBe("lokal-order-draft:a@b.c:trocas");
  });

  it("rejects expired, malformed or edit drafts", () => {
    const now = Date.now();
    expect(parseOrderDraft(null, now)).toBeNull();
    expect(parseOrderDraft("{oops", now)).toBeNull();
    expect(parseOrderDraft(JSON.stringify({ savedAt: now - 8 * 86400000, editing: { items: [] } }), now)).toBeNull();
    expect(parseOrderDraft(JSON.stringify({ savedAt: now, editing: { id: "x", items: [] } }), now)).toBeNull();
    expect(parseOrderDraft(JSON.stringify({ savedAt: now, editing: { items: [] } }), now)).not.toBeNull();
  });
});

describe("size grade", () => {
  const product = {
    id: "p1", name: "Farda", sku: "F1", price: 130, commission: 2,
    sizes: [{ size: "PP", stock: 9 }, { size: "P", stock: 5 }, { size: "M", stock: 0 }, { size: "G", stock: 7 }],
  };

  it("reads current quantities per size for the product", () => {
    expect(gradeQuantitiesFromItems([
      { product_id: "p1", size: "M", qty: 2 },
      { product_id: "p1", size: "G", qty: 1 },
      { product_id: "p2", size: "M", qty: 9 },
    ], "p1")).toEqual({ M: 2, G: 1 });
  });

  it("generates lines only for qty > 0, merging with existing and keeping their price", () => {
    const items = applySizeGrade([
      { product_id: "p1", name: "Farda", size: "M", qty: 1, unit_price: 120, commission_value: 3 },
      { product_id: "p2", name: "Boné", size: "U", qty: 1, unit_price: 50 },
      { product_id: "p1", name: "Farda", size: "", qty: 1, unit_price: 130 },
    ], product, { PP: "4", P: 0, M: 6, G: "" });
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ product_id: "p2" });
    expect(items[1]).toMatchObject({ size: "PP", qty: 4, unit_price: 130, commission_value: 2 });
    expect(items[2]).toMatchObject({ size: "M", qty: 6, unit_price: 120, commission_value: 3 });
  });

  it("zeroing every size removes the product lines but keeps others", () => {
    const items = applySizeGrade([
      { product_id: "p1", size: "M", qty: 2, unit_price: 130 },
      { product_id: "p2", size: "U", qty: 1, unit_price: 50 },
    ], product, { M: 0 });
    expect(items).toEqual([{ product_id: "p2", size: "U", qty: 1, unit_price: 50 }]);
  });
});

describe("newIdempotencyKey", () => {
  it("generates distinct keys in the backend-accepted format", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/);
  });
});
