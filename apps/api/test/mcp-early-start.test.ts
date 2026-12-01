/* eslint-disable @typescript-eslint/no-explicit-any -- inspeciona resultados JSON */
import { describe, expect, it } from "vitest";
import { seedProject, useMcpHarness } from "./mcp-support.js";
import type { ToolResponse } from "./mcp-support.js";
import { as, ORG } from "./world.js";

// ADR 0073 pelo MCP: mark_early_start (motivo obrigatório) e clear_early_start, só com escrita; as leituras trazem o lugar `early`, a
// origem da marca e o veto. O motivo só sai pelo MCP quando a marca veio pelo MCP. Projeto semeado: PRIV-1 (pai), PRIV-2 (concluído),
// PRIV-3 (a fazer), PRIV-4 (solto, depende de PRIV-2). Cada teste faz PRIV-4 esperar PRIV-3 para começar.
const h = useMcpHarness();
const priv = () => h.world().projects.priv;

async function setup(): Promise<string> {
  await seedProject(h.pool, priv(), h.world().people.manager, h.world().people.contributor);
  await h.enableMcp();
  await h.pool.query("update organizations set mcp_write_enabled = true where org_id = $1", [ORG]);
  const res = await h.create("contributor", priv(), { scope: "write" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const token = res.body.token as string;
  expect((await h.tool(token, "PRIV", "add_dependency", { key: "PRIV-4", dependsOn: "PRIV-3" })).isError).toBe(false);
  return token;
}
const refused = (res: ToolResponse) => res.status !== 200 || res.isError || res.raw["error"] !== undefined;
const events = async (kind: string) => h.rows("select subject_id, payload from activity_events where kind = $1 order by occurred_at, id", [kind]);
const get = async (token: string, key: string) => (await h.tool(token, "PRIV", "get_ticket", { key })).json as any;
const idOf = async (number: number) => (await h.rows("select id from tickets where project_id = $1 and number = $2", [priv(), number]))[0]?.id as string;
const REASON = "The screen can be built against a mocked contract and wired later.";

describe("mark_early_start e clear_early_start", () => {
  it("marcar deixa o ticket adiantável; get_ticket traz o lugar, a origem e o motivo da IA; o evento leva a origem MCP", async () => {
    const token = await setup();
    expect(await get(token, "PRIV-4")).toMatchObject({ place: "next", early_start: null, early_start_vetoed: false });
    const res = await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    expect(res.isError, res.text).toBe(false);
    expect(res.json).toMatchObject({ key: "PRIV-4", place: "early", early_start: { by: "mcp", reason: REASON }, early_start_vetoed: false });
    expect((await events("ticket.early_start_marked"))[0]?.payload).toMatchObject({ key: "PRIV-4", via: "mcp" });
  });

  it("motivo é obrigatório", async () => {
    const token = await setup();
    expect(refused(await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4" }))).toBe(true);
    expect(refused(await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: "  " }))).toBe(true);
  });

  it("ticket sem espera ou concluído: recusado com frase própria", async () => {
    const token = await setup();
    const free = await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-3", reason: REASON });
    expect(refused(free)).toBe(true);
    expect(free.text).toContain("waits for another ticket");
    const done = await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-2", reason: REASON });
    expect(refused(done)).toBe(true);
    expect(done.text).toContain("done or cancelled");
  });

  it("a marca de uma pessoa: o MCP não muda, não tira, e o motivo dela não sai", async () => {
    const token = await setup();
    const id = await idOf(4);
    await h.call("PUT", `/api/tickets/${id}/early-start`, as("admin"), { reason: "motivo secreto da pessoa" });
    const res = await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    expect(res.isError, res.text).toBe(false);
    expect(res.json).toMatchObject({ place: "early", early_start: { by: "person", reason: null } });
    expect(JSON.stringify(await get(token, "PRIV-4"))).not.toContain("motivo secreto");
    const cleared = await h.tool(token, "PRIV", "clear_early_start", { key: "PRIV-4" });
    expect(refused(cleared)).toBe(true);
    expect(cleared.text).toContain("person");
  });

  it("uma pessoa marca por cima da marca do MCP: passa a ser dela, e o motivo da IA deixa de sair", async () => {
    const token = await setup();
    await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    expect((await h.call("PUT", `/api/tickets/${await idOf(4)}/early-start`, as("admin"), {})).status).toBe(200);
    expect(await get(token, "PRIV-4")).toMatchObject({ place: "early", early_start: { by: "person", reason: null } });
    expect(JSON.stringify(await get(token, "PRIV-4"))).not.toContain(REASON);
  });

  it("o agente tira a marca que veio pelo MCP, sem veto; depois de uma pessoa tirar, marcar é recusado e a leitura mostra o veto", async () => {
    const token = await setup();
    await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    const cleared = await h.tool(token, "PRIV", "clear_early_start", { key: "PRIV-4" });
    expect(cleared.json).toMatchObject({ place: "next", early_start: null, early_start_vetoed: false });
    expect((await events("ticket.early_start_cleared"))[0]?.payload).toMatchObject({ key: "PRIV-4", cause: "removed", via: "mcp" });
    await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    expect((await h.call("DELETE", `/api/tickets/${await idOf(4)}/early-start`, as("admin"))).status).toBe(200);
    expect(await get(token, "PRIV-4")).toMatchObject({ early_start: null, early_start_vetoed: true });
    const again = await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    expect(refused(again)).toBe(true);
    expect(again.text).toContain("removed");
  });

  it("concluir o adiantável com espera aberta é recusado, e a frase diz a chave", async () => {
    const token = await setup();
    await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    const res = await h.tool(token, "PRIV", "update_ticket_status", { key: "PRIV-4", status: "done" });
    expect(refused(res)).toBe(true);
    expect(res.text).toContain("PRIV-3");
  });
});

describe("leituras: listas e fila", () => {
  it("list_tickets e a fila trazem a marca; a fila põe o adiantável depois dos livres, com o lugar de cada um", async () => {
    const token = await setup();
    await h.tool(token, "PRIV", "mark_early_start", { key: "PRIV-4", reason: REASON });
    const listed = (await h.tool(token, "PRIV", "list_tickets")).json?.["tickets"] as any[];
    expect(listed.find((ticket) => ticket.key === "PRIV-4")).toMatchObject({ early_start: "mcp", early_start_vetoed: false, place: "early" });
    expect(listed.find((ticket) => ticket.key === "PRIV-3")).toMatchObject({ early_start: null, place: "free" });
    expect(listed.find((ticket) => ticket.key === "PRIV-1")).toMatchObject({ place: null });
    const found = (await h.tool(token, "PRIV", "search_tickets", { query: "PRIV-4" })).json?.["tickets"] as any[];
    expect(found.find((ticket) => ticket.key === "PRIV-4")).toMatchObject({ early_start: "mcp", place: "early" });
    const queue = (await h.tool(token, "PRIV", "get_work_queue")).json as any;
    expect(queue.tickets.map((ticket: any) => [ticket.key, ticket.place])).toEqual([
      ["PRIV-3", "free"],
      ["PRIV-4", "early"],
    ]);
  });
});
