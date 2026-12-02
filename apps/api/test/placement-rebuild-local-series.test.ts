import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../scripts/placement-rebuild/core.js";
import { ticketListCommand, ticketUpdateCommand, parseTicketRef, resolveNumber } from "../scripts/placement-rebuild/ticket-commands.js";
import type { Row, TicketContext } from "../scripts/placement-rebuild/ticket-commands.js";

// ADR 0074: a ferramenta local de tickets aceita `L3` e a chave inteira em --number e --parent, e mostra a chave com a série.
const row = (id: string, number: number, local: boolean, parentId: string | null = null): Row => ({ id, number, local, key: `ABC-${local ? "L" : ""}${number}`, parentId, title: `T${id}`, status: "todo", progress: null });
const ROWS = [row("a", 3, false), row("b", 3, true), row("c", 1, true, "b")];

function fake(rows: Row[]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const lines: string[] = [];
  const ctx: TicketContext = {
    project: "p1",
    log: (line) => lines.push(line),
    client: {
      request: async (method: string, path: string, body?: unknown) => {
        calls.push({ method, path, body });
        if (method === "GET" && path.endsWith("/tickets")) return { status: 200, body: rows };
        if (method === "GET" && path === "/projects/p1") return { status: 200, body: { key: "ABC" } };
        return { status: 200, body: rows.find((r) => path.includes(`/tickets/${r.id}`)) ?? {} };
      },
    } as never,
  };
  return { ctx, calls, lines };
}

describe("referência de ticket na linha de comando", () => {
  it("lê 12, L3, abc-l3 e ABC-12; recusa o que não é ticket", () => {
    expect(parseTicketRef("12")).toBe(12);
    expect(parseTicketRef("L3")).toBe("L3");
    expect(parseTicketRef("l3")).toBe("L3");
    expect(parseTicketRef("abc-l3")).toBe("ABC-L3");
    expect(parseTicketRef("ABC-12")).toBe("ABC-12");
    for (const bad of ["0", "L0", "X3", "ABC-", "L", "-3", "1.5", "99999999999", "ABC-L"]) expect(parseTicketRef(bad), bad).toBeNull();
  });

  it("--number e --parent aceitam L3 e a chave; --number 3 continua sendo o da origem", () => {
    const parsed = parseCliArgs(["ticket-update", "--org", "o", "--user", "u", "--project", "p", "--number", "L3", "--parent", "ABC-L1"]);
    expect(parsed).toMatchObject({ ok: true, options: { number: "L3", parent: "ABC-L1" } });
    expect(parseCliArgs(["ticket-show", "--org", "o", "--user", "u", "--project", "p", "--number", "3"])).toMatchObject({ ok: true, options: { number: 3 } });
    expect(parseCliArgs(["ticket-show", "--org", "o", "--user", "u", "--project", "p", "--number", "Lx"])).toMatchObject({ ok: false });
  });

  it("resolve cada série pelo seu número, mesmo com o número repetido", async () => {
    const { ctx } = fake(ROWS);
    expect((await resolveNumber(ctx, ROWS, 3)).id).toBe("a");
    expect((await resolveNumber(ctx, ROWS, "L3")).id).toBe("b");
    expect((await resolveNumber(ctx, ROWS, "ABC-L3")).id).toBe("b");
    expect((await resolveNumber(ctx, ROWS, "ABC-3")).id).toBe("a");
    await expect(resolveNumber(ctx, ROWS, "L9")).rejects.toThrow("ABC-L9 não existe neste projeto.");
    await expect(resolveNumber(ctx, ROWS, 1)).rejects.toThrow("ABC-1 não existe neste projeto.");
  });

  it("ticket-update --number L3 --parent L1 manda o id certo e a saída mostra a chave com a série", async () => {
    const { ctx, calls, lines } = fake(ROWS);
    await ticketUpdateCommand(ctx, { number: "L3", parent: 3 });
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch).toMatchObject({ path: "/tickets/b", body: { parentId: "a" } });
    expect(lines).toContain("ABC-L3: pai → ABC-3");
  });

  it("ticket-list: série da origem antes da local, com `local` e `parentKey` no JSON", async () => {
    const { ctx, lines } = fake(ROWS);
    await ticketListCommand(ctx, true);
    const out = JSON.parse(lines[0] as string) as { key: string; local: boolean; parentKey: string | null }[];
    expect(out.map((r) => r.key)).toEqual(["ABC-3", "ABC-L3", "ABC-L1"]);
    expect(out[2]).toMatchObject({ local: true, parentKey: "ABC-L3" });
  });
});
