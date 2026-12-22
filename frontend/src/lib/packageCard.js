// Cartão do pacote: vai colado fora da caixa, só com remetente,
// destinatário, pedido e nota fiscal — sem itens e sem valores.
// Dois cartões por folha A5, janela própria com @page A5, mesmo
// padrão das identificações. Pedido em várias caixas: um cartão por
// volume, numerado "VOLUME X DE Y".

import { escapeReportHtml } from "./reportPrint.js";
import { LOGO_DATA_URL } from "./logoData.js";
import { parseOrderLabels } from "./orderLabels.js";

export const PACKAGE_CARD_MAX = 20;

export const normalizePackageCardQty = (value) => {
  const qty = Math.floor(Number(value) || 1);
  return Math.min(PACKAGE_CARD_MAX, Math.max(1, qty));
};

// Opções de itens para distribuir entre as caixas: itens do pedido +
// itens que só estão nas observações agrupadas (ex.: camisetas do
// #174). Item de observação já representado por item do pedido (mesmo
// tamanho e palavra principal em comum) não duplica.
const STOP_TOKENS = new Set(["MODELO", "NOVO", "NOVA", "COMPLETA", "COMPLETAS", "COMPLETO", "UNISSEX", "MOD"]);
const tokensOf = (text) => String(text || "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toUpperCase().split(/[^A-Z0-9]+/)
  .filter((token) => token.length >= 4 && !STOP_TOKENS.has(token))
  .map((token) => token.replace(/S$/, ""));

export function buildPackageItemOptions(order) {
  const options = (order?.items || []).map((item, index) => ({
    id: `pedido-${index}`,
    description: item.name || "",
    size: item.size || "",
    totalQty: Number(item.qty || 1),
    source: "pedido",
  })).filter((option) => option.description);
  const labels = parseOrderLabels(order);
  const grouped = labels.some((label) => label.name !== (order?.customer_name || "Cliente"));
  if (grouped) {
    const extra = new Map();
    labels.forEach((label) => (label.items || []).forEach((item) => {
      const represented = options.some((option) => (
        String(option.size).toUpperCase() === String(item.size || "").toUpperCase()
        && tokensOf(option.description).some((token) => tokensOf(item.description).includes(token))
      ));
      if (represented) return;
      const key = `${String(item.description).toUpperCase()}|${String(item.size || "").toUpperCase()}`;
      if (!extra.has(key)) {
        extra.set(key, {
          id: `obs-${extra.size}`,
          description: item.description,
          size: item.size || "",
          totalQty: 0,
          source: "observações",
        });
      }
      extra.get(key).totalQty += Number(item.qty || 1);
    }));
    options.push(...extra.values());
  }
  return options;
}

// Soma alocada por opção entre todas as caixas; devolve as opções cuja
// soma passou do total do pedido, para barrar a impressão errada.
export function overAllocatedOptions(options, boxes) {
  return (options || []).filter((option) => {
    const allocated = (boxes || []).reduce(
      (sum, box) => sum + (Number(box?.items?.[option.id]) || 0), 0,
    );
    return allocated > option.totalQty;
  });
}

const nameFontSize = (name) => {
  const length = String(name || "").length;
  if (length <= 16) return 26;
  if (length <= 24) return 21;
  if (length <= 34) return 17;
  return 14;
};

const fieldLine = (label, value, extraLine = false) => {
  const text = String(value || "").trim();
  if (text) {
    return `<div class="field"><span class="field-label">${label}:</span> <span class="field-value">${escapeReportHtml(text)}</span></div>`;
  }
  return `<div class="field field-blank"><span class="field-label">${label}:</span><span class="blank-line"></span></div>${
    extraLine ? `<div class="field field-blank"><span class="blank-line full"></span></div>` : ""
  }`;
};

const cardHtml = (data, volume, totalVolumes, showVolume) => {
  const senderLine = [data.senderAddress, data.senderPhone].map((v) => String(v || "").trim()).filter(Boolean).join(" · ");
  const invoice = String(data.invoiceNumber || "").trim();
  return `
  <article class="card">
    <div class="card-logo"><img src="${LOGO_DATA_URL}" alt="Lokal Militar"></div>
    <div class="card-to">DESTINATÁRIO</div>
    <div class="card-name" style="font-size:${nameFontSize(data.recipient)}pt">${escapeReportHtml(String(data.recipient || "").toUpperCase())}</div>
    <div class="card-fields">
      ${fieldLine("Endereço", data.address, true)}
      ${fieldLine("Telefone", data.phone)}
    </div>
    <div class="card-rule"></div>
    <div class="card-boxes">
      <div class="card-box"><div class="box-label">PEDIDO</div><div class="box-value">#${escapeReportHtml(data.orderNumber)}</div></div>
      <div class="card-box"><div class="box-label">NOTA FISCAL Nº</div><div class="box-value">${invoice ? escapeReportHtml(invoice) : `<span class="box-blank"></span>`}</div></div>
    </div>
    ${showVolume ? `<div class="card-volume">VOLUME ${volume} DE ${totalVolumes}</div>` : ""}
    <div class="card-sender">REMETENTE: ${escapeReportHtml(String(data.senderName || "LOKAL MILITAR").toUpperCase())}</div>
    ${senderLine ? `<div class="card-sender-line">${escapeReportHtml(senderLine)}</div>` : ""}
    <div class="card-footer">Cartão do pacote — conferir os dados na entrega</div>
  </article>`;
};

const itemsCardHtml = (data, box, volume, totalVolumes) => {
  const items = (box?.items || []).filter((item) => item && Number(item.qty) > 0 && item.description);
  const fontSize = items.length <= 4 ? 14 : items.length <= 7 ? 12 : 10.5;
  return `
  <article class="card">
    <div class="card-logo"><img src="${LOGO_DATA_URL}" alt="Lokal Militar"></div>
    <div class="card-to">ITENS DESTA CAIXA</div>
    <div class="card-volume card-volume-top">VOLUME ${volume} DE ${totalVolumes}</div>
    <div class="items-order">PEDIDO #${escapeReportHtml(data.orderNumber)} &nbsp;·&nbsp; ${escapeReportHtml(String(data.recipient || "").toUpperCase())}</div>
    <div class="card-rule"></div>
    <div class="items-list" style="font-size:${fontSize}pt">
      ${items.length ? items.map((item) => `
      <div class="items-row">
        <span class="items-qty">${escapeReportHtml(item.qty)}×</span>
        <span class="items-desc">${escapeReportHtml(item.description)}</span>
        ${item.size ? `<span class="items-size">${escapeReportHtml(item.size)}</span>` : ""}
      </div>`).join("") : `<div class="items-empty">Sem itens selecionados para esta caixa</div>`}
    </div>
    <div class="card-footer">Conferir os itens desta caixa na entrega</div>
  </article>`;
};

export function buildPackageCardsHtml(data = {}) {
  const totalVolumes = normalizePackageCardQty(data.quantity);
  const includeItems = Boolean(data.includeItems);
  // Pareado por volume: cartão do pacote + cartão de itens do mesmo
  // volume saem juntos na mesma folha A5, para bater caixa x itens.
  const cards = [];
  for (let volume = 1; volume <= totalVolumes; volume += 1) {
    cards.push(cardHtml(data, volume, totalVolumes, totalVolumes > 1 || includeItems));
    if (includeItems) cards.push(itemsCardHtml(data, (data.boxes || [])[volume - 1], volume, totalVolumes));
  }
  const sheets = [];
  for (let index = 0; index < cards.length; index += 2) {
    sheets.push(`
    <section class="sheet">
      ${cards[index]}
      ${cards[index + 1]
        ? `<div class="cut"><span>✂</span></div>${cards[index + 1]}`
        : `<div class="card card-empty"></div>`}
    </section>`);
  }
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Cartão do pacote · Pedido #${escapeReportHtml(data.orderNumber)}</title>
<style>
  @page{size:A5 portrait;margin:0}
  *{box-sizing:border-box}
  body{margin:0;color:#111;font-family:Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .sheet{width:148mm;height:210mm;padding:6mm 7mm;display:flex;flex-direction:column;page-break-after:always;break-after:page}
  .sheet:last-child{page-break-after:auto;break-after:auto}
  .card{flex:1;border:.35mm solid #B9B9B9;border-radius:5mm;padding:0 7mm 4mm;display:flex;flex-direction:column;overflow:hidden}
  .card-empty{border:none}
  .card-logo{background:#000;border-radius:0 0 5mm 5mm;margin:0 -7mm;padding:2.5mm 10mm 1.5mm;text-align:center}
  .card-logo img{max-width:100%;max-height:15mm;object-fit:contain}
  .card-to{margin-top:2mm;text-align:center;font-size:11pt;font-weight:800;letter-spacing:1px;color:#4A7C1E}
  .card-name{margin-top:1mm;text-align:center;font-weight:800;line-height:1.08}
  .card-fields{margin-top:2mm;padding:0 2mm;font-size:11pt}
  .field{padding:.7mm 0;line-height:1.3}
  .field-label{color:#555}
  .field-value{font-weight:600}
  .field-blank{display:flex;align-items:flex-end;gap:2mm;min-height:5.5mm}
  .blank-line{flex:1;border-bottom:.35mm solid #666;height:4mm}
  .blank-line.full{margin-left:0}
  .card-rule{border-top:.7mm solid #4A7C1E;margin:2mm 0 2.5mm}
  .card-boxes{display:flex;gap:3mm}
  .card-box{flex:1;border:.5mm solid #4A7C1E;background:#F0F6E4;border-radius:3mm;padding:2mm 2mm 2.5mm;text-align:center}
  .box-label{font-size:10pt;font-weight:800;letter-spacing:.6px;color:#3E6B14}
  .box-value{font-size:15pt;font-weight:800;line-height:1.2;min-height:7mm}
  .box-blank{display:block;border-bottom:.4mm solid #666;height:6mm;margin:0 4mm}
  .card-volume{margin-top:2mm;text-align:center;font-size:14pt;font-weight:800;letter-spacing:1px;color:#3E6B14}
  .card-volume-top{margin-top:1mm;font-size:17pt}
  .items-order{margin-top:2mm;text-align:center;font-size:10.5pt;font-weight:700;color:#555}
  .items-list{padding:0 2mm}
  .items-row{display:flex;align-items:center;gap:3mm;padding:1.1mm 0;border-bottom:.25mm solid #E3E3E3}
  .items-qty{font-weight:800;color:#3E6B14;white-space:nowrap}
  .items-desc{flex:1}
  .items-size{border:.45mm solid #4A7C1E;background:#F0F6E4;color:#3E6B14;font-weight:800;border-radius:2.5mm;padding:.6mm 3.5mm;white-space:nowrap}
  .items-empty{text-align:center;color:#8A8A8A;padding:6mm 0}
  .card-sender{margin-top:auto;padding-top:2mm;text-align:center;font-size:12.5pt;font-weight:800}
  .card-sender-line{text-align:center;font-size:10pt;color:#444;margin-top:.8mm}
  .card-footer{text-align:center;font-size:8.5pt;color:#8A8A8A;margin-top:1mm}
  .cut{border-top:.35mm dashed #999;margin:3.5mm -7mm;position:relative;height:0}
  .cut span{position:absolute;left:0;top:-2.6mm;font-size:9pt;color:#999;background:#fff;padding-right:1mm}
  @media screen{body{background:#E5E5E5}.sheet{background:#fff;margin:10px auto;box-shadow:0 2px 10px rgba(0,0,0,.25)}}
</style></head><body>${sheets.join("")}
<script>window.onload=()=>window.print()</script></body></html>`;
}
