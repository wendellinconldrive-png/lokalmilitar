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

// Layout paisagem da imagem de medidas: largura cresce com o número
// de medidas e a fonte diminui quando são muitas, para a tabela
// tamanho × medidas caber inteira, sem coluna cortada. Cabeçalhos
// quebram em duas linhas (nunca cortam a palavra).
export function measurementsShareLayout(names = [], rows = []) {
  const columns = Math.max(1, names.length);
  const sizeColumnWidth = 150;
  const measureColumnWidth = columns <= 3 ? 210 : columns <= 5 ? 185 : columns <= 7 ? 175 : 150;
  const contentWidth = sizeColumnWidth + columns * measureColumnWidth;
  const width = Math.min(1680, Math.max(960, contentWidth + 96));
  const scale = Math.min(1, (width - 96) / contentWidth);
  return {
    width,
    sizeColumnWidth: Math.round(sizeColumnWidth * scale),
    measureColumnWidth: Math.round(measureColumnWidth * scale),
    headerFontSize: columns > 7 ? 18 : columns > 5 ? 20 : 22,
    valueFontSize: columns > 7 ? 22 : columns > 5 ? 25 : columns > 3 ? 27 : 30,
    sizeFontSize: columns > 5 ? 26 : 30,
    cellPaddingY: rows.length > 8 ? 12 : 15,
    cellPaddingX: 10,
  };
}
