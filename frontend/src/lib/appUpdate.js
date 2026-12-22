// Detecção de nova versão publicada: compara o bundle principal
// referenciado pelo index.html atual (em memória) com o do servidor.
// Aba aberta há horas continua no bundle antigo até recarregar — o
// aviso deixa isso visível sem recarregar no meio do trabalho.
export const bundleSignature = (html) => {
  const match = String(html || "").match(/static\/js\/main\.[a-z0-9]+\.js/i);
  return match ? match[0] : "";
};

export const currentBundleSignature = (doc = document) => {
  const script = doc.querySelector('script[src*="static/js/main."]');
  return script ? bundleSignature(script.getAttribute("src")) : "";
};

export const hasNewVersion = (currentSignature, serverHtml) => {
  const server = bundleSignature(serverHtml);
  return Boolean(currentSignature && server && server !== currentSignature);
};

export const checkForNewVersion = async (fetchImpl = fetch, currentSignature = currentBundleSignature()) => {
  if (!currentSignature) return false;
  try {
    const response = await fetchImpl(`/index.html?lm-version-check=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!response.ok) return false;
    return hasNewVersion(currentSignature, await response.text());
  } catch {
    return false; // offline: sem aviso, sem erro
  }
};
