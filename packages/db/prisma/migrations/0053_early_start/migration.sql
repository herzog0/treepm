-- O ticket adiantável (ADR 0073; TREEPM-617): a marca de que dá para começar antes das esperas e ligar depois, e o veto.
--
-- 1. A marca: quem marcou, quando, se veio pelo MCP e o motivo (opcional; texto de 1 a 1000 caracteres com algo além de espaço). Quem,
--    quando e a origem andam juntos (CHECK), e o motivo só existe com a marca. A marca vinda pelo MCP tem motivo (a IA sempre explica).
--    "Adiantável" é o ticket aberto, sem filhos, com dependência "para começar" aberta e com a marca: a leitura confere o resto (o lugar
--    na fila), e a aplicação limpa a marca ao concluir, cancelar, ganhar filho ou ganhar espera nova. Não há CHECK com a situação: como no
--    impedimento (migration 0050), a situação de um pai é calculada pelos filhos.
-- 2. O veto: uma pessoa tirou a marca, e a IA não marca o ticket de novo. Quem e quando andam juntos. Uma pessoa marcar de novo desfaz
--    o veto: os dois nunca convivem (CHECK).
--
-- Sem GRANT novo: o papel da aplicação já tem UPDATE em `tickets` inteira (migration 0004), e a tabela já tem RLS por `org_id`.

ALTER TABLE "tickets"
  ADD COLUMN "early_start_person_id" UUID,
  ADD COLUMN "early_start_at" TIMESTAMPTZ(3),
  ADD COLUMN "early_start_via_mcp" BOOLEAN,
  ADD COLUMN "early_start_reason" TEXT,
  ADD COLUMN "early_start_veto_person_id" UUID,
  ADD COLUMN "early_start_veto_at" TIMESTAMPTZ(3);

ALTER TABLE "tickets" ADD CONSTRAINT "tickets_early_start_together_check" CHECK (
  (early_start_person_id IS NULL AND early_start_at IS NULL AND early_start_via_mcp IS NULL AND early_start_reason IS NULL)
  OR
  (early_start_person_id IS NOT NULL AND early_start_at IS NOT NULL AND early_start_via_mcp IS NOT NULL)
);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_early_start_mcp_reason_check" CHECK (
  early_start_via_mcp IS NOT TRUE OR early_start_reason IS NOT NULL
);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_early_start_reason_check" CHECK (
  early_start_reason IS NULL OR (char_length(early_start_reason) <= 1000 AND btrim(early_start_reason) <> '')
);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_early_start_veto_together_check" CHECK (
  (early_start_veto_person_id IS NULL) = (early_start_veto_at IS NULL)
);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_early_start_veto_or_mark_check" CHECK (
  early_start_at IS NULL OR early_start_veto_at IS NULL
);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_org_id_early_start_person_id_fkey" FOREIGN KEY ("org_id", "early_start_person_id") REFERENCES "people"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_org_id_early_start_veto_person_id_fkey" FOREIGN KEY ("org_id", "early_start_veto_person_id") REFERENCES "people"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
