import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import type { TenantClient } from "@treepm/db";
import { deriveParentStatuses, ticketProgress, formatTicketKey } from "@treepm/domain";
import { z } from "zod";
import { AuthorizationService } from "../access/authorization.service.js";
import { CurrentPrincipal } from "../access/principal.js";
import type { Principal } from "../access/principal.js";
import { ActivityService } from "../activity/activity.service.js";
import { idSchema } from "../common/schemas.js";
import { ZodPipe, parseOutput } from "../common/zod.js";
import { Tx } from "../db/tx.decorator.js";
import {
  addDependencySchema,
  markImpedimentSchema,
  markEarlyStartSchema,
  createTicketSchema,
  importTicketsSchema,
  ticketSummarySchema,
  updateTicketSchema,
} from "./tickets.schema.js";
import type { ImportItem, TicketPage, TicketSummary } from "./tickets.schema.js";
import { activityQuerySchema } from "./ticket-activity.schema.js";
import type { ActivityPage } from "./ticket-activity.schema.js";
import { TicketActivityService } from "./ticket-activity.service.js";
import { AgentWorkService } from "./agent-work.service.js";
import { ifNoneMatchHits, projectEtag, touchProjectVersion } from "./project-version.js";
import { listedTicketSchema, readLinearKeys, withLinearKeys } from "./external-keys.js";
import { readSummaryRows } from "./ticket-reads.js";
import { listedDependencySchema, readProjectDependencies } from "./project-dependencies.js";
import { QueuesStructure, bodyField } from "./structure-queue.js";
import { TicketsService, ideaViews, toNodes, toSummary } from "./tickets.service.js";
import type { ProjectRow, TicketRow } from "./tickets.service.js";

/** A linha da lista da tela: o resumo, as chaves do Linear e as dependências (ADR 0069, seção 1). */
const projectListRowSchema = listedTicketSchema.extend({ dependencies: z.array(listedDependencySchema) });
type ProjectListRow = z.output<typeof projectListRowSchema>;

@Controller()
export class TicketsController {
  constructor(
    @Inject(AuthorizationService) private readonly authorization: AuthorizationService,
    @Inject(ActivityService) private readonly activity: ActivityService,
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(TicketActivityService) private readonly ticketActivity: TicketActivityService,
    @Inject(AgentWorkService) private readonly agentWork: AgentWorkService,
  ) {}

  @Get("projects/:projectId/tickets")
  async list(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() { actor }: Principal,
    @Param("projectId", new ZodPipe(idSchema)) projectId: string,
    @Headers("if-none-match") ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProjectListRow[] | undefined> {
    // Permissão primeiro (quem não vê recebe o 404 de sempre, nunca um 304); só então a versão (ADR 0046). A versão vem da mesma
    // linha do projeto que a conferência acabou de ler, e ANTES da lista: se uma escrita confirmar no meio, a lista pode ser mais
    // nova que o ETag (o cliente pede de novo uma vez), nunca mais velha.
    const project = await this.findVisibleProject(tx, actor, projectId);
    const etag = projectEtag(project.ticketsVersion);
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "private, no-cache");
    if (ifNoneMatchHits(ifNoneMatch, etag)) {
      res.status(304);
      return undefined;
    }
    const rows = await readSummaryRows(tx, projectId); // trecho da descrição e pessoas em uma consulta por projeto
    const linearKeys = await readLinearKeys(tx, projectId); // as chaves do Linear (e antigas) dos tickets com origem: só esta lista as leva
    const dependencies = await readProjectDependencies(tx, projectId, new Map(rows.map((row) => [row.id, { number: row.number, local: row.local }] as const)));
    const progress = ticketProgress(toNodes(rows));
    const ideas = ideaViews(project, rows);
    const now = this.tickets.now();
    return rows.map((row) =>
      parseOutput(projectListRowSchema, {
        ...withLinearKeys(toSummary(project, row, progress, ideas.get(row.id) ?? null, now), linearKeys),
        dependencies: dependencies.get(row.id) ?? [],
      }),
    );
  }

