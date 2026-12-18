// Helpers puros do compartilhamento das medidas de um produto (JPEG
// para o cliente), no mesmo padrão da grade/estoque: só nome do produto
// e medidas — nada de preço, custo ou comissão.

export function measurementsShareList(product) {
  return (product?.measurements || [])
    .map((entry) => ({
      name: String(entry?.name || "").trim(),
      value: String(entry?.value || "").trim(),
      unit: String(entry?.unit || "cm").trim() || "cm",
    }))
    .filter((entry) => entry.name && entry.value);
}

const fileBase = (product) => String(product?.sku || product?.name || "produto")
  .normalize("NFD")
  .replace(/[̀-ͯ]/g, "")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "") || "produto";

export function measurementsShareFileName(product) {
  return `medidas-${fileBase(product)}-lokal-militar.jpg`;
}

export function measurementsShareMessage(product) {
  return ["Medidas", product?.name?.trim(), "Lokal Militar"]
    .filter(Boolean)
    .join(" · ");
}
