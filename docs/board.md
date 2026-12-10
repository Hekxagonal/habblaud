# Fork: o quadro de cards

O quadro (Board) junta, dentro do Habblaud, os seus cards do **Azure DevOps**, do **GitLab** e do **Jira Cloud** e os
**cards locais** (tarefas que não vêm de nenhuma fonte). Ele veio do My Workflow, um app à parte que este módulo
substitui.

- Lê o Azure e o GitLab pelas CLIs `az` e `glab`, com as credenciais que já estão na máquina, **só para leitura**: todo
  comando passa por uma lista de comandos permitidos (`server/board/cli.ts`) e nada é escrito no Azure nem no GitLab.
- Lê os pull requests do GitHub pela CLI `gh`, pela mesma lista (veja "GitHub" abaixo).
- **A única escrita numa fonte** é a dos PRs do GitHub, e só nos repositórios que você puser na lista de escrita das
  Configurações: comentar, editar, revisar e mergear (veja "Escrita em PRs do GitHub" abaixo). A lista começa vazia;
  sem ela, o quadro só lê.
- Lê o Jira por HTTPS, **só com GET** e numa lista de caminhos permitidos (`server/board/jira-http.ts`), com o token
  do `.env` (veja "Jira" abaixo). O quadro nunca escreve no Jira.
- Guarda tudo num SQLite local, `~/.habblaud/board.db` (`node:sqlite`, embutido no Node: nenhuma dependência nova).
  A tela sempre lê do banco; o sync roda à parte (automático ou pelo botão).
- Cada card tem **dois status, sempre separados**: o da fonte (decide a coluna) e o local (o selo do agente e um
  status escolhido à mão), que só existe aqui.
- Funciona sem a Iris. Com ela ligada, ganha o selo do agente, as anotações analisadas por ela e os papéis nos
  quadros do escritório.
- O que é de quem usa fica fora do repositório: a configuração em `~/.habblaud/board.json` e os **plugins** em
  `~/.habblaud/board/plugins/`.

`HABBLAUD_BOARD=0` desliga tudo: as rotas respondem 404, o snapshot fica sem `board` e nada aparece a mais. O quadro
também fica desligado quando o Node não tem `node:sqlite` (antes da 22.13) e dentro do Docker ele só mostra o que já
está no banco (as CLIs e as credenciais ficam no computador, não no contêiner).

## Onde está o código

O código do quadro fica em pastas próprias, como o da Iris: `shared/board.ts` e `shared/board-plugin.ts` (tipos),
`server/board/`, `client/src/board/`, `shared/locales/board/` e este arquivo. Nos arquivos originais, só pontos de
ligação curtos, marcados com `Fork (Board)`.

| Arquivo | O que faz |
| --- | --- |
| `server/board/index.ts` | Monta o quadro: banco, configuração, sync, agendador, plugins, rotas e o resumo do snapshot |
| `server/board/db.ts` | O banco e as migrações |
| `server/board/config.ts` | Lê e confere o `board.json` |
| `server/board/cli.ts` | Quem chama `az`, `glab`, `gh` e `git`, com a lista só de leitura |
| `server/board/env.ts`, `jira-http.ts` | As chaves `BOARD_*` do `.env` e as leituras do Jira (só GET) |
| `server/board/sources/` | Azure DevOps (WIQL, pais e filhos), GitLab (issues e labels) e Jira (JQL) |
| `server/board/jira-routes.ts` | As leituras do Jira que a Iris pede (busca por JQL e usuários) |
| `server/board/sync*.ts`, `scheduler.ts` | Serviço único de sync (um por vez, tempo máximo por fonte) e o automático |
| `server/board/board.ts`, `cards.ts`, `notes.ts` | Os cards do quadro, cards locais, selo do agente e anotações |
| `server/board/mrs/` | Merge requests e pull requests (Azure DevOps, GitLab e GitHub) e a escrita em PRs do GitHub (`write.ts`, `write-list.ts`) |
| `server/board/plugins.ts` | Carrega os plugins e liga cada um aos pontos do núcleo |
| `server/board/http.ts` | As rotas `/api/board/*` |
| `client/src/board/` | A tela do quadro, o card, o modal, os MRs, as configurações e os quadros do escritório |
| `client/src/board/world*.ts` | Os quadros do escritório: as regras (`world.ts`), o estado dentro do `Sim` (`world-sim.ts`), o desenho (`world-draw.ts`), a ligação com o canvas e a Iris (`world-bus.ts`) e a dica e o clique (`world-ui.ts`) |

