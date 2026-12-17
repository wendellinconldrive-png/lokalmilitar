// Categorias (submenus) da tela de Configurações.
// Cada categoria agrupa seções afins; categorias só de admin somem para os
// demais perfis, e a categoria padrão é a primeira visível para o perfil.
export const SETTINGS_CATEGORIES = [
  {
    id: "aparencia",
    label: "Aparência",
    description: "Cores, fontes e o painel inicial (dashboard)",
    adminOnly: false,
  },
  {
    id: "empresa",
    label: "Empresa",
    description: "Dados da loja, numeração de pedidos e combustíveis",
    adminOnly: true,
  },
  {
    id: "usuarios",
    label: "Usuários",
    description: "Usuários, convites de cadastro e sua senha",
    adminOnly: false,
  },
  {
    id: "avisos",
    label: "Avisos",
    description: "Notificações no navegador e Google Agenda",
    adminOnly: false,
  },
  {
    id: "backup",
    label: "Backup e dados",
    description: "Backups, restauração e limpeza de dados",
    adminOnly: true,
  },
];

export const visibleSettingsCategories = (isAdmin) =>
  SETTINGS_CATEGORIES.filter((category) => isAdmin || !category.adminOnly);

export const defaultSettingsCategory = (isAdmin) =>
  visibleSettingsCategories(isAdmin)[0]?.id || "aparencia";

// Mantém a categoria escolhida se ela continuar visível para o perfil;
// caso contrário volta para a padrão (ex.: sessão troca de admin p/ vendedor).
export const resolveSettingsCategory = (categoryId, isAdmin) => {
  const visible = visibleSettingsCategories(isAdmin);
  return visible.some((category) => category.id === categoryId)
    ? categoryId
    : defaultSettingsCategory(isAdmin);
};
