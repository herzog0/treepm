/* eslint-disable @typescript-eslint/no-explicit-any -- inspeciona resultados JSON */
import { describe, expect, it } from "vitest";
import { seedProject, useMcpHarness } from "./mcp-support.js";
import type { ToolResponse } from "./mcp-support.js";
import { ORG } from "./world.js";

// ADR 0074: a série local pelo cliente MCP, de ponta a ponta (create_ticket {local|number}, make_ticket_local, chaves ABC-L3 nos parâmetros e nas respostas).
const h = useMcpHarness();
const priv = () => h.world().projects.priv;
async function setup(): Promise<string> {
  await seedProject(h.pool, priv(), h.world().people.manager, h.world().people.contributor);
  await h.enableMcp();
  await h.pool.query("update organizations set mcp_write_enabled = true where org_id = $1", [ORG]);
  const res = await h.create("contributor", priv(), { scope: "write" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}
const call = (token: string, name: string, args: Record<string, unknown> = {}) => h.tool(token, "PRIV", name, args);
const failed = (res: ToolResponse, code: string) => {
  expect(res.isError, res.text).toBe(true);
  expect(res.text).toContain(code);
};
const keys = (res: ToolResponse): string[] => (res.json?.["tickets"] as any[]).map((t) => t.key);

describe("série local pelo MCP", () => {
  it("number sem série local é recusado; local liga a série; number depois entra na origem; erros de número e de combinação", async () => {
    const token = await setup();
    failed(await call(token, "create_ticket", { title: "A", number: 50 }), "number_requires_local_series");
    const local = await call(token, "create_ticket", { title: "Local um", local: true });
    expect(local.isError, local.text).toBe(false);
    expect(local.json).toMatchObject({ key: "PRIV-L1", ticket: { key: "PRIV-L1" } });
    const chosen = await call(token, "create_ticket", { title: "Da origem", number: 50 });
    expect(chosen.json).toMatchObject({ key: "PRIV-50" });
    failed(await call(token, "create_ticket", { title: "Repetido", number: 50 }), "number_in_use");
    expect((await call(token, "create_ticket", { title: "Os dois", local: true, number: 60 })).isError).toBe(true);
    expect((await call(token, "create_ticket", { title: "Zero", number: 0 })).isError).toBe(true);
    expect((await call(token, "create_ticket", { title: "Grande", number: 2147483648 })).isError).toBe(true);
    expect((await call(token, "create_ticket", { title: "Grande 2", number: 1000000000 })).isError).toBe(true);
    expect((await call(token, "create_ticket", { title: "No teto", number: 999999999 })).json).toMatchObject({ key: "PRIV-999999999" });
    // Sem opção, o projeto com série local cria na série local.
    expect((await call(token, "create_ticket", { title: "Sem opção" })).json).toMatchObject({ key: "PRIV-L2" });
  });

  it("a chave local vale em key, parent, under, after e dependsOn; as leituras trazem key com L e local: true", async () => {
    const token = await setup();
    const pai = (await call(token, "create_ticket", { title: "Pai local", local: true })).json as any;
    expect(pai.key).toBe("PRIV-L1");
    const filho = await call(token, "create_ticket", { title: "Filho local", parent: "PRIV-L1" });
    expect(filho.json).toMatchObject({ key: "PRIV-L2", ticket: { parent: "PRIV-L1" } });
    // mover o ticket 4 (origem) para dentro de pai local; depender de ticket local
    const moved = await call(token, "move_ticket", { key: "PRIV-4", parent: "PRIV-L1" });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.json).toMatchObject({ key: "PRIV-4", parent: "PRIV-L1" });
    const dep = await call(token, "add_dependency", { key: "PRIV-3", dependsOn: "PRIV-L2" });
    expect(dep.isError, dep.text).toBe(false);
    const updated = await call(token, "update_ticket", { key: "PRIV-L2", title: "Filho local renomeado" });
    expect(updated.json).toMatchObject({ key: "PRIV-L2", title: "Filho local renomeado" });

    const one = await call(token, "get_ticket", { key: "PRIV-L2" });
    expect(one.json).toMatchObject({ key: "PRIV-L2", parent: "PRIV-L1" });
    expect(JSON.stringify(one.json)).toContain("PRIV-3");
    const origin = await call(token, "get_ticket", { key: "PRIV-3" });
    expect(origin.json).toMatchObject({ key: "PRIV-3" });
    expect(JSON.stringify(origin.json)).toContain("PRIV-L2");

    const list = await call(token, "list_tickets", {});
    expect(keys(list)).toEqual(expect.arrayContaining(["PRIV-1", "PRIV-L1", "PRIV-L2"]));
    // série da origem antes da local
    const all = keys(list);
    expect(all.indexOf("PRIV-4")).toBeLessThan(all.indexOf("PRIV-L1"));
    expect((list.json?.["tickets"] as any[]).find((t) => t.key === "PRIV-L2")).toMatchObject({ parent: "PRIV-L1" });
    expect(keys(await call(token, "list_tickets", { under: "PRIV-L1" }))).toEqual(["PRIV-4", "PRIV-L2"]);
    // paginação por `after` com chave local: só vêm os que estão depois
    const after = await call(token, "list_tickets", { after: "PRIV-L1" });
    expect(after.isError, after.text).toBe(false);
    expect(keys(after)).toEqual(["PRIV-L2"]);
    const afterOrigin = await call(token, "list_tickets", { after: "PRIV-4" });
    expect(keys(afterOrigin)).toContain("PRIV-L1");
    expect(keys(afterOrigin)).not.toContain("PRIV-1");

    const found = await call(token, "search_tickets", { query: "L2" });
    expect(keys(found)).toEqual(["PRIV-L2"]);
    const byKey = await call(token, "search_tickets", { query: "PRIV-L1" });
    expect(keys(byKey)).toContain("PRIV-L1");

    const queue = await call(token, "get_work_queue", {});
    expect(keys(queue)).toEqual(expect.arrayContaining(["PRIV-L2"]));
    expect((queue.json?.["tickets"] as any[]).find((t) => t.key === "PRIV-L2")).toMatchObject({ parent: "PRIV-L1" });
    expect(keys(await call(token, "get_work_queue", { under: "PRIV-L1" })).every((k) => ["PRIV-4", "PRIV-L2", "PRIV-L1"].includes(k))).toBe(true);
  });

  it("chaves locais que não existem ou mal escritas são recusadas", async () => {
    const token = await setup();
    await call(token, "create_ticket", { title: "Pai", local: true });
    expect((await call(token, "get_ticket", { key: "PRIV-L99" })).isError).toBe(true);
    expect((await call(token, "move_ticket", { key: "PRIV-4", parent: "PRIV-L99" })).isError).toBe(true);
    expect((await call(token, "add_dependency", { key: "PRIV-3", dependsOn: "PRIV-L99" })).isError).toBe(true);
    expect((await call(token, "get_ticket", { key: "PRIV-LX" })).isError).toBe(true);
  });

  it("make_ticket_local: troca a chave, o número antigo fica livre, e as recusas saem com o código", async () => {
    const token = await setup();
    const res = await call(token, "make_ticket_local", { key: "PRIV-4" });
    expect(res.isError, res.text).toBe(false);
    expect(res.json).toMatchObject({ key: "PRIV-L1", title: "Solto" });
    failed(await call(token, "make_ticket_local", { key: "PRIV-L1" }), "ticket_already_local");
    expect((await call(token, "get_ticket", { key: "PRIV-4" })).isError).toBe(true);
    expect((await call(token, "get_ticket", { key: "PRIV-L1" })).json).toMatchObject({ title: "Solto" });
    expect((await h.rows("select local from tickets where project_id = $1 and title = 'Solto'", [priv()]))[0]).toEqual({ local: true });
    // O número 4 volta a ser livre para a origem.
    expect((await call(token, "create_ticket", { title: "Novo 4", number: 4 })).json).toMatchObject({ key: "PRIV-4" });
    // Ticket ligado à origem pela importação.
    const row = (await h.rows("select id from tickets where project_id = $1 and number = 3 and not local", [priv()]))[0] as { id: string };
    await h.pool.query("insert into ticket_external_refs (org_id, ticket_id, project_id, provider, kind, external_id, source_snapshot, applied_snapshot) values ($1,$2,$3,'linear','issue','i-3','{}','{}')", [ORG, row.id, priv()]);
    failed(await call(token, "make_ticket_local", { key: "PRIV-3" }), "ticket_has_origin");
  });

  it("requestId: repetir create_ticket com number ou local devolve o mesmo ticket, mesmo com muitos tickets de número maior; conteúdo diferente é recusado", async () => {
    const token = await setup();
    await call(token, "create_ticket", { title: "Liga a série", local: true });
    const first = await call(token, "create_ticket", { title: "Escolhido", number: 5000, requestId: "req-number-1" });
    expect(first.json).toMatchObject({ key: "PRIV-5000" });
    const localFirst = await call(token, "create_ticket", { title: "Local", local: true, requestId: "req-local-1" });
    expect(localFirst.json).toMatchObject({ key: "PRIV-L2" });
    const person = (await h.rows("select created_by_person_id p from tickets where project_id = $1 limit 1", [priv()]))[0] as { p: string };
    await h.pool.query(
      "insert into tickets (org_id, project_id, number, title, created_by_person_id) select $1, $2, 6000 + g, 'Antigo ' || g, $3 from generate_series(1, 700) g",
      [ORG, priv(), person.p],
    );
    await h.pool.query("insert into tickets (org_id, project_id, number, local, title, created_by_person_id) select $1, $2, 100 + g, true, 'L ' || g, $3 from generate_series(1, 700) g", [ORG, priv(), person.p]);
    const again = await call(token, "create_ticket", { title: "Escolhido", number: 5000, requestId: "req-number-1" });
    expect(again.isError, again.text).toBe(false);
    expect(again.json).toMatchObject({ key: "PRIV-5000" });
    const localAgain = await call(token, "create_ticket", { title: "Local", local: true, requestId: "req-local-1" });
    expect(localAgain.isError, localAgain.text).toBe(false);
    expect(localAgain.json).toMatchObject({ key: "PRIV-L2" });
    expect(Number((await h.rows("select count(*) n from tickets where project_id = $1 and title = 'Local'", [priv()]))[0]?.n)).toBe(1);
    // O mesmo requestId com outro número é outro pedido.
    expect((await call(token, "create_ticket", { title: "Escolhido", number: 5001, requestId: "req-number-1" })).isError).toBe(true);
  });
});
