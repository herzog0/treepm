import { AI_CONSENT_VERSION, LABELS_PER_PROJECT, LABELS_PER_TICKET, cleanLabelName, defaultLabelColor, deriveParentStatuses, labelNameKey } from "@treepm/domain";
import { vi } from "vitest";
import { createFakeChat } from "./chatFakes.js";
import type { FakeChat } from "./chatFakes.js";
import type { CategorizeView, Label, ProjectLabel, ToCheckItem } from "../api/client.js";
import type { AccessToken, ActivityPage, AiConsent, AiConsentKind, ApiClient, ApiResult, Area, OrganizationAccessToken, CodeLink, CodeRefresh, ConversationDetail, ConversationDraftChild, GithubInstallation, GroupSummary, LinearConnection, LinearRun, LinearTeam, ProjectLinear, GithubRepository, Me, Person, PlacementOutcome, Project, ProjectRepository, Team, TicketCode, TicketDetail, IdeaStage, TicketListUpdate, TicketSummary } from "../api/client.js";

export const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
export { createFakeChat };
export type { FakeChat };
export const failed = (kind: "unavailable" | "forbidden" | "unauthenticated" | "not_found" | "conflict" | "invalid" | "server_error", code?: string, keys?: string[]): ApiResult<never> => ({
  ok: false,
  error: { kind, ...(code === undefined ? {} : { code }), ...(keys === undefined ? {} : { keys }) },
});

/** `assistant`: o servidor tem a IA configurada; `consent` (padrão: aceito): a organização aceitou o uso (ADR 0039). */
export function makeMe(overrides: { clerk?: "admin" | "member"; orgId?: string; orgName?: string; assistant?: boolean; consent?: boolean; github?: boolean; mcp?: boolean; mcpWrite?: boolean; mcpPeople?: boolean; personId?: string; displayName?: string; actingAs?: string } = {}): Me {
  const consent = overrides.consent ?? true;
  return {
    ...(overrides.mcp === undefined ? {} : { mcp: { enabled: overrides.mcp, ...(overrides.mcpWrite === undefined ? {} : { writeEnabled: overrides.mcpWrite }), ...(overrides.mcpPeople === undefined ? {} : { peopleEnabled: overrides.mcpPeople }) } }),
    ...(overrides.assistant === undefined ? {} : { assistant: { enabled: overrides.assistant && consent, configured: overrides.assistant, consent } }),
    ...(overrides.actingAs === undefined ? {} : { actingAs: { realDisplayName: overrides.actingAs } }),
    ...(overrides.github === undefined ? {} : { github: { enabled: overrides.github } }),
    person: { id: overrides.personId ?? "person-1", displayName: overrides.displayName ?? "Ana", email: "ana@example.com", avatarUrl: null },
    organization: { orgId: overrides.orgId ?? "org-1", name: overrides.orgName ?? "Equipe Alfa", slug: "alfa" },
    roles: { clerk: overrides.clerk ?? "admin", teams: [], projects: [] },
  };
}

export function makePerson(id: string, displayName: string, extra: Partial<Person> = {}): Person {
  return { id, displayName, email: `${id}@example.com`, avatarUrl: null, clerkRole: "member", active: true, ...extra };
}

export function makeProject(id: string, key: string, name: string, extra: Partial<Project> = {}): Project {
  return { id, key, name, visibility: "organization", archivedAt: null, members: [], teamIds: [], ...extra };
}

/**
 * Resumo de ticket de teste. `place` (ADR 0068) segue a situação quando não é dito: aberto é "livre", finalizado é nulo. Pai e ideia
 * não têm lugar: quem monta uma árvore literal diz `place: null`; `makeTreeClient` recalcula a cada leitura, junto da situação que ele
 * mesmo deriva dos filhos.
 */
export function makeTicket(id: string, projectId: string, number: number, title: string, extra: Partial<TicketSummary> = {}): TicketSummary {
  const key = extra.key ?? `${projectId.toUpperCase()}-${number}`;
  const status = extra.status ?? "todo";
  // O servidor só dá lugar na fila a ticket aberto e sem filhos (ADR 0068): aqui, quem traz progresso é pai.
  const place = status === "done" || status === "cancelled" || (extra.progress ?? null) !== null ? null : "free";
  return { id, projectId, number, local: false, key, parentId: null, title, status: "todo", progress: null, assigneeIds: [], descriptionExcerpt: "", priority: 0, blocked: false, place, dueDate: null, labels: [], ...extra };
}

/** Conversa de criação com a IA (ADR 0029): uma troca de mensagens e, por padrão, um rascunho. */
type DraftExtra = { title: string; description: string; children?: ConversationDraftChild[]; idea?: boolean };
export function makeConversation(id: string, projectId: string, extra: Omit<Partial<ConversationDetail>, "draft"> & { draft?: DraftExtra | null } = {}): ConversationDetail {
  const { draft = { title: "Corrigir o login", description: "O login falha no Safari." }, ...rest } = extra;
  return {
    id,
    projectId,
    status: "open",
    draft: draft === null ? null : { ...draft, children: draft.children ?? [], idea: draft.idea ?? false },
    ready: true,
    createdTicketId: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    messages: [
      { id: `${id}-m1`, author: "person", body: "O login quebra no Safari", model: null, createdAt: "2026-11-20T10:00:00.000Z" },
      { id: `${id}-m2`, author: "assistant", body: "Entendi. Isso acontece em todas as versões?", model: "claude-opus-5-5", createdAt: "2026-11-20T10:00:05.000Z" },
    ],
    ...rest,
  };
}

export function makePlacement(extra: Partial<PlacementOutcome> = {}): PlacementOutcome {
  return { question: null, destinationConfirmed: true, destination: { parentId: null, path: [] }, alternatives: [], discarded: [], uncertain: false, stoppedEarly: null, scope: null, groupProposal: null, groupProposalSkipped: null, related: [], duplicate: null, ...extra };
}

interface FakeData {
  me?: Me;
  projects?: Project[];
  areas?: Area[];
  teams?: Team[];
  people?: Person[];
  /** Tickets por ID de projeto, na ordem da listagem. */
  tickets?: Record<string, TicketSummary[]>;
  /** Liga as rotas do GitHub (ADR 0032) com as regras do contrato; sem isso elas lançam, como o resto. */
  github?: FakeGithub;
  /** Liga as rotas do Linear (ADR 0060) com as regras do contrato; sem isso, a ligação lida diz `configured: false` e as outras rotas lançam. */
  linear?: FakeLinear;
  /** Liga as rotas de "O que entra aqui" (ADR 0033) com as regras do contrato; sem isso elas lançam, como o resto. */
  summaries?: FakeSummaries;
  /** Liga as rotas de tokens de acesso por MCP (ADR 0038) com as regras do contrato; sem isso elas lançam, como o resto. */
  mcp?: FakeMcp;
  /** Liga as rotas do aceite da organização para a IA (ADR 0039) com as regras do contrato; sem isso elas lançam, como o resto. */
  aiConsent?: FakeAiConsent;
  /** Quem lê pode encerrar o marcador de trabalho pela IA (`canEndAgentWork` do detalhe; padrão: sim). Só o cliente em árvore usa. */
  canEndAgentWork?: boolean;
  /** A pessoa do token que ligou o marcador, no detalhe; padrão: Ana. */
  agentWorkBy?: { id: string; displayName: string; avatarUrl: string | null };
  /** Quem lê pode aceitar e descartar ideias (`canTriageIdea` do detalhe; padrão: sim). Só o cliente em árvore usa. */
  canTriageIdea?: boolean;
  /** Quando cada ideia foi registrada (`createdAt` da lista de ideias), por ID do ticket; padrão: 2026-11-20. Só o cliente em árvore usa. */
  ideaCreatedAt?: Record<string, string>;
  /** Conversas de criação com a IA, por ID, para `createTicketFromConversation` do cliente em árvore; sem entrada, o rascunho é o padrão. */
  conversations?: Record<string, ConversationDetail>;
  /** Liga as conversas em níveis (ADR 0055) com as regras do contrato; sem isso, `listConversationTree` devolve a árvore vazia e as outras rotas lançam. */
  chat?: FakeChat;
  /** Quem lê o chat (padrão: a pessoa de `me` do chat falso). */
  chatAs?: string;
  /** Etiquetas de cada projeto, por ID do projeto (ADR 0065); `ticketCount` é recalculado a cada leitura. As do ticket vêm em `TicketSummary.labels`. */
  labels?: Record<string, Label[]>;
  /**
   * Roteiro das escritas de etiqueta (criar, renomear/cor, apagar, pôr/tirar no ticket), consumido um passo por chamada; esgotado,
   * as chamadas seguem as regras da API. O teste guarda a referência e acrescenta passos: `{ hold }` segura a resposta até a promessa
   * resolver (gravação em voo), `{ error }` devolve o erro (`[tipo, código]`, como `["conflict", "label_limit_ticket"]`).
   */
  labelScript?: FakeLabelStep[];
}

export type FakeLabelStep = "ok" | { hold: Promise<void> } | { error: [Parameters<typeof failed>[0], string?] };

export interface FakeAiConsent {
  /** Estado inicial; padrão: nada aceito, versão atual a constante `AI_CONSENT_VERSION`, GitHub desligado. */
  state?: Partial<AiConsent>;
  /** Faz aceitar/retirar falharem com este tipo e código de erro. */
  changeError?: [Parameters<typeof failed>[0], string?];
}

const NO_CONSENT = { inForce: false, version: null, acceptedBy: null, acceptedAt: null, outdated: false } as const;

