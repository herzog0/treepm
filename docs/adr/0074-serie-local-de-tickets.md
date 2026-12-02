# 0074 — Série local: o ticket criado aqui não usa número da origem

- **Data:** 2026-12-02
- **Situação:** pedido de Teodoro em 2026-12-02 (`TREEPM-627`); desenho da coordenação por delegação ("faz o que tiver que fazer e não precisa pedir minha aprovação"); implementado na branch `feat/serie-local` (duas rodadas; ver "Como ficou"). Completa a [ADR 0071](0071-regras-de-classificacao-ao-importar.md) (o número do ticket é o da origem; a importação cria pais) e respeita a [ADR 0034](0034-um-so-tipo-de-ticket-das-folhas-para-o-topo.md) (um só tipo de ticket).

## Contexto

- A ADR 0071 manda o ticket importado ter o número que tem na origem, e manda a importação criar pais (áreas, grupos) e tickets para o que espera gente de fora.
- Esses tickets criados aqui recebiam o próximo número do projeto. Num projeto com 87 issues na origem, os pais ficaram de `ABC-88` em diante.
- Dois defeitos:
  - **Parecem da origem.** Quem conhece a ferramenta de origem lê `ABC-88` como uma issue de lá, e ela não existe. Teodoro: "eu não queria que você inventasse IDs do linear, eu queria que você criasse agrupadores locais".
  - **Colidem.** A origem continua emitindo números. Dias depois ela criou a 88, e o número já estava ocupado aqui por um pai.
- "Criar as issues primeiro, em ordem" (regra da 0071) só acerta o número quando a origem não tem buraco. Uma issue apagada lá desalinha tudo.
- Teodoro ofereceu um tipo novo de nó, "só um agrupador local". A ADR 0034 acabou com o agrupador como tipo a pedido dele ("some agrupador, todo ticket pode ter filhos"), e a ADR 0068 já tirou do pai o trabalho próprio e a situação. Um tipo novo só mudaria a identificação. E nem tudo o que nasce aqui é pai: os tickets do que espera gente de fora são folhas com situação.

## Decisão

### 1. Duas séries de número por projeto

- **Série da origem:** `ABC-12`. É a de sempre.
- **Série local:** `ABC-L3`. Contador próprio do projeto, começando em 1.
- A letra `L` antes do número é o que separa. Nenhuma ferramenta de origem conhecida emite identificador com letra depois do hífen, então a chave local nunca colide com uma issue de lá nem se parece com uma.
- O ticket local é um ticket comum: pode ser pai ou folha, tem situação, dependências, prazo, etiquetas, lugar na fila. Não existe tipo "agrupador". Um pai criado na importação é um ticket local que tem filhos.
- A série não muda o comportamento de nada. Só a chave.

### 2. Quando o projeto tem série local

- O projeto guarda se usa série local. Começa desligado, e projeto sem origem externa continua como é hoje: uma série só.
- Liga sozinho, e não desliga, quando:
  - o primeiro ticket local é criado (item 3);
  - o primeiro ticket é passado para a série local (item 5).
- Com a série local ligada:
  - ticket criado sem número explícito é **local**, venha de onde vier (tela, conversa, lista, MCP);
  - ticket criado com número explícito entra na série da origem com aquele número (item 4).

### 3. Criar ticket local

- Pelo MCP, `create_ticket` aceita `local: true`. Num projeto ainda sem série local, isso a liga.
- Pela tela e pela conversa não há opção: seguem a regra do item 2.

### 4. Criar ticket com o número da origem

- Pelo MCP, `create_ticket` aceita `number`. Só vale em projeto com série local ligada; fora disso, erro `number_requires_local_series`.
- Número já em uso: erro `number_in_use`. Número fora de 1 a 999.999.999: erro de validação (o teto da chave que o MCP lê, nove dígitos).
- Não exige ordem nem sequência: buraco na origem vira buraco aqui.
- `local` e `number` juntos: erro de validação.
- Quem importa cria os pais locais primeiro (o que liga a série) e depois cada issue com o seu número. A regra "issues primeiro, em ordem" da ADR 0071 deixa de ser necessária.

### 5. Passar um ticket para a série local

