import { buildStockPrintHtml, summarizeStockPrint } from "./stockPrint";

const rows = [
  { product_id: "p1", sku: "01002", name: "COYOTE AIRSTEP C/Z", cat: "Calçados", size: "36", stock: 8 },
  { product_id: "p1", sku: "01002", name: "COYOTE AIRSTEP C/Z", cat: "Calçados", size: "37", stock: 1 },
  { product_id: "p1", sku: "01002", name: "COYOTE AIRSTEP C/Z", cat: "Calçados", size: "38", stock: 0 },
  { product_id: "p2", sku: "01001", name: "BLACK AIRSTEP C/Z", cat: "Calçados", size: "36", stock: 0 },
  { product_id: "p2", sku: "01001", name: "BLACK AIRSTEP C/Z", cat: "Calçados", size: "37", stock: 0 },
  { product_id: "p3", sku: "02001", name: "FARDA MODELO NOVO E.B - UNISSEX", cat: "Fardamento", size: "M", stock: 235 },
  { product_id: "p3", sku: "02001", name: "FARDA MODELO NOVO E.B - UNISSEX", cat: "Fardamento", size: "G", stock: 2 },
  // Mesmo SKU de outro produto: continua sendo um produto separado na grade.
  { product_id: "p4", sku: "01015", name: "JUNGLE GREEN - AIRSTEP", cat: "Calçados", size: "43", stock: 1 },
  { product_id: "p5", sku: "01015", name: "COYOTE MASTER S/Z", cat: "Calçados", size: "44", stock: 2 },
  { product_id: "p6", sku: "03021", name: "MEIA PRETA", cat: "Calçados", size: "UNICO", stock: 180 },
];

describe("summarizeStockPrint", () => {
  it("resume peças, produtos com estoque, tamanhos zerados e baixos", () => {
    const summary = summarizeStockPrint(rows);
    expect(summary.totalPieces).toBe(429);
    expect(summary.productsWithStock).toBe(5);
    expect(summary.totalProducts).toBe(6);
    expect(summary.zeroSizes).toBe(3);
    expect(summary.lowSizes).toBe(4);
  });

  it("agrupa por categoria com subtotal e separa produtos zerados", () => {
    const summary = summarizeStockPrint(rows);
    const calcados = summary.categories.find((category) => category.name === "Calçados");
    expect(calcados.subtotal).toBe(192);
    expect(calcados.zeroProducts.map((product) => product.name)).toEqual(["BLACK AIRSTEP C/Z"]);
    expect(calcados.products.map((product) => product.name)).toContain("JUNGLE GREEN - AIRSTEP");
    expect(calcados.products.map((product) => product.name)).toContain("COYOTE MASTER S/Z");
  });
});

describe("buildStockPrintHtml", () => {
  const html = buildStockPrintHtml(rows, { emittedAt: new Date(2026, 11, 16, 16, 25) });

  it("monta cabeçalho, resumo e legenda sem valores monetários", () => {
    expect(html).toContain("LOKAL <span>MILITAR</span>");
    expect(html).toContain("Emitido em 16/12/2026 às 16:25");
    expect(html).toContain("429");
    expect(html).toContain("5 de 6");
    expect(html).toContain("fundo âmbar");
    expect(html).not.toContain("R$");
  });

  it("mostra grade em colunas com total, zero discreto e âmbar para 1–2 peças", () => {
    expect(html).toContain("COYOTE AIRSTEP C/Z");
    expect(html).toContain("SKU 01002");
    expect(html).toContain("9 peças");
    expect(html).toContain('<td class="qty zero">—</td>');
    expect(html).toContain('<td class="qty low">1</td>');
    expect(html).toContain('<td class="qty low">2</td>');
    expect(html).toContain("Único");
  });

  it("agrupa produto zerado numa linha só, sem grade", () => {
    expect(html).toContain("Sem estoque (1):</strong> Black Airstep C/Z");
    expect(html).not.toContain("<h3>BLACK AIRSTEP C/Z");
  });

  it("escapa HTML dos cadastros e trata lista vazia", () => {
    const escaped = buildStockPrintHtml([
      { product_id: "x", sku: "1", name: "<script>alert(1)</script>", cat: "A&B", size: "M", stock: 3 },
    ]);
    expect(escaped).not.toContain("<script>alert(1)</script>");
    expect(escaped).toContain("&lt;script&gt;");
    expect(buildStockPrintHtml([])).toContain("Nenhum item de estoque para exibir.");
  });
});