  /** Fila de estrutura (ADR 0045, adendo 1): só quando traz pai, a mesma condição em que `createChecked` pega a trava. */
  @Post("projects/:projectId/tickets")
  @QueuesStructure({ by: "project", when: (body) => Boolean(bodyField(body, "parentId")) })
  async create(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("projectId", new ZodPipe(idSchema)) projectId: string,
    @Body(new ZodPipe(createTicketSchema)) body: z.output<typeof createTicketSchema>,
  ): Promise<TicketPage> {
    const { project, created } = await this.tickets.createChecked(tx, principal, projectId, body);
    return {
      ...created,
      contributions: [],
      canEditContributions: this.tickets.canEditContributionsOf(principal.actor, project),
      canTriageIdea: this.tickets.canTriageIdeaOf(principal.actor, project, created.idea),
      canEndAgentWork: false,
    };
  }

  @Post("projects/:projectId/tickets/import")
  @QueuesStructure({ by: "project" })
  async import(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("projectId", new ZodPipe(idSchema)) projectId: string,
    @Body(new ZodPipe(importTicketsSchema)) body: z.output<typeof importTicketsSchema>,
  ): Promise<TicketSummary[]> {
    const project = await this.findVisibleProject(tx, principal.actor, projectId);
    this.authorization.importTickets(principal.actor, projectId);
    this.requireActive(project);
    await this.tickets.lockStructure(tx, projectId); // ADR 0045: o pai e a ideia que o contém são lidos já com a trava.
    if (body.parentId) await this.tickets.requireParent(tx, projectId, body.parentId);
    // Importar dentro de uma ideia (ADR 0042): os itens fazem parte dela e ficam `todo`.
    const parentIdea = await this.tickets.ideaRootFor(tx, project, body.parentId ?? null);

    // Pré-ordem: o pai antes dos filhos, irmãos na ordem recebida. Item com filhos é só um ticket com filhos.
    const flat: { item: ImportItem; parentIndex: number | null }[] = [];
    const walk = (items: readonly ImportItem[], parentIndex: number | null): void => {
      for (const item of items) {
        const index = flat.push({ item, parentIndex }) - 1;
        if (item.children) walk(item.children, index);
      }
    };
    walk(body.items, null);
    if (parentIdea && flat.some(({ item }) => (item.status ?? "todo") !== "todo")) {
      throw new ConflictException({ code: "ticket_in_idea", message: "Dentro de uma ideia a situação fica em a fazer; aceite a ideia antes." });
    }

    // Ordem das travas (ADR 0046): as linhas de tickets primeiro (o pai com a subida, cuja situação sai dos filhos, ADR 0068, os
    // mencionados e os que citam as chaves novas, pela ordem única), a linha do projeto (reserva de números) depois.
    await this.tickets.lockLinkedTickets(tx, project, body.parentId ?? null, flat.map(({ item }) => item.description ?? ""));
    const { first, local } = await this.tickets.allocateNumbers(tx, project, flat.length);
    // IDs gerados pelo banco (`app_uuid_v7()`, o mesmo padrão da coluna) em UMA consulta; com eles, pais e filhos
    // entram na mesma inserção em lote (a FK do pai é verificada no fim do comando). Total de idas ao banco
    // da importação: constante, independente da quantidade de itens.
    const generated = await tx.$queryRaw<{ id: string }[]>`select app_uuid_v7() as id from generate_series(1, ${flat.length}::int)`;
    const ids = generated.map((row) => row.id);
    const rows: TicketRow[] = flat.map(({ item, parentIndex }, index) => ({
      id: ids[index] as string,
      projectId,
      number: first + index,
      local,
      parentId: parentIndex === null ? (body.parentId ?? null) : (ids[parentIndex] ?? null),
      title: item.title,
      description: item.description ?? "",
      status: item.status ?? "todo",
      ideaStage: null,
      assignees: [],
    }));
    // Item com filhos é pai (ADR 0068): a situação que veio é ignorada e sai dos filhos, de baixo para cima, já na inserção.
    // Dentro de uma ideia nada é calculado (tudo fica `todo`).
    if (!parentIdea) {
      const derived = deriveParentStatuses(toNodes(rows), rows.map((row) => row.id));
      for (const row of rows) row.status = derived.get(row.id) ?? row.status;
    }
    await tx.ticket.createMany({
      data: flat.map((_, index) => {
        const row = rows[index] as TicketRow;
        return {
          id: row.id,
          orgId: project.orgId,
          projectId,
          number: row.number,
          local: row.local,
          parentId: row.parentId,
          title: row.title,
          description: row.description,
          status: row.status,
          createdByPersonId: principal.person.id,
        };
      }),
    });
    await this.activity.record(tx, principal, {
      kind: "ticket.imported",
      subjectType: "project",
      subjectId: projectId,
      payload: { count: flat.length, firstNumber: first, lastNumber: first + flat.length - 1, ...(local ? { local: true } : {}) },
    });
    await this.tickets.reconcileMentions(tx, project, rows);
    await this.tickets.backfillMentionsTo(tx, project, rows);
    await this.tickets.deriveStatuses(tx, principal, project, [body.parentId], { causedBy: formatTicketKey(project.key, { number: first, local }) });
    // Dentro de uma ideia, o progresso e o `idea` dos itens são os de quem está dentro: um nó de raiz só para o cálculo.
    const nodes = toNodes(rows);
    if (parentIdea && body.parentId) nodes.push({ id: body.parentId, parentId: null, status: "todo", ideaStage: "new" });
    const progress = ticketProgress(nodes);
    const rootIdea = parentIdea ? { root: false as const, rootId: parentIdea.id, rootKey: formatTicketKey(project.key, parentIdea) } : null;
    return rows.map((row) => parseOutput(ticketSummarySchema, toSummary(project, row, progress, rootIdea, this.tickets.now())));
  }

