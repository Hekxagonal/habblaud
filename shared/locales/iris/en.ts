// Fork (Iris): traduções dos textos da integração com a Iris (client/src/iris/), num arquivo próprio para o
// `git merge upstream/main` não brigar com o en.ts original (que só espalha este objeto).
export const IRIS_EN: Readonly<Record<string, string>> = {
  // client/src/iris/model.ts
  "abandonada": "abandoned",
  "Tarefa da Iris": "Iris task",
  "não entregue: {0}": "not delivered: {0}",
  "não entregue": "not delivered",
  "respondida": "answered",
  "entregue": "delivered",
  "A conversa com a Iris não funciona no modo demonstração.": "Chatting with Iris doesn't work in demo mode.",
  "Volte ao vivo para conversar com a Iris.": "Go back to live to chat with Iris.",
  "A Iris está fora do ar.": "Iris is offline.",
  "A Iris está no ar, mas não recebe mensagens pelo escritório agora.": "Iris is online, but can't receive messages from the office right now.",
  "A Iris não está conectada ao escritório agora.": "Iris isn't connected to the office right now.",
  "Só dá para conversar com a Iris pelo próprio computador.": "You can only chat with Iris from this computer.",

  // client/src/iris/stage.ts
  "Assistente": "Assistant",

  // client/src/iris/ui/badge.ts
  "Card {0}: {1}": "Card {0}: {1}",
  "Abrir o card {0}": "Open card {0}",

  // client/src/iris/ui/panel.ts
  "fora do ar": "offline",
  "ouvindo": "listening",
  "pensando…": "thinking…",
  "falando": "speaking",
  "no ar": "online",
  "Conversar com a Iris": "Chat with Iris",
  "Tarefas abertas": "Open tasks",
  "Nenhuma conversa ainda. Escreva para a Iris aqui embaixo.": "No conversation yet. Write to Iris below.",
  "Mensagem para a Iris…": "Message to Iris…",
  "Mensagem para a Iris": "Message to Iris",
  "Conversa": "Conversation",
  "Conversar com a {0} ({1})": "Chat with {0} ({1})",
  "A mensagem não chegou à Iris: {0}": "The message didn't reach Iris: {0}",
  "falha na entrega": "delivery failed",
  "Ver {0} no escritório": "Show {0} in the office",
};
