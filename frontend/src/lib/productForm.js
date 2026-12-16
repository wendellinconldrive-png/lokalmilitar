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
  return product;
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
