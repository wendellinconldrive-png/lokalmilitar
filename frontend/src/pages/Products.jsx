import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, formatBRL } from "@/lib/api";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, Scissors, PackagePlus, Image as ImageIcon, Link2, Search, Share2, Loader2, Copy } from "lucide-react";
import FilterMenu, { FilterSection } from "@/components/FilterMenu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import useSubmitLock from "@/hooks/useSubmitLock";
import useIsMobile from "@/hooks/useIsMobile";
import { getMountableQuantity, getMountableSizes } from "@/lib/mountableProducts";
import {
  formatStockShareTimestamp,
  stockShareFileName,
  stockShareMessage,
  stockShareSizes,
} from "@/lib/productStockShare";
import { LOGO_DATA_URL } from "@/lib/logoData";
import { newIdempotencyKey } from "@/lib/idempotency";
import { buildProductPayload, copyMeasurementsFromProduct, expandLegacyMeasurements, measurementNames, measurementsSummary, validateMeasurements, validateProductGrade } from "@/lib/productForm";
import { addRowSectionFromFocus, focusFieldByTestId, isAddRowShortcut } from "@/lib/addRowShortcut";
import {
  measurementsShareFileName,
  measurementsShareLayout,
  measurementsShareList,
  measurementsShareMessage,
  measurementsShareTable,
} from "@/lib/productMeasurementsShare";

const BLANK = { name: "", sku: "", category_id: "", subcategory_id: "", color: "", brand: "", shelf: "", cost: 0, price: 0, commission: 1, sizes: [], measurements: [], stock_min: 0, linked_ids: [], photo_url: "" };

const productForEditing = (product) => {
  const copy = JSON.parse(JSON.stringify(product));
  const measurements = copy.measurements || [];
  return {
    ...copy,
    // Medidas antigas sem tamanho viram base de todos os tamanhos.
    measurements: expandLegacyMeasurements(measurements, copy.sizes || []),
    _legacyMeasurementsExpanded: measurements.some((entry) => !String(entry?.size || "").trim())
      && (copy.sizes || []).length > 0,
    stock_min: copy.sizes?.[0]?.stock_min ?? 0,
  };
};

const Field = ({ label, children, wide }) => (
  <label className={`block ${wide ? "md:col-span-2" : ""}`}><div className="font-head text-[11px] text-neutral-600 mb-1">{label}</div>{children}</label>
);

const SizeChips = ({ sizes }) => (
  <div className="flex flex-wrap max-w-md">
    {(sizes || []).map((s) => {
      const low = Number(s.stock_min) > 0 && Number(s.stock) <= Number(s.stock_min);
      return <span key={s.size} className={`chip ${low ? "chip-low" : ""}`}>{s.size}: {s.stock}</span>;
    })}
  </div>
);

// Fita métrica (a biblioteca de ícones não tem uma): botão de compartilhar
// as medidas do produto, ao lado do compartilhar grade/estoque.
const TapeMeasureIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="7" width="19" height="10" rx="5" />
    <path d="M7 7v3M11 7v4M15 7v3M19 7v4" />
    <circle cx="7.5" cy="13.5" r="1.6" />
  </svg>
);

function ProductThumbnail({ product }) {
  return (
    <div className="w-11 h-11 rounded bg-[#E8E2D5] flex items-center justify-center overflow-hidden">
      {product.photo_url ? <img src={product.photo_url} alt={product.name} className="w-full h-full object-cover" /> : <ImageIcon size={18} className="text-neutral-500" />}
    </div>
  );
}

