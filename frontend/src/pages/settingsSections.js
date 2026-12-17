// Categorias (submenus) da tela de Configurações.
// Cada categoria agrupa seções afins; categorias só de admin somem para os
// demais perfis, e a categoria padrão é a primeira visível para o perfil.
export const SETTINGS_CATEGORIES = [
  {
    id: "aparencia",
    label: "Aparência",
    description: "Cores, fontes e o painel inicial (dashboard)",
    // Aparência é do sistema inteiro; visualizador não altera.
    roles: ["admin", "vendedor"],
  },
  {
    id: "empresa",
    label: "Empresa",
    description: "Dados da loja, numeração de pedidos e combustíveis",
    roles: ["admin"],
  },
  {
    id: "usuarios",
    label: "Usuários",
    description: "Usuários, convites de cadastro e sua senha",
    roles: ["admin", "vendedor", "visualizador"],
  },
  {
    id: "avisos",
    label: "Avisos",
    description: "Notificações no navegador e Google Agenda",
    roles: ["admin", "vendedor", "visualizador"],
  },
  {
    id: "backup",
    label: "Backup e dados",
    description: "Backups, restauração e limpeza de dados",
    roles: ["admin"],
  },
];

export const visibleSettingsCategories = (role) =>
  SETTINGS_CATEGORIES.filter((category) => category.roles.includes(role));

export const defaultSettingsCategory = (role) =>
  visibleSettingsCategories(role)[0]?.id || "usuarios";

// Mantém a categoria escolhida se ela continuar visível para o perfil;
// caso contrário volta para a padrão (ex.: sessão troca de admin p/ vendedor).
export const resolveSettingsCategory = (categoryId, role) => {
  const visible = visibleSettingsCategories(role);
  return visible.some((category) => category.id === categoryId)
    ? categoryId
    : defaultSettingsCategory(role);
};
