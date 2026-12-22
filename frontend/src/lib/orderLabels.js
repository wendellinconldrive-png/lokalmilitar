// Identificações A5 do pedido agrupado (ex.: pedido #174 do Zanata):
// uma etiqueta por pessoa a partir das observações agrupadas por nome,
// duas etiquetas por folha A5, com a logo da loja e sem valores.
// A impressão abre em janela própria com @page A5 para não conflitar
// com o @page A4 global do pedido do cliente.

import { escapeReportHtml } from "./reportPrint.js";
import { LOGO_DATA_URL } from "./logoData.js";

const SIZES = new Set(["PP", "P", "M", "G", "GG", "XG", "XGG", "EG", "EGG"]);
const GENDERS = new Set(["MASCULINA", "FEMININO", "FEMININA", "MASCULINO", "UNISSEX"]);

const cleanLine = (line) => String(line || "").replace(/\*/g, "").replace(/\s+/g, " ").trim();

// "2 Fardas completas XG" -> { qty: 2, description: "Fardas completas", size: "XG" }
// "01 farda M Masculina" -> { qty: 1, description: "farda Masculina", size: "M" }
export function parseLabelItemLine(line) {
  const text = cleanLine(line);
  if (!text) return null;
  const match = text.match(/^(\d+)\s*(?:x|×)?\s+(.+)$/i);
  const qty = match ? Number(match[1]) : 1;
  let rest = (match ? match[2] : text).trim();
  let size = "";
  const tokens = rest.split(" ");
  const last = (tokens[tokens.length - 1] || "").toUpperCase();
  const beforeLast = (tokens[tokens.length - 2] || "").toUpperCase();
  if (tokens.length > 1 && (SIZES.has(last) || /^\d{2}$/.test(last))) {
    size = last;
    rest = tokens.slice(0, -1).join(" ");
  } else if (tokens.length > 2 && GENDERS.has(last) && SIZES.has(beforeLast)) {
    size = beforeLast;
    rest = [...tokens.slice(0, -2), tokens[tokens.length - 1]].join(" ");
  }
  return { qty, description: rest.trim(), size };
}

export const labelItemToLine = (item) => [
  `${item.qty || 1}x`,
  item.description || item.name || "",
  item.size || "",
].filter(Boolean).join(" ").trim();

// Lê as observações agrupadas por pessoa. Blocos separados por linha em
// branco; 1ª linha = pessoa, demais = itens (precisam começar com a
// quantidade, como no molde que o Wendel usa). Nomes repetidos são
// fundidos. Sem blocos reconhecíveis, cai para uma etiqueta única com o
// cliente e os itens do pedido.
export function parseOrderLabels(order) {
  const notes = String(order?.notes || "").trim();
  const groups = new Map();
  if (notes) {
    notes.split(/\n\s*\n/).forEach((block) => {
      const lines = block.split("\n").map(cleanLine).filter(Boolean);
      if (lines.length < 2) return;
      const [person, ...itemLines] = lines;
      if (/^\d/.test(person)) return;
      if (!itemLines.every((line) => /^\d+\s*(?:x|×)?\s+\S/i.test(line))) return;
      const key = person.toLocaleUpperCase("pt-BR");
      if (!groups.has(key)) groups.set(key, { name: person, items: [] });
      itemLines.forEach((line) => {
        const item = parseLabelItemLine(line);
        if (item) groups.get(key).items.push(item);
      });
    });
  }
  if (groups.size > 0) return [...groups.values()];
  return [{
    name: order?.customer_name || "Cliente",
    items: (order?.items || []).map((item) => ({
      qty: Number(item.qty || 1),
      description: item.name || "",
      size: item.size || "",
    })),
  }];
}

const nameFontSize = (name) => {
  const length = String(name || "").length;
  if (length <= 12) return 30;
  if (length <= 18) return 25;
  if (length <= 24) return 21;
  return 17;
};

const itemFontSize = (count) => {
  if (count <= 2) return 16;
  if (count <= 4) return 13.5;
  if (count <= 6) return 11.5;
  return 9.5;
};

