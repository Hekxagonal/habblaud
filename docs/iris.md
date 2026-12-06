# Fork: a Iris no escritório

Este fork ([Hekxagonal/habblaud](https://github.com/Hekxagonal/habblaud), com `upstream` em
[marmottajr/habblaud](https://github.com/marmottajr/habblaud)) liga o Habblaud à **Iris**, a assistente de desktop do
repositório `assistent-iris`. A Iris cuida das tarefas dos agentes, que ficam ligadas aos cards do **My Workflow**.

O que aparece no escritório:

- **Card no agente:** o agente principal de uma sessão que a Iris acompanha ganha o selo do card (ex.: `L-62`) e o
  estado da tarefa, na barra lateral e nos detalhes, com o link do card. Com o quadro de cards do Habblaud ligado
  ([board.md](board.md)), o clique no card abre os detalhes dele na própria página (`?card=<id>`); sem o quadro, vale
  o link que a Iris mandou (`IrisTask.card.url`).
- **Card na sala:** a placa da sala mostra os cards abertos daquela pasta.
- **A Iris na recepção:** a Iris fica atrás do balcão da recepção. O que ela diz (avisos de tarefa, lembretes, respostas)
  aparece como balão. A etiqueta do nome dela tem o ícone do app (a íris roxa) no lugar do selo da conta.
- **Pergunta à Iris:** quando um agente (principal ou subagente) chama `iris_ask`, ele se levanta e vai até ela, onde ela
  estiver (balcão, copa, lounge, banheiros, hall); ela para e espera, ele mostra a pergunta, ela mostra "…" e depois a
  resposta (ou o motivo da recusa, com 🙅), e ele volta para a mesa. Uma cena de cada vez (os outros vão em seguida),
  até 45 s; cancela se ele passa a precisar de você, sai do escritório ou se a Iris sai do ar. Só as chamadas vistas ao
  vivo (`IrisInfo.asks`, preenchido pelo servidor a partir dos transcripts: `server/iris/asks.ts`); nada disso vai ao
  World. As ferramentas do MCP da Iris ganham textos próprios no feed ("💬 Perguntando à Iris: …",
  `shared/iris-activity.ts`). Código da cena em `client/src/iris/ask-scene.ts`.
- **O perfil da Iris:** clicar nela (no escritório, na primeira entrada da barra lateral ou no botão da barra do topo)
  abre o perfil dela na gaveta da direita, como a de um agente: o que ela está fazendo agora, as tarefas abertas, a
  conversa de cada sessão (Trabalho ou Casual, com a caixa para escrever para ela e o botão "Abrir chat", que abre a
  janela de chat dela no PC), a vida social (personalidade, amizades, rodas recentes e onde ela está), os agentes que
  ela disparou, a linha do tempo e os números de hoje e do consumo da API. O perfil vem de `GET /api/iris/profile`,
  relido quando o `profileRev` do snapshot muda. Fora do ar, o painel fica só para leitura. Código em
  `client/src/iris/ui/profile.ts` (DOM) e `client/src/iris/profile.ts` (regras puras).
- **O Avatar 3D:** junto com o perfil abre, à esquerda da gaveta, o modal "Avatar 3D" com o modelo 3D que ela veste no
  desktop (o mesmo arquivo VRM/GLB, os clipes, a holografia e os pontinhos de "pensando"). Ela segue o humor (ouvindo,
  pensando, falando, com a boca e a cabeça imitando a fala), toca a emoção quando o `emotionSeq` do snapshot sobe e olha
  para o mouse; arrastar gira a câmera e a roda aproxima. O X fecha só o 3D e o botão de cubo no cabeçalho do perfil
  reabre (a escolha fica no navegador, em `habblaud:iris-avatar3d`); na tela estreita ele só abre pelo botão. Os arquivos
  vêm de `GET /api/iris/avatar`, `/avatar/model` e `/avatar/clip/<nome>` (o servidor repassa da Iris), ficam na Cache
  API pela versão e são revalidados por ETag; fora do ar, ela aparece parada e apagada a partir da cópia guardada. O
  three e o three-vrm só carregam quando o modal abre (um pedaço separado do bundle). O código 3D da Iris está copiado,
  sem mudar a lógica, em `client/src/iris/avatar3d/vendor/` (de `assistent-iris/src/renderer/avatar/` e
  `renderer/common/modelStage.ts`); o resto em `client/src/iris/avatar3d/`.
- **Analisar card com a Iris:** nos detalhes de um card do quadro, o botão na faixa de cima manda à sessão de trabalho
  dela (`POST /api/iris/messages`) o mesmo pedido de investigação que se faria no chat; a análise chega no chat dela.
  Só aparece com a Iris ligada. Código em `client/src/iris/analyze-card.ts`.
- **Quadros de cards:** com a Iris ligada (e fora da Visita), cada escritório ganha um quadro negro de pé
  (`blackboard_stand`) num espaço vazio, perto da parede de cima e longe da porta, e a recepção ganha outro. O quadro
  só existe com a Iris ou com o quadro de cards do Habblaud: sem os dois as salas ficam como no original. Cada card
  aberto de um agente da sala é um papel no
  quadro (até 3). Os papéis não mudam sozinhos: quando um agente começa a trabalhar num card, a Iris vai até a sala e
  prega o papel; quando a tarefa termina, ela volta para tirar; quando a anotação do card (`IrisTask.note`) muda, ela
  vai escrever no papel. O agente com o card pregado vai ler o quadro de vez em quando e volta para a mesa. O quadro
  da recepção mostra os cards em andamento de todo o prédio (até 3); a Iris passa por lá de vez em quando quando está
  ociosa e sempre que o My Workflow começa uma sincronização (`IrisStatePush.workflowSyncing`). Ao abrir o
  escritório, os quadros já começam em dia. Código em `client/src/iris/boards.ts`. Com o quadro de cards do Habblaud
  ligado (snapshot com `board`), os papéis são os cards de verdade: os dos agentes da sala e, nos pregos que sobram, os
  em andamento da pasta. Quem prega e tira continua sendo a Iris: o papel só muda quando ela chega. Na recepção, ela
  espera o sync acabar (`board.syncing`) e aí atualiza os papéis. Com ela fora do ar, os papéis mudam sozinhos. Ver "Os
  quadros no escritório" em [board.md](board.md).

E na Iris:

- Ela lê o escritório ao vivo e avisa de PR aberto ou mergeado, CI vermelho, comando em segundo plano que terminou nas
  tarefas dela e janela de 5 h acima de 90%.
- As ferramentas `escritorio` e `ver_agentes` dizem o que cada agente está fazendo agora.
- Há uma janela "Escritório" no menu da Iris, e ela sobe o Habblaud sozinha se ele não estiver rodando.
- A ferramenta `criar_sessao_claude` abre sessões com `claude --bg`, sempre com confirmação numa janela no PC.
- **Permissões e perguntas dos agentes pela Iris:** com o plugin `habblaud-permissoes` instalado, cada pedido de
  permissão (e cada pergunta do AskUserQuestion) que o escritório recebe aparece também como cartão dentro da conversa
  da Iris no PC (com notificação do Windows) e no app do celular (com notificação quando o app não está na tela): o
  agente, a sala e a pasta, o que ele quer fazer, o comando e os botões (Permitir, as regras "sempre permitir" que o
  pedido oferecer, Recusar; numa pergunta, as opções, "outra resposta" e Responder). A Iris lê os pedidos do snapshot
  (`agents[].permission`), busca o detalhe em `GET /api/permissions/:id` e manda o clique para a mesma rota da
  página, `POST /api/permissions/:id/decision`. Assim há um caminho só: vale a primeira resposta (escritório,
  terminal, chat da Iris ou celular; as outras levam 409). Respondido, o cartão fica na conversa minimizado, com o que
  foi decidido e onde; a decisão tomada na página do escritório a Iris lê do feed (as atividades `#perm-ok:`,
  `#perm-no:` e `#perm-answer:` com o id do pedido). A Iris nunca responde sozinha: só o clique do usuário. Nada mudou
  no servidor para isso: a conexão da Iris ao `/api/stream` já conta como página local aberta, então com a Iris no ar
  os pedidos vão ao escritório mesmo sem o navegador aberto. Código em `assistent-iris/src/main/permissions.ts`.
- **Perguntas da Iris ao usuário:** a ferramenta `perguntar_ao_usuario` dela faz perguntas com opções (uma escolha ou
  várias), no mesmo cartão, com o nome dela. A pergunta vai no estado (`IrisStatePush.questions`, as pendentes e as
  respondidas na última meia hora) e aparece aqui de dois jeitos: o balão "Responder uma pergunta" sobre a personagem
  dela (só o balão: o que ela faz no escritório não muda) e, na conversa do perfil dela, as opções com Responder e
  "Prefiro não responder" (`client/src/iris/ui/question.ts`). A resposta dada aqui vai em `POST /api/iris/answer`, que
  a entrega ao callback dela (`{kind: 'answer', id, answers}` ou `{kind: 'answer', id, decline: true}`); vale a
  primeira resposta entre o chat dela no PC, o celular e o escritório (a Iris devolve 409 para as outras). Respondida,
  a pergunta fica minimizada na conversa, com o que foi escolhido.
- **Jira da Runica Digital:** o quadro lê o Jira com o token de leitura do Habblaud ([board.md](board.md), seção do
  Jira), e a Iris busca nele pelas rotas do quadro `GET /api/board/jira/search` e `/jira/users` (só a Iris, pelo
  loopback; nunca pela porta do celular). O que ela escreve não passa pelo Habblaud: ela comenta, cria e edita com a
  conta e o token dela (`IRIS_JIRA_<NOME>_*` no `.env` da Iris). Comentar é na hora; criar e editar viram cartão de
  permissão (o mesmo cartão das propostas da Saúde do PC, no chat dela e no celular) e só são feitos depois do clique.
  Depois de criar ou editar, ela pede `POST /api/board/sync` com `{"sources": ["jira"]}` para os cards aparecerem logo.
  Os agentes não escrevem no Jira: pedem à Iris pelo `iris_ask`. Código em `assistent-iris/src/main/jira/` e
  `src/core/jira.ts`; o plano em `assistent-iris/docs/plano-jira-runica.md`.
- **Entrada pelo celular liberada pela Iris:** com a ponte ligada e fora do Docker, a porta do celular
  (`npm run remote:setup`, `http/remote.ts`) deixa de usar usuário e senha. No app da Iris, o toque no ícone do
  escritório pede à Iris que libere o IP daquele celular por 24 horas; ela manda os IPs liberados no estado
  (`IrisStatePush.phonePasses`, `[{ip, until}]`) e o app abre o escritório no navegador. Um IP liberado e no prazo
  entra direto; os outros veem, no lugar do login, um aviso para entrar pelo app da Iris, e `POST /api/remote/login`
  responde 403. Só IPs de rede local valem, com prazo de no máximo 25 h (`server/iris/phone-pass.ts`). No Docker não
  vale: lá toda conexão chega com o IP do gateway. O que a sessão remota pode fazer continua o do
  `HABBLAUD_REMOTE_ALLOW`. A Iris sobe o Habblaud repassando só as linhas `HABBLAUD_REMOTE_*` do `.env` do fork.

## Protocolo (v1)

Tudo no próprio computador. As rotas `/api/iris/*` só aceitam conexões pelo loopback, com `Host` local, e nunca pela
porta do celular. O POST também passa pela barreira contra CSRF de sempre (JSON e `Origin` local).
Tipos em [`shared/iris.ts`](../shared/iris.ts).

| Quem | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| Iris | `PUT /api/iris/state` | `IrisStatePush`: `{protocol: 1, name, mood, emotion, tasks[], workflowUrl, callback: {url, token}, questions?, phonePasses?, workflowSyncing?}` | `{ok, protocol}` |
| Iris | `DELETE /api/iris/state` | — (a Iris fechou) | `{ok}` |
| Iris | `POST /api/iris/say` | `IrisSayPush`: `{id?, text, emotion?, level?, replyTo?}` | `201 IrisLine` |
| Iris | `GET /api/board/jira/search?jql=&site=&max=` e `GET /api/board/jira/users?query=&site=` | — (busca no Jira com o token do quadro, só leitura) | `{site, truncated, issues[]}` / `{site, users[]}` |
| Iris | `GET /api/permissions/:id` e `POST /api/permissions/:id/decision` | as rotas do original (`PermissionDecision`), com o clique do usuário no chat da Iris ou no celular | `200`, ou `409`/`404` se outro lugar respondeu antes |
| página | `POST /api/iris/messages` | `{text}` | `202 IrisLine` (entregue), `502` (falhou), `503` (Iris fora) |
| página | `POST /api/iris/answer` | `IrisAnswerPush`: `{id, answers?, decline?}` | `{ok}`; `409` (já respondida em outro lugar), `400`, `404`, `503` |
| todos | `GET /api/iris` | — | `IrisInfo` ou `{online: false}` |

- A Iris manda o estado a cada mudança e a cada 30 s. Se o Habblaud ficar 75 s sem receber, ela aparece como fora do
  ar, a personagem some e o painel fica só leitura.
- As mensagens do painel vão para o `callback` da Iris (`POST http://127.0.0.1:47803/office`, com o `token` no
  `Authorization: Bearer`). O token é novo a cada vez que a Iris abre e só existe na memória dos dois. A resposta volta
  como `say` com `replyTo` igual ao id da mensagem.
- O snapshot (`GET /api/snapshot` e SSE) ganha `iris?: IrisInfo`. **Nada disso entra em `agents` nem vai ao
  Habblaud World**: o código do World (`shared/world/`, `server/world/`) não foi tocado.
- Um agente é ligado a uma tarefa da Iris pelo `sessionId`. Sem sessão conhecida, vale a tarefa aberta da mesma pasta
  (`irisTaskFor` em `shared/iris.ts`).
- `HABBLAUD_IRIS=0` desliga tudo: as rotas respondem 404 e o snapshot fica sem `iris`.
- `workflowUrl` e `workflowSyncing` são do tempo em que o quadro era o My Workflow, um app à parte. Continuam aceitos
  (uma Iris antiga, ou o quadro desligado com `HABBLAUD_BOARD=0`), mas com o quadro de cards ligado no Habblaud
  ([board.md](board.md)) deixam de valer:
  - o link "My Workflow ↗" do perfil da Iris vira "Quadro de cards ↗" e abre a tela do quadro na própria página; o
    `workflowUrl` não é usado;
  - o `workflowSyncing` é ignorado: a Iris vai ao quadro da recepção quando `board.syncing` do snapshot é verdadeiro;
  - o card de uma tarefa (`IrisTask.card`) abre os detalhes na própria página, pelo `id` dele (`?card=<id>`); o
    `card.url` só é usado quando não há quadro nesta página. Ctrl+clique e o botão do meio abrem o mesmo endereço em
    outra aba.

## Manter o fork em dia

O código do fork fica em pastas próprias (`shared/iris.ts`, `server/iris/`, `client/src/iris/`, `docs/iris.md`). Os
arquivos originais só têm pontos de ligação curtos, marcados com `Fork (Iris)` ou `Fork:`. Para trazer as novidades do
original:

```
git fetch upstream
git merge upstream/main
```

Os conflitos, se houver, ficam nesses pontos de ligação.
