import { CONTRIBUTION_STATUSES, CONTRIBUTION_TEXT_MAX, DEPENDENCY_NEEDS, DUE_DATE_MAX, DUE_DATE_MIN, EARLY_START_REASON_MAX, IDEA_STAGES, IMPEDIMENT_REASON_MAX, isValidDueDate, mentionsPersonRaw, PRIORITY_MAX, PRIORITY_MIN, QUEUE_PLACES } from "@treepm/domain";
import { z } from "zod";
import { idSchema } from "../common/schemas.js";
import { labelSchema } from "./labels.schema.js";

export const MAX_IMPORT_ITEMS = 500;
export const MAX_IMPORT_DEPTH = 20;

export const ticketStatusSchema = z.enum(["todo", "in_progress", "in_review", "done", "cancelled"]);
/** Estágio de ideia (ADR 0042). */
export const ideaStageSchema = z.enum(IDEA_STAGES);
/** Tipo de "depende de" (ADR 0068, seção 3): `start` (para começar) ou `deliver` (para entregar). */
export const dependencyNeedSchema = z.enum(DEPENDENCY_NEEDS);
/** Lugar na fila (ADR 0068, seção 4). */
export const queuePlaceSchema = z.enum(QUEUE_PLACES);
/**
 * Nome de pessoa em formato de menção (nome + id) não vai ao provedor de IA nem às leituras do MCP (ADR 0058). Texto livre de ticket
 * (título, descrição) passa por esta conferência: o `ZodPipe` a devolve como 422 `person_mention_not_allowed`. É o ponto central;
 * a guarda de `person-mention-guard.test.ts` falha se um esquema de entrada ganhar um campo de texto livre fora dele.
 */
export const PERSON_MENTION_NOT_ALLOWED = "person_mention_not_allowed";
export const noPersonMention = { message: "person_mention_not_allowed", params: { code: PERSON_MENTION_NOT_ALLOWED } } as const;
/** O PostgreSQL não guarda o caractere nulo (`\u0000`) em texto: vira entrada inválida (400) nas duas portas, não erro 500 na gravação. */
const noNullChar = (text: string): boolean => !text.includes("\u0000");
export const ticketTitleSchema = z.string().trim().min(1).max(200).refine(noNullChar, "O texto não pode ter o caractere nulo.").refine((text) => !mentionsPersonRaw(text), noPersonMention);
/** Tamanho máximo da descrição de um ticket, em caracteres (ADR 0024). */
export const MAX_TICKET_DESCRIPTION = 20_000;
export const ticketDescriptionSchema = z.string().max(MAX_TICKET_DESCRIPTION).refine(noNullChar, "O texto não pode ter o caractere nulo.").refine((text) => !mentionsPersonRaw(text), noPersonMention);
/** Prioridade (ADR 0047): inteiro de -999 a 999; maior primeiro. */
export const ticketPrioritySchema = z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX);
/** Prazo (ADR 0064): data de calendário `AAAA-MM-DD`, que existe, de 2000-01-01 a 2100-12-31; sem hora e sem fuso. */
export const ticketDueDateSchema = z.string().refine(isValidDueDate, `Data AAAA-MM-DD que exista, de ${DUE_DATE_MIN} a ${DUE_DATE_MAX}.`);
const titleSchema = ticketTitleSchema;
const descriptionSchema = ticketDescriptionSchema;

export const createTicketSchema = z
  .object({
    title: titleSchema,
    description: descriptionSchema.optional(),
    parentId: idSchema.nullable().optional(),
    status: ticketStatusSchema.optional(),
    assigneeIds: z.array(idSchema).max(100).optional(),
    /** Cria a ideia no estágio `new` (ADR 0042); a situação de uma ideia é sempre `todo`. */
    idea: z.boolean().optional(),
    /** Prazo (ADR 0064); nulo ou ausente = sem prazo. */
    dueDate: ticketDueDateSchema.nullable().optional(),
  })
  .strict()
  .refine((value) => !value.idea || value.status === undefined || value.status === "todo", "Uma ideia nasce na situação todo.");

/** Mudar o estágio de uma ideia: só os três estágios abertos; descartar tem rota própria. */
export const ideaStageBodySchema = z.object({ stage: z.enum(["new", "refining", "ready"]) }).strict();