const labelHtml = ({ orderNumber, customerName, label }) => {
  const items = (label.items || []).filter((item) => item && (item.description || item.name));
  const fontSize = itemFontSize(items.length);
  return `
  <article class="label">
    <div class="label-logo"><img src="${LOGO_DATA_URL}" alt="Lokal Militar"></div>
    <div class="label-order">PEDIDO #${escapeReportHtml(orderNumber)} &nbsp;·&nbsp; ${escapeReportHtml(String(customerName || "").toUpperCase())}</div>
    <div class="label-name" style="font-size:${nameFontSize(label.name)}pt">${escapeReportHtml(String(label.name || "").toUpperCase())}</div>
    <div class="label-rule"></div>
    <div class="label-items" style="font-size:${fontSize}pt">
      ${items.map((item) => `
      <div class="label-item">
        <span class="label-qty">${escapeReportHtml(item.qty || 1)}×</span>
        <span class="label-desc">${escapeReportHtml(item.description || item.name)}</span>
        ${item.size ? `<span class="label-size">${escapeReportHtml(item.size)}</span>` : ""}
      </div>`).join("")}
    </div>
    <div class="label-footer">Identificação de material — conferir na entrega</div>
  </article>`;
};

export function buildOrderLabelsHtml({ orderNumber, customerName, labels }) {
  const list = (labels || []).filter((label) => label && String(label.name || "").trim());
  const sheets = [];
  for (let index = 0; index < list.length; index += 2) {
    const pair = list.slice(index, index + 2);
    sheets.push(`
    <section class="sheet">
      ${labelHtml({ orderNumber, customerName, label: pair[0] })}
      ${pair[1]
        ? `<div class="cut"><span>✂</span></div>${labelHtml({ orderNumber, customerName, label: pair[1] })}`
        : `<div class="label label-empty"></div>`}
    </section>`);
  }
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Identificações do pedido #${escapeReportHtml(orderNumber)}</title>
<style>
  @page{size:A5 portrait;margin:0}
  *{box-sizing:border-box}
  body{margin:0;color:#111;font-family:Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .sheet{width:148mm;height:210mm;padding:6mm 7mm;display:flex;flex-direction:column;page-break-after:always;break-after:page}
  .sheet:last-child{page-break-after:auto;break-after:auto}
  .label{flex:1;border:.35mm solid #B9B9B9;border-radius:5mm;padding:0 7mm 5mm;display:flex;flex-direction:column;overflow:hidden}
  .label-empty{border:none}
  .label-logo{background:#000;border-radius:0 0 5mm 5mm;margin:0 -7mm;padding:3mm 10mm 2mm;text-align:center}
  .label-logo img{max-width:100%;max-height:24mm;object-fit:contain}
  .label-order{margin-top:4mm;text-align:center;font-size:11pt;font-weight:700;letter-spacing:.4px;color:#555}
  .label-name{margin-top:2mm;text-align:center;font-weight:800;line-height:1.08}
  .label-rule{border-top:.7mm solid #4A7C1E;margin:4mm 2mm 3mm}
  .label-items{padding:0 2mm}
  .label-item{display:flex;align-items:center;gap:3mm;padding:1.2mm 0}
  .label-qty{font-weight:800;color:#3E6B14;white-space:nowrap}
  .label-desc{flex:1}
  .label-size{border:.45mm solid #4A7C1E;background:#F0F6E4;color:#3E6B14;font-weight:800;border-radius:2.5mm;padding:.6mm 3.5mm;white-space:nowrap}
  .label-footer{margin-top:auto;text-align:center;font-size:8.5pt;color:#8A8A8A}
  .cut{border-top:.35mm dashed #999;margin:3.5mm -7mm;position:relative;height:0}
  .cut span{position:absolute;left:0;top:-2.6mm;font-size:9pt;color:#999;background:#fff;padding-right:1mm}
  @media screen{body{background:#E5E5E5}.sheet{background:#fff;margin:10px auto;box-shadow:0 2px 10px rgba(0,0,0,.25)}}
</style></head><body>${sheets.join("")}
<script>window.onload=()=>window.print()</script></body></html>`;
}