/** As rotas do aceite (ADR 0039), em memória: só administrador muda; `code_reading` exige o assistente e o GitHub; retirar o assistente leva a leitura de código. */
function aiConsentMethods(data: FakeData): Partial<ApiClient> {
  const config = data.aiConsent!;
  const me = data.me ?? makeMe();
  const isAdmin = me.roles.clerk === "admin";
  let state: AiConsent = {
    currentVersion: AI_CONSENT_VERSION,
    assistant: { ...NO_CONSENT },
    codeReading: { ...NO_CONSENT, githubConnected: false, offerable: false },
    ...config.state,
  };
  const refresh = () => {
    state = { ...state, codeReading: { ...state.codeReading, offerable: state.codeReading.githubConnected && state.assistant.inForce } };
  };
  refresh();
  const given = () => ({ inForce: true, version: state.currentVersion, acceptedBy: me.person.displayName, acceptedAt: "2026-11-22T12:00:00.000Z", outdated: false });
  return {
    getAiConsent: vi.fn(async () => ok(structuredClone(state))),
    acceptAiConsent: vi.fn(async (kind: AiConsentKind, version: string) => {
      if (!isAdmin) return failed("forbidden");
      if (config.changeError) return failed(...config.changeError);
      if (version !== state.currentVersion) return failed("conflict", "consent_version_changed");
      if (kind === "code_reading") {
        if (!state.assistant.inForce) return failed("conflict", "assistant_consent_required_first");
        if (!state.codeReading.githubConnected) return failed("conflict", "github_not_connected");
        state = { ...state, codeReading: { ...state.codeReading, ...given() } };
      } else {
        state = { ...state, assistant: given() };
      }
      refresh();
      return ok(structuredClone(state));
    }),
    withdrawAiConsent: vi.fn(async (kind: AiConsentKind) => {
      if (!isAdmin) return failed("forbidden");
      if (config.changeError) return failed(...config.changeError);
      state = kind === "assistant"
        ? { ...state, assistant: { ...NO_CONSENT }, codeReading: { ...state.codeReading, ...NO_CONSENT } }
        : { ...state, codeReading: { ...state.codeReading, ...NO_CONSENT } };
      refresh();
      return ok(structuredClone(state));
    }),
  };
}

export interface FakeSummaries {
  /** Texto guardado por ID de ticket; sem entrada, o ticket está sem texto. */
  texts?: Record<string, NonNullable<GroupSummary["summary"]>>;
  /** O que `POST …/summary/regenerate` escreve quando dá certo. */
  regenerated?: string;
  /** Falso: o provedor da IA não responde (503 `assistant_unavailable`) em `regenerate`. */
  providerUp?: boolean;
  /** Instante gravado em `updatedAt` pelas escritas. */
  now?: string;
}

export interface FakeGithub {
  /** Falso: toda rota responde 404 `github_disabled`. */
  enabled?: boolean;
  /** Instalação da organização; `null` é "não ligada". */
  installation?: GithubInstallation | null;
  /** Repositórios que o app enxerga. */
  repositories?: GithubRepository[];
  /** Repositórios já ligados, por ID de projeto. */
  linked?: Record<string, ProjectRepository[]>;
  /** Vínculos de código por ID de ticket (o ticket com filhos já traz os dos filhos). */
  code?: Record<string, { links: CodeLink[]; syncedAt?: string | null }>;
  /** O que `POST /github/connect/complete` instala quando dá certo. */
  pendingInstallation?: GithubInstallation;
  /** Erro de `POST /github/connect/complete`, no formato `[tipo, código]`. */
  completeError?: [Parameters<typeof failed>[0], string?];
  /** O GitHub não enxerga a instalação (409 `installation_unavailable` nas rotas de repositório). */
  installationUnavailable?: boolean;
  /** Resultado de `POST /projects/:id/code/refresh`; o padrão é tudo `ok`. */
  refresh?: CodeRefresh | ApiResult<never>;
  /** URL devolvida por `POST /github/connect`. */
  connectUrl?: string;
}

export const makeInstallation = (extra: Partial<GithubInstallation> = {}): GithubInstallation => ({
  accountLogin: "herzog0",
  accountType: "User",
  repositorySelection: "all",
  connectedAt: "2026-11-20T15:00:00.000Z",
  ...extra,
});

export const makeGithubRepository = (repoId: number, fullName: string, extra: Partial<GithubRepository> = {}): GithubRepository => ({
  repoId,
  fullName,
  private: false,
  htmlUrl: `https://github.com/${fullName}`,
  defaultBranch: "main",
  ...extra,
});

export function makeCodeLink(id: string, ticket: { id: string; key: string; title: string }, extra: Partial<CodeLink> = {}): CodeLink {
  const repository = extra.repository ?? { fullName: "herzog0/treepm", htmlUrl: "https://github.com/herzog0/treepm" };
  return {
    id,
    kind: "pull_request",
    ticket,
    repository,
    ref: "feat/login",
    number: 12,
    title: "Corrige o login",
    state: "open",
    url: `${repository.htmlUrl}/pull/12`,
    updatedAt: "2026-11-21T10:00:00.000Z",
    ...extra,
  };
}

export interface FakeLinear {
  /** Falso: o servidor não tem a variável de cifra (`configured: false`; as outras rotas dão 503 `linear_not_configured`). Padrão: configurado. */
  configured?: boolean;
  /** A chave já conectada; `null` (padrão) é "sem chave". */
  connection?: LinearConnection["connection"];
  /** O workspace que a chave colada enxerga. Padrão: Acme. */
  workspace?: { id: string; name: string };
  /** Chave que o Linear recusa (qualquer outra é aceita). */
  invalidKey?: string;
  /** Erro de `PUT /linear/connection` no formato `[tipo, código, detalhes]`; vale uma vez só. */
  connectError?: [Parameters<typeof failed>[0], string?, Record<string, unknown>?];
  /** Times que a chave enxerga. */
  teams?: LinearTeam[];
  /** Erro de `GET /linear/teams` no formato `[tipo, código, detalhes]`; vale uma vez só. */
  teamsError?: [Parameters<typeof failed>[0], string?, Record<string, unknown>?];
  /** Erro de `POST /projects/:id/linear` no formato `[tipo, código]`; vale uma vez só. */
  linkError?: [Parameters<typeof failed>[0], string?];
  /** O estado do vínculo por ID de projeto; sem entrada, o projeto está sem origem e `canLink` segue o papel de quem lê. */
  projects?: Record<string, ProjectLinear>;
  /** A importação em passos (ADR 0060, seção 3): uma rodada simulada projetos → issues → hierarquia → concluída. */
  run?: FakeLinearRun;
  /** A prévia "vai trazer N issues" (`GET …/linear/preview`): um número, `null` (o Linear não disse) ou um erro `[tipo, código]`. Padrão: o total da rodada simulada. */
  preview?: number | null | { error: [Parameters<typeof failed>[0], string?] };
  /** Procurar o lugar dos itens importados (ADR 0060, seção 6): a situação, a rodada em passos e a lista "a conferir". */
  categorize?: FakeLinearCategorize;
}

/** Um desfecho de passo da categorização simulada; esgotada a lista, os passos decidem os próximos itens normalmente. */
export type FakeCategorizeStep =
  | "ok"
  | { waitSeconds: number }
  /** O passo falha com este erro (`[tipo, código]`), como o portão da IA sem aceite (403) ou sem configuração (503). */
  | { error: [Parameters<typeof failed>[0], string?] }
  /** O provedor da IA errou: o passo responde 200 sem avançar e com `errorStreak` maior (como o servidor). */
  | "providerError"
  /** Como `providerError`, com o `lastErrorCode` dado (`step_failed`, `assistant_rate_limited`…). */
  | { providerError: string }
  | { hold: Promise<void> };

export interface FakeLinearCategorize {
  /** Itens que entraram na raiz do destino e esperam um lugar (padrão 0: o bloco não aparece). */
  candidates?: number;
  /** O teto de itens por rodada que o servidor informa (padrão 200); a rodada procura no máximo isto. */
  batchLimit?: number;
  /** Por que a IA não está disponível; `null` (padrão) é disponível. */
  reason?: "assistant_not_configured" | "assistant_consent_required" | null;
  /** O que os passos decidem, em ordem, até acabarem os candidatos da rodada (padrão: tudo movido). */
  plan?: { placed?: number; toCheck?: number; kept?: number; failed?: number };
  /** Itens decididos por passo (padrão 4). */
  pageSize?: number;
  /** A rodada que já existe ao abrir a tela (parcial sobre `makeCategorizeView`). */
  existing?: Partial<CategorizeView>;
  /** Itens "a conferir" que a lista devolve. */
  toCheckItems?: ToCheckItem[];
  /** Erro de `GET …/categorize/to-check`; vale uma vez só. */
  toCheckError?: [Parameters<typeof failed>[0], string?];
  /** Erro de `POST …/to-check/:id/dismiss`; vale uma vez só. */
  dismissError?: [Parameters<typeof failed>[0], string?];
  /** Desfechos dos passos, um por chamada. */
  script?: FakeCategorizeStep[];
  /** Erro de `POST …/categorize`; vale uma vez só. */
  openError?: [Parameters<typeof failed>[0], string?];
}

export const makeCategorizeView = (extra: Partial<CategorizeView> = {}): CategorizeView => ({
  id: "cat-1",
  projectId: "p1",
  sourceRunId: "run-1",
  phase: "categorize",
  finished: false,
  total: 12,
  done: 0,
  placed: 0,
  toCheck: 0,
  kept: 0,
  skipped: 0,
  failed: 0,
  waitUntil: null,
  lastErrorCode: null,
  errorStreak: 0,
  startedAt: "2026-11-25T12:00:00.000Z",
  updatedAt: "2026-11-25T12:00:00.000Z",
  finishedAt: null,
  ...extra,
});

