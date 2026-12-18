// Atalho Ctrl+Mais (+) contextual: cria uma linha nova na seção onde o
// foco está (itens do pedido/troca, itens devolvidos, medidas daquele
// tamanho, preços do cliente). As seções se marcam com
// data-add-row-section (e data-add-row-size nas medidas por tamanho).
// Fora dessas seções cada tela decide: no pedido mantém o comportamento
// atual (nova linha de produto); nas outras, nada acontece e o zoom do
// navegador segue normal.

export function isAddRowShortcut(event) {
  if (!event?.ctrlKey || event.altKey || event.metaKey) return false;
  return event.key === "+"
    || event.key === "Add"
    || event.code === "NumpadAdd"
    || (event.code === "Equal" && event.shiftKey);
}

export function addRowSectionFromFocus(target) {
  const section = target?.closest?.("[data-add-row-section]");
  if (!section) return null;
  return {
    section: section.dataset.addRowSection,
    size: section.dataset.addRowSize || "",
  };
}

// Foco na caixa recém-criada (ela só existe depois do próximo render).
export function focusFieldByTestId(testid, attempts = 6) {
  const field = document.querySelector(`[data-testid="${testid}"]`);
  if (field) {
    field.focus();
    if (typeof field.select === "function" && field.value) field.select();
    return true;
  }
  if (attempts > 1) {
    window.setTimeout(() => focusFieldByTestId(testid, attempts - 1), 50);
  }
  return false;
}
