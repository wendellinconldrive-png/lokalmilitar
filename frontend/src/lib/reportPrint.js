// Base comum de impressão dos relatórios do Lokal Militar, no mesmo padrão
// visual do PDF de estoque (PR #19): faixa preta com a marca, cartões de
// resumo, subtotais que conferem com o resumo, rodapé com página/emissão e
// leitura boa no celular e no impresso.
//
// O pedido A4 e o JPEG de WhatsApp NÃO usam esta base de propósito: aquele
// layout é a visualização do cliente e não muda (decisão do Wendel).

export const escapeReportHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));

export const roundCents = (value) => Math.round((Number(value) || 0) * 100) / 100;

export const sumValues = (rows, valueOf) => roundCents(
  (rows || []).reduce((sum, row) => sum + (Number(valueOf(row)) || 0), 0),
);

// Agrupa e soma por chave, devolvendo subtotais ordenados por rótulo.
// O total geral é a soma dos subtotais (centavo a centavo), para o resumo
// sempre conferir com as seções do relatório.
export function summarizeBy(rows, labelOf, valueOf) {
  const groups = new Map();
  (rows || []).forEach((row) => {
    const label = String(labelOf(row) ?? "").trim() || "Sem identificação";
    const group = groups.get(label) || { label, count: 0, total: 0 };
    group.count += 1;
    group.total = roundCents(group.total + (Number(valueOf(row)) || 0));
    groups.set(label, group);
  });
  const list = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  return { groups: list, total: roundCents(list.reduce((sum, group) => sum + group.total, 0)) };
}

const emittedLabel = (emittedAt) => {
  const date = emittedAt instanceof Date ? emittedAt : new Date(emittedAt || Date.now());
  return date.toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).replace(",", " às");
};

const cellHtml = (cell, align) => {
  const isObject = cell && typeof cell === "object" && !Array.isArray(cell);
  const value = isObject ? cell.value : cell;
  const className = [align === "right" ? "num" : align === "center" ? "center" : "", isObject ? cell.className || "" : ""]
    .filter(Boolean).join(" ");
  return `<td${className ? ` class="${escapeReportHtml(className)}"` : ""}>${escapeReportHtml(value ?? "—")}</td>`;
};

const sectionHtml = (section) => {
  const headers = section.headers || [];
  const aligns = section.aligns || [];
  const rows = section.rows || [];
  const body = rows.length
    ? rows.map((row) => `<tr>${row.map((cell, index) => cellHtml(cell, aligns[index])).join("")}</tr>`).join("")
    : `<tr><td colspan="${Math.max(headers.length, 1)}" class="empty">${escapeReportHtml(section.empty || "Nenhum registro encontrado.")}</td></tr>`;
  const footers = (section.footerRows || []).map((row) => (
    `<tr class="subtotal">${row.map((cell, index) => cellHtml(cell, aligns[index])).join("")}</tr>`
  )).join("");
  return `
  <section class="report-section">
    ${section.title ? `<h2>${escapeReportHtml(section.title)}${section.titleNote ? ` <span>${escapeReportHtml(section.titleNote)}</span>` : ""}</h2>` : ""}
    ${section.note ? `<p class="note">${escapeReportHtml(section.note)}</p>` : ""}
    <div class="table-wrap"><table>
      ${headers.length ? `<thead><tr>${headers.map((header, index) => `<th${aligns[index] ? ` class="${aligns[index] === "right" ? "num" : "center"}"` : ""}>${escapeReportHtml(header)}</th>`).join("")}</tr></thead>` : ""}
      <tbody>${body}</tbody>
      ${footers ? `<tfoot>${footers}</tfoot>` : ""}
    </table></div>
  </section>`;
};

