import { sortBySku } from "./utils";

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));

const formatQty = (value) => {
  const qty = Number(value || 0);
  return Number.isInteger(qty) ? qty.toLocaleString("pt-BR") : String(qty).replace(".", ",");
};

const piecesLabel = (qty) => `${formatQty(qty)} ${qty === 1 ? "peça" : "peças"}`;

// Nome do produto zerado na linha agrupada: título legível sem desfazer siglas.
const zeroProductLabel = (name) => {
  const text = String(name || "").trim();
  if (!text || text !== text.toUpperCase()) return text;
  return text.split(/\s+/).map((word) => (
    /[./]/.test(word) || ["PMERJ", "EB"].includes(word)
      ? word
      : word.charAt(0) + word.slice(1).toLowerCase()
  )).join(" ");
};

const sizeLabel = (size) => (/^unico$/i.test(String(size || "").trim()) ? "Único" : String(size ?? ""));

// Agrupa as linhas (já filtradas pela tela) por categoria e produto, sem
// mudar o escopo dos dados: só reorganiza para a apresentação em grade.
export function summarizeStockPrint(rows) {
  const products = new Map();
  sortBySku(rows || []).forEach((row) => {
    const id = row.product_id || row.id || `${row.sku || ""}:${row.name || ""}`;
    if (!products.has(id)) {
      products.set(id, {
        id,
        name: row.name || "",
        sku: row.sku || "",
        cat: row.cat && row.cat !== "-" ? row.cat : "Sem categoria",
        variants: [],
        total: 0,
      });
    }
    const product = products.get(id);
    product.variants.push(row);
    product.total += Number(row.stock || 0);
  });

  const categories = new Map();
  products.forEach((product) => {
    if (!categories.has(product.cat)) {
      categories.set(product.cat, { name: product.cat, products: [], zeroProducts: [], subtotal: 0 });
    }
    const category = categories.get(product.cat);
    category.subtotal += product.total;
    if (product.total > 0) category.products.push(product);
    else category.zeroProducts.push(product);
  });

  const list = rows || [];
  return {
    categories: [...categories.values()],
    totalPieces: list.reduce((sum, row) => sum + Number(row.stock || 0), 0),
    productsWithStock: [...products.values()].filter((product) => product.total > 0).length,
    totalProducts: products.size,
    zeroSizes: list.filter((row) => Number(row.stock || 0) <= 0).length,
    lowSizes: list.filter((row) => Number(row.stock || 0) > 0 && Number(row.stock || 0) <= 2).length,
  };
}

const gradeCell = (row) => {
  const qty = Number(row.stock || 0);
  if (qty === 0) return `<td class="qty zero">—</td>`;
  if (qty < 0) return `<td class="qty negative">${escapeHtml(formatQty(qty))}</td>`;
  if (qty <= 2) return `<td class="qty low">${escapeHtml(formatQty(qty))}</td>`;
  return `<td class="qty">${escapeHtml(formatQty(qty))}</td>`;
};

