# 0073 — Ticket adiantável: começar antes da dependência, por marca de IA ou de pessoa

- **Data:** 2026-12-01
- **Situação:** pedido de Teodoro em 2026-12-01 (`TREEPM-617`), decidido com ele em entrevista no mesmo dia. Completa a [ADR 0068](0068-pai-como-agregador-dependencia-em-dois-tipos-e-impedimento.md) (dependência em dois tipos, lugar na fila) e a [ADR 0069](0069-mapa-ordem-cores-de-fila-contagem-e-setas.md) (cores de fila no mapa).

## Contexto

- Um projeto importado chega com quase toda dependência "para começar", porque a origem só tem "bloqueado por". O mapa mostra quase tudo esperando a fundação.
- Na prática o time começa trabalho antes da dependência: constrói a tela contra um contrato simulado e liga no serviço depois; escreve o aplicativo e sobe quando o ambiente existir.
- Trocar a dependência para "para entregar" já resolve um caso por vez, mas mistura duas coisas: o que a origem declarou e o que alguém julgou depois. Teodoro quer ver separado o que foi julgamento, sobretudo o de uma IA: "eu quero que a marca seja explícita de que foi marcado pela IA, porque senão a gente vai se perder".

## Decisão

### 1. Adiantável é uma marca no ticket

- **Adiantável** é o ticket aberto, sem filhos, com espera (dependência "para começar" aberta), que alguém marcou como possível de começar agora e ligar depois.
- A dependência não é tocada. Ela continua "para começar", como veio.
- A marca vale para o ticket inteiro: só se marca quando **todas** as esperas dele são dispensáveis. Não existe "adiantável em parte".
- O lugar na fila só olha as dependências do próprio ticket; a espera de um pai não passa para os filhos (já era assim). A marca segue a mesma regra.
- A marca guarda quem marcou, quando, se veio pelo MCP e o motivo.

### 2. Quem marca

- **A IA, pelo MCP.** Um agente com token de escrita analisa o projeto seguindo uma skill (item 7) e grava a marca. O motivo é obrigatório: uma frase dizendo por que dá para começar e o que fica para ligar depois.
- **Uma pessoa, pela tela.** Quem pode editar o ticket marca. O motivo é opcional.
- **O servidor não chama provedor de IA para isso.** A análise acontece no agente. O aplicativo não tem botão de "analisar".
- Marcar pelo MCP um ticket que uma pessoa já marcou não muda nada: a marca da pessoa fica.

### 3. Tirar a marca e o veto

- Um gesto só, para marca de IA ou de pessoa: **tirar a marca**. Quem pode editar o ticket tira.
- Quando uma **pessoa** tira, o ticket ganha um **veto**: a IA não marca aquele ticket de novo. Marcar pelo MCP um ticket com veto é recusado (`early_start_vetoed`).
- Uma pessoa marcar de novo desfaz o veto.
- Pelo MCP, o agente só tira marca que veio pelo MCP, e isso não cria veto (é a reanálise mudando de ideia).

### 4. Quando a marca cai sozinha

- O ticket ganha dependência "para começar" nova, ou uma dependência dele passa de "para entregar" para "para começar": a marca cai. Ela valia para as esperas que alguém analisou.
- O ticket é concluído ou cancelado: a marca é limpa, como o impedimento.
- O ticket ganha um filho: deixa de ter lugar na fila, e a marca é limpa.
- Quando a última espera fecha, o ticket vira livre. A marca deixa de aparecer; nada precisa ser feito.
- O veto não cai sozinho.

### 5. Lugar na fila, fila de trabalho e fechamento

- O lugar na fila ganha um quarto valor, `early`: tem espera e tem a marca. A ordem de leitura é livre, adiantável, próximo, esperando.
- Para o "próximo", um alvo adiantável **não** conta como livre: ninguém garante que ele termina.
- A fila de trabalho (tela e `get_work_queue`) lista os adiantáveis depois dos livres, com o lugar na fila em cada item, para um agente saber o que está pegando.
- Concluir um ticket marcado com espera aberta é recusado: `409 ticket_started_early_has_open_dependencies`, com as chaves que faltam. Ele fica em andamento até ligar. Cancelar continua livre.
- Limite conhecido: sem a marca, o produto já deixa concluir com espera aberta. Tirar a marca e concluir passa. O gesto fica no histórico, e mudar a regra geral é outro assunto.

### 6. Tela e mapa

