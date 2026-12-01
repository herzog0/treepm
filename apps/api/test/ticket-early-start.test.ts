import { describe, expect, it } from "vitest";
import { useHarness } from "./harness.js";
import { as } from "./world.js";
import type { Who } from "./world.js";

// ADR 0073: adiantável é o ticket aberto, sem filhos, com espera ("para começar" aberta), que alguém marcou como possível de começar já.
const h = useHarness();
const P = () => h.world().projects.priv;
type Body = Record<string, unknown>;
type Person = { id: string; displayName: string };
type EarlyStart = { by: Person; at: string; viaMcp: boolean; reason: string | null } | null;
type Detail = { id: string; status: string; place: string | null; earlyStart: EarlyStart; earlyStartVeto: { by: Person; at: string } | null; earlyStartViaMcp: boolean };

const add = async (body: Body = {}): Promise<{ id: string; key: string }> => {
  const res = await h.call("POST", `/api/projects/${P()}/tickets`, as("admin"), { title: "T", ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; key: string };
};
const depend = async (from: string, to: string, need: "start" | "deliver" = "start") => {
  const res = await h.call("POST", `/api/tickets/${from}/dependencies`, as("admin"), { ticketId: to, need });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
/** Um ticket esperando outro ("para começar"): devolve os dois. */
const waiting = async () => {
  const target = await add();
  const a = await add();
  await depend(a.id, target.id);
  return { a, target };
};
const mark = (id: string, body: Body = {}, who: Who = "admin") => h.call("PUT", `/api/tickets/${id}/early-start`, as(who), body);
const clear = (id: string, who: Who = "admin") => h.call("DELETE", `/api/tickets/${id}/early-start`, as(who));
const patch = (id: string, body: Body) => h.call("PATCH", `/api/tickets/${id}`, as("admin"), body);
const detail = async (id: string) => (await h.call("GET", `/api/tickets/${id}`, as("admin"))).body as Detail;
const listed = async (id: string) => ((await h.call("GET", `/api/projects/${P()}/tickets`, as("admin"))).body as Detail[]).find((ticket) => ticket.id === id);
const events = async (kind: string) => (await h.pool.query("select * from activity_events where kind = $1 order by occurred_at, id", [kind])).rows;
const activity = async (id: string) => ((await h.call("GET", `/api/tickets/${id}/activity`, as("admin"))).body as { entries: Body[] }).entries;
const column = async (id: string) =>
  (await h.pool.query("select early_start_at, early_start_veto_at from tickets where id = $1", [id])).rows[0] as { early_start_at: Date | null; early_start_veto_at: Date | null };

describe("marcar e tirar", () => {
  it("marcar deixa o ticket adiantável, com quem, quando e o motivo no detalhe; a lista traz o lugar sem o motivo", async () => {
    const { a } = await waiting();
    expect((await detail(a.id)).place).toBe("next");
    const res = await mark(a.id, { reason: "  A tela sai contra um contrato simulado  " });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as Detail;
    expect(body.place).toBe("early");
    expect(body.earlyStart).toMatchObject({ by: { id: h.world().people.admin }, viaMcp: false, reason: "A tela sai contra um contrato simulado" });
    expect(Date.parse(body.earlyStart?.at ?? "")).not.toBeNaN();
    expect(body.earlyStartVeto).toBeNull();
    const summary = await listed(a.id);
    expect(summary).toMatchObject({ place: "early", earlyStartViaMcp: false });
    expect(summary).not.toHaveProperty("earlyStart");
  });

  it("o motivo da pessoa é opcional; vazio vale sem motivo", async () => {
    const { a } = await waiting();
    expect(((await mark(a.id)).body as Detail).earlyStart?.reason).toBeNull();
    const { a: b } = await waiting();
    expect(((await mark(b.id, { reason: "   " })).body as Detail).earlyStart?.reason).toBeNull();
    const { a: c } = await waiting();
    expect(((await mark(c.id, { reason: null })).body as Detail).earlyStart?.reason).toBeNull();
  });

  it("quem depende de um adiantável continua esperando: ele não conta como livre", async () => {
    const { a } = await waiting();
    const later = await add();
    await depend(later.id, a.id);
    await mark(a.id);
    expect((await detail(later.id)).place).toBe("waiting");
  });

  it("tirar a marca volta o lugar e deixa o veto de quem tirou; tirar sem marca não muda nada", async () => {
    const { a } = await waiting();
    await mark(a.id);
    const res = await clear(a.id);
    expect(res.status).toBe(200);
    const body = res.body as Detail;
    expect(body).toMatchObject({ place: "next", earlyStart: null, earlyStartVeto: { by: { id: h.world().people.admin } } });
    expect((await clear(a.id)).status).toBe(200);
    expect(await events("ticket.early_start_cleared")).toHaveLength(1);
  });

  it("uma pessoa marcar de novo desfaz o veto", async () => {
    const { a } = await waiting();
    await mark(a.id);
    await clear(a.id);
    const res = await mark(a.id);
    expect(res.body).toMatchObject({ place: "early", earlyStartVeto: null });
  });

  it("marcar e tirar entram na linha do tempo; o evento não guarda o motivo", async () => {
    const { a } = await waiting();
    await mark(a.id, { reason: "segredo do motivo" });
    await mark(a.id, { reason: "segredo do motivo" });
    await clear(a.id);
    const marked = await events("ticket.early_start_marked");
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ subject_type: "ticket", subject_id: a.id, actor_person_id: h.world().people.admin });
    expect(marked[0].payload).toEqual({ key: "PRIV-2" });
    expect((await events("ticket.early_start_cleared"))[0].payload).toEqual({ key: "PRIV-2", cause: "removed" });
    const entries = await activity(a.id);
    expect(entries.filter((entry) => entry["type"] === "early_start_marked")).toHaveLength(1);
    expect(entries.find((entry) => entry["type"] === "early_start_cleared")).toMatchObject({ cause: "removed" });
  });
});

