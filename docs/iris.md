# Fork: a Iris no escritório

Este fork ([Hekxagonal/habblaud](https://github.com/Hekxagonal/habblaud), com `upstream` em
[marmottajr/habblaud](https://github.com/marmottajr/habblaud)) liga o Habblaud à **Iris**, a assistente de desktop do
repositório `assistent-iris`. A Iris cuida das tarefas dos agentes, que ficam ligadas aos cards do **My Workflow**.

O que aparece no escritório:

- **Card no agente:** o agente principal de uma sessão que a Iris acompanha ganha o selo do card (ex.: `L-62`) e o
  estado da tarefa, na barra lateral e nos detalhes, com o link do card.
- **Card na sala:** a placa da sala mostra os cards abertos daquela pasta.
- **A Iris na recepção:** a Iris fica atrás do balcão da recepção. O que ela diz (avisos de tarefa, lembretes, respostas)
  aparece como balão. Clicar nela abre o painel com a conversa, onde dá para escrever para ela.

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
