import React, { useEffect, useMemo, useState } from "react";
import PageLoading from "@/components/PageLoading";
import { useNavigate } from "react-router-dom";
import { api, formatBRL } from "@/lib/api";
import {
  downloadCurrentBackup,
  formatBackupDestination,
  saveBackupBlob,
} from "@/lib/localBackups";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Shirt, Footprints, Package, Award, ClipboardList, Clock, Users, CircleDollarSign, AlertTriangle, Scissors, Car, Shield, Star, ClipboardCheck, Printer, CalendarDays, CalendarPlus, Download, Archive, ArchiveRestore } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar, CartesianGrid } from "recharts";
import { DASHBOARD_KPIS, getVisibleDashboardGridPositions } from "@/pages/dashboardPreferences";
import {
  buildMonthlyExpenseDetails,
  filterMonthlyExpenses,
  isValidExpenseMonth,
  summarizeExpenses,
} from "@/pages/dashboardMonthlyExpenses";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import FilterMenu from "@/components/FilterMenu";
import useSubmitLock from "@/hooks/useSubmitLock";
import { buildReportHtml, summarizeBy, sumValues } from "@/lib/reportPrint";

const ICONS = { Shirt, Footprints, Package, Award, Shield, Star };
const UNIT = { "Fardamento": "peças", "Calçados": "pares" };
const localDateValue = () => {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
};

const DashboardCardHeader = ({ children, icon: Icon, iconColor, textColor }) => (
  <div className="lm-card-head" style={{ background: "var(--card-header-background)", color: textColor || "var(--card-header-text)" }}>
    <span className="text-[15px]">{children}</span>
    {Icon && <Icon size={18} color={iconColor} />}
  </div>
);

const CategoryCard = ({ cat, onClick, colors, textColor, position }) => {
  const Icon = ICONS[cat.icon] || Package;
  return (
    <button onClick={onClick} className="lokal-tile dashboard-grid-item text-left overflow-hidden" style={{ background: colors.card_background, color: textColor || colors.card_text, borderColor: colors.card_border, "--dashboard-row": position.row, "--dashboard-column": position.column }} data-testid={`card-cat-${cat.name}`}>
      <DashboardCardHeader icon={Icon} iconColor={colors.chart_accent} textColor={textColor}>{cat.name}</DashboardCardHeader>
      <div className="px-4 py-3">
        <div className="flex items-baseline gap-2"><span className="font-head text-3xl font-bold">{Math.round(cat.qty)}</span><span className="text-sm" style={{ color: textColor || "var(--muted-text-color)" }}>{UNIT[cat.name] || "unid"}</span></div>
      </div>
    </button>
  );
};

const Kpi = ({ icon: Icon, label, value, sub, onClick, testid, colors, textColor, position }) => (
  <button onClick={onClick} className="lokal-tile dashboard-grid-item text-left overflow-hidden" style={{ background: colors.card_background, color: textColor || colors.card_text, borderColor: colors.card_border, "--dashboard-row": position.row, "--dashboard-column": position.column }} data-testid={testid}>
    <DashboardCardHeader icon={Icon} iconColor={colors.chart_accent} textColor={textColor}>{label}</DashboardCardHeader>
    <div className="px-4 py-3">
      <div className="font-head text-2xl font-bold leading-tight">{value}</div>
      {sub && <div className="text-sm truncate" style={{ color: textColor || "var(--muted-text-color)" }}>{sub}</div>}
    </div>
  </button>
);

const printDayClosure = (report, stockCheckRows = []) => {
  const printWindow = window.open("", "_blank");
  if (!printWindow) return false;
  const ordersTotal = sumValues(report.orders, (order) => order.total);
  const expensesTotal = sumValues(report.expenses, (expense) => (
    Number(expense.amount || 0) + Number(expense.fuel_cost || 0)
    + Number(expense.toll_cost || 0) + Number(expense.daily_allowance || 0)
  ));
  const divergent = stockCheckRows.filter((row) => Number(row.difference || 0) !== 0).length;
  printWindow.document.write(buildReportHtml({
    title: `Fechamento do dia ${report.date.split("-").reverse().join("/")}`,
    subtitle: `Registrado em ${new Date(report.closed_at).toLocaleString("pt-BR")} por ${report.closed_by}`,
    cards: [
      { label: `pedidos (${report.summary.orders_count})`, value: formatBRL(report.summary.orders_total) },
      { label: "movimentações de estoque", value: report.summary.stock_movements_count },
      { label: `despesas (${report.summary.expenses_count})`, value: formatBRL(report.summary.expenses_total) },
      { label: "divergências na conferência", value: divergent },
    ],
    sections: [
      {
        title: "Pedidos, vendas, trocas e devoluções",
        headers: ["Pedido", "Tipo", "Cliente", "Status", "Total"],
        aligns: ["center", "left", "left", "center", "right"],
        rows: report.orders.map((order) => [`#${order.number}`, order.type, order.customer_name, order.status, formatBRL(order.total || 0)]),
        footerRows: [["", "", "", "Total dos pedidos", formatBRL(ordersTotal)]],
        empty: "Sem movimentações",
      },
      {
        title: "Movimentações de estoque",
        headers: ["Tipo", "Produto", "Tamanho", "Qtd.", "NF / Motivo"],
        aligns: ["left", "left", "center", "center", "left"],
        rows: report.stock_movements.map((movement) => [movement.kind, movement.product_name, movement.size, movement.qty, movement.nf || movement.reason || "—"]),
        empty: "Sem movimentações",
      },
      {
        title: "Conferência física dos itens movimentados",
        note: divergent ? `${divergent} item(ns) com diferença entre sistema e contagem física, destacados em vermelho.` : "Sem divergências entre sistema e contagem física.",
        headers: ["Produto", "Tamanho", "Qtd. movimentada no dia", "Estoque atual no sistema", "Estoque físico", "Diferença"],
        aligns: ["left", "center", "center", "center", "center", "center"],
        rows: stockCheckRows.map((row) => [
          row.productName, row.size, row.moved,
          row.systemStock ?? "—", row.physicalStock ?? "—",
          Number(row.difference || 0) !== 0
            ? { value: row.difference, className: "divergent" }
            : (row.difference ?? "—"),
        ]),
        empty: "Sem movimentações",
      },
      {
        title: "Despesas, insumos e viagens",
        headers: ["Tipo", "Descrição", "KM", "KM no painel", "Valor"],
        aligns: ["left", "left", "center", "center", "right"],
        rows: report.expenses.map((expense) => [
          expense.type, expense.description, expense.km ?? "—", expense.odometer_km ?? "—",
          formatBRL(Number(expense.amount || 0) + Number(expense.fuel_cost || 0) + Number(expense.toll_cost || 0) + Number(expense.daily_allowance || 0)),
        ]),
        footerRows: [["", "", "", "Total das despesas", formatBRL(expensesTotal)]],
        empty: "Sem movimentações",
      },
    ],
  }));
  printWindow.document.close();
  return true;
};

