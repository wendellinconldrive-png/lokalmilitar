import { parseOrderMessage } from "./orderMessageParser";

const customers = [
  { id: "bruno", name: "Bruno Paracambi" },
  { id: "bruna", name: "Bruna Paracambi" },
];
const products = [
  {
    id: "uniforme",
    name: "Farda Operacional",
    sku: "FAR-01",
    price: 120,
    commission: 2,
    sizes: [{ size: "PP" }, { size: "P" }, { size: "M" }, { size: "G" }],
  },
];

describe("parseOrderMessage", () => {
  test("matches the customer, plural product keyword, sizes, and quantities", () => {
    const result = parseOrderMessage(
      "Bruno Paracambi\n04 fardas PP\n04 fardas P\n06 fardas M\n03 fardas G",
      customers,
      products,
    );

    expect(result.customer.id).toBe("bruno");
    expect(result.items.map(({ size, qty, unit_price }) => [size, qty, unit_price])).toEqual([
      ["PP", 4, 120],
      ["P", 4, 120],
      ["M", 6, 120],
      ["G", 3, 120],
    ]);
    expect(result.issues).toEqual([]);
  });

  test("reports ambiguous customers and skips unknown product lines", () => {
    const result = parseOrderMessage(
      "Paracambi\n2 fardas P\n1 botas 42",
      customers,
      products,
    );

    expect(result.customer).toBeNull();
    expect(result.items).toHaveLength(1);
    expect(result.issues).toEqual([
      'Mais de um cliente corresponde a "Paracambi".',
      'Produto não reconhecido na linha "1 botas 42".',
    ]);
  });

  test("returns an issue for empty input", () => {
    expect(parseOrderMessage(" \n ", customers, products)).toEqual({
      customer: null,
      items: [],
      issues: ["Cole a mensagem do pedido."],
    });
  });
});
