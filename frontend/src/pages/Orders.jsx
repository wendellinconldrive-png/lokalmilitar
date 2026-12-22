import React, { useCallback, useDeferredValue, useEffect, useState, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api, formatBRL, formatDateShort } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Plus, Edit, Trash2, Printer, FileText, Truck, Check, Download, SlidersHorizontal, MessageCircle, ChevronDown, Copy, LayoutGrid } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import PrintOrderA4, { PrintOrder80mm } from "@/components/PrintOrder";
import CustomerSearchSelect from "@/components/CustomerSearchSelect";
import CustomerSignaturePad from "@/components/CustomerSignaturePad";
import ProductSearchSelect from "@/components/ProductSearchSelect";
import useSubmitLock from "@/hooks/useSubmitLock";
import useIsMobile from "@/hooks/useIsMobile";
import { focusNextField } from "@/lib/keyboardNavigation";
import { addRowSectionFromFocus, focusFieldByTestId, isAddRowShortcut } from "@/lib/addRowShortcut";
import { applySizeGrade, gradeQuantitiesFromItems, mergeDuplicateItems, newIdempotencyKey, orderDraftKey, orderTotals, parseOrderDraft } from "@/lib/orderForm";
import { formatRouteKm, selectDeliveryRouteOrders } from "@/lib/deliveryRoute";
import { enterLandscapeSignature, exitLandscapeSignature } from "@/lib/signatureOrientation";
import { customerSpecificPrice, repriceItemsForCustomer, resolveOrderItemPrice } from "@/lib/customerPricing";
import { buildOrderLabelsHtml, labelItemToLine, parseLabelItemLine, parseOrderLabels } from "@/lib/orderLabels";
import { buildPackageCardsHtml, buildPackageItemOptions, normalizePackageCardQty, overAllocatedOptions, PACKAGE_CARD_MAX } from "@/lib/packageCard";
import { customerAddressWithComplement, formatCustomerPhone } from "@/lib/customerFields";

const BLANK_ORDER = {
  type: "VENDA", status: "Anotado", customer_id: "", customer_name: "",
  items: [], returned_items: [], exchanged_items: [],
  discount: 0, payment: "PIX", notes: "", avulsa: false, original_order_id: "",
  expected_date: "", delivery_type: "", payment_due_date: "", uber_plate: "", uber_car_model: "", uber_pickup_at: "", invoice_number: "",
};
const DELIVERY_TYPE_LABELS = { ENTREGA: "Entrega com veículo", RETIRADA: "Retirada", CORREIO: "Correio", A_PE: "A pé", UBER: "Uber" };
const nowLocalInput = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const formatUberPickup = (value) => {
  if (!value) return "";
  const [date, time] = String(value).split("T");
  return `${formatDateShort(date)}${time ? ` às ${time.slice(0, 5)}` : ""}`;
};
const uberDetailsText = (o) => (o.delivery_type === "UBER"
  ? [o.uber_car_model, o.uber_plate, o.uber_pickup_at ? `retirado ${formatUberPickup(o.uber_pickup_at)}` : ""].filter(Boolean).join(" · ")
  : "");
const ORDER_STATUSES = ["Anotado", "Separado", "Entregue", "Retirado", "Cancelado"];
const EDITABLE_ORDER_STATUSES = ["Anotado", "Separado", "Cancelado"];
const BULK_ORDER_STATUSES = ["Anotado", "Separado", "Cancelado"];
const SELLER_ORDER_STATUSES = ["Separado", "Cancelado"];
const localDateValue = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
const localDateFromValue = (value) => {
  if (!value) return "";
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw.slice(0, 10) : localDateValue(date);
};
const orderDateValue = (order) => localDateFromValue(order.created_at);
const separatedDateValue = (order) => localDateFromValue(order.separated_at || order.created_at);
const isCompletedOrder = (order) => ["Entregue", "Retirado"].includes(order.status);

