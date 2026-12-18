import { formatRouteKm, selectDeliveryRouteOrders } from "./deliveryRoute";

describe("rota do dia", () => {
  const today = "2026-12-18";
  const orders = [
    { id: "1", status: "Separado", delivery_type: "ENTREGA", expected_date: "2026-12-18" },
    { id: "2", status: "Anotado", delivery_type: "", expected_date: "" },
    { id: "3", status: "Anotado", delivery_type: "ENTREGA", expected_date: "2026-12-17" },
    { id: "4", status: "Anotado", delivery_type: "ENTREGA", expected_date: "2026-12-19" },
    { id: "5", status: "Entregue", delivery_type: "ENTREGA", expected_date: "2026-12-18" },
    { id: "6", status: "Separado", delivery_type: "RETIRADA", expected_date: "2026-12-18" },
    { id: "7", status: "Cancelado", delivery_type: "ENTREGA", expected_date: "2026-12-18" },
    { id: "8", status: "Separado", delivery_type: "A_PE", expected_date: "2026-12-18" },
    { id: "9", status: "Separado", delivery_type: "UBER", expected_date: "2026-12-18" },
  ];

  test("seleciona só entregas pendentes de hoje ou atrasadas", () => {
    expect(selectDeliveryRouteOrders(orders, today).map((order) => order.id))
      .toEqual(["1", "2", "3"]);
  });

  test("formata km com duas casas", () => {
    expect(formatRouteKm(12.3)).toBe("12,30 km");
    expect(formatRouteKm(0)).toBe("0,00 km");
  });
});