// sections: [{ title, titleNote, note, headers, aligns, rows, footerRows, empty }]
// cards: [{ label, value }]
export function buildReportHtml({
  title,
  subtitle = "",
  cards = [],
  sections = [],
  landscape = false,
  emittedAt = new Date(),
  autoPrint = true,
} = {}) {
  const emitted = emittedLabel(emittedAt);
  const cardHtml = cards.length ? `
  <div class="cards" style="grid-template-columns:repeat(${Math.min(cards.length, 4)},1fr)">
    ${cards.map((card) => `<div class="card"><b>${escapeReportHtml(card.value)}</b><span>${escapeReportHtml(card.label)}</span></div>`).join("")}
  </div>` : "";
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>LOKAL MILITAR — ${escapeReportHtml(title)}</title>
<style>
  @page{size:A4 ${landscape ? "landscape" : "portrait"};margin:12mm 15mm 14mm;
    @bottom-left{content:"LOKAL MILITAR — ${escapeReportHtml(title)} · Emitido em ${escapeReportHtml(emitted)}";font:7.5pt Arial,sans-serif;color:#6B7280}
    @bottom-right{content:"Página " counter(page) " de " counter(pages);font:7.5pt Arial,sans-serif;color:#6B7280}}
  *{box-sizing:border-box}
  body{margin:0;color:#111;font-family:Arial,Helvetica,sans-serif;font-size:11px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .head{background:#111;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:16px;padding:10px 14px}
  .brand{font-size:20px;font-weight:800;letter-spacing:.4px;white-space:nowrap}
  .brand span{color:#7AC74F}
  .head-meta{text-align:right;font-size:10px;line-height:1.45;color:#D1D5DB}
  .head-meta strong{color:#fff;font-size:11px}
  .subtitle{font-size:10.5px;color:#374151;margin:10px 0 0}
  .cards{display:grid;border:1px solid #E5E7EB;background:#F3F4F6;margin-top:12px}
  .card{text-align:center;padding:8px 4px;border-left:1px solid #E5E7EB}
  .card:first-child{border-left:0}
  .card b{display:block;font-size:16px;line-height:1.15;font-variant-numeric:tabular-nums}
  .card span{font-size:9px;color:#6B7280}
  .report-section h2{font-size:13px;color:#4A5D23;margin:16px 0 5px}
  .report-section h2 span{font-size:9.5px;font-weight:normal;color:#6B7280}
  .note{font-size:9.5px;color:#6B7280;margin:2px 0 6px;line-height:1.45}
  .table-wrap{overflow-x:auto}
  table{width:100%;border-collapse:collapse}
  thead{display:table-header-group}
  tr{break-inside:avoid;page-break-inside:avoid}
  th{background:#111;color:#E9DFC6;font-size:9px;letter-spacing:.5px;text-transform:uppercase;text-align:left;padding:5px 7px}
  td{border-bottom:1px solid #E5E7EB;padding:5px 7px;vertical-align:top}
  tbody tr:nth-child(even) td{background:#F9FAF7}
  td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  td.center,th.center{text-align:center}
  td.empty{text-align:center;color:#6B7280;padding:14px}
  td.attention{background:#FEF3C7 !important;color:#92400E;font-weight:bold}
  td.divergent{background:#FDECEC !important;color:#991B1B;font-weight:bold}
  tfoot td{background:#EEF1E1;font-weight:bold;color:#354017;border-top:2px solid #4A5D23}
  .signatures{display:grid;grid-template-columns:1fr 1fr;gap:48px;margin-top:44px;font-size:10px;text-align:center;color:#444}
  .signatures div{border-top:1px solid #111;padding-top:5px}
  @media screen and (max-width:640px){
    body{padding:10px;font-size:10.5px}
    .head{flex-direction:column;align-items:flex-start;gap:4px}
    .head-meta{text-align:left}
    .cards{grid-template-columns:repeat(2,1fr) !important}
    .card{border-top:1px solid #E5E7EB}
    .card:nth-child(-n+2){border-top:0}
    .card:nth-child(odd){border-left:0}
    th{font-size:8px;padding:4px 5px}
    td{padding:4px 5px}
  }
  @media print{body{padding:0}.table-wrap{overflow:visible}}
</style></head><body>
  <header class="head">
    <div class="brand">LOKAL <span>MILITAR</span></div>
    <div class="head-meta"><strong>${escapeReportHtml(title)}</strong><br>Emitido em ${escapeReportHtml(emitted)}</div>
  </header>
  ${subtitle ? `<p class="subtitle">${escapeReportHtml(subtitle)}</p>` : ""}
  ${cardHtml}
  ${sections.map(sectionHtml).join("")}
  ${autoPrint ? "<script>window.onload=()=>window.print()</script>" : ""}
</body></html>`;
}

// Folha de conferência em grade por produto, igual ao PDF de estoque.
// blind=true esconde a quantidade do sistema (contagem cega).
export function buildReconciliationHtml(rows, { blind = false, emittedAt = new Date() } = {}) {
  const products = new Map();
  (rows || []).forEach((row) => {
    const id = row.product_id || row.id || `${row.sku || ""}:${row.name || ""}`;
    if (!products.has(id)) products.set(id, { name: row.name || "", sku: row.sku || "", cat: row.cat || "", variants: [] });
    products.get(id).variants.push(row);
  });
  const sections = [...products.values()].map((product) => ({
    title: product.name,
    titleNote: [product.sku ? `SKU ${product.sku}` : "", product.cat && product.cat !== "-" ? product.cat : ""].filter(Boolean).join(" · "),
    headers: blind ? ["Tamanho", "Contagem física"] : ["Tamanho", "Sistema", "Contagem física"],
    aligns: blind ? ["center", "center"] : ["center", "center", "center"],
    rows: product.variants.map((row) => (blind
      ? [row.size, { value: "", className: "count-cell" }]
      : [row.size, row.stock, { value: "", className: "count-cell" }])),
  }));
  const html = buildReportHtml({
    title: blind ? "Conferência de estoque (contagem cega)" : "Conferência de estoque",
    subtitle: blind
      ? "Conte sem olhar o sistema: anote a quantidade física de cada tamanho. Zero físico deve ser anotado como 0."
      : "Anote a quantidade física de cada tamanho. Zero físico deve ser anotado como 0.",
    cards: [
      { label: "produtos", value: products.size },
      { label: "tamanhos para contar", value: (rows || []).length },
    ],
    sections,
    emittedAt,
  });
  return html.replace("</body>", `
  <div class="signatures"><div>Responsável pela contagem</div><div>Conferido por</div></div>
  <style>.count-cell{height:26px;min-width:90px;background:#fff !important}</style>
</body>`);
}

// Etiquetas de prateleira no padrão da marca, mantendo a grade física
// 63,5 × 38,1 mm (3 por linha em A4).
export function buildShelfLabelsHtml(rows) {
  const labels = (rows || []).map((row) => `
    <article class="shelf-label">
      <div class="label-brand">LOKAL <span>MILITAR</span></div>
      <div class="label-name">${escapeReportHtml(row.name)}</div>
      <div class="label-category">${escapeReportHtml(row.cat && row.cat !== "-" ? row.cat : "")}</div>
      <div class="label-details"><span class="label-size">TAM. ${escapeReportHtml(row.size)}</span></div>
      <div class="label-footer">
        <span>SKU: ${escapeReportHtml(row.sku)}</span>
        <span>PRAT.: ${escapeReportHtml(row.shelf || "—")}</span>
      </div>
    </article>`).join("");
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Etiquetas de prateleira</title>
    <style>
      @page{size:A4 portrait;margin:7mm}
      *{box-sizing:border-box}
      body{margin:0;color:#111;font-family:Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .label-sheet{display:grid;grid-template-columns:repeat(3,63.5mm);grid-auto-rows:38.1mm;column-gap:2.5mm;row-gap:0}
      .shelf-label{height:38.1mm;padding:2.5mm;border:.25mm solid #555;display:flex;flex-direction:column;overflow:hidden;break-inside:avoid}
      .label-brand{font-size:7pt;letter-spacing:1.2px;font-weight:800;color:#111;border-bottom:.45mm solid #111;padding-bottom:1mm}
      .label-brand span{color:#4A5D23}
      .label-name{font-size:11pt;font-weight:800;line-height:1.1;margin-top:1.4mm;max-height:8mm;overflow:hidden}
      .label-category{font-size:7pt;color:#555;margin-top:.7mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .label-details{display:flex;align-items:center;margin-top:auto}
      .label-size{font-size:10pt;font-weight:800}
      .label-footer{display:flex;justify-content:space-between;gap:2mm;margin-top:1mm;padding-top:1mm;border-top:.2mm solid #aaa;font-size:6.5pt;white-space:nowrap}
    </style></head><body><main class="label-sheet">${labels}</main>
    <script>window.onload=()=>window.print()</script></body></html>`;
}