/** Um desfecho de passo do `FakeLinear`, consumido na ordem das chamadas; esgotada a lista, os passos andam normalmente. */
export type FakeLinearStep =
  | "ok"
  /** O Linear pediu para esperar: a rodada não anda e volta com `waitUntil` daqui a tantos segundos. */
  | { waitSeconds: number }
  /** O passo falha com este erro (`[tipo, código]`). */
  | { error: [Parameters<typeof failed>[0], string?] }
  /** O passo só termina quando a promessa se resolve (para provar que a tela não dispara dois passos juntos). */
  | { hold: Promise<void> };

export interface FakeLinearRun {
  /** Issues no time (padrão 12). */
  total?: number | null;
  /** Projetos do Linear (padrão 3). */
  projects?: number;
  /** Issues por passo (padrão 5). */
  pageSize?: number;
  /** A rodada que já existe ao abrir a tela (parcial sobre `makeLinearRun`); sem isso, o projeto nunca importou. */
  existing?: Partial<LinearRun>;
  /** Desfechos dos passos, um por chamada. */
  script?: FakeLinearStep[];
  /** Contagens que uma REIMPORTAÇÃO simulada acrescenta ao concluir (`updated`, `keptTouched`, `keptMoved`, `missing`, booleanos de aviso…). */
  reimportCounts?: Record<string, number | boolean>;
  /** Erro de `POST …/linear/runs`; vale uma vez só. */
  openError?: [Parameters<typeof failed>[0], string?];
}

export const makeLinearRun = (extra: Partial<LinearRun> = {}): LinearRun => ({
  id: "run-1",
  projectId: "p1",
  mode: "first",
  phase: "projects",
  done: false,
  categorize: false,
  overwrite: false,
  categorizeAvailable: false,
  counts: {},
  errorStreak: 0,
  pageSize: 50,
  totalExpected: 12,
  waitUntil: null,
  lastErrorCode: null,
  destinationTicketId: null,
  startedBy: { id: "person-1" },
  startedAt: "2026-11-24T12:00:00.000Z",
  updatedAt: "2026-11-24T12:00:00.000Z",
  finishedAt: null,
  ...extra,
});

export const makeLinearTeam = (key: string, name: string, extra: Partial<LinearTeam> = {}): LinearTeam => ({ id: `team-${key.toLowerCase()}`, key, name, linkedProject: null, linkedElsewhere: false, ...extra });
export const makeLinearConnection = (extra: Partial<NonNullable<LinearConnection["connection"]>> = {}): NonNullable<LinearConnection["connection"]> => ({
  workspace: { id: "ws-acme", name: "Acme" },
  hint: "a1b2",
  connectedAt: "2026-11-24T10:00:00.000Z",
  ...extra,
});

const LINEAR_NAMES = ["connectLinear", "disconnectLinear", "listLinearTeams", "getProjectLinear", "getLinearPreview", "linkProjectToLinear", "openLinearRun", "getCurrentLinearRun", "stepLinearRun", "abandonLinearRun", "getLinearCategorize", "openLinearCategorize", "stepLinearCategorize", "abandonLinearCategorize", "listLinearToCheck", "dismissLinearToCheck"] as const;

/**
 * As rotas do Linear do contrato da ADR 0060, em memória: a chave nunca volta (só os 4 últimos caracteres), agindo como outra
 * pessoa tudo recusa com `not_while_acting_as` (menos ler a ligação), quem não administra o projeto não liga, o vínculo é
 * permanente e o time não se liga duas vezes. Erros do servidor real: chave inválida 422, limite 429, fora do ar 503.
 */
