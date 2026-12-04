// Fork (Iris): o perfil da Iris na gaveta da direita (ui/drawer.ts), no mesmo lugar, estilo e peças da gaveta dos
// agentes. Abre pelo clique nela (canvas), pela entrada da barra lateral ou pelo botão da barra do topo (iris/bus.ts).
// Seções: perfil (avatar, ícone, estado, papel, onde está), Agora, tarefas abertas, conversa (por sessão, com a caixa de
// mensagem, o seletor Trabalho/Casual e o "Abrir chat"), vida social, agentes disparados, linha do tempo e estatísticas.
// As conversas, as sessões abertas e a linha do tempo vêm de GET /api/iris/profile, relido quando o profileRev do
// snapshot muda. Fora do ar, o painel continua aberto só para leitura (como a gaveta de um agente que saiu).
import { IRIS_MODES, IRIS_TEXT_MAX, type IrisInfo, type IrisMode, type IrisProfile, type IrisSpawned, type IrisTask, type IrisTimelineItem } from '../../../../shared/iris';
import type { AgentInfo } from '../../../../shared/types';
import { tr } from '../../../../shared/i18n';
import { updateAvatar, createAvatarPlaceholder } from '../../ui/avatar';
import { enterSends } from '../../ui/composer-model';
import type { UiContext } from '../../ui/context';
import { h, iconButton, KeyedList, setAttr, setHidden, setText, setTitle, setVariant } from '../../ui/dom';
import { formatClock, formatDateTime, relativeTime, shortPath } from '../../ui/format';
import { renderMarkdown } from '../../ui/markdown';
import { createStatusDot, updateStatusDot } from '../../ui/widgets';
import { bondBetween, TRAITS, type Persona } from '../../world/social/persona';
import { irisSocialState, irisToast } from '../bus';
import { isAvatar3dOpen, toggleAvatar3d } from '../avatar3d/bus';
import { CUBE_ICON } from '../avatar3d/panel';
import { chatBlocked, panelTasks, sendErrorText, taskStatusLabel } from '../model';
import {
  activityView,
  chatItems,
  irisStatsView,
  modeLabel,
  openChatNotice,
  profileFetchNeeded,
  roundText,
  spawnedItems,
  spawnedResult,
  timelineItems,
  whereText,
  type IrisChatItem,
} from '../profile';
import { irisPersona, irisSeed } from '../routine';
import type { IrisRound } from '../stage';
import { createIrisChip, updateIrisChip } from './badge';
import { IrisQuestionsView } from './question';
import { moodLabel } from './panel';
import { createIrisMark, IRIS_AVATAR, irisDotStatus } from './side';
import './iris.css';
// Fork (Board): com o quadro de cards nesta página, o link do perfil abre o quadro daqui (client/src/board/world-bus.ts).
import { boardOffice, type OfficeCardView } from '../../board/world-bus';

export const IRIS_MESSAGES_URL = '/api/iris/messages';
export const IRIS_PROFILE_URL = '/api/iris/profile';
export const IRIS_OPEN_CHAT_URL = '/api/iris/open-chat';

/** Itens da linha do tempo mostrados de início; "Mostrar mais" acrescenta outro tanto (como na gaveta dos agentes). */
const TIMELINE_STEP = 15;
/** Perto do fim da conversa (px): a mensagem nova rola até ela. */
const NEAR_END_PX = 80;

// ---------------------------------------------------------------- peças (as mesmas classes da gaveta dos agentes)

function section(title: string, ...children: (Node | null)[]): { el: HTMLElement; title: HTMLElement; extra: HTMLElement } {
  const t = h('h3', { class: 'ui-sec__title', text: title });
  const extra = h('span', { class: 'ui-sec__extra' });
  const el = h('section', { class: 'ui-sec' }, h('div', { class: 'ui-sec__head' }, t, extra), ...children.filter((c): c is Node => !!c));
  return { el, title: t, extra };
}

/** Lista chave/valor de linhas fixas (dl.ui-kv.ui-stats, como as Estatísticas do agente). */
class Kv<K extends string> {
  readonly el: HTMLElement;
  private rows = new Map<K, HTMLElement>();

  constructor(defs: readonly [K, string][]) {
    this.el = h('dl', { class: 'ui-kv ui-stats' });
    for (const [key, label] of defs) {
      const dd = h('dd');
      this.rows.set(key, dd);
      this.el.append(h('dt', { text: label }), dd);
    }
  }

  set(key: K, value: string): void {
    setText(this.rows.get(key)!, value);
  }
}

// ---------------------------------------------------------------- bolhas da conversa

interface MsgRefs {
  body: HTMLElement;
  origin: HTMLElement;
  time: HTMLElement;
  delivery: HTMLElement;
  error: HTMLElement;
  sig: string;
}

const msgRefs = new WeakMap<HTMLElement, MsgRefs>();