- No ticket: a marca com quem marcou, quando e o motivo; o botão de marcar ou tirar; o aviso de veto, quando houver.
- No histórico: marcou, tirou, caiu por dependência nova. O que veio pelo MCP leva o selo "pelo MCP" que já existe.
- No mapa e na árvore explodida: o adiantável tem a cor do livre e um contorno próprio (não tracejado, que já é do cancelado). Quando a marca veio pelo MCP, o card mostra também ✦, o símbolo que o produto já usa para o que é do assistente.
- Nada da interação aprovada do mapa muda; a marca se soma.

### 7. MCP e skill

- Ferramentas novas, só com token de escrita: `mark_early_start` (ticket, motivo) e `clear_early_start` (ticket).
- A leitura do ticket, as listas e a fila passam a trazer o lugar `early`, se a marca veio pelo MCP, e se há veto. Isso basta para o agente não remarcar o que foi vetado.
- A skill `tpm-adiantaveis` mora no repositório, em `skills/`, e muda no mesmo PR quando uma ferramenta muda. Toda skill do projeto tem o prefixo `tpm`.
- O critério que a skill aplica, por espera:
  - **vale** quando o outro ticket produz algo sem o qual não dá para escrever a primeira linha e que não dá para simular: a fundação do mesmo código, um contrato ainda indefinido, uma decisão em aberto;
  - **é dispensável** quando o que falta é ambiente, deploy, integração real, ou um serviço cujo contrato já está descrito o bastante para construir contra um substituto;
  - na dúvida, vale.

### 8. Dados

- O motivo escrito pela IA chegou pelo MCP e volta pelo MCP.
- O motivo escrito por uma pessoa é texto novo de pessoa, como o motivo do impedimento: não sai pelo MCP nem vai ao assistente até Teodoro autorizar (`TREEPM-623`). O assistente e o MCP recebem só o fato.
- O nome de quem marcou só sai pelo MCP com o alcance "pessoas e conversas".

## Alternativas descartadas

- **Trocar a dependência para "para entregar".** É o mecanismo que já existe, e a pessoa continua podendo usá-lo. Descartado como resposta porque apaga a diferença entre o que a origem declarou e o que foi julgado depois.
- **A IA propõe e uma pessoa aprova.** Descartado por Teodoro: a marca entra direto e a pessoa tira o que discordar.
- **Análise no servidor, com botão.** Descartado: o critério fica num texto que muda sem deploy, e o produto ganha menos mecanismo.
- **Só a IA marca.** Descartado por Teodoro: a pessoa também faz um passe pelos tickets, e o histórico diz quem marcou.

## Consequências

- O mapa passa a ter um estado que é julgamento, não fato. Por isso ele é visível como tal, e some com um gesto.
- Haverá tickets em andamento esperando só a ligação. Uma situação própria para isso fica para quando o mapa mostrar que precisa.
- A qualidade das marcas depende do texto dos tickets e do agente que rodou a skill.

## Em aberto (viram tickets)

- Motivo escrito por pessoa sair pelo MCP e ir ao assistente (`TREEPM-623`).

## Como ficou

