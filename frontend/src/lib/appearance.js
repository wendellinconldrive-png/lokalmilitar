// Fonte única da verdade da aparência do sistema.
//
// Antes existiam três lugares disputando as mesmas cores: `background_color`
// e `panel_color` soltos nas configurações, o objeto `theme` e as cores
// gravadas em `dashboard_preferences.colors` (que o Dashboard ignorava).
// Este módulo concentra padrões, validação e a lista de controles: cada
// propriedade visual tem exatamente um controle e um valor vigente.
// Os nomes gravados no servidor não mudam, para a aparência atual de
// produção continuar exatamente a mesma depois da correção.

import { normalizeScreensaver } from "./screensaver";

export const DEFAULT_BACKGROUND_COLOR = "#F5F0E6";
export const DEFAULT_PANEL_COLOR = "#FBF9F4";

export const DEFAULT_THEME = {
  font_head: "Oswald", font_body: "Barlow", title_color: "#111111",
  primary_color: "#4B5320", accent_color: "#B8860B", sidebar_color: "#111111",
  text_color: "#222222", muted_text_color: "#666666", border_color: "#D9D2C3",
  input_bg: "#FFFFFF", input_text: "#111111", sidebar_text: "#E6E6E6",
  button_text: "#FFFFFF", chip_color: "#E8E2D5",
  card_header_bg: "#111111", card_header_text: "#E9DFC6",
  card_header_metallic: false,
  card_header_gradient_start: "#4B5320",
  card_header_gradient_middle: "#FFFFFF",
  card_header_gradient_end: "#B8860B",
};

export const HEAD_FONTS = ["Oswald", "Bebas Neue", "Barlow Condensed", "Teko", "Black Ops One", "Saira Stencil One", "Rajdhani", "Roboto Condensed", "Archivo"];
export const BODY_FONTS = ["Barlow", "IBM Plex Sans", "Source Sans 3", "Nunito Sans", "Roboto Condensed", "Archivo", "Rajdhani"];

// Cada cor do tema aparece uma única vez, agrupada pelo que ela pinta.
// "Cartões e janelas" (panel_color) e "Etiquetas" (chip_color) são
// propriedades diferentes; os rótulos antigos chamavam as duas de "balões".
export const THEME_COLOR_GROUPS = [
  {
    id: "textos",
    label: "Textos e campos",
    fields: [
      ["title_color", "Títulos"],
      ["text_color", "Textos"],
      ["muted_text_color", "Textos secundários"],
      ["border_color", "Contornos e divisórias"],
      ["input_bg", "Fundo dos campos"],
      ["input_text", "Texto dos campos"],
    ],
  },
  {
    id: "botoes",
    label: "Botões, destaques e etiquetas",
    fields: [
      ["primary_color", "Botões principais e seleção"],
      ["button_text", "Texto dos botões principais"],
      ["accent_color", "Destaques e detalhes"],
      ["chip_color", "Etiquetas"],
    ],
  },
  {
    id: "menu-cabecalhos",
    label: "Menu lateral e cabeçalhos de cartões",
    fields: [
      ["sidebar_color", "Fundo do menu lateral"],
      ["sidebar_text", "Texto do menu lateral"],
      ["card_header_bg", "Fundo dos cabeçalhos de cartões"],
      ["card_header_text", "Texto dos cabeçalhos de cartões"],
    ],
  },
];

export const THEME_COLOR_KEYS = THEME_COLOR_GROUPS.flatMap((group) => group.fields.map(([key]) => key));
export const GRADIENT_COLOR_KEYS = [
  "card_header_gradient_start",
  "card_header_gradient_middle",
  "card_header_gradient_end",
];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const isHexColor = (value) => typeof value === "string" && HEX_COLOR.test(value);

// Normaliza para #RRGGBB maiúsculo; valor inválido cai no padrão da
// propriedade (antes ele era aplicado cru e o navegador ignorava a cor).
export const normalizeHexColor = (value, fallback) => (
  isHexColor(value) ? value.toUpperCase() : fallback
);