function createMsg(): HTMLElement {
  const body = h('div', { class: 'iris-msg__body' });
  const origin = h('span', { class: 'iris-msg__origin', hidden: true });
  const time = h('time', { class: 'iris-msg__time' });
  const delivery = h('span', { class: 'iris-msg__delivery', hidden: true });
  const error = h('p', { class: 'iris-msg__error', hidden: true });
  const li = h('li', { class: 'iris-msg' }, body, error, h('span', { class: 'iris-msg__meta' }, origin, time, delivery));
  msgRefs.set(li, { body, origin, time, delivery, error, sig: '' });
  return li;
}

function pendingLabel(p: IrisChatItem['pending']): string {
  if (p === 'failed') return tr('não entregue');
  if (p === 'answered') return tr('respondida');
  return p ? tr('entregue') : '';
}

function updateMsg(li: HTMLElement, m: IrisChatItem, now: number): void {
  const r = msgRefs.get(li)!;
  setVariant(li, 'is-', m.side);
  li.classList.toggle('is-notice', m.notice);
  li.classList.toggle('is-error', !!m.error);
  li.classList.toggle('is-pending', !!m.pending);
  // O texto dela passa pelo markdown (o mesmo do terminal e das entregas); o seu fica como foi escrito.
  const sig = `${m.side}|${m.text}`;
  if (r.sig !== sig) {
    r.sig = sig;
    if (m.side === 'iris') {
      r.body.className = 'iris-msg__body ui-md';
      r.body.replaceChildren(renderMarkdown(m.text));
    } else {
      r.body.className = 'iris-msg__body is-plain';
      r.body.textContent = m.text;
    }
  }
  setText(r.origin, m.origin);
  setHidden(r.origin, !m.origin);
  setText(r.time, relativeTime(m.at, now));
  setTitle(r.time, formatDateTime(m.at));
  setAttr(r.time, 'datetime', new Date(m.at).toISOString());
  const mark = pendingLabel(m.pending);
  setText(r.delivery, mark);
  setHidden(r.delivery, !mark);
  r.delivery.classList.toggle('is-failed', m.pending === 'failed');
  r.delivery.classList.toggle('is-answered', m.pending === 'answered');
  setText(r.error, m.error);
  setHidden(r.error, !m.error);
}

// ---------------------------------------------------------------- linhas das outras listas

function createTimelineItem(): HTMLElement {
  return h('li', { class: 'ui-tl' }, h('span', { class: 'ui-tl__icon', attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'ui-tl__text' }), h('time', { class: 'ui-tl__time' }));
}

function updateTimelineItem(li: HTMLElement, t: IrisTimelineItem, now: number): void {
  const [icon, text, time] = li.children as unknown as HTMLElement[];
  setText(icon, t.icon || '·');
  setText(text, t.text);
  setText(time, formatClock(t.at, false));
  setAttr(time, 'datetime', new Date(t.at).toISOString());
  setTitle(li, `${formatDateTime(t.at)} (${relativeTime(t.at, now)}) · ${t.text}`);
  li.classList.toggle('is-error', t.kind === 'error');
  setVariant(li, 'iris-tl--', t.kind);
}

function createSpawned(): HTMLElement {
  return h(
    'li',
    { class: 'iris-spawned__item' },
    h('span', { class: 'iris-spawned__head' }, h('strong', { class: 'iris-spawned__name' }), h('span', { class: 'iris-spawned__card', hidden: true }), h('time', { class: 'iris-spawned__time' })),
    h('span', { class: 'iris-spawned__folder' }),
    h('span', { class: 'iris-spawned__result' }),
  );
}

function updateSpawned(li: HTMLElement, s: IrisSpawned, now: number): void {
  const [head, folder, result] = li.children as unknown as HTMLElement[];
  const [name, card, time] = head.children as unknown as HTMLElement[];
  setText(name, s.name);
  setTitle(name, s.name);
  setText(card, s.card ?? '');
  setHidden(card, !s.card);
  setText(time, relativeTime(s.at, now));
  setTitle(time, formatDateTime(s.at));
  setText(folder, shortPath(s.folder));
  setTitle(folder, s.folder);
  setText(result, `${s.ok ? '✅' : '❌'} ${spawnedResult(s)}`);
  result.classList.toggle('is-error', !s.ok);
  li.classList.toggle('is-failed', !s.ok);
}

function createRound(): HTMLElement {
  return h('li', { class: 'iris-rounds__item' }, h('span', { class: 'iris-rounds__text' }), h('time', { class: 'iris-rounds__time' }));
}

function updateRound(li: HTMLElement, r: IrisRound, now: number): void {
  const [text, time] = li.children as unknown as HTMLElement[];
  const t = roundText(r);
  setText(text, t);
  setTitle(text, t);
  setText(time, relativeTime(r.at, now));
  setTitle(time, formatDateTime(r.at));
}

interface TaskRow {
  task: IrisTask;
  agent: AgentInfo | undefined;
}

/** Fork (Board): o card em papel de cada tarefa da lista (board/office-card.ts). */
const taskPapers = new WeakMap<HTMLElement, OfficeCardView>();

// ---------------------------------------------------------------- o perfil