function linearMethods(data: FakeData): Partial<ApiClient> {
  const linear = data.linear!;
  const me = data.me ?? makeMe();
  const isAdmin = me.roles.clerk === "admin";
  const actingAs = me.actingAs != null;
  const configured = linear.configured !== false;
  let connection = linear.connection ?? null;
  const teams = (linear.teams ?? []).map((team) => ({ ...team }));
  const sources = new Map<string, ProjectLinear>(Object.entries(linear.projects ?? {}));
  let connectError = linear.connectError;
  let teamsError = linear.teamsError;
  let linkError = linear.linkError;
  const refuse = (): ApiResult<never> | null => (!configured ? failed("unavailable", "linear_not_configured") : actingAs ? failed("forbidden", "not_while_acting_as") : null);
  const withDetails = (result: ApiResult<never>, details?: Record<string, unknown>): ApiResult<never> =>
    !result.ok && details !== undefined ? { ok: false, error: { ...result.error, details } } : result;
  const canLinkProject = (projectId: string) => isAdmin || me.roles.projects.some((entry) => entry.projectId === projectId && entry.role === "manager");
  const archived = (projectId: string) => data.projects?.find((entry) => entry.id === projectId)?.archivedAt != null;
  const runConfig = linear.run ?? {};
  const runs = new Map<string, LinearRun>();
  /** A última rodada concluída de cada projeto (o `lastFinished` do servidor): uma rodada abandonada não a muda. */
  const finishedRuns = new Map<string, LinearRun>();
  const script = [...(runConfig.script ?? [])];
  let openError = runConfig.openError;
  const total = runConfig.total === undefined ? 12 : runConfig.total;
  const pageSize = runConfig.pageSize ?? 5;
  const stamp = () => new Date().toISOString();
  const lastRun = (projectId: string): LinearRun | null => {
    const known = runs.get(projectId);
    if (known) return known;
    if (!runConfig.existing) return null;
    const seeded = makeLinearRun({ projectId, ...runConfig.existing });
    runs.set(projectId, seeded);
    if (seeded.done && seeded.phase === "done") finishedRuns.set(projectId, seeded);
    return seeded;
  };
  const advance = (run: LinearRun): LinearRun => {
    const counts = { ...run.counts };
    let phase = run.phase;
    if (phase === "projects") {
      counts["projectsSeen"] = runConfig.projects ?? 3;
      counts["projectsCreated"] = counts["projectsSeen"];
      phase = "issues";
    } else if (phase === "issues") {
      const all = total ?? 12;
      counts["issuesSeen"] = Math.min(all, (Number(counts["issuesSeen"]) || 0) + pageSize);
      counts["issuesCreated"] = counts["issuesSeen"];
      if (counts["issuesSeen"] >= all) phase = "hierarchy";
    } else if (phase === "hierarchy") {
      counts["parentsLinked"] = Math.floor((total ?? 12) / 3);
      // Reimportação: a situação é decidida numa fase própria, depois de os pais estarem ligados.
      phase = run.mode === "reimport" ? "statuses" : "mentions";
    } else if (phase === "statuses") {
      phase = "mentions";
    } else if (phase === "mentions") {
      // Depois das menções vêm os comentários do Linear (ADR 0061, fatia 2), nos dois modos.
      phase = "comments";
    } else if (phase === "comments") {
      // Depois dos comentários vêm as relações do Linear (ADR 0061, fatia 3), nos dois modos.
      phase = "relations";
    } else if (phase === "relations") {
      // Depois das relações vem o histórico das issues (ADR 0061, fatia 4), nos dois modos.
      phase = "history";
    } else if (phase === "history") {
      // Reimportação: depois do histórico vem a conferência do que sumiu do Linear.
      phase = run.mode === "reimport" ? "missing" : "done";
    } else if (phase === "missing") {
      phase = "done";
    }
    const finished = phase === "done";
    if (finished && run.mode === "reimport") Object.assign(counts, runConfig.reimportCounts ?? {});
    return { ...run, phase, counts, waitUntil: null, lastErrorCode: null, done: finished, updatedAt: stamp(), finishedAt: finished ? stamp() : null };
  };
  const view = (projectId: string): ProjectLinear => {
    const source = sources.get(projectId);
    return source ? { ...source } : { source: null, canLink: canLinkProject(projectId) && !archived(projectId), keyMatches: null };
  };


  // Procurar o lugar dos itens importados: uma rodada por projeto, decidida em passos pela ordem de `plan`.
  const cat = linear.categorize ?? {};
  const catRuns = new Map<string, CategorizeView>();
  let candidates = cat.candidates ?? 0;
  const batchLimit = cat.batchLimit ?? 200;
  const catReason = cat.reason ?? null;
  const catScript = [...(cat.script ?? [])];
  let catOpenError = cat.openError;
  let toCheckError = cat.toCheckError;
  let dismissError = cat.dismissError;
  let toCheckItems = (cat.toCheckItems ?? []).map((item) => ({ ...item, suggestedPath: [...item.suggestedPath] }));
  const plan = cat.plan ?? { placed: candidates };
  const outcomes: ("placed" | "toCheck" | "kept" | "failed")[] = [
    ...Array<"placed">(plan.placed ?? 0).fill("placed"), ...Array<"toCheck">(plan.toCheck ?? 0).fill("toCheck"),
    ...Array<"kept">(plan.kept ?? 0).fill("kept"), ...Array<"failed">(plan.failed ?? 0).fill("failed"),
  ];
  const catPageSize = cat.pageSize ?? 4;
  const catView = (projectId: string): CategorizeView | null => {
    const known = catRuns.get(projectId);
    if (known) return known;
    if (!cat.existing) return null;
    const seeded = makeCategorizeView({ projectId, ...cat.existing });
    catRuns.set(projectId, seeded);
    return seeded;
  };
  const copy = (view: CategorizeView): CategorizeView => ({ ...view });
  const catOutcome = {
    getLinearCategorize: vi.fn(async (projectId: string) => {
      const problem = refuse();
      if (problem) return problem;
      const run = catView(projectId);
      const importing = lastRun(projectId);
      return ok({
        available: catReason === null,
        reason: catReason,
        candidates: importing && !importing.done ? 0 : candidates,
        batchLimit,
        sourceRunId: candidates > 0 || run ? "run-1" : null,
        run: run ? copy(run) : null,
        toCheck: toCheckItems.length,
      });
    }),
    openLinearCategorize: vi.fn(async (projectId: string) => {
      const problem = refuse();
      if (problem) return problem;
      if (catOpenError) {
        const [kind, code] = catOpenError;
        catOpenError = undefined;
        return failed(kind, code);
      }
      if (catReason === "assistant_not_configured") return failed("unavailable", "assistant_not_configured");
      if (catReason === "assistant_consent_required") return failed("forbidden", "assistant_consent_required");
      const importing = lastRun(projectId);
      if (importing && !importing.done) return failed("conflict", "linear_import_in_progress");
      const run = catView(projectId);
      if (run && !run.finished) return failed("conflict", "linear_categorize_open");
      if (candidates === 0) return failed("conflict", "linear_nothing_to_categorize");
      const created = makeCategorizeView({ projectId, id: `cat-${catRuns.size + 2}`, total: Math.min(candidates, batchLimit), startedAt: stamp(), updatedAt: stamp() });
      catRuns.set(projectId, created);
      return ok(copy(created));
    }),
    stepLinearCategorize: vi.fn(async (projectId: string, runId: string) => {
      const problem = refuse();
      if (problem) return problem;
      const run = catView(projectId);
      if (!run || run.id !== runId) return failed("not_found");
      if (catReason === "assistant_not_configured") return failed("unavailable", "assistant_not_configured");
      if (catReason === "assistant_consent_required") return failed("forbidden", "assistant_consent_required");
      const next = catScript.shift() ?? "ok";
      if (next !== "ok" && typeof next === "object" && "hold" in next) await next.hold;
      if (next !== "ok" && typeof next === "object" && "error" in next) return failed(...next.error);
      if (next === "providerError" || (typeof next === "object" && "providerError" in next)) {
        const errored = { ...run, errorStreak: run.errorStreak + 1, lastErrorCode: typeof next === "object" ? next.providerError : "assistant_unavailable", updatedAt: stamp() };
        catRuns.set(projectId, errored);
        return ok(copy(errored));
      }
      if (next !== "ok" && typeof next === "object" && "waitSeconds" in next) {
        const waiting = { ...run, waitUntil: new Date(Date.now() + next.waitSeconds * 1000).toISOString() };
        catRuns.set(projectId, waiting);
        return ok(copy(waiting));
      }
      if (run.finished) return ok(copy(run));
      const batch = outcomes.splice(0, Math.min(catPageSize, run.total - run.done));
      const stepped = { ...run, waitUntil: null, lastErrorCode: null, errorStreak: 0, updatedAt: stamp() };
      for (const outcome of batch) {
        stepped.done += 1;
        if (outcome === "placed") stepped.placed += 1;
        else if (outcome === "toCheck") stepped.toCheck += 1;
        else if (outcome === "kept") stepped.kept += 1;
        else stepped.failed += 1;
      }
      if (batch.length === 0) stepped.done = stepped.total;
      if (stepped.done >= stepped.total) {
        stepped.phase = "done";
        stepped.finished = true;
        stepped.finishedAt = stamp();
        candidates = 0;
      }
      catRuns.set(projectId, stepped);
      return ok(copy(stepped));
    }),
    abandonLinearCategorize: vi.fn(async (projectId: string, runId: string) => {
      const problem = refuse();
      if (problem) return problem;
      const run = catView(projectId);
      if (!run || run.id !== runId) return failed("not_found");
      const abandoned: CategorizeView = { ...run, phase: "failed", finished: true, errorStreak: 0, waitUntil: null, updatedAt: stamp(), finishedAt: stamp() };
      catRuns.set(projectId, abandoned);
      return ok(copy(abandoned));
    }),
    listLinearToCheck: vi.fn(async () => {
      const problem = refuse();
      if (problem) return problem;
      if (toCheckError) {
        const [kind, code] = toCheckError;
        toCheckError = undefined;
        return failed(kind, code);
      }
      return ok({ items: toCheckItems.map((item) => ({ ...item, suggestedPath: [...item.suggestedPath] })) });
    }),
    dismissLinearToCheck: vi.fn(async (_projectId: string, ticketId: string) => {
      const problem = refuse();
      if (problem) return problem;
      if (dismissError) {
        const [kind, code] = dismissError;
        dismissError = undefined;
        return failed(kind, code);
      }
      if (!toCheckItems.some((item) => item.ticketId === ticketId)) return failed("not_found");
      toCheckItems = toCheckItems.filter((item) => item.ticketId !== ticketId);
      return ok({ ok: true as const });
    }),
  };

  return {
    ...catOutcome,
    // Como o servidor: agindo como outra pessoa responde 200, sem a conexão e com `actingAs`.
    getLinearConnection: vi.fn(async () =>
      ok<LinearConnection>(actingAs ? { configured, connection: null, actingAs: true } : { configured, connection: configured && connection !== null ? { ...connection } : null }),
    ),
    connectLinear: vi.fn(async (apiKey: string) => {
      const problem = refuse();
      if (problem) return problem;
      if (connectError) {
        const [kind, code, details] = connectError;
        connectError = undefined;
        return withDetails(failed(kind, code), details);
      }
      if (apiKey.trim() === "" || apiKey !== apiKey.trim()) return failed("invalid");
      if (linear.invalidKey !== undefined && apiKey === linear.invalidKey) return failed("unavailable", "linear_key_invalid");
      connection = { workspace: linear.workspace ?? { id: "ws-acme", name: "Acme" }, hint: apiKey.slice(-4), connectedAt: "2026-11-24T12:00:00.000Z" };
      return ok<LinearConnection>({ configured: true, connection: { ...connection } });
    }),
    disconnectLinear: vi.fn(async () => {
      const problem = refuse();
      if (problem) return problem;
      connection = null;
      return ok(undefined);
    }),
    listLinearTeams: vi.fn(async () => {
      const problem = refuse();
      if (problem) return problem;
      if (teamsError) {
        const [kind, code, details] = teamsError;
        teamsError = undefined;
        return withDetails(failed(kind, code), details);
      }
      if (connection === null) return failed("conflict", "linear_not_connected");
      return ok(teams.map((team) => ({ ...team })));
    }),
    getProjectLinear: vi.fn(async (projectId: string) => refuse() ?? ok(view(projectId))),
    getLinearPreview: vi.fn(async () => {
      const problem = refuse();
      if (problem) return problem;
      const preview = linear.preview;
      if (preview !== null && typeof preview === "object") return failed(...preview.error);
      return ok({ issueCount: preview === undefined ? total : preview });
    }),
    // Como o servidor: sem ligação 409 `linear_not_linked`; com rodada aberta 409 `linear_run_open`; depois de concluída, `linear_reimport_not_available`.
    openLinearRun: vi.fn(async (projectId: string, body: { destinationTicketId?: string | null; overwrite?: boolean }) => {
      const problem = refuse();
      if (problem) return problem;
      if (openError) {
        const [kind, code] = openError;
        openError = undefined;
        return failed(kind, code);
      }
      if (sources.get(projectId)?.source == null) return failed("conflict", "linear_not_linked");
      const last = lastRun(projectId);
      if (last && !last.done) return failed("conflict", "linear_run_open");
      const searching = catRuns.get(projectId);
      if (searching && !searching.finished) return failed("conflict", "linear_categorize_open");
      // Depois de uma importação concluída, abrir é reimportar; sem destino no corpo ele é herdado da primeira rodada concluída.
      const done = finishedRuns.get(projectId) ?? (last && last.phase === "done" ? last : null);
      const created = makeLinearRun({ projectId, id: `run-${runs.size + 1}`, mode: done ? "reimport" : "first", overwrite: body.overwrite === true, totalExpected: total, destinationTicketId: body.destinationTicketId === undefined ? (done?.destinationTicketId ?? null) : body.destinationTicketId, startedBy: { id: me.person.id }, startedAt: stamp(), updatedAt: stamp() });
      runs.set(projectId, created);
      return ok<LinearRun>({ ...created, counts: { ...created.counts } });
    }),
    getCurrentLinearRun: vi.fn(async (projectId: string) => {
      const problem = refuse();
      if (problem) return problem;
      const last = lastRun(projectId);
      const finished = finishedRuns.get(projectId);
      return ok({ run: last ? { ...last, counts: { ...last.counts } } : null, lastFinished: finished ? { ...finished, counts: { ...finished.counts } } : null });
    }),
    stepLinearRun: vi.fn(async (projectId: string, runId: string) => {
      const problem = refuse();
      if (problem) return problem;
      const run = lastRun(projectId);
      if (!run || run.id !== runId) return failed("not_found");
      const next = script.shift() ?? "ok";
      if (next !== "ok" && "hold" in next) await next.hold;
      if (next !== "ok" && "error" in next) return failed(...next.error);
      if (next !== "ok" && "waitSeconds" in next) {
        const waiting = { ...run, waitUntil: new Date(Date.now() + next.waitSeconds * 1000).toISOString() };
        runs.set(projectId, waiting);
        return ok<LinearRun>({ ...waiting, counts: { ...waiting.counts } });
      }
      const advanced = run.done ? run : advance(runs.get(projectId) ?? run);
      runs.set(projectId, advanced);
      if (advanced.done && advanced.phase === "done") finishedRuns.set(projectId, advanced);
      return ok<LinearRun>({ ...advanced, counts: { ...advanced.counts } });
    }),
    // Como o servidor: abandona a rodada aberta (fase `failed`, `done`); concluída, 409 `linear_run_finished`.
    abandonLinearRun: vi.fn(async (projectId: string, runId: string) => {
      const problem = refuse();
      if (problem) return problem;
      const run = lastRun(projectId);
      if (!run || run.id !== runId) return failed("not_found");
      if (run.done && run.phase === "done") return failed("conflict", "linear_run_finished");
      const abandoned: LinearRun = { ...run, phase: "failed", done: true, errorStreak: 0, waitUntil: null, updatedAt: stamp(), finishedAt: stamp() };
      runs.set(projectId, abandoned);
      return ok<LinearRun>({ ...abandoned, counts: { ...abandoned.counts } });
    }),
    linkProjectToLinear: vi.fn(async (projectId: string, body: { teamId: string; confirmTeamKey: string }) => {
      const problem = refuse();
      if (problem) return problem;
      if (!canLinkProject(projectId)) return failed("forbidden");
      if (archived(projectId)) return failed("conflict", "project_archived");
      if (linkError) {
        const [kind, code] = linkError;
        linkError = undefined;
        return failed(kind, code);
      }
      if (connection === null) return failed("conflict", "linear_not_connected");
      if (sources.get(projectId)?.source != null) return failed("conflict", "linear_already_linked");
      const team = teams.find((entry) => entry.id === body.teamId);
      if (!team) return failed("not_found", "linear_team_not_found");
      if (team.linkedProject !== null || team.linkedElsewhere) return failed("conflict", "linear_team_in_use");
      if (body.confirmTeamKey.trim().toLocaleUpperCase() !== team.key.toLocaleUpperCase()) return failed("unavailable", "linear_confirmation_mismatch");
      const name = data.projects?.find((entry) => entry.id === projectId)?.name ?? projectId;
      team.linkedProject = { id: projectId, name };
      const created: ProjectLinear = {
        source: { workspace: { ...connection.workspace }, team: { id: team.id, key: team.key, name: team.name }, linkedAt: "2026-11-24T12:00:00.000Z", linkedBy: { id: me.person.id } },
        canLink: false,
        keyMatches: true,
      };
      sources.set(projectId, created);
      return ok({ ...created });
    }),
  };
}

