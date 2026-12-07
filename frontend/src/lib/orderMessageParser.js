const normalizeText = (value) => String(value || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim()
  .replace(/\s+/g, " ");

const normalizeWord = (word) => word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
const meaningfulWords = (value) => normalizeText(value)
  .split(" ")
  .filter((word) => word && !["a", "as", "o", "os", "de", "da", "das", "do", "dos", "tamanho", "tam"].includes(word))
  .map(normalizeWord);

const matchesKeywords = (queryWords, candidateText) => {
  const candidateWords = new Set(meaningfulWords(candidateText));
  return queryWords.length > 0 && queryWords.every((word) => candidateWords.has(word));
};

const matchCustomer = (name, customers) => {
  const queryWords = meaningfulWords(name);
  const matches = customers.filter((customer) => matchesKeywords(
    queryWords,
    `${customer.name || ""} ${customer.nome_guerra || ""}`,
  ));
  return matches;
};

const matchProduct = (description, products) => {
  const queryWords = meaningfulWords(description);
  return products.filter((product) => matchesKeywords(
    queryWords,
    `${product.name || ""} ${product.sku || ""}`,
  ));
};

const matchSize = (line, products) => {
  const words = normalizeText(line).split(" ");
  const candidates = products.flatMap((product) => (product.sizes || []).map((size) => ({
    product,
    size: size.size,
    words: normalizeText(size.size).split(" "),
  }))).sort((a, b) => b.words.length - a.words.length);

  return candidates.find(({ words: sizeWords }) => (
    sizeWords.length <= words.length
    && sizeWords.every((word, index) => word === words[words.length - sizeWords.length + index])
  ));
};

export function parseOrderMessage(message, customers, products) {
  const lines = String(message || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return { customer: null, items: [], issues: ["Cole a mensagem do pedido."] };

  const customerMatches = matchCustomer(lines[0], customers);
  const customer = customerMatches.length === 1 ? customerMatches[0] : null;
  const issues = [];

  if (customerMatches.length === 0) issues.push(`Cliente não reconhecido: "${lines[0]}"`);
  if (customerMatches.length > 1) issues.push(`Mais de um cliente corresponde a "${lines[0]}".`);

  const items = [];
  lines.slice(1).forEach((line) => {
    const quantityMatch = line.match(/^(\d+)\s*(?:x\s*)?(.*)$/i);
    if (!quantityMatch || Number(quantityMatch[1]) <= 0) {
      issues.push(`Linha ignorada (quantidade não identificada): "${line}"`);
      return;
    }

    const quantity = Number(quantityMatch[1]);
    const descriptionAndSize = normalizeText(quantityMatch[2]).split(" ");
    const sizeMatch = matchSize(quantityMatch[2], products);
    const sizeWords = sizeMatch ? normalizeText(sizeMatch.size).split(" ") : [];
    const description = descriptionAndSize.slice(0, descriptionAndSize.length - sizeWords.length).join(" ");
    const productMatches = matchProduct(description, products);

    if (productMatches.length !== 1) {
      issues.push(productMatches.length
        ? `Produto ambíguo na linha "${line}".`
        : `Produto não reconhecido na linha "${line}".`);
      return;
    }

    const product = productMatches[0];
    const matchedSize = (product.sizes || []).find((size) => size.size === sizeMatch?.size);
    if ((product.sizes || []).length > 0 && !matchedSize) {
      issues.push(`Tamanho não reconhecido para ${product.name}: "${line}".`);
    }

    items.push({
      product_id: product.id,
      name: product.name || "",
      sku: product.sku || "",
      size: matchedSize?.size || "",
      qty: quantity,
      unit_price: Number(product.price || 0),
      commission_value: product.commission ?? 1,
    });
  });

  if (lines.length === 1) issues.push("Nenhuma linha de produto foi encontrada.");
  return { customer, items, issues };
}
