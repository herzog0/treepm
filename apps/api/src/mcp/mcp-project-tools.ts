import { HttpException } from "@nestjs/common";
import type { TenantClient } from "@treepm/db";
import { z } from "zod";
import type { Principal } from "../access/principal.js";
import { nameSchema, visibilitySchema } from "../common/schemas.js";
import type { ProjectAdminService } from "../projects/project-admin.service.js";
import { WRITE_LIMIT_PER_PERSON_PER_MINUTE } from "./mcp-limits.js";
import { ToolInputError } from "./mcp-tools.js";
import type { RunInTenant, ToolContext } from "./mcp-tools.js";
import type { WriteTools } from "./mcp-write-tools.js";

/**
 * O projeto pelo MCP (ADR 0072). `get_project` existe para todo token; as quatro de administrar só para token de escrita com o
 * alcance "administrar o projeto" e a chave de escrita da organização ligada. Não reescrevem regra: chamam o `ProjectAdminService`,
 * o mesmo da rota da tela, como a pessoa do token, com a participação conferida agora (o caminho comum das escritas).
 */
export const PROJECT_ADMIN_TOOL_NAMES = ["update_project", "archive_project", "unarchive_project", "delete_project"] as const;

export const updateProjectInput = z.strictObject({
  name: nameSchema.optional().describe("Optional new project name, 1 to 120 characters."),
  visibility: visibilitySchema.optional().describe("Optional new visibility: organization (everyone in the organization can see it) or private (only people with a role in the project)."),
});
export const deleteProjectInput = z.strictObject({
  confirmKey: z.string().max(32, "confirmKey is too long.").describe("The project key, typed again exactly (for example PROJ), to confirm the deletion."),
});

export const projectOutput = z.strictObject({
  key: z.string(),
  name: z.string(),
  visibility: visibilitySchema,
  archived: z.boolean(),
  /** Dias de calendário (UTC), sem hora: o MCP não devolve horários de registro (a varredura de `mcp-tools.test.ts`). */
  archivedOn: z.string().nullable(),
  createdOn: z.string(),
  ticketCount: z.number().int(),
});
export const deleteProjectOutput = z.strictObject({ deleted: z.literal(true), key: z.string(), ticketCount: z.number().int() });

const NOTE = "This tool changes data on behalf of the person who owns the token, with the same rules as the TreePM screen.";
const ADMIN_NOTE = `It only exists for a token with the "manage the project" scope, and the person who owns the token must be able to manage the project (organization admin or project manager). Counts toward the limit of ${WRITE_LIMIT_PER_PERSON_PER_MINUTE} changes per minute. ${NOTE}`;

export const PROJECT_READ_TOOL_DEFINITIONS = {
  get_project: {
    title: "Get the project",
    description: "Read the project this server serves: its key, name, visibility (organization or private), whether it is archived (and since which day, YYYY-MM-DD), the day it was created (YYYY-MM-DD) and how many tickets it has (ideas included). An archived project is read-only: its tickets cannot be changed. Works on archived projects.",
    inputSchema: z.strictObject({}),
    outputSchema: projectOutput,
  },
} as const;

export const PROJECT_ADMIN_TOOL_DEFINITIONS = {
  update_project: {
    title: "Rename the project or change its visibility",
    description: `Change the name, the visibility or both of the project (at least one). The key never changes. Works on archived projects. Returns the project as get_project does. ${ADMIN_NOTE}`,
    inputSchema: updateProjectInput,
    outputSchema: projectOutput,
  },
  archive_project: {
    title: "Archive the project",
    description: `Archive the project. An archived project stays readable, but its tickets can no longer be changed (the other write tools refuse, as the screen does) and the "an agent is working on this" marks end. Archiving an archived project changes nothing. Returns the project as get_project does. ${ADMIN_NOTE}`,
    inputSchema: z.strictObject({}),
    outputSchema: projectOutput,
  },
  unarchive_project: {
    title: "Unarchive the project",
    description: `Make an archived project active again, so its tickets can be changed. Unarchiving an active project changes nothing. Returns the project as get_project does. ${ADMIN_NOTE}`,
    inputSchema: z.strictObject({}),
    outputSchema: projectOutput,
  },
  delete_project: {
    title: "Delete the project and everything in it",
    description: `PERMANENTLY delete the project with all its tickets, comments, conversations, dependencies, labels, imports and access tokens, including the token you are using: after this call it stops working. There is no copy and no undo. Only an archived project can be deleted (archive it first with archive_project), and confirmKey must be exactly the project key. Only a record stays in the organization: who deleted it, when, the key and how many tickets it had. The key becomes free for a new project. ${ADMIN_NOTE}`,
    inputSchema: deleteProjectInput,
    outputSchema: deleteProjectOutput,
  },
} as const;

