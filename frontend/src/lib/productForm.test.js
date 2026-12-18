import { buildProductPayload, expandLegacyMeasurements, formatMeasurements, measurementNames, validateMeasurements, validateProductGrade } from "./productForm";

describe("buildProductPayload", () => {
  it("does not resend stock balances when editing a product", () => {
    const payload = buildProductPayload({
      id: "product-1",
      name: "Farda",
      sku: "F1",
      stock_min: 2,
      sizes: [
        { size: "G", stock: 140, stock_min: 0 },
        { size: "M", stock: 236, stock_min: 0 },
      ],
    });

    expect(payload.sizes).toEqual([
      { size: "G", stock_min: 2 },
      { size: "M", stock_min: 2 },
    ]);
    expect(payload.stock_min).toBeUndefined();
  });

  it("keeps initial stock when creating a product", () => {
    const payload = buildProductPayload({
      name: "Farda",
      sku: "F1",
      stock_min: 1,
      sizes: [{ size: "G", stock: 5 }],
    });

    expect(payload.sizes).toEqual([{ size: "G", stock: 5, stock_min: 1 }]);
  });
});

describe("validateProductGrade", () => {
  it("rejects duplicate sizes ignoring case", () => {
    expect(validateProductGrade({
      stock_min: 0,
      sizes: [{ size: "XG", stock: 1 }, { size: "Xg", stock: 2 }],
    })).toMatch(/duplicado/);
  });

  it("rejects fractional or negative initial stock", () => {
    expect(validateProductGrade({
      stock_min: 0,
      sizes: [{ size: "G", stock: 1.5 }],
    })).toMatch(/inteiro/);
    expect(validateProductGrade({
      stock_min: 0,
      sizes: [{ size: "G", stock: -1 }],
    })).toMatch(/inteiro/);
  });

  it("accepts a valid grade", () => {
    expect(validateProductGrade({
      id: "product-1",
      stock_min: 2,
      sizes: [{ size: "G", stock: 140 }, { size: "M", stock: 236 }],
    })).toBeNull();
  });
});

describe("measurements", () => {
  const grade = [{ size: "P" }, { size: "M" }, { size: "G" }];

  it("payload mantém a medida de cada tamanho e limpa linhas em branco", () => {
    const payload = buildProductPayload({
      name: "Calça",
      sku: "C1",
      stock_min: 0,
      sizes: grade,
      measurements: [
        { size: "P", name: " Cintura ", value: "80", unit: "cm" },
        { size: "M", name: "Cintura", value: "84", unit: "cm" },
        { size: "G", name: "", value: "", unit: "cm" },
        { size: "G", name: "Gancho", value: "30" },
      ],
    });
    expect(payload.measurements).toEqual([
      { size: "P", name: "Cintura", value: "80", unit: "cm" },
      { size: "M", name: "Cintura", value: "84", unit: "cm" },
      { size: "G", name: "Gancho", value: "30", unit: "cm" },
    ]);
  });

  it("medida antiga sem tamanho vira base de todos os tamanhos", () => {
    const expanded = expandLegacyMeasurements(
      [
        { name: "Cintura", value: "82", unit: "cm" },
        { size: "M", name: "Cintura", value: "86", unit: "cm" },
      ],
      grade,
    );
    expect(expanded).toEqual([
      { size: "P", name: "Cintura", value: "82", unit: "cm" },
      { size: "M", name: "Cintura", value: "86", unit: "cm" },
      { size: "G", name: "Cintura", value: "82", unit: "cm" },
    ]);
    // Sem grade, a medida antiga fica como está (nada se perde).
    expect(expandLegacyMeasurements([{ name: "Cintura", value: "82" }], []))
      .toEqual([{ size: "", name: "Cintura", value: "82", unit: "cm" }]);
  });

  it("valida medida incompleta, duplicada no tamanho e tamanho fora da grade", () => {
    expect(validateMeasurements({ sizes: grade, measurements: [{ size: "P", name: "Cintura", value: "" }] }))
      .toMatch(/nome e o valor/);
    expect(validateMeasurements({
      sizes: grade,
      measurements: [
        { size: "P", name: "Cintura", value: "80" },
        { size: "P", name: "cintura", value: "81" },
      ],
    })).toMatch(/duplicada no tamanho P/);
    // Mesmo nome em tamanhos diferentes é o esperado.
    expect(validateMeasurements({
      sizes: grade,
      measurements: [
        { size: "P", name: "Cintura", value: "80" },
        { size: "M", name: "Cintura", value: "84" },
      ],
    })).toBeNull();
    expect(validateMeasurements({
      sizes: grade,
      measurements: [{ size: "XG", name: "Cintura", value: "92" }],
    })).toMatch(/não está na grade/);
    expect(validateMeasurements({ sizes: grade, measurements: [] })).toBeNull();
  });

  it("formata agrupado por tamanho e lista nomes reaproveitáveis", () => {
    const product = {
      sizes: grade,
      measurements: [
        { size: "P", name: "Cintura", value: "80", unit: "cm" },
        { size: "P", name: "Quadril", value: "96", unit: "cm" },
        { size: "M", name: "Cintura", value: "84", unit: "cm" },
      ],
    };
    expect(formatMeasurements(product))
      .toBe("P: Cintura 80 cm · Quadril 96 cm | M: Cintura 84 cm");
    expect(measurementNames(product.measurements)).toEqual(["Cintura", "Quadril"]);
    expect(formatMeasurements({})).toBe("");
  });
});