describe("quando a marca cai sozinha", () => {
  it("dependência 'para começar' nova derruba a marca, com o evento automático", async () => {
    const { a } = await waiting();
    await mark(a.id);
    const other = await add();
    await depend(a.id, other.id);
    expect(await detail(a.id)).toMatchObject({ place: "next", earlyStart: null, earlyStartVeto: null });
    expect((await column(a.id)).early_start_at).toBeNull();
    const [event] = await events("ticket.early_start_cleared");
    expect(event.payload).toEqual({ key: "PRIV-2", automatic: true, cause: "dependency", dependsOnKey: "PRIV-3" });
    expect((await activity(a.id)).find((entry) => entry["type"] === "early_start_cleared")).toMatchObject({ cause: "dependency", automatic: true });
  });

  it("uma dependência que passa de 'para entregar' a 'para começar' derruba a marca; 'para entregar' nova não", async () => {
    const { a } = await waiting();
    const other = await add();
    await mark(a.id);
    await depend(a.id, other.id, "deliver");
    expect((await detail(a.id)).place).toBe("early");
    await depend(a.id, other.id, "start");
    expect((await detail(a.id)).earlyStart).toBeNull();
    expect(await events("ticket.early_start_cleared")).toHaveLength(1);
  });

  it.each(["done", "cancelled"])("%s limpa a marca, com o evento automático", async (status) => {
    const { a, target } = await waiting();
    await mark(a.id);
    if (status === "done") await patch(target.id, { status: "done" });
    expect((await patch(a.id, { status })).status).toBe(200);
    expect((await column(a.id)).early_start_at).toBeNull();
    const [event] = await events("ticket.early_start_cleared");
    expect(event.payload).toEqual({ key: "PRIV-2", automatic: true, cause: "finished" });
  });

  it("ganhar um filho limpa a marca", async () => {
    const { a } = await waiting();
    await mark(a.id);
    await add({ parentId: a.id });
    expect((await column(a.id)).early_start_at).toBeNull();
    const [event] = await events("ticket.early_start_cleared");
    expect(event.payload).toMatchObject({ key: "PRIV-2", automatic: true, cause: "child" });
  });

  it("aceitar uma ideia dentro do adiantável limpa a marca (a ideia aceita vira filho)", async () => {
    const { a } = await waiting();
    const idea = await add({ parentId: a.id, idea: true });
    await mark(a.id);
    expect((await detail(a.id)).place).toBe("early");
    const accepted = await h.call("POST", `/api/tickets/${idea.id}/idea/accept`, as("admin"));
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect((await column(a.id)).early_start_at).toBeNull();
    expect((await events("ticket.early_start_cleared")).map((event) => event.payload)).toEqual([expect.objectContaining({ automatic: true, cause: "child" })]);
  });

  it("ganhar um filho por mudança de pai também limpa", async () => {
    const { a } = await waiting();
    const loose = await add();
    await mark(a.id);
    expect((await patch(loose.id, { parentId: a.id })).status).toBe(200);
    expect((await column(a.id)).early_start_at).toBeNull();
  });

  it("quando a última espera fecha, o ticket vira livre e a marca deixa de aparecer", async () => {
    const { a, target } = await waiting();
    await mark(a.id);
    await patch(target.id, { status: "done" });
    expect(await detail(a.id)).toMatchObject({ place: "free", earlyStart: null });
    expect(await listed(a.id)).toMatchObject({ place: "free", earlyStartViaMcp: false });
  });

  it("o veto não cai sozinho", async () => {
    const { a } = await waiting();
    await mark(a.id);
    await clear(a.id);
    const other = await add();
    await depend(a.id, other.id);
    expect((await column(a.id)).early_start_veto_at).not.toBeNull();
  });
});

