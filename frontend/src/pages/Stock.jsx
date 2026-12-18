import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, formatBRL, formatDate } from "@/lib/api";
import { toast } from "sonner";
import { Download, Upload, Printer, FileText, FileSpreadsheet, Search, Trash2, ExternalLink, Plus, ChevronRight, ChevronDown, Tag, MoreHorizontal, Minus, RotateCcw } from "lucide-react";
import FilterMenu, { FilterSection } from "@/components/FilterMenu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import ProductSearchSelect from "@/components/ProductSearchSelect";
import useSubmitLock from "@/hooks/useSubmitLock";
import useIsMobile from "@/hooks/useIsMobile";
import { useAuth } from "@/contexts/AuthContext";
import { getStockHistoryRows, groupStockHistoryRows } from "@/lib/stockHistory";
import { newIdempotencyKey } from "@/lib/idempotency";
import { buildStockPrintHtml } from "@/lib/stockPrint";
import { buildReconciliationHtml, buildReportHtml, buildShelfLabelsHtml } from "@/lib/reportPrint";
import {
  groupReconciliationRows, parseReconciliationDraft, reconciliationDivergences,
  reconciliationDraftKey, reconciliationProgress, serializeReconciliationDraft,
} from "@/lib/stockReconciliation";

const KIND_STYLE = {
  ENTRADA: "bg-green-100 text-green-800", SAIDA: "bg-red-100 text-red-800", AVARIA: "bg-red-200 text-red-900",
  DESMONTAGEM_SAIDA: "bg-amber-100 text-amber-800", DESMONTAGEM_ENTRADA: "bg-lime-100 text-lime-800",
  MONTAGEM_SAIDA: "bg-orange-100 text-orange-800", MONTAGEM_ENTRADA: "bg-blue-100 text-blue-800",
  SEM_BAIXA: "bg-amber-200 text-amber-950",
  DEVOLVIDO: "bg-yellow-100 text-yellow-900",
  BALANCO: "bg-blue-100 text-blue-800",
  ESTORNO: "bg-purple-100 text-purple-900",
};
const KIND_LABEL = {
  DESMONTAGEM_SAIDA: "Desmont. (−)", DESMONTAGEM_ENTRADA: "Desmont. (+)",
  MONTAGEM_SAIDA: "Montagem (−)", MONTAGEM_ENTRADA: "Montagem (+)",
  SEM_BAIXA: "Sem baixa",
  DEVOLVIDO: "Devolvido",
  BALANCO: "Balanço",
  ESTORNO: "Estorno",
};
const BLANK = { product_id: "", size: "", qty: 1, nf: "", reason: "", kind: "ENTRADA" };
const BLANK_ENTRY_ITEM = { product_id: "", size: "", qty: 1 };
// Imprimir completo/por categoria usa o mesmo formato em grade do
// "Exportar PDF" (PR #19); o formato antigo linha a linha foi aposentado.
const openPrint = (title, rows) => {
  const w = window.open("", "_blank");
  if (!w) return toast.error("Permita pop-ups para imprimir");
  w.document.write(buildStockPrintHtml(rows, { title }));
  w.document.close();
};

// Exportar PDF: mesmo escopo de linhas filtradas da tela, apresentação em grade.
const openStockPdfPrint = (rows) => {
  const w = window.open("", "_blank");
  if (!w) return toast.error("Permita pop-ups para imprimir");
  w.document.write(buildStockPrintHtml(rows, { title: "Estoque" }));
  w.document.close();
};

const printShelfLabels = (rows) => {
  if (!rows.length) return toast.error("Não há tamanhos com estoque para imprimir etiquetas");
  const printWindow = window.open("", "_blank");
  if (!printWindow) return toast.error("Permita pop-ups para imprimir etiquetas");
  printWindow.document.write(buildShelfLabelsHtml(rows));
  printWindow.document.close();
};