## Configuração: `~/.habblaud/board.json`

Sem o arquivo, o quadro abre só com os cards locais. Exemplo (os valores são de mentira):

```json
{
  "azure": {
    "org": "https://dev.azure.com/acme",
    "me": { "name": "Ana Souza", "user": "ana.souza", "email": "ana.souza@acme.example" },
    "identityFields": [
      { "field": "System.AssignedTo", "role": "assignee" },
      { "field": "Custom.Frontend", "role": "frontend", "label": "Frontend" }
    ],
    "hiddenChildStates": ["Closed", "Canceled"],
    "typePrefixes": { "Change Request": "CHG", "Débito Técnico": "DT" }
  },
  "gitlab": [
    {
      "host": "gitlab.example.com",
      "me": { "name": "Ana Souza", "userId": 42, "username": "ana", "email": "ana@example.com" },
      "statusLabelPrefix": "Development::",
      "priorityLabelPrefix": "priority::",
      "priorityLabels": { "high": 2, "medium": 3, "low": 4 }
    }
  ],
  "jira": [
    {
      "name": "acme",
      "site": "acme.atlassian.net",
      "authEmail": "robo@acme.example",
      "me": { "email": "ana@acme.example" },
      "projects": ["LOJA"],
      "repoLabels": { "site": "acme/site-institucional" }
    }
  ],
  "github": [
    {
      "name": "acme",
      "owner": "acme",
      "me": { "login": "ana-souza" },
      "repos": ["loja-web", "loja-api"],
      "jira": "acme"
    }
  ],
  "doneWindowDays": 14,
  "mergeRequestDays": 30,
  "reposRoot": "C:/code",
  "reposScanDepth": 3,
  "extraRepos": ["D:/app"],
  "plugins": {
    "meu-plugin": { "enabled": true, "opcao": 1 }
  }
}
```

- `azure.identityFields`: os campos que fazem um card ser "meu" (além de quem criou) e o papel que cada um dá.
- `azure.hiddenChildStates`: estados de filho que o card da história não lista.
- `azure.typePrefixes`: o prefixo da referência (`CHG#123`) dos tipos de work item próprios do seu time, pelo nome do
  tipo (maiúsculas e minúsculas não importam). O prefixo tem de 1 a 12 letras maiúsculas ou dígitos e começa por
  letra. Vale antes da tabela que já vem com o quadro (`Bug` → `BUG`, `User Story` → `US`, `Task` → `TASK`...); um tipo
  que não está em nenhuma das duas vira a própria palavra (`Spike` → `SPIKE`) ou as iniciais (`Change Request` → `CR`).
  Mudar um prefixo muda a referência dos cards no próximo sync.
- `gitlab[].statusLabelPrefix`: a scoped label que dá o status. Sem ela, issue aberta fica "a fazer" e fechada,
  "concluído".
- `jira[]`: um site do Jira Cloud (veja "Jira" abaixo).
- `github[]`: uma conta do GitHub e os repositórios cujos PRs entram na aba de MRs (veja "GitHub" abaixo).
- `reposRoot`: a pasta com os seus checkouts. Cada card ganha a pasta onde está o código dele (pelo remote, pelos
  links do card, por regras de palavra-chave ou à mão). Uma história (User Story) tem a soma das pastas dos filhos dela
  (`repos`; `repoFolder` é a principal) e aparece no filtro de cada uma.
- `extraRepos`: checkouts que ficam fora do `reposRoot`. Cada um aparece com o nome da pasta dele (`app`). Só vale com
  `reposRoot`.

O mapa "estado na fonte → coluna", as opções de status local, as regras de pasta e os intervalos do sync automático
ficam no banco e são editados na aba Configurações do quadro.

### GitHub

Os pull requests dos repositórios listados entram na aba de MRs, ao lado dos do Azure DevOps e do GitLab. Quem lê é a
CLI `gh` desta máquina, com a conta que estiver logada nela (`gh auth status`): não há token no `board.json` nem no
`.env`. Só passa `gh api <caminho>`, sem flag nenhuma (assim o `gh` só faz GET no github.com), e só para os pulls, as
issues e os commits de um repositório da lista.