  /** Refaz as ligações "menciona" de todo o projeto a partir das descrições (ADR 0037); usada pela ferramenta local. */
  @Post("projects/:projectId/tickets/mentions/rebuild")
  @HttpCode(200)
  async rebuildMentions(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() { actor }: Principal,
    @Param("projectId", new ZodPipe(idSchema)) projectId: string,
  ): Promise<{ read: number; created: number; removed: number }> {
    const project = await this.findVisibleProject(tx, actor, projectId);
    this.authorization.editTicket(actor, projectId);
    this.requireActive(project);
    return this.tickets.rebuildMentions(tx, project);
  }

  @Get("tickets/:id")
  async get(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() { actor }: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
  ): Promise<TicketPage> {
    const { project } = await this.findVisibleTicket(tx, actor, id);
    return this.tickets.detailFor(tx, project, id, { actor });
  }

  /** Atividade do ticket (ADR 0040): mudanças e comentários, da entrada mais recente para a mais antiga; só lê. */
  @Get("tickets/:id/activity")
  async activityOf(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() { actor, person }: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Query(new ZodPipe(activityQuerySchema)) query: z.output<typeof activityQuerySchema>,
  ): Promise<ActivityPage> {
    const { project, ticket } = await this.findVisibleTicket(tx, actor, id);
    if (query.contribution !== undefined && !(await tx.ticketContribution.findFirst({ where: { id: query.contribution, ticketId: id }, select: { id: true } }))) {
      throw new NotFoundException("Contribuição não encontrada.");
    }
    return this.ticketActivity.read(tx, project, ticket, query, { personId: person.id, actor });
  }

  /** Fila de estrutura: só quando o corpo traz `parentId` (inclusive `null`), a mesma condição em que `updateTicket` pega a trava. */
  @Patch("tickets/:id")
  @QueuesStructure({ by: "ticket", when: (body) => bodyField(body, "parentId") !== undefined })
  update(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Body(new ZodPipe(updateTicketSchema)) body: z.output<typeof updateTicketSchema>,
  ): Promise<TicketPage> {
    return this.tickets.updateTicket(tx, principal, id, body);
  }

