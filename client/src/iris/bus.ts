// Fork (Iris): o clique na personagem (canvas, world/index.ts) abre o painel dela (iris/ui/panel.ts) sem mexer no
// contrato WorldApi nem na seleção de agentes/salas.
const openers = new Set<() => void>();

/** Avisa que alguém quer o painel da Iris (clique ou duplo clique na personagem). */
export function openIrisPanel(): void {
  for (const cb of openers) cb();
}

export function onOpenIrisPanel(cb: () => void): () => void {
  openers.add(cb);
  return () => void openers.delete(cb);
}
