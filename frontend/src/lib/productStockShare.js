// Helpers puros do compartilhamento de grade/estoque de um produto (JPEG
// para o cliente). Nada de custo/comissão/estoque mínimo/preço aqui: a
// imagem mostra só tamanhos e quantidades.

export function stockShareSizes(product) {
  return (product?.sizes || [])
    .filter((item) => item && String(item.size ?? "").trim() !== "")
    .map((item) => {
      const qty = Math.max(0, Math.trunc(Number(item.stock) || 0));
      return { size: String(item.size), qty, soldOut: qty <= 0 };
    });
}

export function stockShareTotal(product) {
  return stockShareSizes(product).reduce((sum, item) => sum + item.qty, 0);
}

export function stockShareFileName(product) {
  const base = String(product?.sku || product?.name || "produto")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "produto";
  return `grade-${base}-lokal-militar.jpg`;
}

export function stockShareMessage(product) {
  return ["Grade/estoque", product?.name?.trim(), "Lokal Militar"]
    .filter(Boolean)
    .join(" · ");
}

export function formatStockShareTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `Estoque em ${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
