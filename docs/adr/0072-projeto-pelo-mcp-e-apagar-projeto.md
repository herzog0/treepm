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
