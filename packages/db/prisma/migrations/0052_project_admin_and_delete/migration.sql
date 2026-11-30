-- Projeto pelo MCP e apagar projeto (ADR 0072; TREEPM-609). Atenção à ordem de publicação: o caminho do token passa a ler
-- `project_admin`, então esta migration precisa estar aplicada antes do código novo.
--
-- 1. Alcance "administrar o projeto" no token, independente de `scope` e de `people`. Nasce desligado, só existe junto com escrita
--    (check) e não muda depois de criado: a concessão de UPDATE de `access_tokens` é por coluna (migration 0020) e esta fica fora
--    dela, como `scope` e `people`.
ALTER TABLE "access_tokens" ADD COLUMN "project_admin" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_project_admin_check" CHECK (NOT "project_admin" OR "scope" = 'write');

-- 2. Apagar o projeto leva tudo o que é dele. As cascatas das outras tabelas já existiam (projeto → tickets → o resto); faltava a
--    ligação com o time do Linear, que era RESTRICT. A ligação é de um projeto só (chave primária org+projeto): sem o projeto ela
--    não tem sentido, e sair junto libera o time para ser ligado de novo.
ALTER TABLE "project_external_sources" DROP CONSTRAINT "project_external_sources_org_id_project_id_fkey";
ALTER TABLE "project_external_sources" ADD CONSTRAINT "project_external_sources_org_id_project_id_fkey"
  FOREIGN KEY ("org_id", "project_id") REFERENCES "projects"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. O registro de atividade não tem chave estrangeira (o assunto é um texto) e guarda nome do projeto e título de ticket no payload.
--    A ADR 0072 diz que do projeto apagado fica só o registro do item 4, sem título nem texto: os eventos do projeto e dos tickets
--    dele saem junto. O papel da aplicação continua sem DELETE em `activity_events` (o registro só cresce); a exceção é este gatilho,
--    que roda com o dono, só ao apagar um projeto, e só na organização do projeto (o dono não passa pelo RLS: o filtro é explícito).
--    BEFORE: os tickets ainda existem para achar os eventos deles. Os tickets já removidos do projeto não existem mais, e o evento
--    `ticket.deleted` guarda o título: eles são achados pela chave `<CHAVE>-<n>` em `payload.key` de algum evento deles
--    (`ticket.created` e `ticket.deleted` sempre a levam), e saem todos os eventos desse assunto. Proteções dessa busca:
--    - assunto que ainda é ticket vivo de outro projeto da organização nunca sai (a chave de um projeto pode ter sido trocada por SQL
--      e os eventos antigos do ticket vivo guardarem a chave de hoje deste projeto);
--    - só a chave em `payload.key` conta (`dependsOnKey`, `relatedKey` e outras citações não);
--    - a busca só roda quando a chave do projeto tem o formato de chave, porque ela entra numa expressão regular;
--    - `search_path` fixo, com `pg_temp` por último, como pede uma função SECURITY DEFINER.
CREATE FUNCTION projects_delete_activity() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM activity_events e
   WHERE e.org_id = OLD.org_id
     AND ((e.subject_type = 'project' AND e.subject_id = OLD.id::text)
       OR (e.subject_type = 'ticket' AND e.subject_id IN (SELECT t.id::text FROM tickets t WHERE t.org_id = OLD.org_id AND t.project_id = OLD.id)));
  IF OLD.key ~ '^[A-Z][A-Z0-9]{1,9}$' THEN
    DELETE FROM activity_events e
     WHERE e.org_id = OLD.org_id
       AND e.subject_type = 'ticket'
       AND e.subject_id IN (
             SELECT k.subject_id FROM activity_events k
              WHERE k.org_id = OLD.org_id AND k.subject_type = 'ticket' AND k.payload->>'key' ~ ('^' || OLD.key || '-[0-9]+$'))
       AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.org_id = OLD.org_id AND t.id::text = e.subject_id AND t.project_id <> OLD.id);
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION projects_delete_activity() FROM PUBLIC;
CREATE TRIGGER projects_delete_activity BEFORE DELETE ON "projects" FOR EACH ROW EXECUTE FUNCTION projects_delete_activity();

-- 4. O registro do que foi apagado: quem, quando, a chave e quantos tickets havia. Sem nome, título nem texto. A chave do projeto
--    fica livre para um projeto novo (o registro não a reserva). Só cresce: o papel da aplicação grava e lê, não muda nem apaga.
CREATE TABLE "deleted_projects" (
    "org_id" TEXT NOT NULL,
    "id" UUID NOT NULL DEFAULT app_uuid_v7(),
    "project_id" UUID NOT NULL,
    "project_key" TEXT NOT NULL,
    "ticket_count" INTEGER NOT NULL,
    "deleted_by_person_id" UUID NOT NULL,
    "deleted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deleted_projects_pkey" PRIMARY KEY ("org_id", "id"),
    CONSTRAINT "deleted_projects_key_check" CHECK ("project_key" ~ '^[A-Z][A-Z0-9]{1,9}$'),
    CONSTRAINT "deleted_projects_ticket_count_check" CHECK ("ticket_count" >= 0)
);
CREATE INDEX "deleted_projects_org_id_deleted_at_idx" ON "deleted_projects"("org_id", "deleted_at");

ALTER TABLE "deleted_projects" ADD CONSTRAINT "deleted_projects_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("org_id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Como `activity_events`: quem apagou não some do registro.
ALTER TABLE "deleted_projects" ADD CONSTRAINT "deleted_projects_deleted_by_fkey" FOREIGN KEY ("org_id", "deleted_by_person_id") REFERENCES "people"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE deleted_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE deleted_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON deleted_projects
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

GRANT SELECT, INSERT ON TABLE deleted_projects TO treepm_app;
