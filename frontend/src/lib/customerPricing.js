// Preço específico por cliente: preço inicial do item no pedido.
//
// Ao selecionar o produto, o valor unitário já vem com o preço daquele
// cliente para aquele produto; sem preço específico, vem o preço padrão
// do produto. Continua editável na hora, como sempre foi. A comissão
// segue a regra atual (valor fixo por unidade do produto).

export const customerSpecificPrice = (customer, productId) => {
  if (!customer || !productId) return null;
  const entry = (customer.product_prices || []).find(
    (item) => item.product_id === productId,
  );
  if (!entry) return null;
  const price = Number(entry.price);
  return Number.isFinite(price) && price >= 0 ? price : null;
};

export const resolveOrderItemPrice = (customer, product) => {
  if (!product) return { price: 0, specific: false };
  const specific = customerSpecificPrice(customer, product.id);
  if (specific !== null) return { price: specific, specific: true };
  return { price: Number(product.price || 0), specific: false };
};

// Ao trocar o cliente com itens já lançados, repreça só as linhas que
// ainda estão no preço "automático" do cliente anterior (específico ou
// padrão). Preço editado na mão nunca é sobrescrito.
export const repriceItemsForCustomer = (items, previousCustomer, nextCustomer, productsById) => (
  (items || []).map((item) => {
    const product = productsById?.[item.product_id];
    if (!product) return item;
    const previousPrice = resolveOrderItemPrice(previousCustomer, product).price;
    if (Number(item.unit_price) !== previousPrice) return item;
    return {
      ...item,
      unit_price: resolveOrderItemPrice(nextCustomer, product).price,
    };
  })
);
