// Fork (Board): um bloco de tela que só é refeito quando a assinatura dele muda. O `render()` das abas e do modal roda
// a cada redesenho da interface (até algumas vezes por segundo): cada bloco compara a assinatura antes de mexer no
// DOM e, quando é refeito, devolve o foco a quem estava nele (pelo atributo `data-focus`).
import { h } from '../ui/dom';

export type Built = Node | null | undefined | false;

/** Um bloco da janela: só é refeito quando a assinatura muda, e devolve o foco a quem estava nele. */
export class Part {
  readonly el: HTMLElement;
  private sig: string | null = null;
  /** Quem recebe o foco quando o bloco for refeito (ex.: a linha que acabou de ser criada), pelo `data-focus`. */
  focusNext: string | null = null;

  constructor(cls: string, tagName: 'section' | 'div' | 'header' = 'section') {
    this.el = h(tagName, { class: cls, hidden: true });
  }

  reset(): void {
    this.sig = null;
    this.el.replaceChildren();
    this.el.hidden = true;
  }

  draw(sig: unknown, build: () => Built[]): void {
    const s = JSON.stringify(sig);
    if (s === this.sig) return;
    this.sig = s;
    const active = document.activeElement;
    const focus = this.focusNext ?? (active instanceof HTMLElement && this.el.contains(active) ? active.dataset.focus : undefined);
    this.focusNext = null;
    const nodes = build().filter((n): n is Node => !!n);
    this.el.replaceChildren(...nodes);
    this.el.hidden = nodes.length === 0;
    if (focus) this.el.querySelector<HTMLElement>(`[data-focus="${focus.replace(/["\\]/g, '\\$&')}"]`)?.focus({ preventScroll: true });
  }
}
