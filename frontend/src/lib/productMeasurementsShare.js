// Helpers puros do compartilhamento das medidas de um produto (JPEG
// para o cliente), no mesmo padrão da grade/estoque: só nome do produto
// e medidas por tamanho — nada de preço, custo ou comissão.
import { expandLegacyMeasurements } from "./productForm";

export function measurementsShareList(product) {
  return expandLegacyMeasurements(product?.measurements, product?.sizes)
    .filter((entry) => entry.name && entry.value);
}

// Tabela tamanho × medidas para a imagem: linhas na ordem da grade,
// colunas com os nomes usados (na ordem em que aparecem). Medidas
// antigas sem tamanho viram base de todos os tamanhos (migração suave).
export function measurementsShareTable(product) {
  const entries = measurementsShareList(product);
  const names = [];
  entries.forEach((entry) => {
    if (!names.some((name) => name.toLocaleLowerCase() === entry.name.toLocaleLowerCase())) {
      names.push(entry.name);
    }
  });
  const rows = [];
  entries.forEach((entry) => {
    let row = rows.find((item) => item.size === entry.size);
    if (!row) {
      row = { size: entry.size, values: {} };
      rows.push(row);
    }
    const column = names.find(
      (name) => name.toLocaleLowerCase() === entry.name.toLocaleLowerCase(),
    );
    row.values[column] = entry;
  });
  return { names, rows };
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
