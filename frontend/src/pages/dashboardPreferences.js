export const DASHBOARD_KPIS = [
  { id: "orders_today", label: "Pedidos hoje" },
  { id: "pending", label: "Pedidos pendentes" },
  { id: "customers", label: "Clientes" },
  { id: "commission_month", label: "Comissão do mês" },
  { id: "low_stock", label: "Estoque baixo" },
  { id: "insumos", label: "Gastos insumos (mês)" },
  { id: "maintenance", label: "Manutenção veículo" },
];

// As cores do dashboard vêm da Aparência (fundo, cartões, contornos,
// botões e destaques). A única cor própria é o texto dos cartões, e só
// quando card_text_customized está ligado; as demais cores que ficavam
// gravadas aqui eram ignoradas pela tela e foram removidas.
export const DASHBOARD_COLORS = {
  card_text: "#222222",
};

export const DEFAULT_DASHBOARD_PREFERENCES = {
  visibility: {},
  order: [],
  grid_positions: {},
  card_text_customized: false,
  chart_type: "linha",
  chart_days: 7,
  show_announcements: true,
  colors: DASHBOARD_COLORS,
};

const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const sanitizeOrder = (order) => {
  if (!Array.isArray(order)) return [];
  return [...new Set(order.filter((id) => typeof id === "string" && id))];
};

const sanitizeVisibility = (visibility) => {
  if (!isPlainObject(visibility)) return {};
  return Object.fromEntries(
    Object.entries(visibility).filter(([, visible]) => typeof visible === "boolean"),
  );
};

const sanitizeGridPositions = (positions) => {
  if (!isPlainObject(positions)) return {};
  return Object.fromEntries(
    Object.entries(positions).flatMap(([id, position]) => {
      const row = Number(position?.row);
      const column = Number(position?.column);
      return Number.isSafeInteger(row) && row > 0
        && Number.isSafeInteger(column) && column >= 1 && column <= 4
        ? [[id, { row, column }]]
        : [];
    }),
  );
};

export function mergeDashboardPreferences(value) {
  if (!isPlainObject(value)) {
    return {
      ...DEFAULT_DASHBOARD_PREFERENCES,
      visibility: {},
      order: [],
      grid_positions: {},
      colors: { ...DASHBOARD_COLORS },
    };
  }
  return {
    visibility: sanitizeVisibility(value.visibility),
    order: sanitizeOrder(value.order),
    grid_positions: sanitizeGridPositions(value.grid_positions),
    card_text_customized: value.card_text_customized === true,
    chart_type: value.chart_type === "barras" ? "barras" : "linha",
    chart_days: [7, 14, 30].includes(value.chart_days) ? value.chart_days : 7,
    show_announcements: value.show_announcements !== false,
    colors: { card_text: value.colors?.card_text || DASHBOARD_COLORS.card_text },
  };
}

// IDs dos balões na mesma fonte que o Dashboard usa: os nomes dos cartões
// de categoria que realmente aparecem (totals_by_cat), os KPIs e o gráfico.
// Antes a tela listava todas as categorias cadastradas, inclusive
// subcategorias sem cartão, e não listava "Sem Categoria": marcar ou
// desmarcar esses itens não mudava nada no dashboard.
export function dashboardItemIds(categoryNames = []) {
  return [...new Set([
    ...categoryNames.filter((name) => typeof name === "string" && name)
      .map((name) => `category:${name}`),
    ...DASHBOARD_KPIS.map(({ id }) => id),
    "chart",
  ])];
}

// Ordem vigente: a salva, sem ids que não existem mais, com balões novos
// no fim. Valores salvos hoje produzem exatamente esta ordem até o
// usuário ordenar de novo.
export function resolveDashboardOrder(order, itemIds) {
  const saved = sanitizeOrder(order).filter((id) => itemIds.includes(id));
  return [...saved, ...itemIds.filter((id) => !saved.includes(id))];
}

// A grade do PC (4 colunas) é derivada da ordem: uma fonte da verdade só.
// Antes ordem e posições de grade eram gravadas separadas e as setas
// trocavam a ordem sem trocar a posição (o item trocado era ele mesmo),
// então no PC o dashboard não mudava de ordem.
export function gridPositionsFromOrder(order, itemIds) {
  const positionable = resolveDashboardOrder(order, itemIds)
    .filter((id) => id !== "chart");
  return Object.fromEntries(positionable.map((id, index) => [
    id,
    { row: Math.floor(index / 4) + 1, column: (index % 4) + 1 },
  ]));
}

