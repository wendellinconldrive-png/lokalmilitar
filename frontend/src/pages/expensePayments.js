export const summarizePayments = (rows) => rows.reduce((summary, row) => {
  const amount = Number(row.amount || 0);
  summary.total += amount;
  if (row.paid) summary.paid += amount;
  else summary.pending += amount;
  return summary;
}, { total: 0, paid: 0, pending: 0 });

export const summarizePaymentsByType = (rows, typeLabels) => Object.entries(typeLabels).map(([type, label]) => ({
  type,
  label,
  total: rows.reduce(
    (sum, row) => sum + (row.type === type ? Number(row.amount || 0) : 0),
    0,
  ),
}));

export const groupPaymentsByTypeAndStatus = (rows, typeLabels) => {
  const knownTypes = new Set(Object.keys(typeLabels));
  const types = [
    ...Object.entries(typeLabels),
    ...[...new Set(rows.map((row) => row.type))].filter((type) => !knownTypes.has(type)).map((type) => [type, type]),
  ];

  return types.flatMap(([type, label]) => {
    const categoryRows = rows.filter((row) => row.type === type);
    if (!categoryRows.length) return [];
    const statuses = [false, true].flatMap((paid) => {
      const statusRows = categoryRows.filter((row) => Boolean(row.paid) === paid);
      if (!statusRows.length) return [];
      return [{
        paid,
        label: paid ? "Pagos" : "Pendentes",
        rows: statusRows,
        total: statusRows.reduce((sum, row) => sum + Number(row.amount || 0), 0),
      }];
    });

    return [{
      type,
      label,
      rows: categoryRows,
      total: categoryRows.reduce((sum, row) => sum + Number(row.amount || 0), 0),
      statuses,
    }];
  });
};