export default function Orders({ mode }) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const isAdmin = user?.role === "admin";
  const canChangeOrderStatus = isAdmin || user?.role === "vendedor";
  const editableOrderStatuses = user?.role === "vendedor" ? SELLER_ORDER_STATUSES : EDITABLE_ORDER_STATUSES;
  const bulkOrderStatuses = user?.role === "vendedor" ? SELLER_ORDER_STATUSES : BULK_ORDER_STATUSES;
  const isTrocas = mode === "trocas";
  const [searchParams, setSearchParams] = useSearchParams();
  const autoPrintOrderId = searchParams.get("printOrder");
  const autoPrintStarted = useRef(false);
  const [orders, setOrders] = useState([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [loadingPrintOrderId, setLoadingPrintOrderId] = useState("");
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [expandedOrderIds, setExpandedOrderIds] = useState([]);
  const [orderFilterMode, setOrderFilterMode] = useState("today_and_separated");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [filterCustomer, setFilterCustomer] = useState("");
  const deferredFilterCustomer = useDeferredValue(filterCustomer);
  const [filterOrderNumber, setFilterOrderNumber] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterWhatsapp, setFilterWhatsapp] = useState("");
  const [bulkStatus, setBulkStatus] = useState("");
  const [filtersDialogOpen, setFiltersDialogOpen] = useState(false);
  const [routeDialogOpen, setRouteDialogOpen] = useState(false);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeResult, setRouteResult] = useState(null);
  const [routeError, setRouteError] = useState("");
  const [pendingStatusChange, setPendingStatusChange] = useState(null);
  const [updatingBulkStatus, setUpdatingBulkStatus] = useState(false);
  const [syncingSelectedStock, setSyncingSelectedStock] = useState(false);
  const [printingSelectedOrders, setPrintingSelectedOrders] = useState(false);
  const [batchPrinting, setBatchPrinting] = useState([]);
  const [products, setProducts] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [settings, setSettings] = useState({});
  const [vendors, setVendors] = useState([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [formError, setFormError] = useState("");
  const initialFormSnapshot = useRef("");
  const allowFormClose = useRef(false);
  const [gradeDraft, setGradeDraft] = useState(null); // { lineIndex, productId, quantities }
  const idempotencyKeyRef = useRef("");
  const [printing, setPrinting] = useState(null);
  const [printingVendor, setPrintingVendor] = useState(null);
  const [printMode, setPrintMode] = useState("a4"); // a4 | 80
  const [labelsPreview, setLabelsPreview] = useState(null); // { order, labels: [{ name, itemsText }] }
  const [packageCardPreview, setPackageCardPreview] = useState(null); // { order, quantity, recipient, address, phone, invoiceNumber }
  const [reportOpen, setReportOpen] = useState(false);
  const [reportFilter, setReportFilter] = useState({ from: "", to: "", type: "ALL" });
  const [fulfillment, setFulfillment] = useState(null);
  const fulfillmentDialogRef = useRef(null);
  const signatureRequestRef = useRef(0);
  const [signatureLandscape, setSignatureLandscape] = useState(null);
  const [autoPrintPending, setAutoPrintPending] = useState(false);
  const [savingJpeg, setSavingJpeg] = useState(false);
  const [sharingJpeg, setSharingJpeg] = useState(false);
  const [sharingOrderId, setSharingOrderId] = useState("");
  const [shareTarget, setShareTarget] = useState(null); // renderização oculta p/ JPEG direto
  const shareTargetRef = useRef(null);
  const [pendingWhatsAppConfirmation, setPendingWhatsAppConfirmation] = useState(null);
  const jpegTargetRef = useRef(null);
  const pendingProductFocusIndex = useRef(null);
  const [printRoot, setPrintRoot] = useState(null);
  const { run: withSubmitLock, isPending } = useSubmitLock();
  const isMobile = useIsMobile();

  useEffect(() => {
    const root = document.createElement("div");
    root.id = "print-area";
    document.body.appendChild(root);
    setPrintRoot(root);
    return () => root.remove();
  }, []);

  const load = async () => {
    try {
      const [o, p, c, s, v, vehiclesResponse] = await Promise.all([
        api.get("/orders"), api.get("/products"), api.get("/customers"), api.get("/settings"), api.get("/vendors"), api.get("/vehicles"),
      ]);
      setOrders(o.data); setProducts(p.data); setCustomers(c.data); setSettings(s.data); setVendors(v.data);
      setVehicles(vehiclesResponse.data.filter((vehicle) => vehicle.active !== false));
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar os pedidos");
    } finally {
      setOrdersLoaded(true);
    }
  };
  const refreshOrders = async () => {
    try {
      const response = await api.get("/orders");
      setOrders(response.data);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Pedido concluído, mas não foi possível atualizar a lista");
    }
  };
  useEffect(() => { load(); }, []);

  const prodById = useMemo(()=>Object.fromEntries(products.map(p=>[p.id,p])),[products]);

  const draftKey = orderDraftKey(user, mode);
  const openNew = useCallback(() => {
    const assignedVendor = vendors.find((vendor) => vendor.id === user?.vendor_id);
    const blank = {
      ...BLANK_ORDER,
      ...(isTrocas ? { type: "TROCA" } : {}),
      ...(assignedVendor ? { vendor_id: assignedVendor.id, vendor_name: assignedVendor.name } : {}),
    };
    let initial = blank;
    // Uma chave por formulário novo; o rascunho restaurado mantém a sua,
    // para um retry após falha de rede não duplicar o pedido.
    let restoredKey = "";
    try {
      const draft = parseOrderDraft(window.localStorage.getItem(draftKey));
      if (draft) {
        initial = { ...blank, ...draft.editing };
        restoredKey = draft.idempotencyKey || "";
        toast.info("Rascunho do pedido restaurado. Confira os dados antes de salvar.");
      }
    } catch { /* localStorage indisponível: segue sem rascunho */ }
    idempotencyKeyRef.current = restoredKey || newIdempotencyKey();
    setGradeDraft(null);
    setFormError("");
    allowFormClose.current = false;
    initialFormSnapshot.current = JSON.stringify(blank);
    setEditing(initial);
    setOpen(true);
  }, [vendors, user?.vendor_id, isTrocas, draftKey]);
  const formIsDirty = open && editing
    && JSON.stringify(editing) !== initialFormSnapshot.current;
  // Rascunho automático apenas para pedido novo (nunca edição).
  useEffect(() => {
    if (!open || !editing || editing.id) return undefined;
    const timer = window.setTimeout(() => {
      try {
        if (JSON.stringify(editing) === initialFormSnapshot.current) {
          window.localStorage.removeItem(draftKey);
        } else {
          window.localStorage.setItem(draftKey, JSON.stringify({
            savedAt: Date.now(), editing, idempotencyKey: idempotencyKeyRef.current,
          }));
        }
      } catch { /* sem localStorage, sem rascunho */ }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [open, editing, draftKey]);
  const discardOrderDraft = () => {
    if (!window.confirm("Descartar o rascunho deste pedido? Os dados preenchidos serão apagados.")) return;
    try { window.localStorage.removeItem(draftKey); } catch { /* ignore */ }
    allowFormClose.current = true;
    setOpen(false);
    toast.success("Rascunho do pedido descartado");
  };
  const handleSheetOpenChange = (nextOpen) => {
    if (!nextOpen && formIsDirty && !allowFormClose.current) {
      const message = editing?.id
        ? "Fechar sem salvar as alterações deste pedido?"
        : "Fechar sem salvar? O rascunho fica guardado neste aparelho e volta ao abrir um novo pedido.";
      if (!window.confirm(message)) return;
    }
    allowFormClose.current = false;
    setOpen(nextOpen);
  };
  const newOrderShortcut = location.state?.newOrderShortcut;
  useEffect(() => {
    if (!newOrderShortcut) return;
    openNew();
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
  }, [location.hash, location.pathname, location.search, navigate, newOrderShortcut, openNew]);
  const today = localDateValue();
  const activeOrderFilterCount = [filterCustomer, filterStatus, filterDateFrom, filterDateTo, filterOrderNumber, filterWhatsapp].filter(Boolean).length
    + (orderFilterMode !== "today_and_separated" ? 1 : 0);
  const clearOrderFilters = () => {
    setFilterCustomer(""); setFilterStatus("");
    setFilterDateFrom(""); setFilterDateTo(""); setFilterOrderNumber(""); setFilterWhatsapp("");
    setOrderFilterMode("today_and_separated");
  };
  const applyPeriodShortcut = (days) => {
    const end = new Date();
    const start = new Date();
    if (days === "month") start.setDate(1);
    else start.setDate(start.getDate() - (days - 1));
    setFilterDateFrom(localDateValue(start));
    setFilterDateTo(localDateValue(end));
    setOrderFilterMode("all");
  };
  const shownOrders = useMemo(() => orders.filter((order) => {
    if (isTrocas && !["TROCA", "DEVOLUCAO"].includes(order.type)) return false;
    const createdDate = orderDateValue(order);
    if (
      orderFilterMode === "today_and_separated"
      && createdDate !== today
      && !["Anotado", "Separado"].includes(order.status)
    ) return false;
    if (filterDateFrom && createdDate < filterDateFrom) return false;
    if (filterDateTo && createdDate > filterDateTo) return false;
    if (deferredFilterCustomer && !String(order.customer_name || "").toLocaleLowerCase().includes(deferredFilterCustomer.toLocaleLowerCase())) return false;
    if (filterOrderNumber && !String(order.number).includes(filterOrderNumber.trim())) return false;
    if (!isTrocas && filterStatus === "not_completed" && isCompletedOrder(order)) return false;
    if (filterStatus && filterStatus !== "not_completed" && order.status !== filterStatus) return false;
    if (!isTrocas && filterWhatsapp === "shared" && !order.whatsapp_shared_at) return false;
    if (!isTrocas && filterWhatsapp === "not_shared" && order.whatsapp_shared_at) return false;
    return true;
  }), [
    deferredFilterCustomer,
    filterDateFrom,
    filterDateTo,
    filterOrderNumber,
    filterStatus,
    filterWhatsapp,
    isTrocas,
    orderFilterMode,
    orders,
    today,
  ]);
  const completedOrderReturns = useMemo(() => orders.flatMap((order) => {
    if (!isCompletedOrder(order) || !(order.returned_items || []).length) return [];
    const fulfilledDate = localDateFromValue(order.fulfilled_at || order.created_at);
    if (filterDateFrom && fulfilledDate < filterDateFrom) return [];
    if (filterDateTo && fulfilledDate > filterDateTo) return [];
    if (deferredFilterCustomer && !String(order.customer_name || "").toLocaleLowerCase().includes(deferredFilterCustomer.toLocaleLowerCase())) return [];
    if (filterOrderNumber && !String(order.number).includes(filterOrderNumber.trim())) return [];
    if (filterStatus && order.status !== filterStatus) return [];
    return (order.returned_items || []).map((item, index) => ({
      ...item,
      order_id: order.id,
      order_number: order.number,
      customer_name: order.customer_name,
      fulfilled_at: order.fulfilled_at || order.created_at,
      type_label: order.type === "TROCA" ? "Troca" : "Devolução",
      status: order.status,
      id: `${order.id}:${index}`,
    }));
  }), [deferredFilterCustomer, filterDateFrom, filterDateTo, filterOrderNumber, filterStatus, orders]);
  const exchangeReturnRecords = useMemo(() => {
    const representedOrderIds = new Set(completedOrderReturns.map((item) => item.order_id));
    const pendingExchangeRecords = shownOrders
      .filter((order) => !representedOrderIds.has(order.id))
      .flatMap((order) => {
        const items = order.returned_items?.length ? order.returned_items : order.items || [];
        return items.map((item, index) => ({
          ...item,
          order_id: order.id,
          order_number: order.number,
          customer_name: order.customer_name,
          fulfilled_at: order.fulfilled_at || order.created_at,
          type_label: order.type === "TROCA" ? "Troca" : "Devolução",
          status: order.status,
          id: `${order.id}:${index}`,
        }));
      });
    return [...completedOrderReturns, ...pendingExchangeRecords];
  }, [completedOrderReturns, shownOrders]);
  const selectedVisibleOrderIds = shownOrders
    .filter((order) => selectedOrderIds.includes(order.id))
    .map((order) => order.id);
  const allVisibleSelected = shownOrders.length > 0 && selectedVisibleOrderIds.length === shownOrders.length;
  const openEdit = (o) => {
    setGradeDraft(null);
    const copy = JSON.parse(JSON.stringify(o));
    copy.expected_date = copy.expected_date ? String(copy.expected_date).slice(0, 10) : "";
    copy.payment_due_date = copy.payment_due_date ? String(copy.payment_due_date).slice(0, 10) : "";
    copy.delivery_type = copy.delivery_type || "";
    copy.invoice_number = copy.invoice_number || "";
    initialFormSnapshot.current = JSON.stringify(copy);
    allowFormClose.current = false;
    setFormError("");
    setEditing(copy);
    setOpen(true);
  };
  useEffect(() => {
    setSelectedOrderIds([]);
  }, [
    deferredFilterCustomer,
    filterDateFrom,
    filterDateTo,
    filterOrderNumber,
    filterStatus,
    filterWhatsapp,
    orderFilterMode,
  ]);
  useEffect(() => {
    if (batchPrinting.length === 0) return undefined;
    const clearBatch = () => setBatchPrinting([]);
    window.addEventListener("afterprint", clearBatch);
    const printTimer = window.setTimeout(() => window.print(), 350);
    return () => {
      window.clearTimeout(printTimer);
      window.removeEventListener("afterprint", clearBatch);
    };
  }, [batchPrinting]);
  const startFulfillment = (order, deliveryType) => {
    setFulfillment({
      order,
      delivery_type: deliveryType
        || (DELIVERY_TYPE_LABELS[order.delivery_type] ? order.delivery_type : "ENTREGA"),
      vehicle_id: "",
      uber_plate: order.uber_plate || "",
      uber_car_model: order.uber_car_model || "",
      uber_pickup_at: order.uber_pickup_at ? String(order.uber_pickup_at).slice(0, 16) : nowLocalInput(),
      signature: "",
      signer_name: order.signer_name || "",
      invoice_number: order.invoice_number || "",
      step: "review",
    });
  };
  const closeFulfillment = () => {
    // Invalida uma entrada em paisagem ainda em andamento e sai da
    // paisagem/tela cheia da assinatura, voltando ao normal.
    signatureRequestRef.current += 1;
    exitLandscapeSignature();
    setSignatureLandscape(null);
    setFulfillment(null);
  };
  const backToFulfillmentReview = () => {
    signatureRequestRef.current += 1;
    exitLandscapeSignature();
    setSignatureLandscape(null);
    setFulfillment((current) => current ? { ...current, step: "review" } : current);
  };

  const addItem = useCallback(() => setEditing((current) => current && ({
    ...current,
    items: [...current.items, { product_id: "", name: "", size: "", qty: 1, unit_price: 0 }],
  })), []);
  const addReturnItem = useCallback(() => setEditing((current) => current && ({
    ...current,
    returned_items: [...(current.returned_items || []), { product_id: "", name: "", size: "", qty: 1, reason: "" }],
  })), []);
  useEffect(() => {
    if (!open) return undefined;
    const handleShortcut = (event) => {
      if (!isAddRowShortcut(event)) return;
      event.preventDefault();
      // Contextual: dentro dos itens devolvidos, nova linha de devolução;
      // nos itens (produto ou troca) e fora das seções, nova linha de
      // produto — comportamento atual mantido.
      if (addRowSectionFromFocus(event.target)?.section === "returned-items") {
        const index = editing?.returned_items?.length || 0;
        addReturnItem();
        focusFieldByTestId(`returned-product-${index}`);
        return;
      }
      pendingProductFocusIndex.current = editing?.items?.length || 0;
      addItem();
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [addItem, addReturnItem, editing?.items?.length, editing?.returned_items?.length, open]);
  useEffect(() => {
    const index = pendingProductFocusIndex.current;
    if (!open || index === null) return;
    const productSearch = document.querySelector(`[data-testid="order-product-${index}"]`);
    if (!productSearch) return;
    pendingProductFocusIndex.current = null;
    productSearch.focus();
  }, [open, editing?.items?.length]);
  const setItem = (i, patch) => setEditing(e => {
    const items = [...e.items];
    items[i] = { ...items[i], ...patch };
    // Mescla produto+tamanho repetidos somando quantidades (preço da 1ª linha).
    if ((patch.size || patch.product_id) && items[i].product_id && items[i].size) {
      const duplicateIndex = items.findIndex((item, index) => index !== i
        && item.product_id === items[i].product_id && item.size === items[i].size);
      if (duplicateIndex !== -1) {
        items[duplicateIndex] = {
          ...items[duplicateIndex],
          qty: Number(items[duplicateIndex].qty || 0) + Number(items[i].qty || 0),
        };
        items.splice(i, 1);
        toast.info("Item repetido mesclado: quantidades somadas na mesma linha.");
      }
    }
    return { ...e, items };
  });
  const duplicateItem = (i) => setEditing(e => {
    const source = e.items[i];
    if (!source) return e;
    if (source.product_id && source.size) {
      // Duplicar produto+tamanho já existente soma 1 na própria linha.
      const items = e.items.map((item, index) => (index === i
        ? { ...item, qty: Number(item.qty || 0) + 1 }
        : item));
      toast.info("Quantidade somada na mesma linha (produto e tamanho iguais).");
      return { ...e, items };
    }
    const items = [...e.items];
    items.splice(i + 1, 0, { ...source, size: "" });
    return { ...e, items };
  });
  const toggleGrade = (lineIndex, item) => {
    if (gradeDraft?.lineIndex === lineIndex && gradeDraft?.productId === item.product_id) {
      setGradeDraft(null);
      return;
    }
    setGradeDraft({
      lineIndex,
      productId: item.product_id,
      quantities: gradeQuantitiesFromItems(editing.items, item.product_id),
    });
    window.setTimeout(() => {
      document.querySelector(`[data-testid="grade-qty-${item.product_id}-0"]`)?.select();
    }, 0);
  };
  const applyGrade = () => {
    const product = prodById[gradeDraft?.productId];
    if (!product) { setGradeDraft(null); return; }
    const invalid = Object.values(gradeDraft.quantities)
      .some((qty) => qty !== "" && qty != null && (!Number.isInteger(Number(qty)) || Number(qty) < 0));
    if (invalid) {
      toast.error("Na grade, informe quantidades inteiras (0 ou vazio ignora o tamanho)");
      return;
    }
    const customer = customers.find((item) => item.id === editing.customer_id);
    const items = applySizeGrade(editing.items, product, gradeDraft.quantities, resolveOrderItemPrice(customer, product).price);
    if (items.length === editing.items.length
        && JSON.stringify(items) === JSON.stringify(editing.items)) {
      toast.info("Grade sem alterações");
    } else {
      setEditing((current) => ({ ...current, items }));
      toast.success(`Grade aplicada: ${product.name}`);
    }
    setGradeDraft(null);
  };
  const dismantlingInfo = (item, index) => {
    if (!editing || editing.id || editing.type !== "VENDA" || !item.product_id || !item.size) return null;
    const matchingItems = editing.items
      .map((orderItem, itemIndex) => ({ ...orderItem, itemIndex }))
      .filter((orderItem) => orderItem.product_id === item.product_id && orderItem.size === item.size);
    if (matchingItems[matchingItems.length - 1]?.itemIndex !== index) return null;

    const product = prodById[item.product_id];
    const availableStock = Number(product?.sizes?.find((size) => size.size === item.size)?.stock || 0);
    const requestedQuantity = matchingItems.reduce((total, orderItem) => total + Number(orderItem.qty || 0), 0);
    const shortage = Math.max(requestedQuantity - availableStock, 0);
    if (!shortage) return null;

    const parentProducts = products
      .filter((candidate) => (candidate.linked_ids || []).includes(item.product_id))
      .map((parent) => ({
        name: parent.name,
        stock: Number(parent.sizes?.find((size) => size.size === item.size)?.stock || 0),
      }))
      .filter((parent) => parent.stock > 0);
    const dismantlableQuantity = parentProducts.reduce((total, parent) => total + parent.stock, 0);

    return { shortage, parentProducts, dismantlableQuantity };
  };

  const save = () => withSubmitLock("save-order", async () => {
    const fail = (message, selector) => {
      setFormError(message);
      toast.error(message);
      if (selector) {
        window.setTimeout(() => document.querySelector(selector)?.focus(), 0);
      }
      return undefined;
    };
    try {
      setFormError("");
      if (!editing.customer_name?.trim() && !editing.customer_id) {
        return fail("Informe o cliente", '[data-testid="order-customer-search"]');
      }
      if (editing.items.length === 0 && editing.type === "VENDA") {
        return fail("Adicione ao menos 1 item", '[data-testid="add-order-item"]');
      }
      const emptyProductIndex = editing.items.findIndex((item) => !item.product_id);
      if (emptyProductIndex !== -1) {
        return fail(`Selecione um produto ou remova o item ${emptyProductIndex + 1}`, `[data-testid="order-product-${emptyProductIndex}"]`);
      }
      const invalidQuantityIndex = editing.items.findIndex(
        (item) => !Number.isInteger(Number(item.qty)) || Number(item.qty) <= 0,
      );
      if (invalidQuantityIndex !== -1) {
        return fail(`Informe uma quantidade inteira maior que zero para o item ${invalidQuantityIndex + 1}`, `[data-testid="item-qty-${invalidQuantityIndex}"]`);
      }
      if (editing.type === "VENDA") {
        const zeroPriceIndex = editing.items.findIndex((item) => !(Number(item.unit_price) > 0));
        if (zeroPriceIndex !== -1) {
          return fail(`Informe um preço unitário maior que zero para o item ${zeroPriceIndex + 1}`, `[data-testid="item-price-${zeroPriceIndex}"]`);
        }
      }
      const invalidSizeIndex = editing.items.findIndex((item) => {
        const sizes = prodById[item.product_id]?.sizes || [];
        return sizes.length > 0 && !sizes.some((size) => size.size === item.size);
      });
      if (invalidSizeIndex !== -1) {
        return fail("Selecione um tamanho cadastrado para todos os produtos", `[data-testid="item-size-${invalidSizeIndex}"]`);
      }
      const totals = orderTotals(editing.items, editing.discount);
      if (totals.discountExceedsSubtotal) {
        return fail("O desconto não pode ser maior que o subtotal do pedido", '[data-testid="order-discount"]');
      }
      if (editing.type !== "VENDA" && editing.type !== "ORCAMENTO" && !editing.avulsa && !editing.original_order_id) {
        return fail("Vincule a um pedido ou marque Avulsa");
      }
      const emptyReturnIndex = (editing.returned_items || []).findIndex((item) => !item.product_id);
      if (emptyReturnIndex !== -1) {
        return fail(`Selecione um produto ou remova o item devolvido ${emptyReturnIndex + 1}`, `[data-testid="returned-product-${emptyReturnIndex}"]`);
      }
      const invalidReturnSize = (editing.returned_items || []).some((item) => {
        if (!item.product_id) return false;
        const sizes = prodById[item.product_id]?.sizes || [];
        return sizes.length > 0 && !sizes.some((size) => size.size === item.size);
      });
      if (invalidReturnSize) return fail("Selecione um tamanho cadastrado para o produto devolvido");
      const invalidReturnQuantityIndex = (editing.returned_items || []).findIndex(
        (item) => !Number.isInteger(Number(item.qty)) || Number(item.qty) <= 0,
      );
      if (invalidReturnQuantityIndex !== -1) {
        return fail(
          `Informe uma quantidade inteira maior que zero para o item devolvido ${invalidReturnQuantityIndex + 1}`,
          `[data-testid="returned-item-qty-${invalidReturnQuantityIndex}"]`,
        );
      }
      const payload = {
        ...editing,
        items: mergeDuplicateItems(editing.items).items,
        expected_date: editing.expected_date || null,
        delivery_type: editing.delivery_type || null,
        payment_due_date: editing.payment === "Prazo" ? (editing.payment_due_date || null) : null,
        uber_plate: editing.delivery_type === "UBER" ? editing.uber_plate?.trim().toUpperCase() || null : null,
        uber_car_model: editing.delivery_type === "UBER" ? editing.uber_car_model?.trim() || null : null,
        uber_pickup_at: editing.delivery_type === "UBER" ? editing.uber_pickup_at || null : null,
        invoice_number: editing.invoice_number?.trim() || null,
      };
      const response = editing.id
        ? await api.put(`/orders/${editing.id}`, payload)
        : await api.post("/orders", payload, {
          headers: { "Idempotency-Key": idempotencyKeyRef.current || newIdempotencyKey() },
        });
      const savedOrder = response.data;
      try { window.localStorage.removeItem(draftKey); } catch { /* ignore */ }
      allowFormClose.current = true;
      setOpen(false);
      toast.success(editing.id ? "Pedido salvo" : `Pedido #${savedOrder?.number ?? ""} criado`, {
        action: savedOrder?.id
          ? { label: "Imprimir / WhatsApp", onClick: () => doPrint(savedOrder, "a4") }
          : undefined,
        cancel: { label: "Novo pedido", onClick: () => openNew() },
      });
      // Atualiza só o que o salvamento pode ter mudado.
      try {
        const [ordersResponse, productsResponse, customersResponse] = await Promise.all([
          api.get("/orders"), api.get("/products"), api.get("/customers"),
        ]);
        setOrders(ordersResponse.data);
        setProducts(productsResponse.data);
        setCustomers(customersResponse.data);
        setOrdersLoaded(true);
      } catch {
        load();
      }
    } catch (e) {
      const message = e.response?.data?.detail || "Erro";
      setFormError(message);
      toast.error(message);
    }
  });

  const changeOrderStatus = async (order, status, options = {}) => {
    if (status === order.status) return;
    if (isAdmin && status === "Anotado" && !options.bypassChoice) {
      setPendingStatusChange({ order, status });
      return;
    }
    try {
      await api.put(`/orders/${order.id}`, {
        status,
        ...(options.preserveStock ? { preserve_stock: true } : {}),
      });
      toast.success(`Status do pedido #${order.number} atualizado`);
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível alterar o status do pedido");
    }
  };
  const resolvePendingStatusChange = (preserveStock) => {
    if (!pendingStatusChange) return;
    const { order, status } = pendingStatusChange;
    setPendingStatusChange(null);
    changeOrderStatus(order, status, { bypassChoice: true, preserveStock });
  };

  const remove = async (id) => {
    if (!window.confirm("Excluir pedido?")) return;
    try {
      await api.delete(`/orders/${id}`);
      toast.success("Pedido excluído e estoque estornado quando aplicável");
      load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível excluir o pedido");
    }
  };

  // Pedido completo (detalhe + vendedor + trocas vinculadas) como sai na
  // impressão/JPEG. Usado pela pré-visualização e pelo envio direto.
  const buildPrintableOrder = useCallback(async (order) => {
    let vendorToPrint = vendors.find((vendor) => vendor.id === order.vendor_id) || null;
    const [orderResponse, vendorResponse] = await Promise.all([
      api.get(`/orders/${order.id}`),
      order.vendor_id
        ? api.get(`/vendors/${order.vendor_id}`).catch((error) => {
          if (error.response?.status === 404) return null;
          throw error;
        })
        : Promise.resolve(null),
    ]);
    const orderToPrint = orderResponse.data;
    vendorToPrint = vendorResponse?.data || vendorToPrint;
    const linked = orders.filter((item) => item.original_order_id === order.id);
    const merged = {
      ...orderToPrint,
      returned_items: [...(orderToPrint.returned_items || []), ...linked.flatMap((item) => (item.returned_items || []).map((returnedItem) => ({ ...returnedItem, reason: `${returnedItem.reason || ""} (#${item.number})` })))],
      exchanged_items: [...(orderToPrint.exchanged_items || []), ...linked.filter((item) => item.type === "TROCA").flatMap((item) => (item.items || []).map((exchangedItem) => ({ ...exchangedItem, reason: `Item entregue na troca #${item.number}` })))],
    };
    const original = orders.find((item) => item.id === order.original_order_id);
    return { order: { ...merged, original_number: original?.number }, vendor: vendorToPrint };
  }, [orders, vendors]);

  const doPrint = useCallback(async (order, mode) => {
    setLoadingPrintOrderId(order.id);
    try {
      if (mode === "a4") {
        const printable = await buildPrintableOrder(order);
        setPrinting(printable.order);
        setPrintingVendor(printable.vendor);
      } else {
        setPrinting(order);
        setPrintingVendor(vendors.find((vendor) => vendor.id === order.vendor_id) || null);
      }
      setPrintMode(mode);
      return true;
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível carregar os dados para impressão");
      return false;
    } finally {
      setLoadingPrintOrderId("");
    }
  }, [buildPrintableOrder, vendors]);

  // Identificações A5 por pessoa (pedido agrupado): prévia editável a
  // partir das observações, sem salvar nada no pedido.
  const openLabelsPreview = () => {
    if (!printing) return;
    setLabelsPreview({
      order: printing,
      labels: parseOrderLabels(printing).map((label) => ({
        name: label.name,
        itemsText: label.items.map(labelItemToLine).join("\n"),
      })),
    });
  };
  const updateLabel = (index, patch) => setLabelsPreview((current) => current ? {
    ...current,
    labels: current.labels.map((label, i) => (i === index ? { ...label, ...patch } : label)),
  } : current);
  const printLabels = () => {
    if (!labelsPreview) return;
    const labels = labelsPreview.labels
      .map((label) => ({
        name: label.name.trim(),
        items: label.itemsText.split("\n").map(parseLabelItemLine).filter(Boolean),
      }))
      .filter((label) => label.name);
    if (!labels.length) return toast.error("Informe ao menos uma pessoa para imprimir as identificações");
    const printWindow = window.open("", "_blank");
    if (!printWindow) return toast.error("Permita pop-ups para imprimir as identificações");
    printWindow.document.write(buildOrderLabelsHtml({
      orderNumber: labelsPreview.order.number,
      customerName: labelsPreview.order.customer_name || cust(labelsPreview.order.customer_id)?.name || "",
      labels,
    }));
    printWindow.document.close();
    setLabelsPreview(null);
  };

  // Cartão do pacote: vai fora da caixa, sem itens nem valores.
  // Quantidade de cartões = número de caixas/volumes do pedido.
  const openPackageCardPreview = () => {
    if (!printing) return;
    const customer = cust(printing.customer_id);
    const itemOptions = buildPackageItemOptions(printing);
    setPackageCardPreview({
      order: printing,
      quantity: 1,
      recipient: printing.customer_name || customer?.name || "",
      address: customerAddressWithComplement(customer) || "",
      phone: formatCustomerPhone(customer?.phone) || "",
      invoiceNumber: printing.invoice_number || "",
      includeItems: true,
      itemOptions,
      // Começa com tudo na caixa 1; ele redistribui entre as caixas.
      boxes: [{ items: Object.fromEntries(itemOptions.map((option) => [option.id, option.totalQty])) }],
    });
  };
  const updatePackageCard = (patch) => setPackageCardPreview((current) => (current ? { ...current, ...patch } : current));
  const setPackageCardQuantity = (value) => setPackageCardPreview((current) => {
    if (!current) return current;
    const quantity = normalizePackageCardQty(value);
    const boxes = Array.from({ length: quantity }, (_, index) => current.boxes[index] || { items: {} });
    return { ...current, quantity, boxes };
  });
  const setBoxItemQty = (boxIndex, option, value) => setPackageCardPreview((current) => {
    if (!current) return current;
    const qty = Math.min(option.totalQty, Math.max(0, Math.floor(Number(value) || 0)));
    return {
      ...current,
      boxes: current.boxes.map((box, index) => (index === boxIndex
        ? { items: { ...box.items, [option.id]: qty } }
        : box)),
    };
  });
  const printPackageCards = () => {
    if (!packageCardPreview) return;
    if (!packageCardPreview.recipient.trim()) return toast.error("Informe o destinatário do cartão do pacote");
    if (packageCardPreview.includeItems) {
      const over = overAllocatedOptions(packageCardPreview.itemOptions, packageCardPreview.boxes);
      if (over.length) return toast.error(`Quantidade nas caixas passou do pedido: ${over.map((option) => `${option.description} ${option.size}`).join(", ")}`);
    }
    const printWindow = window.open("", "_blank");
    if (!printWindow) return toast.error("Permita pop-ups para imprimir o cartão do pacote");
    printWindow.document.write(buildPackageCardsHtml({
      orderNumber: packageCardPreview.order.number,
      quantity: normalizePackageCardQty(packageCardPreview.quantity),
      recipient: packageCardPreview.recipient.trim(),
      address: packageCardPreview.address.trim(),
      phone: packageCardPreview.phone.trim(),
      invoiceNumber: packageCardPreview.invoiceNumber.trim(),
      senderName: settings?.store_full_name || "LOKAL MILITAR",
      senderAddress: settings?.address || "",
      senderPhone: settings?.phone || "",
      includeItems: packageCardPreview.includeItems,
      boxes: packageCardPreview.boxes.map((box) => ({
        items: packageCardPreview.itemOptions
          .map((option) => ({ qty: Number(box.items[option.id]) || 0, description: option.description, size: option.size }))
          .filter((item) => item.qty > 0),
      })),
    }));
    printWindow.document.close();
    setPackageCardPreview(null);
  };

  const printSelectedOrders = async () => {
    const selectedOrders = shownOrders.filter((order) => selectedVisibleOrderIds.includes(order.id));
    if (selectedOrders.length === 0) return;
    setPrintingSelectedOrders(true);
    try {
      const orderDetails = await Promise.all(
        selectedOrders.map((order) => api.get(`/orders/${order.id}`).then((response) => response.data)),
      );
      const vendorIds = [...new Set(orderDetails.map((order) => order.vendor_id).filter(Boolean))];
      const vendorDetails = await Promise.all(
        vendorIds.map(async (vendorId) => {
          try {
            const { data: vendor } = await api.get(`/vendors/${vendorId}`);
            return vendor;
          } catch (error) {
            if (error.response?.status === 404) return null;
            throw error;
          }
        }),
      );
      const vendorsById = Object.fromEntries(vendorDetails.filter(Boolean).map((vendor) => [vendor.id, vendor]));
      setBatchPrinting(orderDetails.map((order) => ({
        order,
        vendor: vendorsById[order.vendor_id] || vendors.find((vendor) => vendor.id === order.vendor_id),
        customer: customers.find((customer) => customer.id === order.customer_id),
      })));
      setSelectedOrderIds([]);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível preparar a impressão dos pedidos selecionados");
    } finally {
      setPrintingSelectedOrders(false);
    }
  };

  const changeSelectedOrdersStatus = async () => {
    if (!bulkStatus || selectedVisibleOrderIds.length === 0 || updatingBulkStatus || syncingSelectedStock) return;
    const selectedOrders = shownOrders.filter((order) => selectedVisibleOrderIds.includes(order.id));
    const ordersToUpdate = selectedOrders.filter((order) => order.status !== bulkStatus);
    if (ordersToUpdate.length === 0) {
      toast.error("Selecione pedidos com status diferente do novo status");
      return;
    }
    setUpdatingBulkStatus(true);
    const failures = [];
    let updatedCount = 0;
    for (const order of ordersToUpdate) {
      try {
        await api.put(`/orders/${order.id}`, { status: bulkStatus });
        updatedCount += 1;
      } catch {
        failures.push(`#${order.number}`);
      }
    }
    await load();
    setSelectedOrderIds([]);
    setUpdatingBulkStatus(false);
    if (updatedCount > 0) toast.success(`${updatedCount} pedido(s) atualizado(s) para ${bulkStatus}`);
    if (failures.length > 0) toast.error(`Falha ao atualizar: ${failures.join(", ")}`);
  };
  const syncSelectedOrdersStock = async () => {
    if (selectedVisibleOrderIds.length === 0 || updatingBulkStatus || syncingSelectedStock) return;
    const ordersToSync = shownOrders.filter((order) => selectedVisibleOrderIds.includes(order.id));
    if (!window.confirm(
      `Sincronizar o estoque de ${ordersToSync.length} pedido(s) pelo status atual? Separados/Entregues/Retirados terão baixas e devoluções conferidas; Anotados não alteram o estoque; Cancelados terão as saídas estornadas.`,
    )) return;
    setSyncingSelectedStock(true);
    const results = [];
    for (let index = 0; index < ordersToSync.length; index += 10) {
      const batch = ordersToSync.slice(index, index + 10);
      results.push(...await Promise.allSettled(
        batch.map((order) => api.post(`/orders/${order.id}/sync-stock-status`)),
      ));
    }
    const failures = results.flatMap((result, index) => (
      result.status === "rejected" ? [`#${ordersToSync[index].number}`] : []
    ));
    const synchronizedCount = results.length - failures.length;
    await load();
    setSelectedOrderIds([]);
    setSyncingSelectedStock(false);
    if (synchronizedCount > 0) {
      toast.success(`${synchronizedCount} pedido(s) sincronizado(s) conforme o status atual`);
    }
    if (failures.length > 0) toast.error(`Falha ao sincronizar estoque: ${failures.join(", ")}`);
  };
  useEffect(() => {
    if (!autoPrintOrderId || !ordersLoaded || autoPrintStarted.current) return;
    const order = orders.find((item) => item.id === autoPrintOrderId);
    if (!order) {
      toast.error("Pedido relacionado não encontrado");
      setSearchParams({}, { replace: true });
      return;
    }
    autoPrintStarted.current = true;
    const printOrder = async () => {
      const printStarted = await doPrint(order, "a4");
      if (printStarted) setAutoPrintPending(true);
      setSearchParams({}, { replace: true });
    };
    printOrder();
  }, [autoPrintOrderId, doPrint, orders, ordersLoaded, setSearchParams]);
  useEffect(() => {
    if (!autoPrintPending || !printing) return undefined;
    const timeout = window.setTimeout(() => {
      setAutoPrintPending(false);
      window.print();
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [autoPrintPending, printing]);

  const completeOrder = () => withSubmitLock("fulfill-order", async () => {
    if (!fulfillment) return;
    if (!isAdmin && !fulfillment.signature) {
      toast.error("Solicite a assinatura do cliente antes de concluir o pedido");
      return;
    }
    try {
      const response = await api.post(`/orders/${fulfillment.order.id}/fulfill`, {
        delivery_type: fulfillment.delivery_type,
        vehicle_id: fulfillment.delivery_type === "ENTREGA" ? fulfillment.vehicle_id || null : null,
        uber_plate: fulfillment.delivery_type === "UBER" ? fulfillment.uber_plate?.trim().toUpperCase() || null : null,
        uber_car_model: fulfillment.delivery_type === "UBER" ? fulfillment.uber_car_model?.trim() || null : null,
        uber_pickup_at: fulfillment.delivery_type === "UBER" ? fulfillment.uber_pickup_at || null : null,
        signature: fulfillment.signature || null,
        signer_name: fulfillment.signer_name?.trim() || null,
        invoice_number: fulfillment.invoice_number?.trim() || null,
      });
      setOrders((current) => current.map((order) => (
        order.id === fulfillment.order.id ? response.data : order
      )));
      const completionMessage = {
        ENTREGA: "Pedido entregue e estoque atualizado",
        RETIRADA: "Pedido retirado e estoque atualizado",
        CORREIO: "Pedido enviado por correio/transportadora e estoque atualizado",
        A_PE: "Pedido entregue a pé e estoque atualizado",
        UBER: "Pedido enviado por Uber e estoque atualizado",
      };
      toast.success(completionMessage[fulfillment.delivery_type]);
      closeFulfillment();
      refreshOrders();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível concluir o pedido");
    }
  });
  const beginSignature = () => {
    if (isAdmin) {
      completeOrder();
      return;
    }
    // Mostra o quadro de assinatura na hora: tela cheia + trava em
    // paisagem são transições do aparelho e demoram um pouco; esperar
    // as duas terminarem deixava a tela parada na conferência. Elas
    // seguem em segundo plano (a chamada parte ainda dentro do toque,
    // como o navegador exige) e só atualizam a dica quando terminam.
    // O canvas tem tamanho interno fixo, então girar no meio não apaga
    // nem embaralha um traço já começado. Se o aparelho recusar
    // (ex.: iPhone), a área larga já está na tela e o cliente assina
    // do mesmo jeito.
    const requestId = signatureRequestRef.current + 1;
    signatureRequestRef.current = requestId;
    setSignatureLandscape(null);
    setFulfillment((current) => current ? { ...current, step: "signature" } : current);
    enterLandscapeSignature(fulfillmentDialogRef.current).then((landscape) => {
      if (signatureRequestRef.current !== requestId) {
        // Voltou/fechou enquanto a tela ainda virava: desfaz a entrada
        // tardia para não ficar preso em tela cheia/paisagem.
        exitLandscapeSignature();
        return;
      }
      setSignatureLandscape(landscape);
    });
  };
  const runPrint = async (pdf) => {
    const printLayout = printRoot?.querySelector(printMode === "a4" ? ".print-a4" : ".print-80");
    if (!printLayout) {
      toast.error("Não foi possível preparar o layout para impressão");
      return;
    }
    if (pdf) toast.info("Na janela de impressão, escolha 'Salvar como PDF' como destino");
    if (document.fonts?.ready) await document.fonts.ready;
    await new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
    window.setTimeout(() => window.print(), pdf ? 250 : 100);
  };
  const createOrderJpeg = async (element = jpegTargetRef.current) => {
    if (!element) throw new Error("Layout A4 do pedido indisponível");
    if (document.fonts?.ready) await document.fonts.ready;
    // Biblioteca pesada, usada só ao gerar a imagem do pedido: baixa sob demanda.
    const { default: html2canvas } = await import("html2canvas");
    const content = await html2canvas(element, {
      scale: 2,
      width: element.scrollWidth,
      height: element.scrollHeight,
      windowWidth: Math.max(document.documentElement.clientWidth, element.scrollWidth),
      windowHeight: Math.max(document.documentElement.clientHeight, element.scrollHeight),
      backgroundColor: "#ffffff",
      logging: false,
      useCORS: true,
    });
    const page = document.createElement("canvas");
    page.width = 2480;
    page.height = 3508;
    const context = page.getContext("2d");
    if (!context) throw new Error("Não foi possível preparar a página A4");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, page.width, page.height);
    const scale = Math.min(page.width / content.width, page.height / content.height);
    const width = content.width * scale;
    const height = content.height * scale;
    context.drawImage(content, (page.width - width) / 2, 0, width, height);
    return new Promise((resolve, reject) => {
      page.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Não foi possível gerar a imagem JPEG")), "image/jpeg", 0.95);
    });
  };
  const downloadOrderJpeg = (blob, order = printing) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pedido-${order.number}-lokal-militar.jpg`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const saveJpeg = async () => {
    if (printMode !== "a4" || !jpegTargetRef.current || savingJpeg) return;
    setSavingJpeg(true);
    try {
      const blob = await createOrderJpeg();
      downloadOrderJpeg(blob);
      toast.success("Imagem JPEG do pedido salva");
    } catch (error) {
      console.error("Erro ao exportar pedido como JPEG", error);
      toast.error("Não foi possível gerar o JPEG. Tente novamente ou use a opção de impressão.");
    } finally {
      setSavingJpeg(false);
    }
  };
  const registerWhatsAppShare = async (order) => {
    try {
      const { data } = await api.post(`/orders/${order.id}/whatsapp-shared`);
      setPrinting((current) => (current?.id === data.id ? data : current));
      setOrders((current) => current.map((item) => item.id === data.id ? data : item));
      toast.success("Envio pelo WhatsApp registrado");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Imagem compartilhada, mas não foi possível registrar o compartilhamento");
    }
  };
  const resolveWhatsAppShareConfirmation = (wasShared) => {
    const order = pendingWhatsAppConfirmation;
    setPendingWhatsAppConfirmation(null);
    if (wasShared && order) {
      registerWhatsAppShare(order);
    } else if (order) {
      toast.info("Envio não marcado. Você poderá compartilhar o pedido novamente quando quiser.");
    }
  };
  // Compartilha o JPEG já gerado: folha nativa quando possível; senão baixa
  // o arquivo, abre o WhatsApp e pede a confirmação de envio. Se o navegador
  // bloquear navigator.share por perda do gesto do usuário (geração do JPEG
  // é assíncrona), cai no mesmo fallback.
  const shareOrderJpeg = async (order, blob) => {
    const shareMessage = [
      `Pedido #${order.number}`,
      order.customer_name?.trim(),
      "Lokal Militar",
    ].filter(Boolean).join(" · ");
    const file = new File([blob], `pedido-${order.number}-lokal-militar.jpg`, { type: "image/jpeg" });
    const fallback = () => {
      downloadOrderJpeg(blob, order);
      const opened = window.open(`https://wa.me/?text=${encodeURIComponent(shareMessage)}`, "_blank", "noopener,noreferrer");
      setPendingWhatsAppConfirmation(order);
      toast.info(opened
        ? "O JPEG foi salvo. Anexe-o no WhatsApp e volte aqui para confirmar o envio."
        : "O JPEG foi salvo. Abra o WhatsApp, anexe a imagem e volte aqui para confirmar o envio.");
    };
    if (!navigator.share || (navigator.canShare && !navigator.canShare({ files: [file] }))) {
      fallback();
      return;
    }
    try {
      await navigator.share({ files: [file], title: shareMessage, text: shareMessage });
      setPendingWhatsAppConfirmation(order);
    } catch (error) {
      if (error.name === "AbortError") {
        toast.info("Compartilhamento cancelado");
      } else if (error.name === "NotAllowedError") {
        fallback();
      } else {
        throw error;
      }
    }
  };
  const shareOrderOnWhatsApp = async () => {
    if (printMode !== "a4" || !jpegTargetRef.current || sharingJpeg) return;
    if (printing.whatsapp_shared_at && !window.confirm(
      `A imagem do pedido #${printing.number} já foi compartilhada${printing.whatsapp_share_count > 1 ? ` ${printing.whatsapp_share_count} vezes` : " uma vez"}. Deseja compartilhar novamente?`,
    )) return;
    setSharingJpeg(true);
    try {
      const blob = await createOrderJpeg();
      await shareOrderJpeg(printing, blob);
    } catch (error) {
      console.error("Erro ao compartilhar pedido", error);
      toast.error(error.response?.data?.detail || "Não foi possível compartilhar a imagem do pedido");
    } finally {
      setSharingJpeg(false);
    }
  };
  // Envio direto pelo botão "Não compartilhado": gera o JPEG a partir de uma
  // renderização oculta do template, sem abrir a pré-visualização.
  const directShareOnWhatsApp = async (order) => {
    if (sharingOrderId) return;
    setSharingOrderId(order.id);
    try {
      const printable = await buildPrintableOrder(order);
      setShareTarget(printable);
      // Espera a renderização oculta montar (fontes + layout) antes de capturar.
      await new Promise((resolve) => window.requestAnimationFrame(
        () => window.requestAnimationFrame(resolve),
      ));
      const blob = await createOrderJpeg(shareTargetRef.current);
      await shareOrderJpeg(printable.order, blob);
    } catch (error) {
      console.error("Erro ao compartilhar pedido", error);
      toast.error(error.response?.data?.detail || "Não foi possível compartilhar a imagem do pedido");
    } finally {
      setShareTarget(null);
      setSharingOrderId("");
    }
  };

  const filteredReport = () => {
    const list = orders.filter(o => {
      if (reportFilter.type !== "ALL" && o.type !== reportFilter.type) return false;
      const d = (o.created_at||"").slice(0,10);
      if (reportFilter.from && d < reportFilter.from) return false;
      if (reportFilter.to && d > reportFilter.to) return false;
      return true;
    });
    return list;
  };

  const printReport = () => {
    const list = filteredReport();
    const totalItems = list.reduce((s,o)=>s + (o.items||[]).reduce((a,b)=>a+Number(b.qty||0),0), 0);
    const w = window.open("","_blank");
    w.document.write(`<html><head><title>Relatório de Saídas</title>
      <style>body{font-family:system-ui;padding:20px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #000;padding:4px;font-size:11px}h1{color:#4B5320;font-family:Chivo,sans-serif}</style>
      </head><body><h1>LOKAL MILITAR — Relatório de Saídas</h1>
      <div>Período: ${reportFilter.from||"-"} até ${reportFilter.to||"-"} · Tipo: ${reportFilter.type}</div>
      <table><thead><tr><th>Data</th><th>#</th><th>Tipo</th><th>Cliente</th><th>Qtd Itens</th><th>Total</th></tr></thead>
      <tbody>${list.map(o=>`<tr><td>${formatDateShort(o.created_at)}</td><td>${o.number}</td><td>${o.type}</td><td>${o.customer_name||""}</td><td>${(o.items||[]).reduce((a,b)=>a+Number(b.qty||0),0)}</td><td>${formatBRL(o.total||0)}</td></tr>`).join("")}</tbody></table>
      <h3 style="text-align:right">Total de itens: ${totalItems}</h3>
      <script>window.print()</script></body></html>`);
    w.document.close();
    localStorage.setItem("report_filter", JSON.stringify(reportFilter));
  };

  useEffect(()=>{
    const f = localStorage.getItem("report_filter"); if (f) setReportFilter(JSON.parse(f));
  }, []);

  const cust = (id) => customers.find(c=>c.id===id);

  const deliveryRouteOrders = useMemo(
    () => (isTrocas ? [] : selectDeliveryRouteOrders(orders, localDateValue())),
    [orders, isTrocas],
  );
  const openDeliveryRoute = async () => {
    setRouteDialogOpen(true);
    setRouteLoading(true);
    setRouteError("");
    setRouteResult(null);
    try {
      const { data } = await api.post("/orders/delivery-route", {
        order_ids: deliveryRouteOrders.map((order) => order.id),
      });
      setRouteResult(data);
    } catch (error) {
      setRouteError(error.response?.data?.detail || "Não foi possível calcular a rota do dia");
    } finally {
      setRouteLoading(false);
    }
  };

  const toggleOrderSelection = (orderId) => setSelectedOrderIds((current) => (
    current.includes(orderId) ? current.filter((id) => id !== orderId) : [...current, orderId]
  ));
  const toggleOrderExpanded = (orderId) => setExpandedOrderIds((current) => (
    current.includes(orderId) ? current.filter((id) => id !== orderId) : [...current, orderId]
  ));
  const toggleSelectAllVisible = () => setSelectedOrderIds((current) => (
    allVisibleSelected
      ? current.filter((id) => !shownOrders.some((order) => order.id === id))
      : [...new Set([...current, ...shownOrders.map((order) => order.id)])]
  ));

  return (
    <div data-testid="orders-page">
      <header className="lm-page-head flex items-end justify-between flex-wrap gap-2">
        <div><h1>{isTrocas ? "Trocas e Devoluções" : "Pedidos & PDV"}</h1><p>{isTrocas ? "Trocas vinculadas a pedidos ou avulsas" : "Anotados não alteram o estoque; Separados comprometem as quantidades em estoque"}</p></div>
        <div className="flex gap-2">
          <button className="lm-btn lm-btn-outline" onClick={()=>setReportOpen(true)} data-testid="btn-report">
            <FileText size={14}/>Relatórios de Saídas
          </button>
          <button className="lm-btn lm-btn-olive" onClick={openNew} data-testid="btn-new-order"><Plus size={14}/>{isTrocas ? "Nova troca/devolução" : "Novo pedido"}</button>
        </div>
      </header>

      {isTrocas && (
        <section className="lm-card p-3 mb-3" aria-label="Trocas e devoluções" data-testid="order-embedded-returns">
          <h2 className="font-head text-sm mb-2">Trocas e devoluções</h2>
          {isMobile ? (
            <div className="lm-cards" data-testid="returns-cards">
              {exchangeReturnRecords.map((item) => (
                <article key={item.id} className="lm-record-card">
                  <div className="lm-record-head">
                    <span className="lm-record-title">Pedido #{item.order_number}</span>
                    <span className="lm-record-date">{formatDateShort(item.fulfilled_at)}</span>
                  </div>
                  <div className="lm-record-client">{item.customer_name || "—"}</div>
                  <p className="lm-record-meta">
                    {item.name || prodById[item.product_id]?.name || "Produto"}
                    {item.size ? ` · Tam. ${item.size}` : ""} · Qtd. {item.qty}
                    {item.reason ? ` · ${item.reason}` : ""}
                  </p>
                  <div className="lm-record-badges">
                    <span className="lm-record-badge">{item.type_label}</span>
                    <span className="lm-record-badge">{item.status}</span>
                  </div>
                </article>
              ))}
              {exchangeReturnRecords.length === 0 && (
                <div className="lm-cards-empty">Nenhuma troca ou devolução encontrada.</div>
              )}
            </div>
          ) : (
          <div className="lm-table-wrap overflow-x-auto">
            <table className="lm-table">
              <thead><tr><th>Pedido</th><th>Data</th><th>Cliente</th><th>Produto</th><th>Tamanho</th><th>Qtd.</th><th>Motivo</th><th>Tipo</th><th>Status</th></tr></thead>
              <tbody>
                {exchangeReturnRecords.map((item) => (
                  <tr key={item.id}>
                    <td>#{item.order_number}</td>
                    <td>{formatDateShort(item.fulfilled_at)}</td>
                    <td>{item.customer_name}</td>
                    <td>{item.name || prodById[item.product_id]?.name || "Produto"}</td>
                    <td>{item.size || "—"}</td>
                    <td>{item.qty}</td>
                    <td>{item.reason || "—"}</td>
                    <td>{item.type_label}</td>
                    <td>{item.status}</td>
                  </tr>
                ))}
                {exchangeReturnRecords.length === 0 && (
                  <tr><td colSpan={9} className="p-6 text-center text-neutral-500 text-xs">Nenhuma troca ou devolução encontrada.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          )}
        </section>
      )}

      {!isTrocas && (
        <>
          <Dialog
            open={Boolean(pendingStatusChange)}
            onOpenChange={(isOpen) => !isOpen && setPendingStatusChange(null)}
          >
            <DialogContent className="max-w-lg" data-testid="order-annotate-stock-choice">
              <DialogHeader>
                <DialogTitle className="font-head">Voltar pedido para Anotado</DialogTitle>
              </DialogHeader>
              <p className="text-sm text-neutral-700">
                Como deseja tratar o estoque do pedido #{pendingStatusChange?.order.number}?
              </p>
              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  className="lm-btn lm-btn-outline justify-start"
                  onClick={() => resolvePendingStatusChange(false)}
                  data-testid="annotate-order-sync-stock"
                >
                  Ajustar o estoque automaticamente
                </button>
                <button
                  type="button"
                  className="lm-btn lm-btn-olive justify-start"
                  onClick={() => resolvePendingStatusChange(true)}
                  data-testid="annotate-order-preserve-stock"
                >
                  Manter o estoque atual, sem movimentar
                </button>
                <button
                  type="button"
                  className="lm-btn lm-btn-outline justify-start"
                  onClick={() => setPendingStatusChange(null)}
                >
                  Cancelar
                </button>
              </div>
            </DialogContent>
          </Dialog>

          <div className="lm-toolbar">
            <button
              type="button"
              className="lm-btn lm-btn-outline"
              onClick={() => setFiltersDialogOpen(true)}
              data-testid="open-order-tools"
            >
              <SlidersHorizontal size={14} /> Filtros e ações em lote
              {activeOrderFilterCount > 0 && <span className="lm-filter-badge" data-testid="open-order-tools-count">{activeOrderFilterCount}</span>}
            </button>
            {deliveryRouteOrders.length >= 2 && (
              <button
                type="button"
                className="lm-btn lm-btn-olive"
                onClick={openDeliveryRoute}
                data-testid="open-delivery-route"
              >
                <Truck size={14} /> Rota do dia ({deliveryRouteOrders.length})
              </button>
            )}
            {ordersLoaded && <span className="text-xs text-neutral-500" aria-live="polite">{shownOrders.length} pedido{shownOrders.length === 1 ? "" : "s"}</span>}
          </div>


          <Dialog open={routeDialogOpen} onOpenChange={setRouteDialogOpen}>
            <DialogContent className="w-[95vw] max-w-lg max-h-[90vh] overflow-y-auto" data-testid="delivery-route-dialog">
              <DialogHeader>
                <DialogTitle className="font-head">Rota do dia — ordem sugerida</DialogTitle>
              </DialogHeader>
              {routeLoading && <p className="text-sm text-neutral-600">Calculando a melhor sequência de entregas...</p>}
              {routeError && (
                <div className="space-y-2">
                  <p className="text-sm text-red-700">{routeError}</p>
                  <button type="button" className="lm-btn lm-btn-outline" onClick={openDeliveryRoute}>Tentar novamente</button>
                </div>
              )}
              {routeResult && (
                <div className="space-y-3">
                  <p className="text-xs text-neutral-500">Saindo do depósito e voltando ao depósito, na sequência que percorre menos quilômetros. Nenhum pedido é alterado.</p>
                  <ol className="space-y-2">
                    {routeResult.stops.map((stop) => (
                      <li key={stop.position} className="lm-card p-3" data-testid={`delivery-route-stop-${stop.position}`}>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-head text-sm">{stop.position}ª entrega · {stop.customer_name}</span>
                          <span className="text-xs text-neutral-500 whitespace-nowrap">+{formatRouteKm(stop.leg_km)}</span>
                        </div>
                        <p className="text-xs text-neutral-600 mt-1">
                          Pedido{stop.orders.length > 1 ? "s" : ""} {stop.orders.map((item) => `#${item.order_number}`).join(", ")}
                          {" · "}{stop.address}
                        </p>
                        <p className="text-[11px] text-neutral-500 mt-1">Acumulado: {formatRouteKm(stop.cumulative_km)}</p>
                      </li>
                    ))}
                  </ol>
                  {routeResult.stops.length > 0 && (
                    <p className="text-sm">
                      Volta ao depósito: {formatRouteKm(routeResult.return_leg_km)}
                      {" · "}<strong>Total da rota: {formatRouteKm(routeResult.total_km)}</strong>
                    </p>
                  )}
                  {routeResult.unlocated?.length > 0 && (
                    <div className="lm-card p-3" data-testid="delivery-route-unlocated">
                      <p className="font-head text-sm mb-1">Fora da rota</p>
                      <ul className="text-xs text-neutral-600 space-y-1">
                        {routeResult.unlocated.map((item) => (
                          <li key={item.order_id}>
                            Pedido #{item.order_number} · {item.customer_name} — {item.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </DialogContent>
          </Dialog>
          <Dialog open={filtersDialogOpen} onOpenChange={setFiltersDialogOpen}>
        <DialogContent className="w-[95vw] max-w-4xl max-h-[90vh] overflow-y-auto" data-testid="order-tools-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">Filtros e ações em lote</DialogTitle>
          </DialogHeader>
          <section className="lm-card p-3 space-y-3" aria-label="Filtros de pedidos" data-testid="order-filters">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Atalhos de período">
          <span className="text-xs font-semibold text-neutral-600">Período:</span>
          <button type="button" className={`lm-chip-btn ${filterDateFrom === today && filterDateTo === today ? "on" : ""}`} onClick={() => applyPeriodShortcut(1)} data-testid="order-period-today">Hoje</button>
          <button type="button" className="lm-chip-btn" onClick={() => applyPeriodShortcut(7)} data-testid="order-period-7d">Últimos 7 dias</button>
          <button type="button" className="lm-chip-btn" onClick={() => applyPeriodShortcut("month")} data-testid="order-period-month">Este mês</button>
          {(filterDateFrom || filterDateTo) && (
            <button type="button" className="text-xs underline" onClick={() => { setFilterDateFrom(""); setFilterDateTo(""); }}>Limpar período</button>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <label className="text-xs">Cliente
            <input type="search" className="input mt-1" placeholder="Buscar cliente..." value={filterCustomer} onChange={(event) => setFilterCustomer(event.target.value)} data-testid="order-filter-customer" />
          </label>
          <label className="text-xs">Status
            <select className="input mt-1" value={filterStatus} onChange={(event) => setFilterStatus(event.target.value)} data-testid="order-filter-status">
              <option value="">Todos os status</option>
              <option value="not_completed">Não entregues ou retirados</option>
              {ORDER_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </label>
          <label className="text-xs">Visualização
            <select className="input mt-1" value={orderFilterMode} onChange={(event) => setOrderFilterMode(event.target.value)} data-testid="order-filter-mode">
              <option value="today_and_separated">Hoje + anotados/separados de outros dias</option>
              <option value="all">Todos os pedidos</option>
            </select>
          </label>
          <label className="text-xs">Data inicial
            <input type="date" className="input mt-1" value={filterDateFrom} onChange={(event) => setFilterDateFrom(event.target.value)} data-testid="order-filter-date-from" />
          </label>
          <label className="text-xs">Data final
            <input type="date" className="input mt-1" value={filterDateTo} onChange={(event) => setFilterDateTo(event.target.value)} data-testid="order-filter-date-to" />
          </label>
          <label className="text-xs">Número do pedido
            <input type="search" inputMode="numeric" className="input mt-1" placeholder="Ex.: 123" value={filterOrderNumber} onChange={(event) => setFilterOrderNumber(event.target.value.replace(/\D/g, ""))} data-testid="order-filter-number" />
          </label>
          <label className="text-xs">WhatsApp
            <select className="input mt-1" value={filterWhatsapp} onChange={(event) => setFilterWhatsapp(event.target.value)} data-testid="order-filter-whatsapp">
              <option value="">Todos</option>
              <option value="shared">Compartilhados</option>
              <option value="not_shared">Não compartilhados</option>
            </select>
          </label>
        </div>
        <div className="text-xs text-neutral-600" aria-live="polite">
          {orderFilterMode === "today_and_separated" && !filterDateFrom && !filterDateTo
            ? "Exibindo pedidos de hoje e pedidos anotados ou separados, inclusive de dias anteriores."
            : `Exibindo ${shownOrders.length} pedido(s) com os filtros selecionados.`}
        </div>
          </section>

          <section className="lm-card p-3 flex flex-wrap items-center gap-2" aria-label="Ações em lote" data-testid="bulk-order-actions">
        <span className="text-sm font-semibold">{selectedVisibleOrderIds.length} selecionado(s)</span>
        <button
          type="button"
          className="lm-btn lm-btn-outline"
          onClick={printSelectedOrders}
          disabled={selectedVisibleOrderIds.length === 0 || printingSelectedOrders}
          data-testid="print-selected-orders"
        >
          <Printer size={14} />{printingSelectedOrders ? "Preparando..." : "Imprimir selecionados (A4)"}
        </button>
        {canChangeOrderStatus && (
          <>
            <label className="text-xs">
              Alterar status para
              <select className="input mt-1 min-w-40" value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value)} data-testid="bulk-order-status">
                <option value="">Selecione...</option>
                {bulkOrderStatuses.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="lm-btn lm-btn-olive"
              onClick={changeSelectedOrdersStatus}
              disabled={selectedVisibleOrderIds.length === 0 || !bulkStatus || updatingBulkStatus || syncingSelectedStock}
              data-testid="apply-bulk-order-status"
            >
              <Check size={14} />{updatingBulkStatus ? "Atualizando..." : "Aplicar aos selecionados"}
            </button>
          </>
        )}
        {isAdmin && (
          <>
            <button
              type="button"
              className="lm-btn lm-btn-outline"
              onClick={syncSelectedOrdersStock}
              disabled={selectedVisibleOrderIds.length === 0 || updatingBulkStatus || syncingSelectedStock}
              data-testid="sync-selected-order-stock"
            >
              <Check size={14} />{syncingSelectedStock ? "Sincronizando..." : "Sincronizar estoque pelo status"}
            </button>
            <span className="text-xs text-neutral-600">Concluir Entregue/Retirado exige conferência individual dos itens.</span>
          </>
        )}
        {selectedOrderIds.length > 0 && (
          <button type="button" className="text-xs underline" onClick={() => setSelectedOrderIds([])} data-testid="clear-order-selection">
            Limpar seleção
          </button>
        )}
          </section>
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <button type="button" className="lm-btn lm-btn-outline" onClick={clearOrderFilters} data-testid="clear-order-filters">Limpar filtros</button>
            <button type="button" className="lm-btn lm-btn-olive" onClick={() => setFiltersDialogOpen(false)} data-testid="apply-order-filters">Aplicar{activeOrderFilterCount > 0 ? ` (${activeOrderFilterCount})` : ""}</button>
          </div>
        </DialogContent>
          </Dialog>
        </>
      )}

      {!isTrocas && isMobile && (
        <div className="lm-cards" data-testid="orders-cards">
          {shownOrders.length > 0 && (
            <label className="lm-cards-select-all">
              <input
                type="checkbox"
                aria-label="Selecionar todos os pedidos exibidos"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                data-testid="select-all-visible-orders"
              />
              Selecionar todos ({shownOrders.length})
              {selectedVisibleOrderIds.length > 0 && <span className="lm-record-meta">· {selectedVisibleOrderIds.length} selecionado(s)</span>}
            </label>
          )}
          {shownOrders.map((o) => {
            const isLate = o.status === "Separado" && separatedDateValue(o) < today;
            const isExpanded = expandedOrderIds.includes(o.id);
            return (
              <article key={o.id} className={`lm-record-card ${isLate ? "is-late" : ""}`} data-testid={`order-card-${o.number}`}>
                <div className="lm-record-head">
                  <span className="flex items-center min-w-0">
                    <label className="lm-record-check">
                      <input
                        type="checkbox"
                        checked={selectedOrderIds.includes(o.id)}
                        onChange={() => toggleOrderSelection(o.id)}
                        aria-label={`Selecionar pedido ${o.number}`}
                        data-testid={`select-order-${o.number}`}
                      />
                    </label>
                    <span className="lm-record-title">#{o.number}</span>
                  </span>
                  <span className="flex items-center">
                    <span className="lm-record-date">{formatDateShort(o.created_at)}</span>
                    <button
                      type="button"
                      className="lm-record-expand"
                      onClick={() => toggleOrderExpanded(o.id)}
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? "Ocultar" : "Mostrar"} produtos do pedido ${o.number}`}
                      title={`${isExpanded ? "Ocultar" : "Mostrar"} produtos do pedido`}
                      data-testid={`toggle-order-products-${o.number}`}
                    >
                      <ChevronDown size={18} className={`transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                    </button>
                  </span>
                </div>
                <div className="lm-record-client">{o.customer_name || "—"}</div>
                <p className="lm-record-meta">
                  {o.type} · {(o.items || []).length} {(o.items || []).length === 1 ? "item" : "itens"}
                  {o.payment ? ` · ${o.payment}` : ""}
                  {o.vendor_name ? ` · Vendedor: ${o.vendor_name}` : ""}
                  {DELIVERY_TYPE_LABELS[o.delivery_type] ? ` · ${DELIVERY_TYPE_LABELS[o.delivery_type]}` : ""}
                  {o.expected_date ? ` · Prevista ${formatDateShort(o.expected_date)}` : ""}
                  {o.payment === "Prazo" && o.payment_due_date ? ` · Vence ${formatDateShort(o.payment_due_date)}` : ""}
                  {uberDetailsText(o) ? ` · ${uberDetailsText(o)}` : ""}
                </p>
                <div className="lm-record-badges">
                  {canChangeOrderStatus ? (
                    <select
                      className="lm-input !w-auto !py-2 text-sm font-semibold"
                      value={o.status}
                      onChange={(event) => changeOrderStatus(o, event.target.value)}
                      aria-label={`Status do pedido #${o.number}`}
                      data-testid={`order-status-${o.number}`}
                    >
                      {!editableOrderStatuses.includes(o.status) && <option disabled>{o.status}</option>}
                      {editableOrderStatuses.map((status) => <option key={status}>{status}</option>)}
                    </select>
                  ) : (
                    <span className="lm-record-badge">{o.status}</span>
                  )}
                  {isLate && (
                    <span className="lm-record-badge warn" title="Pedido separado em um dia anterior">⚠ Separado de dia anterior</span>
                  )}
                  {o.whatsapp_shared_at ? (
                    <span
                      className="lm-record-badge ok"
                      title={`Compartilhado em ${formatDateShort(o.whatsapp_shared_at)} · ${o.whatsapp_share_count || 1} vez(es)`}
                      data-testid={`whatsapp-shared-${o.number}`}
                    >
                      <MessageCircle size={12} />WhatsApp compartilhado
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="lm-record-badge"
                      onClick={() => directShareOnWhatsApp(o)}
                      disabled={Boolean(sharingOrderId)}
                      aria-label={`Enviar pedido #${o.number} pelo WhatsApp`}
                      title="Enviar imagem do pedido pelo WhatsApp"
                      data-testid={`whatsapp-not-shared-${o.number}`}
                      style={{ minHeight: 32 }}
                    >
                      <MessageCircle size={12} />{sharingOrderId === o.id ? "Gerando imagem..." : "Enviar no WhatsApp"}
                    </button>
                  )}
                </div>
                {isExpanded && (
                  <div className="lm-record-items" data-testid={`order-products-${o.number}`}>
                    {(o.items || []).length > 0 ? (o.items || []).map((item, index) => (
                      <div key={`${item.product_id || item.name || "item"}-${index}`} className="lm-record-item" data-testid={`order-product-${o.number}-${index}`}>
                        <span>
                          {item.name || prodById[item.product_id]?.name || "Produto"}
                          <span className="sub"> · {item.size || "-"} · {item.qty} un</span>
                        </span>
                      </div>
                    )) : (
                      <div className="text-center text-xs text-neutral-500 py-2">Este pedido não possui produtos.</div>
                    )}
                  </div>
                )}
                <div className="lm-record-foot justify-end">
                  <div className="lm-record-actions">
                    <button className="lm-card-act" aria-label={`Editar pedido ${o.number}`} title="Editar" onClick={() => openEdit(o)} data-testid={`edit-order-${o.number}`}><Edit size={17} /></button>
                    {!["Entregue", "Retirado"].includes(o.status) && (
                      <button className="lm-card-act" aria-label={`Registrar entrega ou retirada do pedido ${o.number}`} onClick={() => startFulfillment(o)} title="Registrar entrega ou retirada" data-testid={`fulfill-order-${o.number}`}><Truck size={17} /></button>
                    )}
                    <button className="lm-card-act" aria-label={`Imprimir pedido ${o.number}`} title="Imprimir" onClick={() => doPrint(o, "a4")} disabled={Boolean(loadingPrintOrderId)} data-testid={`print-a4-${o.number}`}><Printer size={17} /></button>
                    <button className="lm-card-act danger" aria-label={`Excluir pedido ${o.number}`} title="Excluir" onClick={() => remove(o.id)}><Trash2 size={17} /></button>
                  </div>
                </div>
              </article>
            );
          })}
          {!ordersLoaded && shownOrders.length === 0 && [0, 1, 2].map((item) => (
            <div key={`skeleton-${item}`} className="lm-skeleton" style={{ height: 132 }} aria-hidden="true" />
          ))}
          {ordersLoaded && shownOrders.length === 0 && (
            <div className="lm-cards-empty">Nenhum pedido encontrado com esses filtros.</div>
          )}
        </div>
      )}

      {!isTrocas && !isMobile && (
      <div className="lm-table-wrap overflow-x-auto">
        <table className="w-full text-sm table-mono">
          <thead className="bg-neutral-100 text-[11px]">
            <tr>
              {!isTrocas && <th className="p-2"><input
                type="checkbox"
                aria-label="Selecionar todos os pedidos exibidos"
                checked={allVisibleSelected}
                onChange={() => setSelectedOrderIds((current) => (
                  allVisibleSelected
                    ? current.filter((id) => !shownOrders.some((order) => order.id === id))
                    : [...new Set([...current, ...shownOrders.map((order) => order.id)])]
                ))}
                data-testid="select-all-visible-orders"
              /></th>}
              <th>#</th><th>Data</th><th>Tipo</th><th>Cliente</th><th>Vendedor</th><th className="lm-num">Itens</th><th className="lm-num">Total</th><th>Pgto</th><th>Status</th><th>WhatsApp</th><th className="lm-actions-cell">Ações</th>
            </tr>
          </thead>
          <tbody>
            {shownOrders.map(o => (
              <React.Fragment key={o.id}>
              <tr className={`border-t hover:bg-neutral-50 ${o.status === "Separado" && separatedDateValue(o) < today ? "bg-amber-50" : ""}`}>
                {!isTrocas && <td className="p-2"><input
                  type="checkbox"
                  checked={selectedOrderIds.includes(o.id)}
                  onChange={() => setSelectedOrderIds((current) => current.includes(o.id)
                    ? current.filter((id) => id !== o.id)
                    : [...current, o.id])}
                  aria-label={`Selecionar pedido ${o.number}`}
                  data-testid={`select-order-${o.number}`}
                /></td>}
                <td className="p-2 font-bold">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-neutral-200"
                      onClick={() => setExpandedOrderIds((current) => (
                        current.includes(o.id)
                          ? current.filter((id) => id !== o.id)
                          : [...current, o.id]
                      ))}
                      aria-expanded={expandedOrderIds.includes(o.id)}
                      aria-label={`${expandedOrderIds.includes(o.id) ? "Ocultar" : "Mostrar"} produtos do pedido ${o.number}`}
                      title={`${expandedOrderIds.includes(o.id) ? "Ocultar" : "Mostrar"} produtos do pedido`}
                      data-testid={`toggle-order-products-${o.number}`}
                    >
                      <ChevronDown
                        size={14}
                        className={`transition-transform ${expandedOrderIds.includes(o.id) ? "rotate-180" : ""}`}
                      />
                    </button>
                    <span>{o.number}</span>
                  </div>
                </td>
                <td>{formatDateShort(o.created_at)}
                  {(o.expected_date || DELIVERY_TYPE_LABELS[o.delivery_type]) && (
                    <span className="block text-[10px] text-neutral-500">
                      {DELIVERY_TYPE_LABELS[o.delivery_type] || ""}{o.expected_date ? `${DELIVERY_TYPE_LABELS[o.delivery_type] ? " · " : ""}prev. ${formatDateShort(o.expected_date)}` : ""}{uberDetailsText(o) ? ` · ${uberDetailsText(o)}` : ""}
                    </span>
                  )}
                </td>
                <td>{o.type}</td>
                <td>{o.customer_name || <span className="text-neutral-400">—</span>}</td>
                <td>{o.vendor_name || <span className="text-neutral-400">—</span>}</td>
                <td className="lm-num">{(o.items||[]).length}</td>
                <td className="lm-num">{formatBRL(o.total||0)}</td>
                <td>{o.payment}
                  {o.payment === "Prazo" && o.payment_due_date && (
                    <span className="block text-[10px] text-neutral-500">vence {formatDateShort(o.payment_due_date)}</span>
                  )}
                </td>
                <td>
                  {canChangeOrderStatus ? (
                    <select
                      className="max-w-[110px] text-[10px] px-1 py-0.5 bg-neutral-200"
                      value={o.status}
                      onChange={(event) => changeOrderStatus(o, event.target.value)}
                      aria-label={`Status do pedido #${o.number}`}
                      data-testid={`order-status-${o.number}`}
                    >
                      {!editableOrderStatuses.includes(o.status) && <option disabled>{o.status}</option>}
                      {editableOrderStatuses.map((status) => <option key={status}>{status}</option>)}
                    </select>
                  ) : (
                    <span className="text-[10px] px-2 py-0.5 bg-neutral-200">{o.status}</span>
                  )}
                  {o.status === "Separado" && separatedDateValue(o) < today && (
                    <span className="mt-1 block rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950" title="Pedido separado em um dia anterior">
                      ⚠ Separado de dia anterior
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap">
                  {o.whatsapp_shared_at ? (
                    <span
                      className="inline-flex items-center gap-1 rounded bg-green-100 px-2 py-1 text-[10px] font-semibold text-green-800"
                      title={`Compartilhado em ${formatDateShort(o.whatsapp_shared_at)} · ${o.whatsapp_share_count || 1} vez(es)`}
                      data-testid={`whatsapp-shared-${o.number}`}
                    >
                      <MessageCircle size={12} />Já compartilhado
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="text-[10px] text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-[#4B5320] disabled:opacity-50"
                      onClick={() => directShareOnWhatsApp(o)}
                      disabled={Boolean(sharingOrderId)}
                      aria-label={`Enviar pedido #${o.number} pelo WhatsApp`}
                      title="Enviar imagem do pedido pelo WhatsApp"
                      data-testid={`whatsapp-not-shared-${o.number}`}
                    >
                      {sharingOrderId === o.id ? "Gerando imagem..." : "Não compartilhado"}
                    </button>
                  )}
                </td>
                <td className="lm-actions-cell"><div className="flex gap-0.5 flex-nowrap">
                  <button className="lm-icon-btn" aria-label={`Editar pedido ${o.number}`} title="Editar" onClick={()=>openEdit(o)} data-testid={`edit-order-${o.number}`}><Edit size={15}/></button>
                  {!["Entregue", "Retirado"].includes(o.status) && (
                    <button className="lm-icon-btn" aria-label={`Registrar entrega ou retirada do pedido ${o.number}`} onClick={()=>startFulfillment(o)} title="Registrar entrega ou retirada" data-testid={`fulfill-order-${o.number}`}><Truck size={15}/></button>
                  )}
                  <button className="lm-icon-btn" aria-label={`Imprimir pedido ${o.number}`} title="Imprimir" onClick={()=>doPrint(o,"a4")} disabled={Boolean(loadingPrintOrderId)} data-testid={`print-a4-${o.number}`}><Printer size={15}/></button>
                  <button className="lm-icon-btn danger" aria-label={`Excluir pedido ${o.number}`} title="Excluir" onClick={()=>remove(o.id)}><Trash2 size={15}/></button>
                </div></td>
              </tr>
              {expandedOrderIds.includes(o.id) && (
                <tr className="border-t bg-neutral-50" data-testid={`order-products-${o.number}`}>
                  <td colSpan={12} className="p-0">
                    <div className="mx-3 my-2 rounded border border-neutral-200 bg-white">
                      <div className="grid grid-cols-[minmax(220px,1fr)_100px_80px_110px_110px] gap-3 border-b bg-neutral-100 px-3 py-2 text-[10px] font-bold uppercase text-neutral-600">
                        <span>Produto</span>
                        <span>Tamanho</span>
                        <span className="text-right">Qtd.</span>
                        <span className="text-right">Unitário</span>
                        <span className="text-right">Subtotal</span>
                      </div>
                      {(o.items || []).length > 0 ? (o.items || []).map((item, index) => (
                        <div
                          key={`${item.product_id || item.name || "item"}-${index}`}
                          className="grid grid-cols-[minmax(220px,1fr)_100px_80px_110px_110px] gap-3 px-3 py-2 text-xs even:bg-neutral-50"
                          data-testid={`order-product-${o.number}-${index}`}
                        >
                          <span className="font-medium">{item.name || prodById[item.product_id]?.name || "Produto"}</span>
                          <span>{item.size || "-"}</span>
                          <span className="text-right">{item.qty}</span>
                          <span className="text-right">{formatBRL(Number(item.unit_price || 0))}</span>
                          <span className="text-right font-semibold">{formatBRL(Number(item.subtotal ?? Number(item.qty || 0) * Number(item.unit_price || 0)))}</span>
                        </div>
                      )) : (
                        <div className="px-3 py-3 text-center text-xs text-neutral-500">
                          Este pedido não possui produtos.
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              </React.Fragment>
            ))}
            {shownOrders.length===0 && (<tr><td colSpan={isTrocas ? 10 : 12} className="p-6 text-center text-neutral-500 text-xs">Nenhum pedido encontrado com esses filtros.</td></tr>)}
          </tbody>
        </table>
      </div>
      )}

      {shareTarget && (
        <div
          aria-hidden="true"
          style={{
            position: "fixed", left: -10000, top: 0, width: 794,
            pointerEvents: "none", zIndex: -1, background: "#ffffff",
          }}
        >
          <PrintOrderA4
            order={shareTarget.order}
            settings={settings}
            customer={cust(shareTarget.order.customer_id)}
            vendor={shareTarget.vendor}
            captureRef={shareTargetRef}
          />
        </div>
      )}

      {printRoot && createPortal(
        <div>
        {batchPrinting.map(({ order, vendor, customer }) => (
          <PrintOrderA4 key={order.id} order={order} settings={settings} customer={customer} vendor={vendor} />
        ))}
        {printing && printMode==="a4" && <PrintOrderA4 order={printing} settings={settings} customer={cust(printing.customer_id)} vendor={printingVendor}/>}
        {printing && printMode==="80" && <PrintOrder80mm order={printing} settings={settings}/>}
        </div>,
        printRoot,
      )}

      <Dialog open={!!printing} onOpenChange={(o) => { if (!o) { setPrinting(null); setPrintingVendor(null); } }}>
        <DialogContent className="max-w-[900px] w-[95vw] max-h-[92vh] overflow-y-auto no-print" data-testid="print-preview">
          <DialogHeader><DialogTitle className="font-head">Pré-visualização · Pedido #{printing?.number}</DialogTitle></DialogHeader>
          <div className="flex flex-wrap gap-2">
            <div className="lm-seg">
              <button className={printMode==="a4" ? "on" : ""} onClick={() => setPrintMode("a4")} data-testid="preview-mode-a4">A4</button>
              <button className={printMode==="80" ? "on" : ""} onClick={() => setPrintMode("80")} data-testid="preview-mode-80">Térmica 80mm</button>
            </div>
            <button className="lm-btn lm-btn-olive" onClick={() => runPrint(false)} data-testid="preview-print"><Printer size={15}/>Imprimir</button>
            <button className="lm-btn lm-btn-gold" onClick={() => runPrint(true)} data-testid="preview-pdf"><FileText size={15}/>Salvar PDF</button>
            {printMode === "a4" && <>
              <button
                className={`lm-btn ${printing?.whatsapp_shared_at ? "bg-green-700 text-white hover:bg-green-800" : "lm-btn-outline"}`}
                onClick={shareOrderOnWhatsApp}
                disabled={sharingJpeg}
                data-testid="preview-whatsapp"
                title={printing?.whatsapp_shared_at ? "Já compartilhado anteriormente; clique para reenviar" : "Compartilhar imagem do pedido pelo WhatsApp"}
              >
                <MessageCircle size={15}/>{sharingJpeg ? "Preparando imagem..." : printing?.whatsapp_shared_at ? "Já compartilhado · reenviar" : "Enviar imagem pelo WhatsApp"}
              </button>
              <button className="lm-btn lm-btn-outline" onClick={saveJpeg} disabled={savingJpeg} data-testid="preview-jpeg"><Download size={15}/>{savingJpeg ? "Gerando JPEG..." : "Salvar JPEG A4"}</button>
            </>}
            <button className="lm-btn lm-btn-outline" onClick={openLabelsPreview} data-testid="preview-labels-a5"><Printer size={15}/>Identificações A5</button>
            <button className="lm-btn lm-btn-outline" onClick={openPackageCardPreview} data-testid="preview-package-card"><Printer size={15}/>Cartão do pacote</button>
            {printing?.whatsapp_shared_at && <span className="text-xs text-green-800 self-center" data-testid="whatsapp-shared-status">
              Compartilhado em {formatDateShort(printing.whatsapp_shared_at)} · {printing.whatsapp_share_count || 1} vez(es)
            </span>}
          </div>
          <div className="bg-neutral-300 p-4 rounded flex justify-center overflow-x-auto">
            <div className="shadow-lg">
              {printing && printMode==="a4" && <PrintOrderA4 order={printing} settings={settings} customer={cust(printing.customer_id)} vendor={printingVendor} captureRef={jpegTargetRef}/>}
              {printing && printMode==="80" && <PrintOrder80mm order={printing} settings={settings}/>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(labelsPreview)} onOpenChange={(o) => { if (!o) setLabelsPreview(null); }}>
        <DialogContent className="max-w-[640px] w-[95vw] max-h-[92vh] overflow-y-auto no-print" data-testid="labels-preview">
          <DialogHeader><DialogTitle className="font-head">Identificações A5 · Pedido #{labelsPreview?.order.number}</DialogTitle></DialogHeader>
          <p className="text-sm text-neutral-600">
            Uma identificação por pessoa, duas por folha A5, para colocar dentro do material de cada um.
            Confira e ajuste nome e itens antes de imprimir — nada é salvo no pedido.
          </p>
          <div className="space-y-3">
            {(labelsPreview?.labels || []).map((label, index) => (
              <div key={index} className="rounded border p-3 space-y-2">
                <div className="flex gap-2">
                  <input className="input flex-1 font-semibold" value={label.name} placeholder="Nome da pessoa"
                    onChange={(e) => updateLabel(index, { name: e.target.value })}
                    data-testid={`label-name-${index}`} />
                  <button type="button" className="lm-btn lm-btn-outline" aria-label={`Remover ${label.name || "pessoa"}`}
                    onClick={() => setLabelsPreview((current) => current ? { ...current, labels: current.labels.filter((_, i) => i !== index) } : current)}
                    data-testid={`label-remove-${index}`}><Trash2 size={15}/></button>
                </div>
                <textarea className="input" rows={Math.max(2, label.itemsText.split("\n").length)} value={label.itemsText}
                  placeholder={"Um item por linha, ex.:\n2x Fardas completas XG"}
                  onChange={(e) => updateLabel(index, { itemsText: e.target.value })}
                  data-testid={`label-items-${index}`} />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <button type="button" className="lm-btn lm-btn-outline"
              onClick={() => setLabelsPreview((current) => current ? { ...current, labels: [...current.labels, { name: "", itemsText: "" }] } : current)}
              data-testid="label-add"><Plus size={15}/>Adicionar pessoa</button>
            <div className="flex gap-2">
              <button type="button" className="lm-btn lm-btn-outline" onClick={() => setLabelsPreview(null)}>Cancelar</button>
              <button type="button" className="lm-btn lm-btn-olive" onClick={printLabels} data-testid="labels-print">
                <Printer size={15}/>Imprimir identificações
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(packageCardPreview)} onOpenChange={(o) => { if (!o) setPackageCardPreview(null); }}>
        <DialogContent className="max-w-[560px] w-[95vw] max-h-[92vh] overflow-y-auto overflow-x-hidden no-print" data-testid="package-card-preview">
          <DialogHeader><DialogTitle className="font-head">Cartão do pacote · Pedido #{packageCardPreview?.order.number}</DialogTitle></DialogHeader>
          <p className="text-sm text-neutral-600">
            Cartão para colar fora da caixa, dois por folha A5, só com remetente, destinatário,
            pedido e nota fiscal — sem itens e sem valores. Confira e ajuste antes de imprimir;
            nada é salvo no pedido.
          </p>
          <div className="space-y-3">
            <label className="block">
              <div className="text-[11px] font-mono text-neutral-500">Quantos cartões? (um por caixa/volume)</div>
              <div className="flex items-center gap-2">
                <button type="button" className="lm-btn lm-btn-outline lm-qty-btn" aria-label="Diminuir quantidade de cartões"
                  onClick={() => setPackageCardQuantity((Number(packageCardPreview?.quantity) || 1) - 1)}
                  data-testid="package-card-qty-minus">−</button>
                <input type="number" min="1" max={PACKAGE_CARD_MAX} className="input lm-qty-input text-lg font-bold"
                  value={packageCardPreview?.quantity ?? 1}
                  onChange={(e) => updatePackageCard({ quantity: e.target.value })}
                  onBlur={(e) => setPackageCardQuantity(e.target.value)}
                  data-testid="package-card-qty" />
                <button type="button" className="lm-btn lm-btn-outline lm-qty-btn" aria-label="Aumentar quantidade de cartões"
                  onClick={() => setPackageCardQuantity((Number(packageCardPreview?.quantity) || 1) + 1)}
                  data-testid="package-card-qty-plus">+</button>
                <span className="text-sm text-neutral-600">
                  {normalizePackageCardQty(packageCardPreview?.quantity) > 1
                    ? `Cartões numerados VOLUME 1 DE ${normalizePackageCardQty(packageCardPreview?.quantity)} em diante.`
                    : "Uma caixa só."}
                </span>
              </div>
            </label>
            <label className="block">
              <div className="text-[11px] font-mono text-neutral-500">Destinatário</div>
              <input className="input font-semibold" value={packageCardPreview?.recipient || ""}
                onChange={(e) => updatePackageCard({ recipient: e.target.value })}
                data-testid="package-card-recipient" />
            </label>
            <label className="block">
              <div className="text-[11px] font-mono text-neutral-500">Endereço (em branco sai linha para preencher à mão)</div>
              <textarea className="input" rows={2} value={packageCardPreview?.address || ""}
                onChange={(e) => updatePackageCard({ address: e.target.value })}
                data-testid="package-card-address" />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <div className="text-[11px] font-mono text-neutral-500">Telefone</div>
                <input className="input" value={packageCardPreview?.phone || ""}
                  onChange={(e) => updatePackageCard({ phone: e.target.value })}
                  data-testid="package-card-phone" />
              </label>
              <label className="block">
                <div className="text-[11px] font-mono text-neutral-500">Nota fiscal nº (em branco sai linha)</div>
                <input className="input" value={packageCardPreview?.invoiceNumber || ""}
                  onChange={(e) => updatePackageCard({ invoiceNumber: e.target.value })}
                  data-testid="package-card-invoice" />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="h-5 w-5" checked={Boolean(packageCardPreview?.includeItems)}
                onChange={(e) => updatePackageCard({ includeItems: e.target.checked })}
                data-testid="package-card-include-items" />
              Imprimir também o cartão de itens de cada caixa
            </label>
            {packageCardPreview?.includeItems && (
              <div className="space-y-3">
                <p className="text-sm text-neutral-600">
                  Selecione o que vai em cada caixa. O cartão de itens sai na mesma folha A5 do
                  cartão do pacote, com o mesmo VOLUME, para bater caixa externa x itens.
                </p>
                {(packageCardPreview.boxes || []).map((box, boxIndex) => (
                  <div key={boxIndex} className="rounded border p-3 space-y-2" data-testid={`package-box-${boxIndex}`}>
                    <div className="font-head text-sm">
                      Caixa {boxIndex + 1} de {normalizePackageCardQty(packageCardPreview.quantity)}
                    </div>
                    {(packageCardPreview.itemOptions || []).map((option) => {
                      const allocated = (packageCardPreview.boxes || []).reduce(
                        (sum, other) => sum + (Number(other.items[option.id]) || 0), 0,
                      );
                      return (
                        <div key={option.id} className="lm-box-item-row">
                          <div className="lm-box-item-text">
                            <div className="text-sm font-semibold leading-snug">
                              {option.description}{option.size ? ` · ${option.size}` : ""}
                            </div>
                            <div className={`text-xs ${allocated > option.totalQty ? "text-red-700 font-bold" : "text-neutral-500"}`}>
                              {allocated} de {option.totalQty} nas caixas{option.source === "observações" ? " · das observações" : ""}
                            </div>
                          </div>
                          <button type="button" className="lm-btn lm-btn-outline lm-qty-btn" aria-label={`Diminuir ${option.description} na caixa ${boxIndex + 1}`}
                            onClick={() => setBoxItemQty(boxIndex, option, (Number(box.items[option.id]) || 0) - 1)}>−</button>
                          <input type="number" min="0" max={option.totalQty} className="input lm-qty-input font-bold"
                            value={Number(box.items[option.id]) || 0}
                            onChange={(e) => setBoxItemQty(boxIndex, option, e.target.value)}
                            data-testid={`package-box-${boxIndex}-item-${option.id}`} />
                          <button type="button" className="lm-btn lm-btn-outline lm-qty-btn" aria-label={`Aumentar ${option.description} na caixa ${boxIndex + 1}`}
                            onClick={() => setBoxItemQty(boxIndex, option, (Number(box.items[option.id]) || 0) + 1)}>+</button>
                        </div>
                      );
                    })}
                    {!(packageCardPreview.itemOptions || []).length && (
                      <div className="text-sm text-neutral-500">Este pedido não tem itens para selecionar.</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="lm-btn lm-btn-outline" onClick={() => setPackageCardPreview(null)}>Cancelar</button>
            <button type="button" className="lm-btn lm-btn-olive" onClick={printPackageCards} data-testid="package-card-print">
              <Printer size={15}/>Imprimir cartão do pacote
            </button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(pendingWhatsAppConfirmation)}
        onOpenChange={(isOpen) => !isOpen && setPendingWhatsAppConfirmation(null)}
      >
        <DialogContent className="max-w-md" data-testid="whatsapp-send-confirmation">
          <DialogHeader>
            <DialogTitle className="font-head">Confirmar envio pelo WhatsApp</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-neutral-700">
            O navegador não consegue confirmar se a mensagem foi enviada. Você enviou o pedido
            #{pendingWhatsAppConfirmation?.number} pelo WhatsApp?
          </p>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              className="lm-btn lm-btn-outline"
              onClick={() => resolveWhatsAppShareConfirmation(false)}
              data-testid="whatsapp-send-no"
            >
              Não enviei
            </button>
            <button
              type="button"
              className="lm-btn lm-btn-olive"
              onClick={() => resolveWhatsAppShareConfirmation(true)}
              data-testid="whatsapp-send-yes"
            >
              Sim, enviei
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Editor Sheet */}
      <Sheet open={open} onOpenChange={handleSheetOpenChange}>
        <SheetContent
          className="w-full md:max-w-4xl overflow-y-auto"
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.target instanceof HTMLSelectElement) {
              const field = event.target;
              window.setTimeout(() => focusNextField(field), 0);
            }
          }}
        >
          <SheetHeader><SheetTitle className="lokal-stencil">{editing?.id?`Pedido #${editing.number}`:"Novo Pedido"}</SheetTitle></SheetHeader>
          {editing && (
            <div className="space-y-3 mt-4">
              <label className="block"><div className="text-[11px] font-mono text-neutral-500">Cliente *</div>
                <CustomerSearchSelect
                  customers={customers}
                  value={editing.customer_id || ""}
                  onChange={(customerId) => {
                    const customer = customers.find((item) => item.id === customerId);
                    const previousCustomer = customers.find((item) => item.id === editing.customer_id);
                    setEditing({
                      ...editing,
                      customer_id: customerId,
                      customer_name: customer?.name || "",
                      // Itens já lançados ganham o preço deste cliente,
                      // sem sobrescrever valor editado na mão.
                      items: repriceItemsForCustomer(editing.items, previousCustomer, customer, prodById),
                    });
                  }}
                  testid="order-customer-search"
                />
                {!editing.customer_id && <input className="input mt-2" placeholder="Nome livre (sem cadastro)" value={editing.customer_name} onChange={e=>setEditing({...editing, customer_name:e.target.value})}/>}
              </label>

              {/* Items */}
              <div data-add-row-section="order-items">
                <div className="flex items-center justify-between">
                  <div className="font-head text-sm">Itens{editing.type === "VENDA" ? " *" : ""}</div>
                  <button type="button" className="text-xs underline" onClick={addItem} title="Atalho: Ctrl + Mais (+)" data-testid="add-order-item">
                    + Produto <span className="ml-1 text-[10px] text-neutral-500">Ctrl + Mais (+)</span>
                  </button>
                </div>
                {editing.items.map((it, i)=>(
                  <div key={i} className="grid grid-cols-4 sm:grid-cols-[repeat(15,minmax(0,1fr))] gap-2 mt-2 items-end">
                    <ProductSearchSelect
                      products={products}
                      value={it.product_id}
                      onChange={(productId) => {
                        const product = prodById[productId];
                        const customer = customers.find((item) => item.id === editing.customer_id);
                        setItem(i, { product_id: productId, name: product?.name || "", sku: product?.sku || "", size: "", unit_price: resolveOrderItemPrice(customer, product).price, commission_value: product?.commission ?? 1 });
                      }}
                      placeholder="Buscar produto por nome ou SKU..."
                      className="col-span-4 sm:col-span-5"
                      testid={`order-product-${i}`}
                    />
                    <select className="input col-span-2 sm:col-span-2" value={it.size||""} onChange={e=>setItem(i,{size:e.target.value})} onKeyDown={e=>{ if (e.key === "Enter") { e.preventDefault(); if (!isMobile && e.currentTarget.value) document.querySelector(`[data-testid="item-qty-${i}"]`)?.select(); } }} data-testid={`item-size-${i}`} aria-label={`Tamanho do item ${i + 1}`}>
                      <option value="">Tam</option>
                      {(prodById[it.product_id]?.sizes||[]).map(s=><option key={s.size} value={s.size}>{s.size} ({s.stock})</option>)}
                    </select>
                    <label className="col-span-2 sm:col-span-2 min-w-0">
                      <span className="block text-[10px] leading-tight text-neutral-600 mb-1">Quantidade</span>
                      <input className="input" type="number" min="1" step="1" inputMode="numeric" value={it.qty ?? ""} onChange={e=>setItem(i,{qty:e.target.value})} aria-label={`Quantidade do item ${i + 1}`} data-testid={`item-qty-${i}`}/>
                    </label>
                    <label className="col-span-2 sm:col-span-2 min-w-0">
                      <span className="block text-[10px] leading-tight text-neutral-600 mb-1">Valor unitário (R$)</span>
                      <input className="input" type="number" min="0" step="0.01" inputMode="decimal" value={it.unit_price} onChange={e=>setItem(i,{unit_price:Number(e.target.value)})} aria-label={`Valor unitário do item ${i + 1} em reais`} data-testid={`item-price-${i}`}/>
                    </label>
                    <div className="col-span-2 sm:col-span-2 text-xs text-right" aria-label={`Subtotal do item ${i + 1}`}>Subtotal: {formatBRL(it.qty*it.unit_price)}</div>
                    {(() => {
                      const customer = customers.find((item) => item.id === editing.customer_id);
                      const specific = customerSpecificPrice(customer, it.product_id);
                      return specific !== null && Number(it.unit_price) === specific ? (
                        <div className="col-span-4 sm:col-span-15 text-[11px] font-semibold text-[#4B5320]" data-testid={`item-customer-price-hint-${i}`}>
                          Preço específico deste cliente (padrão do produto: {formatBRL(prodById[it.product_id]?.price || 0)})
                        </div>
                      ) : null;
                    })()}
                    <button type="button" className="col-span-1 sm:col-span-1 text-neutral-700" onClick={()=>duplicateItem(i)} aria-label={`Duplicar item ${i + 1}`} title="Duplicar linha (outro tamanho ou +1 na mesma linha)" data-testid={`duplicate-order-item-${i}`}><Copy size={14}/></button>
                    {it.product_id && (prodById[it.product_id]?.sizes || []).length > 1 && (
                      <button type="button" className="col-span-2 sm:col-span-1 inline-flex items-center gap-1 text-xs font-semibold text-[#4B5320] underline" onClick={()=>toggleGrade(i, it)} aria-expanded={gradeDraft?.lineIndex === i} title="Lançar quantidades por tamanho (grade)" data-testid={`grade-order-item-${i}`}><LayoutGrid size={14}/>Grade</button>
                    )}
                    <button type="button" className="col-span-1 sm:col-span-1 text-red-700" onClick={()=>setEditing(current=>({...current, items:current.items.filter((_,x)=>x!==i)}))} aria-label={`Remover item ${i + 1}`} title="Remover este produto" data-testid={`remove-order-item-${i}`}><Trash2 size={14}/></button>
                      {(() => {
                        const info = dismantlingInfo(it, i);
                        if (!info) return null;
                        const canCoverShortage = info.dismantlableQuantity >= info.shortage;
                        return (
                          <div className={`col-span-4 sm:col-span-15 border p-2 text-xs ${canCoverShortage ? "border-amber-300 bg-amber-50 text-amber-900" : "border-red-300 bg-red-50 text-red-900"}`} role="status" data-testid={`dismantling-warning-${i}`}>
                            Estoque insuficiente: faltam {info.shortage} unidade(s) de {it.name} tamanho {it.size}.
                            {info.parentProducts.length > 0
                              ? ` Será necessário desmontar ${info.shortage} unidade(s) de ${info.parentProducts.map((parent) => `${parent.name} (${parent.stock} disponível(is))`).join(", ")}.`
                              : " Não há produtos vinculados disponíveis para desmontagem nesse tamanho."}
                            {!canCoverShortage && info.parentProducts.length > 0 && ` A desmontagem disponível cobre apenas ${info.dismantlableQuantity} unidade(s).`}
                            {" "}A desmontagem será feita ao concluir a entrega ou retirada.
                          </div>
                        );
                      })()}
                    {gradeDraft?.lineIndex === i && gradeDraft?.productId === it.product_id && (
                      <div className="col-span-4 sm:col-span-15 rounded border border-[#4B5320]/40 bg-[#4B5320]/5 p-3" data-testid={`size-grade-${i}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-sm font-semibold">Grade · {prodById[it.product_id]?.name}</div>
                          <div className="text-[11px] text-neutral-600">Quantidade por tamanho (estoque entre parênteses). 0 ou vazio não lança.</div>
                        </div>
                        <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                          {(prodById[it.product_id]?.sizes || []).map((sizeInfo, sizeIndex) => (
                            <label key={sizeInfo.size} className="min-w-0">
                              <span className="block text-[11px] font-semibold">{sizeInfo.size} <span className="font-normal text-neutral-500">({sizeInfo.stock})</span></span>
                              <input
                                className="input lm-grade-qty mt-1 text-center text-base font-semibold"
                                style={{ color: "#111111", backgroundColor: "#FFFFFF", paddingLeft: 4, paddingRight: 4 }}
                                type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off"
                                value={gradeDraft.quantities[sizeInfo.size] ?? ""}
                                placeholder="0"
                                aria-label={`Quantidade tamanho ${sizeInfo.size}`}
                                data-testid={`grade-qty-${it.product_id}-${sizeIndex}`}
                                onChange={(event) => setGradeDraft((current) => current && ({
                                  ...current,
                                  quantities: { ...current.quantities, [sizeInfo.size]: event.target.value.replace(/\D/g, "") },
                                }))}
                                onKeyDown={(event) => {
                                  if (event.key !== "Enter") return;
                                  event.preventDefault();
                                  const next = document.querySelector(`[data-testid="grade-qty-${it.product_id}-${sizeIndex + 1}"]`);
                                  if (next) next.select(); else applyGrade();
                                }}
                              />
                            </label>
                          ))}
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-neutral-700">
                            Total na grade: {Object.values(gradeDraft.quantities).reduce((sum, qty) => sum + (Number(qty) || 0), 0)} peça(s)
                          </div>
                          <div className="flex gap-2">
                            <button type="button" className="lm-btn lm-btn-outline" onClick={() => setGradeDraft(null)} data-testid="grade-cancel">Cancelar</button>
                            <button type="button" className="lm-btn lm-btn-olive" onClick={applyGrade} data-testid="grade-apply">Aplicar grade</button>
                          </div>
                        </div>
                      </div>
                    )}
                    </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label><div className="text-[11px] font-mono text-neutral-500">Pagamento</div>
                  <select className="input" value={editing.payment} onChange={e=>setEditing({...editing, payment:e.target.value})}>
                    <option>PIX</option><option>Dinheiro</option><option>Cartão</option><option>Prazo</option>
                  </select></label>
                <label><div className="text-[11px] font-mono text-neutral-500">Desconto (R$)</div>
                  <input type="number" step="0.01" min="0" className="input" value={editing.discount} onChange={e=>setEditing({...editing, discount:Number(e.target.value)})} data-testid="order-discount" aria-invalid={orderTotals(editing.items, editing.discount).discountExceedsSubtotal}/>
                </label>
              </div>
              {orderTotals(editing.items, editing.discount).discountExceedsSubtotal && (
                <p className="text-xs text-red-700" role="alert">O desconto não pode ser maior que o subtotal ({formatBRL(orderTotals(editing.items, editing.discount).subtotal)}).</p>
              )}
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <label><div className="text-[11px] font-mono text-neutral-500">Tipo de entrega</div>
                  <select className="input" value={editing.delivery_type || ""} onChange={e=>setEditing({...editing, delivery_type:e.target.value, uber_pickup_at: e.target.value === "UBER" && !editing.uber_pickup_at ? nowLocalInput() : editing.uber_pickup_at})} data-testid="order-delivery-type">
                    <option value="">A definir</option>
                    <option value="ENTREGA">Entrega com veículo</option>
                    <option value="RETIRADA">Retirada pelo cliente</option>
                    <option value="CORREIO">Correio/transportadora</option>
                    <option value="A_PE">A pé</option>
                    <option value="UBER">Uber</option>
                  </select></label>
                <label><div className="text-[11px] font-mono text-neutral-500">Data prevista</div>
                  <input type="date" className="input" value={editing.expected_date || ""} onChange={e=>setEditing({...editing, expected_date:e.target.value})} data-testid="order-expected-date"/></label>
                <label className="col-span-2 md:col-span-1"><div className="text-sm font-semibold text-neutral-700">Nota fiscal nº (opcional)</div>
                  <input className="input lm-invoice-input" maxLength={44} placeholder="Ex.: 123456" autoComplete="off" value={editing.invoice_number || ""} onChange={e=>setEditing({...editing, invoice_number:e.target.value})} data-testid="order-invoice-number"/></label>
                {editing.payment === "Prazo" && (
                  <label><div className="text-[11px] font-mono text-neutral-500">Vencimento (prazo)</div>
                    <input type="date" className="input" value={editing.payment_due_date || ""} onChange={e=>setEditing({...editing, payment_due_date:e.target.value})} data-testid="order-payment-due-date"/></label>
                )}
              </div>
              {editing.delivery_type === "UBER" && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <label><div className="text-[11px] font-mono text-neutral-500">Placa do Uber</div>
                    <input className="input uppercase" maxLength={20} placeholder="ABC1D23" value={editing.uber_plate || ""} onChange={e=>setEditing({...editing, uber_plate:e.target.value.toUpperCase()})} data-testid="order-uber-plate"/></label>
                  <label><div className="text-[11px] font-mono text-neutral-500">Modelo do carro</div>
                    <input className="input" maxLength={80} placeholder="Ex.: Onix branco" value={editing.uber_car_model || ""} onChange={e=>setEditing({...editing, uber_car_model:e.target.value})} data-testid="order-uber-car-model"/></label>
                  <label><div className="text-[11px] font-mono text-neutral-500">Horário da retirada</div>
                    <input type="datetime-local" className="input" value={editing.uber_pickup_at ? String(editing.uber_pickup_at).slice(0,16) : ""} onChange={e=>setEditing({...editing, uber_pickup_at:e.target.value})} data-testid="order-uber-pickup-at"/></label>
                </div>
              )}
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <label><div className="text-[11px] font-mono text-neutral-500">Tipo</div>
                  <select className="input" value={editing.type} onChange={e=>setEditing({...editing, type:e.target.value})}>
                    <option>VENDA</option><option>TROCA</option><option>DEVOLUCAO</option><option>ORCAMENTO</option>
                  </select></label>
                <label><div className="text-[11px] font-mono text-neutral-500">Status</div>
                  <select className="input" value={editing.status} disabled={!isAdmin && ["Entregue", "Retirado"].includes(editing.status)} onChange={e=>setEditing({...editing, status:e.target.value})}>
                    {editableOrderStatuses.map((status) => <option key={status}>{status}</option>)}
                    {["Entregue", "Retirado"].includes(editing.status) && <option>{editing.status}</option>}
                    {!editableOrderStatuses.includes(editing.status) && !["Entregue", "Retirado"].includes(editing.status) && <option disabled>{editing.status}</option>}
                  </select></label>
<label><div className="text-[11px] font-mono text-neutral-500">Vendedor</div>
                <select className="input" value={editing.vendor_id||""} disabled={user?.role === "vendedor" && !!user.vendor_id} onChange={e=>{
                  const v = vendors.find(x=>x.id===e.target.value);
                  setEditing({...editing, vendor_id:e.target.value, vendor_name:v?.name||""});
                }} data-testid="order-vendor">
                  <option value="">— Usuário logado —</option>
                  {vendors.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              </label>
              </div>
              {!["Entregue", "Retirado"].includes(editing.status) && (
                <p className="text-xs text-neutral-600">
                  Anotado não altera o estoque. Separado compromete os itens; Entregue/Retirado mantém a baixa e registra devoluções. Cancelado estorna as movimentações de estoque.
                </p>
              )}

              {editing.type!=="VENDA" && editing.type!=="ORCAMENTO" && (
                <div className="border p-2 bg-amber-50">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!editing.avulsa} onChange={e=>setEditing({...editing, avulsa:e.target.checked})}/>
                    Troca/Devolução avulsa sem pedido de origem
                  </label>
                  {!editing.avulsa && (
                    <select className="input mt-2" value={editing.original_order_id||""} onChange={e=>setEditing({...editing, original_order_id:e.target.value})}>
                      <option value="">— Pedido de origem —</option>
                      {orders.filter(o=>o.type==="VENDA").map(o=><option key={o.id} value={o.id}>#{o.number} - {o.customer_name}</option>)}
                    </select>
                  )}
                </div>
              )}

              {/* Returns inside order */}
              <details className="border p-2">
                <summary className="cursor-pointer text-sm font-mono">+ Trocas/Devoluções durante este pedido</summary>
                <div className="mt-2" data-add-row-section="returned-items">
                  <div className="flex items-center justify-between">
                    <div className="text-xs">Itens Devolvidos (voltam ao estoque)</div>
                    <button type="button" className="text-xs underline" onClick={addReturnItem} title="Atalho: Ctrl + Mais (+) dentro dos itens devolvidos" data-testid="add-returned-item">+ Item</button>
                  </div>
                  {(editing.returned_items||[]).map((r,i)=>(
                    <div key={i} className="grid grid-cols-4 sm:grid-cols-12 gap-2 mt-1">
                      <ProductSearchSelect
                        products={products}
                        value={r.product_id}
                        onChange={(productId) => {
                          const product = prodById[productId];
                          const returnedItems = [...editing.returned_items];
                          returnedItems[i] = { ...returnedItems[i], product_id: productId, name: product?.name || "", size: "" };
                          setEditing({ ...editing, returned_items: returnedItems });
                        }}
                        placeholder="Buscar produto por nome ou SKU..."
                        className="col-span-4 sm:col-span-5"
                        testid={`returned-product-${i}`}
                      />
                      <select
                        className="input col-span-1 sm:col-span-2"
                        value={(prodById[r.product_id]?.sizes || []).some((size) => size.size === r.size) ? r.size : ""}
                        onChange={e=>{const ri=[...editing.returned_items]; ri[i] = { ...ri[i], size:e.target.value }; setEditing({...editing, returned_items:ri});}}
                        aria-label={`Tamanho do item devolvido ${i + 1}`}
                        data-testid={`returned-item-size-${i}`}
                      >
                        <option value="">Tam</option>
                        {(prodById[r.product_id]?.sizes || []).map((size) => (
                          <option key={size.size} value={size.size}>{size.size} ({size.stock})</option>
                        ))}
                      </select>
                      <input className="input col-span-1 sm:col-span-1" type="number" min="1" step="1" inputMode="numeric" aria-label={`Quantidade do item devolvido ${i + 1}`} data-testid={`returned-item-qty-${i}`} value={r.qty} onChange={e=>{const ri=[...editing.returned_items]; ri[i] = { ...ri[i], qty: e.target.value }; setEditing({...editing, returned_items:ri});}}/>
                      <input className="input col-span-2 sm:col-span-3" placeholder="Motivo (ex: tamanho errado)" value={r.reason||""} onChange={e=>{const ri=[...editing.returned_items]; ri[i].reason=e.target.value; setEditing({...editing, returned_items:ri});}}/>
                      <button type="button" className="col-span-1 text-red-700" onClick={()=>setEditing(current=>({...current, returned_items:current.returned_items.filter((_,x)=>x!==i)}))} aria-label={`Remover item devolvido ${i + 1}`} title="Remover este produto" data-testid={`remove-returned-item-${i}`}><Trash2 size={14}/></button>
                    </div>
                  ))}
                </div>
              </details>

              <label><div className="text-[11px] font-mono text-neutral-500">Observações</div>
                <textarea className="input" rows={2} value={editing.notes||""} onChange={e=>setEditing({...editing, notes:e.target.value})}/></label>

              {editing.log?.length>0 && (
                <div className="text-[11px] font-mono text-amber-800 bg-amber-50 p-2 border border-amber-200">
                  {editing.log.map((l,i)=><div key={i}>→ {l}</div>)}
                </div>
              )}

              {formError && (
                <p className="border border-red-300 bg-red-50 p-2 text-sm text-red-900" role="alert" data-testid="order-form-error">{formError}</p>
              )}
              <div className="sticky bottom-0 z-10 -mx-6 -mb-6 flex flex-wrap items-center justify-between gap-2 border-t bg-background/95 px-6 py-3 backdrop-blur">
                <div className="text-sm" aria-live="polite">
                  <div>Subtotal: {formatBRL(orderTotals(editing.items, editing.discount).subtotal)} · Desconto: {formatBRL(orderTotals(editing.items, editing.discount).discount)} · {orderTotals(editing.items, editing.discount).pieces} peça(s)</div>
                  <div className="font-head text-lg">Total: {formatBRL(orderTotals(editing.items, editing.discount).total)}</div>
                </div>
                <div className="flex gap-2">
                  {!editing.id && formIsDirty && (
                    <button type="button" className="lm-btn lm-btn-outline text-red-700" onClick={discardOrderDraft} data-testid="discard-order-draft">
                      Descartar rascunho
                    </button>
                  )}
                  {editing.id && (
                    <button className="lm-btn lm-btn-dark" onClick={()=>doPrint(editing,"a4")} data-testid="sheet-print"><Printer size={13}/>Imprimir / PDF</button>
                  )}
                  <button className="lokal-btn-primary" onClick={save} disabled={isPending("save-order")} data-testid="save-order">
                    {isPending("save-order") ? "SALVANDO..." : "SALVAR"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <Dialog open={!!fulfillment} onOpenChange={(isOpen) => !isOpen && closeFulfillment()}>
        <DialogContent
          ref={fulfillmentDialogRef}
          className={fulfillment?.step === "signature"
            ? "flex h-[100dvh] max-h-none w-screen max-w-none flex-col overflow-hidden rounded-none bg-background p-4 sm:p-6"
            : "max-w-xl max-h-[90vh] overflow-y-auto"}
          data-testid="order-fulfillment-dialog"
        >
          <DialogHeader>
            <DialogTitle className="font-head">
              {fulfillment?.step === "signature"
                ? `Assinatura do cliente · Pedido #${fulfillment?.order.number}`
                : `Conferir pedido #${fulfillment?.order.number}`}
            </DialogTitle>
          </DialogHeader>
          {fulfillment && (
            <div className={fulfillment.step === "signature" ? "flex min-h-0 flex-1 flex-col gap-3" : "space-y-4"}>
              {fulfillment.step === "review" ? (
                <>
                  <div className="rounded border p-3 space-y-2">
                    <div className="flex flex-wrap justify-between gap-2 text-sm">
                      <span><strong>Cliente:</strong> {fulfillment.order.customer_name || cust(fulfillment.order.customer_id)?.name || "—"}</span>
                      <span><strong>Tipo:</strong> {fulfillment.order.type}</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead><tr className="border-b text-left"><th className="py-2">Produto</th><th className="py-2">Tamanho</th><th className="py-2 text-right">Qtd.</th></tr></thead>
                        <tbody>
                          {(fulfillment.order.items || []).map((item, index) => (
                            <tr key={`${item.product_id || item.name}-${index}`} className="border-b last:border-0">
                              <td className="py-2">{item.name || prodById[item.product_id]?.name || "Produto"}</td>
                              <td className="py-2">{item.size || "—"}</td>
                              <td className="py-2 text-right">{item.qty || 0}</td>
                            </tr>
                          ))}
                          {(fulfillment.order.items || []).length === 0 && (
                            <tr><td colSpan={3} className="py-3 text-center text-neutral-500">Nenhum item registrado neste pedido.</td></tr>
                          )}
                        </tbody>
                        <tfoot>
                          <tr className="border-t">
                            <th colSpan={2} className="pt-2 text-right">Quantidade total de produtos</th>
                            <th className="pt-2 text-right">{(fulfillment.order.items || []).reduce((quantity, item) => quantity + Number(item.qty || 0), 0)}</th>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                    <div className="border-t pt-2">
                      <h4 className="text-sm font-semibold">Itens recebidos na troca/devolução (entrada no estoque)</h4>
                      {(fulfillment.order.returned_items || []).length > 0 ? (
                        <ul className="mt-1 space-y-1 text-sm">
                          {fulfillment.order.returned_items.map((item, index) => (
                            <li key={`${item.product_id || item.name}-${item.size}-${index}`}>
                              {item.qty}x {item.name || prodById[item.product_id]?.name || "Produto"} · {item.size || "—"}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-xs text-neutral-500">Sem itens recebidos.</p>
                      )}
                    </div>
                    {fulfillment.order.notes && <p className="border-t pt-2 text-sm"><strong>Observações:</strong> {fulfillment.order.notes}</p>}
                  </div>
                  <label className="block text-sm">
                    Nome de quem está assinando
                    <input
                      type="text"
                      maxLength={200}
                      className="input mt-1"
                      value={fulfillment.signer_name}
                      onChange={(event) => setFulfillment((current) => current ? {
                        ...current,
                        signer_name: event.target.value,
                      } : current)}
                      placeholder="Nome completo"
                      data-testid="fulfillment-signer-name"
                    />
                  </label>
                  <label className="block text-sm">Como o cliente receberá o pedido?
                    <select className="input mt-1" value={fulfillment.delivery_type}
                      onChange={(event) => setFulfillment({ ...fulfillment, delivery_type: event.target.value, vehicle_id: "" })}
                      data-testid="fulfillment-delivery-type">
                      <option value="ENTREGA">Entrega com veículo</option>
                      <option value="RETIRADA">Retirada pelo cliente</option>
                      <option value="CORREIO">Correio/transportadora</option>
                      <option value="A_PE">A pé</option>
                      <option value="UBER">Uber</option>
                    </select>
                  </label>
                  <label className="block text-base font-semibold text-neutral-700">Nota fiscal nº (opcional)
                    <input className="input lm-invoice-input mt-1" maxLength={44} placeholder="Ex.: 123456" autoComplete="off" value={fulfillment.invoice_number || ""}
                      onChange={(event) => setFulfillment({ ...fulfillment, invoice_number: event.target.value })}
                      data-testid="fulfillment-invoice-number" />
                  </label>
                  {fulfillment.delivery_type === "ENTREGA" && (
                    <label className="block text-sm">Veículo utilizado
                      <select className="input mt-1" value={fulfillment.vehicle_id}
                        onChange={(event) => setFulfillment({ ...fulfillment, vehicle_id: event.target.value })}
                        data-testid="fulfillment-vehicle">
                        <option value="">— Não informar veículo —</option>
                        {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.name}{vehicle.plate ? ` · ${vehicle.plate}` : ""}</option>)}
                      </select>
                    </label>
                  )}
                  {fulfillment.delivery_type === "UBER" && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="block text-sm">Placa do Uber
                        <input className="input mt-1 uppercase" maxLength={20} placeholder="ABC1D23" value={fulfillment.uber_plate || ""}
                          onChange={(event) => setFulfillment({ ...fulfillment, uber_plate: event.target.value.toUpperCase() })}
                          data-testid="fulfillment-uber-plate" /></label>
                      <label className="block text-sm">Modelo do carro
                        <input className="input mt-1" maxLength={80} placeholder="Ex.: Onix branco" value={fulfillment.uber_car_model || ""}
                          onChange={(event) => setFulfillment({ ...fulfillment, uber_car_model: event.target.value })}
                          data-testid="fulfillment-uber-car-model" /></label>
                      <label className="block text-sm">Horário da retirada
                        <input type="datetime-local" className="input mt-1" value={fulfillment.uber_pickup_at || ""}
                          onChange={(event) => setFulfillment({ ...fulfillment, uber_pickup_at: event.target.value })}
                          data-testid="fulfillment-uber-pickup-at" /></label>
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <button className="lm-btn lm-btn-outline" onClick={closeFulfillment}>Cancelar</button>
                    <button className="lm-btn lm-btn-olive" onClick={beginSignature} data-testid="begin-order-signature">
                      {isAdmin ? "Conferido · Concluir sem assinatura" : "Conferido · Assinar"}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-neutral-600" data-testid="signature-landscape-hint">
                    {signatureLandscape?.locked
                      ? "Tela virada para a horizontal: peça ao cliente para assinar no espaço abaixo."
                      : "Peça ao cliente para assinar no espaço abaixo. Se a tela não virar sozinha, gire o aparelho para a horizontal."}
                  </p>
                  <CustomerSignaturePad wide initialValue={fulfillment.signature} onChange={(signature) => setFulfillment((current) => current ? { ...current, signature } : current)} />
                  <div className="flex flex-wrap justify-between gap-2">
                    <button className="lm-btn lm-btn-outline" onClick={backToFulfillmentReview}>Voltar à conferência</button>
                    <button className="lm-btn lm-btn-olive" onClick={completeOrder} disabled={isPending("fulfill-order")} data-testid="confirm-order-fulfillment">
                      <Check size={14}/>{isPending("fulfill-order") ? "Registrando..." : "Confirmar e lançar estoque"}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Report Modal */}
      {reportOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={()=>setReportOpen(false)}>
          <div className="bg-white max-w-lg w-full p-5 rounded-sm" onClick={e=>e.stopPropagation()}>
            <h3 className="lokal-stencil text-lg mb-3">Relatório de Saídas</h3>
            <div className="space-y-2">
              <label><div className="text-[11px] font-mono">De</div><input type="date" className="input" value={reportFilter.from} onChange={e=>setReportFilter({...reportFilter, from:e.target.value})}/></label>
              <label><div className="text-[11px] font-mono">Até</div><input type="date" className="input" value={reportFilter.to} onChange={e=>setReportFilter({...reportFilter, to:e.target.value})}/></label>
              <label><div className="text-[11px] font-mono">Tipo</div>
                <select className="input" value={reportFilter.type} onChange={e=>setReportFilter({...reportFilter, type:e.target.value})}>
                  <option value="ALL">Todos</option><option>VENDA</option><option>TROCA</option><option>DEVOLUCAO</option>
                </select></label>
              <div className="flex gap-2 pt-2">
                <button className="lokal-btn-primary flex items-center gap-1" onClick={printReport}><Printer size={13}/>Imprimir / PDF</button>
                <button className="px-3 py-2 border rounded-sm" onClick={()=>setReportOpen(false)}>Fechar</button>
              </div>
            </div>
          </div>
        </div>
      )}
      <style>{`.input:not(.lm-search-input){width:100%;border:1px solid #ccc;padding:6px 8px;border-radius:2px;font-size:13px}`}</style>
    </div>
  );
}