export function moveDashboardItem(preferences, itemIds, id, offset) {
  const current = mergeDashboardPreferences(preferences);
  const order = resolveDashboardOrder(current.order, itemIds);
  const index = order.indexOf(id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= order.length) return current;
  const nextOrder = [...order];
  [nextOrder[index], nextOrder[target]] = [nextOrder[target], nextOrder[index]];
  return {
    ...current,
    order: nextOrder,
    grid_positions: gridPositionsFromOrder(nextOrder, itemIds),
  };
}

export function setDashboardGridPosition(preferences, itemIds, id, field, value) {
  const current = mergeDashboardPreferences(preferences);
  const order = resolveDashboardOrder(current.order, itemIds);
  const positions = getDashboardGridPositions(order, itemIds, current.grid_positions);
  if (!positions[id] || !["row", "column"].includes(field)) return current;
  const target = { ...positions[id], [field]: Number(value) };
  if (!Number.isSafeInteger(target.row) || target.row < 1
    || !Number.isSafeInteger(target.column) || target.column < 1 || target.column > 4) {
    return current;
  }
  const occupant = Object.entries(positions).find(([otherId, position]) =>
    otherId !== id && position.row === target.row && position.column === target.column,
  )?.[0];
  const nextPositions = { ...positions, [id]: target };
  if (occupant) nextPositions[occupant] = positions[id];
  const sortedPositionable = itemIds
    .filter((itemId) => itemId !== "chart")
    .sort((firstId, secondId) => {
      const first = nextPositions[firstId];
      const second = nextPositions[secondId];
      return first.row - second.row || first.column - second.column;
    });
  // O gráfico mantém o lugar dele na ordem; os balões ocupam os demais
  // lugares na sequência da grade escolhida.
  let cursor = 0;
  const nextOrder = order.map((itemId) => (
    itemId === "chart" ? itemId : sortedPositionable[cursor++]
  ));
  return {
    ...current,
    order: nextOrder,
    grid_positions: gridPositionsFromOrder(nextOrder, itemIds),
  };
}

// Restaurar o padrão dos balões não apaga a cor própria do texto: ela é
// da Aparência e só sai no "Restaurar padrão" de lá (ou desligando a
// opção). Continua sendo prévia até salvar.
export function resetDashboardPreferences(preferences, itemIds) {
  const current = mergeDashboardPreferences(preferences);
  return {
    ...DEFAULT_DASHBOARD_PREFERENCES,
    visibility: {},
    order: [...itemIds],
    grid_positions: gridPositionsFromOrder(itemIds, itemIds),
    card_text_customized: current.card_text_customized,
    colors: { ...current.colors },
  };
}

export function getDashboardGridPositions(order, itemIds, configuredPositions = {}) {
  const positions = {};
  const occupied = new Set();
  const orderedItems = order.filter((id) => id !== "chart" && itemIds.includes(id));
  const remainingItems = itemIds.filter((id) => id !== "chart" && !orderedItems.includes(id));

  for (const id of [...orderedItems, ...remainingItems]) {
    const configured = configuredPositions[id];
    const row = Number(configured?.row);
    const column = Number(configured?.column);
    const valid = Number.isSafeInteger(row) && row > 0
      && Number.isSafeInteger(column) && column >= 1 && column <= 4
      && !occupied.has(`${row}:${column}`);
    if (valid) {
      positions[id] = { row, column };
      occupied.add(`${row}:${column}`);
      continue;
    }

    let index = 0;
    while (occupied.has(`${Math.floor(index / 4) + 1}:${(index % 4) + 1}`)) index += 1;
    const fallback = { row: Math.floor(index / 4) + 1, column: (index % 4) + 1 };
    positions[id] = fallback;
    occupied.add(`${fallback.row}:${fallback.column}`);
  }
  return positions;
}

export function getVisibleDashboardGridPositions(order, itemIds, configuredPositions = {}, visibility = {}) {
  const positions = getDashboardGridPositions(order, itemIds, configuredPositions);
  const visibleItems = itemIds
    .filter((id) => id !== "chart" && visibility[id] !== false)
    .sort((firstId, secondId) => {
      const first = positions[firstId];
      const second = positions[secondId];
      return first.row - second.row || first.column - second.column;
    });

  return Object.fromEntries(visibleItems.map((id, index) => [
    id,
    { row: Math.floor(index / 4) + 1, column: (index % 4) + 1 },
  ]));
}
