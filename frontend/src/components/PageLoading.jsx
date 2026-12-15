import React from "react";

export default function PageLoading() {
  return (
    <div role="status" aria-label="Carregando tela" data-testid="page-loading">
      <div className="lm-skeleton" style={{ height: 34, width: "min(320px, 70%)", marginBottom: 10 }} />
      <div className="lm-skeleton" style={{ height: 14, width: "min(460px, 90%)", marginBottom: 22 }} />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" style={{ marginBottom: 14 }}>
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="lm-skeleton" style={{ height: 92 }} />
        ))}
      </div>
      <div className="lm-skeleton" style={{ height: 220 }} />
      <span className="sr-only">Carregando...</span>
    </div>
  );
}
