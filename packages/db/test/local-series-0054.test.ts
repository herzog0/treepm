import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appPrisma, asTenant, ownerPool, seedOrg } from "./helpers.js";
import type { Ids } from "./helpers.js";
import type { PrismaClient } from "../src/index.js";

// Migration 0054 (ADR 0074): a série do ticket (origem ou local) e o contador da série local no projeto.
const ORG = "org_LOCALSERIES";
let owner: pg.Pool;
let prisma: PrismaClient;
let ids: Ids;

beforeAll(async () => {
  owner = ownerPool();
  prisma = appPrisma();
  ids = await seedOrg(owner, ORG);
});
afterAll(async () => {
  await prisma.$disconnect();
  await owner.end();
});

const insert = (number: number, local?: boolean) =>
  local === undefined
    ? owner.query("insert into tickets (org_id, project_id, number, title, created_by_person_id) values ($1, $2, $3, 'T', $4)", [ORG, ids.project, number, ids.person])
    : owner.query("insert into tickets (org_id, project_id, number, local, title, created_by_person_id) values ($1, $2, $3, $5, 'T', $4)", [ORG, ids.project, number, ids.person, local]);

describe("série local (migration 0054)", () => {
  it("o ticket que já existia e o que nasce sem dizer a série ficam na série da origem", async () => {
    await insert(900);
    const r = await owner.query<{ local: boolean }>("select local from tickets where project_id = $1 and number = 900", [ids.project]);
    expect(r.rows[0]?.local).toBe(false);
  });

  it("o mesmo número convive nas duas séries", async () => {
    await insert(5, false);
    await insert(5, true);
    const r = await owner.query("select 1 from tickets where project_id = $1 and number = 5", [ids.project]);
    expect(r.rowCount).toBe(2);
  });

  it("o mesmo número na mesma série é recusado, nas duas", async () => {
    await insert(6, false);
    await expect(insert(6, false)).rejects.toThrow(/duplicate key/);
    await insert(6, true);
    await expect(insert(6, true)).rejects.toThrow(/duplicate key/);
  });

  it("o projeto nasce sem série local e com o contador local em 1", async () => {
    const r = await owner.query<{ uses_local_series: boolean; next_local_ticket_number: number }>("select uses_local_series, next_local_ticket_number from projects where id = $1", [ids.project]);
    expect(r.rows[0]).toEqual({ uses_local_series: false, next_local_ticket_number: 1 });
  });

  it("o papel da aplicação lê e atualiza a série e o contador, com RLS", async () => {
    await asTenant(prisma, ORG, (tx) => tx.$executeRaw`update projects set uses_local_series = true, next_local_ticket_number = 4 where id = ${ids.project}::uuid`);
    const r = await owner.query("select uses_local_series, next_local_ticket_number from projects where id = $1", [ids.project]);
    expect(r.rows[0]).toEqual({ uses_local_series: true, next_local_ticket_number: 4 });
  });

  it("o contador local não aceita menos de 1", async () => {
    await expect(owner.query("update projects set next_local_ticket_number = 0 where id = $1", [ids.project])).rejects.toThrow(/check/);
  });
});