export class IrisProfileView {
  readonly el: HTMLElement;
  /** A última Iris vista (fora do ar, o painel continua mostrando o que sabia). */
  private last: IrisInfo | undefined;
  private profile: IrisProfile | null = null;
  private loadedRev: number | null = null;
  private inflight = false;
  /** Sessão mostrada na conversa (e para onde a mensagem vai); segue a da Iris até você escolher. */
  private mode: IrisMode = 'work';
  private modeTouched = false;
  /** Última bolha da conversa já vista (para rolar até o fim quando chega uma nova). */
  private lastChatKey = '';
  private timelineShown = TIMELINE_STEP;
  private sending = false;
  private opening = false;
  private statusText = '';
  private statusError = false;
  private keys = { traits: '', bonds: '' };

  private readonly avatar: HTMLElement;
  /** Abre e fecha o Avatar 3D ao lado (iris/avatar3d/panel.ts). */
  private readonly a3dBtn: HTMLButtonElement;
  private readonly name: HTMLElement;
  private readonly where: HTMLElement;
  private readonly workflow: HTMLAnchorElement;
  private readonly gone: HTMLElement;
  private readonly dot: HTMLElement;
  private readonly statusLabel: HTMLElement;
  private readonly statusSince: HTMLElement;
  private readonly actIcon: HTMLElement;
  private readonly actText: HTMLElement;
  private readonly actTime: HTMLElement;
  private readonly tasksSec: ReturnType<typeof section>;
  private readonly tasks: KeyedList<TaskRow>;
  private readonly chatSec: ReturnType<typeof section>;
  private readonly chatScroll: HTMLElement;
  private readonly chat: KeyedList<IrisChatItem>;
  private readonly chatEmpty: HTMLElement;
  /** As perguntas dela ao usuário, no fim da conversa (iris/ui/question.ts). */
  private readonly questions: IrisQuestionsView;
  private readonly modeBtns: Record<IrisMode, HTMLButtonElement>;
  private readonly box: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly openBtn: HTMLButtonElement;
  private readonly blocked: HTMLElement;
  private readonly status: HTMLElement;
  private readonly socialSec: ReturnType<typeof section>;
  private readonly socialWhere: HTMLElement;
  private readonly traits: HTMLElement;
  private readonly phrase: HTMLElement;
  private readonly friends: HTMLElement;
  private readonly rivals: HTMLElement;
  private readonly friendsRow: HTMLElement;
  private readonly rivalsRow: HTMLElement;
  private readonly rounds: KeyedList<IrisRound>;
  private readonly roundsEmpty: HTMLElement;
  private readonly spawnedSec: ReturnType<typeof section>;
  private readonly spawned: KeyedList<IrisSpawned>;
  private readonly spawnedEmpty: HTMLElement;
  private readonly timelineSec: ReturnType<typeof section>;
  private readonly timeline: KeyedList<IrisTimelineItem>;
  private readonly timelineEmpty: HTMLElement;
  private readonly timelineMore: HTMLButtonElement;
  private readonly timelineLess: HTMLButtonElement;
  private readonly statsToday: Kv<'tools' | 'tokensIn' | 'tokensOut' | 'spawned' | 'start'>;
  private readonly statsUsage: Kv<'month' | 'today' | 'remaining'>;
  private readonly statsCaption: HTMLElement;
  private readonly statsBody: HTMLElement;
  private readonly statsEmpty: HTMLElement;

  constructor(private readonly ctx: UiContext) {
    // ---- perfil (cabeçalho)
    this.avatar = createAvatarPlaceholder('lg');
    updateAvatar(this.avatar, IRIS_AVATAR, 'lg');
    this.name = h('h2', { class: 'ui-hero__name' });
    this.a3dBtn = iconButton(CUBE_ICON, tr('Avatar 3D'), () => toggleAvatar3d(), 'ui-icon-btn--sm iris-a3d-btn');
    this.a3dBtn.setAttribute('aria-controls', 'iris-a3d');
    this.where = h('span', { class: 'iris-hero__where-text' });
    this.workflow = h('a', { class: 'iris-hero__workflow', text: 'My Workflow ↗', hidden: true, attrs: { target: '_blank', rel: 'noopener' } }) as HTMLAnchorElement;
    // Fork (Board): com o quadro nesta página, o clique simples abre a tela dele aqui mesmo (sem aba nova)
    this.workflow.addEventListener('click', (e) => {
      if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && boardOffice.openBoard()) e.preventDefault();
    });
    const heroText = h(
      'div',
      { class: 'ui-hero__text' },
      h('div', { class: 'ui-hero__line' }, this.name, h('span', { class: 'ui-role iris-role', text: tr('Assistente') }), this.a3dBtn),
      h('div', { class: 'ui-hero__acc' }, createIrisMark('md'), h('span', { class: 'ui-hero__acc-name', text: tr('Assistente de desktop') }), this.workflow),
      h('div', { class: 'ui-hero__where' }, h('span', { class: 'ui-muted', text: tr('Onde') }), this.where),
    );
    this.gone = h('p', { class: 'ui-gone', text: tr('A Iris está fora do ar. O painel mostra o que ela mandou por último, só para leitura.'), hidden: true });
    this.dot = createStatusDot();
    this.statusLabel = h('span', { class: 'ui-status__text' });
    this.statusSince = h('span', { class: 'ui-status__since' });
    const statusRow = h('div', { class: 'ui-status' }, h('span', { class: 'ui-status__label' }, this.dot, this.statusLabel, this.statusSince));