export function normalizeTheme(theme) {
  const source = theme && typeof theme === "object" && !Array.isArray(theme) ? theme : {};
  const normalized = { ...DEFAULT_THEME };
  for (const key of [...THEME_COLOR_KEYS, ...GRADIENT_COLOR_KEYS]) {
    normalized[key] = normalizeHexColor(source[key], DEFAULT_THEME[key]);
  }
  normalized.font_head = HEAD_FONTS.includes(source.font_head) ? source.font_head : DEFAULT_THEME.font_head;
  normalized.font_body = BODY_FONTS.includes(source.font_body) ? source.font_body : DEFAULT_THEME.font_body;
  normalized.card_header_metallic = source.card_header_metallic === true;
  return normalized;
}

// Aparência completa a partir do que está gravado (servidor ou navegador).
// Valores vigentes válidos são preservados como estão: nada é resetado.
export function normalizeAppearance(settings) {
  const source = settings && typeof settings === "object" ? settings : {};
  return {
    background_color: normalizeHexColor(source.background_color, DEFAULT_BACKGROUND_COLOR),
    panel_color: normalizeHexColor(source.panel_color, DEFAULT_PANEL_COLOR),
    theme: normalizeTheme(source.theme),
    screensaver: normalizeScreensaver(source.screensaver),
  };
}

export const DEFAULT_APPEARANCE = normalizeAppearance(null);

// Payload único de salvamento: fundo, janelas e tema sempre juntos, para
// um salvar nunca reverter o outro.
export function appearancePayload(appearance) {
  const normalized = normalizeAppearance(appearance);
  return {
    background_color: normalized.background_color,
    panel_color: normalized.panel_color,
    theme: normalized.theme,
    screensaver: normalized.screensaver,
  };
}

export const sameAppearance = (first, second) => (
  JSON.stringify(appearancePayload(first)) === JSON.stringify(appearancePayload(second))
);

export function readableTextColor(hex) {
  const channels = String(hex || "").match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (!channels) return "#111111";
  const luminance = channels.slice(1).reduce((sum, value, index) => {
    const channel = parseInt(value, 16) / 255;
    return sum + channel * [0.299, 0.587, 0.114][index];
  }, 0);
  return luminance > 0.58 ? "#111111" : "#F2EEE6";
}

export function cardHeaderBackground(theme) {
  const normalized = normalizeTheme(theme);
  if (!normalized.card_header_metallic) return normalized.card_header_bg;
  const start = normalized.card_header_gradient_start;
  const middle = normalized.card_header_gradient_middle;
  const end = normalized.card_header_gradient_end;
  return `linear-gradient(115deg, ${start} 0%, color-mix(in srgb, ${start} 65%, ${middle}) 18%, ${end} 40%, color-mix(in srgb, ${end} 40%, ${middle}) 52%, ${start} 72%, ${end} 100%)`;
}

// Variáveis CSS derivadas da aparência: um valor vigente por propriedade.
export function appearanceCssVariables(appearance) {
  const { background_color: bg, panel_color: panel, theme } = normalizeAppearance(appearance);
  return {
    "--system-bg-color": bg,
    "--panel-bg": panel,
    "--cream": panel,
    "--panel-fg": readableTextColor(panel),
    "--font-head": `'${theme.font_head}', sans-serif`,
    "--font-body": `'${theme.font_body}', sans-serif`,
    "--title-color": theme.title_color,
    "--olive": theme.primary_color,
    "--gold": theme.accent_color,
    "--sidebar-bg": theme.sidebar_color,
    "--system-text-color": theme.text_color,
    "--muted-text-color": theme.muted_text_color,
    "--line": theme.border_color,
    "--input-bg": theme.input_bg,
    "--input-text": theme.input_text,
    "--sidebar-text": theme.sidebar_text,
    "--button-text": theme.button_text,
    "--chip": theme.chip_color,
    "--card-header-bg": theme.card_header_bg,
    "--card-header-background": cardHeaderBackground(theme),
    "--card-header-text": theme.card_header_text,
  };
}