- `name`: o nome da entrada, para as mensagens. `owner`: a conta ou organização dona dos repositórios; é a origem dos
  PRs (`github:acme:<id do PR>`; a ref é `loja-web#12`). Uma entrada por dono.
- `repos`: os repositórios lidos, só o nome. Entram todos os PRs abertos deles, por mais antigos que sejam, e os
  concluídos (mergeados ou fechados) nos últimos `mergeRequestDays` dias, pela data em que foram concluídos. Não só
  os seus.
- `me.login`: o seu usuário no GitHub, para os papéis (autor, revisor, atribuído).
- `jira`: o `name` de um site de `jira[]`. Com ele, a chave de uma task (`LOJA-12`) no título, na branch ou na
  descrição do PR liga o PR ao card; a task que não está no quadro vira um link para o Jira. Sem ele, os PRs não se
  ligam a cards.
- Os PRs abertos trazem o estado de merge (`mergeable_state`: pode mergear, com conflitos, atrás do destino,
  bloqueado...) e o voto de cada revisor. O GitHub calcula o estado de merge sob demanda: logo depois de um push ele
  pode vir como "conferindo o merge", e a checagem dos MRs abertos corrige.
- Os comentários juntam a conversa do PR, os comentários de revisão (com arquivo e linha) e o texto das revisões. Se
  uma discussão foi resolvida o GitHub só informa pela API GraphQL, que o quadro não chama.
- Uma leitura que o GitHub responde com 502, 503 ou 504 é tentada de novo duas vezes antes de o sync da conta falhar.

### Escrita em PRs do GitHub

O quadro só lê as fontes, com uma exceção: os PRs dos repositórios do GitHub que você marcar em **Configurações →
Repositórios com escrita**. Vale para repositórios seus; os MRs do Azure DevOps e do GitLab nunca são alterados.

- **A lista** fica no banco (`app_settings`, chave `mrWriteRepos`), só aceita repositórios de `github[]` e começa
  vazia. Ela só é mudada pela página neste computador (`PUT /api/board/settings`, `mrWriteRepos`). Um repositório
  tirado do `board.json` perde a escrita na hora.
