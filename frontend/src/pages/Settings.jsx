import React, { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  disablePushNotifications as disableBrowserPushNotifications,
  enablePushNotifications as enableBrowserPushNotifications,
  pushSupport,
} from "@/lib/pushNotifications";
import { useAuth } from "@/contexts/AuthContext";
import {
  BODY_FONTS,
  DEFAULT_APPEARANCE,
  HEAD_FONTS,
  THEME_COLOR_GROUPS,
  appearancePayload,
  cardHeaderBackground,
  normalizeHexColor,
  sameAppearance,
} from "@/lib/appearance";
import { SCREENSAVER_MINUTE_OPTIONS, normalizeScreensaver } from "@/lib/screensaver";
import { toast } from "sonner";
import { Trash2, Download, Upload, Bell, CalendarDays, RefreshCw, FolderOpen, Palette, Building2, Users, DatabaseBackup } from "lucide-react";
import useSubmitLock from "@/hooks/useSubmitLock";
import useIsMobile from "@/hooks/useIsMobile";
import {
  defaultSettingsCategory,
  resolveSettingsCategory,
  visibleSettingsCategories,
} from "@/pages/settingsSections";
import CustomNoticesSettings from "@/pages/CustomNoticesSettings";
import {
  chooseBackupDirectory,
  clearBackupDirectory,
  downloadCurrentBackup,
  formatBackupDestination,
  getBackupDirectoryName,
  saveBackupBlob,
  supportsBackupDirectoryPicker,
} from "@/lib/localBackups";
import {
  DASHBOARD_KPIS,
  dashboardItemIds,
  getDashboardGridPositions,
  mergeDashboardPreferences,
  moveDashboardItem,
  resetDashboardPreferences,
  resolveDashboardOrder,
  setDashboardGridPosition,
} from "@/pages/dashboardPreferences";

const COLORS = [
  { name: "Branco", value: "#FFFFFF" }, { name: "Cinza Claro", value: "#F5F5F5" }, { name: "Bege", value: "#F5F0E6" },
  { name: "Azul Claro", value: "#E6F0FF" }, { name: "Verde Claro", value: "#E6FFE6" }, { name: "Escuro", value: "#1E1E1E" },
];
const PANEL_COLORS = [
  { name: "Creme", value: "#FBF9F4" }, { name: "Branco", value: "#FFFFFF" }, { name: "Bege", value: "#F5F0E6" },
  { name: "Caqui Claro", value: "#EDE4D0" }, { name: "Oliva Claro", value: "#E9ECDC" }, { name: "Cinza Claro", value: "#F0F0F0" },
  { name: "Escuro", value: "#1E1E1E" },
];
const Swatches = ({ colors, current, onPick, prefix }) => (
  <div className="flex flex-wrap gap-3">
    {colors.map((c) => (
      <button key={c.value} onClick={() => onPick(c.value)} data-testid={`${prefix}-${c.name}`}
        className={`flex flex-col items-center gap-1 p-2 border rounded ${normalizeHexColor(current, "") === c.value ? "ring-2" : ""}`}
        style={normalizeHexColor(current, "") === c.value ? { borderColor: "var(--gold)", "--tw-ring-color": "var(--gold)" } : undefined}>
        <span className="w-12 h-12 border rounded" style={{ background: c.value }} />
        <span className="text-[11px] font-head">{c.name}</span>
      </button>
    ))}
  </div>
);
const CATEGORY_ICONS = {
  aparencia: Palette,
  empresa: Building2,
  usuarios: Users,
  avisos: Bell,
  backup: DatabaseBackup,
};
const dashboardItemLabel = (id) => {
  if (id.startsWith("category:")) return `Estoque: ${id.slice("category:".length)}`;
  if (id === "chart") return "Gráfico de vendas";
  return DASHBOARD_KPIS.find((item) => item.id === id)?.label || id;
};
const sameDashboardPreferences = (first, second) =>
  JSON.stringify(mergeDashboardPreferences(first)) === JSON.stringify(mergeDashboardPreferences(second));

const ColorField = ({ label, value, onChange, testId }) => (
  <label className="flex items-center gap-3">
    <input
      type="color"
      value={normalizeHexColor(value, "#000000").toLowerCase()}
      onChange={(event) => onChange(event.target.value)}
      className="w-12 h-10 border rounded cursor-pointer shrink-0"
      aria-label={label}
      data-testid={testId}
    />
    <span className="text-sm">{label} <span className="font-mono text-xs text-neutral-500">{normalizeHexColor(value, "")}</span></span>
  </label>
);

