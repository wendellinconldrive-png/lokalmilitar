import { mergeDuplicateItems, orderDraftKey, orderTotals, parseOrderDraft } from "./orderForm";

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