export default function Stock() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [products, setProducts] = useState([]);
  const [movements, setMovements] = useState([]);
  const [categories, setCategories] = useState([]);
  const [orders, setOrders] = useState([]);
  const [repairingOrders, setRepairingOrders] = useState(() => new Set());
  const [params] = useSearchParams();
  const [tab, setTab] = useState("posicao");
  const [q, setQ] = useState("");
  const deferredQ = useDeferredValue(q);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [expandedHistoryGroups, setExpandedHistoryGroups] = useState(() => new Set());
  const [cat, setCat] = useState(params.get("cat") || "");
  const [subcategory, setSubcategory] = useState("");
  const [onlyLow, setOnlyLow] = useState(params.get("low") === "1");
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [entryItems, setEntryItems] = useState([BLANK_ENTRY_ITEM]);
  const [entryPrintOpen, setEntryPrintOpen] = useState(false);
  const [entrySearch, setEntrySearch] = useState("");
  const [entryDate, setEntryDate] = useState("");
  const [selectedEntryGroups, setSelectedEntryGroups] = useState(() => new Set());
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [reconciliationSearch, setReconciliationSearch] = useState("");
  const [countedQuantities, setCountedQuantities] = useState({});
  const [blindCount, setBlindCount] = useState(false);
  const [openCategories, setOpenCategories] = useState(() => new Set());
  const [draftRestored, setDraftRestored] = useState(false);
  const [showDivergences, setShowDivergences] = useState(false);
  const [loading, setLoading] = useState(true);
  const { run: withSubmitLock, isPending } = useSubmitLock();
  const movementKeyRef = useRef("");
  const reconciliationKeyRef = useRef("");
  const isMobile = useIsMobile();

  const load = async () => {
    setLoading(true);
    try {
      const [p, m, c, o] = await Promise.all([api.get("/products"), api.get("/stock_movements"), api.get("/categories"), api.get("/orders")]);
      setProducts(p.data); setMovements(m.data); setCategories(c.data); setOrders(o.data);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar o estoque");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);
  const repairOrderStock = async (orderId) => {
    const order = orders.find((item) => item.id === orderId);
    if (!order) return toast.error("Pedido não encontrado. Atualize a tela e tente novamente.");
    setRepairingOrders((current) => new Set(current).add(orderId));
    try {
      await api.post(`/orders/${orderId}/repair-stock`);
      toast.success(`Baixa do pedido #${order.number} conferida e corrigida`);
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível corrigir a baixa do pedido");
    } finally {
      setRepairingOrders((current) => {
        const next = new Set(current);
        next.delete(orderId);
        return next;
      });
    }
  };

  const catMap = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c.name])), [categories]);
  const topCategories = useMemo(() => categories.filter((category) => !category.parent_id), [categories]);
  const subcategories = useMemo(
    () => categories.filter((category) => category.parent_id && (!cat || topCategories.find((parent) => parent.name === cat)?.id === category.parent_id)),
    [categories, cat, topCategories],
  );
  const allRows = useMemo(() => products.flatMap((p) => (p.sizes || []).map((s) => ({
    id: `${p.id}:${s.size}`, product_id: p.id, sku: p.sku, name: p.name, cat: catMap[p.category_id] || "-", subcategory_id: p.subcategory_id || "", subcategory: catMap[p.subcategory_id] || "", size: s.size, stock: Number(s.stock || 0),
    min: Number(s.stock_min || 0), cost: p.cost, price: p.price, shelf: p.shelf, color: p.color || "",
  }))), [products, catMap]);
  const rows = useMemo(() => allRows.filter((r) => (!cat || r.cat === cat) && (!subcategory || r.subcategory_id === subcategory) && (!onlyLow || (r.min > 0 && r.stock <= r.min))
    && (!deferredQ || (r.name + r.sku + r.size).toLowerCase().includes(deferredQ.toLowerCase()))),
  [allRows, cat, subcategory, onlyLow, deferredQ]);
  const groupedRows = useMemo(() => {
    const groups = new Map();
    rows.forEach((row) => {
      const group = groups.get(row.product_id);
      if (group) group.push(row);
      else groups.set(row.product_id, [row]);
    });
    return [...groups.entries()].map(([id, variants]) => ({ id, variants, product: variants[0] }));
  }, [rows]);
  const totals = (list) => ({ items: list.reduce((s, r) => s + r.stock, 0), value: list.reduce((s, r) => s + r.stock * Number(r.price || 0), 0) });
  const all = totals(allRows);

  const printBy = (byCat) => {
    if (byCat && !cat) return toast.error("Selecione uma categoria no filtro");
    const list = byCat ? allRows.filter((r) => r.cat === cat) : allRows;
    openPrint(byCat ? `Estoque · ${cat}` : "Estoque completo", list);
  };
  const reconciliationDraftStorageKey = reconciliationDraftKey(user);
  const clearReconciliationDraft = () => {
    try { window.localStorage.removeItem(reconciliationDraftStorageKey); } catch { /* ignore */ }
    setDraftRestored(false);
  };
  const openReconciliation = () => {
    reconciliationKeyRef.current = "";
    setReconciliationSearch("");
    setShowDivergences(false);
    let restored = null;
    try { restored = parseReconciliationDraft(window.localStorage.getItem(reconciliationDraftStorageKey)); } catch { /* ignore */ }
    if (restored) {
      setCountedQuantities(restored.quantities);
      setDraftRestored(true);
      toast.info("Rascunho da conferência recuperado. Confira os valores antes de finalizar.");
    } else {
      setCountedQuantities({});
      setDraftRestored(false);
    }
    setOpenCategories(new Set());
    setReconciliationOpen(true);
  };
  const discardReconciliationDraft = () => {
    if (!window.confirm("Descartar o rascunho da conferência? Todas as contagens preenchidas serão apagadas.")) return;
    clearReconciliationDraft();
    setCountedQuantities({});
    reconciliationKeyRef.current = "";
    toast.success("Rascunho da conferência descartado");
  };
  // Rascunho automático no aparelho: sobrevive a fechar o app, queda de
  // internet e celular desligar. Só sai ao finalizar com sucesso ou descartar.
  useEffect(() => {
    if (!reconciliationOpen) return undefined;
    const timer = window.setTimeout(() => {
      try {
        const raw = serializeReconciliationDraft(countedQuantities);
        if (raw) window.localStorage.setItem(reconciliationDraftStorageKey, raw);
        else window.localStorage.removeItem(reconciliationDraftStorageKey);
      } catch { /* sem localStorage, sem rascunho */ }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [reconciliationOpen, countedQuantities, reconciliationDraftStorageKey]);
  const printReconciliationSheet = () => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return toast.error("Permita pop-ups para imprimir a conferência");
    printWindow.document.write(buildReconciliationHtml(allRows, { blind: blindCount }));
    printWindow.document.close();
  };
  const submitReconciliation = () => withSubmitLock("stock-reconciliation", async () => {
    const enteredRows = allRows.flatMap((row) => {
      const rawQuantity = countedQuantities[row.id];
      if (rawQuantity === undefined || rawQuantity.trim() === "") return [];
      const quantity = Number(rawQuantity);
      if (!Number.isInteger(quantity) || quantity < 0) return [{ invalid: true }];
      return [{ product_id: row.product_id, size: row.size, quantity }];
    });
    if (!enteredRows.length) return toast.error("Informe a contagem de ao menos um tamanho");
    if (enteredRows.some((row) => row.invalid)) return toast.error("Informe quantidades inteiras iguais ou maiores que zero");

    let updated;
    try {
      reconciliationKeyRef.current ||= newIdempotencyKey();
      ({ data: { updated } } = await api.post("/stock_movements/reconcile", {
        items: enteredRows,
        idempotency_key: reconciliationKeyRef.current,
      }));
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível aplicar a conferência do estoque");
      if (error.response?.status === 409) {
        reconciliationKeyRef.current = "";
        clearReconciliationDraft();
        setCountedQuantities({});
        try {
          await load();
        } catch {
          toast.error("Não foi possível atualizar o estoque após o conflito. Atualize a página antes de tentar novamente.");
        }
      }
      return;
    }

    toast.success(updated ? `${updated} quantidade(s) corrigida(s) no estoque` : "As quantidades informadas já estavam corretas");
    reconciliationKeyRef.current = "";
    clearReconciliationDraft();
    setCountedQuantities({});
    setReconciliationOpen(false);
    try {
      await load();
    } catch {
      toast.error("A conferência foi aplicada, mas não foi possível atualizar os dados da tela.");
    }
  });
  const reconciliationGroups = groupReconciliationRows(allRows, countedQuantities, reconciliationSearch);
  const reconciliationTotals = reconciliationProgress(allRows, countedQuantities);
  const divergences = reconciliationDivergences(allRows, countedQuantities);
  const divergentRows = divergences.filter((row) => row.invalid || row.diff !== 0);
  const toggleCategory = (name) => setOpenCategories((current) => {
    const next = new Set(current);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });
  const exportExcel = () => {
    const head = ["SKU", "Produto", "Categoria", "Tamanho", "Qtd", "Custo", "Venda", "Local"];
    const csv = [head, ...rows.map((r) => [r.sku, r.name, r.cat, r.size, r.stock, r.cost, r.price, r.shelf || ""])]
      .map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv" })); a.download = "estoque-lokal-militar.csv"; a.click();
  };

  const product = products.find((p) => p.id === form.product_id);
  const submit = () => withSubmitLock("movement", async () => {
    if (modal === "in") {
      const invalidIndex = entryItems.findIndex((item) => (
        !item.product_id || !item.size || !Number.isInteger(Number(item.qty)) || Number(item.qty) <= 0
      ));
      if (invalidIndex >= 0) return toast.error(`Preencha produto, tamanho e quantidade inteira maior que zero do item ${invalidIndex + 1}`);

      const itemsWithKeys = entryItems.map((item) => ({
        ...item,
        idempotency_key: item.idempotency_key || newIdempotencyKey(),
      }));
      setEntryItems(itemsWithKeys);
      for (let index = 0; index < itemsWithKeys.length; index += 1) {
        const item = itemsWithKeys[index];
        const itemProduct = products.find((p) => p.id === item.product_id);
        try {
          await api.post("/stock_movements", {
            product_id: item.product_id,
            size: item.size,
            qty: Number(item.qty),
            nf: form.nf,
            reason: form.reason,
            kind: "ENTRADA",
            product_name: itemProduct?.name,
            sku: itemProduct?.sku,
            idempotency_key: item.idempotency_key,
          });
        } catch (error) {
          const remainingItems = itemsWithKeys.slice(index);
          setEntryItems(remainingItems);
          toast.error(
            `Não foi possível registrar o item ${index + 1}. ${index > 0 ? `${index} entrada(s) já foram registradas. ` : ""}${error.response?.data?.detail || "Revise os itens restantes e tente novamente."}`,
          );
          return;
        }
      }

      toast.success(`${itemsWithKeys.length} entrada(s) de estoque registrada(s)`);
      setModal(null); setForm(BLANK); setEntryItems([BLANK_ENTRY_ITEM]); load();
      return;
    }
    if (!form.product_id || !form.size || !Number.isInteger(Number(form.qty)) || Number(form.qty) <= 0) {
      return toast.error("Produto, tamanho e quantidade inteira maior que zero são obrigatórios");
    }
    try {
      movementKeyRef.current ||= newIdempotencyKey();
      await api.post("/stock_movements", {
        product_id: form.product_id,
        size: form.size,
        qty: Number(form.qty),
        nf: form.nf || null,
        reason: form.reason,
        kind: form.kind,
        product_name: product?.name,
        sku: product?.sku,
        idempotency_key: movementKeyRef.current,
      });
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível registrar a movimentação");
      return;
    }
    movementKeyRef.current = "";
    toast.success(form.kind === "ENTRADA" ? "Entrada registrada" : "Saída registrada");
    setModal(null); setForm(BLANK); load();
  });
  const delMov = async (id) => {
    if (!window.confirm("Estornar esta movimentação? O registro original fica no histórico, marcado como estornado.")) return;
    try {
      await api.delete(`/stock_movements/${id}`);
      toast.success("Movimentação estornada e estoque atualizado");
      load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível estornar a movimentação");
    }
  };
  const printOrder = (orderId) => {
    const order = orders.find((item) => item.id === orderId);
    if (!order) return toast.error("Pedido relacionado não encontrado");
    window.open(`/pedidos?printOrder=${encodeURIComponent(orderId)}`, "_blank", "noopener,noreferrer");
  };
  const entryGroups = useMemo(() => {
    const groupedEntries = new Map();
    movements.filter((movement) => (
      movement.kind === "ENTRADA"
      && !movement.reversed_at
      && movement.reason !== "Estoque inicial do cadastro do produto"
    )).forEach((entry) => {
      const nf = entry.nf?.trim() || "";
      const entryDate = entry.created_at?.slice(0, 10) || "";
      const groupKey = nf ? `nf:${nf}` : `without-nf:${entryDate}`;
      const group = groupedEntries.get(groupKey) || { nf, items: [] };
      group.items.push(entry);
      groupedEntries.set(groupKey, group);
    });
    return [...groupedEntries.entries()].map(([id, group]) => ({ id, ...group }));
  }, [movements]);
  const filteredEntryGroups = entryGroups.filter(({ nf, items }) => {
    const search = entrySearch.trim().toLocaleLowerCase();
    const matchesSearch = !search || `${nf} ${items.map((item) => `${item.product_name} ${item.sku || ""} ${item.reason || ""}`).join(" ")}`.toLocaleLowerCase().includes(search);
    const matchesDate = !entryDate || items.some((item) => item.created_at?.slice(0, 10) === entryDate);
    return matchesSearch && matchesDate;
  });
  const printSelectedEntries = () => {
    const groupsToPrint = entryGroups.filter(({ id }) => selectedEntryGroups.has(id));
    if (!groupsToPrint.length) return toast.error("Selecione ao menos uma entrada para imprimir");
    const printWindow = window.open("", "_blank");
    if (!printWindow) return toast.error("Permita pop-ups para imprimir as entradas");
    const totalPieces = groupsToPrint.reduce((sum, { items }) => sum + items.reduce((itemSum, item) => itemSum + Number(item.qty || 0), 0), 0);
    printWindow.document.write(buildReportHtml({
      title: "Entradas de estoque",
      cards: [
        { label: "grupos de entrada", value: groupsToPrint.length },
        { label: "peças no total", value: totalPieces },
      ],
      sections: groupsToPrint.map(({ nf, items }) => {
        const orderedItems = [...items].sort((a, b) => (a.created_at || "").localeCompare(b.created_at || ""));
        const groupTotal = orderedItems.reduce((sum, item) => sum + Number(item.qty || 0), 0);
        const dates = [...new Set(orderedItems.map((item) => formatDate(item.created_at)))];
        const reasons = [...new Set(orderedItems.map((item) => item.reason).filter(Boolean))];
        return {
          title: nf ? `Nota Fiscal ${nf}` : "Entrada sem número de NF",
          titleNote: `${groupTotal} peça(s)`,
          note: `Data: ${dates.join(" · ") || "—"}${reasons.length ? ` · Observação: ${reasons.join(" · ")}` : ""}`,
          headers: ["SKU", "Produto", "Tamanho", "Quantidade"],
          aligns: ["left", "left", "center", "right"],
          rows: orderedItems.map((item) => [item.sku || "—", item.product_name, item.size || "—", item.qty]),
          footerRows: [["", "", "Total da entrada", groupTotal]],
        };
      }),
    }));
    printWindow.document.close();
    setEntryPrintOpen(false);
    setSelectedEntryGroups(new Set());
  };
  const movs = useMemo(() => {
    const search = q.trim().toLocaleLowerCase();
    return getStockHistoryRows(movements, orders).filter((movement) => (
      !search || `${movement.product_name} ${movement.reason || ""} ${movement.sku || ""} ${movement.nf || ""} ${movement.order_number || ""} ${movement.created_by_name || ""} ${movement.reversed_by_name || ""}`
        .toLocaleLowerCase().includes(search)
    ));
  }, [movements, orders, q]);

  const historyEntries = useMemo(() => groupStockHistoryRows(movs), [movs]);
  const toggleHistoryGroup = (id) => setExpandedHistoryGroups((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const toggleStockGroup = (id) => setExpandedGroups((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const openEntryFor = (row) => {
    movementKeyRef.current = "";
    setForm({ ...BLANK, kind: "ENTRADA" });
    setEntryItems([{ product_id: row.product_id, size: row.size || "", qty: 1 }]);
    setModal("in");
  };
  const openExitFor = (row) => {
    movementKeyRef.current = "";
    setForm({ ...BLANK, kind: "SAIDA", product_id: row.product_id, size: row.size || "" });
    setModal("out");
  };

  const renderHistoryRow = (m, nested) => (
      <tr key={m.id} className={nested ? "lm-history-nested-row" : undefined}>
        <td className="text-xs whitespace-nowrap">{formatDate(m.created_at)}</td>
        <td>
          <span className={`badge ${KIND_STYLE[m.historyKind] || "bg-neutral-200"}`}>{KIND_LABEL[m.historyKind] || m.historyKind}</span>
          {m.isReversed && <div className="text-xs text-purple-900 mt-1">Estornado</div>}
        </td>
        <td className={`font-head ${nested ? "pl-10" : ""}`}>{m.product_name}{m.order_id && <button className="ml-2 inline-flex items-center gap-1 text-xs underline" onClick={() => printOrder(m.order_id)} title="Abrir impressão A4 do pedido"><ExternalLink size={12} />Pedido #{m.order_number || orders.find((o) => o.id === m.order_id)?.number || ""}</button>}</td>
        <td><span className="chip">{m.size}</span></td>
        <td>
          <div>{m.qty}</div>
          {m.groupedCount === 1 && m.previous_quantity != null && m.quantity_after != null && (
            <div className="text-xs whitespace-nowrap text-neutral-500">
              Saldo {m.previous_quantity} → {m.quantity_after}
            </div>
          )}
          {m.groupedCount > 1 && <div className="text-xs text-neutral-500">{m.groupedCount} movimentações</div>}
        </td>
        <td>
          {m.expectedQty == null ? "—" : (
            <span className={m.reconciliation === "matched" ? "text-green-800" : "font-semibold text-red-700"} data-testid="stock-history-reconciliation">
              {m.expectedQty}
              {m.reconciliation === "matched" ? " · OK" : m.reconciliation === "missing" ? " · Sem saída" : ` · Histórico ${m.qty > m.expectedQty ? "+" : ""}${m.qty - m.expectedQty}`}
            </span>
          )}
        </td>
        <td className="text-sm">
          {m.reason}
          {m.stock_sync_ignored && (
            <span className="ml-1 text-xs text-neutral-500" title="A baixa foi mantida quando o pedido voltou para Anotado">
              (baixa mantida; pedido em Anotado)
            </span>
          )}
        </td>
        <td className="text-sm">
          {m.created_by_name || "—"}
          {m.reversed_by_name && <div className="text-xs text-neutral-500">Estornado por {m.reversed_by_name}</div>}
        </td>
        <td>{m.nf}</td>
        <td className="whitespace-nowrap">
          {isAdmin && m.order_id && m.reconciliation && m.reconciliation !== "matched" && (
            <button
              className="text-xs underline mr-2 disabled:opacity-50"
              onClick={() => repairOrderStock(m.order_id)}
              disabled={repairingOrders.has(m.order_id)}
              data-testid={`repair-order-stock-${m.order_id}`}
            >
              {repairingOrders.has(m.order_id) ? "Corrigindo..." : "Corrigir baixa"}
            </button>
          )}
          {!m.order_id && !m.isReversed && !m.isReversal && <button className="p-1 hover:bg-purple-100 rounded" onClick={() => delMov(m.id)} aria-label="Estornar movimentação" title="Estornar movimentação"><RotateCcw size={14} /></button>}
        </td>
      </tr>
  );

  const renderHistoryCard = (m, nested) => (
      <article key={m.id} className={`lm-record-card ${nested ? "lm-history-nested" : ""}`}>
        <div className="lm-record-head">
          <span className="lm-record-title">{m.product_name}</span>
          <span className="lm-record-date">{formatDate(m.created_at)}</span>
        </div>
        <div className="lm-record-badges">
          <span className={`badge ${KIND_STYLE[m.historyKind] || "bg-neutral-200"}`}>{KIND_LABEL[m.historyKind] || m.historyKind}</span>
          {m.isReversed && <span className="lm-record-badge">Estornado</span>}
          <span className="lm-record-badge">Tam. {m.size || "—"}</span>
          <span className="lm-record-badge">Qtd. {m.qty}</span>
          {m.groupedCount === 1 && m.previous_quantity != null && m.quantity_after != null && (
            <span className="lm-record-badge">Saldo {m.previous_quantity} → {m.quantity_after}</span>
          )}
          {m.groupedCount > 1 && <span className="lm-record-badge">{m.groupedCount} movimentações</span>}
        </div>
        {(m.reason || m.nf || m.created_by_name || m.reversed_by_name) && (
          <p className="lm-record-meta">
            {[m.reason, m.nf ? `NF ${m.nf}` : "", m.created_by_name ? `por ${m.created_by_name}` : "", m.reversed_by_name ? `estornado por ${m.reversed_by_name}` : ""].filter(Boolean).join(" · ")}
            {m.stock_sync_ignored && <span> (baixa mantida; pedido voltou para Anotado sem movimentar)</span>}
          </p>
        )}
        {m.expectedQty != null && (
          <p className={`lm-record-meta ${m.reconciliation === "matched" ? "" : "font-semibold text-red-700"}`} data-testid="stock-history-reconciliation">
            Venda esperada: {m.expectedQty}
            {m.reconciliation === "matched" ? " · OK" : m.reconciliation === "missing" ? " · Sem saída" : ` · Histórico ${m.qty > m.expectedQty ? "+" : ""}${m.qty - m.expectedQty}`}
          </p>
        )}
        <div className="lm-record-foot">
            <span className="lm-record-meta">
              {m.order_id ? `Pedido #${m.order_number || orders.find((o) => o.id === m.order_id)?.number || ""}` : "Movimentação manual"}
            </span>
            <div className="lm-record-actions">
              {m.order_id && (
                <button type="button" className="lm-card-act" aria-label="Abrir impressão A4 do pedido" title="Imprimir pedido" onClick={() => printOrder(m.order_id)}><ExternalLink size={16} /></button>
              )}
              {isAdmin && m.order_id && m.reconciliation && m.reconciliation !== "matched" && (
                <button
                  type="button"
                  className="lm-btn lm-btn-outline"
                  onClick={() => repairOrderStock(m.order_id)}
                  disabled={repairingOrders.has(m.order_id)}
                  data-testid={`repair-order-stock-${m.order_id}`}
                >
                  {repairingOrders.has(m.order_id) ? "Corrigindo..." : "Corrigir baixa"}
                </button>
              )}
              {!m.order_id && !m.isReversed && !m.isReversal && (
                <button type="button" className="lm-card-act danger" aria-label="Estornar movimentação" title="Estornar movimentação" onClick={() => delMov(m.id)}><RotateCcw size={16} /></button>
              )}
            </div>
        </div>
      </article>
  );

  return (
    <div data-testid="stock-page">
      <div className="lm-page-head flex items-end justify-between gap-3 flex-wrap">
        <div><h1>Estoque — Entrada / Saída</h1><p>{loading ? "Carregando estoque..." : `${all.items} itens · ${formatBRL(all.value)} em valor de venda`}</p></div>
        <div className="flex gap-2">
          <button className="lm-btn lm-btn-olive" onClick={() => { movementKeyRef.current = ""; setForm({ ...BLANK, kind: "ENTRADA" }); setEntryItems([BLANK_ENTRY_ITEM]); setModal("in"); }} data-testid="btn-entry"><Download size={16} />Entrada (NF)</button>
          <button className="lm-btn lm-btn-red" onClick={() => { movementKeyRef.current = ""; setForm({ ...BLANK, kind: "SAIDA" }); setModal("out"); }} data-testid="btn-exit"><Upload size={16} />Saída / Avaria</button>
        </div>
      </div>

      <div className="lm-toolbar">
        <button className="lm-btn lm-btn-outline" onClick={openReconciliation} data-testid="btn-stock-reconciliation"><FileText size={15} />Conferência de estoque</button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="lm-btn lm-btn-outline" data-testid="stock-more-actions"><MoreHorizontal size={15} />Mais ações</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-64">
            <DropdownMenuItem onSelect={() => printBy(false)} data-testid="btn-print-full"><Printer size={15} />Imprimir estoque completo A4</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => printBy(true)} data-testid="btn-print-cat"><Printer size={15} />Imprimir estoque por categoria</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openStockPdfPrint(rows)} data-testid="btn-export-pdf"><FileText size={15} />Exportar PDF</DropdownMenuItem>
            <DropdownMenuItem onSelect={exportExcel} data-testid="btn-export-excel"><FileSpreadsheet size={15} />Exportar Excel</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="lm-toolbar">
        <div className="lm-seg">
          <button className={tab === "posicao" ? "on" : ""} onClick={() => setTab("posicao")} data-testid="tab-posicao">Posição atual</button>
          <button className={tab === "historico" ? "on" : ""} onClick={() => setTab("historico")} data-testid="tab-historico">Histórico</button>
        </div>
        {tab === "historico" && (
          <button
            className="lm-btn lm-btn-dark"
            onClick={() => {
              setEntrySearch("");
              setEntryDate("");
              setSelectedEntryGroups(new Set());
              setEntryPrintOpen(true);
            }}
            data-testid="btn-print-nf-entries"
          >
            <Printer size={15} />Imprimir entradas de estoque
          </button>
        )}
        <div className="lm-search relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true" />
          <input type="search" className="lm-input lm-search-input w-full" placeholder="Buscar produto, SKU ou tamanho..." aria-label="Buscar no estoque" value={q} onChange={(e) => setQ(e.target.value)} data-testid="stock-search" />
        </div>
        <FilterMenu
          title="Filtros de estoque"
          description="Refine a posição do estoque. A busca fica na barra acima."
          triggerTestId="stock-filter-menu-toggle"
          contentTestId="stock-filters"
          activeCount={(cat ? 1 : 0) + (subcategory ? 1 : 0) + (onlyLow ? 1 : 0)}
          onClear={() => { setCat(""); setSubcategory(""); setOnlyLow(false); }}
        >
          <FilterSection label="Categoria">
            <select className="lm-input w-full" value={cat} onChange={(e) => { setCat(e.target.value); setSubcategory(""); }} data-testid="stock-cat-filter" aria-label="Categoria">
              <option value="">Todas as categorias</option>{topCategories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
            </select>
          </FilterSection>
          <FilterSection label="Subcategoria">
            <select className="lm-input w-full" value={subcategory} onChange={(e) => setSubcategory(e.target.value)} data-testid="stock-subcategory-filter" aria-label="Subcategoria">
              <option value="">Todas as subcategorias</option>{subcategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </FilterSection>
          <FilterSection label="Situação">
            <button type="button" className={`lm-chip-btn ${onlyLow ? "on" : ""}`} aria-pressed={onlyLow} onClick={() => setOnlyLow((v) => !v)} data-testid="stock-only-low">
              Só estoque baixo
            </button>
          </FilterSection>
        </FilterMenu>
      </div>

      {isMobile ? (
        tab === "posicao" ? (
          <div className="lm-cards" data-testid="stock-cards">
            {groupedRows.map(({ id, variants, product: r }) => {
              const isGroup = variants.length > 1;
              const isExpanded = expandedGroups.has(id);
              const groupStock = variants.reduce((total, variant) => total + variant.stock, 0);
              const groupMin = variants.reduce((total, variant) => total + variant.min, 0);
              const groupIsLow = variants.some((variant) => variant.min > 0 && variant.stock <= variant.min);
              const level = groupMin > 0 ? Math.min(100, Math.round((groupStock / (groupMin * 2)) * 100)) : (groupStock > 0 ? 100 : 0);
              const single = isGroup ? null : variants[0];
              return (
                <article key={id} className="lm-record-card" data-testid={`stock-card-${id}`}>
                  <div className="lm-record-head">
                    <span className="lm-record-title">{r.name}{single ? ` · ${single.size}` : ""}</span>
                    <span className="lm-record-total">{groupStock} un</span>
                  </div>
                  <p className="lm-record-meta">
                    {[r.sku, r.cat, r.color, r.shelf ? `Prat. ${r.shelf}` : ""].filter(Boolean).join(" · ")}
                    {isGroup ? ` · ${variants.length} variedades` : ""}
                    {groupMin > 0 ? ` · mínimo ${groupMin}` : ""}
                  </p>
                  <div className={`lm-stock-bar ${groupIsLow ? "low" : ""}`} role="img" aria-label={groupIsLow ? "Estoque abaixo do mínimo" : "Nível de estoque"}>
                    <i style={{ width: `${level}%` }} />
                  </div>
                  {groupIsLow && (
                    <div className="lm-record-badges">
                      <span className="lm-record-badge late">{groupStock === 0 ? "Sem estoque" : "Abaixo do mínimo"}</span>
                    </div>
                  )}
                  {isGroup && (
                    <button
                      type="button"
                      className="lm-chip-btn mt-2"
                      onClick={() => toggleStockGroup(id)}
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? "Recolher" : "Expandir"} variedades de ${r.name}`}
                      data-testid={`stock-group-toggle-${id}`}
                    >
                      {isExpanded ? "Ocultar tamanhos" : `Ver ${variants.length} tamanhos`}
                    </button>
                  )}
                  {isGroup && isExpanded && (
                    <div className="lm-record-items">
                      {variants.map((variant) => (
                        <div key={variant.id} className="lm-record-item">
                          <span>
                            Tam. {variant.size}
                            <span className="sub"> · mín. {variant.min}{variant.min > 0 && variant.stock <= variant.min ? " · baixo" : ""}</span>
                          </span>
                          <span className="flex items-center gap-1">
                            <span className="val">{variant.stock} un</span>
                            <button type="button" className="lm-card-act" title="Entrada deste tamanho" aria-label={`Entrada de ${variant.name}, tamanho ${variant.size}`} onClick={() => openEntryFor(variant)} data-testid={`stock-entry-${variant.id}`}><Plus size={17} /></button>
                            <button type="button" className="lm-card-act" title="Saída deste tamanho" aria-label={`Saída de ${variant.name}, tamanho ${variant.size}`} onClick={() => openExitFor(variant)} data-testid={`stock-exit-${variant.id}`}><Minus size={17} /></button>
                            <button type="button" className="lm-card-act" title="Imprimir etiqueta deste tamanho" aria-label={`Imprimir etiqueta de ${variant.name}, tamanho ${variant.size}`} onClick={() => printShelfLabels([variant])} data-testid={`print-shelf-label-${variant.id}`}><Tag size={16} /></button>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="lm-record-foot">
                    <span className="lm-record-meta">Custo {formatBRL(r.cost)} · Venda {formatBRL(r.price)}</span>
                    <div className="lm-record-actions">
                      {single && <>
                        <button type="button" className="lm-card-act" title="Entrada de estoque" aria-label={`Entrada de ${r.name}, tamanho ${single.size}`} onClick={() => openEntryFor(single)} data-testid={`stock-entry-${single.id}`}><Plus size={17} /></button>
                        <button type="button" className="lm-card-act" title="Saída / avaria" aria-label={`Saída de ${r.name}, tamanho ${single.size}`} onClick={() => openExitFor(single)} data-testid={`stock-exit-${single.id}`}><Minus size={17} /></button>
                      </>}
                      <button
                        type="button"
                        className="lm-card-act"
                        title="Imprimir etiqueta(s) de prateleira"
                        aria-label={`Imprimir etiquetas de ${r.name}`}
                        onClick={() => printShelfLabels(variants.filter((variant) => variant.stock > 0))}
                        data-testid={`print-shelf-label-${id}`}
                      >
                        <Tag size={16} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
            {loading && rows.length === 0 && [0, 1, 2, 3].map((item) => (
              <div key={`skeleton-${item}`} className="lm-skeleton" style={{ height: 110 }} aria-hidden="true" />
            ))}
            {!loading && rows.length === 0 && (
              <div className="lm-cards-empty">{q || cat || subcategory || onlyLow ? "Nenhum item encontrado para esta busca/filtro." : "Nenhum item em estoque."}</div>
            )}
          </div>
        ) : (
          <div className="lm-cards" data-testid="stock-history-cards">
            {historyEntries.map((entry) => {
              if (entry.type === "single") return renderHistoryCard(entry.row, false);
              const isExpanded = expandedHistoryGroups.has(entry.id);
              const title = entry.groupKind === "order"
                ? `Pedido #${entry.order_number ?? ""}`
                : "Balanço — conferência de estoque";
              return (
                <article key={entry.id} className="lm-record-card" data-testid={`history-group-${entry.id}`}>
                  <div className="lm-record-head">
                    <span className="lm-record-title">{title}</span>
                    <span className="flex items-center">
                      <span className="lm-record-date">{formatDate(entry.created_at)}</span>
                      <button
                        type="button"
                        className="lm-record-expand"
                        onClick={() => toggleHistoryGroup(entry.id)}
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? "Ocultar" : "Mostrar"} movimentações de ${title}`}
                        title={`${isExpanded ? "Ocultar" : "Mostrar"} movimentações`}
                        data-testid={`toggle-history-group-${entry.id}`}
                      >
                        <ChevronDown size={18} className={`transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                      </button>
                    </span>
                  </div>
                  <div className="lm-record-badges">
                    <span className={`badge ${KIND_STYLE[entry.historyKind] || "bg-neutral-200"}`}>{KIND_LABEL[entry.historyKind] || entry.historyKind}</span>
                    <span className="lm-record-badge">{entry.itemCount} {entry.itemCount === 1 ? "item" : "itens"}</span>
                    <span className="lm-record-badge">{entry.totalPieces} {entry.totalPieces === 1 ? "peça" : "peças"}</span>
                    {entry.hasMismatch && <span className="lm-record-badge late">Conferir baixa</span>}
                  </div>
                  {entry.users.length > 0 && <p className="lm-record-meta">por {entry.users.join(", ")}</p>}
                  {isExpanded && (
                    <div className="lm-history-group-items">
                      {entry.rows.map((m) => renderHistoryCard(m, true))}
                    </div>
                  )}
                </article>
              );
            })}
            {movs.length === 0 && <div className="lm-cards-empty">Sem movimentações.</div>}
          </div>
        )
      ) : (
      <div className="lm-table-wrap overflow-x-auto">
        {tab === "posicao" ? (
          <table className="lm-table">
            <thead><tr><th>SKU</th><th>Produto</th><th>Categoria</th><th>Tamanho</th><th className="lm-num">Qtd</th><th className="lm-num">Custo</th><th className="lm-num">Venda</th><th>Local</th><th className="lm-actions-cell">Ações</th></tr></thead>
            <tbody>
              {groupedRows.map(({ id, variants, product: r }) => {
                const isGroup = variants.length > 1;
                const isExpanded = expandedGroups.has(id);
                const groupStock = variants.reduce((total, variant) => total + variant.stock, 0);
                const groupIsLow = variants.some((variant) => variant.min > 0 && variant.stock <= variant.min);
                return (
                  <React.Fragment key={id}>
                    <tr>
                      <td className="text-xs">{r.sku}</td>
                      <td className="font-head">
                        <div className="flex items-center gap-1">
                          {isGroup && (
                            <button
                              type="button"
                              className="rounded p-1 hover:bg-black/10"
                              onClick={() => setExpandedGroups((current) => {
                                const next = new Set(current);
                                if (next.has(id)) next.delete(id);
                                else next.add(id);
                                return next;
                              })}
                              aria-expanded={isExpanded}
                              aria-label={`${isExpanded ? "Recolher" : "Expandir"} variedades de ${r.name}`}
                              data-testid={`stock-group-toggle-${id}`}
                            >
                              <ChevronRight size={16} className={`transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                            </button>
                          )}
                          <span>{r.name}</span>
                        </div>
                      </td>
                      <td>{r.cat}</td>
                      <td><span className="chip">{isGroup ? `${variants.length} variedades` : r.size}</span></td>
                      <td className="lm-num">{groupIsLow ? <span className="chip chip-low" title="Estoque baixo">{groupStock}</span> : <span className="font-semibold">{groupStock}</span>}</td>
                      <td className="lm-num">{formatBRL(r.cost)}</td><td className="lm-num">{formatBRL(r.price)}</td><td>{r.shelf || <span className="text-neutral-400">—</span>}</td>
                      <td className="lm-actions-cell">
                        <button
                          type="button"
                          className="lm-icon-btn"
                          title="Imprimir etiqueta(s) de prateleira"
                          aria-label={`Imprimir etiquetas de ${r.name}`}
                          onClick={() => printShelfLabels(variants.filter((variant) => variant.stock > 0))}
                          data-testid={`print-shelf-label-${id}`}
                        >
                          <Tag size={15} />
                        </button>
                      </td>
                    </tr>
                    {isGroup && isExpanded && variants.map((variant) => (
                      <tr key={variant.id} className="bg-black/[0.03]">
                        <td className="text-xs">{variant.sku}</td>
                        <td className="font-head pl-10">{variant.name}</td>
                        <td>{variant.cat}</td>
                        <td><span className="chip">{variant.size}</span></td>
                        <td className="lm-num">{variant.min > 0 && variant.stock <= variant.min ? <span className="chip chip-low" title="Estoque baixo">{variant.stock}</span> : variant.stock}</td>
                        <td className="lm-num">{formatBRL(variant.cost)}</td><td className="lm-num">{formatBRL(variant.price)}</td><td>{variant.shelf || <span className="text-neutral-400">—</span>}</td>
                        <td className="lm-actions-cell">
                          <button
                            type="button"
                            className="lm-icon-btn"
                            title="Imprimir etiqueta deste tamanho"
                            aria-label={`Imprimir etiqueta de ${variant.name}, tamanho ${variant.size}`}
                            onClick={() => printShelfLabels([variant])}
                            data-testid={`print-shelf-label-${variant.id}`}
                          >
                            <Tag size={15} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                );
              })}
              {loading && rows.length === 0 && [0, 1, 2, 3].map((item) => (
                <tr key={`skeleton-${item}`} aria-hidden="true"><td colSpan={9} className="p-2"><div className="lm-skeleton" style={{ height: 24 }} /></td></tr>
              ))}
              {!loading && rows.length === 0 && <tr><td colSpan={9} className="text-center text-neutral-500 py-8">{q || cat || subcategory || onlyLow ? "Nenhum item encontrado para esta busca/filtro." : "Nenhum item em estoque."}</td></tr>}
            </tbody>
          </table>
        ) : (
          <table className="lm-table">
            <thead><tr><th>Data</th><th>Tipo</th><th>Produto</th><th>Tam</th><th>Qtd.</th><th>Venda</th><th>Motivo</th><th>Usuário</th><th>NF</th><th></th></tr></thead>
            <tbody>
              {historyEntries.map((entry) => {
                if (entry.type === "single") return renderHistoryRow(entry.row, false);
                const isExpanded = expandedHistoryGroups.has(entry.id);
                const title = entry.groupKind === "order"
                  ? `Pedido #${entry.order_number ?? ""}`
                  : "Balanço — conferência de estoque";
                return (
                  <React.Fragment key={entry.id}>
                    <tr data-testid={`history-group-${entry.id}`}>
                      <td className="text-xs whitespace-nowrap">{formatDate(entry.created_at)}</td>
                      <td>
                        <span className={`badge ${KIND_STYLE[entry.historyKind] || "bg-neutral-200"}`}>{KIND_LABEL[entry.historyKind] || entry.historyKind}</span>
                      </td>
                      <td className="font-head">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-neutral-200"
                            onClick={() => toggleHistoryGroup(entry.id)}
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? "Ocultar" : "Mostrar"} movimentações de ${title}`}
                            title={`${isExpanded ? "Ocultar" : "Mostrar"} movimentações`}
                            data-testid={`toggle-history-group-${entry.id}`}
                          >
                            <ChevronDown size={14} className={`transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                          </button>
                          <span>{title}</span>
                          {entry.groupKind === "order" && (
                            <button className="ml-2 inline-flex items-center gap-1 text-xs underline" onClick={() => printOrder(entry.order_id)} title="Abrir impressão A4 do pedido"><ExternalLink size={12} />Imprimir</button>
                          )}
                        </div>
                      </td>
                      <td><span className="chip">{entry.itemCount} {entry.itemCount === 1 ? "item" : "itens"}</span></td>
                      <td>
                        <div>{entry.totalPieces}</div>
                        <div className="text-xs text-neutral-500">{entry.totalPieces === 1 ? "peça" : "peças"}</div>
                      </td>
                      <td>
                        {entry.groupKind === "order"
                          ? (entry.hasMismatch
                            ? <span className="font-semibold text-red-700">Conferir baixa</span>
                            : <span className="text-green-800">OK</span>)
                          : "—"}
                      </td>
                      <td className="text-sm">{entry.groupKind === "order" ? "Movimentações do pedido" : "Ajuste por conferência de estoque"}</td>
                      <td className="text-sm">{entry.users.join(", ") || "—"}</td>
                      <td>—</td>
                      <td className="whitespace-nowrap">
                        {isAdmin && entry.groupKind === "order" && entry.hasMismatch && (
                          <button
                            className="text-xs underline mr-2 disabled:opacity-50"
                            onClick={() => repairOrderStock(entry.order_id)}
                            disabled={repairingOrders.has(entry.order_id)}
                            data-testid={`repair-order-stock-${entry.order_id}`}
                          >
                            {repairingOrders.has(entry.order_id) ? "Corrigindo..." : "Corrigir baixa"}
                          </button>
                        )}
                      </td>
                    </tr>
                    {isExpanded && entry.rows.map((m) => renderHistoryRow(m, true))}
                  </React.Fragment>
                );
              })}
              {movs.length === 0 && <tr><td colSpan={10} className="text-center text-neutral-500 py-8">Sem movimentações.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      )}

      <Dialog open={!!modal} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent data-testid="stock-modal">
          <DialogHeader><DialogTitle className="font-head">{modal === "in" ? "Entrada por NF" : "Saída / Avaria"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            {modal === "in" ? (
              <>
                <div className="space-y-3 max-h-[45vh] overflow-y-auto pr-1">
                  {entryItems.map((item, index) => {
                    const itemProduct = products.find((p) => p.id === item.product_id);
                    return (
                      <div key={index} className="border rounded p-3 space-y-2" data-testid={`entry-item-${index}`}>
                        <div className="flex items-center justify-between">
                          <span className="font-head text-sm">Produto {index + 1}</span>
                          {entryItems.length > 1 && (
                            <button type="button" className="p-1 text-red-700 hover:bg-red-100 rounded" onClick={() => setEntryItems(entryItems.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remover produto ${index + 1}`} data-testid={`remove-entry-item-${index}`}>
                              <Trash2 size={16} />
                            </button>
                          )}
                        </div>
                        <ProductSearchSelect
                          products={products}
                          value={item.product_id}
                          onChange={(productId) => setEntryItems(entryItems.map((entry, itemIndex) => itemIndex === index ? { ...entry, product_id: productId, size: "", idempotency_key: "" } : entry))}
                          inputClassName="lm-input"
                          testid={index === 0 ? "mov-product" : `mov-product-${index}`}
                        />
                        <div className="grid grid-cols-[1fr_120px] gap-2">
                          <select className="lm-input" value={item.size} onChange={(e) => setEntryItems(entryItems.map((entry, itemIndex) => itemIndex === index ? { ...entry, size: e.target.value, idempotency_key: "" } : entry))} data-testid={index === 0 ? "mov-size" : `mov-size-${index}`}>
                            <option value="">— Tamanho —</option>{(itemProduct?.sizes || []).map((s) => <option key={s.size} value={s.size}>{s.size} (atual {s.stock})</option>)}
                          </select>
                          <input className="lm-input" type="number" min="1" step="1" inputMode="numeric" placeholder="Quantidade" value={item.qty} onChange={(e) => setEntryItems(entryItems.map((entry, itemIndex) => itemIndex === index ? { ...entry, qty: e.target.value, idempotency_key: "" } : entry))} data-testid={index === 0 ? "mov-qty" : `mov-qty-${index}`} />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <button type="button" className="lm-btn lm-btn-outline w-full justify-center" onClick={() => setEntryItems([...entryItems, { ...BLANK_ENTRY_ITEM }])} data-testid="add-entry-item">
                  <Plus size={16} />Adicionar outro produto
                </button>
              </>
            ) : (
              <>
                <ProductSearchSelect
                  products={products}
                  value={form.product_id}
                  onChange={(productId) => { movementKeyRef.current = ""; setForm({ ...form, product_id: productId, size: "" }); }}
                  inputClassName="lm-input"
                  testid="mov-product"
                />
                <select className="lm-input" value={form.size} onChange={(e) => { movementKeyRef.current = ""; setForm({ ...form, size: e.target.value }); }} data-testid="mov-size">
                  <option value="">— Tamanho —</option>{(product?.sizes || []).map((s) => <option key={s.size} value={s.size}>{s.size} (atual {s.stock})</option>)}
                </select>
                <input className="lm-input" type="number" min="1" step="1" inputMode="numeric" placeholder="Quantidade" value={form.qty} onChange={(e) => { movementKeyRef.current = ""; setForm({ ...form, qty: e.target.value }); }} data-testid="mov-qty" />
              </>
            )}
            {modal === "in" && <input className="lm-input" placeholder="Número da NF" value={form.nf} onChange={(e) => { setEntryItems((items) => items.map((item) => ({ ...item, idempotency_key: "" }))); setForm({ ...form, nf: e.target.value }); }} data-testid="mov-nf" />}
            {modal === "out" && (
              <select className="lm-input" value={form.kind} onChange={(e) => { movementKeyRef.current = ""; setForm({ ...form, kind: e.target.value }); }} data-testid="mov-kind">
                <option value="SAIDA">Saída manual</option><option value="AVARIA">Avaria</option>
              </select>
            )}
            <input className="lm-input" placeholder="Observação / motivo" value={form.reason} onChange={(e) => { movementKeyRef.current = ""; setEntryItems((items) => items.map((item) => ({ ...item, idempotency_key: "" }))); setForm({ ...form, reason: e.target.value }); }} data-testid="mov-reason" />
            <button className={`lm-btn w-full justify-center ${modal === "in" ? "lm-btn-olive" : "lm-btn-red"}`} onClick={submit} disabled={isPending("movement")} data-testid="mov-submit">
              {isPending("movement") ? "Registrando..." : "Registrar"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={entryPrintOpen} onOpenChange={setEntryPrintOpen}>
        <DialogContent className="max-w-2xl" data-testid="entry-print-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">Selecionar entradas para impressão</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-neutral-600">Filtre por produto, SKU, número da NF ou data e marque as entradas que deseja imprimir.</p>
            <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
              <input
                className="lm-input"
                placeholder="Buscar produto, SKU ou número da NF..."
                value={entrySearch}
                onChange={(event) => setEntrySearch(event.target.value)}
                data-testid="entry-print-search"
              />
              <label className="flex items-center gap-2 text-sm">
                Data da entrada
                <input
                  type="date"
                  className="lm-input"
                  value={entryDate}
                  onChange={(event) => setEntryDate(event.target.value)}
                  data-testid="entry-print-date"
                />
              </label>
            </div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span>{filteredEntryGroups.length} entrada(s) encontrada(s)</span>
              <button
                type="button"
                className="text-olive-800 underline"
                onClick={() => setSelectedEntryGroups(new Set(filteredEntryGroups.map(({ id }) => id)))}
                disabled={!filteredEntryGroups.length}
                data-testid="entry-print-select-filtered"
              >
                Selecionar resultados
              </button>
            </div>
            <div className="max-h-64 space-y-2 overflow-y-auto rounded border p-2">
              {filteredEntryGroups.map(({ id, nf, items }) => {
                const dates = [...new Set(items.map((item) => item.created_at?.slice(0, 10)).filter(Boolean))];
                const productsInGroup = [...new Set(items.map((item) => item.product_name).filter(Boolean))];
                const quantity = items.reduce((total, item) => total + Number(item.qty || 0), 0);
                return (
                  <label key={id} className="flex cursor-pointer items-start gap-3 rounded border p-3 hover:bg-[#F4EFE3]">
                    <input
                      type="checkbox"
                      checked={selectedEntryGroups.has(id)}
                      onChange={(event) => setSelectedEntryGroups((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(id);
                        else next.delete(id);
                        return next;
                      })}
                      data-testid={`entry-print-select-${id}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{nf ? `NF ${nf}` : "Entrada sem número de NF"}</span>
                      <span className="block truncate text-sm text-neutral-600">{productsInGroup.join(", ") || "Produto não identificado"}</span>
                      <span className="block text-xs text-neutral-500">
                        {dates.map((date) => formatDate(date)).join(" · ") || "Data não informada"} · {items.length} item(ns) · Quantidade: {quantity}
                      </span>
                    </span>
                  </label>
                );
              })}
              {filteredEntryGroups.length === 0 && (
                <p className="py-6 text-center text-sm text-neutral-500">Nenhuma entrada encontrada para os filtros informados.</p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="lm-btn lm-btn-outline" onClick={() => setEntryPrintOpen(false)}>Cancelar</button>
              <button
                type="button"
                className="lm-btn lm-btn-olive"
                onClick={printSelectedEntries}
                disabled={selectedEntryGroups.size === 0}
                data-testid="entry-print-confirm"
              >
                <Printer size={15} />Imprimir selecionadas ({selectedEntryGroups.size})
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={reconciliationOpen} onOpenChange={setReconciliationOpen}>
        <DialogContent className="max-w-4xl" data-testid="stock-reconciliation-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">Conferência de estoque</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-neutral-600">
            Imprima a folha para contagem ou informe a quantidade conferida. Campos em branco não alteram o estoque.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              className="lm-input min-w-[200px] flex-1"
              placeholder="Buscar produto ou tamanho..."
              value={reconciliationSearch}
              onChange={(event) => setReconciliationSearch(event.target.value)}
              data-testid="stock-reconciliation-search"
            />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={blindCount} onChange={(event) => setBlindCount(event.target.checked)} data-testid="stock-blind-count" />
              Contagem cega (sem mostrar o sistema)
            </label>
            <button type="button" className="lm-btn lm-btn-dark" onClick={printReconciliationSheet} data-testid="btn-print-stock-reconciliation">
              <Printer size={15} />Imprimir folha de contagem
            </button>
          </div>
          {draftRestored && (
            <p className="border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900" role="status" data-testid="reconciliation-draft-restored">
              Rascunho recuperado deste aparelho. Confira os valores antes de finalizar ou descarte para começar do zero.
            </p>
          )}
          <p className="text-sm text-neutral-600" aria-live="polite" data-testid="reconciliation-progress">
            {reconciliationTotals.counted} de {reconciliationTotals.total} tamanho(s) conferido(s). O preenchimento é salvo automaticamente neste aparelho.
          </p>
          <div className="max-h-[55vh] space-y-2 overflow-auto pr-1">
            {reconciliationGroups.map((group) => {
              const expanded = Boolean(reconciliationSearch.trim()) || openCategories.has(group.name);
              return (
                <section key={group.name} className="rounded border" data-testid={`reconciliation-category-${group.name}`}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-semibold"
                    onClick={() => toggleCategory(group.name)}
                    aria-expanded={expanded}
                  >
                    <span className="flex items-center gap-1">
                      {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      {group.name}
                    </span>
                    <span className="text-xs font-normal text-neutral-500">{group.counted}/{group.total} conferido(s)</span>
                  </button>
                  {expanded && group.subcategories.map((sub) => (
                    <div key={sub.name || "geral"}>
                      {sub.name && (
                        <p className="bg-neutral-50 px-3 py-1 text-xs font-semibold text-neutral-600">
                          {sub.name} · {sub.counted}/{sub.total}
                        </p>
                      )}
                      <table className="lm-table">
                        <thead>
                          <tr><th>Produto</th><th>Tamanho</th>{!blindCount && <th>Quantidade atual</th>}<th>Contagem</th></tr>
                        </thead>
                        <tbody>
                          {sub.rows.map((row) => (
                            <tr key={row.id}>
                              <td>{row.name}</td>
                              <td>{row.size}</td>
                              {!blindCount && <td>{row.stock}</td>}
                              <td>
                                <input
                                  className="lm-input !w-28"
                                  type="number"
                                  min="0"
                                  step="1"
                                  inputMode="numeric"
                                  value={countedQuantities[row.id] ?? ""}
                                  onChange={(event) => { reconciliationKeyRef.current = ""; setCountedQuantities((current) => ({ ...current, [row.id]: event.target.value })); }}
                                  aria-label={`Contagem de ${row.name}, tamanho ${row.size}`}
                                  data-testid={`stock-count-${row.id}`}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </section>
              );
            })}
            {reconciliationGroups.length === 0 && <p className="py-6 text-center text-neutral-500">Nenhum tamanho encontrado.</p>}
          </div>
          {showDivergences && (
            <div className="max-h-[30vh] overflow-auto rounded border border-amber-300 bg-amber-50 p-3" data-testid="reconciliation-divergences">
              <p className="mb-2 text-sm font-semibold">
                Divergências sistema × contado: {divergentRows.length} de {divergences.length} conferido(s)
              </p>
              {divergentRows.length === 0
                ? <p className="text-sm">Nenhuma divergência: tudo que foi conferido bate com o sistema.</p>
                : (
                  <ul className="space-y-1 text-sm">
                    {divergentRows.map((row) => (
                      <li key={row.id}>
                        {row.name} · {row.size}: sistema {row.stock} → contado {row.invalid ? "inválido" : row.counted}
                        {!row.invalid && ` (${row.diff > 0 ? "+" : ""}${row.diff})`}
                      </li>
                    ))}
                  </ul>
                )}
              <p className="mt-2 text-xs text-neutral-600">Itens em branco não serão alterados. Confira antes de finalizar.</p>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-2">
            <button type="button" className="lm-btn lm-btn-outline text-red-700" onClick={discardReconciliationDraft} data-testid="btn-discard-reconciliation-draft">
              <Trash2 size={15} />Descartar rascunho
            </button>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="lm-btn lm-btn-outline" onClick={() => setReconciliationOpen(false)}>Fechar (rascunho fica salvo)</button>
              <button
                type="button"
                className="lm-btn lm-btn-dark"
                onClick={() => setShowDivergences((current) => !current)}
                data-testid="btn-reconciliation-divergences"
              >
                {showDivergences ? "Ocultar divergências" : `Ver divergências (${divergentRows.length})`}
              </button>
              <button
                type="button"
                className="lm-btn lm-btn-olive"
                onClick={submitReconciliation}
                disabled={isPending("stock-reconciliation")}
                data-testid="btn-submit-stock-reconciliation"
              >
                {isPending("stock-reconciliation") ? "Aplicando..." : "Finalizar e corrigir estoque"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
