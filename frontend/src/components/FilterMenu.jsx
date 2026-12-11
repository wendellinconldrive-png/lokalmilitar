import React from "react";
import { Menu } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

export default function FilterMenu({
  title,
  description = "Ajuste os filtros para refinar os resultados.",
  children,
  triggerTestId,
  contentTestId,
  triggerLabel = "Filtros",
  className = "",
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <button
          type="button"
          className={`lm-btn lm-btn-outline ${className}`}
          aria-label={title}
          data-testid={triggerTestId}
        >
          <Menu size={15} />{triggerLabel}
        </button>
      </SheetTrigger>
      <SheetContent side="right" className="w-[min(90vw,28rem)] overflow-y-auto" data-testid={contentTestId}>
        <SheetHeader className="mb-5">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
