import {
  measurementsShareFileName,
  measurementsShareList,
  measurementsShareMessage,
  measurementsShareLayout,
  measurementsShareTable,
} from "./productMeasurementsShare";

describe("productMeasurementsShare", () => {
  const product = {
    name: "Calça Farda Mod. Novo E.B",
    sku: "02011",
    price: 200,
    sizes: [{ size: "P" }, { size: "M" }, { size: "G" }],
    measurements: [
      { size: "P", name: " Cintura ", value: "80", unit: "cm" },
      { size: "P", name: "Quadril", value: "96" },
      { size: "M", name: "Cintura", value: "84", unit: "cm" },
      { size: "M", name: "Quadril", value: "100", unit: "cm" },
      { size: "G", name: "Cintura", value: "88", unit: "cm" },
      { size: "G", name: "", value: "10", unit: "cm" },
      { size: "G", name: "Gancho", value: "", unit: "cm" },
    ],
  };

  test("lista só medidas completas por tamanho, com unidade padrão cm", () => {
    expect(measurementsShareList(product)).toEqual([
      { size: "P", name: "Cintura", value: "80", unit: "cm" },
      { size: "P", name: "Quadril", value: "96", unit: "cm" },
      { size: "M", name: "Cintura", value: "84", unit: "cm" },
      { size: "M", name: "Quadril", value: "100", unit: "cm" },
      { size: "G", name: "Cintura", value: "88", unit: "cm" },
    ]);
    expect(measurementsShareList({})).toEqual([]);
    expect(measurementsShareList(null)).toEqual([]);
  });

  test("tabela tamanho × medidas na ordem da grade", () => {
    const { names, rows } = measurementsShareTable(product);
    expect(names).toEqual(["Cintura", "Quadril"]);
    expect(rows.map((row) => row.size)).toEqual(["P", "M", "G"]);
    expect(rows[0].values.Cintura.value).toBe("80");
    expect(rows[1].values.Quadril.value).toBe("100");
    expect(rows[2].values.Quadril).toBeUndefined();
  });

  test("medida antiga sem tamanho vira base de todos na imagem", () => {
    const { rows } = measurementsShareTable({
      sizes: [{ size: "P" }, { size: "M" }],
      measurements: [{ name: "Cintura", value: "82", unit: "cm" }],
    });
    expect(rows.map((row) => [row.size, row.values.Cintura.value]))
      .toEqual([["P", "82"], ["M", "82"]]);
  });

  test("layout paisagem cabe 6 medidas × 7 tamanhos sem cortar coluna", () => {
    const names = ["CINTURA", "QUADRIL", "GANCHO", "PANTURRILHA", "LARGURA DA COXA", "COMPRIMENTO"];
    const rows = ["PP", "P", "M", "G", "GG", "XG", "XXG"].map((size) => ({ size, values: {} }));
    const layout = measurementsShareLayout(names, rows);
    expect(layout.width).toBeGreaterThanOrEqual(1280);
    const tableWidth = layout.sizeColumnWidth + names.length * layout.measureColumnWidth;
    expect(tableWidth).toBeLessThanOrEqual(layout.width - 96);
    // "PANTURRILHA" (11 letras) cabe na coluna no tamanho da fonte do cabeçalho
    expect(layout.measureColumnWidth).toBeGreaterThan(11 * layout.headerFontSize * 0.62);
    expect(layout.valueFontSize).toBeLessThan(30);
  });

  test("layout continua paisagem com poucas medidas e fonte menor com muitas", () => {
    expect(measurementsShareLayout(["Cintura"], [{ size: "M" }]).width).toBe(960);
    const many = measurementsShareLayout(Array.from({ length: 10 }, (_, i) => `Medida ${i}`), []);
    expect(many.width).toBeLessThanOrEqual(1680);
    expect(many.headerFontSize).toBeLessThan(measurementsShareLayout(["Cintura"], []).headerFontSize);
    expect(many.sizeColumnWidth + 10 * many.measureColumnWidth).toBeLessThanOrEqual(many.width - 96);
  });

  test("nome do arquivo e mensagem de compartilhamento", () => {
    expect(measurementsShareFileName(product)).toBe("medidas-02011-lokal-militar.jpg");
    expect(measurementsShareMessage(product)).toBe(
      "Medidas · Calça Farda Mod. Novo E.B · Lokal Militar",
    );
  });
});
