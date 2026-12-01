import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

/**
 * A marca do adiantável no card do mapa (ADR 0073, seção 6): um elemento sem tamanho dentro do card, para o leitor de tela e para o CSS
 * (`early-start.css`), em todos os níveis (inclusive o ponto). O contorno próprio é um quadro fino por dentro da borda do card, que entra
 * como filho do `.spatial-card-visual` (por portal, como o contorno do trabalho pela IA): não é tracejado (que é do cancelado) nem anda
 * (que é do trabalho pela IA), e não usa o `outline` do card (que é da seleção).
 */
export function EarlyStartMark() {
  const { t } = useTranslation("map");
  const [surface, setSurface] = useState<Element | null>(null);
  const markRef = useCallback((mark: HTMLElement | null) => setSurface(mark?.closest(".spatial-card-visual") ?? null), []);
  return (
    <>
      <span ref={markRef} className="node-early-start">{t("status.early")}</span>
      {surface && createPortal(<span className="early-start-frame" aria-hidden="true" />, surface)}
    </>
  );
}

/** O ✦ do adiantável marcado pelo MCP (ADR 0073): o símbolo que o produto já usa para o que é do assistente, com a dica. */
export function EarlyStartAiMark() {
  const { t } = useTranslation("map");
  return <span className="node-early-start-ai" aria-hidden="true" title={t("earlyStart.viaMcp")}>✦</span>;
}
