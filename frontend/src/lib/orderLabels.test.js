import { buildOrderLabelsHtml, parseLabelItemLine, parseOrderLabels } from "./orderLabels";

const ORDER_174 = {
  number: 174,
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
  items: [],
};

describe("parseOrderLabels", () => {
  it("lê a divisão por pessoa do pedido 174, incluindo camisetas das observações", () => {
    const labels = parseOrderLabels(ORDER_174);
    expect(labels.map((label) => label.name)).toEqual([
      "Ten Costa", "Sgt Paulo Roberto", "Ten Thaís", "Ten Julieth",
      "Cel Diego", "Sgt Andrade", "Ten Camargo",
    ]);
    expect(labels[0].items).toEqual([{ qty: 2, description: "Fardas completas", size: "XG" }]);
    expect(labels[1].items).toEqual([
      { qty: 1, description: "Farda completa", size: "P" },
      { qty: 1, description: "Camiseta Dry Fit", size: "P" },
    ]);
    expect(labels[3].items).toHaveLength(3);
    expect(labels[6].items).toEqual([{ qty: 1, description: "farda Masculina", size: "M" }]);
  });

  it("remove asteriscos de markdown e funde nomes repetidos", () => {
    const labels = parseOrderLabels({
      customer_name: "ZANATA - CMCG",
      notes: "*Sgt Paulo Roberto*\n1 Farda completa P\n\nSgt Paulo Roberto\n1 Camiseta Dry Fit, P",
      items: [],
    });
    expect(labels).toHaveLength(1);
    expect(labels[0].name).toBe("Sgt Paulo Roberto");
    expect(labels[0].items).toHaveLength(2);
  });

  it("sem blocos reconhecíveis, gera etiqueta única do cliente com os itens", () => {
    const labels = parseOrderLabels({
      customer_name: "MOREIRA",
      notes: "Entregar na sexta de manhã",
      items: [{ name: "FARDA MODELO NOVO E.B - UNISSEX", size: "PP", qty: 1 }],
    });
    expect(labels).toEqual([{
      name: "MOREIRA",
      items: [{ qty: 1, description: "FARDA MODELO NOVO E.B - UNISSEX", size: "PP" }],
    }]);
  });

  it("observações vazias também caem para a etiqueta do cliente", () => {
    const labels = parseOrderLabels({ customer_name: "DONA CÉLIA", notes: "", items: [] });
    expect(labels).toEqual([{ name: "DONA CÉLIA", items: [] }]);
  });
});

describe("parseLabelItemLine", () => {
  it("aceita o formato editável com x", () => {
    expect(parseLabelItemLine("2x Fardas completas XG"))
      .toEqual({ qty: 2, description: "Fardas completas", size: "XG" });
  });
});

describe("buildOrderLabelsHtml", () => {
  it("gera folha A5 com duas identificações por folha e sem valores", () => {
    const html = buildOrderLabelsHtml({
      orderNumber: 174,
      customerName: "ZANATA - CMCG",
      labels: parseOrderLabels(ORDER_174),
    });
    expect(html).toContain("@page{size:A5 portrait;margin:0}");
    expect(html.match(/class="sheet"/g)).toHaveLength(4);
    expect(html.match(/class="label"/g)).toHaveLength(7);
    expect(html.match(/class="cut"/g)).toHaveLength(3);
    expect(html).toContain("PEDIDO #174");
    expect(html).toContain("TEN COSTA");
    expect(html).toContain("SGT PAULO ROBERTO");
    expect(html).not.toContain("R$");
    expect(html).not.toContain("1.560");
  });

  it("escapa HTML dos nomes e itens", () => {
    const html = buildOrderLabelsHtml({
      orderNumber: 1,
      customerName: "<b>Cliente</b>",
      labels: [{ name: "<script>x</script>", items: [{ qty: 1, description: "<i>Item</i>", size: "M" }] }],
    });
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;SCRIPT&gt;");
  });
});