  /** Encerra o marcador de trabalho pela IA (ADR 0043): quem pode editar o ticket; idempotente; devolve o detalhe. */
  @Delete("tickets/:id/agent-work")
  async endAgentWork(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
  ): Promise<TicketPage> {
    await this.agentWork.endByPerson(tx, principal, id);
    const { project } = await this.findVisibleTicket(tx, principal.actor, id);
    return this.tickets.detailFor(tx, project, id, principal);
  }

  @Delete("tickets/:id")
  @QueuesStructure({ by: "ticket" })
  @HttpCode(204)
  async remove(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
  ): Promise<void> {
    const { project, ticket } = await this.findVisibleTicket(tx, principal.actor, id);
    this.authorization.removeTicket(principal.actor, project.id);
    this.requireActive(project);
    await this.tickets.lockStructure(tx, project.id); // ADR 0045: remover muda a estrutura; os filhos são contados já com a trava.
    await touchProjectVersion(tx, project.id); // ADR 0046
    // Removido por outra requisição enquanto esperava: 404. O pai que vale é o desta leitura, já com a trava de estrutura: um
    // movimento que confirmou durante a espera mudou o pai (ADR 0068, revisão 1).
    const { ticket: fresh } = await this.findVisibleTicket(tx, principal.actor, id);
    // O ticket e a subida do pai, pela ordem única, antes de remover: a situação do pai sai dos filhos que ficam.
    await this.tickets.lockTicketSet(tx, project, { ids: [id], ancestorsOf: [fresh.parentId] });
    if (await this.hasChildren(tx, id)) {
      throw new ConflictException({ code: "ticket_has_children", message: "Remova ou mova os filhos antes." });
    }
    await tx.ticket.delete({ where: { orgId_id: { orgId: project.orgId, id } } });
    await this.activity.record(tx, principal, {
      kind: "ticket.deleted",
      subjectType: "ticket",
      subjectId: id,
      payload: { key: formatTicketKey(project.key, ticket), title: ticket.title },
    });
    // O pai perdeu um filho (ADR 0068): a situação sai dos que ficaram; sem nenhum, ele guarda a última e volta a ser marcado à mão.
    await this.tickets.deriveStatuses(tx, principal, project, [fresh.parentId], { causedBy: formatTicketKey(project.key, ticket) });
  }

  @Put("tickets/:id/assignees/:personId")
  async assign(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Param("personId", new ZodPipe(idSchema)) personId: string,
  ): Promise<TicketPage> {
    return this.tickets.assign(tx, principal, id, personId);
  }

  @Delete("tickets/:id/assignees/:personId")
  @HttpCode(204)
  async unassign(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Param("personId", new ZodPipe(idSchema)) personId: string,
  ): Promise<void> {
    await this.tickets.unassign(tx, principal, id, personId);
  }

  /**
   * "Este ticket depende de `body.ticketId`" (ADR 0037). Idempotente: ligação que já existe responde 200 sem novo evento.
   * O ciclo é decidido por `createsDependencyCycle` sobre as dependências do projeto, lidas depois de travar o projeto
   * (trava de aviso `pg_advisory_xact_lock`, só entre quem altera dependências): duas requisições simultâneas não
   * enxergam o mesmo estado antigo, então não fecham um ciclo juntas. Nada além da ligação e do evento é alterado.
   */
  @Post("tickets/:id/dependencies")
  @HttpCode(200)
  async addDependency(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Body(new ZodPipe(addDependencySchema)) body: z.output<typeof addDependencySchema>,
  ): Promise<TicketPage> {
    return this.tickets.addDependency(tx, principal, id, body.ticketId, body.need);
  }

