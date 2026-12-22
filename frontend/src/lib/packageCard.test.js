import {
  buildPackageCardsHtml, buildPackageItemOptions, normalizePackageCardQty,
  overAllocatedOptions, PACKAGE_CARD_MAX,
} from "./packageCard";

const DATA = {
  orderNumber: 174,
  recipient: "ZANATA - CMCG",
  address: "",
  phone: "",
  invoiceNumber: "123456",
  senderName: "LOKAL MILITAR",
  senderAddress: "Rua Exemplo, 100",
  senderPhone: "(21) 99999-9999",
};

const count = (html, text) => html.split(text).length - 1;

describe("normalizePackageCardQty", () => {
  it("padrão 1, mínimo 1 e teto razoável", () => {
    expect(normalizePackageCardQty(undefined)).toBe(1);
    expect(normalizePackageCardQty(0)).toBe(1);
    expect(normalizePackageCardQty(-3)).toBe(1);
    expect(normalizePackageCardQty(3)).toBe(3);
    expect(normalizePackageCardQty(999)).toBe(PACKAGE_CARD_MAX);
  });
});

describe("buildPackageCardsHtml", () => {
  it("um cartão: sem volume, com destinatário, pedido, nota fiscal e remetente", () => {
    const html = buildPackageCardsHtml({ ...DATA, quantity: 1 });
    expect(count(html, 'class="card"')).toBe(1);
    expect(html).toContain("ZANATA - CMCG");
    expect(html).toContain("#174");
    expect(html).toContain("123456");
    expect(html).toContain("REMETENTE: LOKAL MILITAR");
    expect(html).toContain("Rua Exemplo, 100");
    expect(html).not.toContain("VOLUME");
    expect(html).toContain("@page{size:A5 portrait;margin:0}");
  });

  it("três cartões: volumes numerados e duas folhas A5", () => {
    const html = buildPackageCardsHtml({ ...DATA, quantity: 3 });
    expect(count(html, 'class="card"')).toBe(3);
    expect(count(html, 'class="sheet"')).toBe(2);
    expect(html).toContain("VOLUME 1 DE 3");
    expect(html).toContain("VOLUME 2 DE 3");
    expect(html).toContain("VOLUME 3 DE 3");
  });

  it("sem endereço/telefone/nota fiscal, deixa linhas em branco para preencher", () => {
    const html = buildPackageCardsHtml({ ...DATA, invoiceNumber: "", quantity: 1 });
    expect(count(html, "blank-line")).toBeGreaterThanOrEqual(3);
    expect(html).toContain("box-blank");
  });

  it("não mostra itens nem valores do pedido", () => {
    const html = buildPackageCardsHtml({ ...DATA, quantity: 2 });
    expect(html).not.toMatch(/R\$|FARDA|Camiseta|total/i);
  });

  it("com itens por caixa, pacote e itens do mesmo volume saem pareados na folha", () => {
    const html = buildPackageCardsHtml({
      ...DATA,
      quantity: 3,
      includeItems: true,
      boxes: [
        { items: [{ qty: 2, description: "FARDA MODELO NOVO E.B - UNISSEX", size: "XG" }] },
        { items: [{ qty: 1, description: "Camiseta Dry Fit", size: "P" }] },
        { items: [] },
      ],
    });
    expect(count(html, 'class="card"')).toBe(6);
    expect(count(html, 'class="sheet"')).toBe(3);
    // Cada volume aparece 2x: no cartão do pacote e no de itens.
    expect(count(html, "VOLUME 1 DE 3")).toBe(2);
    expect(count(html, "VOLUME 2 DE 3")).toBe(2);
    expect(count(html, "VOLUME 3 DE 3")).toBe(2);
    expect(count(html, "ITENS DESTA CAIXA")).toBe(3);
    expect(html).toContain("Camiseta Dry Fit");
    expect(html).toContain("Sem itens selecionados para esta caixa");
    // Ordem pareada: pacote vol.1 antes dos itens vol.1, antes do vol.2.
    expect(html.indexOf("DESTINATÁRIO")).toBeLessThan(html.indexOf("ITENS DESTA CAIXA"));
    expect(html.indexOf("ITENS DESTA CAIXA")).toBeLessThan(html.lastIndexOf("DESTINATÁRIO"));
  });

  it("escapa HTML dos campos editáveis", () => {
    const html = buildPackageCardsHtml({
      ...DATA,
      recipient: "<script>alert(1)</script>",
      address: "Rua <b>X</b>",
      quantity: 1,
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;SCRIPT&gt;");
    expect(html).not.toContain("Rua <b>X</b>");
  });
});

describe("buildPackageItemOptions", () => {
  const ORDER_174 = {
    customer_name: "ZANATA - CMCG",
    notes: [
      "Ten Costa\n2 Fardas completas XG",
      "Sgt Paulo Roberto\n1 Farda completa P\n1 Camiseta Dry Fit P",
      "Ten Thaís\n1 Farda feminina PP",
      "Ten Julieth\n1 Gandola feminina P\n1 Calça feminina M\n1 Camiseta Dry Fit P",
      "Cel Diego\n2 Camisetas Dry Fit XG",
      "Sgt Andrade\n2 Camisetas Dry Fit G",
      "Ten Camargo\n01 farda M Masculina",
    ].join("\n\n"),
    items: [
      { name: "FARDA MODELO NOVO E.B - UNISSEX", size: "XG", qty: 2 },
      { name: "FARDA MODELO NOVO E.B - UNISSEX", size: "P", qty: 1 },
      { name: "FARDA MODELO NOVO E.B - FEMININA", size: "PP", qty: 1 },
      { name: "GANDOLA FARDA MOD. NOVO E.B - FEMININA", size: "P", qty: 1 },
      { name: "CALÇA FARDA MOD. NOVO E.B - FEMININA", size: "M", qty: 1 },
      { name: "FARDA MODELO NOVO E.B - UNISSEX", size: "M", qty: 1 },
    ],
  };

  it("inclui camisetas só das observações sem duplicar as fardas do pedido", () => {
    const options = buildPackageItemOptions(ORDER_174);
    const fromNotes = options.filter((option) => option.source === "observações");
    expect(options).toHaveLength(9);
    expect(fromNotes.map((option) => [option.description, option.size, option.totalQty])).toEqual([
      ["Camiseta Dry Fit", "P", 2],
      ["Camisetas Dry Fit", "XG", 2],
      ["Camisetas Dry Fit", "G", 2],
    ]);
  });

  it("sem observações agrupadas, usa só os itens do pedido", () => {
    const options = buildPackageItemOptions({
      customer_name: "MOREIRA",
      notes: "Entregar sexta",
      items: [{ name: "FARDA MODELO NOVO E.B - UNISSEX", size: "PP", qty: 1 }],
    });
    expect(options).toHaveLength(1);
    expect(options[0].source).toBe("pedido");
  });

  it("detecta soma nas caixas acima do total do pedido", () => {
    const options = buildPackageItemOptions(ORDER_174);
    const fardaXg = options[0];
    expect(overAllocatedOptions(options, [
      { items: { [fardaXg.id]: 2 } },
      { items: { [fardaXg.id]: 1 } },
    ])).toEqual([fardaXg]);
    expect(overAllocatedOptions(options, [
      { items: { [fardaXg.id]: 1 } },
      { items: { [fardaXg.id]: 1 } },
    ])).toEqual([]);
  });
});
