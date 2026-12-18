import React, { useEffect, useMemo, useState } from "react";
import { api, formatBRL, formatDateShort } from "@/lib/api";
import { toast } from "sonner";
import { FileSpreadsheet, Printer, CircleCheck, UserPlus, Trash2, Pencil } from "lucide-react";
import FilterMenu from "@/components/FilterMenu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import CustomerSignaturePad from "@/components/CustomerSignaturePad";
import CustomerAddressFields from "@/components/CustomerAddressFields";
import { formatCustomerPhone } from "@/lib/customerFields";
import { useAuth } from "@/contexts/AuthContext";
import { getCurrentMonth, inPeriod, periodLabel } from "@/lib/commissionPeriod";
import { buildCommissionReportRows, summarizeCommissionReport } from "@/pages/commissionReport";
import useSubmitLock from "@/hooks/useSubmitLock";
import { buildReportHtml, summarizeBy, sumValues } from "@/lib/reportPrint";

const PERIODS = [["hoje", "Hoje"], ["semana", "Semana"], ["mes", "Mês"], ["todos", "Todos"]];
const EMPTY_VENDOR = {
  name: "", phone: "", cpf: "", cep: "", address_number: "",
  address: "", distance_km: 0, signature: "",
};
function VendorsPanel({ vendors, onEdit, onDelete }) {
  return (
    <div className="lm-card p-4" data-testid="vendors-panel">
      <div className="flex items-center justify-between mb-2">
        <h2 className="font-head text-lg font-semibold">Funcionários</h2>
        <span className="text-xs text-neutral-500">{vendors.length} cadastrado(s)</span>
      </div>
      <div className="max-h-44 space-y-1 overflow-y-auto">
        {vendors.map((v) => (
          <div key={v.id} className="flex items-center justify-between gap-2 bg-[#E8E2D5] rounded px-3 py-2 font-head text-sm">
            <div className="min-w-0">
              <div className="truncate">{v.name}</div>
              <div className="font-body text-xs">{formatCustomerPhone(v.phone) || "Sem telefone"}{v.cpf ? ` · CPF ${v.cpf}` : ""}</div>
            </div>
            <div className="flex shrink-0">
              <button onClick={() => onEdit(v)} title="Editar dados do funcionário" data-testid={`vendor-edit-${v.id}`}><Pencil size={14} /></button>
              <button onClick={() => onDelete(v.id)} title="Remover funcionário" data-testid={`vendor-del-${v.id}`}><Trash2 size={14} /></button>
            </div>
          </div>
        ))}
        {vendors.length === 0 && <div className="text-xs text-neutral-500">Nenhum funcionário cadastrado.</div>}
      </div>
    </div>
  );
}

