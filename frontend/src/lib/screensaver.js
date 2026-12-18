// Protetor de tela: lógica pura do temporizador de inatividade.
//
// A preferência mora junto da Aparência (Configurações > Aparência) e é
// salva no servidor como as demais: { enabled, minutes }.

export const SCREENSAVER_MINUTE_OPTIONS = [1, 2, 5, 10, 15, 30];

export const DEFAULT_SCREENSAVER = { enabled: true, minutes: 5 };

export function normalizeScreensaver(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const minutes = Number(source.minutes);
  return {
    enabled: source.enabled !== false,
    minutes: SCREENSAVER_MINUTE_OPTIONS.includes(minutes) ? minutes : DEFAULT_SCREENSAVER.minutes,
  };
}

// Deve ativar agora? Bloqueado = assinatura em tela cheia, impressão ou
// janela/modal aberto: nesses casos espera, sem perder o que está em tela.
export function shouldActivateScreensaver({ screensaver, lastActivityAt, now, blocked = false }) {
  const { enabled, minutes } = normalizeScreensaver(screensaver);
  if (!enabled || blocked) return false;
  return now - lastActivityAt >= minutes * 60_000;
}
