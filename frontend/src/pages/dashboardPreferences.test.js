import { DEFAULT_DASHBOARD_PREFERENCES, getVisibleDashboardGridPositions, mergeDashboardPreferences } from "./dashboardPreferences";

describe("dashboard announcements preferences", () => {
  it("shows announcements by default and preserves the explicit hidden setting", () => {
    expect(DEFAULT_DASHBOARD_PREFERENCES.show_announcements).toBe(true);
    expect(mergeDashboardPreferences({ show_announcements: false }).show_announcements).toBe(false);
    expect(mergeDashboardPreferences({}).show_announcements).toBe(true);
  });
});

describe("getVisibleDashboardGridPositions", () => {
  it("compacts visible cards while preserving their configured order", () => {
    const positions = getVisibleDashboardGridPositions(
      ["first", "hidden", "third", "fourth", "fifth"],
      ["first", "hidden", "third", "fourth", "fifth"],
      {
        first: { row: 1, column: 1 },
        hidden: { row: 1, column: 2 },
        third: { row: 1, column: 3 },
        fourth: { row: 1, column: 4 },
        fifth: { row: 2, column: 1 },
      },
      { hidden: false },
    );

    expect(positions).toEqual({
      first: { row: 1, column: 1 },
      third: { row: 1, column: 2 },
      fourth: { row: 1, column: 3 },
      fifth: { row: 1, column: 4 },
    });
  });
});

describe("dashboard colors single source", () => {
  it("keeps only the card text override and drops ignored stored colors", () => {
    const merged = mergeDashboardPreferences({
      card_text_customized: true,
      colors: { card_text: "#123456", background: "#000000", chart_line: "#111111" },
    });
    expect(merged.colors).toEqual({ card_text: "#123456" });
    expect(mergeDashboardPreferences({}).colors).toEqual({ card_text: "#222222" });
  });
});

import {
  dashboardItemIds,
  getDashboardGridPositions,
  gridPositionsFromOrder,
  moveDashboardItem,
  resetDashboardPreferences,
  resolveDashboardOrder,
  setDashboardGridPosition,
} from "./dashboardPreferences";

describe("seleção e ordem dos balões", () => {
  const itemIds = dashboardItemIds(["Fardamento", "Sem Categoria"]);

  it("lista os balões reais do dashboard, sem duplicar", () => {
    expect(itemIds).toEqual([
      "category:Fardamento",
      "category:Sem Categoria",
      "orders_today",
      "pending",
      "customers",
      "commission_month",
      "low_stock",
      "insumos",
      "maintenance",
      "chart",
    ]);
    expect(dashboardItemIds(["Fardamento", "Fardamento"])).toHaveLength(9);
  });

  it("seta troca a ordem e a posição na grade do PC juntas", () => {
    const preferences = {
      order: itemIds,
      grid_positions: gridPositionsFromOrder(itemIds, itemIds),
      visibility: { customers: false },
    };
    const moved = moveDashboardItem(preferences, itemIds, "pending", -1);
    expect(moved.order.slice(0, 4)).toEqual([
      "category:Fardamento",
      "category:Sem Categoria",
      "pending",
      "orders_today",
    ]);
    // Regressão: antes a seta trocava a posição do item com ele mesmo e
    // o dashboard do PC, que usa a grade, não mudava de ordem.
    expect(moved.grid_positions.pending).toEqual({ row: 1, column: 3 });
    expect(moved.grid_positions.orders_today).toEqual({ row: 1, column: 4 });
    expect(moved.visibility).toEqual({ customers: false });
    const visible = getVisibleDashboardGridPositions(
      moved.order, itemIds, moved.grid_positions, moved.visibility,
    );
    expect(visible.pending.column).toBeLessThan(visible.orders_today.column);
  });

  it("linha/coluna reposiciona e mantém lista e grade na mesma sequência", () => {
    const preferences = { order: itemIds, grid_positions: gridPositionsFromOrder(itemIds, itemIds) };
    const moved = setDashboardGridPosition(preferences, itemIds, "maintenance", "row", 1);
    const positionable = moved.order.filter((id) => id !== "chart");
    expect(moved.grid_positions).toEqual(gridPositionsFromOrder(moved.order, itemIds));
    expect(positionable.indexOf("maintenance")).toBeLessThan(positionable.indexOf("insumos"));
    expect(moved.order[moved.order.length - 1]).toBe("chart");
  });

  it("ordem salva vigente é preservada e balão novo entra no fim", () => {
    const saved = ["pending", "category:Fardamento", "pending", "category:Apagada"];
    expect(resolveDashboardOrder(saved, itemIds).slice(0, 2))
      .toEqual(["pending", "category:Fardamento"]);
    expect(resolveDashboardOrder(saved, itemIds)).toHaveLength(itemIds.length);
    expect(mergeDashboardPreferences({ order: saved }).order)
      .toEqual(["pending", "category:Fardamento", "category:Apagada"]);
  });

  it("restaurar padrão não apaga a cor própria do texto", () => {
    const reset = resetDashboardPreferences({
      visibility: { pending: false },
      order: [...itemIds].reverse(),
      card_text_customized: true,
      colors: { card_text: "#123456" },
      chart_type: "barras",
    }, itemIds);
    expect(reset.visibility).toEqual({});
    expect(reset.order).toEqual(itemIds);
    expect(reset.card_text_customized).toBe(true);
    expect(reset.colors).toEqual({ card_text: "#123456" });
    expect(reset.chart_type).toBe("linha");
  });

  it("normaliza visibilidade e posições inválidas gravadas", () => {
    const merged = mergeDashboardPreferences({
      visibility: { pending: false, customers: "sim" },
      grid_positions: {
        pending: { row: 1, column: 2 },
        customers: { row: 0, column: 9 },
      },
    });
    expect(merged.visibility).toEqual({ pending: false });
    expect(merged.grid_positions).toEqual({ pending: { row: 1, column: 2 } });
  });
});