export default function Commissions() {
  const { user } = useAuth();
  const [rows, setRows] = useState([]);
  const [orders, setOrders] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [stockMovements, setStockMovements] = useState([]);
  const [vendor, setVendor] = useState("ALL");
  const [period, setPeriod] = useState("mes");
  const [selectedMonth, setSelectedMonth] = useState(getCurrentMonth);
  const [paidF, setPaidF] = useState("all");
  const [vendorDialogOpen, setVendorDialogOpen] = useState(false);
  const [vendorForm, setVendorForm] = useState(EMPTY_VENDOR);
  const [editingVendorId, setEditingVendorId] = useState("");
  const { run: withSubmitLock, isPending } = useSubmitLock();

  const load = async () => {
    try {
      const [c, o, v, movements] = await Promise.all([
        api.get("/commissions"), api.get("/orders"), api.get("/vendors"), api.get("/stock_movements"),
      ]);
      setRows(c.data); setOrders(o.data); setVendors(v.data); setStockMovements(movements.data);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar comissões e funcionários");
    }
  };
  useEffect(() => { load(); }, []);

  const openNewVendor = () => {
    setVendorForm(EMPTY_VENDOR);
    setEditingVendorId("");
    setVendorDialogOpen(true);
  };
  const editVendor = async (vendorItem) => {
    try {
      const { data } = await api.get(`/vendors/${vendorItem.id}`);
      setEditingVendorId(data.id);
      setVendorForm({
        ...EMPTY_VENDOR,
        ...data,
        phone: formatCustomerPhone(data.phone),
      });
      setVendorDialogOpen(true);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar os dados do funcionário");
    }
  };
  const saveVendor = () => withSubmitLock("vendor", async () => {
    if (!vendorForm.name.trim() || !vendorForm.phone.trim() || !vendorForm.cpf.trim() || !vendorForm.signature) {
      toast.error("Informe nome, telefone, CPF e registre a assinatura");
      return;
    }
    const isEditing = Boolean(editingVendorId);
    const payload = {
      ...vendorForm,
      name: vendorForm.name.trim().toUpperCase(),
      phone: formatCustomerPhone(vendorForm.phone),
    };
    try {
      if (isEditing) await api.put(`/vendors/${editingVendorId}`, payload);
      else await api.post("/vendors", payload);
      await load();
      setVendorDialogOpen(false);
      setVendorForm(EMPTY_VENDOR);
      setEditingVendorId("");
      toast.success(isEditing ? "Dados do funcionário atualizados" : "Funcionário cadastrado");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível salvar o funcionário");
    }
  });
  const deleteVendor = async (id) => {
    if (!window.confirm("Remover funcionário?")) return;
    try {
      await api.delete(`/vendors/${id}`);
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível remover o funcionário");
    }
  };

  const orderById = useMemo(() => Object.fromEntries(orders.map((o) => [o.id, o])), [orders]);
  const reportStockMovements = useMemo(() => {
    const inboundKinds = new Set(["ENTRADA", "DESMONTAGEM_ENTRADA", "DESMONTAGEM_INV"]);
    return stockMovements.flatMap((movement) => {
      const order = orderById[movement.order_id];
      if (!order || !inPeriod(movement.created_at, period, selectedMonth) || (vendor !== "ALL" && order.vendor_name !== vendor)) return [];
      return [{
        ...movement,
        order,
        direction: inboundKinds.has(movement.kind) ? "ENTRADA" : "SAÍDA",
      }];
    });
  }, [stockMovements, orderById, period, selectedMonth, vendor]);
  const shown = useMemo(() => rows.filter((r) => (vendor === "ALL" || r.vendor_name === vendor) && inPeriod(r.created_at, period, selectedMonth)
    && (paidF === "all" || (paidF === "paid" ? r.paid : !r.paid))), [rows, vendor, period, selectedMonth, paidF]);
  const commissionReportRows = useMemo(
    () => buildCommissionReportRows(shown, orders, stockMovements),
    [shown, orders, stockMovements],
  );
  const commissionReportSummary = useMemo(
    () => summarizeCommissionReport(commissionReportRows),
    [commissionReportRows],
  );
  const pending = shown.filter((r) => !r.paid);
  const total = shown.reduce((s, r) => s + r.amount, 0);
  const items = shown.reduce((s, r) => s + r.items_count, 0);

  const pay = () => withSubmitLock("mark-paid", async () => {
    try {
      await api.post("/commissions/mark_paid", { ids: pending.map((r) => r.id) });
      toast.success("Comissões marcadas como pagas");
      load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível registrar o pagamento");
    }
  });
  const tableRows = shown.map((r) => [r.order_number, formatDateShort(r.created_at), r.vendor_name || "", orderById[r.order_id]?.customer_name || "", orderById[r.order_id]?.status || "", r.items_count, r.amount, r.paid ? "PAGA" : "PENDENTE"]);
  const movementRows = reportStockMovements.map((movement) => [
    movement.order.number,
    formatDateShort(movement.created_at),
    movement.order.vendor_name || "",
    movement.order.customer_name || "",
    movement.product_name || "",
    movement.size || "-",
    movement.direction,
    movement.qty,
    movement.kind,
    movement.reason || "",
  ]);
  const exportExcel = () => {
    const csv = [
      ["Comissões"],
      ["Pedido", "Data", "Vendedor", "Cliente", "Status", "Itens", "Comissão", "Situação"],
      ...tableRows,
      [],
      ["Movimentações de estoque vinculadas a pedidos (devoluções reduzem as unidades comissionáveis)"],
      ["Pedido", "Data", "Vendedor", "Cliente", "Produto", "Tamanho", "Movimento", "Quantidade", "Tipo", "Motivo"],
      ...movementRows,
    ]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv" })); a.download = "comissoes.csv"; a.click();
  };
  const printReport = () => {
    const w = window.open("", "_blank");
    if (!w) return toast.error("Permita pop-ups para imprimir o relatório");
    const reportPeriod = periodLabel(period, selectedMonth);
    const paidTotal = sumValues(shown.filter((r) => r.paid), (r) => r.amount);
    const pendingTotal = sumValues(shown.filter((r) => !r.paid), (r) => r.amount);
    const byVendor = summarizeBy(shown, (r) => r.vendor_name, (r) => r.amount);
    w.document.write(buildReportHtml({
      title: "Relatório de comissões",
      subtitle: `Vendedor: ${vendor === "ALL" ? "Todos" : vendor} · Período: ${reportPeriod}`,
      landscape: true,
      cards: [
        { label: "total de comissões", value: formatBRL(commissionReportSummary.commissionTotal) },
        { label: "pago", value: formatBRL(paidTotal) },
        { label: "pendente", value: formatBRL(pendingTotal) },
        { label: "pedidos analisados", value: commissionReportSummary.ordersAnalyzed },
      ],
      sections: [
        {
          title: "Resumo do período",
          headers: ["Indicador", "Quantidade"],
          aligns: ["left", "right"],
          rows: [
            ["Unidades vendidas", commissionReportSummary.soldUnits],
            ["Meias excluídas", commissionReportSummary.excludedSockUnits],
            ["Unidades elegíveis", commissionReportSummary.eligibleUnits],
            ["Unidades devolvidas descontadas", commissionReportSummary.discountedReturnUnits],
            ["Pedidos sem comissão", commissionReportSummary.zeroCommissionOrders],
            ["Unidades comissionáveis", commissionReportSummary.commissionableUnits],
          ],
        },
        {
          title: "Subtotal por vendedor",
          headers: ["Vendedor", "Pedidos", "Pago", "Pendente", "Total"],
          aligns: ["left", "center", "right", "right", "right"],
          rows: byVendor.groups.map((group) => [
            group.label,
            group.count,
            formatBRL(sumValues(shown.filter((r) => (r.vendor_name || "Sem identificação") === group.label && r.paid), (r) => r.amount)),
            formatBRL(sumValues(shown.filter((r) => (r.vendor_name || "Sem identificação") === group.label && !r.paid), (r) => r.amount)),
            formatBRL(group.total),
          ]),
          footerRows: [["Total", shown.length, formatBRL(paidTotal), formatBRL(pendingTotal), formatBRL(byVendor.total)]],
          empty: "Nenhuma comissão encontrada neste período.",
        },
        {
          title: "Detalhamento por pedido",
          note: "Meias identificadas pelo nome do produto são excluídas das unidades elegíveis. Devoluções são descontadas quando há movimentação de entrada vinculada ao pedido.",
          headers: ["Pedido", "Data", "Vendedor", "Cliente", "Vendidas", "Meias", "Elegíveis", "Devolvidas", "Comissionáveis", "Comissão", "Situação"],
          aligns: ["center", "center", "left", "left", "center", "center", "center", "center", "center", "right", "center"],
          rows: commissionReportRows.map((row) => [
            row.commission.order_number,
            formatDateShort(row.commission.created_at),
            row.commission.vendor_name || "—",
            row.order?.customer_name || "—",
            row.soldUnits, row.excludedSockUnits, row.eligibleUnits,
            row.discountedReturnUnits, row.commissionableUnits,
            formatBRL(row.commission.amount),
            row.commission.paid ? "PAGA" : "PENDENTE",
          ]),
          footerRows: [["", "", "", "Total", "", "", "", "", "", formatBRL(commissionReportSummary.commissionTotal), ""]],
          empty: "Nenhuma comissão encontrada neste período.",
        },
        {
          title: "Movimentações de estoque vinculadas a pedidos",
          headers: ["Pedido", "Data", "Vendedor", "Cliente", "Produto", "Tamanho", "Movimento", "Quantidade", "Tipo", "Motivo"],
          aligns: ["center", "center", "left", "left", "left", "center", "center", "center", "left", "left"],
          rows: movementRows,
          empty: "Nenhuma movimentação vinculada.",
        },
      ],
    }));
    w.document.close();
  };

  return (
    <div data-testid="commissions-page">
      <div className="lm-page-head flex items-end justify-between gap-3 flex-wrap">
        <div><h1>Comissões</h1><p>Comissão por unidade configurada em cada produto; devoluções ao estoque reduzem o valor comissionável.</p></div>
        <div className="flex gap-2 flex-wrap">
          <button className="lm-btn lm-btn-olive" onClick={openNewVendor} data-testid="vendor-new"><UserPlus size={15} />Cadastrar funcionário</button>
          <button className="lm-btn lm-btn-outline" onClick={exportExcel} data-testid="com-excel"><FileSpreadsheet size={15} />Excel</button>
          <button className="lm-btn lm-btn-outline" onClick={printReport} data-testid="com-print"><Printer size={15} />Imprimir relatório de comissão</button>
          {user?.role === "admin" && (
            <button className="lm-btn lm-btn-gold" disabled={!pending.length || isPending("mark-paid")} onClick={pay} data-testid="com-pay">
              <CircleCheck size={15} />{isPending("mark-paid") ? "Salvando..." : "Marcar como pago"}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-4">
        <div className="lm-hero p-6 lg:col-span-2" data-testid="com-hero">
          <div className="font-head text-xs tracking-[0.2em] text-[#C3B091]">Comissão — {vendor === "ALL" ? "todos os vendedores" : vendor} — {periodLabel(period, selectedMonth)}</div>
          <div className="font-stencil text-6xl md:text-7xl text-[#B8860B] my-2" data-testid="com-total">{formatBRL(total)}</div>
          <div className="flex flex-wrap gap-6 text-sm">
            <span><b className="text-white">{items}</b> produtos vendidos</span>
            <span><b className="text-white">{shown.length}</b> pedidos</span>
            <span>Pendente: <b className="text-white">{formatBRL(pending.reduce((s, r) => s + r.amount, 0))}</b></span>
          </div>
        </div>
        <VendorsPanel vendors={vendors} onEdit={editVendor} onDelete={deleteVendor} />
      </div>

      <div className="lm-toolbar">
        <FilterMenu
          title="Filtros de comissões"
          description="Refine por funcionário, período e situação."
          triggerTestId="com-filter-menu-toggle"
          contentTestId="com-filters"
          activeCount={(vendor !== "ALL" ? 1 : 0) + (paidF !== "all" ? 1 : 0)}
          onClear={() => { setVendor("ALL"); setPaidF("all"); }}
        >
          <label className="block text-xs">
            Funcionário
            <select className="lm-input mt-1 w-full" value={vendor} onChange={(e) => setVendor(e.target.value)} data-testid="com-vendor">
              <option value="ALL">Todos vendedores</option>{vendors.map((v) => <option key={v.id} value={v.name}>{v.name}</option>)}
            </select>
          </label>
          <div>
            <div className="mb-1 text-xs">Período</div>
            <div className="lm-seg w-full">{PERIODS.map(([k, l]) => <button key={k} className={period === k ? "on" : ""} onClick={() => setPeriod(k)} data-testid={`com-period-${k}`}>{l}</button>)}</div>
          </div>
          {period === "mes" && (
            <label className="block text-xs font-mono text-neutral-500">
              Mês das comissões
              <input
                type="month"
                className="lm-input mt-1 w-full"
                value={selectedMonth}
                onChange={(event) => setSelectedMonth(event.target.value)}
                data-testid="com-month"
              />
            </label>
          )}
          <label className="block text-xs">
            Situação
            <select className="lm-input mt-1 w-full" value={paidF} onChange={(e) => setPaidF(e.target.value)} data-testid="com-paid-filter">
              <option value="all">Pagas e pendentes</option><option value="pending">Só pendentes</option><option value="paid">Só pagas</option>
            </select>
          </label>
        </FilterMenu>
      </div>

      <div className="lm-table-wrap overflow-x-auto">
        <table className="lm-table">
          <thead><tr><th>Pedido</th><th>Data</th><th>Vendedor</th><th>Cliente</th><th>Status</th><th className="lm-num">Itens</th><th className="lm-num">Comissão</th><th>Situação</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td className="font-head font-bold">#{r.order_number}</td><td>{formatDateShort(r.created_at)}</td><td>{r.vendor_name}</td>
                <td>{orderById[r.order_id]?.customer_name}</td><td>{orderById[r.order_id]?.status}</td><td className="lm-num">{r.items_count}</td>
                <td className="lm-num font-semibold">{formatBRL(r.amount)}</td>
                <td><span className={`badge ${r.paid ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>{r.paid ? "Paga" : "Pendente"}</span></td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={8} className="text-center text-neutral-600 py-10">Nenhum pedido gerou comissão neste período.</td></tr>}
          </tbody>
        </table>
      </div>

      <section className="mt-6 space-y-2" data-testid="commission-stock-movements">
        <div>
          <h2 className="font-head text-lg font-semibold">Movimentações de estoque vinculadas a pedidos</h2>
          <p className="text-xs text-neutral-500">Entradas e saídas vinculadas a pedidos. Produtos devolvidos ao estoque são descontados da comissão da venda original.</p>
        </div>
        <div className="lm-table-wrap overflow-x-auto">
          <table className="lm-table">
            <thead><tr><th>Pedido</th><th>Data</th><th>Vendedor</th><th>Cliente</th><th>Produto</th><th>Tamanho</th><th>Movimento</th><th>Qtd.</th><th>Tipo</th><th>Motivo</th></tr></thead>
            <tbody>
              {reportStockMovements.map((movement) => (
                <tr key={movement.id}>
                  <td className="font-head font-bold">#{movement.order.number}</td>
                  <td>{formatDateShort(movement.created_at)}</td>
                  <td>{movement.order.vendor_name}</td>
                  <td>{movement.order.customer_name}</td>
                  <td>{movement.product_name}</td>
                  <td>{movement.size || "-"}</td>
                  <td>{movement.direction}</td>
                  <td>{movement.qty}</td>
                  <td>{movement.kind}</td>
                  <td>{movement.reason}</td>
                </tr>
              ))}
              {reportStockMovements.length === 0 && (
                <tr><td colSpan={10} className="text-center text-neutral-600 py-6">Nenhuma movimentação de estoque vinculada a pedido neste período.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <Dialog
        open={vendorDialogOpen}
        onOpenChange={(isOpen) => {
          setVendorDialogOpen(isOpen);
          if (!isOpen) {
            setVendorForm(EMPTY_VENDOR);
            setEditingVendorId("");
          }
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="vendor-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">{editingVendorId ? "Editar funcionário" : "Cadastrar funcionário"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-xs font-mono text-neutral-500">
              Nome completo *
              <input
                className="lm-input mt-1"
                value={vendorForm.name}
                onChange={(event) => setVendorForm((current) => ({ ...current, name: event.target.value }))}
                data-testid="vendor-name"
              />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-xs font-mono text-neutral-500">
                Celular *
                <input
                  className="lm-input mt-1"
                  type="tel"
                  inputMode="tel"
                  placeholder="(21) 98765-4321"
                  value={vendorForm.phone}
                  onChange={(event) => setVendorForm((current) => ({ ...current, phone: formatCustomerPhone(event.target.value) }))}
                  data-testid="vendor-phone"
                />
              </label>
              <label className="block text-xs font-mono text-neutral-500">
                CPF *
                <input
                  className="lm-input mt-1"
                  value={vendorForm.cpf}
                  onChange={(event) => setVendorForm((current) => ({ ...current, cpf: event.target.value }))}
                  data-testid="vendor-cpf"
                />
              </label>
            </div>
            <CustomerAddressFields editing={vendorForm} setEditing={setVendorForm} />
            <label className="block text-xs font-mono text-neutral-500">
              KM do depósito até o endereço
              <input className="lm-input mt-1" type="number" step="0.1" value={vendorForm.distance_km ?? ""} readOnly data-testid="vendor-distance" />
            </label>
            <CustomerSignaturePad
              initialValue={vendorForm.signature}
              onChange={(signature) => setVendorForm((current) => ({ ...current, signature }))}
              label="Assinatura do funcionário"
              testid="vendor-signature-pad"
              clearTestid="clear-vendor-signature"
            />
            <div className="flex flex-wrap gap-2 pt-2">
              <button
                className="lm-btn lm-btn-olive"
                onClick={saveVendor}
                disabled={isPending("vendor")}
                data-testid="vendor-add"
              >
                <UserPlus size={16} />{isPending("vendor") ? "Salvando..." : editingVendorId ? "Salvar funcionário" : "Cadastrar funcionário"}
              </button>
              <button className="lm-btn lm-btn-outline" onClick={() => setVendorDialogOpen(false)}>Cancelar</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
