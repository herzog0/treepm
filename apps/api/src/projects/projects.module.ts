import { Module } from "@nestjs/common";
import { AccessModule } from "../access/access.module.js";
import { ActivityService } from "../activity/activity.service.js";
import { TicketsModule } from "../tickets/tickets.module.js";
import { ProjectAdminService } from "./project-admin.service.js";

/** As regras de mudar e apagar o projeto (ADR 0072), para a rota da tela e para o MCP. */
@Module({
  imports: [AccessModule, TicketsModule],
  providers: [ActivityService, ProjectAdminService],
  exports: [ProjectAdminService],
})
export class ProjectsModule {}