describe("concluir com espera aberta", () => {
  it("adiantável com espera aberta não conclui: 409 com as chaves; em andamento e cancelar passam", async () => {
    const { a, target } = await waiting();
    await mark(a.id);
    expect((await patch(a.id, { status: "in_progress" })).status).toBe(200);
    const res = await patch(a.id, { status: "done" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "ticket_started_early_has_open_dependencies", details: { keys: [target.key] } });
    expect((await detail(a.id)).status).toBe("in_progress");
  });

  it("sem a marca, conclui com espera aberta (limite conhecido)", async () => {
    const { a } = await waiting();
    expect((await patch(a.id, { status: "done" })).status).toBe(200);
  });
});

describe("recusas", () => {
  it("sem espera aberta (livre, só 'para entregar', com filho): 409 early_start_not_waiting", async () => {
    const free = await add();
    expect((await mark(free.id)).body.error.code).toBe("early_start_not_waiting");
    const target = await add();
    const deliver = await add();
    await depend(deliver.id, target.id, "deliver");
    expect((await mark(deliver.id)).status).toBe(409);
    const parent = await add();
    await add({ parentId: parent.id });
    await depend(parent.id, target.id);
    expect((await mark(parent.id)).body.error.code).toBe("early_start_not_waiting");
  });

  it("ticket concluído ou cancelado: 409 ticket_finished", async () => {
    const { a } = await waiting();
    await patch(a.id, { status: "cancelled" });
    const res = await mark(a.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ticket_finished");
  });

  it("motivo longo demais, não texto ou campo a mais: 400", async () => {
    const { a } = await waiting();
    expect((await mark(a.id, { reason: "x".repeat(1001) })).status).toBe(400);
    expect((await mark(a.id, { reason: 42 })).status).toBe(400);
    expect((await mark(a.id, { reason: "ok", extra: 1 })).status).toBe(400);
    expect((await mark(a.id, { reason: "x".repeat(1000) })).status).toBe(200);
  });

  it("leitor: 403; contribuidor pode; quem não vê o projeto: 404", async () => {
    const { a } = await waiting();
    expect((await mark(a.id, {}, "reader")).status).toBe(403);
    expect((await clear(a.id, "reader")).status).toBe(403);
    expect((await mark(a.id, {}, "contributor")).status).toBe(200);
    expect((await clear(a.id, "contributor")).status).toBe(200);
    expect((await mark(a.id, {}, "plain")).status).toBe(404);
    expect((await clear(a.id, "plain")).status).toBe(404);
  });

  it("projeto arquivado: 409 project_archived", async () => {
    const { a } = await waiting();
    await h.pool.query("update projects set archived_at = now() where id = $1", [P()]);
    const res = await mark(a.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("project_archived");
  });

  it("projeto arquivado: tirar a marca também é 409 project_archived, e a marca fica", async () => {
    const { a } = await waiting();
    await mark(a.id);
    await h.pool.query("update projects set archived_at = now() where id = $1", [P()]);
    const res = await clear(a.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("project_archived");
    expect((await column(a.id)).early_start_at).not.toBeNull();
  });
});
