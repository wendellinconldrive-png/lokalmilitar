export const summarizePayments = (rows) => rows.reduce((summary, row) => {
  const amount = Number(row.amount || 0);
  summary.total += amount;
  if (row.paid) summary.paid += amount;
  else summary.pending += amount;
  return summary;
}, { total: 0, paid: 0, pending: 0 });
