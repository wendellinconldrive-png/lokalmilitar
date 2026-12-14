import {
  filterPayments,
  filterPaymentsByTypes,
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

test("payment summary rounds floating point totals to cents", () => {
  expect(summarizePayments([
    { amount: 0.1, paid: true },
    { amount: 0.2, paid: false },
  ])).toEqual({ total: 0.3, paid: 0.1, pending: 0.2 });
});

test("payment search matches descriptions, suppliers, details, categories, and status", () => {
  const rows = [
    {
      id: "1",
      type: "MANUTENCAO",
      description: "Troca de óleo",
      third_party: "supplier-1",
      details: "Pneu traseiro",
      amount: 250,
      daily_allowance: 15,
      paid: false,
    },
    {
      id: "2",
      type: "INSUMO",
      description: "Uniformes",
      third_party: "supplier-2",
      details: "Lote militar",
      amount: 500,
      paid: true,
    },
  ];
  const typeLabels = {
    INSUMO: "Insumo",
    MANUTENCAO: "Manutenção",
  };
  const suppliers = { "supplier-1": "Oficina Central", "supplier-2": "Loja Militar" };

  expect(filterPayments(rows, "oleo", typeLabels, suppliers).map((row) => row.id)).toEqual(["1"]);
  expect(filterPayments(rows, "Oficina", typeLabels, suppliers).map((row) => row.id)).toEqual(["1"]);
  expect(filterPayments(rows, "manutencao", typeLabels, suppliers).map((row) => row.id)).toEqual(["1"]);
  expect(filterPayments(rows, "pago", typeLabels, suppliers).map((row) => row.id)).toEqual(["2"]);
  expect(filterPayments(rows, "15", typeLabels, suppliers).map((row) => row.id)).toEqual(["1"]);
});

test("print filter keeps only selected payment categories", () => {
  const rows = [
    { id: "1", type: "INSUMO", amount: 25 },
    { id: "2", type: "VIAGEM", amount: 40 },
    { id: "3", type: "MANUTENCAO", amount: 15 },
  ];

  expect(filterPaymentsByTypes(rows, new Set(["INSUMO", "MANUTENCAO"])).map((row) => row.id))
    .toEqual(["1", "3"]);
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
