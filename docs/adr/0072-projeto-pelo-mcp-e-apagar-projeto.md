# 0072 — Projeto pelo MCP: ler, editar, arquivar e apagar

- **Data:** 2026-11-30
- **Situação:** pedido de Teodoro em 2026-11-30 (`TREEPM-609`): "implementa a funcionalidade de exclusão de projeto, edição, tudo que for necessário de projeto no servidor de MCP". O desenho abaixo é da coordenação, por delegação. Completa a [ADR 0043](0043-agentes-nos-tickets-mcp-com-escrita-e-marcador.md) e a [ADR 0062](0062-mcp-completo-para-a-ia-local.md).

## Contexto

- O MCP trabalha os tickets de um projeto, mas não toca no projeto: não lê o nome, não renomeia, não arquiva.
- O produto não apaga projeto, só arquiva. Um projeto importado errado fica para sempre, arquivado.
- Em 2026-11-30 um projeto foi refeito por fora (ADR 0071) e o antigo precisava sair. Não havia como.

Apagar um projeto é a ação mais destrutiva do produto. Um agente com token de escrita trabalha sozinho por horas; a proteção não pode depender só de ele não errar.

## Decisão

### 1. Alcance novo no token: "administrar o projeto"

- O token ganha um terceiro alcance, independente de `scope` e de "pessoas e conversas": **administrar o projeto**. Nasce desligado, é escolhido ao criar o token e não muda depois.
- Só pode ser pedido junto com escrita, e só por quem pode administrar o projeto pela tela.
- As ferramentas que mudam o projeto só existem para token com esse alcance. Token de escrita comum continua sem poder renomear, arquivar ou apagar.
- A tela de criar token ganha a caixa, com o aviso de que o token poderá apagar o projeto. Três idiomas.

### 2. Ferramentas

| Ferramenta | Token | O que faz |
|---|---|---|
| `get_project` | qualquer | Chave, nome, visibilidade, se está arquivado, data de criação e contagem de tickets. |
| `update_project` | administrar | Muda o nome, a visibilidade ou ambos, com as regras da tela. A chave não muda. |
| `archive_project` | administrar | Arquiva. As outras ferramentas de escrita passam a recusar, como a tela. |
| `unarchive_project` | administrar | Desarquiva. |
| `delete_project` | administrar | Apaga o projeto e tudo o que é dele. Ver item 3. |

- Todas agem como a pessoa dona do token, com as permissões dela conferidas a cada chamada, como as demais.
- As ferramentas de administrar e as de leitura continuam funcionando com o projeto arquivado. É preciso, porque apagar exige o projeto arquivado.
- O nome do projeto passa a sair pelo MCP em `get_project`. O cliente é a IA que a própria pessoa conectou; a regra de não mandar o nome do projeto aos provedores de IA do aplicativo (ADR 0056) não muda.

### 3. Apagar

- **Dois passos.** Só se apaga projeto arquivado. `delete_project` num projeto ativo é recusado com erro próprio, que diz para arquivar antes.
- **Confirmação.** A chamada leva `confirmKey`, que precisa ser igual à chave do projeto.
- **O que some:** o projeto, os tickets, comentários, conversas dos tickets, dependências, etiquetas, vínculos e rodadas de importação, vetores, resumos, marcas de agente e os tokens do projeto, inclusive o que fez a chamada. Não há cópia nem lixeira.
- **O que fica:** um registro na organização dizendo quem apagou, quando, a chave do projeto e quantos tickets havia. Sem título nem texto.
- **A chave fica livre** para um projeto novo.
- A API ganha `DELETE /projects/:id` com as mesmas regras (arquivado, permissão de administrar, chave de confirmação no corpo). A tela ainda não ganha o botão.

### 4. O que não muda

- Nada novo vai a provedor de IA.
- Os limites por minuto do MCP valem para as ferramentas novas.

## Fora deste recorte (viram tickets)

- Criar e listar projetos pelo MCP: o token é de um projeto; isso pede um ponto de entrada da organização (`TREEPM-613`).
- Botão de apagar projeto na tela (`TREEPM-614`).
- Cópia automática antes de apagar.

## Consequências

- Passa a existir uma ação irreversível no produto. As proteções são: alcance próprio no token, permissão da pessoa, projeto arquivado antes, e a chave digitada.
- Há migration (`0052`): o alcance no token, a permissão de apagar no banco e o registro do que foi apagado. Aplicada antes do código.

## Como ficou

Implementado na branch `feat/mcp-projeto` (2026-11-30).

