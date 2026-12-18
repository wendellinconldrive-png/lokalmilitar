import {
  customerSpecificPrice,
  repriceItemsForCustomer,
  resolveOrderItemPrice,
} from "./customerPricing";

const product = { id: "p1", name: "Farda", price: 200, commission: 5 };
const otherProduct = { id: "p2", name: "Gandola", price: 120 };
const customer = {
  id: "c1",
  name: "Loja parceira",
  product_prices: [{ product_id: "p1", price: 150 }],
};
const productsById = { p1: product, p2: otherProduct };

describe("customerPricing", () => {
  test("preço específico do cliente vence o padrão do produto", () => {
    expect(customerSpecificPrice(customer, "p1")).toBe(150);
    expect(resolveOrderItemPrice(customer, product)).toEqual({
      price: 150,
      specific: true,
    });
  });

  test("sem preço específico cai para o preço padrão", () => {
    expect(customerSpecificPrice(customer, "p2")).toBeNull();
    expect(resolveOrderItemPrice(customer, otherProduct)).toEqual({
      price: 120,
      specific: false,
    });
    expect(resolveOrderItemPrice(null, product)).toEqual({
      price: 200,
      specific: false,
    });
    expect(resolveOrderItemPrice({ product_prices: [] }, product).price).toBe(200);
  });

  test("preço específico zero é respeitado (não vira padrão)", () => {
    const free = { product_prices: [{ product_id: "p1", price: 0 }] };
    expect(resolveOrderItemPrice(free, product)).toEqual({
      price: 0,
      specific: true,
    });
  });

  test("trocar o cliente repreça linha automática e preserva edição manual", () => {
    const items = [
      { product_id: "p1", qty: 1, unit_price: 200 },
      { product_id: "p2", qty: 1, unit_price: 99 },
      { product_id: "", qty: 1, unit_price: 0 },
    ];
    const repriced = repriceItemsForCustomer(items, null, customer, productsById);
    expect(repriced[0].unit_price).toBe(150);
    // 99 foi editado na mão (diferente do padrão 120): não sobrescreve.
    expect(repriced[1].unit_price).toBe(99);
    expect(repriced[2]).toEqual(items[2]);

    const backToDefault = repriceItemsForCustomer(
      repriced,
      customer,
      null,
      productsById,
    );
    expect(backToDefault[0].unit_price).toBe(200);
  });
});
