import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appPrisma, asTenant, ownerPool, seedOrg } from "./helpers.js";
import type { Ids } from "./helpers.js";
import type { PrismaClient } from "../src/index.js";

// Migration 0052 (ADR 0072; TREEPM-609): o alcance "administrar o projeto" no token, apagar projeto pelo papel da aplicação com
// tudo o que é dele, e o registro do que foi apagado.
const ORG = "org_D52";
const OTHER_ORG = "org_D52b";
let owner: pg.Pool;
let prisma: PrismaClient;
let ids: Ids;
let otherIds: Ids;
let counter = 0;

const hash = (): string => `d52d${String(++counter).padStart(4, "0")}`.repeat(8);
const unique = (): string => `u${String(++counter).padStart(6, "0")}`;
async function failure(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return String(error instanceof Error ? error.message : error);
  }
}

type Seeded = { project: string; tickets: string[]; removed: string; conversations: string[]; messages: string[]; contribution: string };

type OrgExtras = { general: string; installation: string };

/** A conversa geral ("Meu chat") da pessoa e a instalação do GitHub, uma de cada por organização. */
async function seedOrgExtras(orgId: string, person: string): Promise<OrgExtras> {
  const client = await owner.connect();
  try {
    await client.query("begin");
    const id = randomUUID();
    await client.query("insert into conversations (org_id, id, kind, owner_person_id, root_id) values ($1, $2, 'general', $3, $2)", [orgId, id, person]);
    await client.query("insert into conversation_participants (org_id, conversation_id, person_id) values ($1, $2, $3)", [orgId, id, person]);
    await client.query("insert into conversation_messages (org_id, conversation_id, author_person_id, body) values ($1, $2, $3, 'Oi')", [orgId, id, person]);
    const installation = await client.query<{ id: string }>("insert into github_installations (org_id, installation_id, account_login, account_type, repository_selection) values ($1, $2, 'acc', 'Organization', 'all') returning id", [orgId, ++counter]);
    await client.query("commit");
    return { general: id, installation: installation.rows[0]?.id ?? "" };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Um projeto cheio: tudo o que pode pendurar num projeto e nos tickets dele, pelo papel dono, numa transação (gatilhos adiados). */
async function seedFullProject(orgId: string, base: Ids, key: string, { general, installation }: OrgExtras): Promise<Seeded> {
  const client = await owner.connect();
  const one = async (sql: string, params: unknown[]): Promise<string> => (await client.query<{ id: string }>(sql, params)).rows[0]?.id ?? "";
  try {
    await client.query("begin");
    const p = base.person;
    const project = await one("insert into projects (org_id, name, key) values ($1, $2, $3) returning id", [orgId, `Projeto ${key}`, key]);
    await client.query("insert into project_memberships (org_id, project_id, person_id, role) values ($1, $2, $3, 'manager')", [orgId, project, p]);
    await client.query("insert into project_teams (org_id, project_id, team_id) values ($1, $2, $3)", [orgId, project, base.team]);
    const parent = await one("insert into tickets (org_id, project_id, number, title, created_by_person_id) values ($1, $2, 1, 'Pai secreto', $3) returning id", [orgId, project, p]);
    const child = await one("insert into tickets (org_id, project_id, number, title, created_by_person_id, parent_id) values ($1, $2, 2, 'Filho', $3, $4) returning id", [orgId, project, p, parent]);
    const grandchild = await one("insert into tickets (org_id, project_id, number, title, created_by_person_id, parent_id) values ($1, $2, 3, 'Neto', $3, $4) returning id", [orgId, project, p, child]);
    await client.query("insert into ticket_relations (org_id, project_id, from_ticket_id, to_ticket_id, kind, need) values ($1, $2, $3, $4, 'depends_on', 'start')", [orgId, project, child, parent]);
    await client.query("insert into ticket_assignees (org_id, ticket_id, person_id) values ($1, $2, $3)", [orgId, child, p]);
    const contribution = await one("insert into ticket_contributions (org_id, project_id, ticket_id, area_id, created_by_person_id) values ($1, $2, $3, $4, $5) returning id", [orgId, project, child, base.area, p]);
    await client.query("insert into ticket_contribution_people (org_id, contribution_id, person_id) values ($1, $2, $3)", [orgId, contribution, p]);
    await client.query("insert into ticket_comments (org_id, project_id, ticket_id, author_person_id, body, contribution_id) values ($1, $2, $3, $4, 'Comentário', $5)", [orgId, project, child, p, contribution]);
    await client.query("insert into ticket_comments (org_id, project_id, ticket_id, author_person_id, body) values ($1, $2, $3, $4, 'Outro')", [orgId, project, parent, p]);
    const draft = await one("insert into ticket_conversations (org_id, project_id, author_person_id, status, created_ticket_id) values ($1, $2, $3, 'ticket_created', $4) returning id", [orgId, project, p, child]);
    await client.query("insert into ticket_conversation_messages (org_id, conversation_id, position, author, body) values ($1, $2, 1, 'person', 'Rascunho')", [orgId, draft]);
    await client.query("insert into placement_decisions (org_id, project_id, conversation_id, ticket_id, uncertain) values ($1, $2, $3, $4, false)", [orgId, project, draft, child]);
    await client.query("insert into branch_summaries (org_id, project_id, ticket_id, summary, content_mark, model) values ($1, $2, $3, 'Resumo', 'marca', 'm')", [orgId, project, parent]);
    await client.query("insert into ticket_embeddings (org_id, ticket_id, project_id, model, dimensions, content_hash, embedding) values ($1, $2, $3, 'voyage', 512, 'h1', $4::vector)", [orgId, child, project, `[${Array(512).fill(0.1).join(",")}]`]);
    const label = await one("insert into project_labels (org_id, project_id, name, name_key, color) values ($1, $2, 'Bug', 'bug', 'rose') returning id", [orgId, project]);
    await client.query("insert into ticket_labels (org_id, project_id, ticket_id, label_id) values ($1, $2, $3, $4)", [orgId, project, child, label]);
    await client.query("insert into project_label_origins (org_id, project_id, provider, external_id, applied_name, applied_color, label_id) values ($1, $2, 'linear', $3, 'Bug', 'rose', $4)", [orgId, project, unique(), label]);
    await client.query("insert into project_external_sources (org_id, project_id, provider, external_workspace_id, external_workspace_name, external_team_id, external_team_key, external_team_name, linked_by_person_id) values ($1, $2, 'linear', $3, 'W', $4, 'T', 'Time', $5)", [orgId, project, unique(), unique(), p]);
    const run = await one("insert into external_import_runs (org_id, project_id, provider, started_by_person_id, mode, phase, destination_ticket_id) values ($1, $2, 'linear', $3, 'categorize', 'categorize', $4) returning id", [orgId, project, p, parent]);
    await client.query("insert into external_categorize_items (org_id, run_id, project_id, ticket_id, position) values ($1, $2, $3, $4, 1)", [orgId, run, project, child]);
    await client.query("insert into ticket_external_refs (org_id, ticket_id, project_id, provider, kind, external_id, source_snapshot, applied_snapshot) values ($1, $2, $3, 'linear', 'issue', $4, '{}', '{}')", [orgId, child, project, unique()]);
    await client.query("insert into external_item_refs (org_id, project_id, ticket_id, provider, kind, external_id) values ($1, $2, $3, 'linear', 'comment', $4)", [orgId, project, child, unique()]);
    await client.query("insert into external_history_entries (org_id, project_id, ticket_id, provider, external_id, occurred_at) values ($1, $2, $3, 'linear', $4, now())", [orgId, project, child, unique()]);
    const repo = await one("insert into project_repositories (org_id, project_id, installation_row_id, repo_id, full_name, html_url, private, default_branch) values ($1, $2, $3, $4, 'a/b', 'https://x', false, 'main') returning id", [orgId, project, installation, ++counter]);
    await client.query("insert into ticket_code_links (org_id, project_id, ticket_id, project_repository_id, kind, ref, state, url, seen_at) values ($1, $2, $3, $4, 'branch', 'feat/x', 'active', 'https://x', now())", [orgId, project, child, repo]);
    await client.query("insert into access_tokens (org_id, person_id, project_id, name, token_prefix, token_hash, scope, expires_at) values ($1, $2, $3, 'T', 'abcd1234', $4, 'write', now() + interval '90 days')", [orgId, p, project, hash()]);

    // Conversa do ticket com o assistente, e uma thread de assunto dentro dela.
    const chat = randomUUID();
    await client.query("insert into conversations (org_id, id, kind, owner_person_id, project_id, ticket_id, root_id) values ($1, $2, 'ticket', $3, $4, $5, $2)", [orgId, chat, p, project, child]);
    await client.query("insert into conversation_participants (org_id, conversation_id, person_id) values ($1, $2, $3)", [orgId, chat, p]);
    const opening = await one("insert into conversation_messages (org_id, conversation_id, author_person_id, body) values ($1, $2, $3, 'Abre') returning id", [orgId, chat, p]);
    const topic = randomUUID();
    await client.query("insert into conversations (org_id, id, kind, purpose, owner_person_id, project_id, ticket_id, parent_id, root_id, depth, opening_message_id) values ($1, $2, 'thread', 'topic', $3, $4, $5, $6, $6, 1, $7)", [orgId, topic, p, project, child, chat, opening]);
    await client.query("insert into conversation_participants (org_id, conversation_id, person_id) values ($1, $2, $3)", [orgId, topic, p]);
    const inTopic = await one("insert into conversation_messages (org_id, conversation_id, author_person_id, body) values ($1, $2, $3, 'Dentro') returning id", [orgId, topic, p]);
    // Thread sobre um ticket do projeto aberta no "Meu chat" (como apagar o ticket já faz, ela vai junto; a mensagem que a abriu fica).
    const generalOpening = await one("insert into conversation_messages (org_id, conversation_id, author_person_id, body) values ($1, $2, $3, 'Sobre o ticket') returning id", [orgId, general, p]);
    const aboutTicket = randomUUID();
    await client.query("insert into conversations (org_id, id, kind, purpose, owner_person_id, project_id, ticket_id, parent_id, root_id, depth, opening_message_id) values ($1, $2, 'thread', 'people', $3, $4, $5, $6, $6, 1, $7)", [orgId, aboutTicket, p, project, parent, general, generalOpening]);
    await client.query("insert into conversation_participants (org_id, conversation_id, person_id) values ($1, $2, $3)", [orgId, aboutTicket, p]);
    const inAbout = await one("insert into conversation_messages (org_id, conversation_id, author_person_id, body) values ($1, $2, $3, 'Na thread') returning id", [orgId, aboutTicket, p]);

    // Eventos do projeto e dos tickets (o título vai no payload).
    await client.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, 'project.created', 'project', $3, $4)", [orgId, p, project, { name: `Projeto ${key}`, key }]);
    await client.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, 'ticket.created', 'ticket', $3, $4)", [orgId, p, parent, { key: `${key}-1`, title: "Pai secreto" }]);
    // Um ticket já removido do projeto: só sobram os eventos dele, achados pela chave (a terceira cláusula do gatilho).
    const removed = randomUUID();
    await client.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, 'ticket.created', 'ticket', $3, $4)", [orgId, p, removed, { key: `${key}-4`, title: "Removido secreto" }]);
    await client.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, 'ticket.deleted', 'ticket', $3, $4)", [orgId, p, removed, { key: `${key}-4`, title: "Removido secreto" }]);
    await client.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, 'ticket.updated', 'ticket', $3, '{}')", [orgId, p, grandchild]);
    await client.query("commit");
    return { project, tickets: [parent, child, grandchild], removed, conversations: [chat, topic, aboutTicket], messages: [opening, inTopic, inAbout], contribution };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Linhas por tabela, pelo catálogo: toda tabela do schema, por organização. */