- **Banco (migration `0052_project_admin_and_delete`).**
  - `access_tokens.project_admin`, falso por padrão, com o check `access_tokens_project_admin_check` (só junto com `scope = 'write'`). Fica fora da concessão de UPDATE por coluna, como `scope` e `people`: não muda depois de criado.
  - A chave estrangeira `project_external_sources → projects` passou de RESTRICT para CASCADE. A ligação com o time do Linear é de um projeto só (chave primária org+projeto); sair junto libera o time para ser ligado de novo. As outras tabelas ligadas a projeto ou a ticket já eram CASCADE ou SET NULL, conferidas pelo catálogo. A FK do pai do ticket continua RESTRICT, e mesmo assim a cascata do projeto apaga a árvore inteira (testado com pai, filho e neto).
  - O papel da aplicação já tinha DELETE em `projects`, com a política de organização. As cascatas rodam como dono da tabela, então não foi preciso dar DELETE nas tabelas filhas.
  - `activity_events` não tem chave estrangeira e guarda nome do projeto e título de ticket no payload. Para não sobrar texto, o gatilho `projects_delete_activity` (BEFORE DELETE em `projects`, SECURITY DEFINER, filtrado pela organização do projeto) apaga os eventos do projeto e dos tickets dele. Isso inclui os tickets já removidos antes, achados pela chave `<CHAVE>-<n>` em `payload.key` de algum evento deles; `ticket.deleted` guarda o título. O papel da aplicação continua sem DELETE em `activity_events`. É a única exceção ao "o registro só cresce", e só vale ao apagar um projeto.
  - Proteções da busca pela chave:
    - evento cujo assunto ainda é um ticket vivo de outro projeto da organização nunca sai (cobre a chave de projeto trocada por SQL);
    - só conta a chave em `payload.key`; citações em outros campos (`dependsOnKey`, `relatedKey`) não levam o evento;
    - a busca só roda quando a chave do projeto tem o formato de chave (`^[A-Z][A-Z0-9]{1,9}$`), porque ela entra numa expressão regular;
    - a função roda com `search_path = public, pg_temp`.
    Testado também com chave reutilizada: apagar, criar outro projeto com a mesma chave e apagar de novo não leva evento de terceiros.
  - `deleted_projects`: organização, id do projeto que existia, chave, número de tickets, quem apagou (FK RESTRICT para `people`, como `activity_events`) e quando. Sem nome, título ou texto. RLS forçado; o papel da aplicação só tem SELECT e INSERT.
- **Thread no "Meu chat" sobre um ticket do projeto.** Uma thread aberta no chat geral com um ticket como assunto tem `ticket_id`, então sai junto com o ticket (a mensagem que a abriu fica no chat geral). Isso já acontecia ao apagar um ticket; apagar o projeto segue o mesmo caminho.
- **O que fica: thread de criação de ticket no "Meu chat" que não chegou a criar ticket.** Ela não tem ticket e é da pessoa, então continua existindo e passa a aparecer como descartada, com o título dela e a mensagem que a abriu no chat geral. O rascunho (título e descrição) e o diálogo com o assistente moram na conversa de novo ticket (`ticket_conversations` e as mensagens dela), que é do projeto: saem junto com ele, pela cascata que já existia. Testado em `project-delete-0052.test.ts`.
- **API.**
  - A regra de mudar o projeto saiu do controlador para `ProjectAdminService` (`apps/api/src/projects/project-admin.service.ts`, no `ProjectsModule`), usado pela rota e pelo MCP.
  - `DELETE /projects/:id` com corpo `{ confirmKey }`. Respostas: 204; 409 `project_not_archived`; 409 `confirm_key_mismatch`; 403 para quem não administra; 404 para quem não enxerga. A chave de confirmação é comparada exatamente, sem tirar espaços nem mudar maiúsculas, igual na rota e no MCP.
  - As recusas (projeto ativo, chave errada) saem antes de travar qualquer linha: uma recusa não segura o projeto. Depois, trava os tickets e a linha do projeto (ordem da ADR 0046) e confere arquivado e chave de novo, já com a trava.
  - Projeto apagado por outra transação enquanto uma mudança esperava a trava (renomear, mudar visibilidade, arquivar, desarquivar): a resposta é 404, não 500.
  - Criar token aceita `projectAdmin`: 400 sem `scope: "write"` e 403 `project_admin_forbidden` para quem não administra o projeto. A saída do token, a lista e o evento `access_token.created` mostram o alcance.
- **MCP** (`apps/api/src/mcp/mcp-project-tools.ts`).
  - `get_project` existe para todo token. Devolve `key`, `name`, `visibility`, `archived`, `archivedOn`, `createdOn` e `ticketCount`.
  - As datas saem como dia (`YYYY-MM-DD`): o MCP não devolve horário de registro de linha, regra já coberta pela varredura de `mcp-tools.test.ts`.
  - `update_project`, `archive_project`, `unarchive_project` e `delete_project` só são registradas com escrita efetiva (token `write` e chave de escrita da organização) e com o alcance. Passam pelo caminho comum das escritas: conferência fresca no Clerk, pessoa ativa, papéis relidos e origem `mcp`. Entram em `WRITE_TOOL_NAMES`, então contam nos limites por minuto.
  - Depois de `delete_project`, os tokens do projeto somem com ele, e a chamada seguinte recebe 401.
- **Tela.** Na criação do token, a caixa "Administrar o projeto" aparece só com "Leitura e escrita", com o aviso de que o token poderá apagar o projeto. A lista de tokens mostra o selo. Textos em pt-BR, en e es-MX.
