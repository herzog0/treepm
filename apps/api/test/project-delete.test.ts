/* eslint-disable @typescript-eslint/no-explicit-any -- inspeciona respostas JSON */
import { describe, expect, it } from "vitest";
import { useTokenHarness } from "./access-token-support.js";
import { seedProject } from "./mcp-support.js";
import { ORG, OTHER_ORG, as } from "./world.js";

// ADR 0072 (TREEPM-609): `DELETE /projects/:id` (arquivado, permissão de administrar, chave de confirmação, registro) e o alcance
// "administrar o projeto" na criação do token.
const h = useTokenHarness();
const priv = () => h.world().projects.priv;
const P = () => h.world().people;
const code = (res: { body: any }) => res.body?.error?.code ?? res.body?.code;

async function archive(projectId = priv()): Promise<void> {
  const res = await h.call("PATCH", `/api/projects/${projectId}`, as("manager"), { archived: true });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}
const del = (who: Parameters<typeof as>[0], body: unknown = { confirmKey: "PRIV" }, projectId = priv(), orgId = ORG) =>
  h.call("DELETE", `/api/projects/${projectId}`, as(who, orgId), body);
const count = async (sql: string, params: unknown[]) => Number((await h.pool.query<{ n: string }>(sql, params)).rows[0]?.n ?? 0);

describe("DELETE /api/projects/:id", () => {
  it("projeto ativo é recusado com erro próprio, e nada some", async () => {
    await seedProject(h.pool, priv(), P().manager, P().contributor);
    const res = await del("manager");
    expect(res.status).toBe(409);
    expect(code(res)).toBe("project_not_archived");
    expect(await count("select count(*) n from tickets where project_id = $1", [priv()])).toBe(4);
  });

  it("a chave de confirmação precisa ser a do projeto", async () => {
    await archive();
    const wrong = await del("manager", { confirmKey: "OPEN" });
    expect(wrong.status).toBe(409);
    expect(code(wrong)).toBe("confirm_key_mismatch");
    expect((await del("manager", { confirmKey: "priv" })).status, "maiúsculas contam").toBe(409);
    expect((await del("manager", { confirmKey: " PRIV " })).status, "espaços contam, como no MCP").toBe(409);
    expect((await del("manager", {})).status).toBe(400);
    expect((await del("manager", { confirmKey: "PRIV", extra: 1 })).status).toBe(400);
    expect(await count("select count(*) n from projects where id = $1", [priv()])).toBe(1);
  });

  it("só quem administra o projeto apaga; quem não o enxerga recebe 404", async () => {
    await archive();
    expect((await del("contributor")).status).toBe(403);
    expect((await del("reader")).status).toBe(403);
    expect((await del("plain")).status).toBe(404);
    expect((await del("outsider", { confirmKey: "PRIV" }, priv(), OTHER_ORG)).status).toBe(404);
    expect(await count("select count(*) n from projects where id = $1", [priv()])).toBe(1);
  });

  it("apaga o projeto e tudo o que é dele, grava o registro sem título e libera a chave", async () => {
    await seedProject(h.pool, priv(), P().manager, P().contributor);
    await h.enableMcp();
    const token = await h.create("contributor", priv());
    expect(token.status).toBe(201);
    // Um ticket removido antes pela rota: o `ticket.deleted` dele guarda o título.
    const removedTicket = (await h.pool.query<{ id: string }>("select id from tickets where project_id = $1 and number = 4", [priv()])).rows[0]?.id ?? "";
    const removal = await h.call("DELETE", `/api/tickets/${removedTicket}`, as("manager"));
    expect(removal.status, JSON.stringify(removal.body)).toBeLessThan(300);
    const ticketIds = (await h.pool.query<{ id: string }>("select id from tickets where project_id = $1", [priv()])).rows.map((row) => row.id);
    await h.pool.query(
      "insert into activity_events (org_id, actor_person_id, kind, subject_type, subject_id, payload) select $1, $2, 'ticket.updated', 'ticket', unnest($3::text[]), '{}'",
      [ORG, P().manager, ticketIds],
    );
    const ticketEvents = () => count("select count(*) n from activity_events where subject_type = 'ticket' and subject_id = any($1::text[])", [[...ticketIds, removedTicket]]);
    expect(await count("select count(*) n from activity_events where subject_id = $1 and kind = 'ticket.deleted'", [removedTicket])).toBe(1);
    expect(await ticketEvents()).toBeGreaterThan(ticketIds.length);
    await archive();
    const res = await del("manager");
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await ticketEvents(), "eventos dos tickets do projeto, inclusive do removido antes").toBe(0);
    expect(await count("select count(*) n from projects where id = $1", [priv()])).toBe(0);
    expect(await count("select count(*) n from tickets where project_id = $1", [priv()])).toBe(0);
    expect(await count("select count(*) n from access_tokens where project_id = $1", [priv()])).toBe(0);
    expect(await count("select count(*) n from activity_events where subject_id = $1", [priv()])).toBe(0);
    const record = await h.pool.query("select org_id, project_id, project_key, ticket_count, deleted_by_person_id from deleted_projects");
    expect(record.rows).toEqual([{ org_id: ORG, project_id: priv(), project_key: "PRIV", ticket_count: 3, deleted_by_person_id: P().manager }]);
    // O outro projeto da organização e o de B, com a mesma chave, ficam.
    expect(await count("select count(*) n from projects where key = 'OPEN' and org_id = $1", [ORG])).toBe(1);
    expect(await count("select count(*) n from projects where key = 'PRIV' and org_id = $1", [OTHER_ORG])).toBe(1);
    // A chave fica livre.
    const again = await h.call("POST", "/api/projects", as("admin"), { name: "De novo", key: "PRIV" });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });

  it("o administrador da organização também apaga; repetir dá 404", async () => {
    await archive();
    expect((await del("admin")).status).toBe(204);
    expect((await del("admin")).status).toBe(404);
  });
});

