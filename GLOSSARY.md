# TreePM

Gerenciamento de projeto em que os tickets formam uma árvore e o mapa mostra o que dá para fazer agora. Este glossário fixa as palavras do domínio; as regras ficam nas ADRs.

## Linguagem

### Árvore

**Ticket**:
Uma unidade de trabalho de um projeto. Tem no máximo um **Pai**.

**Pai**:
O **Ticket** de que outro faz parte. Diz escopo, nunca ordem nem dono.
_Evite_: épico, grupo, pasta

**Origem**:
A ferramenta de fora de onde um projeto foi importado.

**Ticket local**:
Um **Ticket** criado aqui num projeto que veio de uma **Origem**. A chave dele tem um `L` antes do número, para não se passar por item da **Origem** nem ocupar um número dela. Pode ser **Pai** ou **Folha**.
_Evite_: agrupador, nó local, ticket inventado

**Folha**:
Um **Ticket** sem filhos. Só a folha tem situação própria; a do **Pai** é calculada.

### Ordem do trabalho

**Dependência**:
A relação "depende de" entre dois **Tickets**. É **Para começar** ou **Para entregar**.
_Evite_: bloqueio, blocked by

**Para começar**:
A **Dependência** em que o trabalho fica parado até o outro **Ticket** ficar pronto.

**Para entregar**:
A **Dependência** em que o trabalho começa sem o outro **Ticket**, mas só fecha quando ele ficar pronto.
_Evite_: dependência fraca, soft

**Espera**:
Uma **Dependência** **Para começar** cujo alvo ainda está aberto.

**Lugar na fila**:
A posição calculada de uma **Folha** aberta: **Livre**, **Adiantável**, **Próximo** ou **Esperando**.

**Livre**:
Uma **Folha** aberta sem **Espera**.
_Evite_: desbloqueado, pronto para começar

**Adiantável**:
Uma **Folha** aberta com **Espera**, que uma pessoa ou uma IA marcou como possível de começar agora e ligar depois ao que ela espera. A **Dependência** não muda.
_Evite_: liberado, desbloqueado pela IA, pode começar

**Próximo**:
Uma **Folha** aberta cujas **Esperas** são todas por **Tickets** **Livres**.

**Esperando**:
Uma **Folha** aberta com **Espera** que não é **Próximo** nem **Adiantável**.

**Veto**:
O registro de que uma pessoa tirou a marca de **Adiantável** de um **Ticket**. Enquanto existe, a IA não marca aquele **Ticket** de novo.
_Evite_: desaprovação, rejeição

**Bloqueado**:
Um **Ticket** aberto com um **Impedimento**. Não tem relação com **Dependência**.

**Impedimento**:
Um obstáculo que uma pessoa ou um agente marcou num **Ticket**, com o motivo.
