import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, TicketDetail, TicketSummary } from "../api/client.js";
import { makePanelMe, makePerson } from "../panel/testing.js";
import { failed, makeClient, makeProject, makeTicket, ok } from "../test/fakes.js";
import { setTestLanguage } from "../test/i18n.js";
import { TicketPage } from "./TicketPage.js";

// ADR 0073, seção 6: a página mostra a marca de adiantável (quem, quando, motivo, "pelo MCP"), marca, tira e avisa o veto.
const project = makeProject("p1", "ALFA", "Projeto Alfa");
type EarlyStart = TicketDetail["earlyStart"];
type Veto = TicketDetail["earlyStartVeto"];
const ana = { id: "person-1", displayName: "Ana", avatarUrl: null };
const REASON = "A tela começa contra o contrato simulado";
const byPerson: EarlyStart = { by: ana, at: "2026-12-01T10:00:00.000Z", viaMcp: false, reason: null };
const byMcp: EarlyStart = { by: ana, at: "2026-12-01T10:00:00.000Z", viaMcp: true, reason: REASON };
const veto: Veto = { by: ana, at: "2026-12-01T11:00:00.000Z" };

interface Options {
  earlyStart?: EarlyStart;
  veto?: Veto;
  place?: TicketSummary["place"];
  status?: TicketSummary["status"];
  role?: "admin" | "reader";
}

function setup(options: Options = {}) {
  const state = { earlyStart: options.earlyStart ?? null, veto: options.veto ?? null };
  const waitingPlace = options.place === undefined ? "waiting" : options.place;
  const summary = makeTicket("t1", "p1", 1, "Tela de cadastro", { key: "ALFA-1", status: options.status ?? "todo" });
  const detailOf = (): TicketDetail => ({
    ...summary,
    place: state.earlyStart !== null ? "early" : waitingPlace,
    earlyStart: state.earlyStart,
    earlyStartVeto: state.veto,
    description: "", createdByPersonId: "person-1", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
    mentionedBy: [], dependsOn: [], blocks: [], related: [],
  });
  const client = makeClient({ projects: [project], people: [makePerson("person-1", "Ana")], tickets: { p1: [summary] } });
  Object.assign(client, {
    getTicket: vi.fn(async () => ok(detailOf())),
    markTicketEarlyStart: vi.fn(async (_id: string, reason?: string | null) => {
      state.earlyStart = { ...byPerson!, reason: reason ?? null };
      state.veto = null;
      return ok(detailOf());
    }),
    clearTicketEarlyStart: vi.fn(async () => {
      state.earlyStart = null;
      state.veto = veto ?? null;
      return ok(detailOf());
    }),
  });
  const me = options.role === "reader" ? makePanelMe("member", [{ projectId: "p1", role: "reader" }]) : makePanelMe("admin");
  const handlers = { onOpenTicket: vi.fn(), onClose: vi.fn(), onChanged: vi.fn(), onRemoved: vi.fn(), onStartCreate: vi.fn(), onCancelCreate: vi.fn(), onCreated: vi.fn() };
  render(<TicketPage client={client as ApiClient} me={me} projects={[project]} creating={null} ticketId="t1" {...handlers} />);
  return { client };
}
const row = async () => (await screen.findByText("Adiantável", { selector: "dt" })).closest(".ticket-row") as HTMLElement;
const openMenu = async () => userEvent.click(await screen.findByRole("button", { name: "Mais ações" }));
const startMarking = async () => {
  await openMenu();
  await userEvent.click(await screen.findByRole("button", { name: "Marcar como adiantável" }));
};

afterEach(async () => {
  await setTestLanguage("pt-BR");
});

