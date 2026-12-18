// Helpers puros do formulário de produto.
//
// Editar o cadastro nunca envia saldo: a tela pode estar aberta há tempo,
// com quantidades velhas, e reenviá-las sobrescreveria movimentações
// recentes. Na edição vão só tamanho e estoque mínimo; o saldo atual é
// preservado pelo servidor. Estoque inicial só no cadastro novo.

export function buildProductPayload(editing) {
  const { stock_min, ...product } = editing;
  const isEdit = Boolean(editing.id);
  product.sizes = (product.sizes || []).map((size) => (
    isEdit
      ? { size: size.size, stock_min: Number(stock_min || 0) }
      : { ...size, stock: Number(size.stock || 0), stock_min: Number(stock_min || 0) }
  ));
  product.measurements = cleanMeasurements(product.measurements);
  return product;
}

// Medidas livres do produto (cintura, quadril, gancho...): linha em
// branco não salva; nome e valor são obrigatórios nas demais.
export function cleanMeasurements(measurements) {
  return (measurements || [])
    .map((entry) => ({
      name: String(entry?.name || "").trim(),
      value: String(entry?.value || "").trim(),
      unit: String(entry?.unit || "cm").trim() || "cm",
    }))
    .filter((entry) => entry.name || entry.value);
}

export function validateMeasurements(editing) {
  const seen = new Set();
  for (const entry of cleanMeasurements(editing.measurements)) {
    if (!entry.name || !entry.value) {
      return "Informe o nome e o valor de cada medida do produto";
    }
    const key = entry.name.toLocaleLowerCase();
    if (seen.has(key)) return `Medida duplicada no produto: ${entry.name}`;
    seen.add(key);
  }
  return null;
}

export function formatMeasurements(product) {
  return cleanMeasurements(product?.measurements)
    .map((entry) => `${entry.name}: ${entry.value} ${entry.unit}`)
    .join(" · ");
}

export function validateProductGrade(editing) {
  const stockMin = Number(editing.stock_min || 0);
  if (!Number.isInteger(stockMin) || stockMin < 0) {
    return "O estoque mínimo deve ser um número inteiro maior ou igual a zero";
  }
  const seen = new Set();
  for (const size of editing.sizes || []) {
    const key = String(size.size || "").trim().toLocaleLowerCase();
    if (seen.has(key)) return `Tamanho duplicado na grade: ${size.size || "(sem tamanho)"}`;
    seen.add(key);
    if (!editing.id) {
      const stock = Number(size.stock || 0);
      if (!Number.isInteger(stock) || stock < 0) {
        return `O estoque do tamanho ${size.size || "-"} deve ser um número inteiro maior ou igual a zero`;
      }
    }
  }
  return null;
}