async function countsByTable(orgId: string): Promise<Record<string, number>> {
  const tables = await owner.query<{ table_name: string }>("select table_name from information_schema.columns where table_schema = 'public' and column_name = 'org_id' order by 1");
  const out: Record<string, number> = {};
  for (const { table_name } of tables.rows) {
    const rows = await owner.query<{ n: string }>(`select count(*) n from "${table_name}" where org_id = $1`, [orgId]);
    out[table_name] = Number(rows.rows[0]?.n ?? 0);
  }
  return out;
}

/** Linhas que ainda citam o projeto ou um ticket dele, em toda tabela com `project_id` ou `*ticket_id`, pelo catálogo. */
async function leftovers(project: string, tickets: string[]): Promise<Record<string, number>> {
  const columns = await owner.query<{ table_name: string; column_name: string; udt_name: string }>(
    "select table_name, column_name, udt_name from information_schema.columns where table_schema = 'public' and (column_name = 'project_id' or column_name like '%ticket_id') and table_name <> 'deleted_projects'",
  );
  const out: Record<string, number> = {};
  for (const { table_name, column_name } of columns.rows) {
    const rows = await owner.query<{ n: string }>(`select count(*) n from "${table_name}" where "${column_name}"::text = any($1::text[])`, [[project, ...tickets]]);
    const n = Number(rows.rows[0]?.n ?? 0);
    if (n > 0) out[`${table_name}.${column_name}`] = n;
  }
  const events = await owner.query<{ n: string }>("select count(*) n from activity_events where subject_id = any($1::text[])", [[project, ...tickets]]);
  if (Number(events.rows[0]?.n) > 0) out["activity_events.subject_id"] = Number(events.rows[0]?.n);
  return out;
}

