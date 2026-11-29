// Fork (Iris): traduções dos textos da integração com a Iris (client/src/iris/), num arquivo próprio para o
// `git merge upstream/main` não brigar com o fr.ts original (que só espalha este objeto).
export const IRIS_FR: Readonly<Record<string, string>> = {
  // client/src/iris/model.ts
  "abandonada": "abandonnée",
  "Tarefa da Iris": "Tâche d’Iris",
  "não entregue: {0}": "non remis : {0}",
  "não entregue": "non remis",
  "respondida": "répondu",
  "entregue": "remis",
  "A conversa com a Iris não funciona no modo demonstração.": "La conversation avec Iris ne fonctionne pas en mode démo.",
  "Volte ao vivo para conversar com a Iris.": "Revenez au direct pour discuter avec Iris.",
  "A Iris está fora do ar.": "Iris est hors ligne.",
  "A Iris está no ar, mas não recebe mensagens pelo escritório agora.": "Iris est en ligne, mais ne reçoit pas de messages depuis le bureau pour l’instant.",
  "A Iris não está conectada ao escritório agora.": "Iris n’est pas connectée au bureau pour l’instant.",
  "Só dá para conversar com a Iris pelo próprio computador.": "On ne peut discuter avec Iris que depuis cet ordinateur.",

  // client/src/iris/stage.ts
  "Assistente": "Assistante",

  // client/src/iris/ui/badge.ts
  "Card {0}: {1}": "Carte {0} : {1}",
  "Abrir o card {0}": "Ouvrir la carte {0}",

  // client/src/iris/ui/panel.ts
  "fora do ar": "hors ligne",
  "ouvindo": "à l’écoute",
  "pensando…": "réfléchit…",
  "falando": "parle",
  "no ar": "en ligne",
  "Conversar com a Iris": "Discuter avec Iris",
  "Tarefas abertas": "Tâches ouvertes",
  "Nenhuma conversa ainda. Escreva para a Iris aqui embaixo.": "Pas encore de conversation. Écrivez à Iris ci-dessous.",
  "Mensagem para a Iris…": "Message pour Iris…",
  "Mensagem para a Iris": "Message pour Iris",
  "Conversa": "Conversation",
  "Conversar com a {0} ({1})": "Discuter avec {0} ({1})",
  "A mensagem não chegou à Iris: {0}": "Le message n’est pas arrivé à Iris : {0}",
  "falha na entrega": "échec de la remise",
  "Ver {0} no escritório": "Voir {0} dans le bureau",
};
