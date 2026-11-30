import { describe, expect, it } from "vitest";
import { seedProject, useMcpHarness } from "./mcp-support.js";
import type { ToolResponse } from "./mcp-support.js";
import { ORG } from "./world.js";
import type { Who } from "./world.js";

// ADR 0072 (TREEPM-609): o projeto pelo MCP. `get_project` para todo token; `update_project`, `archive_project`,
// `unarchive_project` e `delete_project` só para token de escrita com o alcance "administrar o projeto".
const h = useMcpHarness();
const priv = () => h.world().projects.priv;
const P = () => h.world().people;
const ADMIN_TOOLS = ["update_project", "archive_project", "unarchive_project", "delete_project"];

async function keys(write = true): Promise<void> {
  await h.pool.query("update organizations set mcp_enabled = true, mcp_write_enabled = $2 where org_id = $1", [ORG, write]);
}
async function token(opts: { who?: Who; scope?: "read" | "write"; projectAdmin?: boolean } = {}): Promise<string> {
  const res = await h.create(opts.who ?? "manager", priv(), { scope: opts.scope ?? "write", projectAdmin: opts.projectAdmin ?? true });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}
async function setup(opts: Parameters<typeof token>[0] & { write?: boolean } = {}): Promise<string> {
  await seedProject(h.pool, priv(), P().manager, P().contributor);
  await keys(opts.write ?? true);
  return token(opts);
}
const names = async (t: string) => ((await h.rpc(t, "PRIV", "tools/list")).body.result.tools as { name: string }[]).map((tool) => tool.name);
const refused = (res: ToolResponse) => res.status === 200 && res.isError;
const projectRow = async () => (await h.rows("select name, visibility, archived_at from projects where id = $1", [priv()]))[0];

describe("tools/list", () => {
  it("get_project para todo token; as de administrar só com escrita efetiva e o alcance", async () => {
    await seedProject(h.pool, priv(), P().manager, P().contributor);
    await keys(true);
    const read = await token({ scope: "read", projectAdmin: false });
    const write = await token({ projectAdmin: false });
    const admin = await token();
    expect(await names(read)).toContain("get_project");
    expect(await names(write)).toContain("get_project");
    for (const name of ADMIN_TOOLS) {
      expect(await names(read)).not.toContain(name);
      expect(await names(write)).not.toContain(name);
      expect(await names(admin)).toContain(name);
    }
    await keys(false);
    for (const name of ADMIN_TOOLS) expect(await names(admin), "chave de escrita desligada").not.toContain(name);
  });
});