export function buildStockPrintHtml(rows, { title = "Estoque", emittedAt = new Date() } = {}) {
  const summary = summarizeStockPrint(rows);
  const emitted = emittedAt instanceof Date ? emittedAt : new Date(emittedAt);
  const emittedLabel = emitted.toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).replace(",", " às");

  const sections = summary.categories.map((category) => `
    <section class="category">
      <h2>${escapeHtml(category.name)} <span>${escapeHtml(piecesLabel(category.subtotal))}</span></h2>
      ${category.products.map((product) => `
        <article class="product">
          <div class="product-head">
            <h3>${escapeHtml(product.name)}${product.sku ? ` <span class="sku">SKU ${escapeHtml(product.sku)}</span>` : ""}</h3>
            <strong>${escapeHtml(piecesLabel(product.total))}</strong>
          </div>
          <table class="grade">
            <thead><tr>${product.variants.map((row) => `<th>${escapeHtml(sizeLabel(row.size))}</th>`).join("")}</tr></thead>
            <tbody><tr>${product.variants.map(gradeCell).join("")}</tr></tbody>
          </table>
        </article>`).join("")}
      ${category.zeroProducts.length ? `<p class="zero-list"><strong>Sem estoque (${category.zeroProducts.length}):</strong> ${category.zeroProducts.map((product) => escapeHtml(zeroProductLabel(product.name))).join(" · ")}</p>` : ""}
    </section>`).join("");

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>LOKAL MILITAR — ${escapeHtml(title)}</title>
<style>
  @page{size:A4 portrait;margin:12mm 15mm 14mm;
    @bottom-left{content:"LOKAL MILITAR — ${escapeHtml(title)}";font:7.5pt Arial,sans-serif;color:#6B7280}
    @bottom-right{content:"Página " counter(page);font:7.5pt Arial,sans-serif;color:#6B7280}}
  *{box-sizing:border-box}
  body{margin:0;color:#111;font-family:Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .head{background:#111;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:16px;padding:10px 14px}
  .brand{font-size:20px;font-weight:800;letter-spacing:.4px;white-space:nowrap}
  .brand span{color:#7AC74F}
  .head-meta{text-align:right;font-size:10px;line-height:1.45;color:#D1D5DB}
  .head-meta strong{color:#fff;font-size:11px}
  .cards{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid #E5E7EB;background:#F3F4F6;margin-top:12px}
  .card{text-align:center;padding:8px 4px;border-left:1px solid #E5E7EB}
  .card:first-child{border-left:0}
  .card b{display:block;font-size:17px;line-height:1.15}
  .card span{font-size:9px;color:#6B7280}
  .legend{font-size:9px;color:#6B7280;margin:6px 0 2px}
  .legend .low-sample{color:#92400E;font-weight:bold}
  .category h2{font-size:13px;color:#4A5D23;margin:14px 0 5px}
  .category h2 span{font-size:9.5px;font-weight:normal;color:#6B7280}
  .product{break-inside:avoid;page-break-inside:avoid;margin-bottom:8px}
  .product-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
  .product-head h3{font-size:11px;margin:0}
  .product-head .sku{font-size:8.5px;font-weight:normal;color:#6B7280}
  .product-head strong{font-size:11px;color:#4A5D23;white-space:nowrap}
  table.grade{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:2px}
  .grade th,.grade td{border:1px solid #E5E7EB;text-align:center;padding:3px 1px}
  .grade th{background:#F3F4F6;color:#6B7280;font-size:8.5px;font-weight:normal}
  .grade td.qty{font-size:11.5px;font-weight:bold}
  .grade td.zero{color:#C4C9D1}
  .grade td.low{background:#FEF3C7;color:#92400E}
  .grade td.negative{background:#FDECEC;color:#991B1B}
  .zero-list{font-size:9.5px;color:#6B7280;line-height:1.5;margin:2px 0 0}
  .empty{font-size:11px;color:#6B7280;margin-top:18px;text-align:center}
  .footer{display:none}
  @media screen and (max-width:640px){
    body{padding:10px}
    .head{flex-direction:column;align-items:flex-start;gap:4px}
    .head-meta{text-align:left}
    .cards{grid-template-columns:repeat(2,1fr)}
    .card:nth-child(3){border-left:0}
    .card{border-top:1px solid #E5E7EB}
    .card:nth-child(-n+2){border-top:0}
    .grade th{font-size:7.5px}
    .grade td.qty{font-size:10px}
    .product-head h3{font-size:10px}
  }
  @media print{body{padding:0}}
</style></head><body>
  <header class="head">
    <div class="brand">LOKAL <span>MILITAR</span></div>
    <div class="head-meta"><strong>${escapeHtml(title)}</strong><br>Emitido em ${escapeHtml(emittedLabel)}</div>
  </header>
  <div class="cards">
    <div class="card"><b>${escapeHtml(formatQty(summary.totalPieces))}</b><span>peças no total</span></div>
    <div class="card"><b>${summary.productsWithStock} de ${summary.totalProducts}</b><span>produtos com estoque</span></div>
    <div class="card"><b>${summary.zeroSizes}</b><span>tamanhos zerados</span></div>
    <div class="card"><b>${summary.lowSizes}</b><span>tamanhos com 1–2 peças</span></div>
  </div>
  <p class="legend">Legenda: <b>—</b> tamanho zerado · <span class="low-sample">fundo âmbar</span> = só 1 ou 2 peças, atenção · produtos totalmente zerados ficam agrupados no fim de cada categoria</p>
  ${sections || '<p class="empty">Nenhum item de estoque para exibir.</p>'}
  <script>window.onload=()=>window.print()</script>
</body></html>`;
}
