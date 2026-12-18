import fs from "fs";
import path from "path";

// Contrato visual do cabeçalho fixo alinhado à sidebar:
// - faixa do título com a mesma altura (56px) do topo da sidebar (logo);
// - cabeçalho e barra de busca/filtros fixos (sticky) com fundo opaco,
//   para só a tabela/lista rolar por baixo sem vazar por trás;
// - z-index abaixo da sidebar/barra mobile/menus/modais;
// - no celular o título rola e só a barra fica fixa abaixo da barra
//   superior (48px), sem cobrir os cartões;
// - nenhuma coluna de ações fixa em tabela (regra do PR #4).
const css = fs.readFileSync(path.join(__dirname, "..", "index.css"), "utf8");
const layout = fs.readFileSync(
  path.join(__dirname, "..", "components", "layout", "AppLayout.jsx"),
  "utf8"
);

describe("cabeçalho fixo alinhado ao menu lateral", () => {
  it("usa a mesma faixa de 56px do topo da sidebar", () => {
    expect(layout).toContain('h-[56px]');
    expect(css).toMatch(/\.lm-page-head \{[^}]*min-height: 56px/);
    // Conteúdo sem respiro no topo no desktop: o título começa na mesma
    // linha do logo da sidebar.
    expect(layout).toContain("md:pt-0");
  });

  it("fixa cabeçalho e barra de busca/filtros com fundo opaco", () => {
    expect(css).toMatch(/\.lm-page-head \{[^}]*position: sticky; top: 0; z-index: 20;/);
    expect(css).toMatch(/\.lm-page-head \{[^}]*background: var\(--system-bg-color\)/);
    expect(css).toMatch(/\.lm-toolbar \{[^}]*position: sticky; top: 56px; z-index: 20;/);
    expect(css).toMatch(/\.lm-toolbar \{[^}]*background: var\(--system-bg-color\)/);
  });

  it("mede as alturas reais para empilhar as barras sem sobrepor", () => {
    expect(layout).toContain('currentMain.querySelectorAll(".lm-toolbar")');
    expect(layout).toContain("toolbar.style.top");
  });

  it("no celular só a barra fica fixa, abaixo da barra superior", () => {
    const mobile = css.slice(css.indexOf("@media (max-width: 767px) {\n  .lokal-sidebar { width: 100vw; }"));
    expect(mobile).toMatch(/\.lm-page-head \{\s*position: static;/);
    expect(mobile).toMatch(/\.lm-toolbar \{\s*top: 48px;/);
  });

  it("não reintroduz coluna de ações fixa em tabela", () => {
    expect(css).not.toMatch(/\.lm-actions-cell \{[^}]*position: sticky/);
    expect(css).not.toMatch(/th:last-child|td:last-child/);
  });
});