- **Banco** (migration `0053_early_start`): no ticket, `early_start_person_id`, `early_start_at`, `early_start_via_mcp` e `early_start_reason` (a marca) e `early_start_veto_person_id` e `early_start_veto_at` (o veto). CHECKs: quem, quando e a origem andam juntos e o motivo só existe com a marca; a marca vinda pelo MCP tem motivo; o motivo tem de 1 a 1000 caracteres com algo além de espaço; o veto anda junto; marca e veto não convivem. Chaves estrangeiras para `people` na mesma organização. Sem GRANT novo (o papel da aplicação já atualiza `tickets`; RLS por `org_id`).
- **Domínio**: `QUEUE_PLACES` ganhou `early`, na ordem livre, adiantável, próximo, esperando. `TicketNode.earlyStart` leva a marca. `queuePlaces` e a árvore explodida dão `early` a quem tem espera aberta e a marca; o alvo adiantável não conta como livre para o "próximo". `workQueue` aceita os adiantáveis e os põe depois dos livres; em cada grupo, a ordem de antes.
- **SQL**: `QUEUE_PLACE_SQL` dá `early` antes de conferir o "próximo"; o `sql-oracle` põe marcas em um de cada cinco tickets (inclusive livres, pais, ideias e finalizados) e confere memória e SQL.
- **API**: `PUT /tickets/:id/early-start` (corpo `{ reason? }`, vazio = sem motivo) e `DELETE /tickets/:id/early-start`, pelo mesmo caminho de serviço que o MCP (`markEarlyStart`, `clearEarlyStart`; a origem sai de `principal.via`). Recusas: `ticket_finished`, `early_start_not_waiting` (só marca quem tem lugar `next`, `waiting` ou `early`), `early_start_vetoed` (MCP com veto), `early_start_by_person` (MCP tirando marca de pessoa). Concluir o adiantável com espera aberta: `409 ticket_started_early_has_open_dependencies` com `details.keys`.
- **Quedas automáticas** (`clearEarlyStarts`, um caminho só, com evento `ticket.early_start_cleared` e `automatic`): dependência "para começar" nova ou troca de "para entregar" para "para começar" (`cause: "dependency"`, em `linkDependency` e na importação do Linear); concluir ou cancelar (`finished`, na tela, na conta do pai e na reimportação do Linear); ganhar filho (`child`, dentro de `deriveStatuses`, por onde passam a criação, a mudança de pai, o agrupamento e a importação). O veto não cai.
- **Leituras**: o detalhe traz `earlyStart` (quem, quando, `viaMcp`, motivo; só com o lugar `early`) e `earlyStartVeto`; o resumo do mapa traz `earlyStartViaMcp`. O histórico tem `early_start_marked` e `early_start_cleared` com `cause` (`removed`, `dependency`, `finished`, `child`); o motivo não vai ao evento.
- **MCP**: `mark_early_start` (chave e motivo obrigatório) e `clear_early_start`, só com escrita. `get_ticket` traz `place` com `early`, `early_start` (`by: mcp | person` e o motivo só quando veio pelo MCP) e `early_start_vetoed`; as listas e a fila trazem `early_start` (`mcp`, `person` ou nulo) e `early_start_vetoed`; cada item de `get_work_queue` traz `place` (`free` ou `early`). O histórico do MCP traz os dois eventos, sem motivo. O assistente lê o lugar `early` como fato; o motivo não vai a ele. O nome de quem marcou não sai pelo MCP nesta fatia.
- **Tela**: na página do ticket, "Marcar como adiantável" fica em "Mais ações" (quem edita, com lugar `next` ou `waiting`; motivo opcional); a linha "Adiantável" mostra o motivo, quem marcou, quando, o selo "pelo MCP" e "Tirar a marca"; o aviso de veto aparece no ticket que ainda tem lugar na fila e está sem marca. O histórico mostra marcou, tirou, caiu por dependência nova, limpa ao concluir ou cancelar e limpa ao ganhar item. A fila não é desenhada como lista na tela: ela alimenta "Próximo ticket para trabalhar" e o modo play, e a barra do play mostra o grupo "Adiantáveis" quando o passo é um adiantável.
- **Mapa e árvore explodida**: o adiantável a fazer tem a cor do livre e um quadro contínuo e fino por dentro da borda do card (não tracejado, não animado, sem usar o contorno da seleção), em todos os níveis de zoom e no card de detalhe; ✦ quando a marca veio pelo MCP. A legenda ganhou a linha do contorno. Em andamento, o card mostra só a situação. Nenhuma interação mudou.
- **Revisão independente (rodada 2)**:
  - **Linear**: a reimportação não conclui o adiantável com espera "para começar" aberta. Ele entra na mesma regra da dependência "para entregar" aberta: fica como está, em desvio (reavaliado em toda reimportação), e a marca não é limpa. Quando a espera fecha, a rodada seguinte conclui e a conclusão limpa a marca. Cancelar continua livre.
  - **Marca guardada sem aparecer**: a marca fica no banco, sem aparecer, quando o ticket vira ideia, entra numa ideia ou a última espera fecha (o lugar deixa de ser `early`). Ela volta a valer se a ideia for aceita (sem filho) ou o alvo for reaberto. Aceitar uma ideia que está DENTRO do adiantável é ganhar filho: a marca cai (`cause: "child"`).
  - **MCP**: `list_tickets`, `search_tickets` e as listas de relações trazem `place` (`free`, `early`, `next`, `waiting` ou nulo), como `get_ticket`. As descrições de `get_ticket` e de `get_work_queue` contam o lugar `early` e a ordem (livres, depois adiantáveis).
  - **Uma regra só**: o resumo da consulta (MCP e assistente) tira o lugar de `readBranchOf` (`QUEUE_PLACE_SQL`) e mostra a marca só com o lugar `early`; a terceira cópia da regra em SQL saiu.
  - **Fila vazia**: adiantáveis todos de outra pessoa dão `all_others`; adiantável não conta como "esperando" para `all_waiting`.
  - **Tela**: marcar um ticket finalizado tem frase própria ("não pode ser marcado como adiantável"), sem falar de impedimento.