/** Roda `work` com uma transação do papel dono aberta (e as travas dela seguras), e desfaz ou confirma no fim. */
async function holding<T>(sql: string, params: unknown[], work: (commit: () => Promise<void>) => Promise<T>, end: "rollback" | "commit" = "rollback"): Promise<T> {
  const client = await h.pool.connect();
  let open = true;
  const finish = async (how: "rollback" | "commit") => {
    if (open) await client.query(how);
    open = false;
  };
  try {
    await client.query("begin");
    await client.query(sql, params);
    return await work(() => finish("commit"));
  } finally {
    await finish(end);
    client.release();
  }
}
/** A resposta, ou "presa" se não chegar em 3 s (a rota esperando uma trava). */
const within = <T>(promise: PromiseLike<T>) =>
  Promise.race([Promise.resolve(promise), new Promise<"presa">((resolve) => setTimeout(() => resolve("presa"), 3000))]);
/** Espera até alguma conexão estar parada numa trava. */
async function someoneWaits(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await count("select count(*) n from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()", [])) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("ninguém esperou a trava");
}

describe("DELETE /api/projects/:id e as travas", () => {
  it("a recusa (projeto ativo ou chave errada) sai antes de travar os tickets", async () => {
    await seedProject(h.pool, priv(), P().manager, P().contributor);
    await holding("select id from tickets where project_id = $1 for update", [priv()], async () => {
      const active = await within(del("manager"));
      expect(active === "presa" ? active : code(active)).toBe("project_not_archived");
    });
    await archive();
    await holding("select id from tickets where project_id = $1 for update", [priv()], async () => {
      const wrong = await within(del("manager", { confirmKey: "OPEN" }));
      expect(wrong === "presa" ? wrong : code(wrong)).toBe("confirm_key_mismatch");
    });
    expect(await count("select count(*) n from projects where id = $1", [priv()])).toBe(1);
  });

  it("desarquivado enquanto o apagar esperava a trava: recusa depois de travar", async () => {
    await seedProject(h.pool, priv(), P().manager, P().contributor);
    await archive();
    const res = await holding("update projects set archived_at = null where id = $1", [priv()], async (commit) => {
      const pending = Promise.resolve(del("manager")); // o supertest só envia no `then`
      await someoneWaits();
      await commit();
      return pending;
    });
    expect(code(res)).toBe("project_not_archived");
    expect(await count("select count(*) n from projects where id = $1", [priv()])).toBe(1);
  });
});

describe("projeto que sumiu no meio da mudança", () => {
  for (const [label, body] of [["renomear", { name: "Outro nome" }], ["desarquivar", { archived: false }]] as const) {
    it(`${label} enquanto outro apaga o projeto dá 404, não 500`, async () => {
      await archive();
      const res = await holding("delete from projects where id = $1", [priv()], async (commit) => {
        const pending = Promise.resolve(h.call("PATCH", `/api/projects/${priv()}`, as("manager"), body)); // o supertest só envia no `then`
        await someoneWaits();
        await commit();
        return pending;
      });
      expect(res.status, JSON.stringify(res.body)).toBe(404);
    });
  }
});

describe("o alcance \"administrar o projeto\" no token", () => {
  it("nasce desligado; quem administra o projeto o pede com escrita; a lista e o evento mostram", async () => {
    await h.enableMcp();
    const plainToken = await h.create("manager", priv(), { scope: "write" });
    const admin = await h.create("manager", priv(), { scope: "write", projectAdmin: true });
    expect([plainToken.status, admin.status]).toEqual([201, 201]);
    expect([plainToken.body.projectAdmin, admin.body.projectAdmin]).toEqual([false, true]);
    const list = (await h.call("GET", "/api/access-tokens", as("manager"))).body as { projectAdmin: boolean }[];
    expect(list.map((t) => t.projectAdmin).sort()).toEqual([false, true]);
    const org = (await h.call("GET", "/api/access-tokens/organization", as("admin"))).body as { projectAdmin: boolean }[];
    expect(org.map((t) => t.projectAdmin).sort()).toEqual([false, true]);
    const events = await h.pool.query("select payload from activity_events where kind = 'access_token.created' order by created_at");
    expect(events.rows.map((row) => row.payload.projectAdmin)).toEqual([false, true]);
  });

  it("só junto com escrita", async () => {
    await h.enableMcp();
    const res = await h.create("manager", priv(), { projectAdmin: true });
    expect(res.status).toBe(400);
    expect((await h.create("manager", priv(), { scope: "write", projectAdmin: "sim" })).status).toBe(400);
  });

  it("só para quem pode administrar o projeto", async () => {
    await h.enableMcp();
    const res = await h.create("contributor", priv(), { scope: "write", projectAdmin: true });
    expect(res.status).toBe(403);
    expect(code(res)).toBe("project_admin_forbidden");
    expect((await h.create("admin", priv(), { scope: "write", projectAdmin: true })).status).toBe(201);
    expect(await count("select count(*) n from access_tokens where project_admin and person_id = $1", [P().contributor])).toBe(0);
  });
});
