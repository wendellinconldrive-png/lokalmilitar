import {
  addRowSectionFromFocus,
  focusFieldByTestId,
  isAddRowShortcut,
} from "./addRowShortcut";

describe("isAddRowShortcut (Ctrl+Mais)", () => {
  it("reconhece Ctrl+Mais nas teclas de hoje", () => {
    expect(isAddRowShortcut({ ctrlKey: true, key: "+" })).toBe(true);
    expect(isAddRowShortcut({ ctrlKey: true, key: "Add", code: "NumpadAdd" })).toBe(true);
    expect(isAddRowShortcut({ ctrlKey: true, shiftKey: true, key: "+", code: "Equal" })).toBe(true);
  });

  it("não dispara na digitação normal nem sem Ctrl", () => {
    expect(isAddRowShortcut({ key: "+" })).toBe(false);
    expect(isAddRowShortcut({ ctrlKey: true, key: "a" })).toBe(false);
    expect(isAddRowShortcut({ ctrlKey: true, altKey: true, key: "+" })).toBe(false);
    expect(isAddRowShortcut(null)).toBe(false);
  });
});

describe("addRowSectionFromFocus", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div data-add-row-section="order-items"><input id="item" /></div>
      <div data-add-row-section="returned-items"><input id="returned" /></div>
      <div data-add-row-section="measurements" data-add-row-size="M"><input id="measure" /></div>
      <div data-add-row-section="customer-prices"><input id="price" /></div>
      <input id="outside" />`;
  });

  it("detecta a seção de cada caixa de digitação", () => {
    expect(addRowSectionFromFocus(document.getElementById("item")))
      .toEqual({ section: "order-items", size: "" });
    expect(addRowSectionFromFocus(document.getElementById("returned")))
      .toEqual({ section: "returned-items", size: "" });
    expect(addRowSectionFromFocus(document.getElementById("measure")))
      .toEqual({ section: "measurements", size: "M" });
    expect(addRowSectionFromFocus(document.getElementById("price")))
      .toEqual({ section: "customer-prices", size: "" });
  });

  it("fora das seções retorna null", () => {
    expect(addRowSectionFromFocus(document.getElementById("outside"))).toBeNull();
    expect(addRowSectionFromFocus(null)).toBeNull();
  });

  it("foco vai para a caixa recém-criada", () => {
    document.body.innerHTML = '<input data-testid="nova-linha" />';
    expect(focusFieldByTestId("nova-linha")).toBe(true);
    expect(document.activeElement.dataset.testid).toBe("nova-linha");
  });
});
