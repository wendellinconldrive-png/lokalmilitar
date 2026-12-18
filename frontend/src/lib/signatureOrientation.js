// Assinatura do cliente em paisagem.
//
// No Android/Chrome, travar a orientação (screen.orientation.lock) só é
// aceito em tela cheia (ou no app instalado): por isso pedimos tela cheia
// primeiro e só então a trava em "landscape". Onde isso não é possível
// (iPhone/iPad, navegador sem tela cheia), devolvemos o que conseguiu e
// a tela mostra a área de assinatura larga na própria página, sem travar
// o fluxo — o cliente assina do mesmo jeito, girando o aparelho se quiser.

export const enterLandscapeSignature = async (element, env = {}) => {
  const doc = env.document ?? (typeof document !== "undefined" ? document : null);
  const screenObject = env.screen
    ?? (typeof window !== "undefined" ? window.screen : null);
  const result = { fullscreen: false, locked: false };

  if (element?.requestFullscreen && !doc?.fullscreenElement) {
    try {
      // Alguns navegadores aceitam esconder a barra de navegação; se a
      // opção for recusada, tenta de novo sem opção nenhuma.
      await element.requestFullscreen({ navigationUI: "hide" });
    } catch {
      try {
        await element.requestFullscreen();
      } catch {
        // Sem tela cheia: segue para tentar a trava mesmo assim (app
        // instalado pode aceitar) e, se não der, fica o fallback largo.
      }
    }
  }
  result.fullscreen = Boolean(doc?.fullscreenElement);

  try {
    if (screenObject?.orientation?.lock) {
      await screenObject.orientation.lock("landscape");
      result.locked = true;
    }
  } catch {
    result.locked = false;
  }
  return result;
};

export const exitLandscapeSignature = async (env = {}) => {
  const doc = env.document ?? (typeof document !== "undefined" ? document : null);
  const screenObject = env.screen
    ?? (typeof window !== "undefined" ? window.screen : null);
  try {
    screenObject?.orientation?.unlock?.();
  } catch {
    // Destravar nunca pode impedir fechar a tela de assinatura.
  }
  try {
    if (doc?.fullscreenElement && doc.exitFullscreen) {
      await doc.exitFullscreen();
    }
  } catch {
    // Idem: o usuário também pode sair da tela cheia pelo gesto/botão.
  }
};
