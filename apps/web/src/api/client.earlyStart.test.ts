import { describe, expect, it, vi } from "vitest";
import i18n from "../i18n/index.js";
import { setTestLanguage } from "../test/i18n.js";
import { createApiClient } from "./client.js";
import { describeApiError } from "./errorText.js";

// ADR 0073: o ticket adiantável na API da tela: o lugar `early`, a marca e o veto no detalhe, as rotas, o histórico e os erros.
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ana = { id: OTHER, displayName: "Ana", avatarUrl: null };
const summary = {
  id: ID,
  projectId: OTHER,
  number: 12,
  key: "TREE-12",
  parentId: null,
  title: "Ticket",
  status: "todo",
  progress: null,
  assigneeIds: [],
  descriptionExcerpt: "",
};
const detail = {
  ...summary,
  description: "",
  mentionedBy: [],
  dependsOn: [],
  blocks: [],
  related: [],
  createdByPersonId: OTHER,
  createdAt: "2026-11-19T10:00:00.000Z",
  updatedAt: "2026-11-19T10:00:00.000Z",
};

function setup(respond: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => respond());
  const client = createApiClient({ getToken: async () => "tok", fetch: fetchImpl });
  return { client, fetchImpl };
}

describe("resumo do ticket", () => {
  it("aceita o lugar `early` e o `earlyStartViaMcp`", async () => {
    const { client } = setup(() => Response.json([{ ...summary, place: "early", earlyStartViaMcp: true }]));
    const result = await client.listTickets(OTHER);
    expect(result.ok && result.data[0]).toMatchObject({ place: "early", earlyStartViaMcp: true });
  });

  it("um `earlyStartViaMcp` estranho vale falso, e ausente continua ausente", async () => {
    const { client } = setup(() => Response.json([{ ...summary, earlyStartViaMcp: "sim" }, summary]));
    const result = await client.listTickets(OTHER);
    expect(result.ok && result.data[0]?.earlyStartViaMcp).toBe(false);
    expect(result.ok && result.data[1]?.earlyStartViaMcp).toBeUndefined();
  });
});

describe("detalhe do ticket", () => {
  it("traz a marca e o veto", async () => {
    const earlyStart = { by: ana, at: "2026-12-01T10:00:00.000Z", viaMcp: true, reason: "A tela começa contra o contrato" };
    const earlyStartVeto = { by: ana, at: "2026-12-01T11:00:00.000Z" };
    const { client } = setup(() => Response.json({ ...detail, place: "early", earlyStart, earlyStartVeto }));
    const result = await client.getTicket(ID);
    expect(result.ok && result.data.earlyStart).toEqual(earlyStart);
    expect(result.ok && result.data.earlyStartVeto).toEqual(earlyStartVeto);
  });

  it("sem os campos (API antiga): ausentes, e a leitura não falha", async () => {
    const { client } = setup(() => Response.json(detail));
    const result = await client.getTicket(ID);
    expect(result.ok).toBe(true);
    expect(result.ok && result.data.earlyStart).toBeUndefined();
  });
});

describe("rotas", () => {
  it("marcar manda PUT com o motivo, e sem motivo manda nulo", async () => {
    const { client, fetchImpl } = setup(() => Response.json(detail));
    expect((await client.markTicketEarlyStart(ID, "Dá para simular")).ok).toBe(true);
    await client.markTicketEarlyStart(ID);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`/api/tickets/${ID}/early-start`);
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ reason: "Dá para simular" });
    expect(JSON.parse(String(fetchImpl.mock.calls[1]![1]?.body))).toEqual({ reason: null });
  });

  it("tirar manda DELETE", async () => {
    const { client, fetchImpl } = setup(() => Response.json(detail));
    expect((await client.clearTicketEarlyStart(ID)).ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`/api/tickets/${ID}/early-start`);
    expect(init?.method).toBe("DELETE");
  });
});

describe("histórico", () => {
  it("lê os dois tipos novos, com a causa", async () => {
    const base = { occurredAt: "2026-12-01T10:00:00.000Z", actor: null };
    const entries = [
      { ...base, id: "1", type: "early_start_marked", via: "mcp" },
      { ...base, id: "2", type: "early_start_cleared", cause: "removed" },
      { ...base, id: "3", type: "early_start_cleared", cause: "dependency", automatic: true },
    ];
    const { client } = setup(() => Response.json({ entries, before: null, canComment: true }));
    const result = await client.ticketActivity(ID);
    expect(result.ok && result.data.entries.map((entry) => entry.type)).toEqual(["early_start_marked", "early_start_cleared", "early_start_cleared"]);
    expect(result.ok && result.data.entries[2]).toMatchObject({ cause: "dependency" });
  });
});

describe("erros", () => {
  it("concluir com espera aberta: guarda as chaves e diz quais faltam", async () => {
    const { client } = setup(() => Response.json({ error: { code: "ticket_started_early_has_open_dependencies", message: "x", details: { keys: ["ABC-3"] } } }, { status: 409 }));
    const result = await client.updateTicket(ID, { status: "done" });
    expect(result).toEqual({ ok: false, error: { kind: "conflict", code: "ticket_started_early_has_open_dependencies", keys: ["ABC-3"] } });
    if (result.ok) return;
    expect(describeApiError(i18n.t, result.error)).toContain("ABC-3");
  });

  it("as duas frases existem nos três idiomas", async () => {
    for (const language of ["pt-BR", "en", "es-MX"] as const) {
      await setTestLanguage(language);
      for (const code of ["ticket_started_early_has_open_dependencies", "early_start_not_waiting"]) {
        expect(i18n.exists(`api:errors.code.${code}`), `${language} ${code}`).toBe(true);
        expect(describeApiError(i18n.t, { kind: "conflict", code })).not.toBe(describeApiError(i18n.t, { kind: "conflict" }));
      }
    }
    await setTestLanguage("pt-BR");
  });
});