- **Quem confere é o servidor, a cada pedido**, lendo o banco: em `mrs/write.ts` (403 "repositório fora da lista de
  escrita") e de novo no executor (`cli.ts`, `assertWriteAllowed`). Nada é chamado no GitHub quando a recusa é daqui.
- **Operações** (lista fechada em `cli.ts`, `GH_WRITES`): comentar na conversa, responder a um comentário de revisão,
  editar (título, descrição, destino, fechar e reabrir), pedir e tirar revisores, revisar e mergear. Não há como apagar
  branch, editar ou apagar comentários, nem mexer em arquivos. O corpo vai para o `gh api` em JSON pela entrada padrão.
- **Revisar:** o GitHub não deixa aprovar nem pedir mudanças no próprio PR; nesse caso o quadro recusa antes (409) e
  sobra comentar ou mergear.
- **Mergear:** sem volta. Exige `confirm: true` e o `sha` da ponta do PR que a tela mostrou (`headSha`); se o PR ganhou
  commit depois, o GitHub recusa. Sempre merge commit. Rascunho e PR fechado são recusados antes. Um pedido que se
  declara da Iris (`via: "iris"`) é recusado: a Iris não mergeia.
- **O merge espera o job da versão:** se o repositório tem o workflow `versao.yml` (o que grava o número da versão
  depois de cada merge) e há uma execução dele que ainda não terminou, em qualquer branch, o merge é recusado (409)
  até ela terminar. A tela pergunta por `GET /api/board/merge-requests/:id/merge-check` e deixa o botão desligado,
  com o motivo ao lado. Um PR mergeado há menos de 90 s que ainda não
  tem a execução dele também bloqueia (o GitHub leva alguns segundos para criá-la). Repositório sem esse workflow
  não bloqueia; se não der para conferir, bloqueia.
- **Depois de escrever**, o PR é relido do GitHub e a cópia dos comentários é descartada. A resposta
  (`MrWriteResponse`) traz o MR atualizado. Uma recusa do GitHub volta como 502 com o motivo.
- **Registro:** cada pedido, aceito ou recusado pelo GitHub, fica em `mr_writes` (`GET /api/board/mr-writes`), com a
  operação, o PR, o resultado e quem pediu como o pedido se declara (`via`: `page` ou `iris`).
- **Quem pode chamar:** só este computador (a página e a Iris, que chega do mesmo jeito); nunca a porta do celular. O
  cartão de permissão da Iris é garantido pela Iris, não pelo quadro: o que o quadro garante é a lista.
- `GET /api/board/merge-requests` marca com `writable: true` os PRs em que dá para escrever.
- **Na tela:** a lista fica em Configurações → Repositórios com escrita (cada caixa salva na hora; ligar pede
  confirmação). Nos detalhes de um PR com escrita aparecem o campo de comentar e, no rodapé, Editar (título, destino e
  descrição), Fechar/Reabrir e Mergear, estes com confirmação. Responder a comentário de revisão, revisores e revisão
  só existem na API por enquanto. Pelo celular nada disso aparece.

### Jira

O token e o cloudId do site ficam fora do `board.json`, no `.env` da pasta do Habblaud (ou no ambiente, que vale antes),
com o `name` do site em maiúsculas: `BOARD_JIRA_ACME_TOKEN` e `BOARD_JIRA_ACME_CLOUD_ID`. `BOARD_JIRA_ACME_EMAIL` troca
o `authEmail`. Só as chaves `BOARD_*` do `.env` são lidas, e nunca vão para o log nem para a página. O token pode ser
o de uma conta de serviço (como a da Iris): o quadro só lê, então bastam os escopos `read:jira-work` e
`read:jira-user`. As chamadas vão ao gateway da Atlassian (`https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3`),
com autenticação Basic (`authEmail` + token).

- `name`: dá o `origin` dos cards (`jira:acme:10042` é o id; a ref é a chave, `LOJA-12`) e o nome das chaves do `.env`.
- `me`: quem é você no Jira, para os papéis (responsável, relator). Com `email`, o accountId é achado pela busca de
  usuários na primeira vez e guardado no banco; `accountId` evita a busca.
- `projects`: as chaves dos espaços lidos. `scope`: `"project"` (padrão, todas as tasks dos espaços) ou `"mine"` (só
  as em que você é responsável ou relator). Entram as abertas e as concluídas nos últimos `doneWindowDays` dias; os
  pais que a busca não trouxe vêm como contexto. `maxIssues` (padrão 500) é o teto por sync.
- O status vem do mapa da aba Configurações (fonte "Jira", pelo nome do status); sem mapeamento, vale a categoria do
  status no Jira (a fazer, em andamento, concluído) e o card avisa que falta mapear. `priorityMap` dá a prioridade
  (`{"highest": 1, "high": 2, "medium": 3, "low": 4, "lowest": 4}` por padrão) e `sprintField` o campo de sprint
  (achado sozinho pela lista de campos quando falta).
- **Etiquetas `Função:Projeto`** (`Desenvolvimento:forseti`, `Marketing:forseti`; maiúsculas não importam): saem das
  tags e viram `work` no card (a função e o projeto, com o filtro "Função", `?f.fn=`). Card sem nenhuma ganha o aviso
  "sem Função:Projeto". O projeto dá a pasta do código: a do `repoLabels` (projeto → pasta relativa ao `reposRoot`)
  ou, sem ela, a pasta varrida cujo último pedaço tem o nome do projeto (`forseti` → `runica/forseti`). Card com
  várias etiquetas tem as pastas de todas.

## Rotas (`/api/board/*`)

Quem pode chamar cada rota (a coluna "Quem"):

- **todos**: a página local (Host local: `localhost`, `127.0.0.1`, `[::1]`) e a porta do celular (com login).
- **página**: só com Host local. É a escrita de dado local (`PATCH`, `POST`, `PUT`); a Iris e os agentes, que
  chamam pelo loopback, também passam. O celular não escreve.
- **celular**: a porta do celular também pode (só o `POST /api/board/sync`).
- **Iris** e **só o computador**: Host local e conexão vinda do próprio computador (loopback), como `/api/iris/*`.
  Nunca pela porta do celular.

Na porta local, um pedido com Host que não é local (outro computador da rede, DNS rebinding) recebe 403 em todas as
rotas do quadro. Toda escrita continua passando pela guarda de sempre (`server/http/guard.ts`): JSON e mesma origem.

Erros respondem `{error}` com o status (403 sem permissão, 404 rota ou card desconhecido, 405 com `Allow`, 400 corpo
ou id inválido, 500 com o detalhe só no log); as rotas usadas pela Iris mantêm os formatos do My Workflow. O `:id`
vem codificado no endereço (`ado%3A123`) e é decodificado uma vez.

No Docker, `POST /api/board/sync` e `POST /api/board/repos/scan` respondem 409 (as CLIs, as credenciais e as pastas
ficam no computador), e as rotas "Iris" não atendem: a conexão chega pela rede do contêiner, não pelo loopback.

| Quem | Rota | O que faz |
| --- | --- | --- |
| todos | `GET /api/board/items[?hidden=1]` | `BoardResponse`: os cards do quadro; com `hidden=1`, só os cards ocultos |
| todos | `GET /api/board/items/:id` | `ItemDetails`: o card, as seções da descrição e a caixa de anotações |
| página | `PATCH /api/board/items/:id` | `ItemLocalUpdate`: status manual, fixar, ocultar, nota, pasta |
| todos | `GET /api/board/items/:id/source[?refresh=1]` | `ItemSourceResponse`: comentários e links lidos na fonte |
| Iris | `PUT`, `DELETE /api/board/items/:id/agent` | O selo do agente |
| Iris | `GET /api/board/items/:id/notes` | `CardNotes` |
| Iris | `POST /api/board/items/:id/notes/inbox` | Uma anotação nova (`NoteEntry`) |
| Iris | `PUT /api/board/items/:id/notes/analysis` | Estado da análise |
| Iris | `POST /api/board/items/:id/notes/result` | A nota consolidada e as anotações consumidas |
| página | `POST /api/board/items/:id/notes/request` | O botão "Analisar Notas com a Iris" |
| Iris | `GET /api/board/notes/queue` | Cards esperando análise |
| todos | `GET /api/board/cards/find?ref=<ref, URL ou id>[&refresh=1]` | O card e os detalhes da fonte, para os agentes |
| todos | `GET /api/board/local-cards[?project=&all=1]` | Cards locais |
| página | `POST /api/board/local-cards`, `PATCH /api/board/local-cards/:id` | Criar e mudar um card local |
| todos | `GET /api/board/merge-requests` | `MergeRequestsResponse` |
| todos | `GET /api/board/merge-requests/:id/comments[?refresh=1]` | `MrCommentsResponse` |
| página | `POST /api/board/merge-requests/:id/comments` | `MrCommentRequest`: comenta no PR ou responde a um comentário de revisão (201) |
| página | `PATCH /api/board/merge-requests/:id` | `MrEditRequest`: título, descrição, destino, fechar, reabrir e revisores |
| página | `POST /api/board/merge-requests/:id/review` | `MrReviewRequest`: aprovar, pedir mudanças ou comentar |
| todos | `GET /api/board/merge-requests/:id/merge-check` | `MrMergeCheckResponse`: `blocked` diz por que o merge tem que esperar (o job `versao.yml` do repositório ainda roda), ou null |
| página | `POST /api/board/merge-requests/:id/merge` | `MrMergeRequest`: mergeia, com `confirm: true` e o `sha` da tela |
| todos | `GET /api/board/mr-writes` | As últimas escritas pedidas (`MrWriteLogEntry`) |
| todos | `GET /api/board/sync/status` | `SyncStatusResponse` |
| página, celular | `POST /api/board/sync` | `{sources?}`: sincroniza agora e espera terminar (409 no Docker) |
| todos | `GET /api/board/settings` | `BoardSettingsResponse` (com `configError` quando o `board.json` está inválido) |
| página | `PUT /api/board/settings` | `BoardSettingsUpdate` |
| página | `POST /api/board/repos/scan` | Varre de novo o `reposRoot` (409 no Docker) |
| página | `GET /api/board/storage`, `POST /api/board/storage/cleanup`, `POST /api/board/storage/vacuum` | Limpeza manual e compactação |
| todos | `GET /api/board/plugins` | `{plugins: BoardPluginInfo[]}` |
| só o computador | `GET /api/board/jira/search?jql=<JQL>[&site=&max=]` | Tasks do Jira por JQL (até 50, só leitura), com o `cardId` quando o card está no quadro |
| só o computador | `GET /api/board/jira/users[?query=&site=]` | Quem pode ser responsável nos espaços do site (`accountId` e nome) |
| todos | `GET /api/board/plugins/:id/client.js` | O módulo do plugin para o navegador (404 se não tem ou está desligado) |
| todos (`GET`), página (o resto) | `/api/board/p/:id/*` | As rotas do plugin: corpo JSON em `POST`, `PUT` e `PATCH`; 404 quando o plugin não responde |
| só o computador | `POST /api/board/import` | `{file, force?}`: importa um banco do My Workflow |

## Tempo real

O snapshot (`GET /api/snapshot` e o SSE) ganha `board?: BoardSummary`: um resumo pequeno com `rev` (sobe a cada
mudança no banco), o estado do sync, a contagem por coluna e até 3 cards em andamento por pasta, para os quadros das
salas. A página relê `GET /api/board/items` quando o `rev` muda. Nada do quadro entra em `agents`, no feed ou no
Habblaud World.

## Os quadros no escritório

Com o quadro ligado (snapshot com `board`), cada sala e a recepção têm um quadro negro de pé (`blackboard_stand`, o
mesmo móvel dos quadros da Iris), mesmo sem a Iris. Na Visita e no timelapse não há `board`, então nada disto aparece.

**O que cada quadro mostra**

- **Sala:** até 3 cards em andamento da pasta de código da sala (`board.rooms`). Cada card é um papel pregado.
- **Recepção:** até 3 cards em andamento do prédio todo (`board.lobby`) e, embaixo, uma faixa com a proporção de
  cards em cada coluna (`board.counts`), nas cores das colunas. Enquanto o quadro sincroniza (`board.syncing`), um
  ponto de giz gira no canto da ardósia e, com a Iris ligada, ela vai até lá.
- **O papel:** branco com a faixa na cor da fonte (azul para Azure DevOps, laranja para GitLab) ou amarelo para um
  card local, como os cards da tela do quadro. A luz no canto é o selo do agente: verde piscando (trabalhando),
  âmbar piscando (aguardando), azul parada (finalizou) e vermelha parada (falhou). Sem selo, sem luz.

**Que pasta é de que sala** (`matchRoomKeys`, em `client/src/board/world.ts`)

As pastas são comparadas depois de normalizadas: barras `\` e `/` valem o mesmo, a barra no fim não conta e, nos
caminhos do Windows (letra de disco ou `\\servidor`), maiúsculas e minúsculas também não. Uma pasta só casa com outra
inteira (`C:/code/web` não é `C:/code/web-admin`). Os cards entram no quadro da sala nesta ordem:

1. os da pasta da própria sala;
2. os da pasta que contém a sala, só a mais próxima (a sala é uma subpasta ou um worktree dentro do repositório, como
   `repo/.claude/worktrees/x`);
3. os das pastas dentro da sala, em ordem alfabética. Quando há outra sala mais funda que contém a pasta, o card vai
   só para essa sala.

Juntando mais de uma pasta, o mesmo card não se repete e os que têm agente trabalhando ou aguardando vêm primeiro. Um
worktree criado fora da pasta do repositório não casa com ela.

**Quem prega os papéis**

Com a Iris no ar, o que está acima é o que cada quadro deveria mostrar, e é ela quem muda os papéis, indo até lá
(`client/src/iris/boards.ts`): prega o card que entrou, tira o que saiu e, na recepção, espera o sync acabar para
atualizar. Até ela chegar, o card que saiu continua pregado, sem luz. A luz do selo e a faixa das colunas são sempre as
de agora. Sem a Iris, os papéis mudam sozinhos. Ao abrir a página, os quadros já estão em dia.

O card de um agente sempre tem lugar: primeiro vão os cards com agente trabalhando ou aguardando (os do quadro e os das
tarefas abertas da Iris naquela sala, mesmo sem pasta de código), depois os outros em andamento. O mesmo card nunca
aparece duas vezes. O card que o agente finalizou sai, e só volta se continuar em andamento depois de o selo ser limpo
(os fixados ficam). Sem `board` no snapshot, os quadros seguem só com as tarefas da Iris, como em [iris.md](iris.md).

**Clique e dica**

- Passar o mouse num papel mostra a referência, o título, a fonte e o selo do agente; no quadro, a lista dos cards
  (na recepção, também a contagem por coluna).
- Clicar (ou tocar) num papel abre os detalhes do card (`?card=<id>`), sem abrir a tela do quadro.
- O perfil de um agente mostra o card da tarefa dele no mesmo papel do quadro, com um link para esses detalhes.
- Clicar no quadro de uma sala abre a tela do quadro só com as pastas daquela sala (`?board=quadro&f.rp=<pasta>`; os
  outros filtros saem). Se nenhuma pasta do quadro é a da sala, o quadro abre sem filtro e avisa.
- Clicar no quadro da recepção abre o quadro inteiro, sem filtros.

A dica só existe com mouse, e os quadros do canvas não recebem foco do teclado: pelo teclado, o caminho é o botão
Quadro da barra do topo.

**No modo demonstração** (`?mock=1`) o simulador não tem `board`: os quadros usam o resumo do quadro de mentira
(`client/src/board/mock.ts`), e as salas ficam com as pastas dos cards de mentira por ordem de chegada.

### Parâmetros do endereço

A tela do quadro guarda o estado no endereço da página (`client/src/board/url.ts`), então dá para linkar e o Voltar
do navegador funciona. Os outros parâmetros do Habblaud (`?mock=1`, `?agent=`...) ficam como estão.

| Parâmetro | O que faz |
| --- | --- |
| `?board=<aba>` | Abre a tela numa aba: `quadro` (padrão), `mrs`, `config` ou o painel de um plugin (`p.<plugin>.<painel>`) |
| `?card=<id>` | Abre os detalhes desse card: sobre a tela, com `?board=`; sem ele, direto sobre o escritório |
| `?mr=<id>` | Abre a aba de merge requests com os detalhes desse MR |
| `?dia=<AAAA-MM-DD>` | O dia de referência dos plugins (sem ele, hoje) |
| `?f.q=` | Busca |
| `?f.s=`, `?f.p=`, `?f.t=`, `?f.pr=` | Fonte, projeto, tipo e prioridade |
| `?f.r=`, `?f.st=`, `?f.l=` | Papel, estado na fonte e status local |
| `?f.rp=` | Pasta de código (relativa ao `reposRoot`) |
| `?f.fn=` | A função da etiqueta `Função:Projeto` dos cards do Jira (`__none`: sem etiqueta) |
| `?f.pin=1` | Só os fixados |
| `?f.g=local` | Agrupa por status local |
| `?f.us=0` | Mostra também os cards que já estão dentro de uma história |

Filtro com vários valores repete o parâmetro (`?f.rp=acme/web&f.rp=acme/api`). Com a tela fechada, só o `?card=`
aberto (se houver) fica no endereço.

## Plugins

Um plugin é uma pasta em `~/.habblaud/board/plugins/<id>/` com `plugin.json`, `server.mjs` e, se tiver tela,
`client.mjs`. Ele só carrega se estiver ligado no `board.json`. A API está em
[`shared/board-plugin.ts`](../shared/board-plugin.ts):

| Ponto | Lado | Para quê |
| --- | --- | --- |
| `migrations` | servidor | Tabelas próprias (`p_<id>_*`) |
| `cli` | servidor | Comandos de leitura a mais na lista permitida |
| `syncSources` | servidor | Uma fonte de sync com botão, etiqueta e intervalo próprios |
| `jobs` | servidor | Tarefas periódicas leves |
| `afterSync` | servidor | Rodar algo depois de uma fonte do núcleo |
| `cardExtras`, `mrExtras` | servidor | Dados por card e por MR, entregues em `plugins[<id>]` |
| `route` | servidor | Rotas em `/api/board/p/<id>/*` |
| `cardTags`, `childTags`, `cardFields` | navegador | Etiquetas no card e linhas no modal |
| `headerBar` | navegador | Uma faixa acima das colunas |
| `panels` | navegador | Abas próprias na tela do quadro |
| `mrStatus`, `mrTags`, `mrFields`, `mrActions`, `mrFilters` | navegador | Status, etiquetas, campos, botões e filtros nos MRs |

Os plugins não importam nada do Habblaud em tempo de execução: tudo chega pelo `ctx`. Os slots do navegador devolvem
descrições (etiqueta, campo, botão) e o quadro desenha no estilo dele; só as abas e a faixa do topo montam o próprio
DOM. As CLIs continuam só de leitura para os plugins.

## Importar do My Workflow

`POST /api/board/import` com `{"file": "<caminho>/data/workflow.db"}` copia os cards, os dados locais (notas, status
manual, selo, pastas), o mapa de status, as regras e os MRs para um quadro vazio. Com `"force": true` substitui o que
houver. As tabelas de horas e de entregas não entram aqui: os plugins importam as deles.
