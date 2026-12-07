import {
  groupPaymentsByTypeAndStatus,
  summarizePayments,
  summarizePaymentsByType,
} from "./expensePayments";

test("payment summary separates paid and pending totals", () => {
  expect(summarizePayments([
    { amount: 25, paid: true },
    { amount: 40, paid: false },
    { amount: 5 },
  ])).toEqual({ total: 70, paid: 25, pending: 45 });
});

test("payment summary shows each category separately", () => {
  expect(summarizePaymentsByType([
    { type: "INSUMO", amount: 25 },
    { type: "VIAGEM", amount: 40 },
    { type: "COMISSAO", amount: 5 },
  ], {
    INSUMO: "Insumo",
    VIAGEM: "Viagem",
    MANUTENCAO: "Manutenção",
    COMISSAO: "Comissão",
  })).toEqual([
    { type: "INSUMO", label: "Insumo", total: 25 },
    { type: "VIAGEM", label: "Viagem", total: 40 },
    { type: "MANUTENCAO", label: "Manutenção", total: 0 },
    { type: "COMISSAO", label: "Comissão", total: 5 },
  ]);
});

test("payment rows are grouped by category and split into pending and paid subtotals", () => {
  const groups = groupPaymentsByTypeAndStatus([
    { id: "supply-pending", type: "INSUMO", amount: 25, paid: false },
    { id: "supply-paid", type: "INSUMO", amount: 10, paid: true },
    { id: "trip-pending", type: "VIAGEM", amount: 40, paid: false },
  ], {
    INSUMO: "Insumo",
    VIAGEM: "Viagem",
  });

  expect(groups).toEqual([
    {
      type: "INSUMO",
      label: "Insumo",
      rows: [
        { id: "supply-pending", type: "INSUMO", amount: 25, paid: false },
        { id: "supply-paid", type: "INSUMO", amount: 10, paid: true },
      ],
      total: 35,
      statuses: [
        {
          paid: false,
          label: "Pendentes",
          rows: [{ id: "supply-pending", type: "INSUMO", amount: 25, paid: false }],
          total: 25,
        },
        {
          paid: true,
          label: "Pagos",
          rows: [{ id: "supply-paid", type: "INSUMO", amount: 10, paid: true }],
          total: 10,
        },
      ],
    },
    {
      type: "VIAGEM",
      label: "Viagem",
      rows: [{ id: "trip-pending", type: "VIAGEM", amount: 40, paid: false }],
      total: 40,
      statuses: [{
        paid: false,
        label: "Pendentes",
        rows: [{ id: "trip-pending", type: "VIAGEM", amount: 40, paid: false }],
        total: 40,
      }],
    },
  ]);
});
