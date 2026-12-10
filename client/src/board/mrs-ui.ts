// Fork (Board): as peças de DOM que a lista e os detalhes dos merge requests dividem: o texto da fonte (limpo pelo
// texto rico do quadro, nunca por innerHTML), as etiquetas de status, os botões das ações de plugin e a linha de um
// campo de plugin.
import { tr } from '../../../shared/i18n';
import type { MrReviewer, MrSource } from '../../../shared/board';
import type { PluginAction, PluginField } from '../../../shared/board-plugin';
import { h } from '../ui/dom';
import { VOTE_COLOR, mergeStatusInfo, reviewerText, voteKind, type MrEntry } from './mrs-model';
import { safeHttpUrl } from './mrs-text';
import { renderRich } from './richtext';
import { BOARD_ICONS } from './sprites';
import type { BoardDeps } from './types';
import { button, linkButton, pluginTag, tag } from './ui';

export const MR_SOURCE_COLOR = { azure: 'blue', gitlab: 'orange', github: 'gray' } as const satisfies Record<MrSource, string>;

/** Um link para fora (outra aba), só com endereço http(s). */
export function externalLink(text: string, href: string, cls = 'bd-mr-link'): HTMLAnchorElement {
  return h('a', { class: cls, text, attrs: { href, target: '_blank', rel: 'noopener noreferrer' } });
}

/**
 * O texto de uma descrição ou de um comentário (Markdown ou HTML da fonte). O conteúdo não é confiável: passa pelo
 * limpador do quadro (board/sanitize.ts), que monta uma árvore nova só com as tags permitidas; as imagens viram links
 * e só endereços http(s)/mailto ficam clicáveis. É o mesmo texto rico do modal do card (board/richtext.ts).
 */
export function sourceTextBlock(format: 'html' | 'markdown', content: string, cls = ''): HTMLElement {
  const el = renderRich(format, content, { imageLabel: tr('imagem') });
  el.classList.add('bd-mr-text');
  if (cls) el.classList.add(cls);
  return el;
}

/** As etiquetas de status de um MR: o status (do núcleo ou do plugin) e "Rascunho". */
export function statusTags(entry: MrEntry): HTMLElement[] {
  const { mr } = entry;
  const out: HTMLElement[] = [tag({ text: entry.label, color: entry.color, class: 'bd-mr-status', hint: entry.plugin ? tr('Na fonte: {0}', [mr.sourceState]) : undefined })];
  if (mr.draft) out.push(tag({ text: tr('Rascunho'), color: 'gray', dashed: true }));
  return out;
}

/** A etiqueta do estado de merge (conflitos, pipeline, aprovações...). `all`: também os estados sem novidade. */
export function mergeTag(entry: MrEntry, all = false): HTMLElement | null {
  const info = mergeStatusInfo(entry.mr.mergeStatus);
  if (!info || (!all && (!info.notable || entry.mr.status !== 'open'))) return null;
  return tag({ text: info.label, color: info.color, hint: tr('Estado do merge na fonte: {0}', [entry.mr.mergeStatus ?? '']) });
}

/** Um revisor como etiqueta, na cor do voto. */
export function reviewerTag(r: MrReviewer): HTMLElement {
  const el = tag({ text: reviewerText(r), color: VOTE_COLOR[voteKind(r.vote)] });
  el.classList.add('bd-mr-wrap');
  return el;
}

/**
 * O botão de uma ação de plugin (`mrActions`). Com `href`, um link que abre em outra aba (só http/https); com `run`,
 * um botão que espera a ação terminar e avisa se ela falhar. Devolve null se a ação não tem o que fazer.
 */
export function actionControl(deps: BoardDeps, action: PluginAction, opts: { small?: boolean } = {}): HTMLElement | null {
  if (action.href) {
    const href = safeHttpUrl(action.href);
    if (!href) return null;
    const el = linkButton(action.label, href, { primary: action.primary, small: opts.small, icon: BOARD_ICONS.link });
    el.setAttribute('aria-label', tr('{0} (abre em outra aba)', [action.label]));
    return el;
  }
  const run = action.run;
  if (!run) return null;
  const el = button(
    action.label,
    () => {
      if (el.disabled) return;
      el.disabled = true;
      el.setAttribute('aria-busy', 'true');
      void Promise.resolve()
        .then(() => run())
        .catch((err: unknown) => deps.toast('warn', tr('{0} falhou: {1}', [action.label, err instanceof Error ? err.message : String(err)])))
        .finally(() => {
          el.disabled = false;
          el.removeAttribute('aria-busy');
          deps.invalidate();
        });
    },
    { primary: action.primary, small: opts.small },
  );
  return el;
}

/** O valor de um campo de plugin (`mrFields`): a etiqueta, se houver, e o texto ou o link. */
export function pluginFieldValue(field: PluginField): HTMLElement {
  const el = h('span', { class: 'bd-mr-field' });
  if (field.tag) el.append(pluginTag(field.tag));
  if (typeof field.value === 'string') {
    if (field.value) el.append(h('span', { class: 'bd-mr-field__text', text: field.value }));
  } else {
    const href = safeHttpUrl(field.value.href);
    el.append(href ? externalLink(field.value.text || href, href) : h('span', { class: 'bd-mr-field__text', text: field.value.text }));
  }
  return el;
}