const formatExpenseDate = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "—";
};

const printMonthlyExpenseReport = (expenses, summary, month, vehicleLabel, vehicles) => {
  const printWindow = window.open("", "_blank");
  if (!printWindow) {
    toast.error("Permita pop-ups para gerar o PDF");
    return;
  }
  const details = buildMonthlyExpenseDetails(expenses, vehicles);
  const monthLabel = new Date(`${month}-01T00:00:00`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  const byVehicle = summarizeBy(
    details.filter((detail) => detail.vehicle && detail.vehicle !== "—"),
    (detail) => detail.vehicle,
    (detail) => detail.amount,
  );
  printWindow.document.write(buildReportHtml({
    title: "Relatório mensal de gastos",
    subtitle: `Período: ${monthLabel} · Veículo: ${vehicleLabel} · ${expenses.length} registro(s)`,
    cards: [
      { label: "total gasto no mês", value: formatBRL(summary.total) },
      { label: "insumos", value: formatBRL(summary.supplies) },
      { label: "manutenção", value: formatBRL(summary.maintenance) },
      { label: "combustível", value: formatBRL(summary.fuel) },
    ],
    sections: [
      {
        title: "Resumo por categoria",
        headers: ["Categoria", "Valor"],
        aligns: ["left", "right"],
        rows: [
          ["Insumos", formatBRL(summary.supplies)],
          ["Manutenção", formatBRL(summary.maintenance)],
          ["Combustível", formatBRL(summary.fuel)],
          ["Pedágios", formatBRL(summary.tolls)],
          ["Diárias e outros custos de entrega", formatBRL(summary.deliveryOther)],
        ],
        footerRows: [["Total geral", formatBRL(summary.total)]],
      },
      ...(byVehicle.groups.length > 1 ? [{
        title: "Subtotal por veículo",
        headers: ["Veículo", "Registros", "Valor"],
        aligns: ["left", "center", "right"],
        rows: byVehicle.groups.map((group) => [group.label, group.count, formatBRL(group.total)]),
        footerRows: [["Total dos veículos", byVehicle.groups.reduce((sum, group) => sum + group.count, 0), formatBRL(byVehicle.total)]],
      }] : []),
      {
        title: "Detalhamento",
        headers: ["Data", "Categoria", "Descrição / item", "Veículo", "Detalhes", "Valor"],
        aligns: ["center", "left", "left", "left", "left", "right"],
        rows: details.map((detail) => [
          formatExpenseDate(detail.date), detail.category, detail.description,
          detail.vehicle, detail.detail, formatBRL(detail.amount),
        ]),
        footerRows: [["", "", "", "", "Total gasto no mês", formatBRL(summary.total)]],
        empty: "Nenhuma despesa encontrada neste período.",
      },
    ],
  }));
  printWindow.document.close();
};

export default function Dashboard() {
  const { run: withSubmitLock, isPending } = useSubmitLock();
  const nav = useNavigate();
  const { dashboardPreferences, user, logout } = useAuth();
  const isAdmin = user?.role === "admin";
  const canArchiveEvents = isAdmin || user?.role === "vendedor";
  const [data, setData] = useState(null);
  const [cats, setCats] = useState([]);
  const [error, setError] = useState("");
  const [closingDay, setClosingDay] = useState(false);
  const [closeDayDialogOpen, setCloseDayDialogOpen] = useState(false);
  const [vehicles, setVehicles] = useState([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState("");
  const [currentOdometer, setCurrentOdometer] = useState("");
  const [closureHistoryOpen, setClosureHistoryOpen] = useState(false);
  const [closureHistory, setClosureHistory] = useState([]);
  const [selectedClosureDate, setSelectedClosureDate] = useState("");
  const [loadingClosureHistory, setLoadingClosureHistory] = useState(false);
  const [closureReport, setClosureReport] = useState(null);
  const [closureNeedsConfirmation, setClosureNeedsConfirmation] = useState(false);
  const [closureProducts, setClosureProducts] = useState(null);
  const [physicalCounts, setPhysicalCounts] = useState({});
  const [applyingPhysicalCounts, setApplyingPhysicalCounts] = useState(false);
  const [confirmingClosure, setConfirmingClosure] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [monthlyExpensesOpen, setMonthlyExpensesOpen] = useState(false);
  const [monthlyExpensesLoading, setMonthlyExpensesLoading] = useState(false);
  const [monthlyExpensesError, setMonthlyExpensesError] = useState("");
  const [monthlyExpenses, setMonthlyExpenses] = useState([]);
  const [monthlyExpenseVehicles, setMonthlyExpenseVehicles] = useState([]);
  const [expenseReportMonth, setExpenseReportMonth] = useState(() => localDateValue().slice(0, 7));
  const [expenseReportVehicleId, setExpenseReportVehicleId] = useState("");
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [eventTitle, setEventTitle] = useState("");
  const [eventDescription, setEventDescription] = useState("");
  const [showArchivedEvents, setShowArchivedEvents] = useState(false);
  const [eventDate, setEventDate] = useState(localDateValue);
  const { chart_days: chartDays, chart_type: chartType, order, visibility, grid_positions: configuredGridPositions } = dashboardPreferences;
  const showAnnouncements = dashboardPreferences.show_announcements !== false;
  const textColor = dashboardPreferences.card_text_customized ? dashboardPreferences.colors.card_text : null;
  const colors = {
    background: "transparent",
    card_background: "var(--panel-bg)",
    // Cor própria do dashboard vale para cartões, avisos e gráfico;
    // sem ela, segue a cor de Textos da Aparência.
    card_text: textColor || "var(--system-text-color)",
    card_border: "var(--line)",
    chart_line: "var(--olive)",
    chart_accent: "var(--gold)",
    chart_grid: "var(--line)",
  };

  useEffect(() => {
    setError("");
    api.get("/dashboard", { params: { days: chartDays } })
      .then(async ({ data: dashboardData }) => {
        setData(dashboardData);
        if (Array.isArray(dashboardData.categories)) {
          setCats(dashboardData.categories);
        } else {
          const { data: categories } = await api.get("/categories");
          setCats(categories);
        }
      })
      .catch(() => setError("Não foi possível carregar os dados do dashboard."));
  }, [chartDays]);

  useEffect(() => {
    let active = true;
    api.get("/dashboard/events")
      .then(({ data: loadedEvents }) => {
        if (active) setEvents(loadedEvents);
      })
      .catch((eventError) => {
        if (active) toast.error(eventError.response?.data?.detail || "Não foi possível carregar os eventos");
      })
      .finally(() => {
        if (active) setEventsLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const handlePendingEventArchived = ({ detail }) => {
      if (!detail?.eventId) return;
      setEvents((current) => current.map((event) => (
        event.id === detail.eventId ? { ...event, archived: true } : event
      )));
    };
    window.addEventListener("dashboard-event-archived", handlePendingEventArchived);
    return () => window.removeEventListener("dashboard-event-archived", handlePendingEventArchived);
  }, []);

  useEffect(() => {
      if (!closureReport) {
        setClosureProducts(null);
        setPhysicalCounts({});
        return undefined;
      }

      let active = true;
      setClosureProducts(null);
      setPhysicalCounts({});
      api.get("/products")
        .then(({ data: products }) => {
          if (active) setClosureProducts(products);
        })
        .catch((productsError) => {
          if (active) {
            setClosureProducts([]);
            toast.error(productsError.response?.data?.detail || "Não foi possível carregar o estoque atual para conferência");
          }
        });
      return () => { active = false; };
  }, [closureReport]);

  const movedStockReport = useMemo(() => {
      if (!closureReport) return [];
      const productsById = new Map((closureProducts || []).map((product) => [product.id, product]));
      const grouped = new Map();
      closureReport.stock_movements.forEach((movement) => {
        const key = `${movement.product_id || movement.product_name}:${movement.size || ""}`;
        const existing = grouped.get(key);
        if (existing) {
          existing.moved += Math.abs(Number(movement.qty || 0));
        } else {
          const product = productsById.get(movement.product_id);
          const variant = product?.sizes?.find((item) => String(item.size) === String(movement.size));
          grouped.set(key, {
            key,
            productId: movement.product_id,
            productName: movement.product_name || product?.name || "Produto não identificado",
            size: movement.size || "—",
            moved: Math.abs(Number(movement.qty || 0)),
            systemStock: variant ? Number(variant.stock || 0) : null,
          });
        }
      });
      return [...grouped.values()].sort((first, second) => (
        first.productName.localeCompare(second.productName, "pt-BR")
        || first.size.localeCompare(second.size, "pt-BR")
      ));
  }, [closureProducts, closureReport]);

  const applyPhysicalStockCounts = () => withSubmitLock("apply-physical-stock-counts", async () => {
    const items = movedStockReport.flatMap((row) => {
      const rawQuantity = physicalCounts[row.key];
      if (rawQuantity === undefined || rawQuantity.trim() === "") return [];
      const quantity = Number(rawQuantity);
      if (!Number.isFinite(quantity) || quantity < 0) return [{ invalid: true }];
      return [{ product_id: row.productId, size: row.size, quantity }];
    });
    if (!items.length) {
      toast.error("Informe o estoque físico de ao menos um item movimentado");
      return;
    }
    if (items.some((item) => item.invalid)) {
      toast.error("Informe quantidades físicas válidas e iguais ou maiores que zero");
      return;
    }
    if (items.some((item) => {
      const row = movedStockReport.find((entry) => entry.productId === item.product_id && entry.size === item.size);
      return !item.product_id || !row || row.systemStock === null;
    })) {
      toast.error("Não foi possível identificar o produto e tamanho de uma das contagens informadas");
      return;
    }
    const changedItems = items.filter((item) => {
      const row = movedStockReport.find((entry) => entry.productId === item.product_id && entry.size === item.size);
      return row && row.systemStock !== item.quantity;
    });
    if (!changedItems.length) {
      toast.info("As quantidades físicas informadas já correspondem ao estoque do sistema");
      return;
    }

    setApplyingPhysicalCounts(true);
    try {
      const { data: result } = await api.post("/stock_movements/reconcile", { items: changedItems });
      const { data: products } = await api.get("/products");
      setClosureProducts(products);
      toast.success(result.updated
        ? `${result.updated} quantidade(s) de estoque atualizada(s) pela conferência física`
        : "O estoque já corresponde às quantidades físicas informadas");
    } catch (reconcileError) {
      if (reconcileError.response?.status === 409) {
        try {
          const { data: products } = await api.get("/products");
          setClosureProducts(products);
        } catch (refreshError) {
          toast.error(refreshError.response?.data?.detail || "Não foi possível atualizar o estoque após o conflito");
        }
      }
      toast.error(reconcileError.response?.data?.detail || "Não foi possível atualizar o estoque pela conferência");
    } finally {
      setApplyingPhysicalCounts(false);
    }
  });

  const createEvent = () => withSubmitLock("create-dashboard-event", async () => {
    try {
      const { data: createdEvent } = await api.post("/dashboard/events", {
        title: eventTitle,
        description: eventDescription,
        event_date: eventDate,
      });
      setEvents((current) => [createdEvent, ...current].sort((first, second) => (
        second.event_date.localeCompare(first.event_date)
        || second.created_at.localeCompare(first.created_at)
      )));
      setEventTitle("");
      setEventDescription("");
      setEventDate(localDateValue());
      setEventDialogOpen(false);
      toast.success("Evento registrado");
    } catch (eventError) {
      toast.error(eventError.response?.data?.detail || "Não foi possível registrar o evento");
    }
  });

  const archiveEvent = async (event) => {
    try {
      const { data: updatedEvent } = await api.patch(`/dashboard/events/${event.id}`, { archived: !event.archived });
      setEvents((current) => current.map((item) => item.id === event.id ? updatedEvent : item));
      toast.success(event.archived ? "Anotação restaurada" : "Anotação arquivada");
    } catch (eventError) {
      toast.error(eventError.response?.data?.detail || "Não foi possível arquivar a anotação");
    }
  };

  const loadMonthlyExpenses = async () => {
    setMonthlyExpensesLoading(true);
    setMonthlyExpensesError("");
    try {
      const [expensesResponse, vehiclesResponse] = await Promise.all([
        api.get("/expenses"),
        api.get("/vehicles"),
      ]);
      setMonthlyExpenses(expensesResponse.data);
      setMonthlyExpenseVehicles(vehiclesResponse.data);
    } catch (reportError) {
      const message = reportError.response?.data?.detail || "Não foi possível carregar as despesas do mês";
      setMonthlyExpenses([]);
      setMonthlyExpenseVehicles([]);
      setMonthlyExpensesError(message);
      toast.error(message);
    } finally {
      setMonthlyExpensesLoading(false);
    }
  };

  const openMonthlyExpenses = () => {
    setMonthlyExpensesOpen(true);
    loadMonthlyExpenses();
  };

  const openCloseDayDialog = async () => {
    try {
      const { data: availableVehicles } = await api.get("/vehicles");
      const activeVehicles = availableVehicles.filter((vehicle) => vehicle.active !== false);
      setVehicles(activeVehicles);
      setSelectedVehicleId(activeVehicles[0]?.id || "");
      setCurrentOdometer("");
      setCloseDayDialogOpen(true);
    } catch (vehiclesError) {
      toast.error(vehiclesError.response?.data?.detail || "Não foi possível carregar os veículos");
    }
  };

  const closeDay = (registerMileage = false) => withSubmitLock("close-day", async () => {
    let payload;
    if (registerMileage) {
      const vehicle = vehicles.find((item) => item.id === selectedVehicleId);
      const odometer = Number(currentOdometer);
      if (!vehicle) {
        toast.error("Selecione um veículo para registrar a quilometragem");
        return;
      }
      if (currentOdometer === "" || !Number.isFinite(odometer) || odometer < Number(vehicle.current_km || 0)) {
        toast.error(`Informe uma quilometragem igual ou maior que a registrada (${Number(vehicle.current_km || 0)} km)`);
        return;
      }
      payload = { vehicle_id: vehicle.id, current_km: odometer };
    }

    setClosingDay(true);
    try {
      const { data: report } = await api.post("/dashboard/close-day", payload);
      setCloseDayDialogOpen(false);
      setClosureReport(report);
      setClosureNeedsConfirmation(true);
      try {
        const savedBackup = await downloadCurrentBackup(api, report.date);
        toast.success(`Fechamento concluído. ${formatBackupDestination(savedBackup)} Confira as movimentações antes de confirmar e sair.`);
      } catch (backupError) {
        toast.error(`Fechamento concluído, mas não foi possível salvar o backup local: ${backupError.response?.data?.detail || backupError.message}`);
      }
    } catch (closeError) {
      toast.error(closeError.response?.data?.detail || "Não foi possível finalizar o dia");
    } finally {
      setClosingDay(false);
    }
  });

  const openClosureHistory = async () => {
    setLoadingClosureHistory(true);
    try {
      const { data: history } = await api.get("/dashboard/closures");
      setClosureHistory(history);
      setSelectedClosureDate(history[0]?.date || "");
      setClosureHistoryOpen(true);
    } catch (historyError) {
      toast.error(historyError.response?.data?.detail || "Não foi possível carregar os fechamentos anteriores");
    } finally {
      setLoadingClosureHistory(false);
    }
  };

  const showSelectedClosure = async () => {
    if (!selectedClosureDate) {
      toast.error("Selecione um dia registrado");
      return;
    }
    setLoadingClosureHistory(true);
    try {
      const { data: report } = await api.get(`/dashboard/closures/${selectedClosureDate}`);
      setClosureHistoryOpen(false);
      setClosureReport(report);
      setClosureNeedsConfirmation(false);
    } catch (historyError) {
      toast.error(historyError.response?.data?.detail || "Não foi possível carregar o fechamento selecionado");
    } finally {
      setLoadingClosureHistory(false);
    }
  };

  const downloadClosureBackup = async () => {
    if (!closureReport) return;
    setDownloadingBackup(true);
    try {
      const result = closureReport.backup_id
        ? await api.get(`/dashboard/backups/${closureReport.backup_id}`, { responseType: "blob" })
          .then(({ data }) => saveBackupBlob(data, `lokal-militar-backup-${closureReport.date}.zip`))
        : await downloadCurrentBackup(api, closureReport.date);
      toast.success(formatBackupDestination(result));
    } catch (error) {
      toast.error(error.response?.data?.detail || error.message || "Não foi possível salvar o backup");
    } finally {
      setDownloadingBackup(false);
    }
  };

  const confirmClosureAndLogout = () => withSubmitLock("confirm-day-close", async () => {
    setConfirmingClosure(true);
    try {
      await api.post("/dashboard/close-day/confirm");
      toast.success("Fechamento confirmado. Saindo do sistema.");
      logout();
    } catch (confirmError) {
      toast.error(confirmError.response?.data?.detail || "Não foi possível confirmar o fechamento");
    } finally {
      setConfirmingClosure(false);
    }
  });

  if (error) return (
    <div className="lm-card p-6 text-center" role="alert">
      <p className="text-red-700 mb-4">{error}</p>
      <button type="button" className="lm-btn lm-btn-dark" onClick={() => window.location.reload()} data-testid="dashboard-retry">
        Tentar novamente
      </button>
    </div>
  );
  if (!data) return <PageLoading />;

  const tiles = Object.entries(data.totals_by_cat).map(([name, v]) => ({ name, ...v, icon: cats.find((c) => c.name === name)?.icon }));
  const chartData = data.chart.map((d) => ({ label: d.date.slice(8, 10) + "/" + d.date.slice(5, 7), vendas: d.value }));
  const kpis = {
    orders_today: { icon: ClipboardList, label: "Pedidos hoje", value: data.orders_today, sub: formatBRL(data.orders_today_total), onClick: () => nav("/pedidos"), testid: "kpi-orders-today" },
    pending: { icon: Clock, label: "Pedidos pendentes", value: data.pending, sub: "Orçamento / Anotado / Aprovado / Separado", onClick: () => nav("/pedidos"), testid: "kpi-pending" },
    customers: { icon: Users, label: "Clientes", value: data.customers, onClick: () => nav("/clientes"), testid: "kpi-customers" },
    commission_month: { icon: CircleDollarSign, label: "Comissão do mês", value: formatBRL(data.commission_month), onClick: () => nav("/comissoes"), testid: "kpi-commission" },
    low_stock: { icon: AlertTriangle, label: "Estoque baixo", value: data.low_stock.length, sub: "tamanhos no mínimo", onClick: () => nav("/estoque?low=1"), testid: "kpi-low-stock" },
    insumos: { icon: Scissors, label: "Gastos insumos (mês)", value: formatBRL(data.insumos_month), onClick: () => nav("/insumos"), testid: "kpi-insumos" },
    maintenance: { icon: Car, label: "Manutenção veículo", value: formatBRL(data.manut_month), sub: data.manut_alerts ? `${data.manut_alerts} revisão(ões) próxima(s)` : "Sem alertas", onClick: () => nav("/manutencao"), testid: "kpi-manutencao" },
  };
  const available = [
    ...tiles.map((tile) => `category:${tile.name}`),
    ...DASHBOARD_KPIS.map(({ id }) => id),
    "chart",
  ];
  const displayOrder = [...order.filter((id) => available.includes(id)), ...available.filter((id) => !order.includes(id))];
  const visibleItems = displayOrder.filter((id) => id === "chart"
    ? visibility.chart !== false || showAnnouncements
    : visibility[id] !== false);
  const gridPositions = getVisibleDashboardGridPositions(
    displayOrder,
    available.filter((id) => id !== "chart"),
    configuredGridPositions,
    visibility,
  );
  const visibleEvents = events.filter((event) => Boolean(event.archived) === showArchivedEvents);
  const monthlyExpenseRows = filterMonthlyExpenses(monthlyExpenses, expenseReportMonth, expenseReportVehicleId);
  const monthlyExpenseDetails = buildMonthlyExpenseDetails(monthlyExpenseRows, monthlyExpenseVehicles);
  const monthlyExpenseSummary = summarizeExpenses(monthlyExpenseRows);
  const selectedExpenseVehicle = monthlyExpenseVehicles.find((vehicle) => vehicle.id === expenseReportVehicleId);
  const expenseReportVehicleLabel = selectedExpenseVehicle
    ? [selectedExpenseVehicle.name, selectedExpenseVehicle.model, selectedExpenseVehicle.plate].filter(Boolean).join(" · ")
    : "Todos os veículos";
  const expenseReportMonthLabel = isValidExpenseMonth(expenseReportMonth)
    ? new Date(`${expenseReportMonth}-01T00:00:00`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" })
    : "Selecione um mês válido";
  const renderAnnouncements = () => (
    <section key="announcements" className="lm-card overflow-hidden col-span-full" style={{ background: colors.card_background, color: colors.card_text, borderColor: colors.card_border }} data-testid="dashboard-announcements">
      <DashboardCardHeader icon={CalendarDays} iconColor={colors.chart_accent} textColor={textColor}>Quadro de avisos</DashboardCardHeader>
      <div className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button className="text-xs underline" onClick={() => setShowArchivedEvents((shown) => !shown)} data-testid="toggle-archived-events">
            {showArchivedEvents ? "Ver anotações ativas" : `Ver anotações arquivadas (${events.filter((event) => event.archived).length})`}
          </button>
          <button className="lm-btn lm-btn-olive" onClick={() => setEventDialogOpen(true)} data-testid="register-dashboard-event">
            <CalendarPlus size={16} />Registrar evento
          </button>
        </div>
        {eventsLoading ? <p className="text-sm text-neutral-500">Carregando eventos...</p> : visibleEvents.length ? (
          visibleEvents.map((event) => (
            <article key={event.id} className="flex items-start justify-between gap-3 border-b pb-3 last:border-0 last:pb-0" data-testid={`dashboard-event-${event.id}`}>
              <div>
                <h3 className="font-semibold">{event.title}{event.archived && <span className="ml-2 text-xs text-neutral-500">(arquivada)</span>}</h3>
                <p className="text-xs text-neutral-500">
                  {new Date(`${event.event_date}T00:00:00`).toLocaleDateString("pt-BR")}
                  {event.created_by ? ` · Registrado por ${event.created_by}` : ""}
                </p>
                {event.description && <p className="mt-1 text-sm whitespace-pre-wrap">{event.description}</p>}
              </div>
              {canArchiveEvents && (!event.archived || isAdmin) && <button className="text-neutral-700 p-1" onClick={() => archiveEvent(event)} aria-label={`${event.archived ? "Restaurar" : "Arquivar"} anotação ${event.title}`} title={event.archived ? "Restaurar anotação" : "Arquivar como executada"}>
                {event.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
              </button>}
            </article>
          ))
        ) : <p className="text-sm text-neutral-500">{showArchivedEvents ? "Nenhuma anotação arquivada." : "Nenhuma anotação registrada."}</p>}
      </div>
    </section>
  );
  const renderItem = (id) => {
    if (id.startsWith("category:")) {
      const categoryName = id.slice("category:".length);
      const tile = tiles.find((item) => item.name === categoryName);
      return tile && <CategoryCard key={id} cat={tile} colors={colors} textColor={textColor} position={gridPositions[id]} onClick={() => nav(`/estoque?cat=${encodeURIComponent(tile.name)}`)} />;
    }
    if (id === "chart") {
      if (visibility.chart === false) {
        if (!showAnnouncements) return null;
        return renderAnnouncements();
      }
      return (
        <section key={id} className="lm-card overflow-hidden col-span-full" style={{ background: colors.card_background, color: colors.card_text, borderColor: colors.card_border }}>
          <DashboardCardHeader textColor={textColor}>Vendas · últimos {chartDays} dias</DashboardCardHeader>
          <div className="h-64 p-3">
            <ResponsiveContainer width="100%" height="100%">
              {chartType === "linha" ? (
                <LineChart data={chartData}>
                  <CartesianGrid stroke={colors.chart_grid} strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: "var(--muted-text-color)" }} style={{ fontSize: 12 }} /><YAxis tick={{ fill: "var(--muted-text-color)" }} style={{ fontSize: 12 }} />
                  <Tooltip formatter={(v) => formatBRL(v)} contentStyle={{ background: colors.card_background, color: colors.card_text, borderColor: colors.card_border }} />
                  <Line type="monotone" dataKey="vendas" stroke={colors.chart_line} strokeWidth={2.5} dot={{ fill: colors.chart_accent }} />
                </LineChart>
              ) : (
                <BarChart data={chartData}>
                  <CartesianGrid stroke={colors.chart_grid} strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: "var(--muted-text-color)" }} style={{ fontSize: 12 }} /><YAxis tick={{ fill: "var(--muted-text-color)" }} style={{ fontSize: 12 }} />
                  <Tooltip formatter={(v) => formatBRL(v)} contentStyle={{ background: colors.card_background, color: colors.card_text, borderColor: colors.card_border }} />
                  <Bar dataKey="vendas" fill={colors.chart_line} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </section>
      );
    }
    const kpi = kpis[id];
    if (!kpi) return null;
    return <Kpi key={id} {...kpi} colors={colors} textColor={textColor} position={gridPositions[id]} />;
  };

  return (
    <div className="space-y-4" style={{ color: colors.card_text }} data-testid="dashboard-page">
      <div className="lm-page-head flex items-end justify-between gap-3 flex-wrap">
        <div><h1 style={{ color: "var(--title-color)" }}>Dashboard</h1><p>Visão geral da operação · {new Date().toLocaleDateString("pt-BR")}</p></div>
        <button className="lm-btn lm-btn-outline" onClick={openMonthlyExpenses} data-testid="view-monthly-expenses">
          <Printer size={16} />Gastos do mês
        </button>
        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            <button className="lm-btn lm-btn-outline" onClick={openClosureHistory} disabled={loadingClosureHistory} data-testid="view-day-closures">
              <CalendarDays size={16} />{loadingClosureHistory ? "Carregando..." : "Dias anteriores"}
            </button>
            <button className="lm-btn lm-btn-olive" onClick={openCloseDayDialog} disabled={closingDay} data-testid="close-day">
              <ClipboardCheck size={16} />{closingDay ? "Finalizando..." : "Finalizar dia"}
            </button>
          </div>
        )}
      </div>
      {isAdmin && (
        <p className="text-xs text-neutral-600">
          Fechamento automático às 19h; mantenha uma sessão de administrador aberta. Ative as notificações no menu para receber o aviso das 18h50.
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {visibleItems.map(renderItem)}
      </div>
      {showAnnouncements && visibility.chart !== false && renderAnnouncements()}
      <Dialog open={monthlyExpensesOpen} onOpenChange={setMonthlyExpensesOpen}>
        <DialogContent className="max-w-6xl max-h-[90vh] overflow-y-auto" data-testid="monthly-expenses-report">
          <DialogHeader>
            <DialogTitle className="font-head">Relatório mensal de gastos</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <FilterMenu
                title="Filtros do relatório mensal"
                description="Escolha o mês e o veículo do relatório."
                triggerTestId="monthly-expenses-filter-menu-toggle"
                contentTestId="monthly-expenses-filters"
                activeCount={expenseReportVehicleId ? 1 : 0}
                onClear={() => setExpenseReportVehicleId("")}
              >
                <label className="block text-sm">
                  Mês
                  <Input type="month" className="mt-1" value={expenseReportMonth} onChange={(event) => setExpenseReportMonth(event.target.value)} data-testid="monthly-expenses-month" />
                </label>
                <label className="block text-sm">
                  Veículo
                  <select className="lm-input mt-1 w-full" value={expenseReportVehicleId} onChange={(event) => setExpenseReportVehicleId(event.target.value)} data-testid="monthly-expenses-vehicle">
                    <option value="">Todos os veículos</option>
                    {monthlyExpenseVehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>{[vehicle.name, vehicle.model, vehicle.plate].filter(Boolean).join(" · ")}</option>
                    ))}
                  </select>
                </label>
              </FilterMenu>
              <button className="lm-btn lm-btn-dark" onClick={loadMonthlyExpenses} disabled={monthlyExpensesLoading} data-testid="refresh-monthly-expenses">
                {monthlyExpensesLoading ? "Carregando..." : "Atualizar"}
              </button>
              <button
                className="lm-btn lm-btn-olive"
                onClick={() => printMonthlyExpenseReport(monthlyExpenseRows, monthlyExpenseSummary, expenseReportMonth, expenseReportVehicleLabel, monthlyExpenseVehicles)}
                disabled={monthlyExpensesLoading || Boolean(monthlyExpensesError) || !isValidExpenseMonth(expenseReportMonth)}
                data-testid="print-monthly-expenses"
              >
                <Printer size={16} />Gerar PDF
              </button>
            </div>
            {expenseReportVehicleId && <p className="text-xs text-neutral-500">Os insumos sem veículo vinculado também são incluídos no filtro por veículo.</p>}
            {monthlyExpensesError && <p className="text-sm text-red-700" role="alert">{monthlyExpensesError}</p>}
            {monthlyExpensesLoading ? <p className="text-sm text-neutral-500">Carregando despesas...</p> : monthlyExpensesError ? null : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2" data-testid="monthly-expenses-totals">
                  {[
                    ["Insumos", monthlyExpenseSummary.supplies],
                    ["Manutenção", monthlyExpenseSummary.maintenance],
                    ["Combustível", monthlyExpenseSummary.fuel],
                    ["Pedágios", monthlyExpenseSummary.tolls],
                    ["Entregas · diárias/outros", monthlyExpenseSummary.deliveryOther],
                    ["Total geral", monthlyExpenseSummary.total],
                  ].map(([label, amount]) => (
                    <div className="lokal-panel p-3" key={label}>
                      <div className="text-xs text-neutral-500">{label}</div>
                      <div className="font-head text-sm font-bold">{formatBRL(amount)}</div>
                    </div>
                  ))}
                </div>
                <p className="text-sm text-neutral-600">{expenseReportMonthLabel} · {expenseReportVehicleLabel} · {monthlyExpenseRows.length} registro(s)</p>
                <div className="lm-table-wrap overflow-x-auto">
                  <table className="lm-table">
                    <thead><tr><th>Data</th><th>Tipo</th><th>Descrição / item</th><th>Veículo</th><th>Detalhes</th><th>Valor</th></tr></thead>
                    <tbody>{monthlyExpenseDetails.map((detail, index) => (
                      <tr key={`${detail.id}-${index}`}>
                        <td>{formatExpenseDate(detail.date)}</td><td>{detail.category}</td><td>{detail.description}</td>
                        <td>{detail.vehicle}</td><td>{detail.detail || "—"}</td><td>{formatBRL(detail.amount)}</td>
                      </tr>
                    ))}
                    {!monthlyExpensesError && monthlyExpenseDetails.length === 0 && <tr><td colSpan={6} className="text-center py-3">Nenhum gasto registrado neste mês e filtro.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="border-2 border-[var(--olive)] p-4 text-right" data-testid="monthly-expenses-grand-total">
                  <span className="text-sm font-bold">TOTAL GASTO NO MÊS: </span>
                  <span className="font-head text-xl font-bold">{formatBRL(monthlyExpenseSummary.total)}</span>
                </div>
              </>
            )}
            <div className="flex justify-end">
              <button className="lm-btn lm-btn-dark" onClick={() => setMonthlyExpensesOpen(false)}>Fechar</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={eventDialogOpen} onOpenChange={setEventDialogOpen}>
        <DialogContent data-testid="dashboard-event-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">Registrar evento</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-sm">Título
              <Input value={eventTitle} onChange={(event) => setEventTitle(event.target.value)} maxLength={120} data-testid="dashboard-event-title" />
            </label>
            <label className="block text-sm">Data
              <Input type="date" value={eventDate} onChange={(event) => setEventDate(event.target.value)} data-testid="dashboard-event-date" />
            </label>
            <label className="block text-sm">Aviso
              <textarea className="lm-input mt-1 min-h-24 w-full" value={eventDescription} onChange={(event) => setEventDescription(event.target.value)} maxLength={1000} data-testid="dashboard-event-description" />
            </label>
            <div className="flex justify-end gap-2">
              <button className="lm-btn lm-btn-dark" onClick={() => setEventDialogOpen(false)}>Cancelar</button>
              <button className="lm-btn lm-btn-olive" onClick={createEvent} disabled={!eventTitle.trim() || !eventDate || isPending("create-dashboard-event")} data-testid="save-dashboard-event">
                {isPending("create-dashboard-event") ? "SALVANDO..." : "REGISTRAR"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={closureHistoryOpen} onOpenChange={(isOpen) => !loadingClosureHistory && setClosureHistoryOpen(isOpen)}>
        <DialogContent data-testid="day-closure-history">
          <DialogHeader>
            <DialogTitle className="font-head">Fechamentos anteriores</DialogTitle>
          </DialogHeader>
          {closureHistory.length > 0 ? (
            <div className="space-y-4">
              <label className="block text-sm font-medium" htmlFor="day-closure-date">Selecione o dia registrado</label>
              <select
                id="day-closure-date"
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                value={selectedClosureDate}
                onChange={(event) => setSelectedClosureDate(event.target.value)}
                data-testid="day-closure-date"
              >
                {closureHistory.map((closure) => (
                  <option key={closure.date} value={closure.date}>
                    {closure.date.split("-").reverse().join("/")} · {closure.closed_by}
                  </option>
                ))}
              </select>
              <div className="flex justify-end gap-2">
                <button className="lm-btn lm-btn-dark" onClick={() => setClosureHistoryOpen(false)} disabled={loadingClosureHistory}>
                  Fechar
                </button>
                <button className="lm-btn lm-btn-olive" onClick={showSelectedClosure} disabled={loadingClosureHistory} data-testid="show-selected-day-closure">
                  {loadingClosureHistory ? "CARREGANDO..." : "Visualizar e imprimir"}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-neutral-600">Ainda não há fechamentos registrados.</p>
              <div className="flex justify-end">
                <button className="lm-btn lm-btn-dark" onClick={() => setClosureHistoryOpen(false)}>Fechar</button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={closeDayDialogOpen} onOpenChange={(isOpen) => !closingDay && setCloseDayDialogOpen(isOpen)}>
        <DialogContent data-testid="close-day-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">Finalizar o dia</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-neutral-600">
              Se desejar, registre a quilometragem atual do veículo. A diferença será salva em Viagens como quilometragem fora das entregas.
            </p>
            {vehicles.length > 0 ? (
              <div className="space-y-3">
                <label className="block text-sm font-medium" htmlFor="close-day-vehicle">Veículo</label>
                <select
                  id="close-day-vehicle"
                  className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                  value={selectedVehicleId}
                  onChange={(event) => setSelectedVehicleId(event.target.value)}
                  data-testid="close-day-vehicle"
                >
                  {vehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>
                      {vehicle.name}{vehicle.plate ? ` · ${vehicle.plate}` : ""}
                    </option>
                  ))}
                </select>
                <label className="block text-sm font-medium" htmlFor="close-day-odometer">
                  Quilometragem atual no painel (km)
                </label>
                <Input
                  id="close-day-odometer"
                  type="number"
                  min={vehicles.find((vehicle) => vehicle.id === selectedVehicleId)?.current_km || 0}
                  step="any"
                  value={currentOdometer}
                  onChange={(event) => setCurrentOdometer(event.target.value)}
                  placeholder={`Registrada: ${Number(vehicles.find((vehicle) => vehicle.id === selectedVehicleId)?.current_km || 0)} km`}
                  data-testid="close-day-odometer"
                />
              </div>
            ) : (
              <p className="text-sm text-neutral-600">Não há veículos ativos cadastrados. Você pode finalizar o dia sem registrar quilometragem.</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button className="lm-btn lm-btn-dark" onClick={() => setCloseDayDialogOpen(false)} disabled={closingDay}>
                Cancelar
              </button>
              <button className="lm-btn lm-btn-dark" onClick={() => closeDay(false)} disabled={closingDay} data-testid="close-day-without-mileage">
                Finalizar sem quilometragem
              </button>
              {vehicles.length > 0 && (
                <button className="lm-btn lm-btn-olive" onClick={() => closeDay(true)} disabled={closingDay} data-testid="close-day-with-mileage">
                  {closingDay ? "FINALIZANDO..." : "Finalizar e registrar KM"}
                </button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={!!closureReport} onOpenChange={(isOpen) => {
        if (!isOpen) {
          setClosureReport(null);
          setClosureNeedsConfirmation(false);
        }
      }}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" data-testid="day-closure-report">
          <DialogHeader>
            <DialogTitle className="font-head">Fechamento do dia {closureReport?.date.split("-").reverse().join("/")}</DialogTitle>
          </DialogHeader>
          {closureReport && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-neutral-600">
                  {closureReport.already_closed ? "Relatório do dia já finalizado" : "Dia finalizado"}
                  {" · "}{new Date(closureReport.closed_at).toLocaleString("pt-BR")} · {closureReport.closed_by}
                </p>
                <div className="flex flex-wrap gap-2">
                {(closureReport.backup_id || closureNeedsConfirmation) && (
                  <button className="lm-btn lm-btn-dark" onClick={downloadClosureBackup} disabled={downloadingBackup} data-testid="download-day-backup">
                    <Download size={15} />{downloadingBackup ? "SALVANDO..." : "Salvar backup no PC"}
                  </button>
                )}
                <button className="lm-btn lm-btn-dark" onClick={() => {
                  const checkRows = movedStockReport.map((row) => {
                    const rawPhysicalStock = physicalCounts[row.key];
                    const physicalStock = rawPhysicalStock !== undefined && rawPhysicalStock !== ""
                      && Number.isFinite(Number(rawPhysicalStock))
                      ? Number(rawPhysicalStock)
                      : null;
                    return {
                      ...row,
                      physicalStock,
                      difference: physicalStock !== null && row.systemStock !== null
                        ? physicalStock - row.systemStock
                        : null,
                    };
                  });
                  if (!printDayClosure(closureReport, checkRows)) toast.error("Permita pop-ups para imprimir o relatório");
                }} data-testid="print-day-closure"><Printer size={15} />Imprimir relatório</button>
                </div>
              </div>
              <div className="grid sm:grid-cols-3 gap-3" data-testid="day-closure-summary">
                <div className="lokal-panel p-3"><div className="font-head text-xs">Pedidos no relatório</div><div className="text-xl font-bold">{closureReport.summary.orders_count}</div><div>{formatBRL(closureReport.summary.orders_total)}</div></div>
                <div className="lokal-panel p-3"><div className="font-head text-xs">Movimentações de estoque</div><div className="text-xl font-bold">{closureReport.summary.stock_movements_count} lançamentos</div><div className="text-sm">{closureReport.summary.stock_out_quantity} saídas · {closureReport.summary.stock_return_quantity} devoluções</div></div>
                <div className="lokal-panel p-3"><div className="font-head text-xs">Despesas / viagens</div><div className="text-xl font-bold">{closureReport.summary.expenses_count}</div><div>{formatBRL(closureReport.summary.expenses_total)}</div></div>
              </div>
              <section>
                <h3 className="font-head mb-2">Pedidos, vendas, trocas e devoluções</h3>
                <div className="lm-table-wrap overflow-x-auto"><table className="lm-table">
                  <thead><tr><th>Pedido</th><th>Tipo</th><th>Cliente</th><th>Status</th><th>Total</th></tr></thead>
                  <tbody>{closureReport.orders.map((order) => <tr key={order.id}><td>#{order.number}</td><td>{order.type}</td><td>{order.customer_name}</td><td>{order.status}</td><td>{formatBRL(order.total || 0)}</td></tr>)}
                    {closureReport.orders.length === 0 && <tr><td colSpan={5} className="text-center py-3">Sem pedidos no dia.</td></tr>}</tbody>
                </table></div>
              </section>
              <section>
                <h3 className="font-head mb-2">Movimentações de estoque</h3>
                <div className="lm-table-wrap overflow-x-auto"><table className="lm-table">
                  <thead><tr><th>Tipo</th><th>Produto</th><th>Tamanho</th><th>Qtd.</th><th>NF / Motivo</th></tr></thead>
                  <tbody>{closureReport.stock_movements.map((movement) => <tr key={movement.id}><td>{movement.kind}</td><td>{movement.product_name}</td><td>{movement.size}</td><td>{movement.qty}</td><td>{movement.nf || movement.reason}</td></tr>)}
                    {closureReport.stock_movements.length === 0 && <tr><td colSpan={5} className="text-center py-3">Sem movimentações de estoque no dia.</td></tr>}</tbody>
                </table></div>
              </section>
              <section>
                <h3 className="font-head mb-1">Conferência física dos itens movimentados</h3>
                <p className="text-xs text-neutral-600 mb-2">Informe a contagem física dos produtos movimentados. Ao aplicar, o estoque do sistema será ajustado para corresponder à contagem.</p>
                <div className="lm-table-wrap overflow-x-auto"><table className="lm-table">
                  <thead><tr><th>Produto</th><th>Tamanho</th><th>Qtd. movimentada no dia</th><th>Estoque atual no sistema</th><th>Estoque físico</th><th>Diferença</th></tr></thead>
                  <tbody>{movedStockReport.map((row) => {
                    const rawPhysicalStock = physicalCounts[row.key];
                    const physicalStock = rawPhysicalStock !== undefined && rawPhysicalStock !== ""
                      ? Number(rawPhysicalStock)
                      : null;
                    const difference = physicalStock !== null && Number.isFinite(physicalStock) && row.systemStock !== null
                      ? physicalStock - row.systemStock
                      : null;
                    return (
                      <tr key={row.key}>
                        <td>{row.productName}</td>
                        <td>{row.size}</td>
                        <td>{row.moved}</td>
                        <td>{closureProducts === null ? "Carregando..." : row.systemStock ?? "—"}</td>
                        <td>
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            className="!w-24"
                            value={rawPhysicalStock ?? ""}
                            onChange={(event) => setPhysicalCounts((current) => ({ ...current, [row.key]: event.target.value }))}
                            aria-label={`Estoque físico de ${row.productName}, tamanho ${row.size}`}
                            data-testid={`physical-stock-${row.key}`}
                          />
                        </td>
                        <td className={difference === null ? "" : difference === 0 ? "text-green-700" : "text-red-700"}>
                          {difference === null ? "—" : difference}
                        </td>
                      </tr>
                    );
                  })}
                    {movedStockReport.length === 0 && <tr><td colSpan={6} className="text-center py-3">Nenhum item movimentado para conferir.</td></tr>}
                  </tbody>
                </table></div>
                <div className="mt-3 flex justify-end">
                  <button
                    className="lm-btn lm-btn-olive"
                    onClick={applyPhysicalStockCounts}
                    disabled={applyingPhysicalCounts || closureProducts === null || isPending("apply-physical-stock-counts") || !movedStockReport.length}
                    data-testid="apply-physical-stock-counts"
                  >
                    {applyingPhysicalCounts ? "ATUALIZANDO ESTOQUE..." : "APLICAR CONTAGEM E ATUALIZAR ESTOQUE"}
                  </button>
                </div>
              </section>
              <section>
                <h3 className="font-head mb-2">Despesas, insumos e viagens</h3>
                <div className="lm-table-wrap overflow-x-auto"><table className="lm-table">
                  <thead><tr><th>Tipo</th><th>Descrição</th><th>KM</th><th>KM no painel</th><th>Valor</th></tr></thead>
                  <tbody>{closureReport.expenses.map((expense) => <tr key={expense.id}><td>{expense.type}</td><td>{expense.description}</td><td>{expense.km ?? "—"}</td><td>{expense.odometer_km ?? "—"}</td><td>{formatBRL(Number(expense.amount || 0) + Number(expense.fuel_cost || 0) + Number(expense.toll_cost || 0) + Number(expense.daily_allowance || 0))}</td></tr>)}
                    {closureReport.expenses.length === 0 && <tr><td colSpan={5} className="text-center py-3">Sem despesas no dia.</td></tr>}</tbody>
                </table></div>
              </section>
              <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
                {closureNeedsConfirmation && (
                  <button
                    className="lm-btn lm-btn-olive"
                    onClick={confirmClosureAndLogout}
                    disabled={confirmingClosure || isPending("confirm-day-close")}
                    data-testid="confirm-day-close-and-logout"
                  >
                    {confirmingClosure ? "CONFIRMANDO..." : "CONFIRMAR E SAIR"}
                  </button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
