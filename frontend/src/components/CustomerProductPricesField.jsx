import React, { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, formatBRL } from "@/lib/api";
import ProductSearchSelect from "@/components/ProductSearchSelect";
import { addRowSectionFromFocus, focusFieldByTestId, isAddRowShortcut } from "@/lib/addRowShortcut";

// Lista de preços específicos deste cliente: produto + valor dele.
// Ao criar pedido para o cliente, o item já vem com esse preço
// (editável na hora); sem preço específico, vale o padrão do produto.
export default function CustomerProductPricesField({ editing, setEditing }) {
  const [products, setProducts] = useState([]);
  const prices = editing.product_prices || [];

  useEffect(() => {
    let active = true;
    api.get("/products")
      .then(({ data }) => { if (active) setProducts(data); })
      .catch(() => { if (active) setProducts([]); });
    return () => { active = false; };
  }, []);

  const setPrices = (next) => setEditing({ ...editing, product_prices: next });
  const addPriceRow = () => {
    const index = prices.length;
    setPrices([...prices, { product_id: "", price: 0 }]);
    focusFieldByTestId(`customer-price-product-${index}`);
  };
  // Ctrl+Mais dentro da lista de preços cria outra linha de preço;
  // fora dela, nada acontece (zoom do navegador normal).
  useEffect(() => {
    const handleShortcut = (event) => {
      if (!isAddRowShortcut(event)) return;
      if (addRowSectionFromFocus(event.target)?.section !== "customer-prices") return;
      event.preventDefault();
      addPriceRow();
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  });
  const patchRow = (index, patch) => setPrices(
    prices.map((entry, current) => (current === index ? { ...entry, ...patch } : entry)),
  );

  const chooseProduct = (index, productId) => {
    if (prices.some((entry, current) => current !== index && entry.product_id === productId)) {
      toast.error("Esse produto já está na lista de preços deste cliente");
      return;
    }
    const product = products.find((item) => item.id === productId);
    patchRow(index, {
      product_id: productId,
      // Começa no preço padrão; ele ajusta para o valor do cliente.
      price: prices[index]?.price > 0 ? prices[index].price : product?.price || 0,
    });
  };

  return (
    <div className="space-y-2" data-testid="customer-product-prices" data-add-row-section="customer-prices">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-neutral-500">
          Preço de cada produto só para este cliente. No pedido, o item já
          vem com esse valor (dá para editar na hora).
        </p>
        <button
          type="button"
          className="lm-btn lm-btn-outline shrink-0 !px-2 !py-1 !text-xs"
          onClick={addPriceRow} title="Atalho: Ctrl + Mais (+) dentro da lista de preços"
          data-testid="customer-add-product-price"
        >
          <Plus size={14} /> Preço
        </button>
      </div>
      {prices.length === 0 && (
        <p className="text-xs text-neutral-500">
          Nenhum preço específico: vale o preço padrão dos produtos.
        </p>
      )}
      {prices.map((entry, index) => {
        const product = products.find((item) => item.id === entry.product_id);
        return (
          <div key={index} className="grid grid-cols-[1fr_110px_auto] items-end gap-2">
            <ProductSearchSelect
              products={products}
              value={entry.product_id}
              onChange={(productId) => chooseProduct(index, productId)}
              placeholder="Buscar produto..."
              inputClassName="lm-input"
              testid={`customer-price-product-${index}`}
            />
            <label className="block">
              <span className="mb-1 block text-[10px] leading-tight text-neutral-600">
                Preço dele (R$){product ? ` · padrão ${formatBRL(product.price)}` : ""}
              </span>
              <input
                className="lm-input"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={entry.price ?? 0}
                onChange={(event) => patchRow(index, { price: Number(event.target.value) })}
                aria-label={`Preço específico do item ${index + 1} em reais`}
                data-testid={`customer-price-value-${index}`}
              />
            </label>
            <button
              type="button"
              className="pb-2 text-red-700"
              onClick={() => setPrices(prices.filter((_, current) => current !== index))}
              aria-label={`Remover preço específico ${index + 1}`}
              data-testid={`customer-price-remove-${index}`}
            >
              <Trash2 size={16} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
