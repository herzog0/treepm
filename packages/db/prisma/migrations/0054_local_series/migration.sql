-- A série local de tickets (ADR 0074; TREEPM-627): o ticket criado aqui, num projeto que veio de uma origem, não usa número da origem.
--
-- 1. No ticket, a série: `local` falso é a série da origem (`ABC-12`, a de sempre); verdadeiro é a local (`ABC-L3`). Todo ticket
--    que já existe fica na série da origem (DEFAULT false). A unicidade do número passa a ser por organização, projeto, série e
--    número: o mesmo número convive nas duas séries.
-- 2. No projeto, a marca "usa série local" (desligada por padrão; a aplicação liga e não desliga) e o contador da série local,
--    que começa em 1 e só cresce.
--
-- Compatível com a versão anterior do servidor: ela não escreve nem lê as colunas novas (o ticket que ela cria cai na série da
-- origem pelo DEFAULT) e o índice novo é mais frouxo que o antigo. Sem GRANT novo: o papel da aplicação já tem SELECT/UPDATE nas
-- tabelas inteiras, e as duas têm RLS por `org_id`.

ALTER TABLE "tickets" ADD COLUMN "local" BOOLEAN NOT NULL DEFAULT false;

DROP INDEX "tickets_org_id_project_id_number_key";
CREATE UNIQUE INDEX "tickets_org_id_project_id_local_number_key" ON "tickets"("org_id", "project_id", "local", "number");

ALTER TABLE "projects"
  ADD COLUMN "uses_local_series" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "next_local_ticket_number" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "projects" ADD CONSTRAINT "projects_next_local_ticket_number_check" CHECK (next_local_ticket_number >= 1);

-- 3. Passar um ticket para a série local (ADR 0074, item 5) reescreve a chave antiga nas referências guardadas como texto no histórico
--    (`causedBy`, `dependsOnKey` e afins): o número antigo vai ser reusado pela origem, e a leitura do histórico acha o ticket pelo
--    número. A aplicação só inseria eventos; ganha UPDATE só na coluna `payload` (a tabela segue com RLS por `org_id`).
GRANT UPDATE ("payload") ON TABLE activity_events TO treepm_app;
