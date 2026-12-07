import { summarizePayments } from "./expensePayments";

test("payment summary separates paid and pending totals", () => {
  expect(summarizePayments([
    { amount: 25, paid: true },
    { amount: 40, paid: false },
    { amount: 5 },
  ])).toEqual({ total: 70, paid: 25, pending: 45 });
});
