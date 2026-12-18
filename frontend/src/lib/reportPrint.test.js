import {
  buildReconciliationHtml,
  buildReportHtml,
  buildShelfLabelsHtml,
  escapeReportHtml,
  summarizeBy,
  sumValues,
} from "./reportPrint";

describe("reportPrint", () => {
  it("subtotais por grupo fecham com o total geral, centavo a centavo", () => {
    const rows = [
      { vendor: "Ana", amount: 10.1 },
      { vendor: "Ana", amount: 0.2 },
      { vendor: "Bruno", amount: 33.33 },
      { vendor: "", amount: 1 },
    ];
    const { groups, total } = summarizeBy(rows, (row) => row.vendor, (row) => row.amount);
    expect(groups).toEqual([
      { label: "Ana", count: 2, total: 10.3 },
      { label: "Bruno", count: 1, total: 33.33 },
      { label: "Sem identificação", count: 1, total: 1 },
    ]);
    expect(total).toBe(44.63);
    expect(total).toBe(sumValues(rows, (row) => row.amount));
  });

  it("relatório tem faixa da marca, cartões, subtotal e rodapé de página", () => {
    const html = buildReportHtml({
      title: "Comissões",
      subtitle: "Período: maio",
      cards: [{ label: "total", value: "R$ 10,00" }],
      sections: [{
        title: "Detalhe",
        headers: ["Vendedor", "Valor"],
        aligns: ["left", "right"],
        rows: [["Ana", "R$ 10,00"]],
        footerRows: [["Total", "R$ 10,00"]],
      }],
      emittedAt: new Date(2026, 4, 10, 9, 30),
    });
    expect(html).toContain("LOKAL <span>MILITAR</span>");
    expect(html).toContain("Emitido em 10/05/2026 às 09:30");
    expect(html).toContain('content:"Página " counter(page)');
    expect(html).toContain('class="subtotal"');
    expect(html).toContain("@media screen and (max-width:640px)");
  });

  it("escapa HTML dos dados do relatório", () => {
    expect(escapeReportHtml('<script>"x"</script>')).toBe("&lt;script&gt;&quot;x&quot;&lt;/script&gt;");
    const html = buildReportHtml({
      title: "Teste",
      sections: [{ headers: ["Nome"], rows: [["<b>Ana</b>"]] }],
    });
    expect(html).not.toContain("<b>Ana</b>");
    expect(html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
  });

  it("conferência cega não mostra a quantidade do sistema", () => {
    const rows = [
      { product_id: "p1", name: "FARDA", sku: "02001", cat: "Fardamento", size: "M", stock: 235 },
      { product_id: "p1", name: "FARDA", sku: "02001", cat: "Fardamento", size: "G", stock: 140 },
    ];
    const blind = buildReconciliationHtml(rows, { blind: true });
    expect(blind).toContain("contagem cega");
    expect(blind).not.toContain("235");
    expect(blind).not.toContain("140");
    expect(blind).toContain("Responsável pela contagem");

    const open = buildReconciliationHtml(rows);
    expect(open).toContain("235");
    expect(open).toContain("Sistema");
  });

  it("etiquetas mantêm a grade física e a marca padronizada", () => {
    const html = buildShelfLabelsHtml([{ name: "COTURNO", cat: "Calçados", size: "42", sku: "01001", shelf: "A1" }]);
    expect(html).toContain("63.5mm");
    expect(html).toContain("38.1mm");
    expect(html).toContain("LOKAL <span>MILITAR</span>");
    expect(html).toContain("TAM. 42");
  });
});