export const updateTicketSchema = z
  .object({
    title: titleSchema,
    description: descriptionSchema,
    status: ticketStatusSchema,
    parentId: idSchema.nullable(),
    priority: ticketPrioritySchema,
    /** Prazo (ADR 0064): a data, ou nulo para tirar. */
    dueDate: ticketDueDateSchema.nullable(),
  })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Informe ao menos um campo.");

export type ImportItem = {
  title: string;
  description?: string | undefined;
  status?: z.output<typeof ticketStatusSchema> | undefined;
  children?: ImportItem[] | undefined;
};

/** A profundidade máxima é estrutural: o nível 20 não aceita `children`, o que evita recursão sem limite. */
function itemSchema(depthLeft: number): z.ZodType<ImportItem> {
  const base = {
    title: titleSchema,
    description: descriptionSchema.optional(),
    status: ticketStatusSchema.optional(),
  };
  if (depthLeft <= 1) return z.object(base).strict();
  return z
    .object({ ...base, children: z.array(z.lazy(() => itemSchema(depthLeft - 1))).optional() })
    .strict();
}

function countItems(items: readonly ImportItem[]): number {
  let total = 0;
  const stack = [...items];
  for (let item = stack.pop(); item; item = stack.pop()) {
    total += 1;
    if (item.children) stack.push(...item.children);
  }
  return total;
}

export const importTicketsSchema = z
  .object({
    parentId: idSchema.nullable().optional(),
    items: z.array(itemSchema(MAX_IMPORT_DEPTH)).min(1),
  })
  .strict()
  .refine((value) => countItems(value.items) <= MAX_IMPORT_ITEMS, "Máximo de 500 itens.");

const progressSchema = z.object({ done: z.number(), total: z.number(), excluded: z.number(), ideas: z.number() });

/** `null`: ticket comum; raiz de ideia com o estágio; ou ticket dentro de uma ideia, com a raiz (ADR 0042). */
export const ticketIdeaSchema = z
  .union([
    z.object({ root: z.literal(true), stage: ideaStageSchema }),
    z.object({ root: z.literal(false), rootId: z.string(), rootKey: z.string() }),
  ])
  .nullable();

/** Marcador de trabalho pela IA (ADR 0043): `null` quando não vale (nunca existiu, foi encerrado ou venceu). */
export const agentWorkSchema = z.object({ since: z.string(), until: z.string(), note: z.string() }).nullable();
/** No detalhe, o marcador diz também quem o ligou (a pessoa do token). */
export const agentWorkDetailSchema = z
  .object({ since: z.string(), until: z.string(), note: z.string(), by: z.object({ id: z.string(), displayName: z.string(), avatarUrl: z.string().nullable() }) })
  .nullable();
export type AgentWork = NonNullable<z.output<typeof agentWorkSchema>>;

export const ticketSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  number: z.number(),
  /** Da série local (ADR 0074): a chave é `ABC-L3`. Quem identifica ticket usa `key`. */
  local: z.boolean(),
  key: z.string(),
  parentId: z.string().nullable(),
  title: z.string(),
  descriptionExcerpt: z.string(),
  status: ticketStatusSchema,
  progress: progressSchema.nullable(),
  assigneeIds: z.array(z.string()),
  idea: ticketIdeaSchema,
  agentWork: agentWorkSchema,
  /** Prioridade PRÓPRIA (ADR 0047); a que vale, com a herança, está no detalhe e é calculada pelo domínio na lista. */
  priority: ticketPrioritySchema,
  /** Prazo (ADR 0064), `AAAA-MM-DD`, ou nulo. "Atrasado" não vem da API: depende do dia de quem olha (o navegador decide). */
  dueDate: z.string().nullable(),
  /** Bloqueado (ADR 0068, seção 5): ticket aberto com impedimento marcado; a fila "próximos para trabalhar" (ADR 0047) não o inclui. */
  blocked: z.boolean(),
  /** Lugar na fila (ADR 0068, seção 4; ADR 0073): livre, adiantável, próximo ou esperando; nulo para ticket finalizado, com filhos ou ideia. */
  place: queuePlaceSchema.nullable(),
  /** A marca de adiantável veio pelo MCP (ADR 0073): verdadeiro só com o lugar `early`; o card mostra ✦. */
  earlyStartViaMcp: z.boolean(),
  /** Etiquetas do ticket (ADR 0065), em ordem de nome (chave) e id; `[]` sem etiqueta. Lidas numa consulta só para a leitura inteira. */
  labels: z.array(labelSchema),
});