- Pelo MCP, com token de escrita: `make_ticket_local {key}`. Serve para consertar projeto importado antes desta ADR.
- O ticket ganha o próximo número local e libera o número antigo. O id interno não muda, então pai, filhos, dependências, marcas, comentários e histórico ficam.
- Recusa: ticket já local (`ticket_already_local`); ticket ligado a um item da origem pela importação do produto (`ticket_has_origin`).
- **Nenhuma referência guardada pode passar a apontar para outro ticket.** O número antigo vai ser reusado pela origem. Na mesma transação:
  - a chave antiga é trocada pela nova nas descrições dos tickets do projeto que a citam;
  - idem nas referências de chave guardadas como texto no histórico (por exemplo `causedBy`).
- Comentários e mensagens de conversa não são reescritos: são texto de pessoa. Uma chave antiga citada ali passa a apontar para o ticket que herdar o número. Limite conhecido.
- Fica um evento no histórico do ticket com a chave antiga e a nova.
- Não existe o caminho de volta (local para origem).

### 6. A chave local em todo lugar

A chave `ABC-L3` vale onde `ABC-12` vale:

- menção em descrição, comentário e conversa;
- parâmetros do MCP (`key`, `under`, `parent`, `after`, `dependsOn`) e respostas;
- ferramentas do assistente;
- busca (pela chave e por `L3`);
- histórico;
- ferramenta local de tickets;
- card do mapa, árvore explodida, página do ticket, barra do play, listas.

Vínculo com branch e PR do GitHub pelo nome: vale `abc-l3`, como vale `abc-12`.

Onde o número desempata uma ordem (irmãos, fila, listas), a série da origem vem antes da local, e dentro de cada série vale o número.

O número que sai pelas respostas (`number`) continua existindo; ganha ao lado `local: true|false`. Quem identifica ticket deve usar `key`.

### 7. Tela

- Nenhum desenho novo: a chave local aparece onde a chave aparece.
- Nada de selo "local" nem cor própria. A letra na chave basta.

## O que fica de fora

- **A importação do produto** (ADR 0060) continua dando número em sequência e criando pai numerado para projeto da origem. Passar a usar o número da origem e a série local entra com o trabalho de fazer a importação seguir a ADR 0071. Há um caso a desenhar ali: origem com mais de um time no mesmo projeto, em que o número não é único.
- **Sincronização de volta para a origem:** ticket local nunca é criado na origem. Já era assim para ticket sem vínculo.
- **Reescrever comentários e conversas** na passagem para a série local.
- **Opção na tela** para escolher a série ao criar.

## Consequências

- Num projeto com série local, o ticket que alguém cria à mão sai como `ABC-L9`. É coerente (ele não existe na origem), mas é novidade para quem cria.
- Um pai local que perde todos os filhos vira folha e entra na fila como trabalho. É a regra geral da ADR 0068; quem não quer, apaga o pai vazio.
- A chave deixa de ser "projeto, hífen, número" em todo o código: quem lê ou monta chave passa por um lugar só.

## Como ficou

Implementado na branch `feat/serie-local` (migration `0054_local_series`).

- **Banco.** `tickets.local` (falso = série da origem; todo ticket existente fica nela) e unicidade por organização, projeto, série e número. `projects.uses_local_series` (desligada por padrão) e `projects.next_local_ticket_number` (começa em 1, `check >= 1`). A migration é compatível com o servidor anterior: ele não lê as colunas novas, e o ticket que cria cai na série da origem pelo `DEFAULT`. A migration também dá `UPDATE ("payload")` em `activity_events` ao papel da aplicação, só para a reescrita de chave do item 5 (a tabela era só de inserção).
- **Chave num lugar só.** `packages/domain/src/ticket-key.ts`: `formatTicketKey`, `parseTicketKey`, `ticketKeyNumberText`, `compareTicketNumbers` e `TICKET_KEY_PATTERN`. `scanTicketKeys` (menções), a busca (`L3` acha só a local; `3` acha só a da origem), a ordem dos irmãos, a fila e o play passam por ela. `ticketRefsIn` (nome de branch e PR do GitHub) lê `abc-12` e `abc-l3`.
- **Reserva de número.** `TicketsService.allocateNumbers(tx, project, count, choice)` com `choice` = `auto` (a série do projeto), `local` (liga a série), `origin` (a importação do produto, que não liga nada) ou `{ number }` (número escolhido: `number_requires_local_series`, `number_in_use`; o contador da origem passa do número escolhido). Rota de lista, conversa e `createParentAndMove` usam `auto`.
- **MCP.** `create_ticket` ganha `local` e `number` (`local` com `number` é recusado). Chaves `PROJ-L3` valem em `key`, `parent`, `dependsOn`, `under` e `after`. Nova ferramenta `make_ticket_local` (`TicketsService.makeLocal`): próximo número local, descrições do projeto e chaves guardadas como texto no histórico reescritas na mesma transação (só a chave inteira: `ABC-1` não mexe em `ABC-10`), evento `ticket.made_local` com `previousKey`. Recusas: `ticket_already_local` e `ticket_has_origin`.
- **Respostas.** Onde saía `number`, sai também `local`; `key` sai pronta do servidor. A página de ideias, o resumo do ticket, as listas e o `after` da paginação carregam a série.
- **Tela.** Nenhum desenho novo; a chave pronta do servidor aparece onde a chave aparecia.

