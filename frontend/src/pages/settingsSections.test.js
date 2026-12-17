import {
  SETTINGS_CATEGORIES,
  defaultSettingsCategory,
  resolveSettingsCategory,
  visibleSettingsCategories,
} from "./settingsSections";

describe("settingsSections", () => {
  test("admin vê todas as categorias, na ordem do submenu", () => {
    expect(visibleSettingsCategories("admin").map((c) => c.id)).toEqual([
      "aparencia",
      "empresa",
      "usuarios",
      "avisos",
      "backup",
    ]);
  });

  test("vendedor não vê Empresa nem Backup e dados", () => {
    expect(visibleSettingsCategories("vendedor").map((c) => c.id)).toEqual([
      "aparencia",
      "usuarios",
      "avisos",
    ]);
  });

  test("visualizador vê só Usuários (senha) e Avisos", () => {
    expect(visibleSettingsCategories("visualizador").map((c) => c.id)).toEqual([
      "usuarios",
      "avisos",
    ]);
  });

  test("categoria padrão é Aparência para qualquer perfil", () => {
    expect(defaultSettingsCategory("admin")).toBe("aparencia");
    expect(defaultSettingsCategory("vendedor")).toBe("aparencia");
    expect(defaultSettingsCategory("visualizador")).toBe("usuarios");
  });

  test("resolve mantém categoria visível e corrige categoria só de admin", () => {
    expect(resolveSettingsCategory("usuarios", "vendedor")).toBe("usuarios");
    expect(resolveSettingsCategory("backup", "admin")).toBe("backup");
    expect(resolveSettingsCategory("backup", "vendedor")).toBe("aparencia");
    expect(resolveSettingsCategory("inexistente", "admin")).toBe("aparencia");
    expect(resolveSettingsCategory(undefined, "visualizador")).toBe("usuarios");
  });

  test("ids são únicos e todo item tem rótulo e descrição", () => {
    const ids = SETTINGS_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const category of SETTINGS_CATEGORIES) {
      expect(category.label.length).toBeGreaterThan(0);
      expect(category.description.length).toBeGreaterThan(0);
    }
  });
});