/** Uma ideia da lista de ideias do projeto (ADR 0042): a raiz, o caminho (títulos dos ancestrais, do topo para baixo) e a criação. */
export const ideaListItemSchema = z.object({
  id: z.string(),
  number: z.number(),
  local: z.boolean(),
  key: z.string(),
  title: z.string(),
  stage: ideaStageSchema,
  path: z.array(z.string()),
  createdAt: z.string(),
});
export type IdeaListItem = z.output<typeof ideaListItemSchema>;
export type TicketIdea = z.output<typeof ticketIdeaSchema>;

/** Ticket que menciona outro na descrição (ADR 0037), para a seção "Mencionado em". */
/** `dueDate`: o prazo (ADR 0064), como nos outros resumos de ticket. */
export const mentionedBySchema = z.object({ id: z.string(), key: z.string(), title: z.string(), status: ticketStatusSchema, dueDate: z.string().nullable() });

/** Uma ligação "relacionado a"; `fromLinear`: trazida pela sincronização com o Linear (ADR 0061, fatia 3). */
export const relatedLinkSchema = mentionedBySchema.extend({ fromLinear: z.boolean() });
/** Ticket do outro lado de uma ligação "depende de" (ADR 0037), com o tipo da dependência (ADR 0068). */
export const dependencyLinkSchema = relatedLinkSchema.extend({ need: dependencyNeedSchema });

/** Sem `need`, a dependência é "para começar" (ADR 0068); pedir um par que já existe com outro tipo troca o tipo. */
export const addDependencySchema = z.object({ ticketId: idSchema, need: dependencyNeedSchema.default("start") });

/**
 * O motivo do impedimento (ADR 0068, seção 5): texto escrito pela pessoa, aparado, de 1 a 1000 caracteres. Não vai ao provedor de IA
 * (até a autorização do `TREEPM-580`) e passa pela mesma guarda de menção a pessoa do título e da descrição.
 */
export const impedimentReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(IMPEDIMENT_REASON_MAX)
  .refine(noNullChar, "O texto não pode ter o caractere nulo.")
  .refine((text) => !mentionsPersonRaw(text), noPersonMention);
export const markImpedimentSchema = z.object({ reason: impedimentReasonSchema }).strict();

/** O impedimento como o detalhe o mostra: o motivo, quem marcou e quando. Nulo quando o ticket não está bloqueado. */
export const impedimentSchema = z
  .object({ reason: z.string(), by: z.object({ id: z.string(), displayName: z.string(), avatarUrl: z.string().nullable() }), at: z.string() })
  .nullable();
export type ImpedimentView = z.output<typeof impedimentSchema>;

/**
 * O motivo da marca de adiantável (ADR 0073): aparado, até 1000 caracteres, com a mesma guarda de menção a pessoa do impedimento. Para
 * a pessoa é opcional (vazio ou nulo = sem motivo); pelo MCP é obrigatório (`earlyStartReasonSchema`).
 */
export const earlyStartReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(EARLY_START_REASON_MAX)
  .refine(noNullChar, "O texto não pode ter o caractere nulo.")
  .refine((text) => !mentionsPersonRaw(text), noPersonMention);
export const markEarlyStartSchema = z
  .object({
    reason: z
      .string()
      .nullish()
      .transform((text) => (text == null || text.trim() === "" ? null : text))
      .pipe(earlyStartReasonSchema.nullable()),
  })
  .strict();

const earlyStartPersonSchema = z.object({ id: z.string(), displayName: z.string(), avatarUrl: z.string().nullable() });
/**
 * A marca de adiantável como o detalhe a mostra (ADR 0073): quem marcou, quando, se veio pelo MCP e o motivo (nulo quando não há). Nula
 * quando o lugar na fila não é `early` (sem marca, ou a marca que sobrou num ticket que já ficou livre).
 */
export const earlyStartSchema = z.object({ by: earlyStartPersonSchema, at: z.string(), viaMcp: z.boolean(), reason: z.string().nullable() }).nullable();
export type EarlyStartView = z.output<typeof earlyStartSchema>;
/** O veto (ADR 0073, seção 3): uma pessoa tirou a marca, e a IA não marca de novo; nulo sem veto. */
export const earlyStartVetoSchema = z.object({ by: earlyStartPersonSchema, at: z.string() }).nullable();
export type EarlyStartVetoView = z.output<typeof earlyStartVetoSchema>;