### Segunda rodada

- **`ticket_has_origin` confere `TicketExternalRef`** (a ligação do ticket com a issue ou o projeto da origem). A primeira rodada olhava `ExternalItemRef`, que é de comentário, relação e etiqueta.
- **A troca toca a versão do projeto** (ADR 0046): o mapa aberto se atualiza com a chave nova e as descrições reescritas.
- **Textos que guardam a chave e são reescritos na troca:** descrição, título, nota de trabalho do agente, motivo de impedimento, motivo de adiantável e resumo do ramo ("O que entra aqui", `BranchSummary`), além do histórico (`activity_events.payload`). Ficam como estão: comentários, mensagens de conversa e texto de contribuição (texto de pessoa). Decisões de lugar guardadas (`placement_decisions`) guardam só id e número, nunca a chave como texto.
- **Histórico: `UPDATE` só na coluna `payload` de `activity_events`.** A tabela era só de inserção. A regra "nenhuma referência guardada pode passar a apontar para outro ticket" exige reescrever a chave antiga, porque o número antigo volta a ser livre para a origem; sem isso, um evento antigo passaria a apontar para o ticket que herdar o número. O papel da aplicação ganha `UPDATE ("payload")` e nada mais (não `kind`, assunto, autor nem data); a reescrita é por organização e só troca o valor JSON exato `"ABC-12"` (aspas incluídas), então `ABC-123`, `XABC-12` e `ABC-L12` não mudam. O evento `ticket.made_local` guarda a chave antiga de propósito.
- **Pontos que montavam ou liam chave só pelo número, agora pela série:** o contexto do chat (caminho, filhos, dependências, relacionados, ordem), a lista de relacionados da procura, a decisão de lugar guardada (`local` nos candidatos, relacionados, pergunta de dúvida e `parentLocal`; decisão antiga sem o campo lê como da origem), as chaves desconhecidas e as ligações pedidas pelo assistente (`resolveLinks`; a regex do `dependeDe` aceita `L`), a chave da raiz de ideia, a lista de dependências do projeto, o desempate de ramos de código, as chaves dos erros de dependência aberta, a ordem de irmãos em rascunhos e em tickets criados pela conversa, e as consultas da categorização do Linear (inclusive a lista "a conferir", que não lia `local`).
- **Cursor das menções da importação do Linear** (`linkMentions`): agora `série:número`, com a série da origem primeiro; o cursor antigo (só número) vale na série da origem. Antes a consulta nem selecionava `local`, e o ticket local ia para o reconciliador como se fosse da origem.
- **Validação de chave no MCP:** `keyField` das leituras e as chaves das leituras de pessoas e conversas (`list_comments`, `get_ticket_history`) aceitam `L`. Na web, a menção `#ABC-L3` na descrição também.
- **Ferramenta local de tickets:** `--number`, `--parent`, `--depends-on`, `--depends-on-deliver`, `--no-depends-on`, `--subtree`, `--scope` e `--ticket` aceitam `12`, `L3` ou a chave inteira (`ABC-L3`); `ticket-list --json` traz `local` e `parentKey`; o andamento do `summary-regenerate` guarda a referência com a série (arquivo antigo, só números, vale na origem).
- **Resposta do MCP:** as leituras e escritas do MCP identificam o ticket só por `key` (nunca tiveram `number`), então `local` não aparece nelas; a letra `L` da chave é o sinal. `number` e `local` seguem nas rotas HTTP.

**Fora desta entrega:** a importação do produto (ADR 0060) continua dando número em sequência e criando pai numerado, como a seção "O que fica de fora" já diz; a conferência visual das telas com chave local (card, árvore, página, barra do play) não foi feita, só por tipos e testes.
