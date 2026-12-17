import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { Plus, Edit, Trash2, Search } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import FilterMenu from "@/components/FilterMenu";
import useSubmitLock from "@/hooks/useSubmitLock";
import useIsMobile from "@/hooks/useIsMobile";
import { focusNextField } from "@/lib/keyboardNavigation";

export const CrudPage = ({ title, subtitle, endpoint, fields, columns, defaults = {}, filter, testid, footer, rowActions, prepareEdit, headerContent, onSaved, sortRows }) => {
  const [rows, setRows] = useState([]);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const { run: withSubmitLock, isPending } = useSubmitLock();
  const isMobile = useIsMobile();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const r = await api.get(`/${endpoint}`);
      setRows(filter ? r.data.filter(filter) : r.data);
    } catch (error) {
      setLoadError(error.response?.data?.detail || "Não foi possível carregar os registros. Verifique a conexão e tente novamente.");
    } finally {
      setLoading(false);
    }
  }, [endpoint]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const save = () => withSubmitLock("save", async () => {
    const isHidden = (field) => typeof field.hidden === "function" ? field.hidden(editing) : !!field.hidden;
    const missing = fields.find((f) => !isHidden(f) && f.required && !editing[f.key]);
    if (missing) return toast.error(`${missing.label} é obrigatório`);
    const payload = { ...editing };
    fields.forEach((f) => { if (f.type === "number") payload[f.key] = Number(payload[f.key] || 0); });
    try {
      if (payload.id) await api.put(`/${endpoint}/${payload.id}`, payload);
      else await api.post(`/${endpoint}`, payload);
      onSaved?.(payload);
      toast.success("Registro salvo");
      setEditing(null); load();
    } catch (e) { toast.error(e.response?.data?.detail || "Erro ao salvar"); }
  });

  const remove = async (row) => {
    const confirmation = endpoint === "expenses" && row.type === "VIAGEM"
      ? "Excluir esta viagem? A quilometragem do veículo e o fechamento do dia também serão atualizados."
      : "Excluir registro?";
    if (!window.confirm(confirmation)) return;
    try {
      await api.delete(`/${endpoint}/${row.id}`);
      toast.success("Removido");
      load();
    } catch (error) {
      toast.error(error.response?.data?.detail || "Não foi possível excluir o registro");
    }
  };

  const shown = useMemo(() => {
    const sortedRows = sortRows ? [...rows].sort(sortRows) : rows;
    const term = deferredSearch.trim().toLowerCase();
    if (!term) return sortedRows;
    return sortedRows.filter((r) => JSON.stringify(r).toLowerCase().includes(term));
  }, [rows, sortRows, deferredSearch]);
  const resolvedHeaderContent = typeof headerContent === "function" ? headerContent({ rows, shown }) : headerContent;

  return (
    <div data-testid={testid}>
      <header className="lm-page-head flex items-end justify-between flex-wrap gap-2">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <button className="lm-btn lm-btn-olive" onClick={() => setEditing({ ...defaults })} data-testid={`${testid}-new`}>
          <Plus size={14} /> Novo
        </button>
      </header>
      <div className="lm-toolbar">
        <div className="lm-search relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true" />
          <input
            type="search"
            placeholder={`Buscar em ${title.toLowerCase()}...`}
            aria-label={`Buscar em ${title}`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="lm-input lm-search-input w-full"
            data-testid={`${testid}-search`}
          />
        </div>
        {resolvedHeaderContent && (
          <FilterMenu
            title={`Filtros · ${title}`}
            description="Refine os registros desta tela. A busca fica na barra acima."
            triggerTestId={`${testid}-filter-menu-toggle`}
            contentTestId={`${testid}-filters`}
          >
            {resolvedHeaderContent}
          </FilterMenu>
        )}
        {!loading && !loadError && (
          <span className="text-xs text-neutral-500" aria-live="polite">
            {shown.length} de {rows.length} registro{rows.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
      {isMobile ? (
        <div className="lm-cards" data-testid={`${testid}-cards`}>
          {shown.map((r) => {
            const values = columns.map((c) => ({ column: c, value: c.render ? c.render(r) : r[c.key] }));
            const [titleEntry, ...fieldEntries] = values;
            const renderValue = (value) => (value === "" || value === null || value === undefined
              ? <span className="text-neutral-400">—</span> : value);
            return (
              <article key={r.id} className="lm-record-card" data-testid={`${testid}-row`}>
                <div className="lm-record-title">{renderValue(titleEntry?.value)}</div>
                {fieldEntries.length > 0 && (
                  <dl className="lm-record-fields">
                    {fieldEntries.map(({ column, value }) => (
                      <div key={column.label} className="lm-record-field">
                        <dt>{column.label}</dt>
                        <dd className={column.numeric ? "lm-num" : ""}>{renderValue(value)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <div className="lm-record-foot">
                  <span className="lm-record-meta">{titleEntry?.column.label}</span>
                  <div className="lm-record-actions">
                    <button className="lm-card-act" aria-label="Editar registro" title="Editar" onClick={() => setEditing(prepareEdit ? prepareEdit(r) : { ...r })} data-testid={`${testid}-edit-${r.id}`}><Edit size={17} /></button>
                    {rowActions?.(r, load)}
                    <button className="lm-card-act danger" aria-label="Excluir registro" title="Excluir" onClick={() => remove(r)} data-testid={`${testid}-delete-${r.id}`}><Trash2 size={17} /></button>
                  </div>
                </div>
              </article>
            );
          })}
          {loading && rows.length === 0 && [0, 1, 2, 3].map((item) => (
            <div key={`skeleton-${item}`} className="lm-skeleton" style={{ height: 96 }} aria-hidden="true" />
          ))}
          {!loading && loadError && (
            <div className="lm-cards-empty">
              <p className="text-red-700 mb-3" role="alert">{loadError}</p>
              <button type="button" className="lm-btn lm-btn-dark" onClick={load} data-testid={`${testid}-retry`}>Tentar novamente</button>
            </div>
          )}
          {!loading && !loadError && shown.length === 0 && (
            <div className="lm-cards-empty">{search ? "Nenhum registro encontrado para esta busca." : "Nenhum registro."}</div>
          )}
        </div>
      ) : (
      <div className="lm-table-wrap overflow-x-auto">
        <table className="lm-table">
          <thead>
            <tr>{columns.map((c) => <th key={c.label} className="text-left p-2">{c.label}</th>)}<th className="p-2 lm-actions-cell">Ações</th></tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="border-t hover:bg-neutral-50" data-testid={`${testid}-row`}>
                {columns.map((c) => { const value = c.render ? c.render(r) : r[c.key]; return <td key={c.label} className={`p-2 ${c.numeric ? "lm-num" : ""}`}>{value === "" || value === null || value === undefined ? <span className="text-neutral-400">—</span> : value}</td>; })}
                <td className="p-2 lm-actions-cell">
                  <button className="lm-icon-btn" aria-label="Editar registro" title="Editar" onClick={() => setEditing(prepareEdit ? prepareEdit(r) : { ...r })} data-testid={`${testid}-edit-${r.id}`}><Edit size={15} /></button>
                  {rowActions?.(r, load)}
                  <button className="lm-icon-btn danger" aria-label="Excluir registro" title="Excluir" onClick={() => remove(r)} data-testid={`${testid}-delete-${r.id}`}><Trash2 size={15} /></button>
                </td>
              </tr>
            ))}
            {loading && rows.length === 0 && [0, 1, 2, 3].map((item) => (
              <tr key={`skeleton-${item}`} aria-hidden="true">
                <td colSpan={columns.length + 1} className="p-2"><div className="lm-skeleton" style={{ height: 18 }} /></td>
              </tr>
            ))}
            {!loading && loadError && (
              <tr><td colSpan={columns.length + 1} className="p-6 text-center text-xs">
                <p className="text-red-700 mb-3" role="alert">{loadError}</p>
                <button type="button" className="lm-btn lm-btn-dark" onClick={load} data-testid={`${testid}-retry`}>Tentar novamente</button>
              </td></tr>
            )}
            {!loading && !loadError && shown.length === 0 && <tr><td colSpan={columns.length + 1} className="p-6 text-center text-neutral-500 text-xs">{search ? "Nenhum registro encontrado para esta busca." : "Nenhum registro."}</td></tr>}
          </tbody>
        </table>
      </div>
      )}
      {footer && footer(shown)}

      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent className="w-full md:max-w-2xl overflow-y-auto" style={{ background: "var(--panel-bg)", color: "var(--panel-fg)" }}>
          <SheetHeader><SheetTitle className="lokal-stencil">{editing?.id ? "Editar" : "Novo"} · {title}</SheetTitle></SheetHeader>
          {editing && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
              {fields.filter((f) => !(typeof f.hidden === "function" ? f.hidden(editing) : f.hidden)).map((f) => (
                <label key={f.key} className={f.wide ? "md:col-span-2" : ""}>
                  <div className="text-[11px] font-mono text-neutral-500 mb-1">{typeof f.label === "function" ? f.label(editing) : f.label}{f.required ? " *" : ""}</div>
                  {f.render ? (
                    f.render({ editing, setEditing })
                  ) : f.type === "multiselect" ? (
                    <div className="crud-input space-y-1">
                      {(typeof f.options === "function" ? f.options(editing) : f.options || []).map((option) => {
                        const value = option.value ?? option;
                        const label = option.label ?? option;
                        const selectedValues = editing[f.key] ?? f.defaultValue?.(editing) ?? [];
                        return (
                          <div key={value} className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={selectedValues.includes(value)}
                              onChange={(event) => {
                                const nextValues = event.target.checked
                                  ? [...selectedValues, value]
                                  : selectedValues.filter((item) => item !== value);
                                setEditing({ ...editing, ...(f.onChange ? f.onChange(nextValues, editing) : { [f.key]: nextValues }) });
                              }}
                              aria-label={label}
                              data-testid={`field-${f.key}-${value}`}
                            />
                            <span>{label}</span>
                          </div>
                        );
                      })}
                    </div>
                  ) : f.type === "select" ? (
                    <select className="crud-input" value={editing[f.key] ?? ""} onChange={(e) => {
                      const value = e.target.value;
                      setEditing({ ...editing, ...(f.onChange ? f.onChange(value, editing) : { [f.key]: value }) });
                    }} onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        const field = event.currentTarget;
                        window.setTimeout(() => focusNextField(field), 0);
                      }
                    }} data-testid={`field-${f.key}`}>
                      <option value="">—</option>
                      {(typeof f.options === "function" ? f.options(editing) : f.options || []).map((o) => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
                    </select>
                  ) : f.type === "textarea" ? (
                    <textarea className="crud-input" rows={3} value={editing[f.key] ?? ""} onChange={(e) => setEditing({ ...editing, ...(f.onChange ? f.onChange(e.target.value, editing) : { [f.key]: e.target.value }) })} data-testid={`field-${f.key}`} />
                  ) : f.type === "checkbox" ? (
                    <input className="crud-input" type="checkbox" checked={!!editing[f.key]} onChange={(e) => setEditing({ ...editing, ...(f.onChange ? f.onChange(e.target.checked, editing) : { [f.key]: e.target.checked }) })} data-testid={`field-${f.key}`} />
                  ) : (
                    <>
                      <input className="crud-input" type={f.type || "text"} step={f.type === "number" ? "0.01" : undefined}
                        readOnly={typeof f.readOnly === "function" ? f.readOnly(editing) : f.readOnly}
                        list={f.suggestions ? `crud-suggestions-${testid}-${f.key}` : undefined}
                        value={editing[f.key] ?? ""} onChange={(e) => setEditing({ ...editing, ...(f.onChange ? f.onChange(e.target.value, editing) : { [f.key]: e.target.value }) })} data-testid={`field-${f.key}`} />
                      {f.suggestions && (
                        <datalist id={`crud-suggestions-${testid}-${f.key}`}>
                          {(typeof f.suggestions === "function" ? f.suggestions(editing) : f.suggestions).map((suggestion) => (
                            <option key={suggestion} value={suggestion} />
                          ))}
                        </datalist>
                      )}
                    </>
                  )}
                </label>
              ))}
              <p className="md:col-span-2 text-xs text-neutral-500">Campos com * são obrigatórios.</p>
              <div className="md:col-span-2 flex gap-2 pt-3">
                <button className="lokal-btn-primary" onClick={save} disabled={isPending("save")} data-testid={`${testid}-save`}>
                  {isPending("save") ? "Salvando..." : "Salvar"}
                </button>
                <button className="px-4 py-2 border rounded-sm" onClick={() => setEditing(null)}>Cancelar</button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
      <style>{`.crud-input{width:100%;border:1px solid #ccc;padding:6px 8px;border-radius:2px;font-size:13px}`}</style>
    </div>
  );
};
