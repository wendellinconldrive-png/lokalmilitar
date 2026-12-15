import React, { useEffect, useMemo, useState } from "react";
import { api, formatBRL, formatDateShort } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { CheckCircle, FileSpreadsheet, Printer, RotateCcw, Search } from "lucide-react";
import FilterMenu from "@/components/FilterMenu";
import {
  filterPayments,
  filterPaymentsByTypes,
  groupPaymentsByTypeAndStatus,
  summarizePayments,
  summarizePaymentsByType,
} from "@/pages/expensePayments";

const TYPE_LABELS = {
  INSUMO: "Insumo",
  VIAGEM: "Viagem",
  MANUTENCAO: "Manutenção",
  COMISSAO: "Comissão",
};

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
})[character]);

export default function ExpensePayments() {
  const { user } = useAuth();
  const [rows, setRows] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [categoryFilters, setCategoryFilters] = useState(() => Object.fromEntries(
    Object.keys(TYPE_LABELS).map((type) => [type, { status: "all", month: "" }]),
  ));
  const [searchTerm, setSearchTerm] = useState("");
  const [printTypes, setPrintTypes] = useState(() => new Set(Object.keys(TYPE_LABELS)));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activePaymentCycle, setActivePaymentCycle] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const [paymentsResponse, suppliersResponse, cycleResponse] = await Promise.all([
        api.get("/finance/payments"),
        api.get("/suppliers"),
        api.get("/finance/payment-cycles/active"),
      ]);
      setRows(paymentsResponse.data);
      setSuppliers(suppliersResponse.data);
      setActivePaymentCycle(cycleResponse.data || null);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar os gastos");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const supplierById = useMemo(
    () => Object.fromEntries(suppliers.map((supplier) => [supplier.id, supplier.name])),
    [suppliers],
  );
  const filteredRows = useMemo(() => rows.filter((row) => {
    if (row.payment_cycle_status === "awaiting_payment") return false;
    const filter = categoryFilters[row.type] || { status: "all", month: "" };
    return (filter.status === "all" || (filter.status === "paid" ? row.paid : !row.paid))
      && (!filter.month || String(row.date || "").slice(0, 7) === filter.month);
  }), [rows, categoryFilters]);
  const visibleRows = useMemo(
    () => filterPayments(filteredRows, searchTerm, TYPE_LABELS, supplierById),
    [filteredRows, searchTerm, supplierById],
  );
  const totals = useMemo(() => summarizePayments(visibleRows), [visibleRows]);
  const activeCategoryFilters = Object.entries(TYPE_LABELS).flatMap(([type, label]) => {
    const filter = categoryFilters[type];
    if (!filter || (filter.status === "all" && !filter.month)) return [];
    const parts = [];
    if (filter.status !== "all") parts.push(filter.status === "paid" ? "Pagos" : "Pendentes");
    if (filter.month) parts.push(filter.month);
    return [`${label}: ${parts.join(", ")}`];
  });
  const paymentGroups = useMemo(
    () => groupPaymentsByTypeAndStatus(visibleRows, TYPE_LABELS),
    [visibleRows],
  );
  const selectedRows = visibleRows.filter((row) => selectedIds.includes(`${row.source}:${row.id}`));
  const allVisibleSelected = visibleRows.length > 0 && selectedRows.length === visibleRows.length;

  const setVisibleSelection = (checked) => {
    const visibleKeys = new Set(visibleRows.map((row) => `${row.source}:${row.id}`));
    setSelectedIds((current) => [
      ...current.filter((id) => !visibleKeys.has(id)),
      ...(checked ? [...visibleKeys] : []),
    ]);
  };

  const updateCategoryFilter = (type, key, value) => {
    setCategoryFilters((current) => ({
      ...current,
      [type]: { ...current[type], [key]: value },
    }));
  };

  const closePaymentCycle = async () => {
    if (saving) return;
    if (!totals.pending) {
      toast.error("Não há saldo pendente para fechar");
      return;
    }
    if (!window.confirm(`Fechar ${formatBRL(totals.pending)} para pagamento? Os lançamentos pendentes serão separados e entrarão em uma nova etapa aguardando confirmação.`)) return;

    setSaving(true);
    try {
      const expenseIds = visibleRows
        .filter((row) => !row.paid && row.payment_cycle_status !== "awaiting_payment" && row.source === "expense")
        .map((row) => row.id);
      const commissionIds = visibleRows
        .filter((row) => !row.paid && row.payment_cycle_status !== "awaiting_payment" && row.source === "commission")
        .map((row) => row.id);
      const { data } = await api.post("/finance/payment-cycles/close", {
        expense_ids: expenseIds,
        commission_ids: commissionIds,
      });
      setActivePaymentCycle(data);
      setSelectedIds([]);
      await load();
      toast.success("Saldo separado para pagamento. Confirme quando o pagamento tiver sido realizado.");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível fechar o saldo para pagamento");
    } finally {
      setSaving(false);
    }
  };

  const confirmPaymentCycle = async () => {
    if (!activePaymentCycle || saving) return;
    if (!window.confirm(`Confirmar o pagamento de ${formatBRL(activePaymentCycle.total)} e fechar este ciclo? Os cálculos pendentes serão zerados.`)) return;

    setSaving(true);
    try {
      await api.post(`/finance/payment-cycles/${encodeURIComponent(activePaymentCycle.id)}/confirm`);
      setActivePaymentCycle(null);
      setSelectedIds([]);
      await load();
      toast.success("Ciclo filtrado fechado. Os novos lançamentos fora deste fechamento permanecem pendentes.");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível confirmar o pagamento");
    } finally {
      setSaving(false);
    }
  };

  const cancelPaymentCycle = async () => {
    if (!activePaymentCycle || saving) return;
    if (!window.confirm("Cancelar este fechamento e devolver os lançamentos ao saldo pendente?")) return;

    setSaving(true);
    try {
      await api.post(`/finance/payment-cycles/${encodeURIComponent(activePaymentCycle.id)}/cancel`);
      setActivePaymentCycle(null);
      await load();
      toast.success("Fechamento cancelado. Os lançamentos voltaram ao saldo pendente.");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível cancelar o fechamento");
    } finally {
      setSaving(false);
    }
  };

  const updatePaymentStatus = async (paid) => {
    if (!selectedRows.length || saving) return;
    const total = selectedRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    const action = paid ? "Marcar como pago" : "Reabrir como pendente";
    if (!window.confirm(`${action} ${selectedRows.length} lançamento(s), totalizando ${formatBRL(total)}?`)) return;

    setSaving(true);
    try {
      const expenseIds = selectedRows.filter((row) => row.source === "expense").map((row) => row.id);
      const commissionIds = selectedRows.filter((row) => row.source === "commission").map((row) => row.id);
      const { data } = await api.post("/finance/payments/status", {
        expense_ids: expenseIds,
        commission_ids: commissionIds,
        paid,
      });
      const updatedCount = data.updated.expenses + data.updated.commissions;
      if (updatedCount !== selectedRows.length) {
        toast.warning(`${updatedCount} de ${selectedRows.length} lançamento(s) foram atualizados; a lista será recarregada.`);
      } else {
        toast.success(paid ? "Pagamentos registrados" : "Pagamentos reabertos como pendentes");
      }
      setSelectedIds([]);
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível atualizar os pagamentos");
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const table = [
      ["Data", "Categoria", "Descrição", "Fornecedor/Vendedor/Veículo", "Detalhes", "Diária", "Valor", "Situação"],
      ...visibleRows.map((row) => [
        formatDateShort(row.date),
        TYPE_LABELS[row.type] || row.type,
        row.description,
        supplierById[row.third_party] || row.third_party,
        row.details,
        Number(row.daily_allowance || 0),
        row.amount,
        row.paid ? "PAGO" : "PENDENTE",
      ]),
    ];
    const csv = table.map((line) => line.map((value) => `"${String(value ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "gastos-e-pagamentos.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const printReport = () => {
    const printRows = filterPaymentsByTypes(visibleRows, printTypes);
    if (!printRows.length) {
      toast.error("Selecione pelo menos uma categoria com lançamentos para imprimir");
      return;
    }
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      toast.error("Permita pop-ups para gerar o relatório");
      return;
    }
    const printGroups = groupPaymentsByTypeAndStatus(printRows, TYPE_LABELS);
    const printTotals = summarizePayments(printRows);
    const rowsHtml = printGroups.map((group) => `
      <tr class="category-group"><th colspan="8">${escapeHtml(group.label)} — Total: ${escapeHtml(formatBRL(group.total))}</th></tr>
      ${group.statuses.map((status) => `
        <tr class="status-group">
          <td colspan="5">${escapeHtml(status.label)} (${status.rows.length} lançamento(s))</td>
          <td class="amount">${escapeHtml(formatBRL(status.rows.reduce((sum, row) => sum + Number(row.daily_allowance || 0), 0)))}</td>
          <td class="amount">${escapeHtml(formatBRL(status.total))}</td>
          <td></td>
        </tr>
        ${status.rows.map((row) => `<tr>
          <td>${escapeHtml(formatDateShort(row.date))}</td>
          <td>${escapeHtml(group.label)}</td>
          <td>${escapeHtml(row.description)}</td>
          <td>${escapeHtml(supplierById[row.third_party] || row.third_party)}</td>
          <td>${escapeHtml(row.details)}</td>
          <td class="amount">${escapeHtml(formatBRL(row.daily_allowance || 0))}</td>
          <td class="amount">${escapeHtml(formatBRL(row.amount))}</td>
          <td>${row.paid ? "PAGO" : "PENDENTE"}</td>
        </tr>`).join("")}
      `).join("")}
    `).join("");
    const categoryTotals = summarizePaymentsByType(printRows, TYPE_LABELS);
    const categoryRowsHtml = categoryTotals.map(({ label, total }) => `<tr>
      <td>${escapeHtml(label)}</td>
      <td class="amount">${escapeHtml(formatBRL(total))}</td>
    </tr>`).join("");
    printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Gastos e pagamentos</title>
      <style>
        @page{size:A4 landscape;margin:12mm}
        body{font:11px Arial,sans-serif;color:#222}
        h1{font-size:19px;color:#354017;margin:0 0 6px}
        .meta{margin-bottom:16px}
        .summary{display:flex;gap:12px;margin:12px 0}
        .summary div{border:1px solid #999;padding:8px;min-width:150px}
        .category-summary{width:auto;margin:0 0 16px}
        .category-summary th{background:#e8e2d5;color:#222}
        .category-group th{background:#354017}
        .status-group td{background:#e8e2d5;font-weight:bold}
        table{width:100%;border-collapse:collapse}
        th,td{border:1px solid #aaa;padding:6px;text-align:left}
        th{background:#263653;color:#fff}
        .amount{text-align:right;white-space:nowrap}
        tr{break-inside:avoid}
        thead{display:table-header-group}
      </style></head><body>
      <h1>LOKAL MILITAR — Gastos e pagamentos</h1>
      <div class="meta">Gerado em ${escapeHtml(new Date().toLocaleString("pt-BR"))} · Filtros: ${escapeHtml(activeCategoryFilters.join(" · ") || "Todas as categorias, situações e meses")}</div>
      <div class="summary">
        <div>Total: <strong>${escapeHtml(formatBRL(printTotals.total))}</strong></div>
        <div>Pago: <strong>${escapeHtml(formatBRL(printTotals.paid))}</strong></div>
        <div>Pendente: <strong>${escapeHtml(formatBRL(printTotals.pending))}</strong></div>
      </div>
      <table class="category-summary">
        <thead><tr><th colspan="2">Totais por categoria</th></tr></thead>
        <tbody>${categoryRowsHtml}</tbody>
      </table>
      <table><thead><tr><th>Data</th><th>Categoria</th><th>Descrição</th><th>Fornecedor/Vendedor/Veículo</th><th>Detalhes</th><th>Diária</th><th>Valor</th><th>Situação</th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="8">Nenhum gasto encontrado.</td></tr>'}</tbody></table>
      </body></html>`);
    printWindow.document.close();
    printWindow.setTimeout(() => printWindow.print(), 250);
  };

  if (user?.role !== "admin") {
    return <div className="lokal-panel p-4" role="alert">Somente administradores podem consultar e fechar pagamentos.</div>;
  }

  return (
    <div data-testid="expense-payments-page">
      <div className="lm-page-head flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1>Gastos & Pagamentos</h1>
          <p>Consulte despesas e comissões, confira o que está em aberto e registre os pagamentos.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <FilterMenu
            title="Filtros de gastos"
            description="Filtre cada categoria por mês e situação."
            triggerTestId="payments-filter-menu-toggle"
            contentTestId="payments-filters"
            activeCount={Object.values(categoryFilters).reduce((total, f) => total + (f.status !== "all" ? 1 : 0) + (f.month ? 1 : 0), 0)}
            onClear={() => setCategoryFilters(Object.fromEntries(Object.keys(TYPE_LABELS).map((type) => [type, { status: "all", month: "" }])))}
          >
              <div>
                <label className="block text-xs">
                  Buscar
                  <div className="relative mt-1">
                    <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                    <input
                      type="search"
                      className="lm-input lm-search-input w-full"
                      placeholder="Descrição, fornecedor, detalhes..."
                      value={searchTerm}
                      onChange={(event) => setSearchTerm(event.target.value)}
                      data-testid="payments-search"
                    />
                  </div>
                </label>
                <div className="space-y-3">
                  {Object.entries(TYPE_LABELS).map(([type, label]) => (
                    <fieldset key={type} className="rounded border border-neutral-200 p-3">
                      <legend className="px-1 text-sm font-semibold">{label}</legend>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="text-xs">
                          Situação
                          <select
                            className="lm-input mt-1 w-full"
                            value={categoryFilters[type].status}
                            onChange={(event) => updateCategoryFilter(type, "status", event.target.value)}
                            data-testid={`payments-status-filter-${type}`}
                          >
                            <option value="all">Pagos e pendentes</option>
                            <option value="pending">Pendentes</option>
                            <option value="paid">Pagas</option>
                          </select>
                        </label>
                        <label className="text-xs">
                          Mês
                          <input
                            type="month"
                            className="lm-input mt-1 w-full"
                            value={categoryFilters[type].month}
                            onChange={(event) => updateCategoryFilter(type, "month", event.target.value)}
                            data-testid={`payments-month-filter-${type}`}
                          />
                        </label>
                      </div>
                    </fieldset>
                  ))}
                </div>
                <fieldset className="border-t border-neutral-200 pt-3" data-testid="payments-print-categories">
                  <legend className="text-xs font-semibold mb-2">Categorias no relatório impresso</legend>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(TYPE_LABELS).map(([type, label]) => (
                      <label key={type} className="flex items-center gap-2 border border-neutral-200 rounded px-3 py-2 bg-white">
                        <input
                          type="checkbox"
                          checked={printTypes.has(type)}
                          onChange={(event) => setPrintTypes((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(type);
                            else next.delete(type);
                            return next;
                          })}
                          data-testid={`payments-print-category-${type}`}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
          </FilterMenu>
          <button className="lm-btn lm-btn-outline" onClick={exportCsv} disabled={!visibleRows.length} data-testid="payments-csv">
            <FileSpreadsheet size={15} />Exportar CSV
          </button>
          <button className="lm-btn lm-btn-dark" onClick={printReport} data-testid="payments-print">
            <Printer size={15} />Imprimir relatório
          </button>
        </div>
      </div>

      <section className="grid gap-3 sm:grid-cols-3 my-4" aria-label="Resumo de pagamentos">
        {[
          ["Total filtrado", totals.total],
          ["Pago", totals.paid],
          ["Pendente", totals.pending],
        ].map(([label, amount]) => (
          <div className="lokal-panel p-4" key={label}>
            <div className="text-xs text-neutral-500">{label}</div>
            <div className="font-head text-2xl font-bold">{formatBRL(amount)}</div>
          </div>
        ))}
      </section>

      {activePaymentCycle && (
        <section className="lokal-panel mb-3 border-l-4 border-amber-600 p-4" aria-label="Ciclo aguardando pagamento" data-testid="active-payment-cycle">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-xs font-mono uppercase text-amber-700">Aguardando confirmação de pagamento</div>
              <div className="mt-1 font-head text-2xl font-bold">{formatBRL(activePaymentCycle.total)}</div>
              <div className="text-xs text-neutral-500">
                {activePaymentCycle.expenses_count + activePaymentCycle.commissions_count} lançamento(s) separados deste ciclo
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className="lm-btn lm-btn-olive" onClick={confirmPaymentCycle} disabled={saving} data-testid="payments-confirm-cycle">
                <CheckCircle size={14} />{saving ? "Fechando..." : "Confirmar pagamento e fechar ciclo"}
              </button>
              <button className="lm-btn lm-btn-outline" onClick={cancelPaymentCycle} disabled={saving} data-testid="payments-cancel-cycle">
                <RotateCcw size={14} />Cancelar fechamento
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="flex flex-wrap gap-2 mb-3" aria-label="Ações de pagamento">
        <button className="lm-btn lm-btn-olive" onClick={() => updatePaymentStatus(true)} disabled={!selectedRows.length || saving} data-testid="payments-mark-paid">
          <CheckCircle size={14} />{saving ? "Salvando..." : `Marcar pagos (${selectedRows.length})`}
        </button>
        <button className="lm-btn lm-btn-outline" onClick={() => updatePaymentStatus(false)} disabled={!selectedRows.length || saving} data-testid="payments-mark-pending">
          <RotateCcw size={14} />Marcar pendentes
        </button>
        {!activePaymentCycle && (
          <button className="lm-btn lm-btn-dark" onClick={closePaymentCycle} disabled={!totals.pending || saving} data-testid="payments-close-cycle">
            <CheckCircle size={14} />Fechar para pagamento
          </button>
        )}
      </section>

      <div className="lm-table-wrap overflow-x-auto">
        <table className="lm-table">
          <thead>
            <tr>
              <th><input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={(event) => setVisibleSelection(event.target.checked)}
                aria-label="Selecionar todos os gastos visíveis"
                data-testid="payments-select-all"
              /></th>
              <th>Data</th><th>Categoria</th><th>Descrição</th><th>Fornecedor / vendedor / veículo</th>
              <th>Detalhes</th><th>Diária</th><th>Valor total</th><th>Situação</th>
            </tr>
          </thead>
          <tbody>
            {paymentGroups.map((group) => (
              <React.Fragment key={group.type}>
                <tr className="bg-neutral-100 font-bold" data-testid={`payments-category-${group.type}`}>
                  <td colSpan={9}>{group.label} · Total: {formatBRL(group.total)}</td>
                </tr>
                {group.statuses.map((status) => (
                  <React.Fragment key={`${group.type}-${status.paid ? "paid" : "pending"}`}>
                    <tr className="bg-[#E8E2D5]" data-testid={`payments-status-${group.type}-${status.paid ? "paid" : "pending"}`}>
                      <td colSpan={7} className="font-semibold">{status.label} · {status.rows.length} lançamento(s)</td>
                      <td className="font-semibold whitespace-nowrap">
                        {formatBRL(status.rows.reduce((sum, row) => sum + Number(row.daily_allowance || 0), 0))}
                      </td>
                      <td className="font-semibold whitespace-nowrap">{formatBRL(status.total)}</td>
                    </tr>
                    {status.rows.map((row) => {
                      const key = `${row.source}:${row.id}`;
                      return (
                        <tr key={key}>
                          <td><input
                            type="checkbox"
                            checked={selectedIds.includes(key)}
                            onChange={(event) => setSelectedIds((current) => event.target.checked
                              ? [...current, key]
                              : current.filter((id) => id !== key))}
                            aria-label={`Selecionar ${row.description}`}
                            data-testid={`payment-select-${row.source}-${row.id}`}
                          /></td>
                          <td>{formatDateShort(row.date)}</td>
                          <td>{group.label}</td>
                          <td>{row.description}</td>
                          <td>{supplierById[row.third_party] || row.third_party || "—"}</td>
                          <td>{row.details || "—"}</td>
                          <td className="font-semibold whitespace-nowrap">
                            {Number(row.daily_allowance || 0) > 0 ? formatBRL(row.daily_allowance) : "—"}
                          </td>
                          <td className="font-semibold whitespace-nowrap">{formatBRL(row.amount)}</td>
                          <td><span className={`badge ${row.paid ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>
                            {row.paid ? `Pago${row.paid_at ? ` · ${formatDateShort(row.paid_at)}` : ""}` : "Pendente"}
                          </span></td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                ))}
              </React.Fragment>
            ))}
            {!loading && visibleRows.length === 0 && <tr><td colSpan={9} className="text-center text-neutral-600 py-8">Nenhum gasto encontrado neste filtro.</td></tr>}
            {loading && <tr><td colSpan={9} className="text-center text-neutral-600 py-8">Carregando gastos...</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-neutral-500 mt-2">{visibleRows.length} lançamento(s) no filtro atual. Selecione linhas para atualizar o status de pagamento.</div>
    </div>
  );
}
