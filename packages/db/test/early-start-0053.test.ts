import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appPrisma, asTenant, ownerPool, seedOrg } from "./helpers.js";
import type { Ids } from "./helpers.js";
import type { PrismaClient } from "../src/index.js";

// Migration 0053 (ADR 0073): a marca de adiantável no ticket (quem, quando, se veio pelo MCP, motivo opcional) e o veto (quem, quando).
const ORG = "org_EARLY";
let owner: pg.Pool;
let prisma: PrismaClient;
let ids: Ids;
let counter = 700;
const AT = "2026-12-01T10:00:00Z";

beforeAll(async () => {
  owner = ownerPool();
  prisma = appPrisma();
  ids = await seedOrg(owner, ORG);
});
afterAll(async () => {
  await prisma.$disconnect();
  await owner.end();
});

async function ticket(): Promise<string> {
  const r = await owner.query<{ id: string }>(
    "insert into tickets (org_id, project_id, number, title, created_by_person_id) values ($1, $2, $3, 'T', $4) returning id",
    [ORG, ids.project, ++counter, ids.person],
  );
  return r.rows[0]?.id ?? "";
}

/** Grava a marca pelo papel da aplicação, com RLS, como a API faz. */
const mark = (id: string, person: string | null, at: string | null, viaMcp: boolean | null, reason: string | null) =>
  asTenant(prisma, ORG, (tx) =>
    tx.$executeRaw`update tickets set early_start_person_id = ${person}::uuid, early_start_at = ${at}::timestamptz, early_start_via_mcp = ${viaMcp}, early_start_reason = ${reason} where id = ${id}::uuid`,
  );
const veto = (id: string, person: string | null, at: string | null) =>
  asTenant(prisma, ORG, (tx) => tx.$executeRaw`update tickets set early_start_veto_person_id = ${person}::uuid, early_start_veto_at = ${at}::timestamptz where id = ${id}::uuid`);

describe("marca de adiantável no ticket (migration 0053)", () => {
  it("ticket novo nasce sem marca e sem veto", async () => {
    const id = await ticket();
    const r = await owner.query(
      "select early_start_person_id, early_start_at, early_start_via_mcp, early_start_reason, early_start_veto_person_id, early_start_veto_at from tickets where id = $1",
      [id],
    );
    expect(r.rows[0]).toEqual({ early_start_person_id: null, early_start_at: null, early_start_via_mcp: null, early_start_reason: null, early_start_veto_person_id: null, early_start_veto_at: null });
  });

  it("o papel da aplicação marca (com ou sem motivo) e limpa", async () => {
    const id = await ticket();
    await mark(id, ids.person, AT, false, null);
    await mark(id, ids.person, AT, true, "A tela pode ser feita contra um contrato simulado.");
    const r = await owner.query("select early_start_person_id, early_start_via_mcp, early_start_reason from tickets where id = $1", [id]);
    expect(r.rows[0]).toEqual({ early_start_person_id: ids.person, early_start_via_mcp: true, early_start_reason: "A tela pode ser feita contra um contrato simulado." });
    await mark(id, null, null, null, null);
  });

  it("quem, quando e a origem andam juntos (check)", async () => {
    const id = await ticket();
    await expect(mark(id, ids.person, null, false, null)).rejects.toThrow(/tickets_early_start_together_check/);
    await expect(mark(id, null, AT, false, null)).rejects.toThrow(/tickets_early_start_together_check/);
    await expect(mark(id, ids.person, AT, null, null)).rejects.toThrow(/tickets_early_start_together_check/);
    await expect(mark(id, null, null, null, "motivo sem marca")).rejects.toThrow(/tickets_early_start_together_check/);
  });

  it("a marca vinda pelo MCP tem motivo (check)", async () => {
    const id = await ticket();
    await expect(mark(id, ids.person, AT, true, null)).rejects.toThrow(/tickets_early_start_mcp_reason_check/);
  });

  it("o motivo tem texto e no máximo 1000 caracteres", async () => {
    const id = await ticket();
    await expect(mark(id, ids.person, AT, false, "   ")).rejects.toThrow(/tickets_early_start_reason_check/);
    await expect(mark(id, ids.person, AT, false, "x".repeat(1001))).rejects.toThrow(/tickets_early_start_reason_check/);
    await mark(id, ids.person, AT, false, "x".repeat(1000));
  });

  it("o veto: quem e quando andam juntos, e não convive com a marca", async () => {
    const id = await ticket();
    await expect(veto(id, ids.person, null)).rejects.toThrow(/tickets_early_start_veto_together_check/);
    await veto(id, ids.person, AT);
    await expect(mark(id, ids.person, AT, true, "motivo")).rejects.toThrow(/tickets_early_start_veto_or_mark_check/);
    await veto(id, null, null);
    await mark(id, ids.person, AT, true, "motivo");
  });

  it("as pessoas são da mesma organização (chaves estrangeiras)", async () => {
    const id = await ticket();
    // Uma pessoa que existe, mas em OUTRA organização: a chave é (organização, pessoa).
    const stranger = (await seedOrg(owner, "org_EARLY_OTHER")).person;
    await expect(mark(id, stranger, AT, false, null)).rejects.toThrow(/early_start_person_id_fkey/);
    await expect(veto(id, stranger, AT)).rejects.toThrow(/early_start_veto_person_id_fkey/);
  });
});
