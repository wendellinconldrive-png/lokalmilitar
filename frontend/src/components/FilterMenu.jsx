import React, { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

/**
 * Painel de filtros padronizado.
 * Os filtros aplicam ao vivo (comportamento atual das telas); por isso o
 * rodapé traz "Limpar filtros" (secundário) e "Aplicar" (primário), que
 * apenas confirma e fecha o painel — sem mudar a lógica de filtragem.
 */
export default function FilterMenu({
  title,
  description = "Ajuste os filtros para refinar os resultados.",
  children,
  triggerTestId,
  contentTestId,
  triggerLabel = "Filtros",
  className = "",
  activeCount = 0,
  onClear,
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          className={`lm-btn lm-btn-outline ${className}`}
          aria-label={activeCount > 0 ? `${title} (${activeCount} ativo${activeCount > 1 ? "s" : ""})` : title}
          data-testid={triggerTestId}
        >
          <SlidersHorizontal size={15} />{triggerLabel}
          {activeCount > 0 && (
            <span className="lm-filter-badge" data-testid={triggerTestId ? `${triggerTestId}-count` : undefined}>
              {activeCount}
            </span>
          )}
        </button>
      </SheetTrigger>
      <SheetContent side="right" className="flex w-[min(92vw,26rem)] flex-col gap-0 p-0" data-testid={contentTestId}>
        <SheetHeader className="border-b px-5 pb-4 pt-5 text-left">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex items-center justify-between gap-2 border-t px-5 py-3">
          {onClear ? (
            <button type="button" className="lm-btn lm-btn-outline" onClick={onClear} data-testid={contentTestId ? `${contentTestId}-clear` : undefined}>
              Limpar filtros
            </button>
          ) : <span />}
          <button type="button" className="lm-btn lm-btn-olive" onClick={() => setOpen(false)} data-testid={contentTestId ? `${contentTestId}-apply` : undefined}>
            Aplicar{activeCount > 0 ? ` (${activeCount})` : ""}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function FilterSection({ label, children }) {
  return (
    <section className="lm-filter-section">
      <span className="lm-filter-label">{label}</span>
      {children}
    </section>
  );
}