let extras: OrgExtras;
let otherExtras: OrgExtras;
beforeAll(async () => {
  owner = ownerPool();
  prisma = appPrisma();
  ids = await seedOrg(owner, ORG);
  otherIds = await seedOrg(owner, OTHER_ORG);
  extras = await seedOrgExtras(ORG, ids.person);
  otherExtras = await seedOrgExtras(OTHER_ORG, otherIds.person);
});
afterAll(async () => {
  await prisma.$disconnect();
  await owner.end();
});

describe("access_tokens.project_admin", () => {
  async function token(scope: "read" | "write", admin?: boolean): Promise<string> {
    const rows = await owner.query<{ id: string }>(
      `insert into access_tokens (org_id, person_id, project_id, name, token_prefix, token_hash, scope, expires_at${admin === undefined ? "" : ", project_admin"})
       values ($1, $2, $3, 'T', 'abcd1234', $4, $5, now() + interval '90 days'${admin === undefined ? "" : `, ${admin}`}) returning id`,
      [ORG, ids.person, ids.project, hash(), scope],
    );
    return rows.rows[0]?.id ?? "";
  }
  it("nasce desligado", async () => {
    const id = await token("write");
    expect((await owner.query("select project_admin from access_tokens where id = $1", [id])).rows[0]).toEqual({ project_admin: false });
  });
  it("aceita o alcance junto com escrita", async () => {
    const id = await token("write", true);
    expect((await owner.query("select project_admin from access_tokens where id = $1", [id])).rows[0]).toEqual({ project_admin: true });
  });
  it("recusa o alcance num token de leitura", async () => {
    expect(await failure(() => token("read", true))).toMatch(/access_tokens_project_admin_check/);
  });
  it("o papel da aplicação não muda o alcance depois de criado", async () => {
    const id = await token("write");
    const code = await failure(() => asTenant(prisma, ORG, (tx) => tx.$executeRaw`update access_tokens set project_admin = true where id = ${id}::uuid`));
    expect(code).toMatch(/permission denied/i);
  });
});

