export const summarizePayments = (rows) => rows.reduce((summary, row) => {
  const amount = Number(row.amount || 0);
  summary.total += amount;
  if (row.paid) summary.paid += amount;
  else summary.pending += amount;
  summary.total = Math.round(summary.total * 100) / 100;
  summary.paid = Math.round(summary.paid * 100) / 100;
  summary.pending = Math.round(summary.pending * 100) / 100;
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

export const filterPayments = (rows, search, typeLabels, supplierById = {}) => {
  const normalize = (value) => String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
  const term = normalize(search).trim();
  if (!term) return rows;

  return rows.filter((row) => {
    const searchableValues = [
      row.date,
      row.type,
      typeLabels[row.type],
      row.description,
      supplierById[row.third_party],
      row.third_party,
      row.details,
      row.amount,
      row.daily_allowance,
      row.paid ? "pago pago em" : "pendente",
      row.paid_at,
    ];
    return normalize(searchableValues.join(" ")).includes(term);
  });
};

export const filterPaymentsByTypes = (rows, selectedTypes) =>
  rows.filter((row) => selectedTypes.has(row.type));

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
