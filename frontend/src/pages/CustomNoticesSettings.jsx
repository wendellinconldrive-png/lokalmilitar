import React, { useCallback, useEffect, useState } from "react";
import { BellPlus, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import useSubmitLock from "@/hooks/useSubmitLock";
import {
  WEEKDAY_OPTIONS,
  blankCustomNotice,
  customNoticeFormFrom,
  customNoticePayload,
  describeCustomNoticeSchedule,
  validateCustomNoticeForm,
} from "@/lib/customNotices";

// Avisos personalizados: o usuário agenda título/mensagem e horário
// (repetindo nos dias da semana ou uma data única) e recebe push no
// horário marcado. Só quem criou recebe.
export default function CustomNoticesSettings() {
  const [notices, setNotices] = useState(null);
  const [form, setForm] = useState(null);
  const { run: withSubmitLock, isPending } = useSubmitLock();

  const load = useCallback(async () => {
    try {
      const { data } = await api.get("/notifications/custom");
      setNotices(data);
    } catch (error) {
      setNotices([]);
      toast.error(error.response?.data?.detail || "Não foi possível carregar seus avisos personalizados");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = () => withSubmitLock("custom-notice-save", async () => {
    const problem = validateCustomNoticeForm(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    try {
      const payload = customNoticePayload(form);
      if (form.id) await api.put(`/notifications/custom/${form.id}`, payload);
      else await api.post("/notifications/custom", payload);
      toast.success(form.id ? "Aviso atualizado" : "Aviso criado: você será notificado no horário marcado");
      setForm(null);
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível salvar o aviso");
    }
  });

  const toggleEnabled = (notice) => withSubmitLock(`custom-notice-toggle-${notice.id}`, async () => {
    try {
      await api.put(`/notifications/custom/${notice.id}`, {
        ...customNoticePayload(customNoticeFormFrom(notice)),
        enabled: notice.enabled === false,
      });
      await load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível atualizar o aviso");
    }
  });

  const remove = (notice) => {
    if (!window.confirm(`Excluir o aviso "${notice.title}"?`)) return;
    withSubmitLock(`custom-notice-delete-${notice.id}`, async () => {
      try {
        await api.delete(`/notifications/custom/${notice.id}`);
        toast.success("Aviso excluído");
        if (form?.id === notice.id) setForm(null);
        await load();
      } catch (error) {
        toast.error(error.response?.data?.detail || "Não foi possível excluir o aviso");
      }
    });
  };

  const toggleWeekday = (day) => {
    setForm((current) => ({
      ...current,
      weekdays: current.weekdays.includes(day)
        ? current.weekdays.filter((item) => item !== day)
        : [...current.weekdays, day],
    }));
  };

  return (
    <section className="lokal-panel space-y-3 p-4" data-testid="custom-notices-settings">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="lokal-stencil mb-1 text-sm">Meus avisos personalizados</h2>
          <p className="text-xs text-neutral-500">
            Crie lembretes seus — horário de fechamento, contagem do estoque e por aí vai.
            No horário marcado, a notificação chega para você neste aparelho, mesmo fora do
            horário comercial. Se o servidor estiver dormindo no plano gratuito, o aviso pode
            atrasar, mas ainda sai no mesmo dia.
          </p>
        </div>
        {!form && (
          <button
            type="button"
            className="lm-btn lm-btn-olive shrink-0"
            onClick={() => setForm(blankCustomNotice())}
            data-testid="new-custom-notice"
          >
            <BellPlus size={15} /> NOVO AVISO
          </button>
        )}
      </div>

      {notices === null ? (
        <p className="text-sm text-neutral-500">Carregando seus avisos...</p>
      ) : notices.length === 0 && !form ? (
        <p className="text-sm text-neutral-500" data-testid="custom-notices-empty">
          Nenhum aviso personalizado ainda. Toque em NOVO AVISO para criar o primeiro.
        </p>
      ) : (
        <div className="space-y-1" data-testid="custom-notices-list">
          {notices.map((notice) => (
            <div
              key={notice.id}
              className="flex items-start gap-3 border-b border-neutral-200/60 py-2 last:border-0"
            >
              <input
                type="checkbox"
                className="mt-1 h-5 w-5 shrink-0"
                checked={notice.enabled !== false}
                disabled={isPending(`custom-notice-toggle-${notice.id}`)}
                onChange={() => toggleEnabled(notice)}
                aria-label={`Ativar ou desativar o aviso ${notice.title}`}
                data-testid={`custom-notice-enabled-${notice.id}`}
              />
              <span className="min-w-0 flex-1">
                <span className={`block text-sm font-medium ${notice.enabled === false ? "text-neutral-400 line-through" : ""}`}>
                  {notice.title}
                </span>
                {notice.message && (
                  <span className="block text-xs text-neutral-500">{notice.message}</span>
                )}
                <span className="block text-xs text-neutral-500">
                  {describeCustomNoticeSchedule(notice)}
                  {notice.enabled === false ? " · desativado" : ""}
                </span>
              </span>
              <button
                type="button"
                className="lm-btn lm-btn-outline shrink-0"
                onClick={() => setForm(customNoticeFormFrom(notice))}
                aria-label={`Editar o aviso ${notice.title}`}
                data-testid={`custom-notice-edit-${notice.id}`}
              >
                <Pencil size={14} /> Editar
              </button>
              <button
                type="button"
                className="lm-btn lm-btn-outline shrink-0 text-red-700"
                onClick={() => remove(notice)}
                disabled={isPending(`custom-notice-delete-${notice.id}`)}
                aria-label={`Excluir o aviso ${notice.title}`}
                data-testid={`custom-notice-delete-${notice.id}`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {form && (
        <div className="space-y-3 rounded border border-neutral-200 p-3" data-testid="custom-notice-form">
          <h3 className="lokal-stencil text-xs">{form.id ? "Editar aviso" : "Novo aviso"}</h3>
          <label className="block text-sm">
            Título *
            <input
              className="lm-input mt-1"
              maxLength={80}
              placeholder="Ex.: Horário de fechamento"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              data-testid="custom-notice-title"
            />
          </label>
          <label className="block text-sm">
            Mensagem
            <input
              className="lm-input mt-1"
              maxLength={240}
              placeholder="Ex.: Conferir o caixa e fechar a loja"
              value={form.message}
              onChange={(event) => setForm({ ...form, message: event.target.value })}
              data-testid="custom-notice-message"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm">
              Horário *
              <input
                type="time"
                className="lm-input mt-1"
                value={form.time}
                onChange={(event) => setForm({ ...form, time: event.target.value })}
                data-testid="custom-notice-time"
              />
            </label>
            <label className="block text-sm">
              Repetir
              <select
                className="lm-input mt-1"
                value={form.repeat ? "repeat" : "once"}
                onChange={(event) => setForm({ ...form, repeat: event.target.value === "repeat" })}
                data-testid="custom-notice-repeat"
              >
                <option value="repeat">Nos dias da semana</option>
                <option value="once">Uma vez, numa data</option>
              </select>
            </label>
          </div>
          {form.repeat ? (
            <div>
              <p className="mb-1 text-sm">Dias da semana *</p>
              <div className="flex flex-wrap gap-2">
                {WEEKDAY_OPTIONS.map((option) => {
                  const selected = form.weekdays.includes(option.value);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleWeekday(option.value)}
                      className={`min-h-[44px] min-w-[52px] rounded border px-3 text-sm font-medium ${selected ? "border-transparent bg-[var(--olive)] text-[var(--button-text)]" : "border-neutral-300 bg-white text-neutral-700"}`}
                      data-testid={`custom-notice-weekday-${option.value}`}
                    >
                      {option.short}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <label className="block text-sm">
              Data *
              <input
                type="date"
                className="lm-input mt-1"
                value={form.date}
                onChange={(event) => setForm({ ...form, date: event.target.value })}
                data-testid="custom-notice-date"
              />
            </label>
          )}
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={form.enabled !== false}
              onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
              data-testid="custom-notice-form-enabled"
            />
            Aviso ativado
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="lm-btn lm-btn-outline"
              onClick={() => setForm(null)}
              data-testid="custom-notice-cancel"
            >
              Cancelar
            </button>
            <button
              type="button"
              className="lm-btn lm-btn-olive"
              onClick={save}
              disabled={isPending("custom-notice-save")}
              data-testid="custom-notice-save"
            >
              {isPending("custom-notice-save") ? "SALVANDO..." : form.id ? "SALVAR AVISO" : "CRIAR AVISO"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
