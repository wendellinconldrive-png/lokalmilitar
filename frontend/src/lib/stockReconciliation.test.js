import {
  groupReconciliationRows,
  parseReconciliationDraft,
  reconciliationDivergences,
  reconciliationDraftKey,
  reconciliationProgress,
  serializeReconciliationDraft,
} from "./stockReconciliation";

const rows = [
  { id: "1:P", name: "Farda", sku: "02001", size: "P", stock: 10, cat: "Fardamento", subcategory: "EB" },
  { id: "1:M", name: "Farda", sku: "02001", size: "M", stock: 5, cat: "Fardamento", subcategory: "EB" },
  { id: "2:42", name: "Coturno", sku: "01001", size: "42", stock: 3, cat: "Calçados", subcategory: "" },
  { id: "3:U", name: "Cinto", sku: "03001", size: "U", stock: 7, cat: "-", subcategory: "" },
];

describe("stock conference grouping", () => {
  it("groups by category/subcategory with counted progress", () => {
    const groups = groupReconciliationRows(rows, { "1:P": "9", "2:42": "0" });
    expect(groups.map((g) => [g.name, g.counted, g.total])).toEqual([
      ["Fardamento", 1, 2], ["Calçados", 1, 1], ["Sem categoria", 0, 1],
    ]);
    expect(groups[0].subcategories[0].name).toBe("EB");
  });

  it("search crosses categories and drops empty groups", () => {
    const groups = groupReconciliationRows(rows, {}, "coturno");
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe("Calçados");
  });

  it("progress counts explicit zero, ignores blanks", () => {
    expect(reconciliationProgress(rows, { "1:P": "", "1:M": "0", "2:42": "3" }))
      .toEqual({ counted: 2, total: 4 });
  });

  it("divergences show system vs counted and flag invalid", () => {
    const divs = reconciliationDivergences(rows, { "1:P": "12", "1:M": "0", "2:42": "-1" });
    expect(divs.map((d) => [d.id, d.diff, d.invalid])).toEqual([
      ["1:P", 2, false], ["1:M", -5, false], ["2:42", null, true],
    ]);
  });
});

describe("stock conference draft", () => {
  it("round-trips filled quantities and drops blanks", () => {
    const raw = serializeReconciliationDraft({ "1:P": "9", "1:M": "", "2:42": "0" }, 1000);
    expect(parseReconciliationDraft(raw, 2000).quantities).toEqual({ "1:P": "9", "2:42": "0" });
  });

  it("empty draft serializes to null (nothing to restore)", () => {
    expect(serializeReconciliationDraft({ "1:P": " " })).toBeNull();
    expect(parseReconciliationDraft(null)).toBeNull();
    expect(parseReconciliationDraft("not json")).toBeNull();
  });

  it("expires after 7 days and keys by user", () => {
    const raw = serializeReconciliationDraft({ "1:P": "9" }, 0);
    expect(parseReconciliationDraft(raw, 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(reconciliationDraftKey({ id: "u1" })).toContain("u1");
    expect(reconciliationDraftKey(null)).toContain("anon");
  });
});