const GITHUB_NAMES = [
  "getGithubInstallation", "connectGithub", "completeGithubConnection", "disconnectGithub", "listGithubRepositories",
  "listProjectRepositories", "linkProjectRepository", "unlinkProjectRepository", "refreshProjectCode", "getTicketCode",
] as const;

/**
 * As rotas do GitHub do contrato da ADR 0032, em memória: papéis (administrador da organização, gestor do projeto),
 * códigos de erro e o estado ligado/desligado. As chamadas continuam espiáveis (`vi.fn`).
 */
function githubMethods(data: FakeData): Partial<ApiClient> {
  const github = data.github!;
  const me = data.me ?? makeMe();
  const disabled = () => github.enabled === false;
  const gone = () => failed("not_found", "github_disabled");
  const isAdmin = me.roles.clerk === "admin";
  const managerOf = (projectId: string) => me.roles.projects.some((entry) => entry.projectId === projectId && entry.role === "manager");
  const canLink = (projectId: string) => isAdmin || managerOf(projectId);
  let installation = github.installation ?? null;
  const linked = new Map<string, ProjectRepository[]>(Object.entries(github.linked ?? {}).map(([id, list]) => [id, [...list]]));
  const code = new Map(Object.entries(github.code ?? {}));
  let sequence = 0;
  const archived = (projectId: string) => data.projects?.find((entry) => entry.id === projectId)?.archivedAt != null;
  const unavailable = () => (installation === null ? failed("conflict", "not_connected") : github.installationUnavailable ? failed("conflict", "installation_unavailable") : null);

  return {
    getGithubInstallation: vi.fn(async () => (disabled() ? gone() : ok({ installation }))),
    connectGithub: vi.fn(async () => {
      if (disabled()) return gone();
      if (!isAdmin) return failed("forbidden");
      return ok({ url: github.connectUrl ?? "https://github.com/apps/treepm-dev/installations/new?state=abc" });
    }),
    completeGithubConnection: vi.fn(async () => {
      if (disabled()) return gone();
      if (!isAdmin) return failed("forbidden");
      if (github.completeError) return failed(...github.completeError);
      if (installation !== null) return failed("conflict", "already_connected");
      installation = github.pendingInstallation ?? makeInstallation();
      return ok({ installation });
    }),
    disconnectGithub: vi.fn(async () => {
      if (disabled()) return gone();
      if (!isAdmin) return failed("forbidden");
      if (installation === null) return failed("not_found", "not_connected");
      installation = null;
      linked.clear();
      code.clear();
      return ok(undefined);
    }),
    listGithubRepositories: vi.fn(async () => {
      if (disabled()) return gone();
      if (!isAdmin && me.roles.projects.every((entry) => entry.role !== "manager")) return failed("forbidden");
      return unavailable() ?? ok((github.repositories ?? []).map((entry) => ({ ...entry })));
    }),
    listProjectRepositories: vi.fn(async (projectId: string) => (disabled() ? gone() : ok((linked.get(projectId) ?? []).map((entry) => ({ ...entry }))))),
    linkProjectRepository: vi.fn(async (projectId: string, body: { repoId: number }) => {
      if (disabled()) return gone();
      if (!canLink(projectId)) return failed("forbidden");
      if (archived(projectId)) return failed("conflict", "project_archived");
      const problem = unavailable();
      if (problem) return problem;
      const found = (github.repositories ?? []).find((entry) => entry.repoId === body.repoId);
      if (!found) return failed("not_found", "repository_not_found");
      const list = linked.get(projectId) ?? [];
      if (list.some((entry) => entry.repoId === body.repoId)) return failed("conflict", "repository_already_linked");
      const entry: ProjectRepository = { ...found, id: `link-${++sequence}`, linkedAt: "2026-11-21T12:00:00.000Z" };
      linked.set(projectId, [...list, entry]);
      return ok(entry);
    }),
    unlinkProjectRepository: vi.fn(async (projectId: string, repositoryId: string) => {
      if (disabled()) return gone();
      if (!canLink(projectId)) return failed("forbidden");
      if (archived(projectId)) return failed("conflict", "project_archived");
      linked.set(projectId, (linked.get(projectId) ?? []).filter((entry) => entry.id !== repositoryId));
      return ok(undefined);
    }),
    refreshProjectCode: vi.fn(async (projectId: string) => {
      if (disabled()) return gone();
      if (archived(projectId)) return failed("conflict", "project_archived");
      if (installation === null) return failed("conflict", "not_connected");
      if (github.refresh && "ok" in github.refresh) return github.refresh;
      const result: CodeRefresh = github.refresh ?? {
        refreshed: true,
        syncedAt: "2026-11-21T12:00:00.000Z",
        repositories: (linked.get(projectId) ?? []).map((entry) => ({ id: entry.id, fullName: entry.fullName, status: "ok" as const })),
      };
      for (const [id, entry] of code) code.set(id, { ...entry, syncedAt: result.syncedAt });
      return ok(result);
    }),
    getTicketCode: vi.fn(async (id: string): Promise<ApiResult<TicketCode>> => {
      if (disabled()) return gone();
      const entry = code.get(id);
      const repositories = [...linked.values()].reduce((count, list) => count + list.length, 0);
      return ok({ repositories, syncedAt: entry?.syncedAt ?? null, links: (entry?.links ?? []).map((link) => ({ ...link })) });
    }),
  };
}

const MCP_NAMES = ["setMcpEnabled", "setMcpWriteEnabled", "setMcpPeopleEnabled", "createAccessToken", "listAccessTokens", "listOrganizationAccessTokens", "revokeAccessToken"] as const;

export interface FakeMcp {
  /** A chave da organização; padrão: o que `me.mcp` diz. */
  enabled?: boolean;
  /** A chave de escrita da organização (ADR 0043); padrão: o que `me.mcp` diz, ou desligada. */
  writeEnabled?: boolean;
  /** Faz `setMcpWriteEnabled` falhar com este tipo de erro. */
  writeSwitchError?: Parameters<typeof failed>[0];
  /** A chave "Pessoas e conversas" da organização (ADR 0062); padrão: o que `me.mcp` diz, ou desligada. */
  peopleEnabled?: boolean;
  /** Faz `setMcpPeopleEnabled` falhar com este tipo de erro. */
  peopleSwitchError?: Parameters<typeof failed>[0];
  /** Tokens da organização, de qualquer pessoa; os da pessoa de `me` saem em `listAccessTokens`. */
  tokens?: OrganizationAccessToken[];
  /** Token inteiro que a criação devolve. */
  secret?: string;
  /** Erro de `createAccessToken` no formato `[tipo, código]`. */
  createError?: [Parameters<typeof failed>[0], string?];
  /** Faz `setMcpEnabled` falhar com este tipo de erro. */
  switchError?: Parameters<typeof failed>[0];
}

/** Referência da organização falsa, em base64url, como no token real (`tpm_<referência>_<segredo>`). */
const FAKE_ORG_REF = btoa("org_EXEMPLO_ficticia").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** Segredo falso no formato real: 43 caracteres de base64url; começa pela semente. */
export const fakeSecret = (seed: string): string =>
  (seed.replace(/[^A-Za-z0-9_-]/g, "") + "Q9vXw2Lm8Rt5Yp0aUe7NzHc4BsGfKd3JhTy6WqEr1Ci").slice(0, 43);
/** Token inteiro falso: `tpm_<referência>_<segredo de 43 caracteres>`. */
export const fakeToken = (seed: string): string => `tpm_${FAKE_ORG_REF}_${fakeSecret(seed)}`;
/** O que a API guarda e mostra: os 8 primeiros caracteres do segredo. */
export const prefixOf = (token: string): string => token.slice(-43).slice(0, 8);

