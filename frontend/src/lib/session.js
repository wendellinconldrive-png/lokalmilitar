// Resolução de sessão sem travar a tela inicial.
//
// O splash só sai quando a sessão resolve; se a rede pendurar (servidor
// acordando), a sessão precisa resolver mesmo assim: entrada otimista com
// o usuário salvo e revalidação em segundo plano, com timeout curto nas
// chamadas de sessão para cair no caminho offline em vez de pendurar.

export const SESSION_TIMEOUT_MS = 8_000;
export const LEGACY_CLEANUP_FLAG = "lokal_legacy_cleanup_v1";

export const readSavedUser = (storages = [localStorage, sessionStorage]) => {
  for (const storage of storages) {
    try {
      const saved = JSON.parse(storage.getItem("lokal_user") || "null");
      if (saved?.id) return saved;
    } catch { /* tenta o próximo */ }
  }
  return null;
};

export const readToken = (storages = [localStorage, sessionStorage]) => {
  for (const storage of storages) {
    const token = storage.getItem("lokal_token");
    if (token) return token;
  }
  return null;
};

// Usuário para entrar já na abertura, sem esperar a rede: só com token e
// usuário salvo. A revalidação (/auth/me) roda em segundo plano e pode
// atualizar ou encerrar a sessão depois.
export const optimisticUser = ({ token, savedUser }) =>
  (token && savedUser?.id ? savedUser : null);

// Timeout que vira falha de rede (sem response), para o caminho offline
// tratar igual a servidor dormindo/sem internet.
export const withSessionTimeout = (promise, ms = SESSION_TIMEOUT_MS) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => {
        const error = new Error("Tempo esgotado ao verificar a sessão.");
        error.code = "ECONNABORTED";
        reject(error);
      }, ms);
    }),
  ]);

// Limpeza legada uma única vez. Antes rodava a cada abertura e apagava o
// lokal_user, destruindo justamente a sessão salva da entrada offline.
export const runLegacyCleanupOnce = async (cleanup, storage = localStorage) => {
  try {
    if (storage.getItem(LEGACY_CLEANUP_FLAG) === "true") return false;
    storage.setItem(LEGACY_CLEANUP_FLAG, "true");
  } catch { /* sem storage, segue sem travar a abertura */ }
  await cleanup();
  return true;
};

// Dispensa robusta e idempotente do splash inicial: remove o nó (não só
// esconde) e restaura a rolagem. Chamado por mais de um caminho (montagem
// do app e resolução da sessão) para nunca ficar preso sobre o conteúdo.
export const dismissSplash = (doc = document) => {
  const splash = doc.getElementById("lm-splash");
  if (splash) splash.remove();
  if (doc.documentElement) doc.documentElement.style.overflow = "visible";
  if (doc.body) doc.body.style.overflow = "visible";
  return Boolean(splash);
};