    // ---- agora
    this.actIcon = h('span', { class: 'ui-now__icon', attrs: { 'aria-hidden': 'true' } });
    this.actText = h('span', { class: 'ui-now__text' });
    this.actTime = h('span', { class: 'ui-now__time' });
    const nowSec = section(tr('Agora'), h('div', { class: 'ui-now' }, this.actIcon, h('div', { class: 'ui-now__body' }, this.actText, this.actTime)));

    // ---- tarefas que ela acompanha
    const tasksList = h('ul', { class: 'iris-tasks' });
    this.tasksSec = section(tr('Tarefas abertas'), tasksList);
    this.tasks = new KeyedList<TaskRow>(tasksList, { animate: false, key: (r) => r.task.id, create: () => this.createTask(), update: (li, r) => this.updateTask(li, r) });

    // ---- conversa e caixa de mensagem
    const chatList = h('ol', { class: 'iris-chat__list' });
    this.chatEmpty = h('p', { class: 'iris-chat__empty' });
    this.questions = new IrisQuestionsView(() => this.ctx.invalidate());
    this.chatScroll = h('div', { class: 'iris-chat', attrs: { 'aria-live': 'polite' } }, this.chatEmpty, chatList, this.questions.el);
    this.chat = new KeyedList<IrisChatItem>(chatList, { animate: false, key: (m) => m.key, create: createMsg, update: (li, m) => updateMsg(li, m, this.ctx.now()) });

    const seg = h('div', { class: 'ui-seg iris-mode', role: 'radiogroup', attrs: { 'aria-label': tr('Sessão da conversa') } });
    const modeBtns = {} as Record<IrisMode, HTMLButtonElement>;
    for (const m of IRIS_MODES) {
      const b = h('button', {
        class: 'ui-seg__opt',
        type: 'button',
        role: 'radio',
        text: modeLabel(m),
        title: m === 'work' ? tr('A conversa de trabalho da Iris') : tr('A conversa casual da Iris'),
        attrs: { 'aria-checked': 'false' },
        on: { click: () => this.pickMode(m) },
      });
      modeBtns[m] = b;
      seg.append(b);
    }
    this.modeBtns = modeBtns;
    this.openBtn = h('button', { class: 'ui-btn ui-btn--sm iris-open-chat', type: 'button', text: tr('Abrir chat'), title: tr('Abre a janela de chat da Iris no computador, nesta sessão'), on: { click: () => void this.openChat() } });
    this.box = h('textarea', {
      class: 'ui-msg__input iris-input',
      attrs: { rows: 2, maxlength: IRIS_TEXT_MAX, autocomplete: 'off', enterkeyhint: 'send', placeholder: tr('Mensagem para a Iris…'), 'aria-label': tr('Mensagem para a Iris') },
    });
    this.box.addEventListener('input', () => this.syncButtons());
    this.box.addEventListener('keydown', (e) => {
      // os atalhos globais (F, T, /...) não valem dentro da caixa; o Esc continua fechando o painel
      if (!e.ctrlKey && !e.metaKey && e.key !== 'Escape') e.stopPropagation();
      if (enterSends(e)) {
        e.preventDefault();
        void this.send();
      }
    });
    this.sendBtn = h('button', { class: 'ui-btn ui-msg__send', type: 'button', title: tr('Mandar (Enter)'), on: { click: () => void this.send() } }, tr('Enviar'));
    this.blocked = h('p', { class: 'ui-msg__hint iris-blocked', hidden: true });
    this.status = h('p', { class: 'ui-msg__status', role: 'status', hidden: true, attrs: { 'aria-live': 'polite' } });
    const composer = h(
      'div',
      { class: 'ui-msg ui-msg--drawer iris-composer' },
      h('div', { class: 'iris-composer__bar' }, seg, this.openBtn),
      this.blocked,
      h('div', { class: 'ui-msg__row' }, this.box, this.sendBtn),
      h('p', { class: 'ui-msg__tip', text: tr('Enter envia; Shift+Enter quebra a linha.') }),
      this.status,
    );
    this.chatSec = section(tr('Conversa'), this.chatScroll, composer);

