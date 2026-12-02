import { describe, expect, it } from "vitest";
import { relatedListing } from "../src/assistant/related-placement.js";
import { decisionOf, decisionSchema } from "../src/assistant/placement-decision.js";
import { TicketConversationsController } from "../src/assistant/conversations.controller.js";
import { LinearImportService } from "../src/linear/linear-import.service.js";
import { TicketsService } from "../src/tickets/tickets.service.js";
import { ideaViews } from "../src/tickets/tickets.service.js";
import { readProjectDependencies } from "../src/tickets/project-dependencies.js";
import { useHarness } from "./harness.js";
import { asService } from "./service-door.js";
import { ORG } from "./world.js";

// ADR 0074, segunda rodada: pontos que montavam ou liam chave só com o número.
const h = useHarness();
const P = () => h.world().projects.priv;
type Created = { id: string; number: number; local: boolean; key: string };
const create = (body: Record<string, unknown>) =>
  asService(h.app(), "admin", ORG, async (tx, principal) => (await h.app().get(TicketsService).createChecked(tx, principal, P(), { title: "T", ...body } as never)).created as unknown as Created);

describe("lista de relacionados (relatedListing)", () => {
  it("a chave do ticket e a do duplicado levam a série", () => {
    const tickets = [
      { id: "a", parentId: null, number: 3, local: true, title: "Pai", status: "todo" },
      { id: "b", parentId: "a", number: 3, local: false, title: "Filho", status: "todo" },
    ];
    const listing = relatedListing(tickets, "ABC", [{ id: "a" }, { id: "b" }], "a");
    expect(listing.related.map((r) => r.key)).toEqual(["ABC-L3", "ABC-3"]);
    expect(listing.duplicate?.key).toBe("ABC-L3");
    expect(listing.related[1]?.path).toEqual([{ id: "a", title: "Pai" }]);
  });
});

describe("decisão da procura guardada (decisionOf)", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  it("guarda a série dos candidatos, do pai e dos relacionados; decisão antiga, sem série, lê como da origem", () => {
    const numbers = new Map([
      [uuid(1), { number: 4, local: true }],
      [uuid(2), { number: 4, local: false }],
    ]);
    const trace = { stop: "no_candidates", chosen: [uuid(1)], alternatives: [], scope: null, steps: [{ level: 2, parentId: uuid(1), result: "descended", belongs: 0.9, candidates: [{ ticketId: uuid(2), probability: 0.5 }] }] };
    const record = decisionOf({ uncertain: false, trace } as never, numbers, { related: [{ id: uuid(1), sameSubject: 0.5, sameRequest: 0.2 }], duplicateId: null, rule: null as never });
    expect(record.levels[0]).toMatchObject({ parentNumber: 4, parentLocal: true, candidates: [{ number: 4, local: false }] });
    expect(record.related[0]).toMatchObject({ number: 4, local: true });
    const old = JSON.parse(JSON.stringify(record));
    delete old.levels[0].parentLocal;
    delete old.levels[0].candidates[0].local;
    delete old.related[0].local;
    const read = decisionSchema.parse(old);
    expect(read.levels[0]).toMatchObject({ parentLocal: false, candidates: [{ local: false }] });
    expect(read.related[0]).toMatchObject({ local: false });
  });
});

describe("ideaViews", () => {
  it("a chave da raiz da ideia leva a série", () => {
    const rows = [
      { id: "r", number: 2, local: true, parentId: null, status: "todo", ideaStage: "new" },
      { id: "c", number: 2, local: false, parentId: "r", status: "todo" },
    ];
    expect(ideaViews({ key: "ABC" }, rows).get("c")).toMatchObject({ root: false, rootKey: "ABC-L2" });
  });
});

