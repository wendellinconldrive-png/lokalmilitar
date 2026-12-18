// Helpers puros do formulário de produto.
//
// Editar o cadastro nunca envia saldo: a tela pode estar aberta há tempo,
// com quantidades velhas, e reenviá-las sobrescreveria movimentações
// recentes. Na edição vão só tamanho e estoque mínimo; o saldo atual é
// preservado pelo servidor. Estoque inicial só no cadastro novo.

export function buildProductPayload(editing) {
  const { stock_min, _legacyMeasurementsExpanded, ...product } = editing;
  const isEdit = Boolean(editing.id);
  product.sizes = (product.sizes || []).map((size) => (
    isEdit
      ? { size: size.size, stock_min: Number(stock_min || 0) }
      : { ...size, stock: Number(size.stock || 0), stock_min: Number(stock_min || 0) }
  ));
  product.measurements = expandLegacyMeasurements(product.measurements, product.sizes)
    .filter((entry) => entry.name || entry.value);
  return product;
}

// Medidas por tamanho da grade (cintura do P, cintura do M...): cada
// medida carrega o tamanho a que pertence. Linha em branco não salva;
// nome e valor são obrigatórios nas demais.
export function cleanMeasurements(measurements) {
  return (measurements || [])
    .map((entry) => ({
      size: String(entry?.size || "").trim(),
      name: String(entry?.name || "").trim(),
      value: String(entry?.value || "").trim(),
      unit: String(entry?.unit || "cm").trim() || "cm",
    }))
    .filter((entry) => entry.name || entry.value);
}

const gradeLabels = (sizes) => (sizes || [])
  .map((size) => String(typeof size === "string" ? size : size?.size || "").trim())
  .filter(Boolean);

// Migração suave das medidas antigas (PR #32, sem tamanho): viram a base
// de todos os tamanhos da grade — nada se perde e ele ajusta cada tamanho
// depois. Se um tamanho já tem medida com o mesmo nome, a dele prevalece.
export function expandLegacyMeasurements(measurements, sizes) {
  const cleaned = cleanMeasurements(measurements);
  const grade = gradeLabels(sizes);
  if (!grade.length) return cleaned;
  const canonical = (label) => grade.find(
    (size) => size.toLocaleLowerCase() === String(label || "").trim().toLocaleLowerCase(),
  );
  const legacy = cleaned.filter((entry) => !entry.size);
  const specific = cleaned.filter((entry) => entry.size);
  const expanded = [];
  grade.forEach((size) => {
    const own = specific.filter((entry) => canonical(entry.size) === size);
    own.forEach((entry) => expanded.push({ ...entry, size }));
    const ownNames = new Set(own.map((entry) => entry.name.toLocaleLowerCase()));
    legacy
      .filter((entry) => !ownNames.has(entry.name.toLocaleLowerCase()))
      .forEach((entry) => expanded.push({ ...entry, size }));
  });
  // Medida de tamanho fora da grade fica no fim (visível p/ corrigir).
  specific
    .filter((entry) => !canonical(entry.size))
    .forEach((entry) => expanded.push(entry));
  return expanded;
}

export function validateMeasurements(editing) {
  const grade = gradeLabels(editing.sizes);
  const seen = new Set();
  for (const entry of cleanMeasurements(editing.measurements)) {
    if (!entry.name || !entry.value) {
      return "Informe o nome e o valor de cada medida do produto";
    }
    if (grade.length && !grade.some(
      (size) => size.toLocaleLowerCase() === entry.size.toLocaleLowerCase(),
    )) {
      return `Medida ${entry.name}: o tamanho "${entry.size || "—"}" não está na grade do produto`;
    }
    const key = `${entry.size.toLocaleLowerCase()}|${entry.name.toLocaleLowerCase()}`;
    if (seen.has(key)) {
      return entry.size
        ? `Medida duplicada no tamanho ${entry.size}: ${entry.name}`
        : `Medida duplicada no produto: ${entry.name}`;
    }
    seen.add(key);
  }
  return null;
}

