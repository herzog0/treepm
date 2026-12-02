import { z } from "zod";
import { labelColorSchema } from "../tickets/labels.schema.js";
import { dependencyNeedSchema, ideaStageSchema, queuePlaceSchema, ticketStatusSchema } from "../tickets/tickets.schema.js";

/**
 * Saídas da camada de consulta do projeto (ADR 0037). Nenhum esquema tem responsável, autor, nome, e-mail ou data:
 * a camada não devolve dado de pessoa, e `strictObject` faz um campo a mais falhar em vez de passar.
 */

/** `null`: ticket comum; `root`: raiz de uma ideia, com o estágio; `inside`: parte de uma ideia, com o número da raiz (ADR 0042, 0043). */
export const queryIdeaSchema = z
  .union([z.strictObject({ kind: z.literal("root"), stage: ideaStageSchema }), z.strictObject({ kind: z.literal("inside"), rootNumber: z.number().int(), rootLocal: z.boolean() })])
  .nullable();
export type QueryIdea = z.infer<typeof queryIdeaSchema>;
/**
 * Marcador de trabalho pela IA que vale agora (ADR 0043): só o fim. Sem a nota (texto livre escrito pelo agente de outra pessoa:
 * canal de injeção para quem lê), sem o início e sem a pessoa. A nota fica na tela e na resposta de quem a escreveu.
 */
export const queryAgentWorkSchema = z.strictObject({ until: z.string() }).nullable();

export const querySummarySchema = z.strictObject({
  id: z.string(),
  key: z.string(),
  number: z.number().int(),
  /** Da série local (ADR 0074). */
  local: z.boolean(),
  title: z.string(),
  descriptionExcerpt: z.string(),
  status: ticketStatusSchema,
  parentId: z.string().nullable(),
  idea: queryIdeaSchema,
  agentWork: queryAgentWorkSchema,
  /** Prioridade própria (ADR 0047) e a que vale, com a herança do ancestral mais próximo diferente de 0. */
  priority: z.number().int(),
  effectivePriority: z.number().int(),
  /** Prazo (ADR 0064), `AAAA-MM-DD` ou nulo. NÃO vai ao provedor de IA: o assistente só repassa os campos de `brief` (ask-executor). */
  dueDate: z.string().nullable(),
  /**
   * Etiquetas (ADR 0065), em ordem de nome (chave) e id; `[]` sem etiqueta. O nome é texto livre (pode ter vindo do Linear): NÃO vai ao
   * provedor de IA (o assistente só repassa os campos de `brief`) e o MCP escolhe campo a campo (nada de espalhar este resumo).
   */
  labels: z.array(z.strictObject({ id: z.string(), name: z.string(), color: labelColorSchema })),
  /**
   * A marca de adiantável (ADR 0073), só como fato: `mcp` ou `person` (quem marcou: um agente pelo MCP ou uma pessoa) quando o ticket é
   * adiantável agora (lugar `early`); nulo nos outros. O motivo não sai por aqui.
   */
  earlyStart: z.enum(["mcp", "person"]).nullable(),
  /** Lugar na fila (ADR 0068, seção 4; ADR 0073); nulo para finalizado, ticket com filhos ou ideia. */
  place: queuePlaceSchema.nullable(),
  /** Uma pessoa tirou a marca de adiantável (ADR 0073, seção 3): a IA não marca de novo. */
  earlyStartVetoed: z.boolean(),
});
export type QueryTicketSummary = z.infer<typeof querySummarySchema>;

export const queryProgressSchema = z.strictObject({ done: z.number().int(), total: z.number().int(), excluded: z.number().int(), ideas: z.number().int() });

/** Lista com teto: `truncated` diz que havia mais do que coube. */
export const queryListSchema = z.strictObject({ tickets: z.array(querySummarySchema), truncated: z.boolean() });
export type QueryTicketList = z.infer<typeof queryListSchema>;

const directionsSchema = z.strictObject({ outgoing: queryListSchema, incoming: queryListSchema });
/** Uma dependência (ADR 0068): o resumo do outro ticket e o tipo (`start`: para começar; `deliver`: para entregar). */
export const queryDependencyListSchema = z.strictObject({ tickets: z.array(querySummarySchema.extend({ need: dependencyNeedSchema })), truncated: z.boolean() });
export type QueryDependencyList = z.infer<typeof queryDependencyListSchema>;
const dependencyDirectionsSchema = z.strictObject({ outgoing: queryDependencyListSchema, incoming: queryDependencyListSchema });

export const queryTicketSchema = querySummarySchema.extend({
  description: z.string(),
  /**
   * Bloqueado (ADR 0068, seção 5): aberto e com impedimento marcado. Só o fato: o motivo é texto novo da pessoa e não sai por aqui
   * (esta leitura serve ao MCP e ao assistente; ele fica fora do que vai à IA até o `TREEPM-580`).
   */
  blocked: z.boolean(),
  /** O pai direto, igual ao último item de `path`; `null` no topo. */
  parent: querySummarySchema.nullable(),
  /** Do topo até o pai, sem o próprio ticket. Vazio no topo. */
  path: z.array(querySummarySchema),
  children: queryListSchema,
  relations: z.strictObject({
    /** `outgoing`: este ticket menciona; `incoming`: é mencionado por. */
    mentions: directionsSchema,
    /** `outgoing`: este ticket depende de; `incoming`: dependem deste. Cada um com o tipo da dependência. */
    dependsOn: dependencyDirectionsSchema,
    /** "Relacionado a" (ADR 0061): simétrica, só vem do Linear; os dois sentidos numa lista só. */
    related: queryListSchema,
  }),
});
export type QueryTicket = z.infer<typeof queryTicketSchema>;

export const queryTicketPageSchema = queryListSchema.extend({
  /** Número (e série) do último ticket da página, para pedir a seguinte (`after`); `null` quando não há mais. */
  after: z.strictObject({ number: z.number().int(), local: z.boolean() }).nullable(),
});
export type QueryTicketPage = z.infer<typeof queryTicketPageSchema>;

export const queryOverviewSchema = z.strictObject({
  projectKey: z.string(),
  /** Só o que é trabalho: as ideias (raízes e o que está dentro) ficam fora (ADR 0043). */
  total: z.number().int(),
  byStatus: z.strictObject({
    todo: z.number().int(),
    in_progress: z.number().int(),
    in_review: z.number().int(),
    done: z.number().int(),
    cancelled: z.number().int(),
  }),
  /** Quantas raízes de ideia há em cada estágio. */
  ideas: z.strictObject({ new: z.number().int(), refining: z.number().int(), ready: z.number().int(), discarded: z.number().int() }),
  top: z.strictObject({
    tickets: z.array(querySummarySchema.extend({ progress: queryProgressSchema.nullable() })),
    truncated: z.boolean(),
  }),
});
export type QueryOverview = z.infer<typeof queryOverviewSchema>;