describe("pontos com banco", () => {
  it("dependências do projeto: a lista de cada ticket sai com a série da origem antes da local", async () => {
    const local = await create({ local: true });
    const origin = await create({ number: 9 });
    const owner = await create({ title: "Dono" });
    for (const target of [local, origin]) {
      await h.pool.query("insert into ticket_relations (org_id, project_id, from_ticket_id, to_ticket_id, kind, need) values ($1,$2,$3,$4,'depends_on','start')", [ORG, P(), owner.id, target.id]);
    }
    const map = new Map([local, origin, owner].map((t) => [t.id, { number: t.number, local: t.local }] as const));
    const result = await asService(h.app(), "admin", ORG, (tx) => readProjectDependencies(tx, P(), map));
    expect(result.get(owner.id)?.map((d) => d.id)).toEqual([origin.id, local.id]);
  });

  it("o cursor das menções do Linear anda pelas duas séries sem pular o ticket local", async () => {
    const local = await create({ local: true });
    const origin = await create({ number: 5 });
    const citer = await create({ title: "Cita", description: `veja #${origin.key} e #${local.key}` });
    for (const t of [origin, local]) {
      await h.pool.query("insert into ticket_external_refs (org_id, ticket_id, project_id, provider, kind, external_id, source_snapshot, applied_snapshot) values ($1,$2,$3,'linear','issue',$4,'{}','{}')", [ORG, t.id, P(), `i-${t.key}`]);
    }
    await h.pool.query("delete from ticket_relations where kind = 'mentions'");
    const service = h.app().get(LinearImportService) as unknown as { linkMentions: (tx: unknown, project: unknown, run: { cursor: string | null; batchSize: number | null }) => Promise<string | null> };
    const cursors: (string | null)[] = [];
    await asService(h.app(), "admin", ORG, async (tx) => {
      const project = await tx.project.findFirstOrThrow({ where: { id: P() } });
      let cursor: string | null = null;
      for (let step = 0; step < 6; step += 1) {
        cursor = await service.linkMentions(tx, project, { cursor, batchSize: 1 });
        cursors.push(cursor);
        if (cursor === null) break;
      }
    });
    expect(cursors).toEqual([`0:${origin.number}`, `1:${local.number}`, null]);
    const mentioned = (await h.pool.query("select t.local, t.number from ticket_relations r join tickets t on t.id = r.to_ticket_id where r.from_ticket_id = $1 and r.kind = 'mentions' order by t.local", [citer.id])).rows;
    expect(mentioned).toEqual([{ local: false, number: origin.number }, { local: true, number: local.number }]);
  });

  it("resolveLinks: depender de um ticket local é aceito; chave local que não existe é descartada", async () => {
    const local = await create({ local: true });
    const origin = await create({ number: local.number }); // o mesmo número nas duas séries
    const controller = h.app().get(TicketConversationsController) as unknown as {
      resolveLinks: (tx: unknown, project: unknown, links: unknown[], parts: unknown[], parentId: string | null) => Promise<{ resolved: { target: { id: string } }[]; warnings: { dependeDe: string; reason: string }[] }>;
    };
    const result = await asService(h.app(), "admin", ORG, async (tx) => {
      const project = await tx.project.findFirstOrThrow({ where: { id: P() } });
      return controller.resolveLinks(tx, project, [{ de: "pai", dependeDe: local.key }, { de: "pai", dependeDe: origin.key }, { de: "pai", dependeDe: "PRIV-L999" }], [], null);
    });
    expect(result.resolved.map((r) => r.target.id).sort()).toEqual([local.id, origin.id].sort());
    expect(result.warnings).toEqual([{ code: "link_discarded", de: "pai", dependeDe: "PRIV-L999", reason: "unknown_ticket" }]);
  });

  it("assemble: chave local citada pela IA que existe não é desconhecida; a que não existe é", async () => {
    const local = await create({ local: true });
    const controller = h.app().get(TicketConversationsController) as unknown as {
      assemble: (tx: unknown, project: unknown, conversation: unknown, extra: string[]) => Promise<{ unknownKeys: string[] }>;
    };
    const built = await asService(h.app(), "admin", ORG, async (tx) => {
      const project = await tx.project.findFirstOrThrow({ where: { id: P() } });
      const conversation = { id: "00000000-0000-4000-8000-000000000001", draftTitle: "T", draftDescription: `veja #${local.key} e #PRIV-L77`, draftChildren: [] };
      return controller.assemble(tx, project, conversation, []);
    });
    expect(built.unknownKeys).toEqual(["PRIV-L77"]);
  });
});