// Nomes já usados (em qualquer tamanho), para reaproveitar com
// autocomplete/chips ao cadastrar a mesma medida nos outros tamanhos.
export function measurementNames(measurements) {
  const names = [];
  const seen = new Set();
  cleanMeasurements(measurements).forEach((entry) => {
    const key = entry.name.toLocaleLowerCase();
    if (entry.name && !seen.has(key)) {
      seen.add(key);
      names.push(entry.name);
    }
  });
  return names;
}

export function formatMeasurements(product) {
  const entries = expandLegacyMeasurements(product?.measurements, product?.sizes)
    .filter((entry) => entry.name && entry.value);
  if (!entries.length) return "";
  const groups = [];
  entries.forEach((entry) => {
    let group = groups.find((item) => item.size === entry.size);
    if (!group) {
      group = { size: entry.size, entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
  });
  return groups
    .map((group) => {
      const text = group.entries
        .map((entry) => `${entry.name} ${entry.value} ${entry.unit}`)
        .join(" · ");
      return group.size ? `${group.size}: ${text}` : text;
    })
    .join(" | ");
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

// Resumo das medidas de um produto (para escolher a origem da cópia):
// tamanhos com medidas e quantas em cada um. Medidas antigas sem
// tamanho contam como base de todos os tamanhos da grade.
export function measurementsSummary(product) {
  const entries = expandLegacyMeasurements(product?.measurements, product?.sizes)
    .filter((entry) => entry.name && entry.value);
  const groups = [];
  entries.forEach((entry) => {
    let group = groups.find((item) => item.size === entry.size);
    if (!group) {
      group = { size: entry.size, count: 0, names: [] };
      groups.push(group);
    }
    group.count += 1;
    group.names.push(entry.name);
  });
  return { total: entries.length, groups };
}

// Copia as medidas de outro produto para o formulário em edição, por
// tamanho correspondente da grade (sem diferenciar maiúsculas).
// - Tamanho do destino com correspondente na origem: as medidas dele
//   são substituídas pelas da origem (nomes/valores/unidades).
// - Tamanho do destino sem correspondente: fica como está e volta em
//   skippedSizes para o aviso.
// - Destino ainda sem grade: as medidas vêm com os tamanhos da origem
//   e sizesToAdd traz esses tamanhos para criar na grade (estoque 0).
// Nada é salvo aqui: só monta o novo estado do formulário.
export function copyMeasurementsFromProduct(editing, source) {
  const sourceEntries = expandLegacyMeasurements(source?.measurements, source?.sizes)
    .filter((entry) => entry.name && entry.value);
  const destGrade = gradeLabels(editing?.sizes);
  const canonicalDest = (label) => destGrade.find(
    (size) => size.toLocaleLowerCase() === String(label || "").trim().toLocaleLowerCase(),
  );
  const current = editing?.measurements || [];

  if (!destGrade.length) {
    const sizesToAdd = [...new Set(sourceEntries.map((entry) => entry.size).filter(Boolean))];
    return {
      measurements: sourceEntries.map((entry) => ({ ...entry })),
      sizesToAdd,
      copiedSizes: sizesToAdd.length ? sizesToAdd : [""],
      skippedSizes: [],
      replacedCount: current.filter((entry) => entry.name || entry.value).length,
    };
  }

  const copiedSizes = [];
  const copied = [];
  destGrade.forEach((size) => {
    const entries = sourceEntries.filter((entry) => canonicalDest(entry.size) === size);
    if (!entries.length) return;
    copiedSizes.push(size);
    entries.forEach((entry) => copied.push({ ...entry, size }));
  });
  const kept = current.filter((entry) => !copiedSizes.some(
    (size) => size.toLocaleLowerCase() === String(entry.size || "").trim().toLocaleLowerCase(),
  ));
  return {
    measurements: [...kept, ...copied],
    sizesToAdd: [],
    copiedSizes,
    skippedSizes: destGrade.filter((size) => !copiedSizes.includes(size)),
    replacedCount: current.length - kept.length,
  };
}