describe("deleted_projects", () => {
  it("o papel da aplicação grava e lê o registro da própria organização, sem título nem texto", async () => {
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`insert into deleted_projects (org_id, project_id, project_key, ticket_count, deleted_by_person_id) values (${ORG}, ${randomUUID()}::uuid, 'OLD', 7, ${ids.person}::uuid)`);
    const rows = await asTenant(prisma, ORG, (tx) => tx.$queryRaw<{ project_key: string; ticket_count: number }[]>`select project_key, ticket_count from deleted_projects where project_key = 'OLD'`);
    expect(rows).toEqual([{ project_key: "OLD", ticket_count: 7 }]);
    const columns = await owner.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'deleted_projects' order by ordinal_position");
    expect(columns.rows.map((row) => row.column_name).sort()).toEqual(["deleted_at", "deleted_by_person_id", "id", "org_id", "project_id", "project_key", "ticket_count"]);
  });
  it("não enxerga nem grava o de outra organização", async () => {
    const seen = await asTenant(prisma, OTHER_ORG, (tx) => tx.$queryRaw<unknown[]>`select 1 from deleted_projects where project_key = 'OLD'`);
    expect(seen).toEqual([]);
    const code = await failure(() => asTenant(prisma, OTHER_ORG, (tx) => tx.$executeRaw`insert into deleted_projects (org_id, project_id, project_key, ticket_count, deleted_by_person_id) values (${ORG}, ${randomUUID()}::uuid, 'X', 1, ${ids.person}::uuid)`));
    expect(code).toMatch(/row-level security/i);
  });
  it("o registro não muda nem some pelo papel da aplicação", async () => {
    expect(await failure(() => asTenant(prisma, ORG, (tx) => tx.$executeRaw`update deleted_projects set ticket_count = 0`))).toMatch(/permission denied/i);
    expect(await failure(() => asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from deleted_projects`))).toMatch(/permission denied/i);
  });
});

describe("apagar projeto pelo papel da aplicação", () => {
  it("leva tudo o que é do projeto e nada de outro projeto ou de outra organização", async () => {
    const doomed = await seedFullProject(ORG, ids, "GONE", extras);
    await seedFullProject(ORG, ids, "STAY", extras);
    await seedFullProject(OTHER_ORG, otherIds, "GONE", otherExtras);
    const before = await countsByTable(ORG);
    const otherBefore = await countsByTable(OTHER_ORG);
    const doomedRows = await countsFor(doomed);

    const deleted = await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${doomed.project}::uuid`);
    expect(deleted).toBe(1);

    expect(await leftovers(doomed.project, [...doomed.tickets, doomed.removed])).toEqual({});
    const remaining = await owner.query("select count(*)::int n from conversations where id = any($1::uuid[])", [doomed.conversations]);
    expect(remaining.rows[0]).toEqual({ n: 0 });
    const messages = await owner.query("select count(*)::int n from conversation_messages where id = any($1::uuid[])", [doomed.messages]);
    expect(messages.rows[0]).toEqual({ n: 0 });
    const people = await owner.query("select count(*)::int n from ticket_contribution_people where contribution_id = $1", [doomed.contribution]);
    expect(people.rows[0]).toEqual({ n: 0 });

    // Só some o que era do projeto; a conversa geral, a mensagem que abriu a thread, pessoas, times e áreas ficam.
    const after = await countsByTable(ORG);
    const expected = Object.fromEntries(Object.entries(before).map(([table, n]) => [table, n - (doomedRows[table] ?? 0)]));
    expect(after).toEqual(expected);
    expect(await countsByTable(OTHER_ORG)).toEqual(otherBefore);
    expect((await owner.query("select count(*)::int n from conversations where id = $1", [extras.general])).rows[0]).toEqual({ n: 1 });
  });

  it("leva também os eventos de tickets já removidos do projeto (o `ticket.deleted` guarda o título), achados pela chave", async () => {
    const doomed = await seedFullProject(ORG, ids, "ORPH", extras);
    const kept = await seedFullProject(ORG, ids, "ORPHX", extras);
    void kept;
    const removed = randomUUID();
    const event = (subject: string, kind: string, payload: object) =>
      owner.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, $3, 'ticket', $4, $5)", [ORG, ids.person, kind, subject, payload]);
    await event(removed, "ticket.created", { key: "ORPH-9", title: "Título removido" });
    await event(removed, "ticket.updated", { from: { title: "Título removido" } });
    await event(removed, "ticket.deleted", { key: "ORPH-9", title: "Título removido" });
    const other = randomUUID();
    await event(other, "ticket.deleted", { key: "ORPHX-9", title: "De outro projeto" });
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${doomed.project}::uuid`);
    expect((await owner.query("select count(*)::int n from activity_events where subject_id = $1", [removed])).rows[0]).toEqual({ n: 0 });
    expect((await owner.query("select count(*)::int n from activity_events where payload::text like '%Título removido%'")).rows[0]).toEqual({ n: 0 });
    expect((await owner.query("select count(*)::int n from activity_events where subject_id = $1", [other])).rows[0]).toEqual({ n: 1 });
  });

  const event = (subject: string, kind: string, payload: object) =>
    owner.query("insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) values ($1, $2, $3, 'ticket', $4, $5)", [ORG, ids.person, kind, subject, payload]);
  const eventCount = async (subject: string): Promise<number> =>
    Number((await owner.query<{ n: string }>("select count(*) n from activity_events where subject_id = $1", [subject])).rows[0]?.n ?? 0);

  it("não leva evento de ticket vivo de outro projeto cujo `payload.key` tem a chave do projeto apagado", async () => {
    // Caso da chave de projeto trocada por SQL: o ticket vivo de STAYA guarda eventos com a chave antiga, igual à do projeto apagado.
    const doomed = await seedFullProject(ORG, ids, "VICT", extras);
    const alive = await seedFullProject(ORG, ids, "STAYA", extras);
    const live = alive.tickets[1] ?? "";
    await event(live, "ticket.created", { key: "VICT-2", title: "Vivo" });
    await event(live, "ticket.updated", { key: "VICT-2" });
    const before = await eventCount(live);
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${doomed.project}::uuid`);
    expect(await eventCount(live)).toBe(before);
  });

  it("não leva evento de outro projeto que cita a chave em outros campos", async () => {
    const doomed = await seedFullProject(ORG, ids, "CITE", extras);
    const alive = await seedFullProject(ORG, ids, "STAYB", extras);
    const live = alive.tickets[0] ?? "";
    const gone = randomUUID();
    await event(live, "ticket.relation_added", { key: "STAYB-1", dependsOnKey: "CITE-1" });
    await event(live, "ticket.relation_added", { key: "STAYB-1", relatedKey: "CITE-2" });
    await event(gone, "ticket.deleted", { key: "STAYB-8", relatedKey: "CITE-3", title: "Removido de STAYB" });
    const [liveBefore, goneBefore] = [await eventCount(live), await eventCount(gone)];
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${doomed.project}::uuid`);
    expect([await eventCount(live), await eventCount(gone)]).toEqual([liveBefore, goneBefore]);
  });

  it("chave reutilizada: apagar, criar outro com a mesma chave e apagar de novo não leva nada de terceiros", async () => {
    const alive = await seedFullProject(ORG, ids, "STAYC", extras);
    const live = alive.tickets[2] ?? "";
    const gone = randomUUID();
    await event(gone, "ticket.deleted", { key: "STAYC-7", title: "Removido de STAYC" });
    const first = await seedFullProject(ORG, ids, "REUSE", extras);
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${first.project}::uuid`);
    const second = await seedFullProject(ORG, ids, "REUSE", extras);
    expect(await eventCount(second.removed)).toBe(2);
    const [liveBefore, goneBefore] = [await eventCount(live), await eventCount(gone)];
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${second.project}::uuid`);
    expect(await eventCount(second.removed)).toBe(0);
    expect([await eventCount(live), await eventCount(gone)]).toEqual([liveBefore, goneBefore]);
  });

  it("não procura eventos pela chave quando ela não tem o formato de chave (ela entra numa expressão regular)", async () => {
    const odd = await owner.query<{ id: string }>("insert into projects (org_id, name, key) values ($1, 'Chave torta', 'Q.*') returning id", [ORG]);
    const gone = randomUUID();
    await event(gone, "ticket.deleted", { key: "QAB-1", title: "Removido de outro projeto" });
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${odd.rows[0]?.id ?? ""}::uuid`);
    expect(await eventCount(gone)).toBe(1);
  });

  it("o gatilho roda com `search_path` fixo, `pg_temp` por último", async () => {
    const rows = await owner.query<{ proconfig: string[] }>("select proconfig from pg_proc where proname = 'projects_delete_activity'");
    expect(rows.rows[0]?.proconfig).toEqual(["search_path=public, pg_temp"]);
  });

  it("thread de criação no \"Meu chat\" que não chegou a criar ticket fica, descartada: o rascunho e o diálogo dele saem", async () => {
    const doomed = await seedFullProject(ORG, ids, "DRAFT", extras);
    const p = ids.person;
    const client = await owner.connect();
    let thread = "";
    let opening = "";
    let draft = "";
    try {
      await client.query("begin");
      draft = (await client.query<{ id: string }>("insert into ticket_conversations (org_id, project_id, author_person_id, status, draft_title, draft_description) values ($1, $2, $3, 'open', 'Rascunho secreto', 'Descrição secreta') returning id", [ORG, doomed.project, p])).rows[0]?.id ?? "";
      await client.query("insert into ticket_conversation_messages (org_id, conversation_id, position, author, body) values ($1, $2, 1, 'person', 'Diálogo secreto')", [ORG, draft]);
      opening = (await client.query<{ id: string }>("insert into conversation_messages (org_id, conversation_id, author_person_id, body) values ($1, $2, $3, 'Quero um ticket') returning id", [ORG, extras.general, p])).rows[0]?.id ?? "";
      thread = randomUUID();
      await client.query(
        "insert into conversations (org_id, id, kind, purpose, title, owner_person_id, parent_id, root_id, depth, opening_message_id, ticket_conversation_id) values ($1, $2, 'thread', 'creation', 'Novo ticket', $3, $4, $4, 1, $5, $6)",
        [ORG, thread, p, extras.general, opening, draft],
      );
      await client.query("insert into conversation_participants (org_id, conversation_id, person_id) values ($1, $2, $3)", [ORG, thread, p]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }

    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${doomed.project}::uuid`);

    expect((await owner.query("select purpose, title, ticket_conversation_id from conversations where id = $1", [thread])).rows).toEqual([{ purpose: "creation", title: "Novo ticket", ticket_conversation_id: null }]);
    expect((await owner.query("select body from conversation_messages where id = $1", [opening])).rows).toEqual([{ body: "Quero um ticket" }]);
    expect((await owner.query("select count(*)::int n from conversation_participants where conversation_id = $1", [thread])).rows[0]).toEqual({ n: 1 });
    expect((await owner.query("select count(*)::int n from ticket_conversations where id = $1", [draft])).rows[0]).toEqual({ n: 0 });
    expect((await owner.query("select count(*)::int n from ticket_conversation_messages where conversation_id = $1", [draft])).rows[0]).toEqual({ n: 0 });
  });

  it("a chave fica livre para um projeto novo", async () => {
    const doomed = await seedFullProject(ORG, ids, "AGAIN", extras);
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${doomed.project}::uuid`);
    const created = await asTenant(prisma, ORG, (tx) => tx.$executeRaw`insert into projects (org_id, name, key) values (${ORG}, 'Novo', 'AGAIN')`);
    expect(created).toBe(1);
  });

  it("o papel da aplicação não apaga projeto de outra organização", async () => {
    const theirs = await owner.query<{ id: string }>("select id from projects where org_id = $1 and key = 'GONE'", [OTHER_ORG]);
    const id = theirs.rows[0]?.id ?? "";
    const deleted = await asTenant(prisma, ORG, (tx) => tx.$executeRaw`delete from projects where id = ${id}::uuid`);
    expect(deleted).toBe(0);
    expect((await owner.query("select count(*)::int n from projects where id = $1", [id])).rows[0]).toEqual({ n: 1 });
  });
});

