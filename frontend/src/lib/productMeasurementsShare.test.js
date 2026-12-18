import {
  measurementsShareFileName,
  measurementsShareList,
  measurementsShareMessage,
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

  test("nome do arquivo e mensagem de compartilhamento", () => {
    expect(measurementsShareFileName(product)).toBe("medidas-02011-lokal-militar.jpg");
    expect(measurementsShareMessage(product)).toBe(
      "Medidas · Calça Farda Mod. Novo E.B · Lokal Militar",
    );
  });
});
