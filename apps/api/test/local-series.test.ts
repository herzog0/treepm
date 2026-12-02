import { describe, expect, it } from "vitest";
import { TicketsService } from "../src/tickets/tickets.service.js";
import { useHarness } from "./harness.js";
import { asService } from "./service-door.js";
import { ORG, as } from "./world.js";

// ADR 0074: série local de tickets (chave ABC-L3), número escolhido da origem e passagem de um ticket para a série local.
const h = useHarness();
const P = () => h.world().projects.priv; // chave PRIV
type Created = { id: string; number: number; local: boolean; key: string };

const http = async (body: Record<string, unknown> = {}): Promise<Created> => {
  const res = await h.call("POST", `/api/projects/${P()}/tickets`, as("admin"), { title: "T", ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Created;
};
const svc = <T,>(fn: (tickets: TicketsService, tx: Parameters<Parameters<typeof asService>[3]>[0], principal: Parameters<Parameters<typeof asService>[3]>[1]) => Promise<T>) =>
  asService(h.app(), "admin", ORG, (tx, principal) => fn(h.app().get(TicketsService), tx, principal));
const createVia = (body: Record<string, unknown>) =>
  svc(async (tickets, tx, principal) => (await tickets.createChecked(tx, principal, P(), { title: "T", ...body } as never)).created as unknown as Created);
const codeOf = async (run: Promise<unknown>): Promise<string | undefined> => {
  try {
    await run;
    return undefined;
  } catch (error) {
    return ((error as { getResponse?: () => { code?: string } }).getResponse?.() ?? {}).code ?? String(error);
  }
};
const projectRow = async () => (await h.pool.query("select uses_local_series, next_local_ticket_number, next_ticket_number from projects where id = $1", [P()])).rows[0];

describe("série local", () => {
  it("projeto sem série local: ticket criado fica na série da origem; número escolhido é recusado", async () => {
    const first = await http();
    expect(first).toMatchObject({ local: false, key: `PRIV-${first.number}` });
    expect((await projectRow()).uses_local_series).toBe(false);
    expect(await codeOf(createVia({ number: 50 }))).toBe("number_requires_local_series");
  });

  it("`local` liga a série; depois todo ticket criado sem número é local, por qualquer caminho", async () => {
    await http();
    const local = await createVia({ local: true });
    expect(local).toMatchObject({ local: true, number: 1, key: "PRIV-L1" });
    expect((await projectRow()).uses_local_series).toBe(true);
    const next = await http(); // pela rota HTTP, sem opção: segue a regra do projeto
    expect(next).toMatchObject({ local: true, number: 2, key: "PRIV-L2" });
  });

  it("número escolhido entra na série da origem; número em uso é recusado; `local` com `number` é recusado", async () => {
    await createVia({ local: true });
    const chosen = await createVia({ number: 50 });
    expect(chosen).toMatchObject({ local: false, number: 50, key: "PRIV-50" });
    expect(await codeOf(createVia({ number: 50 }))).toBe("number_in_use");
    expect(await codeOf(createVia({ local: true, number: 60 }))).toBe("validation_error");
    expect(Number((await projectRow()).next_ticket_number)).toBeGreaterThanOrEqual(51);
  });

  it("o mesmo número convive nas duas séries e a menção com L aponta para o ticket certo", async () => {
    await createVia({ local: true });
    const origin = await createVia({ number: 1 });
    const mentioner = await http({ description: "veja #PRIV-L1 e #PRIV-1" });
    const rows = (await h.pool.query("select t.local, t.number from ticket_relations r join tickets t on t.id = r.to_ticket_id where r.from_ticket_id = $1 and r.kind = 'mentions' order by t.local", [mentioner.id])).rows;
    expect(rows).toEqual([{ local: false, number: 1 }, { local: true, number: 1 }]);
    expect(origin.key).toBe("PRIV-1");
  });
});

describe("passar um ticket para a série local", () => {
  it("troca a chave, reescreve a antiga na descrição e no histórico, e o número antigo pode ser reusado sem herdar referências", async () => {
    const target = await http({ title: "Alvo" });
    const citer = await http({ description: `depende de #${target.key} e de PRIV-9999` });
    // Um evento de histórico de outro ticket que guarda a chave antiga como texto.
    await h.pool.query("insert into activity_events (org_id, kind, subject_type, subject_id, payload) values ($1, 'ticket.updated', 'ticket', $2, $3::jsonb)", [ORG, citer.id, JSON.stringify({ key: citer.key, fields: ["status"], status: { from: "todo", to: "done" }, causedBy: target.key })]);
    const made = await svc((tickets, tx, principal) => tickets.makeLocal(tx, principal, target.id));
    expect(made).toMatchObject({ local: true });
    const key = `PRIV-L${made.number}`;
    const row = (await h.pool.query("select number, local from tickets where id = $1", [target.id])).rows[0];
    expect(row).toEqual({ number: made.number, local: true });
    const description = (await h.pool.query("select description from tickets where id = $1", [citer.id])).rows[0].description as string;
    expect(description).toBe(`depende de #${key} e de PRIV-9999`);
    const history = (await h.pool.query("select payload from activity_events where subject_id = $1 and kind = 'ticket.updated'", [citer.id])).rows[0].payload as { causedBy: string };
    expect(history.causedBy).toBe(key);
    const marker = (await h.pool.query("select payload from activity_events where subject_id = $1 and kind = 'ticket.made_local'", [target.id])).rows[0].payload;
    expect(marker).toEqual({ key, previousKey: target.key });
    // O número antigo volta a ser livre: outro ticket pode ficar com ele, e nada guardado aponta para ele.
    const reused = await createVia({ number: target.number });
    expect(reused.key).toBe(target.key);
    const pointing = (await h.pool.query("select 1 from ticket_relations where to_ticket_id = $1", [reused.id])).rowCount;
    expect(pointing).toBe(0);
    // Os eventos do ticket antigo e do que o citava (fora o próprio registro da troca, que guarda `previousKey`) não guardam mais a chave antiga (só o ticket novo, que a herdou, a tem).
    expect((await h.pool.query("select 1 from activity_events where kind <> 'ticket.made_local' and subject_id = any($2::text[]) and payload::text like $1", [`%"${target.key}"%`, [target.id, citer.id]])).rowCount).toBe(0);
  });

  it("não reescreve chave que só começa igual (PRIV-1 não mexe em PRIV-10)", async () => {
    const t = await http();
    const other = await http({ description: `PRIV-${t.number}0 e PRIV-${t.number}` });
    await svc((tickets, tx, principal) => tickets.makeLocal(tx, principal, t.id));
    const description = (await h.pool.query("select description from tickets where id = $1", [other.id])).rows[0].description as string;
    expect(description).toMatch(new RegExp(`^PRIV-${t.number}0 e PRIV-L\\d+$`));
  });

  it("ticket já local é recusado", async () => {
    const local = await createVia({ local: true });
    expect(await codeOf(svc((tickets, tx, principal) => tickets.makeLocal(tx, principal, local.id)))).toBe("ticket_already_local");
  });
});