describe("linha Adiantável", () => {
  it("marca de uma pessoa: quem marcou e quando, sem selo do MCP; a situação diz Adiantável", async () => {
    setup({ earlyStart: byPerson });
    const line = within(await row());
    expect(line.getByText(/Marcado por Ana/)).toBeInTheDocument();
    expect(line.queryByText("pelo MCP")).toBeNull();
    const status = (await screen.findByText("Situação", { selector: "dt" })).closest(".ticket-row") as HTMLElement;
    expect(within(status).getByText("Adiantável")).toBeInTheDocument();
    expect(status.querySelector(".status-mark")).toHaveAttribute("data-place", "early");
  });

  it("marca pelo MCP: o motivo e o selo “pelo MCP”", async () => {
    setup({ earlyStart: byMcp });
    const line = within(await row());
    expect(line.getByText(REASON)).toBeInTheDocument();
    expect(line.getByText("pelo MCP")).toBeInTheDocument();
  });

  it("tirar a marca chama a API e mostra o veto", async () => {
    const { client } = setup({ earlyStart: byMcp });
    await userEvent.click(within(await row()).getByRole("button", { name: "Tirar a marca" }));
    expect(client.clearTicketEarlyStart).toHaveBeenCalledWith("t1");
    expect(await within(await row()).findByText(/Ana tirou a marca/)).toBeInTheDocument();
    expect(screen.queryByText(REASON)).toBeNull();
  });

  it("sem marca e sem veto, a página não tem a linha; marcar começa no menu, o motivo é opcional", async () => {
    const { client } = setup();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("Adiantável", { selector: "dt" })).toBeNull();
    await startMarking();
    const save = within(await row()).getByRole("button", { name: "Marcar" });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(client.markTicketEarlyStart).toHaveBeenCalledWith("t1", null);
    expect(await within(await row()).findByText(/Marcado por Ana/)).toBeInTheDocument();
  });

  it("marcar com motivo manda o texto aparado", async () => {
    const { client } = setup({ place: "next" });
    await startMarking();
    await userEvent.type(within(await row()).getByRole("textbox", { name: "Motivo (opcional)" }), "  Dá para simular  ");
    await userEvent.click(within(await row()).getByRole("button", { name: "Marcar" }));
    expect(client.markTicketEarlyStart).toHaveBeenCalledWith("t1", "Dá para simular");
  });

  it("Cancelar fecha a linha sem gravar", async () => {
    const { client } = setup();
    await startMarking();
    await userEvent.click(within(await row()).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByText("Adiantável", { selector: "dt" })).toBeNull();
    expect(client.markTicketEarlyStart).not.toHaveBeenCalled();
  });

  it("com veto: a linha avisa, e marcar de novo continua possível", async () => {
    const { client } = setup({ veto });
    expect(within(await row()).getByText(/Ana tirou a marca/)).toBeInTheDocument();
    await startMarking();
    await userEvent.click(within(await row()).getByRole("button", { name: "Marcar" }));
    expect(client.markTicketEarlyStart).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/Ana tirou a marca/)).toBeNull());
  });

  it("a recusa da API aparece na linha", async () => {
    const { client } = setup();
    Object.assign(client, { markTicketEarlyStart: vi.fn(async () => failed("conflict", "early_start_not_waiting")) });
    await startMarking();
    await userEvent.click(within(await row()).getByRole("button", { name: "Marcar" }));
    expect(await within(await row()).findByRole("alert")).toHaveTextContent("Só dá para marcar como adiantável");
  });

  it("ticket finalizado: a recusa fala da marca, não de impedimento", async () => {
    const { client } = setup();
    Object.assign(client, { markTicketEarlyStart: vi.fn(async () => failed("conflict", "ticket_finished")) });
    await startMarking();
    await userEvent.click(within(await row()).getByRole("button", { name: "Marcar" }));
    const alert = await within(await row()).findByRole("alert");
    expect(alert).toHaveTextContent("não pode ser marcado como adiantável");
    expect(alert).not.toHaveTextContent(/impedimento/);
  });

  it("quem só lê vê a marca, sem tirar", async () => {
    setup({ earlyStart: byMcp, role: "reader" });
    const line = within(await row());
    expect(line.getByText(REASON)).toBeInTheDocument();
    expect(line.queryByRole("button")).toBeNull();
  });

  it("o menu só oferece marcar a quem espera (próximo ou esperando)", async () => {
    setup({ place: "free" });
    await openMenu();
    expect(screen.queryByRole("button", { name: "Marcar como adiantável" })).toBeNull();
  });

  it("ticket já marcado: o menu não oferece marcar de novo", async () => {
    setup({ earlyStart: byPerson });
    await openMenu();
    expect(screen.queryByRole("button", { name: "Marcar como adiantável" })).toBeNull();
  });
});

describe("idiomas", () => {
  it("o texto novo existe nos três idiomas", async () => {
    const keys = ["fields.earlyStart", "earlyStart.mark", "earlyStart.reasonLabel", "earlyStart.save", "earlyStart.cancel", "earlyStart.clear", "earlyStart.by", "earlyStart.veto"];
    for (const language of ["pt-BR", "en", "es-MX"] as const) {
      await setTestLanguage(language);
      for (const key of keys) expect(i18n.exists(`ticket:${key}`), `${language} ${key}`).toBe(true);
      expect(i18n.exists("map:status.early"), `${language} map:status.early`).toBe(true);
    }
    await setTestLanguage("en");
    expect(i18n.t("map:status.early")).toBe("Can start early");
    await setTestLanguage("es-MX");
    expect(i18n.t("map:status.early")).toBe("Adelantable");
  });
});
