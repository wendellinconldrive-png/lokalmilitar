import React, { useEffect, useRef } from "react";

export default function CustomerSignaturePad({
  initialValue,
  onChange,
  label = "Assinatura do cliente",
  testid = "customer-signature-pad",
  clearTestid = "clear-customer-signature",
  wide = false,
}) {
  const canvasRef = useRef(null);
  const drawing = useRef(false);
  // Último valor que nós mesmos emitimos: quando o pai devolve esse mesmo
  // valor como initialValue, não redesenhamos (redesenhar a cada traço ou
  // na rotação da tela poderia apagar/embaralhar a assinatura).
  const lastEmitted = useRef(null);

  useEffect(() => {
    if (initialValue === lastEmitted.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!initialValue) return;
    const image = new Image();
    image.onload = () => {
      // Contém a imagem sem distorcer, seja qual for o formato da área.
      const scale = Math.min(
        canvas.width / image.width,
        canvas.height / image.height,
      );
      const width = image.width * scale;
      const height = image.height * scale;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(
        image,
        (canvas.width - width) / 2,
        (canvas.height - height) / 2,
        width,
        height,
      );
    };
    image.src = initialValue;
  }, [initialValue]);

  const point = (event) => {
    const canvas = canvasRef.current;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * canvas.width / bounds.width,
      y: (event.clientY - bounds.top) * canvas.height / bounds.height,
    };
  };

  const start = (event) => {
    event.preventDefault();
    const canvas = canvasRef.current;
    canvas.setPointerCapture(event.pointerId);
    drawing.current = true;
    const context = canvas.getContext("2d");
    const { x, y } = point(event);
    context.beginPath();
    context.moveTo(x, y);
    // Traço proporcional à largura interna: na área larga da paisagem a
    // assinatura não fica fina demais.
    context.lineWidth = Math.max(2.5, canvas.width / 320);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = "#111111";
  };

  const draw = (event) => {
    if (!drawing.current) return;
    event.preventDefault();
    const context = canvasRef.current.getContext("2d");
    const { x, y } = point(event);
    context.lineTo(x, y);
    context.stroke();
  };

  const emit = (value) => {
    lastEmitted.current = value;
    onChange(value);
  };

  const stop = () => {
    if (drawing.current) emit(canvasRef.current.toDataURL("image/png"));
    drawing.current = false;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    emit("");
  };

  // O tamanho interno do canvas é fixo: girar/redimensionar a tela muda
  // só o tamanho de exibição (CSS), nunca apaga o traço já desenhado.
  return (
    <div className={wide ? "flex min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
      <p className="text-sm">{label}</p>
      <canvas
        ref={canvasRef}
        width={1200}
        height={400}
        className={wide
          ? "min-h-[180px] w-full flex-1 touch-none rounded border bg-white"
          : "h-32 w-full touch-none rounded border bg-white"}
        onPointerDown={start}
        onPointerMove={draw}
        onPointerUp={stop}
        onPointerCancel={stop}
        aria-label={`Campo para ${label.toLocaleLowerCase()}`}
        data-testid={testid}
      />
      <div>
        <button type="button" className="lm-btn lm-btn-outline" onClick={clear} data-testid={clearTestid}>Limpar assinatura</button>
      </div>
    </div>
  );
}