    // ---- vida social
    this.socialWhere = h('p', { class: 'ui-social__doing' });
    this.traits = h('div', { class: 'ui-social__traits' });
    this.phrase = h('p', { class: 'ui-social__phrase' });
    this.friends = h('span', { class: 'ui-social__names' });
    this.rivals = h('span', { class: 'ui-social__names' });
    this.friendsRow = h('p', { class: 'ui-social__bond' }, h('span', { class: 'ui-social__bond-label', text: tr('💛 Amizades') }), this.friends);
    this.rivalsRow = h('p', { class: 'ui-social__bond' }, h('span', { class: 'ui-social__bond-label', text: tr('⚔️ Rivalidades') }), this.rivals);
    const roundsList = h('ul', { class: 'iris-rounds' });
    this.roundsEmpty = h('p', { class: 'ui-muted ui-small', text: tr('Nenhuma roda desde que a página abriu.') });
    this.rounds = new KeyedList<IrisRound>(roundsList, { animate: false, key: (r) => String(r.id), create: createRound, update: (li, r) => updateRound(li, r, this.ctx.now()) });
    this.socialSec = section(
      tr('Vida social'),
      this.socialWhere,
      this.traits,
      this.phrase,
      this.friendsRow,
      this.rivalsRow,
      h('h4', { class: 'iris-sub', text: tr('Rodas recentes') }),
      roundsList,
      this.roundsEmpty,
    );
    this.socialSec.el.classList.add('ui-social');

    // ---- agentes disparados
    const spawnedList = h('ul', { class: 'iris-spawned' });
    this.spawnedEmpty = h('p', { class: 'ui-muted ui-small', text: tr('Nenhuma sessão aberta por ela ainda.') });
    this.spawnedSec = section(tr('Agentes disparados'), spawnedList, this.spawnedEmpty);
    this.spawned = new KeyedList<IrisSpawned>(spawnedList, { animate: false, key: (s) => s.id, create: createSpawned, update: (li, s) => updateSpawned(li, s, this.ctx.now()) });

    // ---- linha do tempo
    const tl = h('ol', { class: 'ui-timeline' });
    this.timelineEmpty = h('p', { class: 'ui-muted ui-small', text: tr('Nada na linha do tempo ainda.') });
    this.timelineMore = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', on: { click: () => this.showTimeline(this.timelineShown + TIMELINE_STEP) } });
    this.timelineLess = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Mostrar menos'), on: { click: () => this.showTimeline(TIMELINE_STEP) } });
    this.timelineSec = section(tr('Linha do tempo'), tl, this.timelineEmpty, h('div', { class: 'ui-timeline__more' }, this.timelineMore, this.timelineLess));
    this.timeline = new KeyedList<IrisTimelineItem>(tl, { animate: false, key: (t) => `${t.at}|${t.kind}|${t.text}`, create: createTimelineItem, update: (li, t) => updateTimelineItem(li, t, this.ctx.now()) });

    // ---- estatísticas
    this.statsToday = new Kv([
      ['tools', tr('Chamadas de ferramenta')],
      ['tokensIn', tr('Tokens de entrada')],
      ['tokensOut', tr('Tokens de saída')],
      ['spawned', tr('Agentes disparados')],
      ['start', tr('Início')],
    ]);
    this.statsUsage = new Kv([
      ['month', tr('API este mês')],
      ['today', tr('API hoje')],
      ['remaining', tr('Saldo restante')],
    ]);
    this.statsCaption = h('p', { class: 'iris-stats__caption' });
    this.statsEmpty = h('p', { class: 'ui-muted ui-small', text: tr('A Iris ainda não mandou os números.') });
    this.statsBody = h(
      'div',
      { class: 'iris-stats' },
      h('h4', { class: 'iris-sub', text: tr('Hoje') }),
      this.statsToday.el,
      h('h4', { class: 'iris-sub', text: tr('Consumo') }),
      this.statsUsage.el,
      this.statsCaption,
    );
    const statsSec = section(tr('Estatísticas'), this.statsBody, this.statsEmpty);

