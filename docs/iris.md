# Fork: a Iris no escritório

Este fork ([Hekxagonal/habblaud](https://github.com/Hekxagonal/habblaud), com `upstream` em
[marmottajr/habblaud](https://github.com/marmottajr/habblaud)) liga o Habblaud à **Iris**, a assistente de desktop do
repositório `assistent-iris`. A Iris cuida das tarefas dos agentes, que ficam ligadas aos cards do **My Workflow**.

O que aparece no escritório:

- **Card no agente:** o agente principal de uma sessão que a Iris acompanha ganha o selo do card (ex.: `L-62`) e o
  estado da tarefa, na barra lateral e nos detalhes, com o link do card.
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

E na Iris:

- Ela lê o escritório ao vivo e avisa de PR aberto ou mergeado, CI vermelho, comando em segundo plano que terminou nas
  tarefas dela e janela de 5 h acima de 90%.
- As ferramentas `escritorio` e `ver_agentes` dizem o que cada agente está fazendo agora.
- Há uma janela "Escritório" no menu da Iris, e ela sobe o Habblaud sozinha se ele não estiver rodando.
- A ferramenta `criar_sessao_claude` abre sessões com `claude --bg`, sempre com confirmação numa janela no PC.

## Protocolo (v1)

Tudo no próprio computador. As rotas `/api/iris/*` só aceitam conexões pelo loopback, com `Host` local, e nunca pela
porta do celular. O POST também passa pela barreira contra CSRF de sempre (JSON e `Origin` local).
Tipos em [`shared/iris.ts`](../shared/iris.ts).

| Quem | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| Iris | `PUT /api/iris/state` | `IrisStatePush`: `{protocol: 1, name, mood, emotion, tasks[], workflowUrl, callback: {url, token}}` | `{ok, protocol}` |
| Iris | `DELETE /api/iris/state` | — (a Iris fechou) | `{ok}` |
| Iris | `POST /api/iris/say` | `IrisSayPush`: `{id?, text, emotion?, level?, replyTo?}` | `201 IrisLine` |
| página | `POST /api/iris/messages` | `{text}` | `202 IrisLine` (entregue), `502` (falhou), `503` (Iris fora) |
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

## Manter o fork em dia

O código do fork fica em pastas próprias (`shared/iris.ts`, `server/iris/`, `client/src/iris/`, `docs/iris.md`). Os
arquivos originais só têm pontos de ligação curtos, marcados com `Fork (Iris)` ou `Fork:`. Para trazer as novidades do
original:

```
git fetch upstream
git merge upstream/main
```

Os conflitos, se houver, ficam nesses pontos de ligação.
