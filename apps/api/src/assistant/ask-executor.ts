import { NotFoundException } from "@nestjs/common";
import type { TenantClient } from "@treepm/db";
import type { TicketNumber, TicketStatus } from "@treepm/domain";
import type { TenantRunner } from "../db/own-transactions.js";
import type { ProjectQueryService } from "../query/project-query.service.js";
import type { QueryDependencyList, QueryOverview, QueryTicket, QueryTicketList, QueryTicketPage, QueryTicketSummary } from "../query/query.schema.js";

/** Entrada do modelo que não vale: vira resultado de ferramenta com erro, nunca uma falha da pergunta. */
export class ToolInputError extends Error {}

/** Como um projeto aparece ao modelo: a chave de cada ticket (`TREEPM-88`) e o caminho de volta, do que o modelo escreve para o número. */
export interface Labeler {
  /** A chave do ticket de número `number` neste projeto. */
  label(ref: TicketNumber): string;
  /** O número de uma chave exata deste projeto; qualquer outra coisa → `null`. */
  parse(text: string): TicketNumber | null;
  /** O formato, para a mensagem de erro (`TREEPM-88`). */
  readonly example: string;
}

/** O que o modelo vê de um ticket nas listas: o rótulo no lugar de id, chave, número e parentId. */
type AskIdea = { kind: "root"; stage: string } | { kind: "inside"; root: string } | null;
type Brief = { label: string; title: string; excerpt: string; status: TicketStatus; parent: string | null; idea: AskIdea };
type BriefList = { tickets: Brief[]; truncated: boolean };

/** Valida a entrada do modelo com o esquema da ferramenta; ferramenta desconhecida ou entrada inválida é erro devolvido ao modelo. */
export function parseToolInput(tools: readonly { name: string; schema: { safeParse(input: unknown): { success: true; data: unknown } | { success: false; error: { issues: readonly { path: readonly PropertyKey[] }[] } } } }[], name: string, input: unknown): Record<string, unknown> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new ToolInputError(`Ferramenta desconhecida. Use ${tools.map((t) => t.name).join(", ")}.`);
  const parsed = tool.schema.safeParse(input ?? {});
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.map(String).join(".") || "(raiz)"))].join(", ");
    throw new ToolInputError(`Entrada inválida em: ${fields}.`);
  }
  return parsed.data as Record<string, unknown>;
}

/**
 * Executa as ferramentas de consulta de UM projeto (ADR 0037 e 0056) sobre a camada de consulta; quem escolhe o projeto é o
 * `ChatToolExecutor`. Cada
 * execução abre a sua transação, curta (`TenantRunner`): permissões são conferidas de novo a cada uma, e nada fica
 * aberto enquanto o provedor pensa. O que volta ao modelo é a saída reduzida e já convertida para rótulos.
 */
export class ProjectToolExecutor {
  constructor(
    private readonly tenant: TenantRunner,
    private readonly query: ProjectQueryService,
    private readonly projectId: string,
    private readonly labeler: Labeler,
  ) {}

