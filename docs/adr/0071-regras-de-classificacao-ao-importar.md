# 0071 — Regras de classificação ao importar um projeto de outra ferramenta

- **Data:** 2026-11-30
- **Situação:** pedido de Teodoro em 2026-11-30 (`TREEPM-601`). Ele pediu para reimportar um projeto do Linear "do zero", sem os mecanismos atuais do site ("pode ser que eles estejam errados ou enviesados"), usando "inteligência da IA para definir a hierarquia das coisas", e para anotar o método quando o resultado ficasse bom. Viu o projeto refeito no ambiente de desenvolvimento e disse: "a organização dos tickets é exatamente o que eu quero". **As regras foram aplicadas por fora do aplicativo, com scripts da coordenação; a importação do produto ainda não as segue** (`TREEPM-606`). Completa a [ADR 0060](0060-importar-do-linear.md) e a [ADR 0068](0068-pai-e-pedaco-ordem-e-dependencia-bloqueio-e-impedimento.md).

## Contexto

O mesmo projeto existia de duas formas:

- **Importado antes da ADR 0068:** cada ticket ficou dentro de um dos tickets de que dependia. Deu 14 níveis; 137 das 265 dependências iam de um ticket para o próprio ancestral; só 6 de 44 folhas estavam livres. Nenhuma visão do projeto ficava legível.
- **Na origem:** as issues eram quase todas soltas, sem projeto e sem pai. O que organizava o trabalho estava no texto de cada issue: a que épico pertence, em que entrega cai, quem faz, de que depende.

A origem tinha três eixos de organização ao mesmo tempo: **escopo** (o épico), **tempo** (a entrega) e **dono** (a raia de quem faz). A árvore do TreePM comporta um só.

## Decisão

### 1. O pai vem do eixo de escopo

- Pai e filho dizem "faz parte de" (ADR 0068). Na importação, o pai é o agrupamento de escopo que a origem declara: épico, funcionalidade, componente.
- **Tempo não vira pai:** entrega, sprint, ciclo e marco viram prazo.
- **Dono não vira pai:** raia, time e disciplina viram etiqueta.
- **Dependência não vira pai**, nunca.
- O pai que a origem já tem (issue com sub-issues) é mantido.

### 2. Criar os pais que a origem não tem

- Se o agrupamento de escopo só existe como texto ou etiqueta, a importação cria um ticket para cada grupo e põe os tickets dentro.
- Se sobram muitos grupos na raiz, a importação cria um nível acima, juntando grupos em áreas. O critério é o grafo de dependências entre os grupos: juntar de modo que a espera entre áreas corra, o mais possível, num sentido só. Áreas que se esperam nos dois sentidos aparecem no mapa como irmãos sem ordem.
- Ticket criado pela importação diz na descrição que foi criado na importação e o que contém.

### 3. Dependências

- A fonte é a relação de bloqueio da origem ("blocked by" vira "depende de"). O texto serve para classificar, não para criar relação que a origem não tem.
- **Tipo:** a dependência que a origem marca como fraca ("soft", "dá para começar com um substituto") vira "para entregar". As demais viram "para começar".
- **Dependência já implicada não é gravada.** Se A espera B e B espera C, A → C é redundante. Uma dependência "para começar" só sai quando existe outro caminho feito só de "para começar". No caso real saíram 117 de 275. A fila não muda: A continua esperando por causa de B.
- Dependência mútua declarada só no texto (A cita B e B cita A) não é gravada.

### 4. O que espera gente de fora vira ticket

- Pré-condição externa citada no texto (decisão do dono, conta em serviço de terceiro, trabalho de um parceiro) vira ticket próprio, numa raiz separada.
- O ticket que citou depende dele "para entregar": a origem não diz que a pré-condição impede o começo.
- Motivo: é o que só uma pessoa resolve, e na origem fica invisível, dentro de uma célula de tabela.

### 5. Situação, texto e identificadores

- Situação só em folha. Pai criado na importação não recebe situação; ela é calculada (ADR 0068).
- **O número do ticket é o da origem** (correção de 2026-12-01, `TREEPM-616`). O número não muda depois de criado, então as issues são criadas primeiro, na ordem da origem e sem pai; os tickets que a importação inventa (pais e externos) vêm depois, com os números seguintes, e as issues são movidas para dentro deles. A importação confere cada número e para se algum sair diferente. Na primeira publicação os pais foram criados antes, e toda issue ficou com o número deslocado.
- Com o número igual, o identificador da origem dentro da descrição continua valendo como menção ao mesmo ticket. Só a marca de menção da origem (id interno e endereço) é trocada pelo identificador.
- **Atributo vai para o campo, não para a descrição** (pedido de Teodoro em 2026-12-01). O que a origem traz como atributo e tem campo aqui vai para o campo: agrupamento de escopo vira pai, bloqueio vira dependência, etiquetas viram etiquetas, entrega com data vira prazo (com mais de uma entrega, a mais tardia). O que não tem campo (estimativa, marcas de revisão, listas de referência) não é usado. A tabela de atributos sai inteira da descrição.
- Autor e responsável da origem não são lidos nesta fase.

### 6. Conferir antes de criar

A importação monta a árvore inteira como plano e só cria depois de conferir:

| Conferência | Esperado |
|---|---|
| Dependência de um ticket para o próprio ancestral ou descendente | zero |
| Ciclo de dependências | zero |
| Folhas livres | acima de zero |
| Níveis e filhos por pai | poucos níveis; nenhum pai com dezenas de filhos |
| Dependências entre irmãos × entre ramos | medido e mostrado |

Se houver dependência para ancestral, a hierarquia está errada: corrige-se a hierarquia, não se apaga a dependência.

## Resultado no caso real

| | Antes | Com as regras |
|---|---|---|
| Tickets | 88 | 126 (87 da origem, 21 pais criados, 1 raiz de externos, 17 externos) |
| Níveis | 14 | 4 |
| Dependências | 265 | 175 (148 para começar, 27 para entregar) |
| Para o próprio ancestral | 137 | 0 |
| Entre irmãos | 6 | 64 |
| Entre ramos | 122 | 111 |

Só duas folhas de trabalho ficam livres, além dos externos. É o retrato fiel de um projeto que ainda não começou: quase tudo espera a fundação.

## O que foi específico deste caso

- O eixo de escopo, a entrega, a raia e as marcas "soft" e "externo" vinham numa tabela no começo de cada descrição. Outra origem terá isso em etiquetas, em projetos ou só no texto corrido. Ler isso de forma geral é trabalho de IA e precisa de desenho próprio (`TREEPM-606`).
- O agrupamento em áreas foi escolhido por uma IA olhando o grafo, e aprovado por uma pessoa ao ver o mapa.

## Em aberto (viram tickets)

- A importação do aplicativo seguir estas regras, com a pessoa aprovando o plano antes de criar (`TREEPM-606`).
- Guardar em algum lugar a dependência redundante que não foi gravada e o par mútuo do texto.
- Os tickets criados por fora não têm vínculo de origem: a sincronização pela tela nesse projeto os duplicaria.

## Consequências

- A árvore importada passa a dizer "faz parte de" e as dependências passam a dizer a ordem, como a ADR 0068 pede.
- A importação cria tickets que não existem na origem (pais e externos). Uma sincronização de volta precisa saber disso.
- O projeto importado tem menos dependências que a origem, por decisão.
