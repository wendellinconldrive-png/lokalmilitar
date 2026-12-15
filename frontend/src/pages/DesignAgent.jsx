import React, { useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { AlertCircle, ArrowRight, LoaderCircle, Palette, Sparkles } from "lucide-react";

const MODULES = [
  ["general", "Sistema inteiro"],
  ["dashboard", "Dashboard"],
  ["products", "Produtos"],
  ["stock", "Estoque"],
  ["orders", "Pedidos & PDV"],
  ["customers", "Clientes"],
  ["settings", "Configurações"],
];

export default function DesignAgent() {
  const { user } = useAuth();
  const [module, setModule] = useState("general");
  const [observations, setObservations] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const generateRecommendations = async (event) => {
    event.preventDefault();
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const { data } = await api.post("/design-agent/recommendations", { module, observations });
      setResult(data);
    } catch (requestError) {
      setError(requestError.response?.data?.detail || "Não foi possível gerar recomendações agora.");
    } finally {
      setLoading(false);
    }
  };

  if (user?.role !== "admin") {
    return <section className="lokal-panel p-5" data-testid="design-agent-forbidden">Acesso permitido somente para administradores.</section>;
  }

  return (
    <div className="max-w-5xl mx-auto space-y-5" data-testid="design-agent-page">
      <header className="flex items-start gap-3 border-b border-[var(--border-color)] pb-4">
        <div className="p-2 border border-[var(--border-color)] text-[var(--olive)]"><Palette size={22} /></div>
        <div>
          <h1 className="lokal-stencil text-xl">Agente de Design</h1>
          <p className="text-sm text-neutral-500">Recomendações práticas de interface para o fluxo selecionado. Nenhuma alteração é aplicada automaticamente.</p>
        </div>
      </header>

      <form className="lokal-panel p-4 md:p-5 space-y-4" onSubmit={generateRecommendations} data-testid="design-agent-form">
        <div className="grid md:grid-cols-2 gap-4">
          <label className="block text-xs font-head text-neutral-600">
            TELA PARA AVALIAR
            <select className="lm-input mt-1" value={module} onChange={(event) => setModule(event.target.value)} data-testid="design-agent-module">
              {MODULES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="text-xs text-neutral-500 self-end pb-2">
            O agente não captura a tela nem acessa o banco. Usa o fluxo selecionado, as diretrizes visuais e o contexto digitado.
          </div>
        </div>
        <label className="block text-xs font-head text-neutral-600">
          CONTEXTO OPCIONAL
          <textarea
            className="lm-input mt-1 min-h-28 resize-y"
            value={observations}
            maxLength={1200}
            onChange={(event) => setObservations(event.target.value)}
            placeholder="Ex.: a equipe demora para localizar pedidos urgentes no celular."
            data-testid="design-agent-observations"
          />
          <span className="mt-1 block text-right font-mono text-[10px] text-neutral-500">{observations.length}/1200</span>
        </label>
        <div className="flex flex-col gap-3 border-t border-[var(--border-color)] pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-neutral-500">Não inclua nomes, endereços, pedidos ou outros dados pessoais. O contexto digitado é enviado à OpenAI para gerar a resposta.</p>
          <button type="submit" className="lm-btn lm-btn-olive inline-flex shrink-0 items-center justify-center gap-2" disabled={loading} data-testid="design-agent-submit">
            {loading ? <LoaderCircle size={16} className="animate-spin" /> : <Sparkles size={16} />}
            {loading ? "ANALISANDO..." : "GERAR RECOMENDAÇÕES"}
          </button>
        </div>
      </form>

      {error && (
        <div className="lokal-panel flex items-start gap-3 border-l-4 border-amber-600 p-4 text-sm" role="alert" data-testid="design-agent-error">
          <AlertCircle size={18} className="mt-0.5 shrink-0 text-amber-700" />
          <p>{error}</p>
        </div>
      )}

      {result && (
        <section className="lokal-panel p-4 md:p-5 space-y-5" aria-live="polite" data-testid="design-agent-result">
          <div>
            <div className="mb-1 text-[10px] font-mono uppercase tracking-wider text-[var(--olive)]">Análise concluída</div>
            <p className="text-sm">{result.summary}</p>
          </div>
          <div className="space-y-3">
            <h2 className="lokal-stencil text-sm">Recomendações priorizadas</h2>
            {(result.recommendations || []).map((item, index) => (
              <article key={`${item.finding}-${index}`} className="border border-[var(--border-color)] p-3" data-testid="design-agent-recommendation">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] uppercase text-[var(--accent-color)]">{item.priority}</span>
                  <span className="text-sm font-semibold">{item.finding}</span>
                </div>
                <p className="text-sm">{item.recommendation}</p>
                <p className="mt-2 text-xs text-neutral-500"><span className="font-semibold">Benefício:</span> {item.benefit}</p>
              </article>
            ))}
          </div>
          {result.quick_wins?.length > 0 && (
            <div className="border-t border-[var(--border-color)] pt-4">
              <h2 className="lokal-stencil mb-2 text-sm">Ações rápidas</h2>
              <ul className="space-y-2">
                {result.quick_wins.map((tip, index) => (
                  <li key={`${tip}-${index}`} className="flex items-start gap-2 text-sm"><ArrowRight size={15} className="mt-0.5 shrink-0 text-[var(--olive)]" />{tip}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}