export const makeToken = (id: string, name: string, extra: Partial<OrganizationAccessToken> = {}): OrganizationAccessToken => ({
  id,
  name,
  project: { id: "p1", key: "ALFA" },
  tokenPrefix: prefixOf(fakeToken(id)),
  createdAt: "2026-11-10T12:00:00.000Z",
  lastUsedAt: null,
  expiresAt: "2099-01-01T00:00:00.000Z",
  revokedAt: null,
  person: { id: "person-1", displayName: "Ana" },
  ...extra,
});

/** As rotas de MCP do contrato da ADR 0038, em memória: papéis, a chave, o limite de 10 ativos e o token que só a criação devolve. */
function mcpMethods(data: FakeData): Partial<ApiClient> {
  const config = data.mcp!;
  const me = data.me ?? makeMe();
  const isAdmin = me.roles.clerk === "admin";
  let enabled = config.enabled ?? me.mcp?.enabled ?? false;
  let writeEnabled = config.writeEnabled ?? me.mcp?.writeEnabled ?? false;
  let peopleEnabled = config.peopleEnabled ?? me.mcp?.peopleEnabled ?? false;
  const tokens = (config.tokens ?? []).map((entry) => ({ ...entry }));
  const strip = (entry: OrganizationAccessToken): AccessToken => {
    const copy: Partial<OrganizationAccessToken> = { ...entry };
    delete copy.person;
    return copy as AccessToken;
  };
  const active = (entry: OrganizationAccessToken) => entry.revokedAt === null && Date.parse(entry.expiresAt) > Date.now();
  let sequence = 0;

  return {
    setMcpEnabled: vi.fn(async (value: boolean) => {
      if (!isAdmin) return failed("forbidden");
      if (config.switchError) return failed(config.switchError);
      enabled = value;
      return ok({ mcp: { enabled, writeEnabled, peopleEnabled } });
    }),
    setMcpWriteEnabled: vi.fn(async (value: boolean) => {
      if (!isAdmin) return failed("forbidden");
      if (config.writeSwitchError) return failed(config.writeSwitchError);
      writeEnabled = value;
      return ok({ mcp: { enabled, writeEnabled, peopleEnabled } });
    }),
    setMcpPeopleEnabled: vi.fn(async (value: boolean) => {
      if (!isAdmin) return failed("forbidden");
      if (config.peopleSwitchError) return failed(config.peopleSwitchError);
      if (value && !enabled) return failed("conflict", "mcp_disabled");
      peopleEnabled = value;
      return ok({ mcp: { enabled, writeEnabled, peopleEnabled } });
    }),
    createAccessToken: vi.fn(async (body: { projectId: string; name: string; expiresInDays: 30 | 90 | 365; scope?: "read" | "write"; people?: boolean }) => {
      if (!enabled) return failed("forbidden", "mcp_disabled");
      if (config.createError) return failed(...config.createError);
      const project = data.projects?.find((entry) => entry.id === body.projectId);
      if (!project) return failed("not_found");
      if (tokens.filter((entry) => entry.person.id === me.person.id && active(entry)).length >= 10) return failed("conflict", "access_token_limit");
      sequence += 1;
      const entry = makeToken(`new${sequence}`, body.name.trim(), {
        project: { id: project.id, key: project.key },
        scope: body.scope ?? "read",
        people: body.people === true,
        person: { id: me.person.id, displayName: me.person.displayName },
        createdAt: "2026-11-21T12:00:00.000Z",
        expiresAt: new Date(Date.parse("2026-11-21T12:00:00.000Z") + body.expiresInDays * 86_400_000).toISOString(),
      });
      const token = config.secret ?? fakeToken(entry.id);
      entry.tokenPrefix = prefixOf(token);
      tokens.push(entry);
      return ok({ ...strip(entry), token });
    }),
    listAccessTokens: vi.fn(async () => {
      if (!enabled) return failed("forbidden", "mcp_disabled");
      return ok(tokens.filter((entry) => entry.person.id === me.person.id).map(strip));
    }),
    listOrganizationAccessTokens: vi.fn(async () => {
      if (!isAdmin) return failed("forbidden");
      if (!enabled) return failed("forbidden", "mcp_disabled");
      return ok(tokens.map((entry) => ({ ...entry })));
    }),
    revokeAccessToken: vi.fn(async (id: string) => {
      const entry = tokens.find((candidate) => candidate.id === id);
      if (!entry || (entry.person.id !== me.person.id && !isAdmin)) return failed("not_found");
      if (entry.revokedAt === null) entry.revokedAt = "2026-11-21T12:30:00.000Z";
      return ok(undefined);
    }),
  };
}

const SUMMARY_NAMES = ["getTicketSummary", "putTicketSummary", "regenerateTicketSummary"] as const;
export const SUMMARY_MAX = 1000;

/**
 * As rotas de "O que entra aqui" do contrato da ADR 0033 como a ADR 0034 as mudou, em memória: leitura para qualquer
 * ticket de quem vê o projeto; gravar e pedir à IA só para quem edita (administrador, gestor ou colaborador), fora de
 * projeto arquivado e em ticket com filhos (409 `ticket_has_no_items`); 400 `validation_error` (de 1 a 1.000 caracteres) e a origem (`person` ao gravar, `assistant`
 * ao pedir) com a data. As chamadas continuam espiáveis (`vi.fn`).
 */
function summaryMethods(data: FakeData): Partial<ApiClient> {
  const config = data.summaries!;
  const me = data.me ?? makeMe();
  const all = Object.values(data.tickets ?? {}).flat();
  const texts = new Map(Object.entries(config.texts ?? {}));
  const now = () => config.now ?? "2026-11-21T12:00:00.000Z";
  const find = (id: string) => all.find((entry) => entry.id === id);
  const canEdit = (projectId: string) =>
    me.roles.clerk === "admin" || me.roles.projects.some((entry) => entry.projectId === projectId && (entry.role === "manager" || entry.role === "contributor"));
  const archived = (projectId: string) => data.projects?.find((entry) => entry.id === projectId)?.archivedAt != null;
  const answer = (id: string): ApiResult<GroupSummary> => ok({ summary: texts.has(id) ? { ...texts.get(id)! } : null });
  const writable = (id: string): ApiResult<never> | null => {
    const entry = find(id);
    if (!entry) return failed("not_found");
    if (!canEdit(entry.projectId)) return failed("forbidden");
    if (archived(entry.projectId)) return failed("conflict", "project_archived");
    if (!all.some((child) => child.parentId === id)) return failed("conflict", "ticket_has_no_items");
    return null;
  };

  return {
    getTicketSummary: vi.fn(async (id: string) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      return answer(id);
    }),
    putTicketSummary: vi.fn(async (id: string, body: { text: string }) => {
      const problem = writable(id);
      if (problem) return problem;
      const text = body.text.trim();
      if (text.length < 1 || text.length > SUMMARY_MAX) return failed("invalid", "validation_error");
      texts.set(id, { text, source: "person", updatedAt: now() });
      return answer(id);
    }),
    regenerateTicketSummary: vi.fn(async (id: string) => {
      const problem = writable(id);
      if (problem) return problem;
      if (config.providerUp === false) return failed("unavailable", "assistant_unavailable");
      texts.set(id, { text: config.regenerated ?? "Reúne os trabalhos de agora deste ticket.", source: "assistant", updatedAt: now() });
      return answer(id);
    }),
  };
}

/** A resposta condicional do cliente falso: sempre a lista inteira, sem versão (o servidor falso não guarda versões). */
function changedList(list: ApiResult<TicketSummary[]>): ApiResult<TicketListUpdate> {
  return list.ok ? { ok: true, data: { changed: true, tickets: list.data, version: null } } : list;
}

/** Cliente falso: cada método lança se não for configurado, para o teste dizer o que precisa. */
export function makeClient(data: FakeData = {}): ApiClient {
  const unexpected = (name: string) => vi.fn(async () => {
    throw new Error(`chamada inesperada: ${name}`);
  });
  const names = [
    "createTeam", "renameTeam", "removeTeam", "putTeamMember", "removeTeamMember",
    "createArea", "renameArea", "removeArea", "getProject", "createProject", "updateProject",
    "putProjectMember", "removeProjectMember", "putProjectTeam", "removeProjectTeam",
    "getTicket", "endAgentWork", "createTicket", "updateTicket", "removeTicket", "listIdeas", "putIdeaStage", "acceptIdea", "discardIdea", "makeIdea", "putTicketAssignee", "removeTicketAssignee", "addTicketDependency", "removeTicketDependency", "removeTicketRelated", "markTicketImpediment", "clearTicketImpediment", "markTicketEarlyStart", "clearTicketEarlyStart",
    "importTickets", "openConversation", "sendConversationMessage", "updateConversationDraft", "findPlacement", "getPlacementDecision", "getElaboration",
    "createTicketFromConversation", "listConversations", "getConversation", "removeConversation", "getConversationPreview",
    ...GITHUB_NAMES,
    ...(data.linear ? [] : LINEAR_NAMES),
    ...MCP_NAMES,
    "getAiConsent", "acceptAiConsent", "withdrawAiConsent",
    "createTestPerson", "deactivateTestPerson", "reactivateTestPerson",
    ...SUMMARY_NAMES,
    "draftTicketDescription",
    "createTicketComment", "updateComment", "removeComment",
    "createContribution", "updateContribution", "removeContribution", "putContributionPerson", "removeContributionPerson",
    "listProjectLabels", "createProjectLabel", "updateProjectLabel", "removeProjectLabel", "changeTicketLabels",
    "getConversationView", "getTicketConversationView", "openTicketConversation", "openGeneralConversation", "sendChatMessage", "addConversationParticipants", "markConversationRead", "clearConversationMessages",
  ] as const;
  const base = Object.fromEntries(names.map((name) => [name, unexpected(name)])) as unknown as ApiClient;
  let client!: ApiClient;
  const self = () => client;
  return (client = {
    ...base,
    getMe: vi.fn(async () => ok(data.me ?? makeMe())),
    listProjects: vi.fn(async () => ok(data.projects ?? [])),
    listAreas: vi.fn(async () => ok(data.areas ?? [])),
    listTeams: vi.fn(async () => ok(data.teams ?? [])),
    listPeople: vi.fn(async () => ok(data.people ?? [])),
    listTickets: vi.fn(async (projectId: string) => ok(data.tickets?.[projectId] ?? [])),
    // Sem versão: cada pergunta baixa a lista pelo `listTickets` falso (o servidor falso não faz resposta condicional).
    listTicketsIfChanged: vi.fn(async (projectId: string) => changedList(await self().listTickets(projectId))),
    // Atividade vazia por padrão: os testes que não falam dela não mudam (ADR 0040).
    ticketActivity: vi.fn(async (): Promise<ApiResult<ActivityPage>> => ok({ entries: [], before: null, canComment: false })),
    // Sem chat configurado, a árvore de conversas é vazia: o mapa e a barra que a pedem não quebram os testes que não falam dela.
    listConversationTree: vi.fn(async () => ok({ items: [] })),
    ...(data.chat ? data.chat.methods(data.chatAs) : {}),
    ...(data.github ? githubMethods(data) : {}),
    // Sem Linear configurado no teste, a ligação diz `configured: false`: a seção some e os testes que não falam dela não mudam (ADR 0060).
    getLinearConnection: vi.fn(async () => ok<LinearConnection>({ configured: false, connection: null })),
    ...(data.linear ? linearMethods(data) : {}),
    ...(data.mcp ? mcpMethods(data) : {}),
    ...(data.aiConsent ? aiConsentMethods(data) : {}),
    ...(data.summaries ? summaryMethods(data) : {}),
    // Etiquetas (ADR 0065) com as regras da API; sem `labels` no teste, o projeto não tem nenhuma.
    ...labelMethods(data, Object.values(data.tickets ?? {}).flat()),
  });
}

