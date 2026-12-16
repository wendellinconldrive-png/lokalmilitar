import {
  formatStockShareTimestamp,
  stockShareFileName,
  stockShareMessage,
  stockShareSizes,
  stockShareTotal,
} from "./productStockShare";

const product = {
  name: "FARDA MODELO NOVO",
  sku: "FARDA-01",
  cost: 80,
  price: 150,
  commission: 5,
  sizes: [
    { size: "PP", stock: 12, stock_min: 2 },
    { size: "P", stock: 8, stock_min: 2 },
    { size: "M", stock: 0, stock_min: 2 },
    { size: "G", stock: -3, stock_min: 2 },
    { size: "", stock: 99, stock_min: 0 },
    { size: "GG", stock: "4", stock_min: 2 },
  ],
};

describe("stockShareSizes", () => {
  it("normaliza quantidades, marca esgotados e ignora tamanho vazio", () => {
    expect(stockShareSizes(product)).toEqual([
      { size: "PP", qty: 12, soldOut: false },
      { size: "P", qty: 8, soldOut: false },
      { size: "M", qty: 0, soldOut: true },
      { size: "G", qty: 0, soldOut: true },
      { size: "GG", qty: 4, soldOut: false },
    ]);
  });

  it("não expõe custo, comissão, preço nem estoque mínimo", () => {
    for (const item of stockShareSizes(product)) {
      expect(Object.keys(item).sort()).toEqual(["qty", "size", "soldOut"]);
    }
  });

  it("produto sem grade retorna lista vazia", () => {
    expect(stockShareSizes({})).toEqual([]);
    expect(stockShareSizes(null)).toEqual([]);
  });
});

describe("stockShareTotal", () => {
  it("soma só quantidades positivas", () => {
    expect(stockShareTotal(product)).toBe(24);
    expect(stockShareTotal(null)).toBe(0);
  });
});

describe("stockShareFileName / Message", () => {
  it("gera nome de arquivo a partir do SKU", () => {
    expect(stockShareFileName(product)).toBe("grade-farda-01-lokal-militar.jpg");
    expect(stockShareFileName({ name: "Calça Tática" })).toBe("grade-calca-tatica-lokal-militar.jpg");
    expect(stockShareFileName({})).toBe("grade-produto-lokal-militar.jpg");
  });

  it("monta a mensagem de compartilhamento", () => {
    expect(stockShareMessage(product)).toBe("Grade/estoque · FARDA MODELO NOVO · Lokal Militar");
  });
});

describe("formatStockShareTimestamp", () => {
  it("formata data/hora da consulta", () => {
    expect(formatStockShareTimestamp(new Date(2026, 11, 16, 9, 5))).toBe("Estoque em 16/12/2026 09:05");
  });
});
