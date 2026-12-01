import { describe, expect, it } from "vitest";
import { TEAM_ENG, linkWithData, useLinearHarness } from "./linear-support.js";
import type { FakeIssue, FakeRelation, FakeTeamData } from "./linear-support.js";
import { as } from "./world.js";

// ADR 0073 na sincronização com o Linear: a marca de adiantável (seção 4) cai com espera nova, com a conclusão ou o cancelamento e
// com filho novo, como na tela; e o adiantável com espera "para começar" aberta não é concluído pelo Linear (fica em desvio, com a
// marca), como o ticket com dependência "para entregar" aberta.
const { h, put } = useLinearHarness();
type Row = Record<string, unknown>;
type RunBody = Record<string, unknown> & { id?: string; done?: boolean; counts?: Record<string, number | boolean> };
const q = async (sql: string, params: unknown[] = []) => (await h.pool.query(sql, params)).rows as Row[];
const open = () => h.world().projects.org;
const post = (path: string, body: unknown = {}) => h.call("POST", `/api/projects/${open()}/linear/runs${path}`, as("admin"), body);

async function runAll(): Promise<RunBody> {
  const run = await post("");
  expect(run.status, JSON.stringify(run.body)).toBe(201);
  for (let i = 0; i < 200; i += 1) {
    const res = await post(`/${(run.body as RunBody).id}/step`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    if (res.body.done) return res.body as RunBody;
  }
  throw new Error("não terminou");
}
type World = { data: Record<string, FakeTeamData>; list: FakeIssue[]; relations: FakeRelation[] };
const world = (list: FakeIssue[], relations: FakeRelation[] = []): World => ({ list, relations, data: { [TEAM_ENG.id]: { projects: [{ id: "lp1", name: "Alfa", status: "started" }], issues: list, relations } } });
const issue = (w: World, id: string): FakeIssue => w.list.find((item) => item.id === id) as FakeIssue;
async function ticketOf(externalId: string): Promise<Row> {
  const rows = await q(
    `select t.id, t.status, t.early_start_at, r.status_pending
       from ticket_external_refs r join tickets t on t.id = r.ticket_id and t.org_id = r.org_id where r.project_id = $1::uuid and r.external_id = $2`,
    [open(), externalId],
  );
  return rows[0] as Row;
}
const cleared = async (id: unknown) => (await q("select payload from activity_events where kind = 'ticket.early_start_cleared' and subject_id = $1", [id])).map((row) => row["payload"] as Row);

/** A (começado) espera B para começar (B bloqueia A no Linear) e foi marcado adiantável por uma pessoa. */
async function markedWaiting(extra: FakeIssue[] = []): Promise<{ w: World; a: Row }> {
  const w = world(
    [{ id: "a", identifier: "ENG-1", title: "A", state: "started" }, { id: "b", identifier: "ENG-2", title: "B", state: "unstarted" }, ...extra],
    [{ id: "r-1", type: "blocks", from: "b", to: "a" }],
  );
  await linkWithData(h, put, open(), w.data);
  await runAll();
  const a = await ticketOf("a");
  const marked = await h.call("PUT", `/api/tickets/${String(a["id"])}/early-start`, as("admin"), {});
  expect(marked.status, JSON.stringify(marked.body)).toBe(200);
  return { w, a };
}

describe("sincronização com o Linear e o ticket adiantável", () => {
  it("o Linear conclui um adiantável com espera aberta: não se aplica, fica em desvio e a marca fica", async () => {
    const { w, a } = await markedWaiting();
    issue(w, "a").state = "completed";
    const second = await runAll();
    expect(await ticketOf("a")).toMatchObject({ status: "in_progress", status_pending: true });
    expect((await ticketOf("a"))["early_start_at"]).not.toBeNull();
    expect(second.counts).toMatchObject({ updated: 0 });
    expect(await cleared(a["id"])).toEqual([]);

    // B termina: na rodada seguinte A conclui (a marca sai com a conclusão).
    issue(w, "b").state = "completed";
    await runAll();
    await runAll();
    expect(await ticketOf("a")).toMatchObject({ status: "done", status_pending: false, early_start_at: null });
  });

  it("o Linear cancela um adiantável: a marca é limpa, com o evento automático", async () => {
    const { w, a } = await markedWaiting();
    issue(w, "a").state = "canceled";
    await runAll();
    expect(await ticketOf("a")).toMatchObject({ status: "cancelled", early_start_at: null });
    expect(await cleared(a["id"])).toEqual([expect.objectContaining({ automatic: true, cause: "finished", source: "linear_reimport" })]);
  });

  it("o Linear cria uma espera nova: a marca cai, com o evento automático", async () => {
    const { w, a } = await markedWaiting([{ id: "c", identifier: "ENG-3", title: "C", state: "unstarted" }]);
    w.relations.push({ id: "r-2", type: "blocks", from: "c", to: "a" });
    await runAll();
    expect((await ticketOf("a"))["early_start_at"]).toBeNull();
    expect(await cleared(a["id"])).toEqual([expect.objectContaining({ automatic: true, cause: "dependency", source: "linear_reimport" })]);
  });

  it("o Linear dá um filho ao adiantável: a marca cai, com o evento automático", async () => {
    const { w, a } = await markedWaiting();
    w.list.push({ id: "c", identifier: "ENG-3", title: "C", state: "unstarted", parent: "a" });
    await runAll();
    expect((await ticketOf("a"))["early_start_at"]).toBeNull();
    expect(await cleared(a["id"])).toEqual([expect.objectContaining({ automatic: true, cause: "child" })]);
  });
});