    this.el = h(
      'div',
      { class: 'ui-drawer__view ui-agent-view iris-view' },
      h('div', { class: 'ui-hero' }, this.avatar, heroText),
      this.gone,
      statusRow,
      nowSec.el,
      this.tasksSec.el,
      this.chatSec.el,
      this.socialSec.el,
      this.spawnedSec.el,
      this.timelineSec.el,
      statsSec.el,
    );
  }

  /** A gaveta passou a mostrar a Iris: perfil relido, sessão da conversa de volta à dela, conversa rolada até o fim. */
  open(): void {
    this.loadedRev = null;
    this.modeTouched = false;
    this.lastChatKey = '';
    this.timelineShown = TIMELINE_STEP;
    requestAnimationFrame(() => {
      if (!this.box.disabled && !this.ctx.isNarrow()) this.box.focus({ preventScroll: true });
    });
  }

  /** A gaveta deixou de mostrar a Iris: a caixa escondida não fica com o foco (engoliria os atalhos globais). */
  close(): void {
    if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }

  private get live(): IrisInfo | undefined {
    // a Iris de agora (no timelapse também: a conversa é a de agora)
    return (this.ctx.store.liveSnapshot ?? this.ctx.store.snapshot)?.iris;
  }

  render(): void {
    const info = this.live;
    if (info) this.last = info;
    const iris = this.last;
    const online = !!info?.online;
    const now = this.ctx.now();
    if (!this.modeTouched && iris) this.mode = iris.mode;
    this.maybeFetch(iris?.profileRev);

    // ---- perfil
    setText(this.name, iris?.name ?? 'Iris');
    const a3d = isAvatar3dOpen();
    setAttr(this.a3dBtn, 'aria-pressed', String(a3d));
    setTitle(this.a3dBtn, a3d ? tr('Fechar o Avatar 3D') : tr('Abrir o Avatar 3D'));
    // Fork (Board): com o quadro de cards nesta página, o link abre o quadro daqui (a Iris nova nem manda o workflowUrl)
    const here = boardOffice.href();
    const wf = here ?? iris?.workflowUrl;
    setHidden(this.workflow, !wf);
    setAttr(this.workflow, 'href', wf ?? null);
    setText(this.workflow, here ? `${tr('Quadro de cards')} ↗` : 'My Workflow ↗');
    const social = online ? irisSocialState() : null;
    setText(this.where, social ? whereText(social.where) : online ? tr('💁 No balcão da recepção') : tr('fora do escritório'));
    setHidden(this.gone, online);
    this.el.classList.toggle('is-gone', !online);
    updateStatusDot(this.dot, irisDotStatus(online, iris?.mood));
    const mood = moodLabel(info);
    setText(this.statusLabel, online ? (mood === tr('no ar') ? tr('online') : `${tr('online')} · ${mood}`) : tr('fora do ar'));
    setText(this.statusSince, iris?.lastSeenAt ? relativeTime(iris.lastSeenAt, now) : '');
    setTitle(this.statusSince, iris?.lastSeenAt ? tr('Último sinal da Iris: {0}', [formatClock(iris.lastSeenAt)]) : '');
    setHidden(this.statusSince, online || !iris?.lastSeenAt);

    // ---- agora
    const act = online ? activityView(iris?.activity, now) : null;
    setText(this.actIcon, act?.icon ?? (online ? '💁' : '·'));
    setText(this.actText, act?.text ?? (online ? tr('Nada no momento: esperando um pedido') : tr('Fora do ar')));
    setText(this.actTime, act?.meta ?? '');
    setHidden(this.actTime, !act);
    if (act && iris?.activity) setTitle(this.actTime, tr('Desde {0}', [formatClock(iris.activity.since)]));

    // ---- tarefas abertas (com o agente que trabalha em cada uma, pela sessão, para ir até ele)
    const agents = this.ctx.store.snapshot?.agents ?? [];
    const rows = panelTasks(iris).map((task) => ({ task, agent: task.sessionId ? agents.find((a) => a.sessionId === task.sessionId && a.kind === 'main') : undefined }));
    setHidden(this.tasksSec.el, rows.length === 0);
    setText(this.tasksSec.extra, rows.length ? String(rows.length) : '');
    this.tasks.sync(rows);

    this.renderChat(iris, online);
    this.renderSocial(social, online, agents);
    this.renderLists();
    this.renderStats(iris);
  }

  // ---------------------------------------------------------------- perfil (GET /api/iris/profile)

  private maybeFetch(rev: number | undefined): void {
    if (!profileFetchNeeded({ open: true, inflight: this.inflight, loadedRev: this.loadedRev, rev })) return;
    this.inflight = true;
    const want = rev!;
    let got: number | null = null;
    fetch(IRIS_PROFILE_URL, { headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) return;
        const p = (await res.json()) as IrisProfile;
        if (p && typeof p === 'object' && p.chat) {
          this.profile = p;
          got = typeof p.rev === 'number' ? p.rev : want;
        }
      })
      .catch(() => {
        // Sem perfil: a conversa mostra só as mensagens mandadas daqui; tenta de novo quando a revisão mudar.
      })
      .finally(() => {
        this.inflight = false;
        // a revisão do perfil lido (pode ser mais nova que a do snapshot); sem perfil, a pedida (não insiste em loop)
        this.loadedRev = got ?? want;
        this.ctx.invalidate();
      });
  }

  // ---------------------------------------------------------------- conversa

  private pickMode(m: IrisMode): void {
    if (this.mode === m && this.modeTouched) return;
    this.mode = m;
    this.modeTouched = true;
    this.lastChatKey = '';
    this.ctx.invalidate();
  }

  private renderChat(iris: IrisInfo | undefined, online: boolean): void {
    for (const m of IRIS_MODES) {
      const on = m === this.mode;
      setAttr(this.modeBtns[m], 'aria-checked', String(on));
      this.modeBtns[m].classList.toggle('is-on', on);
    }
    setText(this.chatSec.extra, modeLabel(this.mode));
    const items = chatItems(this.profile, iris?.lines, this.mode);
    const nearEnd = this.chatScroll.scrollHeight - this.chatScroll.scrollTop - this.chatScroll.clientHeight < NEAR_END_PX;
    this.chat.sync(items);
    this.questions.sync(iris?.questions, this.mode, online, this.ctx.now());
    const asked = this.questions.el.childElementCount;
    setHidden(this.chatEmpty, items.length > 0 || asked > 0);
    setText(
      this.chatEmpty,
      !this.profile && this.inflight
        ? tr('Carregando a conversa…')
        : this.mode === 'casual'
          ? tr('Nenhuma mensagem na conversa casual ainda.')
          : tr('Nenhuma mensagem na conversa de trabalho ainda.'),
    );
    // rola até o fim ao abrir, ao trocar de sessão e quando chega mensagem nova (se você já estava perto do fim)
    const key = `${this.mode}|${items[items.length - 1]?.key ?? ''}|${items.length}|${asked}`;
    if (key !== this.lastChatKey) {
      const first = !this.lastChatKey;
      this.lastChatKey = key;
      if (first || nearEnd || items[items.length - 1]?.pending) requestAnimationFrame(() => (this.chatScroll.scrollTop = this.chatScroll.scrollHeight));
    }

    const why = chatBlocked(online ? iris : undefined, { mock: this.ctx.store.mock, replaying: false });
    setHidden(this.blocked, !why);
    setText(this.blocked, why ?? '');
    this.box.disabled = !!why;
    this.openBtn.disabled = !!why || this.opening;
    setText(this.status, this.statusText);
    setHidden(this.status, !this.statusText);
    this.status.classList.toggle('is-error', this.statusError);
    this.syncButtons();
  }

  private syncButtons(): void {
    this.sendBtn.disabled = this.box.disabled || this.sending || !this.box.value.trim();
  }

  private setStatus(text: string, error = false): void {
    this.statusText = text;
    this.statusError = error;
    this.ctx.invalidate();
  }

  /** POST /api/iris/messages {text, mode}: a mensagem entra no fim da conversa como pendente até a resposta chegar. */
  private async send(): Promise<void> {
    const text = this.box.value.trim();
    if (!text || this.sending || this.box.disabled) return;
    const mode = this.mode;
    this.sending = true;
    this.syncButtons();
    this.setStatus(tr('Mandando…'));
    try {
      const res = await fetch(IRIS_MESSAGES_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, mode }) });
      const body: unknown = await res.json().catch(() => null);
      if (res.status === 202 || res.status === 502) {
        // a mensagem entrou na conversa (a marca de entrega mostra se a Iris recebeu)
        if (this.box.value.trim() === text) this.box.value = '';
        const err = (body as { error?: string } | null)?.error;
        if (res.status === 502) this.setStatus(tr('A mensagem não chegou à Iris: {0}', [err ?? tr('falha na entrega')]), true);
        else this.setStatus('');
      } else this.setStatus(sendErrorText(res.status, body), true);
    } catch {
      this.setStatus(tr('Sem conexão com o Habblaud.'), true);
    } finally {
      this.sending = false;
      this.syncButtons();
    }
  }

  /** POST /api/iris/open-chat {mode}: a Iris abre a janela de chat dela no computador (toast com o resultado). */
  private async openChat(): Promise<void> {
    if (this.opening || this.openBtn.disabled) return;
    const mode = this.mode;
    this.opening = true;
    this.openBtn.disabled = true;
    try {
      const res = await fetch(IRIS_OPEN_CHAT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
      const body: unknown = await res.json().catch(() => null);
      const n = openChatNotice(res.status, body, mode);
      irisToast(n.level, n.text);
    } catch {
      irisToast('warn', tr('Sem conexão com o Habblaud.'));
    } finally {
      this.opening = false;
      this.ctx.invalidate();
    }
  }

  // ---------------------------------------------------------------- vida social

  private renderSocial(social: ReturnType<typeof irisSocialState>, online: boolean, agents: readonly AgentInfo[]): void {
    const p: Persona = irisPersona();
    setText(this.socialWhere, social ? whereText(social.where) : online ? '' : tr('fora do escritório'));
    setHidden(this.socialWhere, !this.socialWhere.textContent);
    const tk = p.traits.join('|');
    if (tk !== this.keys.traits) {
      this.keys.traits = tk;
      this.traits.replaceChildren(...p.traits.map((t) => h('span', { class: 'ui-trait', title: TRAITS[t].desc, text: `${TRAITS[t].emoji} ${TRAITS[t].label}` })));
    }
    setText(this.phrase, tr('Bordão: “{0}”', [p.catchphrase]));

    // amizades e rivalidades com quem está no escritório agora (as mesmas regras das rodas: personaFor/bondBetween)
    const seed = irisSeed();
    const bonds = online
      ? agents
          .filter((a) => a.status !== 'offline')
          .map((a) => ({ a, kind: bondBetween(seed, a.seed) }))
          .filter((b): b is { a: AgentInfo; kind: 'amizade' | 'rivalidade' } => !!b.kind)
          .sort((x, y) => x.a.name.localeCompare(y.a.name))
      : [];
    const bk = bonds.map((b) => `${b.a.id}:${b.kind}:${b.a.name}`).join('|');
    if (bk !== this.keys.bonds) {
      this.keys.bonds = bk;
      const link = (a: AgentInfo) => h('button', { class: 'ui-social__name', type: 'button', text: a.name, title: tr('Ver {0}', [a.name]), on: { click: () => this.ctx.select({ type: 'agent', id: a.id }, { focus: true }) } });
      const friends = bonds.filter((b) => b.kind === 'amizade').map((b) => b.a);
      const rivals = bonds.filter((b) => b.kind === 'rivalidade').map((b) => b.a);
      this.friends.replaceChildren(...friends.map(link));
      this.rivals.replaceChildren(...rivals.map(link));
      setHidden(this.friendsRow, !friends.length);
      setHidden(this.rivalsRow, !rivals.length);
    }

    const rounds = social?.rounds ?? [];
    this.rounds.sync(rounds);
    setHidden(this.roundsEmpty, rounds.length > 0);
    setText(this.socialSec.extra, rounds.length ? String(rounds.length) : '');
  }

  // ---------------------------------------------------------------- sessões abertas e linha do tempo

  private showTimeline(n: number): void {
    this.timelineShown = Math.max(TIMELINE_STEP, n);
    this.ctx.invalidate();
  }

  private renderLists(): void {
    const spawned = spawnedItems(this.profile?.spawned);
    this.spawned.sync(spawned);
    setHidden(this.spawnedEmpty, spawned.length > 0);
    const count = Math.max(spawned.length, this.last?.spawnedCount ?? 0);
    setText(this.spawnedSec.extra, count ? String(count) : '');

    const all = timelineItems(this.profile?.timeline);
    const items = all.slice(0, this.timelineShown);
    const hiddenCount = Math.max(0, all.length - this.timelineShown);
    this.timeline.sync(items);
    setHidden(this.timelineEmpty, all.length > 0);
    setHidden(this.timelineMore, hiddenCount === 0);
    setText(this.timelineMore, tr('Mostrar mais {0}', [Math.min(TIMELINE_STEP, hiddenCount)]));
    setHidden(this.timelineLess, this.timelineShown <= TIMELINE_STEP || all.length <= TIMELINE_STEP);
    setText(this.timelineSec.extra, all.length ? String(all.length) : '');
  }

  // ---------------------------------------------------------------- estatísticas

  private renderStats(iris: IrisInfo | undefined): void {
    const v = irisStatsView(iris?.stats);
    setHidden(this.statsBody, !v);
    setHidden(this.statsEmpty, !!v);
    if (!v) return;
    this.statsToday.set('tools', v.today.tools);
    this.statsToday.set('tokensIn', v.today.tokensIn);
    this.statsToday.set('tokensOut', v.today.tokensOut);
    this.statsToday.set('spawned', v.today.spawned);
    this.statsToday.set('start', v.today.start);
    this.statsUsage.set('month', v.usage.month);
    this.statsUsage.set('today', v.usage.today);
    this.statsUsage.set('remaining', v.usage.remaining);
    setText(this.statsCaption, v.usage.caption);
  }

  // ---------------------------------------------------------------- tarefas

  private createTask(): HTMLElement {
    const chip = createIrisChip();
    const title = h('span', { class: 'iris-tasks__title' });
    const who = h('button', { class: 'ui-link-btn iris-tasks__who', type: 'button' });
    const card = h('a', { class: 'iris-tasks__card', attrs: { target: '_blank', rel: 'noopener' } }) as HTMLAnchorElement;
    const note = h('span', { class: 'iris-tasks__note' });
    who.addEventListener('click', () => {
      const id = who.dataset.agent;
      if (id) this.ctx.select({ type: 'agent', id }, { focus: true });
    });
    return h('li', { class: 'iris-tasks__item' }, h('span', { class: 'iris-tasks__head' }, chip, title), card, h('span', { class: 'iris-tasks__foot' }, who, note));
  }

  private updateTask(li: HTMLElement, r: TaskRow): void {
    const [head, card, foot] = li.children as unknown as HTMLElement[];
    const [chip, title] = head.children as unknown as HTMLElement[];
    const [who, note] = foot.children as unknown as HTMLElement[];
    const t = r.task;
    updateIrisChip(chip, t);
    setText(title, t.title);
    setTitle(title, t.title);
    const c = t.card;
    // Fork (Board): com o quadro nesta página, o card em papel fica no lugar do título e do link
    let paper = taskPapers.get(li);
    if (c && !paper) {
      paper = boardOffice.createCard() ?? undefined;
      if (paper) {
        taskPapers.set(li, paper);
        li.append(paper.el);
      }
    }
    li.classList.toggle('has-paper', !!c && boardOffice.available() && !!paper?.render(c.id));
    setHidden(card, !c || c.title === t.title);
    setText(card, c?.title ?? '');
    setAttr(card, 'href', c?.url ?? null);
    setText(who, r.agent ? r.agent.name : taskStatusLabel(t.status));
    who.dataset.agent = r.agent?.id ?? '';
    (who as HTMLButtonElement).disabled = !r.agent;
    setTitle(who, r.agent ? tr('Ver {0} no escritório', [r.agent.name]) : '');
    setText(note, t.note ? `· ${t.note}` : `· ${relativeTime(t.updatedAt, this.ctx.now())}`);
    setTitle(note, t.note ?? '');
  }
}
