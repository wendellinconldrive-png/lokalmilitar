import fs from "fs";
import path from "path";

// Regressão: o bloco de comentário padrão do Create React App no fim do
// <body> estava quebrado (o splash inserido dentro dele fechava o
// comentário cedo) e o texto "To begin the development, run `npm start`…"
// vazava como nó de texto solto, aparecendo no topo da impressão do
// pedido. O index.html não pode voltar a ter esse texto nem splash
// duplicado.
const html = fs.readFileSync(
  path.join(__dirname, "..", "..", "public", "index.html"),
  "utf8"
);

describe("public/index.html", () => {
  it("não contém o texto de template do CRA que vazava na impressão", () => {
    expect(html).not.toContain("To begin the development");
    expect(html).not.toContain("create a production bundle");
    expect(html).not.toContain("This HTML file is a template");
  });

  it("tem um único splash inicial", () => {
    expect(html.match(/id="lm-splash"/g)).toHaveLength(1);
    expect(html.match(/id="root"/g)).toHaveLength(1);
  });
});