/** A prioridade que vale (ADR 0047) e o ticket de onde veio: ele mesmo quando a própria não é 0; `from` é nulo quando a cadeia toda é 0. */
export const effectivePrioritySchema = z.object({ value: ticketPrioritySchema, from: z.object({ id: z.string(), key: z.string() }).nullable() });
export type EffectivePriorityView = z.output<typeof effectivePrioritySchema>;

/** De onde o ticket veio (ADR 0060): só o que a tela mostra em "Ver no Linear · ENG-123"; nunca retratos nem ids do provedor. */
export const externalSourceSchema = z.object({
  provider: z.literal("linear"),
  key: z.string().nullable(),
  url: z.string().nullable(),
  missingSince: z.string().nullable(),
  /** As datas do Linear (ADR 0061); nulas quando não há. */
  createdAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  canceledAt: z.string().nullable(),
  /** Quem criou no Linear: a pessoa do TreePM que casou OU o nome de exibição do Linear, nunca os dois; nulo sem criador. Nada do id do Linear nem e-mail. */
  creator: z.union([z.object({ personId: z.string() }).strict(), z.object({ name: z.string() }).strict()]).nullable(),
});
export type ExternalSourceView = z.output<typeof externalSourceSchema>;

export const ticketDetailSchema = ticketSummarySchema.extend({
  externalSource: externalSourceSchema.nullable(),
  agentWork: agentWorkDetailSchema,
  effectivePriority: effectivePrioritySchema,
  description: z.string(),
  mentionedBy: z.array(mentionedBySchema),
  /** Tickets de que este depende, em ordem de número. */
  dependsOn: z.array(dependencyLinkSchema),
  /** Tickets que dependem deste, em ordem de número. */
  blocks: z.array(dependencyLinkSchema),
  /** "Relacionado a" (só vem do Linear), nos dois tickets, em ordem de número. */
  related: z.array(relatedLinkSchema),
  /** O impedimento marcado (ADR 0068, seção 5); nulo quando o ticket não está bloqueado. */
  impediment: impedimentSchema,
  /** A marca de adiantável (ADR 0073); nula quando o lugar na fila não é `early`. */
  earlyStart: earlyStartSchema,
  /** O veto da marca de adiantável (ADR 0073, seção 3); nulo sem veto. */
  earlyStartVeto: earlyStartVetoSchema,
  createdByPersonId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type TicketSummary = z.output<typeof ticketSummarySchema>;
export type TicketDetail = z.output<typeof ticketDetailSchema>;

export const contributionStatusSchema = z.enum(CONTRIBUTION_STATUSES);

const contributionPersonSchema = z.object({ id: z.string(), displayName: z.string(), avatarUrl: z.string().nullable() });

/** Contribuição de uma área no ticket (ADR 0041), como a API a devolve. */
export const contributionSchema = z.object({
  id: z.string(),
  area: z.object({ id: z.string(), name: z.string() }),
  text: z.string(),
  status: contributionStatusSchema,
  people: z.array(contributionPersonSchema),
  /** Comentários vivos desta contribuição (ADR 0041, fatia 2). */
  commentCount: z.number().int().nonnegative(),
});

export const createContributionSchema = z.object({ areaId: idSchema }).strict();

/** Muda o que veio; o texto vai como está (de 0 a 20.000 caracteres), sem aparar. */
export const updateContributionSchema = z
  .object({ text: z.string().max(CONTRIBUTION_TEXT_MAX), status: contributionStatusSchema })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Informe ao menos um campo.");

/** O ticket como a página o lê (`GET tickets/:id` e as alterações dele): o detalhe mais as contribuições (ADR 0041). */
export const ticketPageSchema = ticketDetailSchema.extend({
  contributions: z.array(contributionSchema),
  /** Para quem lê: pode mexer nas contribuições (falso em projeto arquivado). */
  canEditContributions: z.boolean(),
  /** Para quem lê: pode aceitar e descartar esta ideia (gestor, em raiz de ideia, projeto não arquivado; ADR 0042). */
  canTriageIdea: z.boolean(),
  /** Para quem lê: pode encerrar o marcador de trabalho pela IA (pode editar o ticket, projeto não arquivado, marcador vale; ADR 0043). */
  canEndAgentWork: z.boolean(),
});

export type Contribution = z.output<typeof contributionSchema>;
export type TicketPage = z.output<typeof ticketPageSchema>;
