import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { LOGO_DATA_URL } from "@/lib/logoData";
import { normalizeScreensaver, shouldActivateScreensaver } from "@/lib/screensaver";

// Protetor de tela: depois do tempo de inatividade configurado em
// Configurações > Aparência, cobre a tela com a logo sobre fundo preto.
// É só uma camada visual: nada é deslogado, fechado ou perdido — qualquer
// movimento do mouse, clique, tecla ou toque volta na hora para onde
// estava. Não entra durante assinatura em tela cheia, impressão ou com
// janela/modal aberto; nesses casos espera e tenta de novo depois.
// Vale no PC e no celular (no celular, o toque acorda sem clicar em nada).
const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "wheel"];

const isBlocked = () => Boolean(
  document.fullscreenElement
  || document.querySelector('[role="dialog"][data-state="open"]'),
);

export default function ScreenSaver() {
  const { appearance } = useAuth();
  const screensaver = normalizeScreensaver(appearance?.screensaver);
  const [active, setActive] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const lastActivityRef = useRef(Date.now());
  const activeRef = useRef(false);
  activeRef.current = active;

  useEffect(() => {
    lastActivityRef.current = Date.now();
    if (!screensaver.enabled) {
      setActive(false);
      return undefined;
    }
    const onActivity = () => {
      lastActivityRef.current = Date.now();
      if (activeRef.current) setActive(false);
    };
    const onPrint = () => {
      lastActivityRef.current = Date.now();
      setActive(false);
    };
    ACTIVITY_EVENTS.forEach((event) => window.addEventListener(event, onActivity, { passive: true }));
    window.addEventListener("beforeprint", onPrint);
    const timer = window.setInterval(() => {
      if (activeRef.current) return;
      if (shouldActivateScreensaver({
        screensaver,
        lastActivityAt: lastActivityRef.current,
        now: Date.now(),
        blocked: isBlocked(),
      })) {
        setNow(new Date());
        setActive(true);
      }
    }, 1000);
    return () => {
      ACTIVITY_EVENTS.forEach((event) => window.removeEventListener(event, onActivity));
      window.removeEventListener("beforeprint", onPrint);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screensaver.enabled, screensaver.minutes]);

  useEffect(() => {
    if (!active) return undefined;
    // Sem barra de rolagem na lateral enquanto o protetor cobre a tela;
    // ao acordar, a classe sai e a rolagem volta como estava.
    document.documentElement.classList.add("lm-screensaver-active");
    const timer = window.setInterval(() => setNow(new Date()), 5000);
    return () => {
      document.documentElement.classList.remove("lm-screensaver-active");
      window.clearInterval(timer);
    };
  }, [active]);

  if (!active) return null;

  const wake = (event) => {
    // O clique/toque que acorda não pode cair no botão que estava embaixo.
    event.preventDefault();
    event.stopPropagation();
    lastActivityRef.current = Date.now();
    setActive(false);
  };

  return (
    <div
      className="lm-screensaver"
      data-testid="screensaver"
      role="button"
      aria-label="Protetor de tela — toque ou mova o mouse para voltar"
      onMouseDown={wake}
      onTouchStart={wake}
      onClick={wake}
    >
      <img src={LOGO_DATA_URL} alt="Lokal Militar" className="lm-screensaver-logo" />
      <div className="lm-screensaver-clock">
        {now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
        <span>
          {now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}
        </span>
      </div>
    </div>
  );
}
