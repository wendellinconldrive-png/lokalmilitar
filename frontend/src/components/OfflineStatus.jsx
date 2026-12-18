import React, { useEffect, useState } from "react";
import { CloudOff, RefreshCw, AlertTriangle, CheckCircle2 } from "lucide-react";
import { syncOfflineQueue } from "@/lib/api";
import {
  discardQueueItem, getOfflineState, listQueueForUser, retryConflict,
  subscribeOffline,
} from "@/lib/offline";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const timeLabel = (at) =>
  at ? new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";

export default function OfflineStatus() {
  const [state, setState] = useState(getOfflineState);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);

  useEffect(() => subscribeOffline(setState), []);
  useEffect(() => {
    if (open) listQueueForUser().then(setItems).catch(() => setItems([]));
  }, [open, state.pending, state.conflicts]);

  const waiting = state.pending + state.conflicts;
  if (state.online && !state.syncing && waiting === 0) return null;

  const syncNow = async () => {
    await syncOfflineQueue().catch(() => {});
    setItems(await listQueueForUser().catch(() => []));
  };

  return (
    <>
      <div
        className={`no-print mb-3 flex flex-wrap items-center gap-2 border px-3 py-2 text-sm ${
          state.conflicts
            ? "border-red-300 bg-red-50 text-red-900"
            : "border-amber-300 bg-amber-50 text-amber-900"
        }`}
        role="status"
        data-testid="offline-status"
      >
        {state.syncing ? <RefreshCw size={16} className="animate-spin" />
          : state.conflicts ? <AlertTriangle size={16} />
          : state.online ? <CheckCircle2 size={16} />
          : <CloudOff size={16} />}
        <span className="font-semibold">
          {state.syncing
            ? "Sincronizando alterações..."
            : !state.online
              ? `Offline${state.snapshotAt ? ` — dados de ${timeLabel(state.snapshotAt)}` : ""}`
              : "Online"}
        </span>
        {waiting > 0 && (
          <span>
            {state.pending > 0 && `${state.pending} alteração(ões) aguardando sincronização. `}
            {state.conflicts > 0 && `${state.conflicts} conflito(s) para resolver. `}
            CEP, distância/rota e notificações aguardam a rede.
          </span>
        )}
        {waiting > 0 && (
          <button type="button" className="lm-btn lm-btn-dark ml-auto" onClick={() => setOpen(true)}>
            Ver pendências
          </button>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto" data-testid="offline-queue-dialog">
          <DialogHeader>
            <DialogTitle className="font-head">Alterações offline</DialogTitle>
            <DialogDescription>
              Elas sobem sozinhas quando a rede voltar, na ordem em que foram feitas.
              Conflito é quando o servidor recusou (ex.: estoque mudou) — nada é
              sobrescrito sem você decidir.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {items.length === 0 && <p className="text-sm text-neutral-600">Nenhuma pendência.</p>}
            {items.map((item) => (
              <div key={item.id} className="border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{item.label}</span>
                  <span className={item.status === "conflict" ? "text-red-700" : "text-amber-700"}>
                    {item.status === "conflict" ? "Conflito" : "Aguardando"}
                  </span>
                  <span className="text-neutral-500">
                    {new Date(item.createdAt).toLocaleString("pt-BR")}
                  </span>
                </div>
                {item.error && <p className="mt-1 text-red-700">{item.error}</p>}
                <div className="mt-2 flex justify-end gap-2">
                  {item.status === "conflict" && (
                    <button type="button" className="lm-btn lm-btn-olive"
                      onClick={async () => { await retryConflict(item.id); await syncNow(); }}>
                      Tentar de novo
                    </button>
                  )}
                  <button type="button" className="lm-btn lm-btn-dark"
                    onClick={async () => {
                      if (window.confirm("Descartar esta alteração offline? Ela não será enviada ao servidor.")) {
                        await discardQueueItem(item.id);
                        setItems(await listQueueForUser().catch(() => []));
                      }
                    }}>
                    Descartar
                  </button>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <button type="button" className="lm-btn lm-btn-olive" onClick={syncNow}>
              Sincronizar agora
            </button>
            <button type="button" className="lm-btn lm-btn-dark" onClick={() => setOpen(false)}>
              Fechar
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