/** Quantas linhas de cada tabela são do projeto semeado (o que deve sumir), contadas antes de apagar. */
async function countsFor(seeded: Seeded): Promise<Record<string, number>> {
  const ticketIds = seeded.tickets;
  const q = async (sql: string, params: unknown[]): Promise<number> => Number((await owner.query<{ n: string }>(sql, params)).rows[0]?.n ?? 0);
  const out: Record<string, number> = {};
  const columns = await owner.query<{ table_name: string }>("select distinct table_name from information_schema.columns where table_schema = 'public' and column_name = 'project_id' and table_name <> 'deleted_projects'");
  for (const { table_name } of columns.rows) out[table_name] = await q(`select count(*) n from "${table_name}" where project_id = $1`, [seeded.project]);
  out["projects"] = 1;
  out["tickets"] = ticketIds.length;
  out["ticket_assignees"] = await q("select count(*) n from ticket_assignees where ticket_id = any($1::uuid[])", [ticketIds]);
  out["ticket_contribution_people"] = await q("select count(*) n from ticket_contribution_people where contribution_id = $1", [seeded.contribution]);
  out["ticket_conversation_messages"] = await q("select count(*) n from ticket_conversation_messages m join ticket_conversations c on c.org_id = m.org_id and c.id = m.conversation_id where c.project_id = $1", [seeded.project]);
  out["external_categorize_items"] = await q("select count(*) n from external_categorize_items where project_id = $1", [seeded.project]);
  out["conversation_messages"] = await q("select count(*) n from conversation_messages where conversation_id = any($1::uuid[])", [seeded.conversations]);
  out["conversation_participants"] = await q("select count(*) n from conversation_participants where conversation_id = any($1::uuid[])", [seeded.conversations]);
  out["repository_sync_pages"] = 0;
  out["activity_events"] = await q("select count(*) n from activity_events where subject_id = any($1::text[])", [[seeded.project, ...ticketIds, seeded.removed]]);
  return out;
}
