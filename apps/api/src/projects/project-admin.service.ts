import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { TenantClient } from "@treepm/db";
import { AuthorizationService } from "../access/authorization.service.js";
import type { Principal } from "../access/principal.js";
import { ActivityService } from "../activity/activity.service.js";
import { AgentWorkService } from "../tickets/agent-work.service.js";

export type ProjectPatch = { name?: string; visibility?: "organization" | "private"; archived?: boolean };

const withRelations = { memberships: true, teams: true } as const;

/** Prisma: a linha a mudar não existe mais (P2025). */
const isMissingRow = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2025";
const notFound = () => new NotFoundException("Projeto não encontrado.");

/**
 * As regras de mudar o projeto (renomear, visibilidade, arquivar) e de apagá-lo (ADR 0072), num lugar só: a rota da tela e as
 * ferramentas do MCP chamam estes métodos, com o `Principal` de quem pede.
 */
@Injectable()
export class ProjectAdminService {
  constructor(
    @Inject(AuthorizationService) private readonly authorization: AuthorizationService,
    @Inject(ActivityService) private readonly activity: ActivityService,
    @Inject(AgentWorkService) private readonly agentWork: AgentWorkService,
  ) {}

  /** Inexistente, de outra organização (RLS) ou privado sem papel: todos viram o mesmo 404. */
  async findVisible(tx: TenantClient, actor: Principal["actor"], id: string) {
    const project = await tx.project.findFirst({ where: { id }, include: withRelations });
    if (!project || !this.authorization.canView(actor, project)) throw notFound();
    return project;
  }

  async update(tx: TenantClient, principal: Principal, id: string, body: ProjectPatch) {
    const current = await this.findVisible(tx, principal.actor, id);
    this.authorization.manageProject(principal.actor, id);
    const archivedAt =
      body.archived === undefined ? undefined : body.archived ? (current.archivedAt ?? new Date()) : null;
    // Ordem das travas (ADR 0046): os tickets (marcadores) antes da linha do projeto, que é sempre a última.
    if (archivedAt && !current.archivedAt) await this.agentWork.endForArchivedProject(tx, principal, id);
    // Apagado por outra transação depois da leitura acima (o update esperou a trava e não achou mais a linha): 404, não 500.
    const project = await tx.project
      .update({
        where: { orgId_id: { orgId: current.orgId, id } },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
          ...(archivedAt !== undefined ? { archivedAt } : {}),
        },
        include: withRelations,
      })
      .catch((error: unknown) => {
        throw isMissingRow(error) ? notFound() : error;
      });
    await this.activity.record(tx, principal, {
      kind: "project.updated",
      subjectType: "project",
      subjectId: id,
      payload: body,
    });
    return project;
  }

  /**
   * Apaga o projeto e tudo o que é dele (ADR 0072, seção 3). Só arquivado (409 `project_not_archived`), só com a chave de
   * confirmação igual à do projeto (409 `confirm_key_mismatch`) e só para quem administra o projeto. Fica o registro em
   * `deleted_projects` (quem, quando, a chave e quantos tickets havia); os eventos do projeto e dos tickets saem junto (gatilho da
   * migration 0052). As recusas saem antes de travar qualquer linha (uma recusa não segura o projeto); depois, arquivado, chave e
   * contagem são relidos com as linhas travadas, na ordem da ADR 0046 (os tickets antes da linha do projeto): um desarquivar ao
   * mesmo tempo espera ou é esperado, nunca passa no meio.
   */
  async remove(tx: TenantClient, principal: Principal, id: string, confirmKey: string): Promise<{ key: string; ticketCount: number }> {
    const visible = await this.findVisible(tx, principal.actor, id);
    this.authorization.manageProject(principal.actor, id);
    refuseRemoval(visible.archivedAt, visible.key, confirmKey);
    const tickets = await tx.$queryRaw<{ id: string }[]>`select id from tickets where project_id = ${id}::uuid order by id for update`;
    const [row] = await tx.$queryRaw<{ key: string; archived_at: Date | null }[]>`select key, archived_at from projects where id = ${id}::uuid for update`;
    if (!row) throw notFound();
    refuseRemoval(row.archived_at, row.key, confirmKey);
    await tx.deletedProject.create({
      data: { orgId: visible.orgId, projectId: id, projectKey: row.key, ticketCount: tickets.length, deletedByPersonId: principal.person.id },
    });
    await tx.project.delete({ where: { orgId_id: { orgId: visible.orgId, id } } });
    return { key: row.key, ticketCount: tickets.length };
  }
}

/** Só se apaga projeto arquivado, e com a chave de confirmação exatamente igual à do projeto (sem tirar espaços nem mudar caixa). */
function refuseRemoval(archivedAt: Date | null, key: string, confirmKey: string): void {
  if (!archivedAt) throw new ConflictException({ code: "project_not_archived", message: "Arquive o projeto antes de apagá-lo." });
  if (confirmKey !== key) throw new ConflictException({ code: "confirm_key_mismatch", message: "A chave de confirmação não é a do projeto." });
}
