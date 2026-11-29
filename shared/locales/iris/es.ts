// Fork (Iris): traduções dos textos da integração com a Iris (client/src/iris/), num arquivo próprio para o
// `git merge upstream/main` não brigar com o es.ts original (que só espalha este objeto).
export const IRIS_ES: Readonly<Record<string, string>> = {
  // client/src/iris/model.ts
  "abandonada": "abandonada",
  "Tarefa da Iris": "Tarea de Iris",
  "não entregue: {0}": "no entregado: {0}",
  "não entregue": "no entregado",
  "respondida": "respondido",
  "entregue": "entregado",
  "A conversa com a Iris não funciona no modo demonstração.": "La conversación con Iris no funciona en el modo demostración.",
  "Volte ao vivo para conversar com a Iris.": "Vuelve al directo para conversar con Iris.",
  "A Iris está fora do ar.": "Iris está desconectada.",
  "A Iris está no ar, mas não recebe mensagens pelo escritório agora.": "Iris está conectada, pero ahora no recibe mensajes desde la oficina.",
  "A Iris não está conectada ao escritório agora.": "Iris no está conectada a la oficina ahora.",
  "Só dá para conversar com a Iris pelo próprio computador.": "Solo se puede conversar con Iris desde este ordenador.",

  // client/src/iris/stage.ts
  "Assistente": "Asistente",

  // client/src/iris/ui/badge.ts
  "Card {0}: {1}": "Tarjeta {0}: {1}",
  "Abrir o card {0}": "Abrir la tarjeta {0}",

  // client/src/iris/ui/panel.ts
  "fora do ar": "desconectada",
  "ouvindo": "escuchando",
  "pensando…": "pensando…",
  "falando": "hablando",
  "no ar": "conectada",
  "Conversar com a Iris": "Conversar con Iris",
  "Tarefas abertas": "Tareas abiertas",
  "Nenhuma conversa ainda. Escreva para a Iris aqui embaixo.": "Todavía no hay conversación. Escríbele a Iris aquí abajo.",
  "Mensagem para a Iris…": "Mensaje para Iris…",
  "Mensagem para a Iris": "Mensaje para Iris",
  "Conversa": "Conversación",
  "Conversar com a {0} ({1})": "Conversar con {0} ({1})",
  "A mensagem não chegou à Iris: {0}": "El mensaje no le llegó a Iris: {0}",
  "falha na entrega": "fallo en la entrega",
  "Ver {0} no escritório": "Ver a {0} en la oficina",
};
