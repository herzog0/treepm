---
name: tpm-adiantaveis
description: Analisa um projeto do TreePM pelo MCP e marca como adiantáveis os tickets que esperam outro ticket mas podem começar agora e ser ligados depois. Use quando pedirem para "ver o que dá para adiantar", "analisar os adiantáveis" ou "o que pode começar apesar das dependências".
---

# Marcar tickets adiantáveis

Um ticket **adiantável** tem espera (dependência "para começar" aberta), mas dá para começar o trabalho agora e ligar depois ao que ele espera. A marca é um julgamento seu, visível no mapa como tal. A dependência não muda. Regras do produto: ADR 0073 do TreePM.

Você precisa das ferramentas do MCP de um projeto do TreePM com token de escrita: `get_project_overview`, `list_tickets`, `get_ticket`, `mark_early_start`, `clear_early_start`.

## Passos

1. **Liste os candidatos.** Percorra `list_tickets` e fique com os tickets "a fazer" cujo `place` é `next` ou `waiting`. Ticket com `early_start_vetoed` fica de fora: uma pessoa já disse não.
2. **Leia antes de julgar.** Para cada candidato, `get_ticket` nele e em cada ticket aberto de que ele depende "para começar". Leia a descrição inteira dos dois lados. Título não basta.
3. **Julgue cada espera** pelo critério abaixo.
4. **Marque só quando todas as esperas do ticket são dispensáveis.** Uma que valha segura o ticket. Não existe adiantável em parte.
5. **Grave** com `mark_early_start`, com o motivo.
6. **Reveja as marcas antigas.** Ticket com `place: early` e marca vinda pelo MCP que não passa mais no critério: `clear_early_start`. Marca feita por pessoa não é sua; não tente tirar.
7. **Relate** (formato abaixo).

## Critério, por espera

A espera **vale** (não dispensa) quando o outro ticket produz algo sem o qual não dá para escrever a primeira linha deste e que não dá para simular:

- a fundação do mesmo código: o aplicativo onde este mora, o scaffolding, as primitivas que ele compõe;
- um contrato que este consumiria e que ainda não está definido no texto;
- uma decisão em aberto, de pessoa ou de fora do time.

A espera **é dispensável** quando o que o outro entrega é:

- ambiente, deploy, infraestrutura de execução;
- integração real com um serviço que tem substituto local;
- um serviço cujo contrato já está descrito o bastante para construir contra um substituto (mock, stub, fixture). "Descrito o bastante" quer dizer rota, formato ou evento nomeado no texto; a frase da história sozinha não conta.

**Na dúvida, a espera vale.**

Regras que saem do critério:

- **Cadeia.** Se B é a fundação do código de A e B ainda não começou, A não é adiantável, mesmo que B seja. Quando B andar, A entra numa próxima análise.
- **Par em paralelo.** Tela e serviço correspondente, com o contrato descrito: os dois são adiantáveis, cada um contra o substituto do outro.
- **Ticket misto.** Se parte do ticket é código que roda local e parte é provisionamento, só marque se o texto deixa a parte de código ser feita sozinha, e diga no motivo qual parte espera.
- **O texto manda.** Se a descrição cita uma dependência que o projeto não registrou, considere-a. Não marque para confirmar o que alguém espera ouvir.

## O motivo

Uma frase, na língua do projeto, com as duas metades: por que dá para começar agora, e o que fica para ligar depois. Exemplo: "Dá para construir as telas contra o serviço simulado, com a rota de sessão já descrita; fica para ligar no serviço real quando ele existir."

Sem nome de pessoa. Sem "a IA acha"; a marca já diz de onde veio.

## Relato

- quantos candidatos, quantos marcados, quantos tiveram a marca tirada;
- a lista dos marcados, com o motivo;
- os três a cinco "não" mais apertados, com a espera que segurou cada um: é onde uma pessoa mais provavelmente discorda;
- dependências que o texto cita e o projeto não registra.