// Uma seção só para todas as cores: antes fundo, janelas e tema salvavam
// separados (e "balões" era duas cores diferentes). Agora cada propriedade
// visual tem um controle, a prévia é imediata e um único salvar grava tudo.
function AppearanceSection({ appearance, savedAppearance, previewAppearance, onSave, onDiscard, onReset, saving, resetting }) {
  const { background_color: bg, panel_color: panel, theme } = appearance;
  const screensaver = normalizeScreensaver(appearance.screensaver);
  const dirty = !sameAppearance(appearance, savedAppearance);
  const previewTheme = (patch) => previewAppearance({ theme: patch });
  return (
    <section className="lokal-panel p-4" data-testid="theme-section">
      <h2 className="lokal-stencil text-sm mb-1">Aparência — cores e fontes</h2>
      <p className="text-xs text-neutral-500 mb-3">
        Cada cor aparece uma única vez, pelo que ela pinta. As mudanças aparecem na hora como prévia;
        salve para manter em todos os aparelhos, ou descarte para voltar à aparência salva.
      </p>

      <h3 className="font-head text-xs mb-2">Fundo do sistema</h3>
      <div className="flex flex-wrap items-start gap-3 mb-4">
        <Swatches colors={COLORS} current={bg} onPick={(value) => previewAppearance({ background_color: value })} prefix="bg-color" />
        <ColorField label="Personalizada" value={bg} onChange={(value) => previewAppearance({ background_color: value })} testId="bg-color-custom" />
      </div>

      <h3 className="font-head text-xs mb-1">Cartões e janelas</h3>
      <p className="text-xs text-neutral-500 mb-2">Fundo dos cartões, formulários laterais, janelas e painéis.</p>
      <div className="flex flex-wrap items-start gap-3 mb-4">
        <Swatches colors={PANEL_COLORS} current={panel} onPick={(value) => previewAppearance({ panel_color: value })} prefix="panel-color" />
        <ColorField label="Personalizada" value={panel} onChange={(value) => previewAppearance({ panel_color: value })} testId="panel-color-custom" />
      </div>

      <h3 className="font-head text-xs mb-2">Fontes</h3>
      <div className="grid md:grid-cols-2 gap-3 mb-4">
        <label><div className="text-[11px] font-head text-neutral-600 mb-1">Fonte dos títulos</div>
          <select className="lm-input" value={theme.font_head} onChange={(e) => previewTheme({ font_head: e.target.value })} data-testid="theme-font-head">
            {HEAD_FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
          </select></label>
        <label><div className="text-[11px] font-head text-neutral-600 mb-1">Fonte dos textos</div>
          <select className="lm-input" value={theme.font_body} onChange={(e) => previewTheme({ font_body: e.target.value })} data-testid="theme-font-body">
            {BODY_FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
          </select></label>
      </div>

      {THEME_COLOR_GROUPS.map((group) => (
        <div key={group.id} className="mb-4">
          <h3 className="font-head text-xs mb-2">{group.label}</h3>
          <div className="grid md:grid-cols-2 gap-3">
            {group.fields
              .filter(([key]) => key !== "card_header_bg" || !theme.card_header_metallic)
              .map(([key, label]) => (
                <ColorField
                  key={key}
                  label={label}
                  value={theme[key]}
                  onChange={(value) => previewTheme({ [key]: value })}
                  testId={`theme-${key}`}
                />
              ))}
          </div>
        </div>
      ))}

      <div className="border rounded p-3 mt-3 space-y-3" data-testid="metallic-header-gradient">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={Boolean(theme.card_header_metallic)}
            onChange={(event) => previewTheme({ card_header_metallic: event.target.checked })}
            data-testid="theme-card-header-metallic"
          />
          Degradê metálico nos cabeçalhos de cartões e tabelas
        </label>
        {theme.card_header_metallic ? (
          <>
            <div className="grid sm:grid-cols-2 gap-3">
              {[["card_header_gradient_start", "Cor inicial"], ["card_header_gradient_middle", "Tom metálico intermediário"], ["card_header_gradient_end", "Cor final"]].map(([key, label]) => (
                <ColorField
                  key={key}
                  label={label}
                  value={theme[key]}
                  onChange={(value) => previewTheme({ [key]: value })}
                  testId={`theme-${key}`}
                />
              ))}
            </div>
            <p className="text-xs text-neutral-500">Com o degradê ligado, ele substitui o fundo sólido dos cabeçalhos.</p>
          </>
        ) : null}
        <div
          className="h-10 rounded border"
          style={{ background: cardHeaderBackground(theme) }}
          aria-label="Prévia do fundo dos cabeçalhos"
          data-testid="metallic-header-gradient-preview"
        />
      </div>


      <div className="border rounded p-3 mt-3 space-y-3" data-testid="screensaver-settings">
        <h3 className="font-head text-xs">Protetor de tela</h3>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={screensaver.enabled}
            onChange={(event) => previewAppearance({ screensaver: { enabled: event.target.checked } })}
            data-testid="screensaver-enabled"
          />
          Mostrar a logo Lokal Militar quando ficar sem usar a página
        </label>
        <label className="block max-w-xs">
          <div className="text-[11px] font-head text-neutral-600 mb-1">Tempo sem acessar</div>
          <select
            className="lm-input"
            value={screensaver.minutes}
            disabled={!screensaver.enabled}
            onChange={(event) => previewAppearance({ screensaver: { minutes: Number(event.target.value) } })}
            data-testid="screensaver-minutes"
          >
            {SCREENSAVER_MINUTE_OPTIONS.map((minutes) => (
              <option key={minutes} value={minutes}>{minutes} {minutes === 1 ? "minuto" : "minutos"}</option>
            ))}
          </select>
        </label>
        <p className="text-xs text-neutral-500">
          Sem mouse, teclado ou toque pelo tempo escolhido, a tela mostra só a logo sobre fundo preto.
          Qualquer movimento volta na hora para onde você estava, sem perder nada em tela.
          Não entra durante assinatura, impressão ou com janela aberta.
        </p>
      </div>

      <div className="lm-card p-3 mt-3" data-testid="theme-preview">
        <h3 className="text-xl font-bold" style={{ color: "var(--title-color)" }}>Prévia do título</h3>
        <p className="text-sm">Texto de exemplo com a fonte escolhida para o corpo do sistema.</p>
        <button className="lm-btn lm-btn-olive mt-2">Botão principal</button>
      </div>

      {dirty && (
        <p className="text-xs mt-3" data-testid="appearance-dirty">
          Alterações de aparência ainda não salvas.
        </p>
      )}
      <div className="flex flex-wrap gap-2 mt-3">
        <button className="lm-btn lm-btn-olive" onClick={onSave} disabled={saving || !dirty} data-testid="theme-save">
          {saving ? "Salvando..." : "Salvar aparência"}
        </button>
        <button className="lm-btn lm-btn-outline" onClick={onDiscard} disabled={!dirty} data-testid="appearance-discard">
          Descartar alterações
        </button>
        <button className="lm-btn lm-btn-outline" onClick={onReset} disabled={resetting} data-testid="theme-reset">
          {resetting ? "Restaurando..." : "Restaurar padrão"}
        </button>
      </div>
    </section>
  );
}

function DashboardSection({ categoryNames, savedPreferences, onSave, onChange, saving }) {
  const [preferences, setPreferences] = useState(() => mergeDashboardPreferences(savedPreferences));
  const itemIds = dashboardItemIds(categoryNames);
  const order = resolveDashboardOrder(preferences.order, itemIds);
  const positionableItemIds = itemIds.filter((id) => id !== "chart");
  const gridPositions = getDashboardGridPositions(order, positionableItemIds, preferences.grid_positions);
  const dirty = !sameDashboardPreferences(preferences, savedPreferences);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  // Configuração que chega do servidor (login/recarregar) entra na tela,
  // mas não apaga edição em andamento se a resposta atrasar.
  useEffect(() => {
    if (!dirtyRef.current) setPreferences(mergeDashboardPreferences(savedPreferences));
  }, [savedPreferences]);

  const update = (next) => {
    const merged = mergeDashboardPreferences(next);
    setPreferences(merged);
    onChange(merged);
  };
  const patch = (values) => update({ ...preferences, ...values });
  const discard = () => update(savedPreferences);

  return (
    <section className="lokal-panel p-4 space-y-4" data-testid="dashboard-customization">
      <div>
        <h2 className="lokal-stencil text-sm mb-1">Personalizar dashboard</h2>
        <p className="text-xs text-neutral-500">Marque os balões que aparecem e ponha na ordem que você quer com as setas ou pela linha e coluna da grade do PC (4 colunas). A lista abaixo é a ordem do dashboard no celular e no PC; as mudanças são prévia até salvar.</p>
      </div>

      <div>
        <h3 className="font-head text-xs mb-2">Cartões e ordem</h3>
        <div className="max-w-3xl">
          {order.map((id, index) => (
            <div key={id} className="flex flex-wrap items-center gap-2 border-b py-2">
              <input
                type="checkbox"
                checked={preferences.visibility[id] !== false}
                className="w-5 h-5 shrink-0"
                onChange={(event) => patch({
                  visibility: { ...preferences.visibility, [id]: event.target.checked },
                })}
                aria-label={`Mostrar ${dashboardItemLabel(id)}`}
                data-testid={`dashboard-visible-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`}
              />
              <span className="flex-1 text-sm">{dashboardItemLabel(id)}</span>
              {id !== "chart" && (
                <>
                  <label className="text-xs">
                    Linha
                    <select
                      className="lm-input ml-1 w-16 px-1 py-1"
                      value={gridPositions[id].row}
                      onChange={(event) => update(setDashboardGridPosition(preferences, itemIds, id, "row", event.target.value))}
                      aria-label={`Linha de ${dashboardItemLabel(id)}`}
                      data-testid={`dashboard-row-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`}
                    >
                      {Array.from({ length: positionableItemIds.length }, (_, row) => row + 1).map((row) => (
                        <option key={row} value={row}>{row}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs">
                    Coluna
                    <select
                      className="lm-input ml-1 w-16 px-1 py-1"
                      value={gridPositions[id].column}
                      onChange={(event) => update(setDashboardGridPosition(preferences, itemIds, id, "column", event.target.value))}
                      aria-label={`Coluna de ${dashboardItemLabel(id)}`}
                      data-testid={`dashboard-column-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`}
                    >
                      {[1, 2, 3, 4].map((column) => <option key={column} value={column}>{column}</option>)}
                    </select>
                  </label>
                </>
              )}
              <button type="button" className="lm-btn lm-btn-outline min-w-[44px] min-h-[44px] justify-center px-2 py-1" onClick={() => update(moveDashboardItem(preferences, itemIds, id, -1))} disabled={index === 0} aria-label={`Mover ${dashboardItemLabel(id)} para cima`} data-testid={`dashboard-up-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`}>↑</button>
              <button type="button" className="lm-btn lm-btn-outline min-w-[44px] min-h-[44px] justify-center px-2 py-1" onClick={() => update(moveDashboardItem(preferences, itemIds, id, 1))} disabled={index === order.length - 1} aria-label={`Mover ${dashboardItemLabel(id)} para baixo`} data-testid={`dashboard-down-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`}>↓</button>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={preferences.card_text_customized}
            onChange={(event) => patch({ card_text_customized: event.target.checked })}
            data-testid="dashboard-card-text-customized"
          />
          Cor própria para o texto dos cartões do Dashboard
        </label>
        {preferences.card_text_customized ? (
          <label className="flex items-center gap-3 text-sm">
            <input
              type="color"
              value={normalizeHexColor(preferences.colors.card_text, "#222222").toLowerCase()}
              onChange={(event) => patch({
                colors: { ...preferences.colors, card_text: event.target.value },
              })}
              className="w-12 h-10 border rounded cursor-pointer"
              aria-label="Cor do texto dos cartões do Dashboard"
              data-testid="dashboard-card-text-color"
            />
            Texto dos cartões do Dashboard
          </label>
        ) : (
          <p className="text-xs text-neutral-500">Sem cor própria, os cartões usam a cor de Textos da Aparência.</p>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={preferences.show_announcements}
          onChange={(event) => patch({ show_announcements: event.target.checked })}
          data-testid="dashboard-announcements-visible"
        />
        Mostrar o quadro de avisos
      </label>

      <div className="grid md:grid-cols-2 gap-3">
        <label className="text-sm">Tipo de gráfico
          <select className="lm-input mt-1" value={preferences.chart_type} onChange={(event) => patch({ chart_type: event.target.value })} data-testid="dashboard-chart-type">
            <option value="linha">Linha</option>
            <option value="barras">Barras</option>
          </select>
        </label>
        <label className="text-sm">Período do gráfico
          <select className="lm-input mt-1" value={preferences.chart_days} onChange={(event) => patch({ chart_days: Number(event.target.value) })} data-testid="dashboard-chart-days">
            {[7, 14, 30].map((days) => <option key={days} value={days}>Últimos {days} dias</option>)}
          </select>
        </label>
      </div>

      {dirty && (
        <p className="text-xs" data-testid="dashboard-dirty">
          Alterações do dashboard ainda não salvas.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="lm-btn lm-btn-olive" onClick={() => onSave(preferences)} disabled={saving || !dirty} data-testid="dashboard-save">
          {saving ? "Salvando..." : "Salvar dashboard"}
        </button>
        <button className="lm-btn lm-btn-outline" onClick={discard} disabled={!dirty} data-testid="dashboard-discard">
          Descartar alterações
        </button>
        <button className="lm-btn lm-btn-outline" onClick={() => update(resetDashboardPreferences(preferences, itemIds))} data-testid="dashboard-reset">Restaurar padrão</button>
      </div>
    </section>
  );
}

const FUEL_TYPES = ["Gasolina", "Etanol", "Diesel", "GNV"];
const DEFAULT_FUEL_PRICES = Object.fromEntries(FUEL_TYPES.map((fuel) => [fuel, 0]));

const STORE_FIELDS = [
  ["store_full_name", "Razão social"], ["cnpj", "CNPJ"], ["address", "Endereço"], ["phone", "Telefone"],
  ["instagram", "Instagram"], ["pix_key", "Chave PIX"], ["print_footer_text", "Rodapé da impressão"],
];

export default function Settings() {
  const { user, logout, appearance, savedAppearance, previewAppearance, commitAppearance, discardAppearancePreview, savedDashboardPreferences, applyDashboardPreferences, previewDashboardPreferences } = useAuth();
  const { run: withSubmitLock, isPending } = useSubmitLock();
  const [s, setS] = useState(null);
  const [users, setUsers] = useState([]);
  const [vendors, setVendors] = useState([]);
  // Nomes dos balões de categoria que o Dashboard realmente mostra
  // (totals_by_cat), não todas as categorias cadastradas.
  const [dashboardCategoryNames, setDashboardCategoryNames] = useState([]);
  const [nu, setNu] = useState({ name: "", email: "", password: "", role: "visualizador", vendor_id: "" });
  const [userEdits, setUserEdits] = useState({});
  const [passwordChange, setPasswordChange] = useState({ current_password: "", new_password: "" });
  const [invitations, setInvitations] = useState([]);
  const [currentOrderNumber, setCurrentOrderNumber] = useState("");
  const [inviteDays, setInviteDays] = useState(7);
  const [createdInviteLink, setCreatedInviteLink] = useState("");
  const [resetOptions, setResetOptions] = useState([]);
  const [resetMode, setResetMode] = useState("all");
  const [selectedResetGroups, setSelectedResetGroups] = useState([]);
  const [dayBackups, setDayBackups] = useState([]);
  const [backupDirectoryName, setBackupDirectoryName] = useState("");
  const [savingLocalBackup, setSavingLocalBackup] = useState(false);
  const [backupFile, setBackupFile] = useState(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [googleCalendar, setGoogleCalendar] = useState(null);
  const [pushStatus, setPushStatus] = useState(null);
  const [loadError, setLoadError] = useState("");
  const isAdmin = user?.role === "admin";
  const isMobile = useIsMobile();
  const [selectedCategory, setSelectedCategory] = useState(() => (
    // Retorno da conexão com Google Agenda cai direto na categoria Avisos.
    new URLSearchParams(window.location.search).has("google_calendar")
      ? "avisos"
      : defaultSettingsCategory(user?.role)
  ));
  const category = resolveSettingsCategory(selectedCategory, user?.role);
  const setCategory = (id) => setSelectedCategory(resolveSettingsCategory(id, user?.role));

  const loadUsers = () => api.get("/auth/users").then((r) => {
    setUsers(r.data);
    setUserEdits(Object.fromEntries(r.data.map((item) => [item.id, {
      email: item.email, role: item.role, vendor_id: item.vendor_id || "", password: "",
    }])));
  });
  const loadInvitations = () => api.get("/auth/invitations").then((r) => setInvitations(r.data)).catch((error) => {
    toast.error(error.response?.data?.detail || "Não foi possível carregar os convites");
  });
  const loadResetOptions = () => api.get("/settings/data-reset/options")
    .then((response) => setResetOptions(response.data.groups))
    .catch((error) => toast.error(error.response?.data?.detail || "Não foi possível carregar os dados para limpeza"));
  const loadDayBackups = () => api.get("/dashboard/backups")
    .then((response) => setDayBackups(response.data))
    .catch((error) => toast.error(error.response?.data?.detail || "Não foi possível carregar os backups"));
  useEffect(() => {
    getBackupDirectoryName().then(setBackupDirectoryName).catch((error) => {
      toast.error(error.message || "Não foi possível consultar a pasta local de backups");
    });
    api.get("/settings").then((r) => {
      setS(r.data);
      if (r.data.dashboard_preferences) applyDashboardPreferences(r.data.dashboard_preferences);
    }).catch((error) => {
      setLoadError(error.response?.data?.detail || "Não foi possível carregar as configurações");
    });
    (async () => {
      try {
        const registration = "serviceWorker" in navigator
          ? await navigator.serviceWorker.getRegistration("/push-service-worker.js")
          : null;
        const subscription = await registration?.pushManager.getSubscription();
        const response = await api.get("/notifications/push/status", {
          params: subscription?.endpoint ? { endpoint: subscription.endpoint } : {},
        });
        setPushStatus(response.data);
      } catch (error) {
        toast.error(error.response?.data?.detail || "Não foi possível consultar os avisos do navegador");
      }
    })();
    if (isAdmin) {
      api.get("/integrations/google-calendar/status").then((response) => setGoogleCalendar(response.data))
        .catch((error) => toast.error(error.response?.data?.detail || "Não foi possível consultar a integração com Google Agenda"));
      const callbackResult = new URLSearchParams(window.location.search).get("google_calendar");
      if (callbackResult) {
        if (callbackResult === "connected") toast.success("Google Agenda conectado");
        else toast.error("Não foi possível conectar o Google Agenda");
        window.history.replaceState({}, "", window.location.pathname);
      }
    }
    if (user?.role === "admin" || user?.role === "vendedor") {
      api.get("/dashboard", { params: { days: 7 } })
        .then((r) => setDashboardCategoryNames(Object.keys(r.data.totals_by_cat || {})))
        .catch((error) => toast.error(error.response?.data?.detail || "Não foi possível carregar os balões do dashboard"));
    }
    if (isAdmin) {
      loadUsers();
      api.get("/vendors").then((response) => setVendors(response.data)).catch((error) => {
        toast.error(error.response?.data?.detail || "Não foi possível carregar os vendedores");
      });
      loadInvitations();
      loadResetOptions();
      loadDayBackups();
      api.get("/orders/number-sequence").then((r) => {
        setCurrentOrderNumber(String(r.data.current_number));
      }).catch((error) => {
        toast.error(error.response?.data?.detail || "Não foi possível carregar a numeração dos pedidos");
      });
    }
  }, [applyDashboardPreferences, isAdmin, user?.role]);

  const connectGoogleCalendar = async () => {
    try {
      const { data } = await api.post("/integrations/google-calendar/connect");
      window.location.assign(data.authorization_url);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível iniciar a conexão com Google Agenda");
    }
  };

  const syncGoogleCalendar = () => withSubmitLock("google-calendar-sync", async () => {
    try {
      const { data } = await api.post("/integrations/google-calendar/sync");
      setGoogleCalendar((current) => ({ ...current, last_sync_at: data.last_sync_at, last_error: "" }));
      toast.success(`${data.synced_events} evento(s) sincronizado(s) com Google Agenda`);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível sincronizar Google Agenda");
    }
  });

  const disconnectGoogleCalendar = () => withSubmitLock("google-calendar-disconnect", async () => {
    if (!window.confirm("Desconectar Google Agenda? Os eventos já sincronizados não serão apagados da conta Google.")) return;
    try {
      await api.delete("/integrations/google-calendar/disconnect");
      setGoogleCalendar((current) => ({ ...current, connected: false, email: "", last_error: "" }));
      toast.success("Google Agenda desconectado");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível desconectar Google Agenda");
    }
  });

  const enablePushNotifications = () => withSubmitLock("enable-push", async () => {
    if (!pushStatus?.configured) {
      toast.error("As notificações push ainda não foram configuradas no servidor");
      return;
    }
    try {
      await enableBrowserPushNotifications();
      setPushStatus((current) => ({ ...current, subscribed: true }));
      toast.success("Notificações ativadas neste navegador");
    } catch (error) {
      toast.error(error.response?.data?.detail || error.message || "Não foi possível ativar as notificações neste navegador");
    }
  });

  const disablePushNotifications = () => withSubmitLock("disable-push", async () => {
    try {
      await disableBrowserPushNotifications();
      setPushStatus((current) => ({ ...current, subscribed: false }));
      toast.success("Notificações desativadas neste navegador");
    } catch (error) {
      toast.error(error.response?.data?.detail || error.message || "Não foi possível desativar as notificações");
    }
  });

  const testPushNotification = () => withSubmitLock("test-push", async () => {
    try {
      await api.post("/notifications/push/test");
      toast.success("Teste enviado: confira a área de notificação do aparelho");
    } catch (error) {
      toast.error(error.response?.data?.detail || error.message || "Não foi possível enviar o teste");
    }
  });

  const togglePushPreference = (eventType, enabled) => withSubmitLock(`push-pref-${eventType}`, async () => {
    const previous = pushStatus?.preferences || {};
    setPushStatus((current) => ({
      ...current,
      preferences: { ...(current?.preferences || {}), [eventType]: enabled },
    }));
    try {
      const { data } = await api.put("/notifications/push/preferences", { [eventType]: enabled });
      setPushStatus((current) => ({ ...current, preferences: data.preferences }));
    } catch (error) {
      setPushStatus((current) => ({ ...current, preferences: previous }));
      toast.error(error.response?.data?.detail || "Não foi possível salvar a preferência");
    }
  });

  const pushPermission = pushSupport().permission;
  const pushPermissionLabel = {
    granted: "Permissão concedida neste aparelho",
    denied: "Permissão bloqueada neste aparelho: libere nas configurações do navegador/aplicativo",
    default: "Permissão ainda não concedida neste aparelho",
    unsupported: "Este navegador não oferece notificações push",
  }[pushPermission];

  const resetSystemData = () => withSubmitLock("reset-data", async () => {
    const groups = resetMode === "all"
      ? resetOptions.map((option) => option.id)
      : selectedResetGroups;
    if (!groups.length) {
      toast.error("Selecione os dados que deseja apagar");
      return;
    }
    const labels = resetOptions.filter((option) => groups.includes(option.id)).map((option) => option.label);
    if (!window.confirm(`Esta ação apagará permanentemente:\n\n${labels.join("\n")}\n\nUsuários, configurações e backups serão preservados. Deseja continuar?`)) return;
    if (window.prompt('Para confirmar, digite "ZERAR":') !== "ZERAR") {
      toast.error("Limpeza cancelada: confirmação não corresponde");
      return;
    }
    try {
      const { data } = await api.post("/settings/data-reset", { groups });
      if (data.order_number_reset) setCurrentOrderNumber("0");
      toast.success("Dados selecionados apagados. Usuários, configurações e backups foram preservados.");
      await loadResetOptions();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível apagar os dados selecionados");
    }
  });

  const downloadBackup = async (backup) => {
    try {
      const { data } = await api.get(`/dashboard/backups/${backup.id}`, { responseType: "blob" });
      const result = await saveBackupBlob(data, backup.filename);
      toast.success(formatBackupDestination(result));
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível baixar o backup");
    }
  };

  const deleteBackup = async (backup) => {
    if (!window.confirm(`Excluir permanentemente o backup "${backup.filename}" do MongoDB? Esta ação não pode ser desfeita.`)) return;
    try {
      await api.delete(`/dashboard/backups/${backup.id}`);
      setDayBackups((current) => current.filter((item) => item.id !== backup.id));
      toast.success("Backup antigo removido do MongoDB");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível excluir o backup");
    }
  };

  const selectBackupDirectory = async () => {
    try {
      setBackupDirectoryName(await chooseBackupDirectory());
      toast.success("Pasta de backup local configurada neste navegador");
    } catch (error) {
      if (error.name !== "AbortError") {
        toast.error(error.message || "Não foi possível configurar a pasta de backup");
      }
    }
  };

  const removeBackupDirectory = async () => {
    try {
      await clearBackupDirectory();
      setBackupDirectoryName("");
      toast.success("Pasta de backup removida deste navegador");
    } catch (error) {
      toast.error(error.message || "Não foi possível remover a pasta de backup");
    }
  };

  const saveLocalBackupNow = async () => {
    setSavingLocalBackup(true);
    try {
      const dateParts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date()).reduce((values, part) => {
        values[part.type] = part.value;
        return values;
      }, {});
      const day = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
      const result = await downloadCurrentBackup(api, day);
      toast.success(formatBackupDestination(result));
    } catch (error) {
      toast.error(error.response?.data?.detail || error.message || "Não foi possível salvar o backup local");
    } finally {
      setSavingLocalBackup(false);
    }
  };

  const restoreBackup = () => withSubmitLock("restore-backup", async () => {
    if (!backupFile) {
      toast.error("Selecione um arquivo ZIP de backup");
      return;
    }
    if (!window.confirm("A restauração substituirá produtos, pedidos, usuários, configurações e os demais dados pelos dados do backup. Antes, será salva uma cópia local do estado atual. Deseja continuar?")) return;
    if (window.prompt('Para confirmar, digite "RESTAURAR":') !== "RESTAURAR") {
      toast.error("Restauração cancelada: confirmação não corresponde");
      return;
    }

    const formData = new FormData();
    formData.append("backup_file", backupFile);
    setRestoringBackup(true);
    try {
      const { data: currentBackup } = await api.get("/dashboard/backups/export", { responseType: "blob" });
      const safetyFilename = `lokal-militar-backup-antes-restauracao-${Date.now()}.zip`;
      const safetyBackup = await saveBackupBlob(currentBackup, safetyFilename);
      if (safetyBackup.destination === "downloads" && !window.confirm(
        "A cópia preventiva foi enviada para o download do navegador. Confirme que ela foi salva no computador antes de continuar com a restauração.",
      )) return;
      await api.post("/dashboard/backups/restore", formData);
      toast.success(`Backup restaurado. Cópia preventiva local: ${safetyFilename}`);
      setBackupFile(null);
      await loadDayBackups();
      window.setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível restaurar o backup");
    } finally {
      setRestoringBackup(false);
    }
  });

  const saveCurrentOrderNumber = () => withSubmitLock("order-number", async () => {
    const currentNumber = Number(currentOrderNumber);
    if (!Number.isSafeInteger(currentNumber) || currentNumber < 0) {
      toast.error("Informe um número inteiro válido");
      return;
    }
    try {
      const { data } = await api.put("/orders/number-sequence", { current_number: currentNumber });
      setCurrentOrderNumber(String(data.current_number));
      toast.success(`Numeração atualizada. O próximo pedido será o #${data.current_number + 1}`);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível atualizar a numeração dos pedidos");
    }
  });

  const createInvite = () => withSubmitLock("create-invite", async () => {
    try {
      const { data } = await api.post("/auth/invitations", { expires_in_days: Number(inviteDays) });
      const link = `${window.location.origin}/login?invite=${encodeURIComponent(data.code)}`;
      setCreatedInviteLink(link);
      await loadInvitations();
      toast.success("Convite criado. Copie e envie o link ao novo usuário.");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível criar o convite");
    }
  });
  const copyInviteLink = async () => {
    try {
      await navigator.clipboard.writeText(createdInviteLink);
      toast.success("Link copiado");
    } catch {
      toast.error("Não foi possível copiar automaticamente; selecione e copie o link.");
    }
  };
  const revokeInvite = async (id) => {
    try {
      await api.delete(`/auth/invitations/${id}`);
      toast.success("Convite revogado");
      loadInvitations();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível revogar o convite");
    }
  };

  // Salvar grava fundo, janelas e tema juntos; se falhar, a tela volta
  // para a última aparência salva em vez de ficar com a prévia.
  const saveAppearance = () => withSubmitLock("save-theme", async () => {
    try {
      const { data } = await api.put("/settings", appearancePayload(appearance));
      commitAppearance(data);
      toast.success("Aparência salva");
    } catch {
      discardAppearancePreview();
      toast.error("Não foi possível salvar a aparência");
    }
  });
  const saveDashboard = (preferences) => withSubmitLock("save-dashboard", async () => {
    try {
      const { data } = await api.put("/settings", { dashboard_preferences: preferences });
      // Vale o que o servidor gravou (normalizado), não a prévia local.
      applyDashboardPreferences(data.dashboard_preferences || preferences);
      toast.success("Dashboard salvo");
    } catch (error) {
      previewDashboardPreferences(savedDashboardPreferences);
      toast.error(error.response?.data?.detail || "Não foi possível salvar o dashboard");
    }
  });
  const resetAppearance = () => withSubmitLock("reset-appearance", async () => {
    // Só desliga a cor própria; prévia não salva dos balões não entra.
    const dashboard = mergeDashboardPreferences({
      ...savedDashboardPreferences,
      card_text_customized: false,
    });
    try {
      const { data } = await api.put("/settings", {
        ...appearancePayload(DEFAULT_APPEARANCE),
        dashboard_preferences: dashboard,
      });
      commitAppearance(data);
      applyDashboardPreferences(data.dashboard_preferences || dashboard);
      toast.success("Aparência padrão restaurada");
    } catch {
      discardAppearancePreview();
      toast.error("Não foi possível salvar a aparência padrão");
    }
  });
  const saveStore = () => withSubmitLock("save-store", async () => {
    try {
      const payload = Object.fromEntries(STORE_FIELDS.map(([key]) => [key, s[key] || ""]));
      const { data } = await api.put("/settings", payload);
      setS((current) => ({ ...current, ...data }));
      toast.success("Dados da empresa salvos");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível salvar os dados da empresa");
    }
  });
  const saveFuelPrices = () => withSubmitLock("save-fuel-prices", async () => {
    const prices = Object.fromEntries(FUEL_TYPES.map((fuel) => [fuel, Number(s.fuel_prices?.[fuel] || 0)]));
    if (Object.values(prices).some((price) => !Number.isFinite(price) || price < 0)) {
      toast.error("Informe valores válidos e não negativos para os combustíveis");
      return;
    }
    try {
      const { data } = await api.put("/settings", { fuel_prices: prices });
      setS({ ...s, ...data });
      toast.success("Preços médios dos combustíveis salvos");
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível salvar os preços dos combustíveis");
    }
  });
  const updateUser = (id) => withSubmitLock(`update-user:${id}`, async () => {
    const update = userEdits[id];
    try {
      await api.put(`/auth/users/${id}`, {
        email: update.email,
        role: update.role,
        vendor_id: update.role === "vendedor" ? update.vendor_id || null : null,
        ...(update.password ? { password: update.password } : {}),
      });
      toast.success("Usuário atualizado");
      loadUsers();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível atualizar o usuário");
    }
  });
  const changeOwnPassword = () => withSubmitLock("change-password", async () => {
    try {
      await api.put("/auth/password", passwordChange);
      setPasswordChange({ current_password: "", new_password: "" });
      toast.success("Senha alterada. Entre novamente com a nova senha.");
      window.setTimeout(logout, 900);
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível alterar a senha");
    }
  });
  const addUser = () => withSubmitLock("add-user", async () => {
    if (!nu.name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(nu.email.trim())) {
      toast.error("Informe nome e um e-mail válido para o novo usuário");
      return;
    }
    if (nu.password.length < 12) {
      toast.error("A senha do novo usuário precisa de no mínimo 12 caracteres");
      return;
    }
    try { await api.post("/auth/users", nu); toast.success("Usuário criado"); setNu({ name: "", email: "", password: "", role: "visualizador", vendor_id: "" }); loadUsers(); }
    catch (e) { toast.error(typeof e.response?.data?.detail === "string" ? e.response.data.detail : "Erro ao criar usuário"); }
  });
  const delUser = async (target) => {
    if (!window.confirm(`Excluir o usuário ${target.name} (${target.email})? Ele perde o acesso imediatamente.`)) return;
    try {
      const { data } = await api.delete(`/auth/users/${target.id}`);
      if (!data.deleted) { toast.error("Usuário não encontrado; a lista foi atualizada."); }
      else toast.success("Usuário excluído");
      loadUsers();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível excluir o usuário");
    }
  };

  if (!s) {
    return loadError ? (
      <div className="lokal-panel p-4 space-y-3" data-testid="settings-load-error">
        <p className="text-sm text-red-800">{loadError}</p>
        <button className="lm-btn lm-btn-olive" onClick={() => window.location.reload()}>Tentar de novo</button>
      </div>
    ) : <div className="font-mono">Carregando...</div>;
  }

  return (
    <div data-testid="settings-page">
      <div className="lm-page-head"><h1>Configurações</h1><p>Ajustes do sistema, organizados por categoria</p></div>
      <div className="lm-settings-layout">
        <nav className="lm-settings-nav" aria-label="Categorias de configurações" data-testid="settings-nav">
          {visibleSettingsCategories(user?.role).map((item) => {
            const Icon = CATEGORY_ICONS[item.id];
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={active ? "on" : ""}
                aria-pressed={active}
                aria-current={active ? "page" : undefined}
                onClick={() => setCategory(item.id)}
                data-testid={`settings-nav-${item.id}`}
              >
                <Icon size={17} aria-hidden="true" />
                <span className="lm-settings-nav-text">
                  <span>{item.label}</span>
                  <span className="lm-settings-nav-desc">{item.description}</span>
                </span>
              </button>
            );
          })}
        </nav>
        <div className="lm-settings-content">
          {category === "aparencia" && (<>
      <AppearanceSection
        appearance={appearance}
        savedAppearance={savedAppearance}
        previewAppearance={previewAppearance}
        onSave={saveAppearance}
        onDiscard={discardAppearancePreview}
        onReset={resetAppearance}
        saving={isPending("save-theme")}
        resetting={isPending("reset-appearance")}
      />
      <DashboardSection
        categoryNames={dashboardCategoryNames}
        savedPreferences={savedDashboardPreferences}
        onChange={previewDashboardPreferences}
        onSave={saveDashboard}
        saving={isPending("save-dashboard")}
      />
          </>)}
          {category === "empresa" && (<>
      {isAdmin && <section className="lokal-panel p-4">
        <h2 className="lokal-stencil text-sm mb-3">Dados da empresa (impressão)</h2>
        <div className="grid md:grid-cols-2 gap-3">
          {STORE_FIELDS.map(([k, l]) => (
            <label key={k}><div className="text-[11px] font-mono text-neutral-500 mb-1">{l}</div>
              <input className="lm-input" value={s[k] || ""} onChange={(e) => setS({ ...s, [k]: e.target.value })} data-testid={`set-${k}`} />
            </label>
          ))}
        </div>
        <button className="lokal-btn-primary mt-3" onClick={saveStore} disabled={isPending("save-store")} data-testid="save-settings">
          {isPending("save-store") ? "SALVANDO..." : "SALVAR"}
        </button>
      </section>}
      {isAdmin && <section className="lokal-panel p-4 space-y-3" data-testid="order-number-settings">
        <div>
          <h2 className="lokal-stencil text-sm mb-1">Numeração dos pedidos</h2>
          <p className="text-xs text-neutral-500">Ajuste o número atual da sequência. O próximo pedido receberá o número informado mais 1. Não é possível usar um número menor que a sequência atual.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-mono">
            Número atual
            <input
              className="lm-input mt-1"
              type="number"
              min={currentOrderNumber || 0}
              step="1"
              value={currentOrderNumber}
              onChange={(event) => setCurrentOrderNumber(event.target.value)}
              aria-label="Número atual dos pedidos"
              data-testid="current-order-number"
            />
          </label>
          <button
            className="lokal-btn-primary"
            onClick={saveCurrentOrderNumber}
            disabled={currentOrderNumber === "" || isPending("order-number")}
            data-testid="save-order-number"
          >
            SALVAR NUMERAÇÃO
          </button>
        </div>
      </section>}
      {isAdmin && <section className="lokal-panel p-4 space-y-3" data-testid="fuel-price-settings">
        <div>
          <h2 className="lokal-stencil text-sm mb-1">Valor médio dos combustíveis</h2>
          <p className="text-xs text-neutral-500">Os valores serão sugeridos automaticamente nas viagens conforme o combustível selecionado.</p>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          {FUEL_TYPES.map((fuel) => (
            <label key={fuel} className="text-sm">
              {fuel} (R$/{fuel === "GNV" ? "m³" : "litro"})
              <input
                className="lm-input mt-1"
                type="number"
                min="0"
                step="0.01"
                value={s.fuel_prices?.[fuel] ?? DEFAULT_FUEL_PRICES[fuel]}
                onChange={(event) => setS({
                  ...s,
                  fuel_prices: { ...DEFAULT_FUEL_PRICES, ...s.fuel_prices, [fuel]: event.target.value },
                })}
                data-testid={`fuel-price-${fuel}`}
              />
            </label>
          ))}
        </div>
        <button className="lokal-btn-primary" onClick={saveFuelPrices} disabled={isPending("save-fuel-prices")} data-testid="save-fuel-prices">
          {isPending("save-fuel-prices") ? "SALVANDO..." : "SALVAR VALORES"}
        </button>
      </section>}
          </>)}
          {category === "usuarios" && (<>
      {isAdmin && <section className="lokal-panel p-4">
        <h2 className="lokal-stencil text-sm mb-1">Usuários e vendedores</h2>
        <p className="text-xs text-neutral-500 mb-3">Salvar sem mudar e-mail, perfil ou senha não derruba a sessão do usuário. Mudar qualquer um dos três exige novo login.</p>
        {isMobile ? (
          <div className="lm-cards mb-3" data-testid="users-cards">
            {users.map((u) => (
              <article key={u.id} className="lm-record-card">
                <div className="lm-record-head">
                  <span className="lm-record-title">{u.name}</span>
                  {u.pending && <span className="lm-record-badge warn">Aguardando privilégios</span>}
                </div>
                <div className="grid gap-2 mt-2">
                  <label><span className="text-[11px] font-head text-neutral-600">Login / e-mail</span>
                    <input className="lm-input mt-1" type="email" value={userEdits[u.id]?.email || ""}
                      onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], email: e.target.value } })} aria-label={`Login de ${u.name}`} /></label>
                  <label><span className="text-[11px] font-head text-neutral-600">Perfil</span>
                    <select className="lm-input mt-1" value={userEdits[u.id]?.role || u.role}
                      onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], role: e.target.value } })} aria-label={`Privilégios de ${u.name}`}>
                      <option value="visualizador">Somente visualização</option><option value="vendedor">Vendedor</option><option value="admin">Administrador</option>
                    </select></label>
                  <label><span className="text-[11px] font-head text-neutral-600">Vendedor vinculado</span>
                    <select className="lm-input mt-1" value={userEdits[u.id]?.vendor_id || ""}
                      disabled={(userEdits[u.id]?.role || u.role) !== "vendedor"}
                      onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], vendor_id: e.target.value } })}
                      aria-label={`Vendedor vinculado a ${u.name}`} data-testid={`user-vendor-${u.id}`}>
                      <option value="">— Nenhum —</option>
                      {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
                    </select></label>
                  <label><span className="text-[11px] font-head text-neutral-600">Nova senha (opcional)</span>
                    <input className="lm-input mt-1" type="password" placeholder="Mínimo 12 caracteres"
                      value={userEdits[u.id]?.password || ""} onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], password: e.target.value } })} aria-label={`Nova senha de ${u.name}`} /></label>
                </div>
                <div className="lm-record-foot">
                  <button className="lm-btn lm-btn-olive" onClick={() => updateUser(u.id)} disabled={isPending(`update-user:${u.id}`)} data-testid={`save-user-${u.id}`}>
                    {isPending(`update-user:${u.id}`) ? "Salvando..." : "Salvar"}
                  </button>
                  {u.id !== user.id && (
                    <button className="lm-card-act danger" onClick={() => delUser(u)} aria-label={`Excluir ${u.name}`} data-testid={`del-user-${u.email}`}><Trash2 size={16} /></button>
                  )}
                </div>
              </article>
            ))}
            {!users.length && <div className="lm-cards-empty">Nenhum usuário cadastrado.</div>}
          </div>
        ) : (
        <div className="overflow-x-auto">
        <table className="w-full text-sm table-mono mb-3">
          <thead className="bg-neutral-100 text-[11px]"><tr><th className="p-2 text-left">NOME</th><th className="text-left">LOGIN / E-MAIL</th><th className="text-left">PERFIL</th>{isAdmin && <><th className="text-left">VENDEDOR VINCULADO</th><th className="text-left">NOVA SENHA</th></>}<th></th></tr></thead>
          <tbody>{users.map((u) => (
            <tr key={u.id} className="border-t">
              <td className="p-2">{u.name}{u.pending && <span className="block text-[10px] text-amber-700">Aguardando privilégios</span>}</td>
              <td>{isAdmin ? <input className="border px-2 py-1 text-sm min-w-48" type="email" value={userEdits[u.id]?.email || ""}
                onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], email: e.target.value } })} aria-label={`Login de ${u.name}`} /> : u.email}</td>
              <td>{isAdmin ? <select className="border px-2 py-1 text-sm" value={userEdits[u.id]?.role || u.role}
                onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], role: e.target.value } })} aria-label={`Privilégios de ${u.name}`}>
                <option value="visualizador">Somente visualização</option><option value="vendedor">Vendedor</option><option value="admin">Administrador</option>
              </select> : u.role}</td>
              {isAdmin && <td><select
                className="border px-2 py-1 text-sm min-w-40"
                value={userEdits[u.id]?.vendor_id || ""}
                disabled={(userEdits[u.id]?.role || u.role) !== "vendedor"}
                onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], vendor_id: e.target.value } })}
                aria-label={`Vendedor vinculado a ${u.name}`}
                data-testid={`user-vendor-${u.id}`}
              >
                <option value="">— Nenhum —</option>
                {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
              </select></td>}
              {isAdmin && <td><input className="border px-2 py-1 text-sm min-w-40" type="password" placeholder="Opcional · mínimo 12"
                value={userEdits[u.id]?.password || ""} onChange={(e) => setUserEdits({ ...userEdits, [u.id]: { ...userEdits[u.id], password: e.target.value } })} aria-label={`Nova senha de ${u.name}`} /></td>}
              <td className="whitespace-nowrap">{isAdmin && <>
                <button className="text-green-800 p-1" onClick={() => updateUser(u.id)} disabled={isPending(`update-user:${u.id}`)} title="Salvar login e privilégios" data-testid={`save-user-${u.id}`}>
                  {isPending(`update-user:${u.id}`) ? "Salvando..." : "Salvar"}
                </button>
                {u.id !== user.id && <button className="text-red-700 p-1" onClick={() => delUser(u)} data-testid={`del-user-${u.email}`}><Trash2 size={13} /></button>}
              </>}</td></tr>
          ))}</tbody>
        </table>
        </div>
        )}
        {isAdmin ? (
          <div className="grid md:grid-cols-6 gap-2">
            <input className="lm-input" placeholder="Nome" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} data-testid="nu-name" />
            <input className="lm-input" placeholder="E-mail" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} data-testid="nu-email" />
            <input className="lm-input" type="password" placeholder="Senha · mínimo 12" minLength={12} value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} data-testid="nu-password" />
            <select className="lm-input" value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value, vendor_id: e.target.value === "vendedor" ? nu.vendor_id : "" })} data-testid="nu-role">
              <option value="visualizador">Somente visualização</option><option value="vendedor">Vendedor</option><option value="admin">Admin</option>
            </select>
            {nu.role === "vendedor" && <select className="lm-input" value={nu.vendor_id} onChange={(e) => setNu({ ...nu, vendor_id: e.target.value })} aria-label="Vendedor vinculado ao novo usuário" data-testid="nu-vendor">
              <option value="">— Vincular vendedor —</option>
              {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
            </select>}
            <button className="lokal-btn-primary" onClick={addUser} disabled={isPending("add-user")} data-testid="nu-save">
              {isPending("add-user") ? "ADICIONANDO..." : "ADICIONAR"}
            </button>
          </div>
        ) : <div className="text-xs font-mono text-neutral-500">Apenas administradores podem gerenciar usuários.</div>}
      </section>}
      {isAdmin && <section className="lokal-panel p-4 space-y-3" data-testid="registration-invitations">
        <div>
          <h2 className="lokal-stencil text-sm mb-1">Convites para cadastro</h2>
          <p className="text-xs text-neutral-500">Cada convite pode ser usado uma única vez. A nova conta começa somente com acesso de visualização.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-mono">Validade</label>
          <select className="lm-input" value={inviteDays} onChange={(e) => setInviteDays(Number(e.target.value))} data-testid="invite-expiration">
            {[1, 3, 7, 14, 30].map((days) => <option key={days} value={days}>{days} {days === 1 ? "dia" : "dias"}</option>)}
          </select>
          <button className="lokal-btn-primary" onClick={createInvite} disabled={isPending("create-invite")} data-testid="create-invite">
            {isPending("create-invite") ? "GERANDO..." : "GERAR CONVITE"}
          </button>
        </div>
        {createdInviteLink && <div className="flex flex-col sm:flex-row gap-2">
          <input className="lm-input flex-1 min-w-0" value={createdInviteLink} readOnly onFocus={(e) => e.target.select()} aria-label="Link do convite" data-testid="invite-link" />
          <button className="lokal-btn-primary" onClick={copyInviteLink} data-testid="copy-invite">COPIAR LINK</button>
        </div>}
        {isMobile ? (
          <div className="lm-cards" data-testid="invites-cards">
            {invitations.map((invite) => {
              const expired = new Date(invite.expires_at) <= new Date();
              const claimActive = invite.claimed_at && (Date.now() - new Date(invite.claimed_at).getTime()) < 15 * 60 * 1000;
              const status = invite.revoked_at ? "Revogado" : invite.used_at ? "Utilizado" : expired ? "Expirado" : claimActive ? "Cadastro em andamento" : "Ativo";
              const badge = status === "Ativo" ? "ok" : status === "Cadastro em andamento" ? "warn" : "late";
              return (
                <article key={invite.id} className="lm-record-card">
                  <div className="lm-record-head">
                    <span className="lm-record-title">Convite</span>
                    <span className={`lm-record-badge ${badge}`}>{status}</span>
                  </div>
                  <dl className="lm-record-fields">
                    <div className="lm-record-field"><dt>Criado</dt><dd>{new Date(invite.created_at).toLocaleString("pt-BR")}</dd></div>
                    <div className="lm-record-field"><dt>Validade</dt><dd>{new Date(invite.expires_at).toLocaleString("pt-BR")}</dd></div>
                  </dl>
                  {!invite.used_at && !invite.revoked_at && !expired && (
                    <div className="lm-record-foot">
                      <span />
                      <button className="lm-btn lm-btn-outline text-red-700" onClick={() => revokeInvite(invite.id)} data-testid={`revoke-invite-${invite.id}`}>Revogar</button>
                    </div>
                  )}
                </article>
              );
            })}
            {!invitations.length && <div className="lm-cards-empty">Nenhum convite gerado.</div>}
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm table-mono">
            <thead className="bg-neutral-100 text-[11px]"><tr><th className="p-2 text-left">CRIADO</th><th className="text-left">VALIDADE</th><th className="text-left">STATUS</th><th></th></tr></thead>
            <tbody>{invitations.map((invite) => {
              const expired = new Date(invite.expires_at) <= new Date();
              const claimActive = invite.claimed_at && (Date.now() - new Date(invite.claimed_at).getTime()) < 15 * 60 * 1000;
              const status = invite.revoked_at ? "Revogado" : invite.used_at ? "Utilizado" : expired ? "Expirado" : claimActive ? "Cadastro em andamento" : "Ativo";
              return <tr key={invite.id} className="border-t">
                <td className="p-2">{new Date(invite.created_at).toLocaleString("pt-BR")}</td>
                <td>{new Date(invite.expires_at).toLocaleString("pt-BR")}</td>
                <td>{status}</td>
                <td className="text-right">{!invite.used_at && !invite.revoked_at && !expired && <button className="text-red-700 p-1" onClick={() => revokeInvite(invite.id)} data-testid={`revoke-invite-${invite.id}`}>Revogar</button>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        )}
      </section>}
      <section className="lokal-panel p-4">
        <h2 className="lokal-stencil text-sm mb-3">Alterar minha senha</h2>
        <div className="grid md:grid-cols-3 gap-2">
          <input className="lm-input" type="password" placeholder="Senha atual" value={passwordChange.current_password}
            onChange={(e) => setPasswordChange({ ...passwordChange, current_password: e.target.value })} data-testid="current-password" />
          <input className="lm-input" type="password" placeholder="Nova senha · mínimo 12 caracteres" minLength={12} value={passwordChange.new_password}
            onChange={(e) => setPasswordChange({ ...passwordChange, new_password: e.target.value })} data-testid="new-password" />
          <button className="lokal-btn-primary" onClick={changeOwnPassword} disabled={!passwordChange.current_password || passwordChange.new_password.length < 12 || isPending("change-password")} data-testid="change-password">
            {isPending("change-password") ? "ALTERANDO..." : "ALTERAR SENHA"}
          </button>
        </div>
      </section>
          </>)}
          {category === "avisos" && (<>
      <section className="lokal-panel p-4 space-y-3" data-testid="browser-notification-settings">
        <div>
          <h2 className="lokal-stencil text-sm mb-1">Notificações neste aparelho</h2>
          <p className="text-xs text-neutral-500">
            Avisos na área de notificação do celular/computador, independentes do Google Agenda:
            pedido entregue ou retirado e entrada de estoque na hora; entregas agendadas, viagens
            programadas, quadro de avisos e revisões hoje/amanhã; resumo de pedidos pendentes
            em horário comercial. No iPhone/iPad, adicione o sistema à Tela de Início e permita
            notificações; no Android, permita as notificações do aplicativo instalado.
            No plano gratuito do servidor, a entrega pode atrasar quando a API estiver suspensa.
          </p>
          <p className="text-xs mt-2" data-testid="push-permission-status">
            {pushStatus?.subscribed
              ? "Ativas neste aparelho. "
              : "Ainda não ativadas neste aparelho. "}
            {pushPermissionLabel}.
            {pushStatus?.subscriptions > 1 && ` Você tem ${pushStatus.subscriptions} aparelhos/navegadores ativados.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!pushStatus?.subscribed ? (
            <button className="lm-btn lm-btn-olive" onClick={enablePushNotifications} disabled={isPending("enable-push") || !pushStatus?.configured} data-testid="enable-browser-notifications">
              <Bell size={15} />{isPending("enable-push") ? "ATIVANDO..." : "ATIVAR NESTE APARELHO"}
            </button>
          ) : (
            <>
              <button className="lm-btn lm-btn-olive" onClick={testPushNotification} disabled={isPending("test-push")} data-testid="test-browser-notifications">
                <Bell size={15} />{isPending("test-push") ? "ENVIANDO..." : "ENVIAR TESTE"}
              </button>
              <button className="lm-btn lm-btn-dark" onClick={disablePushNotifications} disabled={isPending("disable-push")} data-testid="disable-browser-notifications">
                {isPending("disable-push") ? "DESATIVANDO..." : "DESATIVAR NESTE APARELHO"}
              </button>
            </>
          )}
          {pushStatus && !pushStatus.configured && (
            <span className="self-center text-xs text-amber-700">
              O servidor ainda não tem as chaves de notificação configuradas
              {pushStatus.missing_configuration?.length > 0 && ` (${pushStatus.missing_configuration.join(", ")})`}.
              Sem isso nenhum aparelho recebe avisos.
            </span>
          )}
        </div>
        {pushStatus?.types?.length > 0 && (
          <div className="space-y-1" data-testid="push-preferences">
            <h3 className="lokal-stencil text-xs">O que você quer receber</h3>
            {pushStatus.types.map((type) => (
              <label key={type.id} className="flex items-start gap-3 py-2 border-b border-neutral-200/60 last:border-0 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-1 h-5 w-5 shrink-0"
                  checked={pushStatus.preferences?.[type.id] !== false}
                  disabled={isPending(`push-pref-${type.id}`)}
                  onChange={(event) => togglePushPreference(type.id, event.target.checked)}
                  data-testid={`push-pref-${type.id}`}
                />
                <span>
                  <span className="block text-sm font-medium">{type.label}</span>
                  <span className="block text-xs text-neutral-500">{type.description}</span>
                </span>
              </label>
            ))}
          </div>
        )}
      </section>
      <CustomNoticesSettings />
      {isAdmin && <section className="lokal-panel p-4 space-y-3" data-testid="google-calendar-settings">
        <div>
          <h2 className="lokal-stencil text-sm mb-1">Integração com Google Agenda</h2>
          <p className="text-xs text-neutral-500">
            Sincroniza eventos do dashboard, próximas revisões e lembretes diários dos pedidos em aberto.
            Eventos e revisões avisam um dia antes e no dia; pedidos pendentes avisam diariamente às 9h.
          </p>
        </div>
        {googleCalendar?.connected ? (
          <>
            <p className="text-sm">Conectado: <b>{googleCalendar.email || "Conta Google"}</b></p>
            {googleCalendar.last_sync_at && <p className="text-xs text-neutral-500">Última sincronização: {new Date(googleCalendar.last_sync_at).toLocaleString("pt-BR")}</p>}
            {googleCalendar.last_error && <p className="text-xs text-red-700">{googleCalendar.last_error}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="lm-btn lm-btn-olive" onClick={syncGoogleCalendar} disabled={isPending("google-calendar-sync")} data-testid="sync-google-calendar">
                <RefreshCw size={15} />{isPending("google-calendar-sync") ? "SINCRONIZANDO..." : "SINCRONIZAR AGORA"}
              </button>
              <button className="lm-btn lm-btn-dark" onClick={disconnectGoogleCalendar} disabled={isPending("google-calendar-disconnect")} data-testid="disconnect-google-calendar">
                DESCONECTAR
              </button>
              <button className="lm-btn lm-btn-dark" onClick={connectGoogleCalendar} data-testid="reauthorize-google-calendar">
                REAUTORIZAR GOOGLE
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs text-neutral-500">
              A conexão é autorizada pelo administrador em uma conta Google. Depois de conectar, o sistema sincroniza automaticamente enquanto a API estiver ativa.
            </p>
            {googleCalendar?.missing_configuration?.length > 0 && (
              <p className="text-xs text-amber-700">Configuração pendente no servidor: {googleCalendar.missing_configuration.join(", ")}</p>
            )}
            <button className="lm-btn lm-btn-olive" onClick={connectGoogleCalendar} disabled={!googleCalendar?.configured} data-testid="connect-google-calendar">
              <CalendarDays size={15} />CONECTAR GOOGLE AGENDA
            </button>
          </>
        )}
      </section>}
          </>)}
          {category === "backup" && (<>
      {isAdmin && <section className="lokal-panel p-4 space-y-3" data-testid="day-backups-settings">
        <div>
          <h2 className="lokal-stencil text-sm mb-1">Backups locais</h2>
          <p className="text-xs text-neutral-500">Os novos backups são gerados no fechamento e salvos neste computador, sem serem armazenados no banco. O aplicativo precisa estar aberto no fechamento automático das 19h.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {supportsBackupDirectoryPicker() ? (
            <button className="lm-btn lm-btn-dark" onClick={selectBackupDirectory} data-testid="choose-backup-directory">
              <FolderOpen size={14} />{backupDirectoryName ? "Alterar pasta destino" : "Escolher pasta destino"}
            </button>
          ) : (
            <p className="text-sm text-amber-800">Este navegador não permite escolher uma pasta pelo sistema. Os backups serão enviados para a pasta de downloads configurada no navegador.</p>
          )}
          {backupDirectoryName && (
            <>
              <span className="text-sm">Destino neste navegador: <strong>{backupDirectoryName}</strong></span>
              <button className="lm-btn lm-btn-outline" onClick={removeBackupDirectory}>Remover pasta</button>
            </>
          )}
          <button
            className="lm-btn lm-btn-olive"
            onClick={saveLocalBackupNow}
            disabled={savingLocalBackup}
            data-testid="save-local-backup-now"
          >
            <Download size={14} />{savingLocalBackup ? "SALVANDO..." : "Salvar backup agora"}
          </button>
        </div>
        {dayBackups.length ? (
          <>
            <p className="text-xs text-neutral-500">Backups antigos permanecem no servidor mesmo após o download. Exclua-os daqui para remover também os arquivos GridFS; os novos não são gravados no MongoDB.</p>
            <div className="space-y-2">
              {dayBackups.map((backup) => (
                <div key={backup.id} className="flex flex-wrap items-center justify-between gap-2 border rounded p-2">
                  <span className="text-sm">{(backup.day || "").split("-").reverse().join("/") || "Sem data"} · {new Date(backup.created_at).toLocaleString("pt-BR")} · {(Number(backup.size_bytes || 0) / 1024 / 1024).toFixed(2)} MB</span>
                  <div className="flex gap-2">
                    <button className="lm-btn lm-btn-dark" onClick={() => downloadBackup(backup)} data-testid={`download-backup-${backup.id}`}>
                      <Download size={14} />Salvar antigo no PC
                    </button>
                    <button
                      className="lm-btn lm-btn-outline text-red-700"
                      onClick={() => deleteBackup(backup)}
                      aria-label={`Excluir backup ${backup.filename}`}
                      data-testid={`delete-backup-${backup.id}`}
                    >
                      <Trash2 size={14} />Excluir
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
        <div className="border-t pt-3 space-y-2" data-testid="restore-backup-section">
          <h3 className="font-head text-sm">Restaurar a partir de um backup</h3>
          <p className="text-xs text-red-800">Esta ação substitui produtos, pedidos, usuários, configurações e os demais dados pelos dados do arquivo ZIP. Faça a restauração apenas com um backup deste sistema; antes da alteração, o estado atual será salvo localmente no computador.</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="file"
              accept=".zip,application/zip"
              onChange={(event) => setBackupFile(event.target.files?.[0] || null)}
              aria-label="Arquivo ZIP de backup"
              data-testid="restore-backup-file"
            />
            <button
              className="lm-btn lm-btn-dark"
              onClick={restoreBackup}
              disabled={!backupFile || restoringBackup || isPending("restore-backup")}
              data-testid="restore-backup-submit"
            >
              <Upload size={14} />{restoringBackup ? "Restaurando..." : "Restaurar backup"}
            </button>
          </div>
        </div>
      </section>}
      {isAdmin && <section className="lokal-panel p-4 space-y-3 border border-red-300" data-testid="data-reset-settings">
        <div>
          <h2 className="lokal-stencil text-sm mb-1 text-red-900">Limpeza de dados do sistema</h2>
          <p className="text-xs text-neutral-600">A limpeza é permanente. Contas de usuário, configurações e backups ZIP não serão apagados.</p>
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="data-reset-mode" value="all" checked={resetMode === "all"} onChange={() => setResetMode("all")} data-testid="reset-mode-all" />
            Zerar todos os dados operacionais
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="data-reset-mode" value="partial" checked={resetMode === "partial"} onChange={() => setResetMode("partial")} data-testid="reset-mode-partial" />
            Selecionar dados parciais
          </label>
        </div>
        {resetMode === "partial" && (
          <div className="grid sm:grid-cols-2 gap-2 border rounded p-3">
            {resetOptions.map((option) => (
              <label key={option.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedResetGroups.includes(option.id)}
                  onChange={(event) => setSelectedResetGroups((selected) => event.target.checked
                    ? [...selected, option.id]
                    : selected.filter((id) => id !== option.id))}
                  data-testid={`reset-group-${option.id}`}
                />
                <span>{option.label} <span className="text-xs text-neutral-500">({option.count})</span></span>
              </label>
            ))}
          </div>
        )}
        {resetMode === "all" && (
          <p className="text-xs text-neutral-500">
            {resetOptions.reduce((count, option) => count + option.count, 0)} registros estimados em {resetOptions.length} grupos operacionais.
          </p>
        )}
        <button
          className="px-4 py-2 rounded-sm bg-red-800 text-white disabled:opacity-50"
          onClick={resetSystemData}
          disabled={!resetOptions.length || (resetMode === "partial" && !selectedResetGroups.length) || isPending("reset-data")}
          data-testid="execute-data-reset"
        >
          APAGAR DADOS SELECIONADOS
        </button>
      </section>}
          </>)}
        </div>
      </div>
    </div>
  );
}
