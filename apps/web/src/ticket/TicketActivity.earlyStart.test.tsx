import { render, screen, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ApiClient, TicketDetail, TicketSummary } from "../api/client.js";
import { makePanelMe, makePerson } from "../panel/testing.js";
import { makeClient, makeProject, makeTicket, ok } from "../test/fakes.js";
import { setTestLanguage } from "../test/i18n.js";
import { TicketPage } from "./TicketPage.js";

// ADR 0073, seção 6: o histórico diz quem marcou e tirou a marca de adiantável, e por que ela caiu sozinha; o que veio pelo MCP leva o selo.
const project = makeProject("p1", "ALFA", "Projeto Alfa");
const summary: TicketSummary = makeTicket("t1", "p1", 1, "Este ticket", { key: "ALFA-1" });
const detail: TicketDetail = {
  ...summary, description: "", mentionedBy: [], dependsOn: [], blocks: [], related: [], createdByPersonId: "person-1", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
};
const ana = { id: "person-1", displayName: "Ana", avatarUrl: null };
let counter = 0;
const entry = (data: Record<string, unknown>): ActivityEntry => ({ id: `e${++counter}`, occurredAt: "2026-11-22T11:00:00.000Z", actor: ana, ...data }) as ActivityEntry;

function setup(entries: ActivityEntry[]) {
  const client = makeClient({ projects: [project], people: [makePerson("person-1", "Ana")], tickets: { p1: [summary] } });
  Object.assign(client, {
    getTicket: vi.fn(async () => ok(detail)),
    ticketActivity: vi.fn(async () => ok({ entries, before: null, canComment: false })),
  });
  const handlers = { onOpenTicket: vi.fn(), onClose: vi.fn(), onChanged: vi.fn(), onRemoved: vi.fn(), onStartCreate: vi.fn(), onCancelCreate: vi.fn(), onCreated: vi.fn() };
  render(<TicketPage client={client as ApiClient} me={makePanelMe("admin")} projects={[project]} ticketId="t1" creating={null} {...handlers} />);
}
const rows = async () => within(await screen.findByRole("region", { name: "Atividade" })).findAllByRole("listitem");
const textOf = (row: HTMLElement) => row.querySelector(".ticket-activity-text")?.textContent?.replace(/\s+/g, " ").trim();

afterEach(async () => {
  await setTestLanguage("pt-BR");
});

describe("histórico da marca de adiantável", () => {
  it("marcou, tirou, e as três quedas sozinhas", async () => {
    setup([
      entry({ type: "early_start_marked" }),
      entry({ type: "early_start_cleared", cause: "removed" }),
      entry({ type: "early_start_cleared", cause: "dependency", automatic: true, actor: null }),
      entry({ type: "early_start_cleared", cause: "finished", automatic: true, actor: null }),
      entry({ type: "early_start_cleared", cause: "child", automatic: true, actor: null }),
    ]);
    const texts = (await rows()).map(textOf);
    expect(texts).toEqual(expect.arrayContaining([
      "Ana marcou como adiantável",
      "Ana tirou a marca de adiantável",
      "A marca de adiantável caiu: o ticket ganhou uma dependência nova para começar",
      "A marca de adiantável foi limpa ao concluir ou cancelar o ticket",
      "A marca de adiantável foi limpa: o ticket ganhou um item",
    ]));
  });

  it("o que veio pelo MCP leva o selo “pelo MCP”", async () => {
    setup([entry({ type: "early_start_marked", via: "mcp" })]);
    const [row] = await rows();
    expect(within(row!).getByText("pelo MCP")).toBeInTheDocument();
  });

  it("sem pessoa: a frase sem nome", async () => {
    setup([entry({ type: "early_start_marked", actor: null }), entry({ type: "early_start_cleared", cause: "removed", actor: null })]);
    const texts = (await rows()).map(textOf);
    expect(texts).toEqual(expect.arrayContaining(["Marcado como adiantável", "A marca de adiantável foi tirada"]));
  });

  it("as frases existem nos três idiomas", async () => {
    const keys = ["earlyStartMarked", "earlyStartMarked_noActor", "earlyStartCleared", "earlyStartCleared_noActor", "earlyStartCleared_dependency", "earlyStartCleared_finished", "earlyStartCleared_child"];
    for (const language of ["pt-BR", "en", "es-MX"] as const) {
      await setTestLanguage(language);
      for (const key of keys) expect(i18n.exists(`ticket:activity.${key}`), `${language} ${key}`).toBe(true);
    }
  });
});
