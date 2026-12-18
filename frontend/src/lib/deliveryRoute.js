// Pedidos que entram na rota do dia: pendentes de entrega (anotados ou
// separados), previstos para hoje ou atrasados, sem retirada/correio.
export const selectDeliveryRouteOrders = (orders, today) => (orders || []).filter((order) => {
  if (!["Anotado", "Separado"].includes(order.status)) return false;
  if (order.delivery_type && order.delivery_type !== "ENTREGA") return false;
  const expected = order.expected_date ? String(order.expected_date).slice(0, 10) : "";
  return !expected || expected <= today;
});

export const formatRouteKm = (value) =>
  `${Number(value || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km`;