/** As recusas do serviço de projeto (exceção do Nest, em português) como frase curta em inglês. */
function projectRefusal(error: unknown, key: string): never {
  if (error instanceof HttpException) {
    const status = error.getStatus();
    const payload = error.getResponse();
    const code = typeof payload === "object" ? (payload as { code?: unknown }).code : undefined;
    if (status === 403) throw new ToolInputError("You do not have permission to manage this project. Nothing was changed.");
    if (status === 404) throw new ToolInputError("Project not found.");
    if (code === "project_not_archived") throw new ToolInputError("This project is active. Archive it first with archive_project, then delete it. Nothing was deleted.");
    if (code === "confirm_key_mismatch") throw new ToolInputError(`confirmKey must be exactly the project key, ${key}. Nothing was deleted.`);
    if (code === "project_key_taken") throw new ToolInputError("Another project already uses that key.");
  }
  throw error;
}

/** O dia de calendário em UTC (YYYY-MM-DD). */
const day = (value: Date): string => value.toISOString().slice(0, 10);

type ProjectRow = { key: string; name: string; visibility: "organization" | "private"; archivedAt: Date | null; createdAt: Date };

export class ProjectAdminTools {
  constructor(
    private readonly run: RunInTenant,
    private readonly projects: ProjectAdminService,
    private readonly context: ToolContext,
    /** Só com o alcance de administrar: o caminho comum das escritas (conferência fresca, pessoa ativa, papéis relidos, origem `mcp`). */
    private readonly writer?: WriteTools,
  ) {}

  async getProject(): Promise<z.infer<typeof projectOutput>> {
    return this.run(this.context.principal, (tx) => this.read(tx, this.context.principal));
  }

  async updateProject(input: z.infer<typeof updateProjectInput>): Promise<z.infer<typeof projectOutput>> {
    if (input.name === undefined && input.visibility === undefined) throw new ToolInputError("Provide a name, a visibility or both.");
    return this.admin((tx, principal) => this.projects.update(tx, principal, this.context.project.id, input));
  }

  async archiveProject(): Promise<z.infer<typeof projectOutput>> {
    return this.admin((tx, principal) => this.projects.update(tx, principal, this.context.project.id, { archived: true }));
  }

  async unarchiveProject(): Promise<z.infer<typeof projectOutput>> {
    return this.admin((tx, principal) => this.projects.update(tx, principal, this.context.project.id, { archived: false }));
  }

  async deleteProject(input: z.infer<typeof deleteProjectInput>): Promise<z.infer<typeof deleteProjectOutput>> {
    const writer = this.requireWriter();
    try {
      const done = await writer.writeAs((tx, principal) => this.projects.remove(tx, principal, this.context.project.id, input.confirmKey.trim()));
      return { deleted: true, key: done.key, ticketCount: done.ticketCount };
    } catch (error) {
      return projectRefusal(error, this.context.project.key);
    }
  }

  /** Muda o projeto e devolve como `get_project`, relido na mesma transação. */
  private async admin(change: (tx: TenantClient, principal: Principal) => Promise<unknown>): Promise<z.infer<typeof projectOutput>> {
    const writer = this.requireWriter();
    try {
      return await writer.writeAs(async (tx, principal) => {
        await change(tx, principal);
        return this.read(tx, principal);
      });
    } catch (error) {
      return projectRefusal(error, this.context.project.key);
    }
  }

  private requireWriter(): WriteTools {
    if (!this.writer) throw new ToolInputError("This token cannot manage the project.");
    return this.writer;
  }

  private async read(tx: TenantClient, principal: Principal): Promise<z.infer<typeof projectOutput>> {
    const project: ProjectRow = await this.projects.findVisible(tx, principal.actor, this.context.project.id).catch((error: unknown) => projectRefusal(error, this.context.project.key));
    const ticketCount = await tx.ticket.count({ where: { projectId: this.context.project.id } });
    return {
      key: project.key,
      name: project.name,
      visibility: project.visibility,
      archived: project.archivedAt !== null,
      archivedOn: project.archivedAt ? day(project.archivedAt) : null,
      createdOn: day(project.createdAt),
      ticketCount,
    };
  }
}
