import {
  DEFAULT_APPEARANCE,
  DEFAULT_THEME,
  THEME_COLOR_GROUPS,
  THEME_COLOR_KEYS,
  appearanceCssVariables,
  appearancePayload,
  cardHeaderBackground,
  normalizeAppearance,
  normalizeTheme,
  sameAppearance,
} from "./appearance";

describe("appearance single source of truth", () => {
  it("has exactly one control per theme color, with no duplicated label", () => {
    expect(new Set(THEME_COLOR_KEYS).size).toBe(THEME_COLOR_KEYS.length);
    const labels = THEME_COLOR_GROUPS.flatMap((group) => group.fields.map(([, label]) => label));
    expect(new Set(labels).size).toBe(labels.length);
    // "balões" era o rótulo de duas cores diferentes (janelas e etiquetas).
    expect(labels.some((label) => label.toLowerCase().includes("balões"))).toBe(false);
  });

  it("preserves the current saved appearance exactly as it is", () => {
    const saved = {
      background_color: "#e6f0ff",
      panel_color: "#EDE4D0",
      theme: { ...DEFAULT_THEME, primary_color: "#123456", font_head: "Teko", card_header_metallic: true },
    };
    const normalized = normalizeAppearance(saved);
    expect(normalized.background_color).toBe("#E6F0FF");
    expect(normalized.panel_color).toBe("#EDE4D0");
    expect(normalized.theme.primary_color).toBe("#123456");
    expect(normalized.theme.font_head).toBe("Teko");
    expect(normalized.theme.card_header_metallic).toBe(true);
    expect(sameAppearance(saved, normalized)).toBe(true);
  });

  it("falls back per property when a saved value is invalid, without resetting the rest", () => {
    const normalized = normalizeAppearance({
      background_color: "azul",
      panel_color: "#1E1E1E",
      theme: { primary_color: "verde", accent_color: "#abcdef", font_body: "Comic Sans", extra_key: "#000000" },
    });
    expect(normalized.background_color).toBe(DEFAULT_APPEARANCE.background_color);
    expect(normalized.panel_color).toBe("#1E1E1E");
    expect(normalized.theme.primary_color).toBe(DEFAULT_THEME.primary_color);
    expect(normalized.theme.accent_color).toBe("#ABCDEF");
    expect(normalized.theme.font_body).toBe(DEFAULT_THEME.font_body);
    expect(normalized.theme).not.toHaveProperty("extra_key");
  });

  it("saves background, panels and theme in one payload", () => {
    const payload = appearancePayload({
      background_color: "#FFFFFF",
      panel_color: "#F0F0F0",
      theme: { chip_color: "#111111" },
    });
    expect(Object.keys(payload).sort()).toEqual(["background_color", "panel_color", "screensaver", "theme"]);
    expect(payload.theme.chip_color).toBe("#111111");
    expect(payload.theme.primary_color).toBe(DEFAULT_THEME.primary_color);
  });

  it("derives one CSS variable per visual property from the same values", () => {
    const variables = appearanceCssVariables({
      background_color: "#E6FFE6",
      panel_color: "#1E1E1E",
      theme: { chip_color: "#ABCDEF" },
    });
    expect(variables["--system-bg-color"]).toBe("#E6FFE6");
    expect(variables["--panel-bg"]).toBe("#1E1E1E");
    expect(variables["--cream"]).toBe("#1E1E1E");
    expect(variables["--panel-fg"]).toBe("#F2EEE6");
    expect(variables["--chip"]).toBe("#ABCDEF");
  });

  it("uses the solid header color unless the metallic gradient is on", () => {
    expect(cardHeaderBackground({ card_header_bg: "#123456" })).toBe("#123456");
    const gradient = cardHeaderBackground({
      card_header_metallic: true,
      card_header_gradient_start: "#111111",
      card_header_gradient_middle: "#222222",
      card_header_gradient_end: "#333333",
    });
    expect(gradient).toContain("linear-gradient");
    expect(gradient).toContain("#111111");
    expect(gradient).toContain("#333333");
  });

  it("normalizes a missing theme to the defaults", () => {
    expect(normalizeTheme(null)).toEqual(DEFAULT_THEME);
    expect(normalizeTheme("tema")).toEqual(DEFAULT_THEME);
  });
});