/**
 * Cliente falso com a árvore de tickets em memória, que respeita o contrato da ADR 0034: sem tipo; qualquer ticket é pai
 * possível (só o próprio e os descendentes dele não: 409 `ticket_cycle`); todo ticket tem situação; o progresso conta todos
 * os descendentes e é nulo sem filhos; a situação de quem tem filho que não é ideia sai dos filhos (ADR 0068), e mudá-la à mão é
 * 409 `status_is_derived`; remover ticket com filhos é 409 `ticket_has_children`. As chamadas continuam espiáveis (`vi.fn`).
 */
export function makeTreeClient(data: FakeData = {}): ApiClient {
  const base = makeClient(data);
  const all: TicketSummary[] = Object.values(data.tickets ?? {}).flat().map((entry) => ({ ...entry }));
  const descriptions = new Map<string, string>();
  const find = (id: string) => all.find((entry) => entry.id === id);
  const childrenOf = (id: string) => all.filter((entry) => entry.parentId === id);
  const descendantsOf = (id: string): TicketSummary[] => childrenOf(id).flatMap((child) => [child, ...descendantsOf(child.id)]);
  /** A raiz de ideia em que o ticket está (ele próprio ou um ancestral), se houver (ADR 0042). */
  const ideaRootOf = (entry: TicketSummary): TicketSummary | undefined => {
    for (let at: TicketSummary | undefined = entry; at; at = at.parentId === null ? undefined : find(at.parentId)) if (at.idea?.root === true) return at;
    return undefined;
  };
  const withProgress = (entry: TicketSummary): TicketSummary => {
    const root = ideaRootOf(entry);
    const idea = root === undefined ? null : root.id === entry.id ? entry.idea : { root: false as const, rootId: root.id, rootKey: root.key };
    // Ideias não entram na conta (ADR 0042): `ideas` conta as raízes abaixo.
    const below = descendantsOf(entry.id).filter((item) => ideaRootOf(item) === undefined);
    const ideas = descendantsOf(entry.id).filter((item) => item.idea?.root === true).length;
    // Lugar na fila (ADR 0068), da árvore e da situação de AGORA, como o servidor (a situação dos pais já vem da conta, `derive`): pai
    // (filho que não é ideia), ideia e finalizado não têm; o resto é livre. O falso não guarda dependências: "próximo" ou "esperando"
    // dito pelo teste fica enquanto o ticket tem lugar.
    const finished = entry.status === "done" || entry.status === "cancelled";
    const place = below.length > 0 || idea !== null || finished ? null : entry.place === "early" || entry.place === "next" || entry.place === "waiting" ? entry.place : "free";
    if (below.length === 0 && ideas === 0) return { ...entry, idea, place, progress: null };
    const excluded = below.filter((item) => item.status === "cancelled").length;
    return { ...entry, idea, place, progress: { done: below.filter((item) => item.status === "done").length, total: below.length - excluded, excluded, ...(ideas > 0 ? { ideas } : {}) } };
  };
  const detail = (entry: TicketSummary): TicketDetail => ({
    ...withProgress(entry),
    canTriageIdea: data.canTriageIdea ?? true,
    ...(entry.agentWork ? { agentWork: { by: data.agentWorkBy ?? { id: "person-1", displayName: "Ana", avatarUrl: null }, ...entry.agentWork }, canEndAgentWork: data.canEndAgentWork ?? true } : {}),
    description: descriptions.get(entry.id) ?? "",
    effectivePriority: effectiveOf(entry),
    mentionedBy: [], dependsOn: [], blocks: [], related: [],
    contributions: [], canEditContributions: true,
    createdByPersonId: "person-1",
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
  });
  /** A prioridade que vale (ADR 0047): a própria, ou a do ancestral mais próximo diferente de 0. */
  const effectiveOf = (entry: TicketSummary): NonNullable<TicketDetail["effectivePriority"]> => {
    for (let at: TicketSummary | undefined = entry; at; at = at.parentId === null ? undefined : find(at.parentId)) {
      if ((at.priority ?? 0) !== 0) return { value: at.priority ?? 0, from: { id: at.id, key: at.key } };
    }
    return { value: 0, from: null };
  };
  const conflict = (code: string) => failed("conflict", code);
  /** A situação de quem tem filho que não é ideia sai dos filhos (ADR 0068): refaz os tickets dados e os ancestrais, pela regra do domínio. */
  const derive = (...starts: (string | null | undefined)[]) => {
    const ids = new Set<string>();
    for (const start of starts) for (let at = start ? find(start) : undefined; at && !ids.has(at.id); at = at.parentId === null ? undefined : find(at.parentId)) ids.add(at.id);
    const nodes = all.map((entry) => ({ id: entry.id, parentId: entry.parentId, status: entry.status, ideaStage: entry.idea?.root === true ? entry.idea.stage : null }));
    for (const [id, status] of deriveParentStatuses(nodes, [...ids])) {
      const entry = find(id);
      if (entry) entry.status = status;
    }
  };
  const isDerived = (entry: TicketSummary) => ideaRootOf(entry) === undefined && childrenOf(entry.id).some((child) => child.idea?.root !== true);

  let client!: ApiClient;
  const self = () => client;
  return (client = {
    ...base,
    listTickets: vi.fn(async (projectId: string) => ok(all.filter((entry) => entry.projectId === projectId).map(withProgress))),
    listTicketsIfChanged: vi.fn(async (projectId: string) => changedList(await self().listTickets(projectId))),
    getTicket: vi.fn(async (id: string) => {
      const entry = find(id);
      return entry ? ok(detail(entry)) : failed("not_found");
    }),
    endAgentWork: vi.fn(async (id: string) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      delete entry.agentWork;
      return ok(detail(entry));
    }),
    createTicket: vi.fn(async (projectId, body) => {
      const number = Math.max(0, ...all.filter((entry) => entry.projectId === projectId).map((entry) => entry.number)) + 1;
      const entry = makeTicket(`new-${projectId}-${number}`, projectId, number, body.title, { parentId: body.parentId ?? null, status: body.status ?? "todo", ...(body.idea ? { idea: { root: true as const, stage: "new" as const } } : {}) });
      all.push(entry);
      if (body.description) descriptions.set(entry.id, body.description);
      derive(entry.parentId);
      return ok(detail(entry));
    }),
    createTicketFromConversation: vi.fn(async (id: string, body) => {
      const parent = body.parentId === null ? null : find(body.parentId);
      if (body.parentId !== null && !parent) return failed("not_found");
      const projectId = data.conversations?.[id]?.projectId ?? parent?.projectId ?? data.projects?.[0]?.id ?? "";
      const conversation = data.conversations?.[id] ?? makeConversation(id, projectId);
      const nextNumber = () => Math.max(0, ...all.filter((entry) => entry.projectId === projectId).map((entry) => entry.number)) + 1;
      let parentId = body.parentId;
      if (body.group) {
        const group = makeTicket(`group-${projectId}-${nextNumber()}`, projectId, nextNumber(), body.group.title, { parentId: body.parentId });
        all.push(group);
        if (body.group.description) descriptions.set(group.id, body.group.description);
        for (const ticketId of body.group.ticketIds) {
          const moved = find(ticketId);
          if (moved) moved.parentId = group.id;
        }
        parentId = group.id;
      }
      const number = nextNumber();
      const entry = makeTicket(`new-${projectId}-${number}`, projectId, number, conversation.draft?.title ?? "Novo ticket", { parentId });
      all.push(entry);
      if (conversation.draft?.description) descriptions.set(entry.id, conversation.draft.description);
      derive(parentId, body.parentId);
      return ok({ conversation: { ...conversation, status: "ticket_created" as const, createdTicketId: entry.id }, ticket: detail(entry), children: [], warnings: [] });
    }),
    updateTicket: vi.fn(async (id, body) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      if (body.parentId !== undefined) {
        for (let at = body.parentId; at !== null; at = find(at)?.parentId ?? null) if (at === id) return conflict("ticket_cycle");
      }
      if (body.status !== undefined && ideaRootOf(entry)) return conflict("ticket_in_idea");
      if (body.status !== undefined && body.status !== entry.status && isDerived(entry)) return conflict("status_is_derived");
      const before = entry.parentId;
      if (body.title !== undefined) entry.title = body.title;
      if (body.description !== undefined) descriptions.set(id, body.description);
      if (body.parentId !== undefined) entry.parentId = body.parentId;
      if (body.status !== undefined) entry.status = body.status;
      if (body.priority !== undefined) entry.priority = body.priority;
      if (body.dueDate !== undefined) entry.dueDate = body.dueDate;
      if (body.status !== undefined || body.parentId !== undefined) derive(entry.parentId, before);
      return ok(detail(entry));
    }),
    /** A lista de ideias do projeto, calculada da árvore de agora: estágio, depois o mais antigo, como a API. */
    listIdeas: vi.fn(async (projectId: string) => {
      const order = { ready: 0, refining: 1, new: 2, discarded: 3 } as const;
      const pathOf = (entry: TicketSummary): string[] => {
        const path: string[] = [];
        for (let at = entry.parentId === null ? undefined : find(entry.parentId); at; at = at.parentId === null ? undefined : find(at.parentId)) path.unshift(at.title);
        return path;
      };
      const createdAt = (entry: TicketSummary) => data.ideaCreatedAt?.[entry.id] ?? "2026-11-20T10:00:00.000Z";
      const roots = all.filter((entry) => entry.projectId === projectId && entry.idea?.root === true);
      roots.sort((a, b) => order[(a.idea as { stage: keyof typeof order }).stage] - order[(b.idea as { stage: keyof typeof order }).stage] || createdAt(a).localeCompare(createdAt(b)) || a.number - b.number);
      return ok(roots.map((entry) => ({ id: entry.id, number: entry.number, local: entry.local, key: entry.key, title: entry.title, stage: (entry.idea as { stage: IdeaStage }).stage, path: pathOf(entry), createdAt: createdAt(entry) })));
    }),
    putIdeaStage: vi.fn(async (id: string, body) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      if (entry.idea?.root !== true) return conflict("ticket_not_idea");
      entry.idea = { root: true, stage: body.stage };
      return ok(detail(entry));
    }),
    acceptIdea: vi.fn(async (id: string) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      if (data.canTriageIdea === false) return failed("forbidden");
      if (entry.idea?.root !== true) return conflict("ticket_not_idea");
      entry.idea = null;
      derive(entry.parentId, entry.id, ...descendantsOf(id).map((item) => item.id));
      return ok(detail(entry));
    }),
    discardIdea: vi.fn(async (id: string) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      if (data.canTriageIdea === false) return failed("forbidden");
      if (entry.idea?.root !== true) return conflict("ticket_not_idea");
      entry.idea = { root: true, stage: "discarded" };
      return ok(detail(entry));
    }),
    makeIdea: vi.fn(async (id: string) => {
      const entry = find(id);
      if (!entry) return failed("not_found");
      if ([entry, ...descendantsOf(id)].some((item) => item.status === "in_progress" || item.status === "in_review" || item.status === "done")) return conflict("ticket_has_work");
      entry.idea = { root: true, stage: "new" };
      derive(entry.parentId);
      return ok(detail(entry));
    }),
    removeTicket: vi.fn(async (id: string) => {
      if (!find(id)) return failed("not_found");
      if (childrenOf(id).length > 0) return conflict("ticket_has_children");
      const parentId = find(id)?.parentId ?? null;
      all.splice(all.findIndex((entry) => entry.id === id), 1);
      derive(parentId);
      return ok(undefined);
    }),
    ...labelMethods(data, all),
  });
}

