import { tripFuelBreakdown, tripTotalCost } from "./tripReport";

describe("relatório de viagem com dois combustíveis", () => {
  const trip = {
    fuel_type: "Gasolina",
    fuel_cost: 34,
    toll_cost: 12.5,
    daily_allowance: 50,
    amount: 20,
    fuelings: [
      { fuel_type: "Gasolina", amount: 14, quantity: 2.33 },
      { fuel_type: "GNV", amount: 20, quantity: 10 },
    ],
  };

  test("mostra gasolina e GNV com quantidade e valor de cada um", () => {
    expect(tripFuelBreakdown(trip)).toEqual([
      { fuel: "Gasolina", amount: 14, quantity: 2.33, unit: "L" },
      { fuel: "GNV", amount: 20, quantity: 10, unit: "m³" },
    ]);
  });

  test("total fecha: combustíveis + pedágios + diária + outros", () => {
    const fuels = tripFuelBreakdown(trip).reduce((sum, item) => sum + item.amount, 0);
    expect(fuels).toBe(trip.fuel_cost);
    expect(tripTotalCost(trip)).toBe(116.5);
  });
});
