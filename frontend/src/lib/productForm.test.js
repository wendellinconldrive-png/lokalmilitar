import { buildProductPayload, formatMeasurements, validateMeasurements, validateProductGrade } from "./productForm";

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
  it("payload limpa linhas em branco e mantém nome/valor/unidade", () => {
    const payload = buildProductPayload({
      name: "Calça",
      sku: "C1",
      stock_min: 0,
      sizes: [],
      measurements: [
        { name: " Cintura ", value: "82", unit: "cm" },
        { name: "", value: "", unit: "cm" },
        { name: "Gancho", value: "28" },
      ],
    });
    expect(payload.measurements).toEqual([
      { name: "Cintura", value: "82", unit: "cm" },
      { name: "Gancho", value: "28", unit: "cm" },
    ]);
  });

  it("valida medida incompleta ou duplicada", () => {
    expect(validateMeasurements({ measurements: [{ name: "Cintura", value: "" }] })).toMatch(/nome e o valor/);
    expect(validateMeasurements({
      measurements: [
        { name: "Cintura", value: "82" },
        { name: "cintura", value: "84" },
      ],
    })).toMatch(/duplicada/);
    expect(validateMeasurements({ measurements: [] })).toBeNull();
  });

  it("formata para exibição na tela do produto", () => {
    expect(formatMeasurements({
      measurements: [
        { name: "Cintura", value: "82", unit: "cm" },
        { name: "Quadril", value: "98", unit: "cm" },
      ],
    })).toBe("Cintura: 82 cm · Quadril: 98 cm");
    expect(formatMeasurements({})).toBe("");
  });
});
