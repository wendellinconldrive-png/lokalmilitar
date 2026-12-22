import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { checkForNewVersion } from "@/lib/appUpdate";
import { getOfflineState, subscribeOffline } from "@/lib/offline";

const CHECK_EVERY_MS = 5 * 60 * 1000;

// Aviso discreto de nova versão: nunca recarrega sozinho. Ao atualizar,
// a fila offline (IndexedDB) é preservada — só recarrega a página; se
// houver alterações aguardando sincronização, avisa antes e espera o
// usuário confirmar, para nada ser descartado no meio do trabalho.
export default function UpdateBanner() {
  const [available, setAvailable] = useState(false);
  const [offline, setOffline] = useState(getOfflineState);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => subscribeOffline(setOffline), []);
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      checkForNewVersion().then((found) => { if (!cancelled && found) setAvailable(true); });
    };
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const first = window.setTimeout(check, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(first);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  if (!available || dismissed) return null;
  const waiting = offline.pending + offline.conflicts;

  const update = () => {
    if (waiting > 0 && !window.confirm(
      `Há ${waiting} alteração(ões) aguardando sincronização. ` +
      "Elas ficam salvas neste aparelho e sincronizam depois da atualização. Atualizar agora?",
    )) return;
    window.location.reload();
  };

  return (
    <div className="no-print mb-3 flex flex-wrap items-center gap-2 border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
      role="status" data-testid="update-banner">
      <RefreshCw size={16} />
      <span className="font-semibold">Nova versão disponível</span>
      <span>Atualize quando puder — nada do seu trabalho é perdido.</span>
      <button type="button" className="lm-btn lm-btn-olive" onClick={update} data-testid="update-banner-reload">
        Atualizar
      </button>
      <button type="button" className="lm-btn lm-btn-outline" onClick={() => setDismissed(true)}>
        Depois
      </button>
    </div>
  );
}