  /** Marca o impedimento do ticket (ADR 0068, seção 5): o ticket fica bloqueado com o motivo. Marcar de novo troca o motivo. */
  @Put("tickets/:id/impediment")
  async markImpediment(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Body(new ZodPipe(markImpedimentSchema)) body: z.output<typeof markImpedimentSchema>,
  ): Promise<TicketPage> {
    return this.tickets.markImpediment(tx, principal, id, body.reason);
  }

  /** Limpa o impedimento (ADR 0068, seção 5); sem impedimento, responde a página do ticket sem mudar nada. */
  @Delete("tickets/:id/impediment")
  async clearImpediment(@Tx() tx: TenantClient, @CurrentPrincipal() principal: Principal, @Param("id", new ZodPipe(idSchema)) id: string): Promise<TicketPage> {
    return this.tickets.clearImpediment(tx, principal, id);
  }

  /** Marca o ticket como adiantável (ADR 0073): dá para começar antes das esperas. O motivo é opcional; marcar desfaz o veto. */
  @Put("tickets/:id/early-start")
  async markEarlyStart(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Body(new ZodPipe(markEarlyStartSchema)) body: z.output<typeof markEarlyStartSchema>,
  ): Promise<TicketPage> {
    return this.tickets.markEarlyStart(tx, principal, id, body.reason);
  }

  /** Tira a marca de adiantável (ADR 0073, seção 3) e deixa o veto; sem marca, responde a página do ticket sem mudar nada. */
  @Delete("tickets/:id/early-start")
  async clearEarlyStart(@Tx() tx: TenantClient, @CurrentPrincipal() principal: Principal, @Param("id", new ZodPipe(idSchema)) id: string): Promise<TicketPage> {
    return this.tickets.clearEarlyStart(tx, principal, id);
  }

  @Delete("tickets/:id/dependencies/:ticketId")
  @HttpCode(204)
  async removeDependency(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Param("ticketId", new ZodPipe(idSchema)) otherId: string,
  ): Promise<void> {
    await this.tickets.removeDependency(tx, principal, id, otherId);
  }

  /** Tira "relacionado a" (ADR 0061, fatia 3); criar `related` pela tela não existe (só vem do Linear). */
  @Delete("tickets/:id/related/:ticketId")
  @HttpCode(204)
  async removeRelated(
    @Tx() tx: TenantClient,
    @CurrentPrincipal() principal: Principal,
    @Param("id", new ZodPipe(idSchema)) id: string,
    @Param("ticketId", new ZodPipe(idSchema)) otherId: string,
  ): Promise<void> {
    await this.tickets.removeRelated(tx, principal, id, otherId);
  }

  /** Inexistente, de outra organização (RLS) ou privado sem papel: todos viram o mesmo 404. */
  private async findVisibleProject(tx: TenantClient, actor: Principal["actor"], projectId: string): Promise<ProjectRow & { ticketsVersion: bigint }> {
    const project = await tx.project.findFirst({ where: { id: projectId } });
    if (!project || !this.authorization.canView(actor, project)) {
      throw new NotFoundException("Projeto não encontrado.");
    }
    return project;
  }

  private async findVisibleTicket(tx: TenantClient, actor: Principal["actor"], id: string) {
    const ticket = await tx.ticket.findFirst({ where: { id } });
    if (!ticket) throw new NotFoundException("Ticket não encontrado.");
    const project = await tx.project.findFirst({ where: { id: ticket.projectId } });
    if (!project || !this.authorization.canView(actor, project)) {
      throw new NotFoundException("Ticket não encontrado.");
    }
    return { project, ticket };
  }

  private requireActive(project: ProjectRow): void {
    if (project.archivedAt) {
      throw new ConflictException({ code: "project_archived", message: "Projeto arquivado é somente leitura." });
    }
  }



  private async hasChildren(tx: TenantClient, id: string): Promise<boolean> {
    return (await this.childCount(tx, id)) > 0;
  }

  private childCount(tx: TenantClient, id: string): Promise<number> {
    return tx.ticket.count({ where: { parentId: id } });
  }
}
