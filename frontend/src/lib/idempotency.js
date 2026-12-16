// Chave de idempotência de uma submissão: gerada na primeira tentativa,
// reaproveitada em retry com os mesmos dados e descartada após o sucesso,
// para um reenvio não duplicar pedido nem lançamento de estoque.
export function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
