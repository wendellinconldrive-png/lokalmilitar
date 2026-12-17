import {
  SETTINGS_CATEGORIES,
  defaultSettingsCategory,
  resolveSettingsCategory,
  visibleSettingsCategories,
} from "./settingsSections";

describe("settingsSections", () => {
  test("admin vê todas as categorias, na ordem do submenu", () => {
    expect(visibleSettingsCategories(true).map((c) => c.id)).toEqual([
      "aparencia",
      "empresa",
      "usuarios",
      "avisos",
      "backup",
    ]);
  });

  test("não-admin não vê Empresa nem Backup e dados", () => {
    expect(visibleSettingsCategories(false).map((c) => c.id)).toEqual([
      "aparencia",
      "usuarios",
      "avisos",
    ]);
  });

  test("categoria padrão é Aparência para qualquer perfil", () => {
    expect(defaultSettingsCategory(true)).toBe("aparencia");
    expect(defaultSettingsCategory(false)).toBe("aparencia");
  });

  test("resolve mantém categoria visível e corrige categoria só de admin", () => {
    expect(resolveSettingsCategory("usuarios", false)).toBe("usuarios");
    expect(resolveSettingsCategory("backup", true)).toBe("backup");
    expect(resolveSettingsCategory("backup", false)).toBe("aparencia");
    expect(resolveSettingsCategory("inexistente", true)).toBe("aparencia");
    expect(resolveSettingsCategory(undefined, false)).toBe("aparencia");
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
