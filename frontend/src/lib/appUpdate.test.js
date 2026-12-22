import { bundleSignature, hasNewVersion, checkForNewVersion } from "./appUpdate";

const html = (hash) => `<script defer src="/static/js/main.${hash}.js"></script>`;

describe("appUpdate", () => {
  it("extrai a assinatura do bundle", () => {
    expect(bundleSignature(html("abc123"))).toBe("static/js/main.abc123.js");
    expect(bundleSignature("<html></html>")).toBe("");
  });
  it("detecta versão nova só quando o hash muda", () => {
    expect(hasNewVersion("static/js/main.abc123.js", html("def456"))).toBe(true);
    expect(hasNewVersion("static/js/main.abc123.js", html("abc123"))).toBe(false);
    expect(hasNewVersion("", html("def456"))).toBe(false);
  });
  it("offline ou erro de rede não gera aviso", async () => {
    const fail = () => Promise.reject(new Error("offline"));
    await expect(checkForNewVersion(fail, "static/js/main.abc123.js")).resolves.toBe(false);
    const ok = () => Promise.resolve({ ok: true, text: async () => html("def456") });
    await expect(checkForNewVersion(ok, "static/js/main.abc123.js")).resolves.toBe(true);
  });
});