// Copiar as medidas de outro produto (ex.: fardamentos com a mesma
// tabela): busca só produtos que têm medidas, mostra a prévia por
// tamanho e só aplica no formulário — nada é salvo até salvar o
// produto; cancelar a edição descarta a cópia.
function CopyMeasurementsPanel({ editing, setEditing, products }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [notice, setNotice] = useState("");
  const sources = products
    .filter((product) => product.id !== editing.id)
    .map((product) => ({ product, summary: measurementsSummary(product) }))
    .filter(({ summary }) => summary.total > 0)
    .filter(({ product }) => !q.trim()
      || (product.name + " " + (product.sku || "")).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => a.product.name.localeCompare(b.product.name, "pt-BR"));
  const selected = sources.find(({ product }) => product.id === selectedId)
    || products.filter((product) => product.id === selectedId)
      .map((product) => ({ product, summary: measurementsSummary(product) }))[0];
  const preview = selected ? copyMeasurementsFromProduct(editing, selected.product) : null;

  const apply = () => {
    if (!selected || !preview) return;
    setEditing((e) => ({
      ...e,
      sizes: preview.sizesToAdd.length
        ? [...(e.sizes || []), ...preview.sizesToAdd.map((size) => ({ size, stock: 0, stock_min: Number(e.stock_min || 0) }))]
        : e.sizes,
      measurements: preview.measurements,
      _legacyMeasurementsExpanded: false,
    }));
    const copied = preview.copiedSizes.filter(Boolean).join(", ");
    setNotice(
      `Medidas copiadas de "${selected.product.name}"${copied ? ` nos tamanhos ${copied}` : ""}.`
      + (preview.sizesToAdd.length ? ` Tamanhos ${preview.sizesToAdd.join(", ")} criados na grade com estoque 0.` : "")
      + (preview.skippedSizes.length ? ` Sem correspondente na origem, ficaram como estavam: ${preview.skippedSizes.join(", ")}.` : "")
      + " Confira e salve o produto para gravar.",
    );
    setOpen(false);
    setSelectedId("");
    setQ("");
  };

  return (
    <div className="mt-3">
      <button
        type="button"
        className="lm-btn lm-btn-outline !py-1.5 !px-2.5 !text-xs"
        onClick={() => setOpen((value) => !value)}
        data-testid="btn-copy-measurements"
      >
        <Copy size={14} /> Copiar medidas de outro produto
      </button>
      {notice && (
        <p className="mt-2 border border-emerald-300 bg-emerald-50 p-2 text-xs text-emerald-900" data-testid="copy-measurements-notice">
          {notice}
        </p>
      )}
      {open && (
        <div className="mt-2 border border-neutral-200 p-3" data-testid="copy-measurements-panel">
          <input
            className="lm-input"
            placeholder="Buscar produto com medidas (nome ou SKU)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            data-testid="copy-measurements-search"
            aria-label="Buscar produto de origem das medidas"
          />
          <div className="mt-2 max-h-52 overflow-y-auto">
            {sources.length === 0 && (
              <p className="text-xs text-neutral-500">Nenhum outro produto com medidas cadastradas.</p>
            )}
            {sources.map(({ product, summary }) => (
              <button
                key={product.id}
                type="button"
                onClick={() => setSelectedId(product.id)}
                className={`block w-full text-left px-2 py-2 text-sm border-b border-neutral-100 ${selectedId === product.id ? "bg-[#E8E2D5] font-semibold" : ""}`}
                data-testid={`copy-measurements-source-${product.sku || product.id}`}
              >
                <span className="block truncate">{product.name}</span>
                <span className="block text-xs font-normal text-neutral-500">
                  {summary.groups.map((group) => `${group.size || "sem grade"}: ${group.count} medida${group.count > 1 ? "s" : ""}`).join(" · ")}
                </span>
              </button>
            ))}
          </div>
          {selected && preview && (
            <div className="mt-3 border-t border-neutral-200 pt-3" data-testid="copy-measurements-preview">
              <div className="font-head text-sm">Prévia — {selected.product.name}</div>
              <ul className="mt-1 text-xs text-neutral-600 space-y-0.5">
                {selected.summary.groups.map((group) => (
                  <li key={group.size || "sem-grade"}>
                    {group.size ? `Tamanho ${group.size}` : "Sem grade"}: {group.count} medida{group.count > 1 ? "s" : ""} ({group.names.join(", ")})
                  </li>
                ))}
              </ul>
              {preview.sizesToAdd.length > 0 && (
                <p className="mt-2 text-xs text-neutral-600">
                  Este produto ainda não tem grade: os tamanhos {preview.sizesToAdd.join(", ")} serão criados com estoque 0.
                </p>
              )}
              {preview.skippedSizes.length > 0 && (
                <p className="mt-2 border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900" data-testid="copy-measurements-skipped">
                  Sem correspondente na origem — ficam como estão: {preview.skippedSizes.join(", ")}.
                </p>
              )}
              {preview.replacedCount > 0 && (
                <p className="mt-2 border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900" data-testid="copy-measurements-replace-warning">
                  Este produto já tem {preview.replacedCount} medida{preview.replacedCount > 1 ? "s" : ""} nos tamanhos que serão copiados — elas serão substituídas.
                </p>
              )}
              {preview.copiedSizes.length === 0 && (
                <p className="mt-2 text-xs text-red-700">Nenhum tamanho da grade deste produto existe no produto de origem.</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="lm-btn lm-btn-olive !py-1.5 !px-3 !text-xs"
                  onClick={apply}
                  disabled={preview.copiedSizes.length === 0}
                  data-testid="btn-apply-copy-measurements"
                >
                  {preview.replacedCount > 0 ? "Substituir e copiar medidas" : "Copiar medidas"}
                </button>
                <button
                  type="button"
                  className="lm-btn lm-btn-outline !py-1.5 !px-3 !text-xs"
                  onClick={() => { setOpen(false); setSelectedId(""); }}
                >
                  Cancelar
                </button>
              </div>
              <p className="mt-2 text-[11px] text-neutral-500">
                A cópia entra só neste formulário: nada é salvo até você salvar o produto. Cancelar a edição descarta a cópia.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function LinkPicker({ editing, setEditing, products }) {
  const [q, setQ] = useState("");
  const ids = editing.linked_ids || [];
  const toggle = (id) => setEditing({ ...editing, linked_ids: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
  const options = products
    .filter((p) => p.id !== editing.id && (!q || (p.name + p.sku + (p.color || "")).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => ((b.color || "") === (editing.color || "")) - ((a.color || "") === (editing.color || "")));
  return (
    <div className="lm-card p-3" data-testid="link-picker">
      <div className="flex items-center gap-2 font-head text-sm"><Link2 size={15} color="#4B5320" /> Vínculo de desmontagem</div>
      <p className="text-xs text-neutral-600 mt-1 mb-2">
        Selecione os produtos em que este produto se desmonta (ex.: FARDA → CALÇA + GANDOLA da mesma cor). A desmontagem sempre usa o mesmo tamanho.
        Se um produto vinculado ficar sem estoque numa venda, 1 unidade deste produto é desmontada automaticamente.
      </p>
      <div className="relative mb-2"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
        <input className="lm-input lm-search-input" placeholder="Buscar produto para vincular..." value={q} onChange={(e) => setQ(e.target.value)} data-testid="link-search" /></div>
      <div className="max-h-48 overflow-y-auto border rounded bg-white">
        {options.map((p) => (
          <label key={p.id} className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-[#F4EFE3] cursor-pointer border-b last:border-0">
            <input type="checkbox" checked={ids.includes(p.id)} onChange={() => toggle(p.id)} data-testid={`link-opt-${p.sku}`} />
            <span className="font-semibold">{p.name}</span><span className="text-neutral-500 text-xs">{p.sku} · {p.color || "sem cor"}</span>
            {editing.color && p.color === editing.color && <span className="badge bg-[#E6EBD3] text-[#4B5320] ml-auto">mesma cor</span>}
          </label>
        ))}
        {options.length === 0 && <div className="p-3 text-xs text-neutral-500">Nenhum produto encontrado.</div>}
      </div>
    </div>
  );
}

function DesmontarDialog({ product, onClose, onDone, byId }) {
  const [size, setSize] = useState("");
  const [qty, setQty] = useState(1);
  const idempotencyKeyRef = useRef("");
  const { run: withSubmitLock, isPending } = useSubmitLock();
  if (!product) return null;
  const run = () => withSubmitLock("submit", async () => {
    try {
      idempotencyKeyRef.current ||= newIdempotencyKey();
      await api.post(`/products/${product.id}/desmontar`, {
        size, qty, idempotency_key: idempotencyKeyRef.current,
      });
      toast.success("Desmontagem realizada"); onDone();
    } catch (e) { toast.error(e.response?.data?.detail || "Erro na desmontagem"); }
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !isPending("submit") && onClose()}>
      <DialogContent data-testid="desmontar-dialog">
        <DialogHeader><DialogTitle className="font-head">Desmontar {product.name}</DialogTitle></DialogHeader>
        <div className="text-sm">Gera +1 de: <b>{product.linked_ids.map((id) => byId[id]?.name).filter(Boolean).join(" + ")}</b> por unidade.</div>
        <Field label="Tamanho">
          <select className="lm-input" value={size} onChange={(e) => { idempotencyKeyRef.current = ""; setSize(e.target.value); }} data-testid="desmontar-size">
            <option value="">—</option>
            {(product.sizes || []).map((s) => <option key={s.size} value={s.size}>{s.size} (estoque {s.stock})</option>)}
          </select>
        </Field>
        <Field label="Quantidade"><input type="number" min="1" step="1" inputMode="numeric" className="lm-input" value={qty} onChange={(e) => { idempotencyKeyRef.current = ""; setQty(Number(e.target.value)); }} data-testid="desmontar-qty" /></Field>
        <button className="lm-btn lm-btn-olive justify-center" disabled={!size || !Number.isInteger(qty) || qty <= 0 || isPending("submit")} onClick={run} data-testid="desmontar-confirm">
          <Scissors size={15} />{isPending("submit") ? "Desmontando..." : "Desmontar"}
        </button>
      </DialogContent>
    </Dialog>
  );
}

function MontarDialog({ product, onClose, onDone, byId }) {
  const [size, setSize] = useState("");
  const [qty, setQty] = useState(1);
  const idempotencyKeyRef = useRef("");
  const { run: withSubmitLock, isPending } = useSubmitLock();
  if (!product) return null;
  const components = product.linked_ids.map((id) => byId[id]).filter(Boolean);
  const selectedSize = product.sizes.find((item) => item.size === size);
  const canAssemble = Boolean(
    size
    && qty > 0
    && Number.isInteger(qty)
    && selectedSize
    && components.length === product.linked_ids.length
    && getMountableQuantity(product, size, byId) >= qty,
  );
  const run = () => withSubmitLock("submit", async () => {
    try {
      idempotencyKeyRef.current ||= newIdempotencyKey();
      await api.post(`/products/${product.id}/montar`, {
        size, qty, idempotency_key: idempotencyKeyRef.current,
      });
      toast.success("Montagem realizada");
      onDone();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Erro na montagem");
    }
  });
  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && !isPending("submit") && onClose()}>
      <DialogContent data-testid="montar-dialog">
        <DialogHeader><DialogTitle className="font-head">Montar {product.name}</DialogTitle></DialogHeader>
        <div className="text-sm">Consome por unidade: <b>{components.map((component) => component.name).join(" + ")}</b></div>
        <Field label="Tamanho">
          <select className="lm-input" value={size} onChange={(event) => { idempotencyKeyRef.current = ""; setSize(event.target.value); }} data-testid="montar-size">
            <option value="">—</option>
            {product.sizes.map((item) => <option key={item.size} value={item.size}>{item.size} (estoque do produto {item.stock})</option>)}
          </select>
        </Field>
        <div className="space-y-1 text-xs text-neutral-600">
          {components.map((component) => (
            <div key={component.id}>
              {component.name}: {Number(component.sizes.find((item) => item.size === size)?.stock || 0)} disponível(is)
            </div>
          ))}
        </div>
        <Field label="Quantidade"><input type="number" min="1" step="1" inputMode="numeric" className="lm-input" value={qty} onChange={(event) => { idempotencyKeyRef.current = ""; setQty(Number(event.target.value)); }} data-testid="montar-qty" /></Field>
        <button className="lm-btn lm-btn-olive justify-center" disabled={!canAssemble || isPending("submit")} onClick={run} data-testid="montar-confirm">
          <PackagePlus size={15} />{isPending("submit") ? "Montando..." : "Montar"}
        </button>
      </DialogContent>
    </Dialog>
  );
}

// Card oculto (fora da tela) capturado como JPEG para o cliente ver a grade.
// Só tamanhos/quantidades: sem custo, comissão, estoque mínimo ou preço.
function ProductStockShareCard({ product, includePhoto, generatedAt, captureRef }) {
  const sizes = stockShareSizes(product);
  const columns = sizes.length <= 2 ? 2 : 3;
  return (
    <div
      ref={captureRef}
      style={{
        width: 720, boxSizing: "border-box", background: "#FBF9F4", color: "#1c1c1c",
        fontFamily: "Arial, Helvetica, sans-serif", padding: "0 0 40px",
      }}
    >
      <div style={{ background: "#111111", padding: "24px 48px" }}>
        <img src={LOGO_DATA_URL} alt="Lokal Militar" style={{ width: "80%", display: "block", margin: "0 auto" }} />
      </div>
      <div style={{ padding: "32px 48px 0" }}>
        <div style={{ fontSize: 19, color: "#555555", marginBottom: 6 }}>Grade e estoque do produto</div>
        <div style={{ fontSize: 44, fontWeight: 800, lineHeight: 1.15 }}>{product.name}</div>
        {includePhoto && product.photo_url && (
          <img
            src={product.photo_url}
            alt=""
            crossOrigin="anonymous"
            style={{ width: "100%", height: 380, objectFit: "cover", borderRadius: 16, marginTop: 28, display: "block" }}
          />
        )}
        <div style={{ fontSize: 24, fontWeight: 700, color: "#4B5320", marginTop: 34, marginBottom: 16 }}>
          Tamanhos disponíveis
        </div>
        {sizes.length === 0 ? (
          <div style={{ fontSize: 26, color: "#666666" }}>Sem grade cadastrada.</div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${columns}, 1fr)`, gap: 16 }}>
            {sizes.map((item) => (
              <div
                key={item.size}
                style={{
                  border: `2px solid ${item.soldOut ? "#d8d2c4" : "#4B5320"}`,
                  borderRadius: 16, padding: "20px 12px", textAlign: "center",
                  display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                  background: item.soldOut ? "#f0ece1" : "#ffffff",
                }}
              >
                <div style={{ fontSize: 30, fontWeight: 800, color: item.soldOut ? "#9a958a" : "#1c1c1c" }}>{item.size}</div>
                {item.soldOut ? (
                  <div style={{ fontSize: 24, fontWeight: 700, color: "#b3261e", marginTop: 8 }}>Esgotado</div>
                ) : (
                  <div style={{ fontSize: 30, fontWeight: 800, color: "#4B5320", marginTop: 8, lineHeight: 1 }}>
                    {item.qty}<span style={{ fontSize: 18, fontWeight: 600, color: "#555555" }}> un</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div style={{ fontSize: 19, color: "#777777", marginTop: 24, textAlign: "center" }}>
          {formatStockShareTimestamp(generatedAt)} · estoque sujeito a alteração
        </div>
      </div>
    </div>
  );
}

// Mesma identidade do card da grade, com a tabela tamanho × medidas no
// lugar das quantidades: faixa preta com logo, "Medidas do produto"
// acima do nome, somente o nome do produto e nada de preço/custo.
function ProductMeasurementsShareCard({ product, includePhoto, captureRef }) {
  const { names, rows } = measurementsShareTable(product);
  const layout = measurementsShareLayout(names, rows);
  const cellBorder = (index) => (index === 0 ? "none" : "1px solid #e3ddcf");
  return (
    <div
      ref={captureRef}
      style={{
        width: layout.width, boxSizing: "border-box", background: "#FBF9F4", color: "#1c1c1c",
        fontFamily: "Arial, Helvetica, sans-serif", padding: "0 0 32px",
      }}
    >
      <div style={{ background: "#111111", padding: "16px 48px" }}>
        <img src={LOGO_DATA_URL} alt="Lokal Militar" style={{ width: 420, maxWidth: "55%", display: "block", margin: "0 auto" }} />
      </div>
      <div style={{ padding: "24px 48px 0" }}>
        <div style={{ fontSize: 19, color: "#555555", marginBottom: 4 }}>Medidas do produto</div>
        <div style={{ fontSize: 38, fontWeight: 800, lineHeight: 1.12 }}>{product.name}</div>
        {includePhoto && product.photo_url && (
          <img
            src={product.photo_url}
            alt=""
            crossOrigin="anonymous"
            style={{ width: "100%", height: 200, objectFit: "cover", borderRadius: 16, marginTop: 20, display: "block" }}
          />
        )}
        <div style={{ marginTop: 24, border: "2px solid #4B5320", borderRadius: 16, overflow: "hidden", background: "#ffffff" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
            <colgroup>
              <col style={{ width: layout.sizeColumnWidth }} />
              {names.map((name) => <col key={name} style={{ width: layout.measureColumnWidth }} />)}
            </colgroup>
            <thead>
              <tr style={{ background: "#111111", color: "#E9DFC6" }}>
                <th style={{ padding: `14px ${layout.cellPaddingX}px`, fontSize: layout.headerFontSize, textAlign: "left", lineHeight: 1.2, overflowWrap: "break-word" }}>Tamanho</th>
                {names.map((name) => (
                  <th key={name} style={{ padding: `14px ${layout.cellPaddingX}px`, fontSize: layout.headerFontSize, textAlign: "center", lineHeight: 1.2, overflowWrap: "break-word" }}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.size || index} style={{ background: index % 2 ? "#f7f3e8" : "#ffffff" }}>
                  <td style={{ padding: `${layout.cellPaddingY}px ${layout.cellPaddingX}px`, fontSize: layout.sizeFontSize, fontWeight: 800, borderTop: cellBorder(index), overflowWrap: "break-word" }}>
                    {row.size || "—"}
                  </td>
                  {names.map((name) => {
                    const entry = row.values[name];
                    return (
                      <td
                        key={name}
                        style={{
                          padding: `${layout.cellPaddingY}px ${layout.cellPaddingX}px`, fontSize: layout.valueFontSize, fontWeight: 800,
                          color: "#4B5320", textAlign: "center", whiteSpace: "nowrap",
                          borderTop: cellBorder(index),
                        }}
                      >
                        {entry ? (
                          <>{entry.value}<span style={{ fontSize: 16, fontWeight: 600, color: "#555555" }}> {entry.unit}</span></>
                        ) : (
                          <span style={{ color: "#bbbbbb" }}>—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function Products() {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [grids, setGrids] = useState([]);
  const [editing, setEditing] = useState(null);
  const [desmontar, setDesmontar] = useState(null);
  const [montar, setMontar] = useState(null);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [sortBy, setSortBy] = useState("name");
  const [sortDirection, setSortDirection] = useState("asc");
  const [loading, setLoading] = useState(true);
  const [sharingProductId, setSharingProductId] = useState("");
  const [shareTarget, setShareTarget] = useState(null); // renderização oculta p/ JPEG da grade
  const shareTargetRef = useRef(null);
  const [params, setParams] = useSearchParams();
  const { run: withSubmitLock, isPending } = useSubmitLock();
  const isMobile = useIsMobile();

  const load = async () => {
    setLoading(true);
    try {
      const [p, c, g] = await Promise.all([api.get("/products"), api.get("/categories"), api.get("/size_grids")]);
      setProducts(p.data); setCategories(c.data); setGrids(g.data);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar os produtos");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const productId = params.get("edit");
    if (!productId) return undefined;
    let active = true;
    api.get(`/products/${productId}`).then(({ data }) => {
      if (active) setEditing(productForEditing(data));
    }).catch((error) => {
      if (active) toast.error(error.response?.data?.detail || "Não foi possível carregar o produto");
    });
    return () => { active = false; };
  }, [params]);

  const byId = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);
  const showMountable = params.get("montaveis") === "1";
  const mountableProducts = products.filter((product) => getMountableSizes(product, byId).length > 0);
  const catName = (id) => categories.find((c) => c.id === id)?.name || "-";
  const parentsOf = (id) => products.filter((p) => (p.linked_ids || []).includes(id));
  const topCats = categories.filter((c) => !c.parent_id);
  const subCats = editing ? categories.filter((c) => c.parent_id && c.parent_id === editing.category_id) : [];
  const gridObj = editing && grids.find((g) => g.name === categories.find((c) => c.id === editing.category_id)?.size_grid);

  const save = () => withSubmitLock("save", async () => {
    if (!editing.name || !editing.sku) return toast.error("Nome e SKU obrigatórios");
    const gradeError = validateProductGrade(editing) || validateMeasurements(editing);
    if (gradeError) return toast.error(gradeError);
    const product = buildProductPayload(editing);
    try {
      if (editing.id) await api.put(`/products/${editing.id}`, product);
      else await api.post("/products", product);
      toast.success("Produto salvo"); setEditing(null); load();
    } catch (error) { toast.error(error.response?.data?.detail || "Erro ao salvar"); }
  });
  const openEdit = async (productId) => {
    try {
      const { data } = await api.get(`/products/${productId}`);
      setEditing(productForEditing(data));
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar o produto");
    }
  };
  const remove = async (id) => { if (!window.confirm("Excluir produto?")) return; await api.delete(`/products/${id}`); toast.success("Removido"); load(); };
  // Foto externa sem CORS "suja" o canvas e quebra o JPEG: só entra na
  // imagem se carregar com crossOrigin; senão compartilha sem foto.
  const canUsePhotoInJpeg = (url) => new Promise((resolve) => {
    if (!url) return resolve(false);
    const img = new Image();
    const timer = window.setTimeout(() => resolve(false), 4000);
    img.onload = () => { window.clearTimeout(timer); resolve(true); };
    img.onerror = () => { window.clearTimeout(timer); resolve(false); };
    img.crossOrigin = "anonymous";
    img.src = url;
  });
  const captureStockJpeg = async () => {
    const element = shareTargetRef.current;
    if (!element) throw new Error("Layout da grade indisponível");
    if (document.fonts?.ready) await document.fonts.ready;
    const { default: html2canvas } = await import("html2canvas");
    const canvas = await html2canvas(element, {
      scale: 2,
      width: element.scrollWidth,
      height: element.scrollHeight,
      windowWidth: Math.max(document.documentElement.clientWidth, element.scrollWidth),
      windowHeight: Math.max(document.documentElement.clientHeight, element.scrollHeight),
      backgroundColor: "#FBF9F4",
      logging: false,
      useCORS: true,
    });
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Não foi possível gerar a imagem JPEG")), "image/jpeg", 0.95);
    });
  };
  // Mesma lógica do compartilhamento de pedido: folha nativa com o arquivo;
  // sem suporte (ou perda do gesto do usuário), baixa o JPEG e abre o WhatsApp.
  const shareProductImage = async (product, kind) => {
    if (sharingProductId) return;
    if (kind === "measurements" && measurementsShareList(product).length === 0) {
      toast.info("Este produto ainda não tem medidas cadastradas. Edite o produto e adicione as medidas de cada tamanho com o botão + Medida.");
      return;
    }
    setSharingProductId(`${product.id}:${kind}`);
    try {
      const includePhoto = await canUsePhotoInJpeg(product.photo_url);
      const target = { product, includePhoto, generatedAt: new Date(), kind };
      setShareTarget(target);
      await new Promise((resolve) => window.requestAnimationFrame(
        () => window.requestAnimationFrame(resolve),
      ));
      let blob;
      try {
        blob = await captureStockJpeg();
      } catch (error) {
        if (!includePhoto) throw error;
        // Foto quebrou a captura (CORS): tenta de novo sem ela.
        setShareTarget({ ...target, includePhoto: false });
        await new Promise((resolve) => window.requestAnimationFrame(
          () => window.requestAnimationFrame(resolve),
        ));
        blob = await captureStockJpeg();
      }
      const message = kind === "measurements" ? measurementsShareMessage(product) : stockShareMessage(product);
      const file = new File(
        [blob],
        kind === "measurements" ? measurementsShareFileName(product) : stockShareFileName(product),
        { type: "image/jpeg" },
      );
      const fallback = () => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = file.name;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        const opened = window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
        const what = kind === "measurements" ? "as medidas" : "a grade";
        toast.info(opened
          ? `O JPEG foi salvo. Anexe-o no WhatsApp para enviar ${what}.`
          : `O JPEG foi salvo. Abra o WhatsApp e anexe a imagem de ${what}.`);
      };
      if (!navigator.share || (navigator.canShare && !navigator.canShare({ files: [file] }))) {
        fallback();
        return;
      }
      try {
        await navigator.share({ files: [file], title: message, text: message });
      } catch (error) {
        if (error.name === "AbortError") toast.info("Compartilhamento cancelado");
        else if (error.name === "NotAllowedError") fallback();
        else throw error;
      }
    } catch (error) {
      console.error("Erro ao compartilhar imagem do produto", error);
      toast.error(kind === "measurements"
        ? "Não foi possível gerar a imagem das medidas. Tente novamente."
        : "Não foi possível gerar a imagem da grade. Tente novamente.");
    } finally {
      setShareTarget(null);
      setSharingProductId("");
    }
  };
  const shareProductStock = (product) => shareProductImage(product, "stock");
  const shareProductMeasurements = (product) => shareProductImage(product, "measurements");
  const setSize = (i, patch) => setEditing((e) => {
    const sz = [...e.sizes];
    const previousLabel = sz[i]?.size;
    sz[i] = { ...sz[i], ...patch };
    // Renomear o tamanho leva as medidas dele junto.
    const measurements = patch.size !== undefined && previousLabel
      ? (e.measurements || []).map((entry) => (entry.size === previousLabel ? { ...entry, size: patch.size } : entry))
      : e.measurements;
    return { ...e, sizes: sz, measurements };
  });
  const removeSize = (i) => setEditing((e) => {
    const label = e.sizes[i]?.size;
    return {
      ...e,
      sizes: e.sizes.filter((_, x) => x !== i),
      measurements: (e.measurements || []).filter((entry) => entry.size !== label),
    };
  });
  const addSize = (size = "") => setEditing((e) => (e.sizes.some((s) => s.size === size && size) ? e : { ...e, sizes: [...e.sizes, { size, stock: 0, stock_min: Number(e.stock_min || 0) }] }));
  const addMeasurement = (size, name = "") => {
    const index = (editing?.measurements || []).length;
    setEditing((e) => e && ({
      ...e,
      measurements: [...(e.measurements || []), { size, name, value: "", unit: "cm" }],
    }));
    focusFieldByTestId(name ? `p-measurement-value-${index}` : `p-measurement-name-${index}`);
  };
  // Ctrl+Mais dentro das medidas de um tamanho cria outra medida
  // naquele tamanho; fora da seção, nada acontece (zoom normal).
  useEffect(() => {
    if (!editing) return undefined;
    const handleShortcut = (event) => {
      if (!isAddRowShortcut(event)) return;
      const section = addRowSectionFromFocus(event.target);
      if (section?.section !== "measurements") return;
      event.preventDefault();
      addMeasurement(section.size);
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  });
  const toggleMountableFilter = () => {
    const nextParams = new URLSearchParams(params);
    if (showMountable) nextParams.delete("montaveis");
    else nextParams.set("montaveis", "1");
    setParams(nextParams);
  };

  const filtered = useMemo(() => products.filter((p) => {
    const matchesCategory = !categoryFilter || p.category_id === categoryFilter || p.subcategory_id === categoryFilter;
    const matchesSearch = !deferredSearch || (p.name + p.sku + catName(p.category_id) + catName(p.subcategory_id) + (p.color || "")).toLowerCase().includes(deferredSearch.toLowerCase());
    return matchesCategory && matchesSearch && (!showMountable || getMountableSizes(p, byId).length > 0);
  }).sort((first, second) => {
    const totalStock = (product) => (product.sizes || []).reduce((sum, item) => sum + Number(item.stock || 0), 0);
    const firstValue = sortBy === "category" ? catName(first.category_id)
      : sortBy === "stock" ? totalStock(first)
        : first[sortBy] ?? "";
    const secondValue = sortBy === "category" ? catName(second.category_id)
      : sortBy === "stock" ? totalStock(second)
        : second[sortBy] ?? "";
    const result = typeof firstValue === "number" && typeof secondValue === "number"
      ? firstValue - secondValue
      : String(firstValue).localeCompare(String(secondValue), "pt-BR", { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? result : -result;
  }), [products, categoryFilter, deferredSearch, showMountable, byId, categories, sortBy, sortDirection]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div data-testid="products-page">
      <div className="lm-page-head flex items-end justify-between gap-3 flex-wrap">
        <div><h1>Produtos</h1><p>{loading ? "Carregando produtos..." : `${products.length} produtos cadastrados`} · grade militar e vínculos de montagem/desmontagem</p></div>
        <button className="lm-btn lm-btn-olive" onClick={() => setEditing({ ...BLANK })} data-testid="btn-new-product"><Plus size={16} />Novo produto</button>
      </div>
      <div className="lm-toolbar">
        <div className="lm-search relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true" />
          <input type="search" placeholder="Buscar por nome, SKU, categoria, cor..." aria-label="Buscar produtos" value={search} onChange={(e) => setSearch(e.target.value)} className="lm-input lm-search-input w-full" data-testid="search-products" />
        </div>
        <FilterMenu
          title="Filtros de produtos"
          description="Filtre e organize os produtos. A busca fica na barra acima."
          triggerTestId="products-filter-menu-toggle"
          contentTestId="products-filters"
          activeCount={(categoryFilter ? 1 : 0) + (showMountable ? 1 : 0)}
          onClear={() => { setCategoryFilter(""); if (showMountable) toggleMountableFilter(); }}
        >
          <FilterSection label="Categoria">
            <select className="lm-input w-full" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} data-testid="filter-products-category" aria-label="Categoria">
              <option value="">Todas as categorias</option>
              {categories.filter((category) => !category.parent_id).map((category) => (
                <React.Fragment key={category.id}>
                  <option value={category.id}>{category.name}</option>
                  {categories.filter((subCategory) => subCategory.parent_id === category.id).map((subCategory) => (
                    <option key={subCategory.id} value={subCategory.id}>— {subCategory.name}</option>
                  ))}
                </React.Fragment>
              ))}
            </select>
          </FilterSection>
          <FilterSection label="Ordenação">
            <div className="flex gap-2">
              <select className="lm-input flex-1" value={sortBy} onChange={(event) => setSortBy(event.target.value)} data-testid="sort-products" aria-label="Ordenar por">
                <option value="name">Nome</option>
                <option value="sku">SKU</option>
                <option value="category">Categoria</option>
                <option value="stock">Estoque</option>
                <option value="cost">Custo</option>
                <option value="price">Preço</option>
                <option value="commission">Comissão</option>
                <option value="shelf">Prateleira</option>
              </select>
              <button
                type="button"
                className="lm-btn lm-btn-outline shrink-0"
                onClick={() => setSortDirection((direction) => direction === "asc" ? "desc" : "asc")}
                aria-label={sortDirection === "asc" ? "Ordem crescente" : "Ordem decrescente"}
                data-testid="sort-products-direction"
              >
                {sortDirection === "asc" ? "A → Z" : "Z → A"}
              </button>
            </div>
          </FilterSection>
          <FilterSection label="Montagem">
            <button
              type="button"
              className={`lm-chip-btn ${showMountable ? "on" : ""}`}
              aria-pressed={showMountable}
              onClick={toggleMountableFilter}
              data-testid="filter-mountable-products"
            >
              Montagens disponíveis ({mountableProducts.length})
            </button>
          </FilterSection>
        </FilterMenu>
        {!loading && <span className="text-xs text-neutral-500" aria-live="polite">{filtered.length} de {products.length} produto{products.length === 1 ? "" : "s"}</span>}
      </div>

      {showMountable && <p className="mb-3 text-sm text-neutral-600">Mostrando produtos que podem ser montados com o estoque atual dos componentes.</p>}
      {isMobile ? (
        <div className="lm-cards" data-testid="products-cards">
          {filtered.map((p) => {
            const parents = parentsOf(p.id);
            const total = (p.sizes || []).reduce((sum, x) => sum + Number(x.stock || 0), 0);
            const anyLow = (p.sizes || []).some((x) => Number(x.stock_min) > 0 && Number(x.stock) <= Number(x.stock_min));
            return (
              <article key={p.id} className="lm-record-card" data-testid={`product-row-${p.sku}`}>
                <div className="lm-record-head">
                  <div className="flex items-center gap-3 min-w-0">
                    <ProductThumbnail product={p} />
                    <span className="lm-record-title">{p.name}</span>
                  </div>
                  {total === 0
                    ? <span className="lm-record-badge late">Sem estoque</span>
                    : anyLow
                      ? <span className="lm-record-badge warn">Estoque baixo</span>
                      : <span className="lm-record-badge ok">Em estoque</span>}
                </div>
                <p className="lm-record-meta">
                  {[p.sku, catName(p.category_id), categories.find((c) => c.id === p.subcategory_id)?.name, p.color, p.brand].filter(Boolean).join(" · ")}
                  {p.shelf ? ` · Prat. ${p.shelf}` : ""}
                </p>
                <div className="mt-2"><SizeChips sizes={p.sizes} /></div>
                {(p.linked_ids || []).length > 0 && <div className="text-[11px] text-[#4B5320] font-semibold mt-1">↳ Monta com: {p.linked_ids.map((id) => byId[id]?.name).filter(Boolean).join(" + ")}</div>}
                {showMountable && <div className="text-[11px] text-[#4B5320] font-semibold mt-1" data-testid={`mount-availability-${p.sku}`}>
                  Disponível para montar: {getMountableSizes(p, byId).map(({ size, quantity }) => `${size} (até ${quantity})`).join(", ")}
                </div>}
                {parents.length > 0 && <div className="text-[11px] text-[#9c7209] font-semibold mt-1">↳ Vinculado a: {parents.map((x) => x.name).join(", ")}</div>}
                <dl className="lm-record-fields">
                  <div className="lm-record-field"><dt>Total em estoque</dt><dd className="lm-num">{total} un</dd></div>
                  <div className="lm-record-field"><dt>Custo</dt><dd className="lm-num">{formatBRL(p.cost)}</dd></div>
                  <div className="lm-record-field"><dt>Comissão</dt><dd className="lm-num">{formatBRL(p.commission ?? 1)}</dd></div>
                </dl>
                <div className="lm-record-foot">
                  <span className="lm-record-total">{formatBRL(p.price)}</span>
                  <div className="lm-record-actions">
                    {(p.linked_ids || []).length > 0 && <>
                      <button className="lm-card-act" title="Desmontar" aria-label={`Desmontar ${p.name}`} onClick={() => setDesmontar(p)} data-testid={`desmontar-${p.sku}`}><Scissors size={17} /></button>
                      <button className="lm-card-act" title="Montar" aria-label={`Montar ${p.name}`} onClick={() => setMontar(p)} data-testid={`montar-${p.sku}`}><PackagePlus size={17} /></button>
                    </>}
                    <button className="lm-card-act" aria-label={`Editar ${p.name}`} title="Editar" onClick={() => openEdit(p.id)} data-testid={`edit-${p.sku}`}><Pencil size={17} /></button>
                    <button className="lm-card-act" aria-label={`Compartilhar grade/estoque de ${p.name}`} title={sharingProductId === `${p.id}:stock` ? "Gerando imagem..." : "Compartilhar grade/estoque"} onClick={() => shareProductStock(p)} disabled={Boolean(sharingProductId)} data-testid={`share-stock-${p.sku}`}>{sharingProductId === `${p.id}:stock` ? <Loader2 size={17} className="animate-spin" /> : <Share2 size={17} />}</button>
                    <button className="lm-card-act" aria-label={`Compartilhar medidas de ${p.name}`} title={sharingProductId === `${p.id}:measurements` ? "Gerando imagem..." : "Compartilhar medidas"} onClick={() => shareProductMeasurements(p)} disabled={Boolean(sharingProductId)} data-testid={`share-measurements-${p.sku}`}>{sharingProductId === `${p.id}:measurements` ? <Loader2 size={17} className="animate-spin" /> : <TapeMeasureIcon size={17} />}</button>
                    <button className="lm-card-act danger" aria-label={`Excluir ${p.name}`} title="Excluir" onClick={() => remove(p.id)} data-testid={`delete-${p.sku}`}><Trash2 size={17} /></button>
                  </div>
                </div>
              </article>
            );
          })}
          {loading && products.length === 0 && [0, 1, 2, 3].map((item) => (
            <div key={`skeleton-${item}`} className="lm-skeleton" style={{ height: 120 }} aria-hidden="true" />
          ))}
          {!loading && filtered.length === 0 && (
            <div className="lm-cards-empty">{showMountable ? "Nenhum produto pode ser montado com o estoque atual." : search || categoryFilter ? "Nenhum produto encontrado para esta busca/filtro." : "Nenhum produto cadastrado."}</div>
          )}
        </div>
      ) : (
      <div className="lm-table-wrap overflow-x-auto">
        <table className="lm-table">
          <thead><tr><th></th><th>Produto</th><th>Categoria</th><th>Estoque por tamanho</th><th className="lm-num">Total</th><th className="lm-num">Custo</th><th className="lm-num">Venda</th><th className="lm-num">Comissão</th><th>Prat.</th><th className="lm-actions-cell">Ações</th></tr></thead>
          <tbody>
            {filtered.map((p) => {
              const parents = parentsOf(p.id);
              return (
                <tr key={p.id} data-testid={`product-row-${p.sku}`}>
                  <td className="w-14">
                    <ProductThumbnail product={p} />
                  </td>
                  <td>
                    <div className="font-head font-semibold text-[15px]">{p.name}</div>
                    <div className="text-xs text-neutral-500">{[p.sku, categories.find((c) => c.id === p.subcategory_id)?.name, p.color, p.brand].filter(Boolean).join(" · ")}</div>
                    {(p.linked_ids || []).length > 0 && <div className="text-[11px] text-[#4B5320] font-semibold mt-0.5">↳ Monta com: {p.linked_ids.map((id) => byId[id]?.name).filter(Boolean).join(" + ")}</div>}
                    {showMountable && <div className="text-[11px] text-[#4B5320] font-semibold mt-0.5" data-testid={`mount-availability-${p.sku}`}>
                      Disponível para montar: {getMountableSizes(p, byId).map(({ size, quantity }) => `${size} (até ${quantity})`).join(", ")}
                    </div>}
                    {parents.length > 0 && <div className="text-[11px] text-[#9c7209] font-semibold mt-0.5">↳ Vinculado a: {parents.map((x) => x.name).join(", ")}</div>}
                  </td>
                  <td>{catName(p.category_id)}</td>
                  <td><SizeChips sizes={p.sizes} /></td>
                  <td className="lm-num font-head font-bold text-base">{(p.sizes || []).reduce((s, x) => s + Number(x.stock || 0), 0)}</td>
                  <td className="lm-num">{formatBRL(p.cost)}</td>
                  <td className="lm-num">{formatBRL(p.price)}</td>
                  <td className="lm-num">{formatBRL(p.commission ?? 1)}</td>
                  <td>{p.shelf || <span className="text-neutral-400">—</span>}</td>
                  <td className="lm-actions-cell">
                    {(p.linked_ids || []).length > 0 && <>
                      <button className="lm-icon-btn" title="Desmontar" aria-label={`Desmontar ${p.name}`} onClick={() => setDesmontar(p)} data-testid={`desmontar-${p.sku}`}><Scissors size={16} /></button>
                      <button className="lm-icon-btn" title="Montar" aria-label={`Montar ${p.name}`} onClick={() => setMontar(p)} data-testid={`montar-${p.sku}`}><PackagePlus size={16} /></button>
                    </>}
                    <button className="lm-icon-btn" aria-label={`Editar ${p.name}`} title="Editar" onClick={() => openEdit(p.id)} data-testid={`edit-${p.sku}`}><Pencil size={16} /></button>
                    <button className="lm-icon-btn" aria-label={`Compartilhar grade/estoque de ${p.name}`} title={sharingProductId === `${p.id}:stock` ? "Gerando imagem..." : "Compartilhar grade/estoque"} onClick={() => shareProductStock(p)} disabled={Boolean(sharingProductId)} data-testid={`share-stock-${p.sku}`}>{sharingProductId === `${p.id}:stock` ? <Loader2 size={16} className="animate-spin" /> : <Share2 size={16} />}</button>
                    <button className="lm-icon-btn" aria-label={`Compartilhar medidas de ${p.name}`} title={sharingProductId === `${p.id}:measurements` ? "Gerando imagem..." : "Compartilhar medidas"} onClick={() => shareProductMeasurements(p)} disabled={Boolean(sharingProductId)} data-testid={`share-measurements-${p.sku}`}>{sharingProductId === `${p.id}:measurements` ? <Loader2 size={16} className="animate-spin" /> : <TapeMeasureIcon size={16} />}</button>
                    <button className="lm-icon-btn danger" aria-label={`Excluir ${p.name}`} title="Excluir" onClick={() => remove(p.id)} data-testid={`delete-${p.sku}`}><Trash2 size={16} /></button>
                  </td>
                </tr>
              );
            })}
            {loading && products.length === 0 && [0, 1, 2, 3].map((item) => (
              <tr key={`skeleton-${item}`} aria-hidden="true"><td colSpan={10} className="p-2"><div className="lm-skeleton" style={{ height: 32 }} /></td></tr>
            ))}
            {!loading && filtered.length === 0 && <tr><td colSpan={10} className="text-center text-neutral-500 py-8">{showMountable ? "Nenhum produto pode ser montado com o estoque atual." : search || categoryFilter ? "Nenhum produto encontrado para esta busca/filtro." : "Nenhum produto cadastrado."}</td></tr>}
          </tbody>
        </table>
      </div>
      )}

      {shareTarget && (
        <div
          aria-hidden="true"
          style={{
            position: "fixed", left: -10000, top: 0,
            width: shareTarget.kind === "measurements"
              ? measurementsShareLayout(
                measurementsShareTable(shareTarget.product).names,
                measurementsShareTable(shareTarget.product).rows,
              ).width
              : 720,
            pointerEvents: "none", zIndex: -1, background: "#FBF9F4",
          }}
        >
          {shareTarget.kind === "measurements" ? (
            <ProductMeasurementsShareCard
              product={shareTarget.product}
              includePhoto={shareTarget.includePhoto}
              captureRef={shareTargetRef}
            />
          ) : (
            <ProductStockShareCard
              product={shareTarget.product}
              includePhoto={shareTarget.includePhoto}
              generatedAt={shareTarget.generatedAt}
              captureRef={shareTargetRef}
            />
          )}
        </div>
      )}

      {desmontar && <DesmontarDialog product={desmontar} byId={byId} onClose={() => setDesmontar(null)} onDone={() => { setDesmontar(null); load(); }} />}
      {montar && <MontarDialog product={montar} byId={byId} onClose={() => setMontar(null)} onDone={() => { setMontar(null); load(); }} />}

      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent className="w-full sm:max-w-3xl overflow-y-auto" style={{ background: "var(--panel-bg)", color: "var(--panel-fg)" }}>
          <SheetHeader><SheetTitle className="font-head text-xl">{editing?.id ? "Editar produto" : "Novo produto"}</SheetTitle></SheetHeader>
          {editing && (
            <div className="space-y-4 mt-4">
              <div className="flex items-center gap-4">
                <div className="w-20 h-20 rounded bg-[#E8E2D5] flex items-center justify-center overflow-hidden">
                  {editing.photo_url ? <img src={editing.photo_url} alt="" className="w-full h-full object-cover" /> : <ImageIcon className="text-neutral-500" />}
                </div>
              </div>
              <Field label="URL pública da imagem">
                <input
                  type="url"
                  className="lm-input"
                  placeholder="https://exemplo.com/foto-do-produto.jpg"
                  value={editing.photo_url || ""}
                  onChange={(event) => setEditing({ ...editing, photo_url: event.target.value })}
                  data-testid="p-photo-url"
                />
              </Field>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="Nome *"><input className="lm-input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} data-testid="p-name" /></Field>
                <Field label="SKU *"><input className="lm-input" value={editing.sku} onChange={(e) => setEditing({ ...editing, sku: e.target.value })} data-testid="p-sku" /></Field>
                <Field label="Categoria">
                  <select className="lm-input" value={editing.category_id || ""} onChange={(e) => setEditing({ ...editing, category_id: e.target.value, subcategory_id: "" })} data-testid="p-category">
                    <option value="">—</option>{topCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="Subcategoria">
                  <select className="lm-input" value={editing.subcategory_id || ""} onChange={(e) => setEditing({ ...editing, subcategory_id: e.target.value })} data-testid="p-subcategory">
                    <option value="">—</option>{subCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="Cor"><input className="lm-input" value={editing.color || ""} onChange={(e) => setEditing({ ...editing, color: e.target.value })} data-testid="p-color" /></Field>
                <Field label="Marca"><input className="lm-input" value={editing.brand || ""} onChange={(e) => setEditing({ ...editing, brand: e.target.value })} data-testid="p-brand" /></Field>
                <Field label="Custo (R$)"><input type="number" step="0.01" className="lm-input" value={editing.cost} onChange={(e) => setEditing({ ...editing, cost: Number(e.target.value) })} data-testid="p-cost" /></Field>
                <Field label="Venda (R$)"><input type="number" step="0.01" className="lm-input" value={editing.price} onChange={(e) => setEditing({ ...editing, price: Number(e.target.value) })} data-testid="p-price" /></Field>
                <Field label="Comissão por unidade (R$)"><input type="number" min="0" step="0.01" className="lm-input" value={editing.commission ?? 1} onChange={(e) => setEditing({ ...editing, commission: Number(e.target.value) })} data-testid="p-commission" /></Field>
                <Field label="Prateleira"><input className="lm-input" value={editing.shelf || ""} onChange={(e) => setEditing({ ...editing, shelf: e.target.value })} data-testid="p-shelf" /></Field>
              </div>

              <div className="lm-card p-3">
                <div className="flex items-center justify-between">
                  <div className="font-head text-sm">Grade de tamanhos {gridObj && <span className="text-xs text-neutral-500">({gridObj.name})</span>}</div>
                  <button type="button" className="lm-btn lm-btn-outline !py-1 !px-2 !text-xs" onClick={() => addSize()} data-testid="p-add-size">+ Tamanho</button>
                </div>
                {gridObj && <div className="flex flex-wrap gap-1 my-2">{gridObj.sizes.map((s) => (
                  <button key={s} type="button" className="chip hover:bg-[#d8cfbc]" onClick={() => addSize(s)} data-testid={`p-grid-${s}`}>+ {s}</button>
                ))}</div>}
                <Field label="Estoque mínimo por variação">
                  <input type="number" min="0" step="1" inputMode="numeric" className="lm-input" value={editing.stock_min ?? 0} onChange={(e) => setEditing({ ...editing, stock_min: Number(e.target.value) })} data-testid="p-min" />
                  <span className="text-xs text-neutral-500">Este mínimo será aplicado a cada tamanho do produto.</span>
                </Field>
                {editing.sizes.length > 0 && <div className="grid grid-cols-3 gap-2 mt-2 font-head text-[11px] text-neutral-600"><span>Tamanho</span><span>Estoque</span><span></span></div>}
                {editing.id && (
                  <p className="text-xs text-neutral-500 mt-1">
                    O estoque é somente leitura na edição. Ajuste o saldo pelo Estoque
                    (entrada, saída ou conferência), para ficar registrado no histórico.
                  </p>
                )}
                {editing.sizes.map((s, i) => (
                  <div key={i} className="grid grid-cols-3 gap-2 mt-1 items-center">
                    <input className="lm-input" value={s.size} onChange={(e) => setSize(i, { size: e.target.value })} data-testid={`p-size-${i}`} />
                    <input
                      type="number" min="0" step="1" inputMode="numeric"
                      className={`lm-input ${editing.id ? "bg-neutral-100 text-neutral-500" : ""}`}
                      value={s.stock}
                      readOnly={Boolean(editing.id)}
                      title={editing.id ? "Saldo atual (ajuste pelo Estoque)" : "Estoque inicial"}
                      onChange={(e) => setSize(i, { stock: Number(e.target.value) })}
                      data-testid={`p-stock-${i}`}
                    />
                    <button type="button" className="text-red-700 text-xs" onClick={() => removeSize(i)}>remover</button>
                  </div>
                ))}
              </div>

              <div className="lm-card p-3" data-testid="product-measurements-form">
                <div className="font-head text-sm">Medidas por tamanho</div>
                <p className="text-xs text-neutral-500 mt-1">
                  Cada tamanho da grade tem as suas medidas (cintura do P, cintura do M...).
                  Você define os nomes; valor livre, ex.: 82 ou 80-84. Dentro de um tamanho,
                  Ctrl + Mais (+) cria outra medida dele.
                </p>
                {editing._legacyMeasurementsExpanded && (
                  <p className="mt-2 border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900" data-testid="legacy-measurements-notice">
                    As medidas antigas deste produto (sem tamanho) foram copiadas para todos
                    os tamanhos como base — ajuste o valor de cada tamanho e salve.
                  </p>
                )}
                <CopyMeasurementsPanel editing={editing} setEditing={setEditing} products={products} />
                <datalist id="product-measurement-names">
                  {measurementNames(editing.measurements).map((name) => <option key={name} value={name} />)}
                </datalist>
                {(() => {
                  const grade = editing.sizes.map((size) => size.size).filter(Boolean);
                  const orphanSizes = [...new Set((editing.measurements || [])
                    .map((entry) => entry.size || "")
                    .filter((size) => !grade.includes(size)))];
                  const groups = grade.length
                    ? [...grade, ...orphanSizes]
                    : [""];
                  if (!grade.length && !(editing.measurements || []).length) {
                    return (
                      <p className="mt-2 text-xs text-neutral-500">
                        Adicione os tamanhos na grade acima para cadastrar as medidas de cada um.
                      </p>
                    );
                  }
                  return groups.map((size) => {
                    const rows = (editing.measurements || [])
                      .map((entry, index) => ({ entry, index }))
                      .filter(({ entry }) => (entry.size || "") === size);
                    const isOrphan = grade.length > 0 && !grade.includes(size);
                    const reusableNames = measurementNames(editing.measurements)
                      .filter((name) => !rows.some(({ entry }) => entry.name.toLocaleLowerCase() === name.toLocaleLowerCase()));
                    return (
                      <div
                        key={size || "sem-grade"}
                        className="mt-3 border-t border-neutral-200 pt-3"
                        data-add-row-section="measurements"
                        data-add-row-size={size}
                        data-testid={`product-measurements-size-${size || "sem-grade"}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-head text-sm">
                            {size ? `Tamanho ${size}` : "Medidas (produto sem grade)"}
                            {isOrphan && <span className="ml-2 text-xs font-normal text-red-700">fora da grade — remova ou recadastre no tamanho certo</span>}
                          </div>
                          {!isOrphan && (
                            <button
                              type="button"
                              className="lm-btn lm-btn-outline !py-1 !px-2 !text-xs"
                              onClick={() => addMeasurement(size)}
                              title="Atalho: Ctrl + Mais (+) dentro deste tamanho"
                              data-testid={`p-add-measurement-${size || "sem-grade"}`}
                            >
                              + Medida
                            </button>
                          )}
                        </div>
                        {rows.length > 0 && (
                          <div className="grid grid-cols-[minmax(0,1.45fr)_minmax(0,0.85fr)_54px_auto] gap-2 mt-2 font-head text-[11px] text-neutral-600">
                            <span>Nome da medida</span><span>Medida</span><span>Unidade</span><span></span>
                          </div>
                        )}
                        {rows.map(({ entry, index: i }) => (
                          <div key={i} className="grid grid-cols-[minmax(0,1.45fr)_minmax(0,0.85fr)_54px_auto] gap-2 mt-1 items-center">
                            <input className="lm-input !px-2" placeholder="Ex.: Cintura" list="product-measurement-names" value={entry.name} onChange={(e) => setEditing({ ...editing, measurements: editing.measurements.map((item, x) => x === i ? { ...item, name: e.target.value } : item) })} data-testid={`p-measurement-name-${i}`} aria-label={`Nome da medida ${i + 1} do tamanho ${size || "sem grade"}`} />
                            <input className="lm-input" placeholder="Ex.: 82" inputMode="decimal" value={entry.value} onChange={(e) => setEditing({ ...editing, measurements: editing.measurements.map((item, x) => x === i ? { ...item, value: e.target.value } : item) })} data-testid={`p-measurement-value-${i}`} aria-label={`Valor da medida ${i + 1} do tamanho ${size || "sem grade"}`} />
                            <input className="lm-input" placeholder="cm" value={entry.unit || "cm"} onChange={(e) => setEditing({ ...editing, measurements: editing.measurements.map((item, x) => x === i ? { ...item, unit: e.target.value } : item) })} data-testid={`p-measurement-unit-${i}`} aria-label={`Unidade da medida ${i + 1} do tamanho ${size || "sem grade"}`} />
                            <button type="button" className="text-red-700 text-xs" onClick={() => setEditing({ ...editing, measurements: editing.measurements.filter((_, x) => x !== i) })} aria-label={`Remover medida ${i + 1} do tamanho ${size || "sem grade"}`}>remover</button>
                          </div>
                        ))}
                        {!isOrphan && reusableNames.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1">
                            <span className="text-[11px] text-neutral-500">Reaproveitar nome:</span>
                            {reusableNames.map((name) => (
                              <button
                                key={name}
                                type="button"
                                className="chip hover:bg-[#d8cfbc]"
                                onClick={() => addMeasurement(size, name)}
                                data-testid={`p-measurement-reuse-${size || "sem-grade"}-${name}`}
                              >
                                + {name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>

              <LinkPicker editing={editing} setEditing={setEditing} products={products} />

              <div className="flex gap-2 pt-2">
                <button className="lm-btn lm-btn-olive" onClick={save} disabled={isPending("save")} data-testid="save-product">
                  {isPending("save") ? "Salvando..." : "Salvar"}
                </button>
                <button className="lm-btn lm-btn-outline" onClick={() => setEditing(null)}>Cancelar</button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
