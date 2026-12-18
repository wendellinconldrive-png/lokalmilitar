// Detalhamento por combustível de uma viagem (gasolina + GNV etc.).
// Prioriza os abastecimentos registrados; cai para fuel_quantities e,
// por fim, para o combustível principal de viagens antigas.
export const tripFuelBreakdown = (trip) => {
  const byFuel = new Map();
  (trip?.fuelings || []).forEach((fueling) => {
    const fuel = fueling.fuel_type || trip.fuel_type;
    if (!fuel) return;
    const current = byFuel.get(fuel) || {
      fuel, amount: 0, quantity: 0, unit: fuel === "GNV" ? "m³" : "L",
    };
    current.amount += Number(fueling.amount || 0);
    current.quantity += Number(fueling.quantity || 0);
    byFuel.set(fuel, current);
  });
  if (!byFuel.size) {
    Object.entries(trip?.fuel_quantities || {}).forEach(([fuel, value]) => {
      byFuel.set(fuel, {
        fuel,
        amount: Number(value.amount || 0),
        quantity: Number(value.quantity || 0),
        unit: value.unit || (fuel === "GNV" ? "m³" : "L"),
      });
    });
  }
  if (!byFuel.size && trip?.fuel_type) {
    byFuel.set(trip.fuel_type, {
      fuel: trip.fuel_type,
      amount: Number(trip.fuel_cost || 0),
      quantity: Number(trip.fuel_quantity ?? trip.fuel_liters ?? 0),
      unit: trip.fuel_quantity_unit || (trip.fuel_type === "GNV" ? "m³" : "L"),
    });
  }
  return [...byFuel.values()].map((item) => ({
    ...item,
    amount: Math.round(item.amount * 100) / 100,
    quantity: Math.round(item.quantity * 100) / 100,
  }));
};

export const tripTotalCost = (trip) => Math.round((
  Number(trip?.fuel_cost || 0)
  + Number(trip?.toll_cost || 0)
  + Number(trip?.daily_allowance || 0)
  + Number(trip?.amount || 0)
) * 100) / 100;