/**
 * Etiquetas por projeto (ADR 0065) em memória, com as regras da API: nome limpo pelo domínio e único pela chave, 200 por projeto,
 * 20 por ticket sobre o conjunto final, pôr pelo nome reusa a de mesma chave, ordem por chave do nome e depois id.
 */
function labelMethods(data: FakeData, all: TicketSummary[]) {
  const lists = new Map<string, Label[]>(Object.entries(data.labels ?? {}).map(([projectId, labels]) => [projectId, labels.map((label) => ({ ...label }))]));
  const script = (data.labelScript ??= []);
  let created = 0;
  const listOf = (projectId: string): Label[] => {
    let list = lists.get(projectId);
    if (!list) lists.set(projectId, (list = []));
    return list;
  };
  const order = (a: Label, b: Label) => labelNameKey(a.name).localeCompare(labelNameKey(b.name)) || a.id.localeCompare(b.id);
  const counted = (projectId: string, label: Label): ProjectLabel => ({ ...label, ticketCount: all.filter((entry) => entry.projectId === projectId && (entry.labels ?? []).some((own) => own.id === label.id)).length });
  /** O próximo passo do roteiro: segura, falha ou segue. */
  const step = async (): Promise<ApiResult<never> | null> => {
    const next = script.shift() ?? "ok";
    if (next === "ok") return null;
    if ("hold" in next) {
      await next.hold;
      return null;
    }
    return failed(...next.error);
  };
  const make = (projectId: string, name: string, color?: Label["color"]): Label => {
    created += 1;
    const label = { id: `label-${projectId}-${created}`, name, color: color ?? defaultLabelColor(name) };
    listOf(projectId).push(label);
    listOf(projectId).sort(order);
    return label;
  };
  return {
    listProjectLabels: vi.fn(async (projectId: string) => ok([...listOf(projectId)].sort(order).map((label) => counted(projectId, label)))),
    createProjectLabel: vi.fn(async (projectId: string, body: { name: string; color?: Label["color"] }) => {
      const problem = await step();
      if (problem) return problem;
      const name = cleanLabelName(body.name);
      if (name === null) return failed("invalid", "label_name_invalid");
      if (listOf(projectId).some((label) => labelNameKey(label.name) === labelNameKey(name))) return failed("conflict", "label_name_taken");
      if (listOf(projectId).length >= LABELS_PER_PROJECT) return failed("conflict", "label_limit_project");
      return ok(counted(projectId, make(projectId, name, body.color)));
    }),
    updateProjectLabel: vi.fn(async (projectId: string, labelId: string, body: { name?: string; color?: Label["color"] }) => {
      const problem = await step();
      if (problem) return problem;
      const label = listOf(projectId).find((entry) => entry.id === labelId);
      if (!label) return failed("not_found", "label_not_found");
      if (body.name !== undefined) {
        const name = cleanLabelName(body.name);
        if (name === null) return failed("invalid", "label_name_invalid");
        if (listOf(projectId).some((entry) => entry.id !== labelId && labelNameKey(entry.name) === labelNameKey(name))) return failed("conflict", "label_name_taken");
        label.name = name;
      }
      if (body.color !== undefined) label.color = body.color;
      listOf(projectId).sort(order);
      for (const entry of all) entry.labels = (entry.labels ?? []).map((own) => (own.id === labelId ? { ...label } : own)).sort(order);
      return ok(counted(projectId, label));
    }),
    removeProjectLabel: vi.fn(async (projectId: string, labelId: string) => {
      const problem = await step();
      if (problem) return problem;
      const list = listOf(projectId);
      const at = list.findIndex((entry) => entry.id === labelId);
      if (at < 0) return failed("not_found", "label_not_found");
      let ticketsAffected = 0;
      for (const entry of all) {
        if (!(entry.labels ?? []).some((own) => own.id === labelId)) continue;
        entry.labels = (entry.labels ?? []).filter((own) => own.id !== labelId);
        ticketsAffected += 1;
      }
      list.splice(at, 1);
      return ok({ ticketsAffected });
    }),
    changeTicketLabels: vi.fn(async (id: string, body: { add?: ({ labelId: string } | { name: string })[]; remove?: string[] }) => {
      const problem = await step();
      if (problem) return problem;
      const entry = all.find((ticket) => ticket.id === id);
      if (!entry) return failed("not_found");
      const list = listOf(entry.projectId);
      const removing = new Set(body.remove ?? []);
      if ([...removing].some((labelId) => !list.some((label) => label.id === labelId))) return failed("not_found", "label_not_found");
      const adding: (Label | string)[] = [];
      for (const ref of body.add ?? []) {
        if ("labelId" in ref) {
          const label = list.find((entry) => entry.id === ref.labelId);
          if (!label) return failed("not_found", "label_not_found");
          adding.push(label);
          continue;
        }
        const name = cleanLabelName(ref.name);
        if (name === null) return failed("invalid", "label_name_invalid");
        adding.push(list.find((label) => labelNameKey(label.name) === labelNameKey(name)) ?? name);
      }
      const finalIds = new Set((entry.labels ?? []).map((label) => label.id).filter((labelId) => !removing.has(labelId)));
      const newNames = new Set<string>();
      for (const item of adding) {
        if (typeof item === "string") newNames.add(labelNameKey(item));
        else finalIds.add(item.id);
      }
      if (finalIds.size + newNames.size > LABELS_PER_TICKET) return failed("conflict", "label_limit_ticket");
      if (list.length + newNames.size > LABELS_PER_PROJECT) return failed("conflict", "label_limit_project");
      for (const item of adding) {
        if (typeof item !== "string") continue;
        const existing = list.find((label) => labelNameKey(label.name) === labelNameKey(item));
        finalIds.add((existing ?? make(entry.projectId, item)).id);
      }
      entry.labels = list.filter((label) => finalIds.has(label.id)).map((label) => ({ ...label })).sort(order);
      return ok({ labels: entry.labels.map((label) => ({ ...label })) });
    }),
  };
}