  /** A ferramenta já validada (`parseToolInput`), sobre este projeto. Quem monta o resultado para o modelo é quem chama. */
  async run(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "search_tickets":
        return this.tenant.run(async (tx, principal) => {
          const text = args["query"] as string;
          const found = await this.query.search(tx, principal, this.projectId, text, {
            ...(args["limit"] === undefined ? {} : { limit: args["limit"] as number }),
            ...(args["assigned_to_me"] === true ? { assignedTo: principal.person.id } : {}),
          });
          return this.briefList(tx, found);
        });
      case "read_ticket": {
        const ref = this.ref(args["ticket"] as string);
        return this.tenant.run(async (tx, principal) => this.reduceTicket(tx, await this.found(ref, () => this.query.ticket(tx, principal, this.projectId, ref))));
      }
      case "list_tickets": {
        const under = args["under"] === undefined ? undefined : this.ref(args["under"] as string);
        const after = args["after"] === undefined ? undefined : this.ref(args["after"] as string);
        return this.tenant.run(async (tx, principal) => {
          const page = await this.found(under ?? { number: 0, local: false }, () =>
            this.query.list(tx, principal, this.projectId, {
              ...(args["status"] ? { status: args["status"] as TicketStatus[] } : {}),
              ...(under !== undefined ? { under } : {}),
              ...(after !== undefined ? { after } : {}),
              ...(args["limit"] === undefined ? {} : { limit: args["limit"] as number }),
              ...(args["assigned_to_me"] === true ? { assignedTo: principal.person.id } : {}),
            }),
          );
          return { ...(await this.briefList(tx, page)), after: page.after === null ? null : this.labeler.label(page.after) };
        });
      }
      default:
        return this.tenant.run(async (tx, principal) => this.reduceOverview(tx, await this.query.overview(tx, principal, this.projectId)));
    }
  }

  private ref(label: string): TicketNumber {
    const ref = this.labeler.parse(label);
    if (ref === null) throw new ToolInputError(`Rótulo inválido: use o formato ${this.labeler.example}.`);
    return ref;
  }

  /** Ticket inexistente no projeto é erro do modelo; projeto que sumiu ou ficou invisível (outra mensagem) sobe como 404. */
  private async found<T>(ref: TicketNumber, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof NotFoundException && error.message === "Ticket não encontrado.") throw new ToolInputError(`Ticket ${this.labeler.label(ref)} não existe neste projeto.`);
      throw error;
    }
  }

  /** O trecho cortado (termina em "…") perde a última palavra: uma chave cortada ao meio não pode virar rótulo errado nem vazar. */
  private excerpt(text: string): string {
    return text.endsWith("…") ? `${text.slice(0, -1).replace(/\S+$/, "")}…` : text;
  }

  /** Número do pai de cada resumo: os que já estão no resultado, mais uma consulta para os que faltam. */
  private async numbersById(tx: TenantClient, summaries: readonly QueryTicketSummary[]): Promise<Map<string, TicketNumber>> {
    const byId = new Map<string, TicketNumber>(summaries.map((summary) => [summary.id, { number: summary.number, local: summary.local }]));
    const missing = [...new Set(summaries.map((summary) => summary.parentId).filter((id): id is string => id !== null && !byId.has(id)))];
    if (missing.length > 0) {
      for (const row of await tx.ticket.findMany({ where: { projectId: this.projectId, id: { in: missing } }, select: { id: true, number: true, local: true } })) byId.set(row.id, { number: row.number, local: row.local });
    }
    return byId;
  }

  private brief(summary: QueryTicketSummary, numbers: ReadonlyMap<string, TicketNumber>): Brief {
    const parent = summary.parentId === null ? undefined : numbers.get(summary.parentId);
    return {
      label: this.labeler.label(summary),
      title: summary.title,
      excerpt: this.excerpt(summary.descriptionExcerpt),
      status: summary.status,
      parent: parent === undefined ? null : this.labeler.label(parent),
      // A marca de ideia (rótulo neutro, nunca chave nem id); o marcador de trabalho pela IA NÃO sai (ADR 0043).
      idea: summary.idea === null ? null : summary.idea.kind === "root" ? { kind: "root", stage: summary.idea.stage } : { kind: "inside", root: this.labeler.label({ number: summary.idea.rootNumber, local: summary.idea.rootLocal }) },
    };
  }

  private async briefList(tx: TenantClient, list: QueryTicketList | QueryTicketPage): Promise<BriefList> {
    const numbers = await this.numbersById(tx, list.tickets);
    return { tickets: list.tickets.map((summary) => this.brief(summary, numbers)), truncated: list.truncated };
  }

  private async reduceTicket(tx: TenantClient, ticket: QueryTicket): Promise<unknown> {
    const { relations } = ticket;
    const lists = [ticket.children, relations.mentions.outgoing, relations.mentions.incoming, relations.dependsOn.outgoing, relations.dependsOn.incoming, relations.related];
    const numbers = await this.numbersById(tx, [ticket, ...ticket.path, ...lists.flatMap((list) => list.tickets)]);
    const reduce = (list: QueryTicketList): BriefList => ({ tickets: list.tickets.map((summary) => this.brief(summary, numbers)), truncated: list.truncated });
    const directions = (pair: { outgoing: QueryTicketList; incoming: QueryTicketList }) => ({ outgoing: reduce(pair.outgoing), incoming: reduce(pair.incoming) });
    // As dependências levam o tipo (ADR 0068): `start` (para começar) ou `deliver` (para entregar).
    const needs = (list: QueryDependencyList) => ({ tickets: list.tickets.map((summary) => ({ ...this.brief(summary, numbers), need: summary.need })), truncated: list.truncated });
    const self = this.brief(ticket, numbers);
    return {
      label: self.label,
      title: self.title,
      status: self.status,
      // Bloqueado é o fato do impedimento marcado (ADR 0068); o motivo nunca vai ao provedor (TREEPM-580). `place`: livre, próximo, esperando.
      blocked: ticket.blocked,
      place: ticket.place,
      idea: self.idea,
      description: ticket.description,
      parent: self.parent,
      path: ticket.path.map((summary) => this.brief(summary, numbers)),
      children: reduce(ticket.children),
      // `related` (ADR 0061): só os tickets, com rótulo neutro; a origem no Linear não é lida aqui.
      relations: { mentions: directions(relations.mentions), depends_on: { outgoing: needs(relations.dependsOn.outgoing), incoming: needs(relations.dependsOn.incoming) }, related: reduce(relations.related) },
    };
  }

  private async reduceOverview(tx: TenantClient, overview: QueryOverview): Promise<unknown> {
    const numbers = await this.numbersById(tx, overview.top.tickets);
    return {
      total: overview.total,
      by_status: overview.byStatus,
      ideas: overview.ideas,
      top: {
        tickets: overview.top.tickets.map((summary) => ({ ...this.brief(summary, numbers), progress: summary.progress })),
        truncated: overview.top.truncated,
      },
    };
  }
}