describe("get_project", () => {
  it("devolve chave, nome, visibilidade, arquivado, criação e contagem; funciona arquivado", async () => {
    const t = await setup({ projectAdmin: false, scope: "read" });
    const res = await h.tool(t, "PRIV", "get_project");
    expect(res.isError, res.text).toBe(false);
    expect(res.data).toMatchObject({ key: "PRIV", name: "Privado", visibility: "private", archived: false, archivedOn: null, ticketCount: 4 });
    expect(res.data?.["createdOn"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await h.pool.query("update projects set archived_at = now() where id = $1", [priv()]);
    const archived = await h.tool(t, "PRIV", "get_project");
    expect(archived.data).toMatchObject({ archived: true, archivedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });
});

describe("update_project", () => {
  it("renomeia e muda a visibilidade com as regras da tela; a chave não muda; grava o evento como MCP", async () => {
    const t = await setup();
    const res = await h.tool(t, "PRIV", "update_project", { name: "  Renomeado  ", visibility: "organization" });
    expect(res.isError, res.text).toBe(false);
    expect(res.data).toMatchObject({ key: "PRIV", name: "Renomeado", visibility: "organization" });
    expect(await projectRow()).toMatchObject({ name: "Renomeado", visibility: "organization" });
    const events = await h.rows("select payload from activity_events where kind = 'project.updated'");
    expect(events).toHaveLength(1);
    expect(events[0]?.["payload"]).toMatchObject({ name: "Renomeado", visibility: "organization", via: "mcp" });
  });
  it("recusa sem campo, nome vazio e campo desconhecido, sem mudar nada", async () => {
    const t = await setup();
    expect(refused(await h.tool(t, "PRIV", "update_project", {}))).toBe(true);
    expect(refused(await h.tool(t, "PRIV", "update_project", { name: "   " }))).toBe(true);
    expect(refused(await h.tool(t, "PRIV", "update_project", { key: "NEW" }))).toBe(true);
    expect(await projectRow()).toMatchObject({ name: "Privado", visibility: "private" });
  });
  it("quem deixou de administrar o projeto é recusado na chamada seguinte", async () => {
    const t = await setup();
    await h.pool.query("update project_memberships set role = 'contributor' where project_id = $1 and person_id = $2", [priv(), P().manager]);
    const res = await h.tool(t, "PRIV", "update_project", { name: "Outro" });
    expect(refused(res)).toBe(true);
    expect(res.text).toMatch(/permission to manage this project/);
    expect(await projectRow()).toMatchObject({ name: "Privado" });
  });
});

describe("archive_project e unarchive_project", () => {
  it("arquivar faz as outras escritas recusarem e a leitura continuar; desarquivar volta", async () => {
    const t = await setup();
    const archived = await h.tool(t, "PRIV", "archive_project");
    expect(archived.data).toMatchObject({ archived: true });
    const write = await h.tool(t, "PRIV", "update_ticket_status", { key: "PRIV-4", status: "in_progress" });
    expect(refused(write)).toBe(true);
    expect(write.text).toMatch(/archived/);
    expect((await h.tool(t, "PRIV", "get_ticket", { key: "PRIV-4" })).isError).toBe(false);
    expect((await h.tool(t, "PRIV", "update_project", { name: "Arquivado e renomeado" })).isError, "administrar funciona arquivado").toBe(false);
    const again = await h.tool(t, "PRIV", "unarchive_project");
    expect(again.data).toMatchObject({ archived: false, name: "Arquivado e renomeado" });
    expect((await h.tool(t, "PRIV", "update_ticket_status", { key: "PRIV-4", status: "in_progress" })).isError).toBe(false);
  });
});

describe("delete_project", () => {
  it("recusa projeto ativo, com o pedido de arquivar antes", async () => {
    const t = await setup();
    const res = await h.tool(t, "PRIV", "delete_project", { confirmKey: "PRIV" });
    expect(refused(res)).toBe(true);
    expect(res.text).toMatch(/archive_project/);
    expect(await h.rows("select 1 from projects where id = $1", [priv()])).toHaveLength(1);
  });
  it("recusa chave errada ou ausente", async () => {
    const t = await setup();
    await h.tool(t, "PRIV", "archive_project");
    const wrong = await h.tool(t, "PRIV", "delete_project", { confirmKey: "OPEN" });
    expect(refused(wrong)).toBe(true);
    expect(wrong.text).toMatch(/confirmKey must be exactly the project key, PRIV/);
    expect(refused(await h.tool(t, "PRIV", "delete_project", {}))).toBe(true);
    // Igual à chave, como na rota: sem tirar espaços.
    expect(refused(await h.tool(t, "PRIV", "delete_project", { confirmKey: " PRIV " }))).toBe(true);
    expect(await h.rows("select 1 from projects where id = $1", [priv()])).toHaveLength(1);
  });
  it("chamada direta sem o alcance, ou com a chave de escrita da organização desligada, não apaga", async () => {
    const admin = await setup();
    const plain = await token({ projectAdmin: false });
    await h.tool(admin, "PRIV", "archive_project");
    const withoutScope = await h.tool(plain, "PRIV", "delete_project", { confirmKey: "PRIV" });
    expect(withoutScope.isError || withoutScope.raw["error"] !== undefined).toBe(true);
    await keys(false);
    const writeOff = await h.tool(admin, "PRIV", "delete_project", { confirmKey: "PRIV" });
    expect(writeOff.isError || writeOff.raw["error"] !== undefined).toBe(true);
    expect(await h.rows("select 1 from projects where id = $1", [priv()])).toHaveLength(1);
    expect(await h.rows("select 1 from deleted_projects")).toHaveLength(0);
  });
  it("recusa quem não administra mais o projeto", async () => {
    const t = await setup();
    await h.tool(t, "PRIV", "archive_project");
    await h.pool.query("update project_memberships set role = 'contributor' where project_id = $1 and person_id = $2", [priv(), P().manager]);
    const res = await h.tool(t, "PRIV", "delete_project", { confirmKey: "PRIV" });
    expect(refused(res)).toBe(true);
    expect(await h.rows("select 1 from projects where id = $1", [priv()])).toHaveLength(1);
  });
  it("apaga tudo, grava o registro e o token deixa de valer", async () => {
    const t = await setup();
    const other = await token({ projectAdmin: false });
    await h.tool(t, "PRIV", "archive_project");
    const res = await h.tool(t, "PRIV", "delete_project", { confirmKey: "PRIV" });
    expect(res.isError, res.text).toBe(false);
    expect(res.data).toEqual({ deleted: true, key: "PRIV", ticketCount: 4 });
    expect(await h.rows("select 1 from projects where id = $1", [priv()])).toHaveLength(0);
    expect(await h.rows("select 1 from tickets where project_id = $1", [priv()])).toHaveLength(0);
    expect(await h.rows("select project_key, ticket_count, deleted_by_person_id from deleted_projects")).toEqual([{ project_key: "PRIV", ticket_count: 4, deleted_by_person_id: P().manager }]);
    expect((await h.rpc(t, "PRIV", "tools/list")).status).toBe(401);
    expect((await h.rpc(other, "PRIV", "tools/list")).status, "os outros tokens do projeto também").toBe(401);
  });
});
