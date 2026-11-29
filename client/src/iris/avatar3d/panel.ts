// Fork (Iris): o modal "Avatar 3D", com o modelo 3D da Iris, logo à esquerda da gaveta da direita quando o perfil dela
// está aberto (iris/ui/profile.ts). Mesma altura e visual da gaveta (fundo, borda, cabeçalho com o título e o X).
// Abre e fecha junto com o painel dela (avatar3d/bus.ts); o X fecha só ele e o botão no cabeçalho do perfil reabre.
// Na tela estreita (a gaveta vira folha de baixo) ele não abre sozinho, só pelo botão, por cima da folha.
//
// Fluxo: GET /api/iris/avatar (meta) -> /api/iris/avatar/model e os clipes (files.ts, com a Cache API e o progresso)
// -> loadModel (stage.ts, carregado por import dinâmico só aqui, para o three não entrar no bundle principal).
// Recarrega quando o avatarVersion do snapshot muda. Fecha -> dispose de tudo.
import type { IrisAvatarMeta, IrisInfo } from '../../../../shared/iris';
import { tr } from '../../../../shared/i18n';
import type { UiComponent, UiContext } from '../../ui/context';
import { h, iconButton, setAttr, setHidden, setText, setTitle } from '../../ui/dom';
import { ICONS, pixelIcon } from '../../ui/icons';
import { closeAvatar3d, isAvatar3dOpen, isAvatar3dSheet } from './bus';
import { fetchAvatarMeta, loadAvatarFiles, openAvatarCache } from './files';
import { Avatar3dError, Avatar3dLife, Avatar3dPose, breezeOf, canFly, footText, problemRetry, problemText, progressText, type Avatar3dProblem } from './model';
import { safeLocalStorage } from '../../ui/prefs';
import type { Avatar3dStage } from './stage';
import './avatar3d.css';

/** O ícone de cubo do botão "Avatar 3D" (no cabeçalho do perfil da Iris). */
export const CUBE_ICON = pixelIcon(['....##....', '..##..##..', '##......##', '#.##..##.#', '#...##...#', '#...##...#', '#...##...#', '.##.##.##.', '...####...', '....##....']);

/** Tentativas automáticas (a Iris voltou, trocou de modelo) não se repetem antes disto. */
const AUTO_RETRY_MS = 5_000;

let webgl: boolean | null = null;

/** O navegador tem WebGL? (testado uma vez, antes de baixar dezenas de MB) */
function hasWebgl(): boolean {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') ?? c.getContext('webgl');
    webgl = !!gl;
    (gl?.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

type Phase = { kind: 'idle' } | { kind: 'loading'; text: string; fraction: number | null } | { kind: 'ready' } | { kind: 'problem'; problem: Avatar3dProblem };

export class IrisAvatarPanel implements UiComponent {
  readonly el: HTMLElement;
  private readonly host: HTMLElement;
  private readonly msg: HTMLElement;
  private readonly msgText: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly barFill: HTMLElement;
  private readonly retry: HTMLButtonElement;
  private readonly off: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly footText: HTMLElement;
  private readonly poseBtns: { air: HTMLButtonElement; ground: HTMLButtonElement };
  private readonly pose = new Avatar3dPose(safeLocalStorage());

  /** Modal aberto (cena criada ou sendo criada). */
  private active = false;
  private ticket = 0;
  /** Uma carga em andamento (as tentativas automáticas esperam por ela). */
  private loading = false;
  private loadedAt = 0;
  private phase: Phase = { kind: 'idle' };
  private stage: Avatar3dStage | null = null;
  private meta: IrisAvatarMeta | null = null;
  /** A meta veio da cópia guardada (a Iris estava fora do ar): revalida quando ela voltar. */
  private stale = false;
  /** O avatarVersion do snapshot na última carga (só recarrega quando ele muda de novo). */
  private triedVersion: string | undefined;
  private life = new Avatar3dLife();

  constructor(private readonly ctx: UiContext) {
    const close = iconButton(ICONS.close, tr('Fechar o Avatar 3D'), () => closeAvatar3d());
    this.host = h('div', { class: 'iris-a3d__stage' });
    this.off = h('span', { class: 'iris-a3d__off', text: tr('fora do ar'), hidden: true });
    this.msgText = h('p', { class: 'iris-a3d__msg-text' });
    this.barFill = h('span', { class: 'iris-a3d__bar-fill' });
    this.bar = h('div', { class: 'iris-a3d__bar', role: 'progressbar', attrs: { 'aria-label': tr('Baixando o modelo 3D'), 'aria-valuemin': 0, 'aria-valuemax': 100 } }, this.barFill);
    this.retry = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Tentar de novo'), hidden: true, on: { click: () => void this.load() } });
    this.msg = h('div', { class: 'iris-a3d__msg', role: 'status', attrs: { 'aria-live': 'polite' } }, this.msgText, this.bar, this.retry);
    this.footText = h('span', { class: 'iris-a3d__foot-text' });
    const poseBtn = (grounded: boolean) =>
      h('button', {
        class: 'ui-seg__opt',
        type: 'button',
        role: 'radio',
        text: grounded ? tr('No chão') : tr('No ar'),
        title: grounded ? tr('Ela pousa e fica de pé') : tr('Ela decola e fica flutuando'),
        attrs: { 'aria-checked': 'false' },
        on: { click: () => this.setPose(grounded) },
      });
    this.poseBtns = { air: poseBtn(false), ground: poseBtn(true) };
    const seg = h('div', { class: 'ui-seg iris-a3d__pose', role: 'radiogroup', attrs: { 'aria-label': tr('Pose do avatar') } }, this.poseBtns.air, this.poseBtns.ground);
    this.foot = h('div', { class: 'iris-a3d__foot' }, this.footText, seg);
    this.el = h(
      'aside',
      { class: 'ui-panel iris-a3d', attrs: { 'aria-label': tr('Avatar 3D'), id: 'iris-a3d', 'aria-hidden': 'true' } },
      h('div', { class: 'ui-drawer__bar' }, h('span', { class: 'ui-drawer__kind', text: tr('Avatar 3D') }), close),
      h('div', { class: 'iris-a3d__body' }, this.host, this.off, this.msg),
      this.foot,
    );
    this.el.inert = true;
  }

  private get live(): IrisInfo | undefined {
    return (this.ctx.store.liveSnapshot ?? this.ctx.store.snapshot)?.iris;
  }

  render(): void {
    const open = isAvatar3dOpen();
    this.el.classList.toggle('is-open', open);
    this.el.classList.toggle('is-sheet', isAvatar3dSheet());
    setAttr(this.el, 'aria-hidden', open ? 'false' : 'true');
    this.el.inert = !open;
    if (!open) {
      if (this.active) this.stop();
      return;
    }
    const info = this.live;
    if (!this.active) {
      this.active = true;
      this.life = new Avatar3dLife();
      void this.load();
    } else if (!this.loading && performance.now() - this.loadedAt > AUTO_RETRY_MS) this.maybeReload(info);

    const online = !!info?.online;
    const ready = this.phase.kind === 'ready';
    this.el.classList.toggle('is-offline', ready && !online);
    setHidden(this.off, !(ready && !online));
    setText(this.footText, footText(this.meta?.name, info));
    setTitle(this.footText, this.meta ? tr('Modelo: {0} (versão {1})', [this.meta.name, this.meta.version]) : '');
    this.renderPose();
    this.renderPhase();
  }

  /** O switch "No ar / No chão": a escolha atual, e "No ar" desligado num modelo sem o clipe de voo. */
  private renderPose(): void {
    const clips = this.meta?.clips ?? [];
    const grounded = this.pose.isGrounded(clips);
    const fly = canFly(clips);
    this.poseBtns.air.disabled = !!this.meta && !fly;
    setTitle(this.poseBtns.air, this.meta && !fly ? tr('Este modelo não tem o clipe de voo') : tr('Ela decola e fica flutuando'));
    for (const [b, on] of [[this.poseBtns.air, !grounded], [this.poseBtns.ground, grounded]] as const) {
      b.classList.toggle('is-active', on);
      setAttr(b, 'aria-checked', on ? 'true' : 'false');
    }
  }

  private setPose(grounded: boolean): void {
    if (this.pose.set(grounded, performance.now())) this.renderPose();
  }

  /** A Iris voltou, trocou de modelo ou ganhou um: carrega de novo. */
  private maybeReload(info: IrisInfo | undefined): void {
    if (!info?.online) return;
    const version = info.avatarVersion;
    const p = this.phase.kind === 'problem' ? this.phase.problem : null;
    if (p === 'offline' || (this.stale && this.phase.kind === 'ready')) void this.load();
    else if (version !== this.triedVersion && (p === 'missing' || (this.phase.kind === 'ready' && version && version !== this.meta?.version))) void this.load();
  }

  private renderPhase(): void {
    const ph = this.phase;
    const showMsg = ph.kind === 'loading' || ph.kind === 'problem';
    setHidden(this.msg, !showMsg);
    this.el.classList.toggle('is-loading', ph.kind === 'loading');
    this.el.classList.toggle('has-problem', ph.kind === 'problem');
    if (ph.kind === 'loading') {
      setText(this.msgText, ph.text);
      setHidden(this.bar, ph.fraction === null);
      const pct = Math.round((ph.fraction ?? 0) * 100);
      this.barFill.style.width = `${pct}%`;
      setAttr(this.bar, 'aria-valuenow', String(pct));
      setHidden(this.retry, true);
    } else if (ph.kind === 'problem') {
      setText(this.msgText, problemText(ph.problem));
      setHidden(this.bar, true);
      setHidden(this.retry, !problemRetry(ph.problem));
    }
  }

  /** `all`: a interface toda redesenha (o botão do perfil, a linha de baixo); o progresso só mexe neste modal. */
  private setPhase(p: Phase, all = true): void {
    this.phase = p;
    this.renderPhase();
    if (all) this.ctx.invalidate();
  }

  private async load(): Promise<void> {
    const ticket = ++this.ticket;
    const alive = () => ticket === this.ticket && this.active;
    this.loading = true;
    try {
      await this.loadNow(alive);
    } finally {
      if (ticket === this.ticket) {
        this.loading = false;
        this.loadedAt = performance.now();
      }
    }
  }

  private async loadNow(alive: () => boolean): Promise<void> {
    this.triedVersion = this.live?.avatarVersion;
    // Com ela já na tela, a troca acontece por trás (o aviso só aparece se algo der errado).
    const quiet = this.phase.kind === 'ready' && !!this.stage;
    if (!quiet) this.setPhase({ kind: 'loading', text: tr('Carregando o Avatar 3D…'), fraction: null });
    if (!hasWebgl()) return this.setPhase({ kind: 'problem', problem: 'webgl' });
    // O three vem junto com a meta (um pedaço separado do bundle).
    const stageMod = import('./stage');
    stageMod.catch(() => undefined);
    try {
      const cache = await openAvatarCache();
      const { meta, stale } = await fetchAvatarMeta(cache);
      if (!alive()) return;
      // A mesma versão já na tela (ex.: ela voltou ao ar): só a meta nova, sem vestir o modelo de novo.
      if (quiet && meta.version === this.meta?.version) {
        this.meta = meta;
        this.stale = stale;
        this.stage?.setHologram(meta.hologram, meta.hologramOpacity);
        return this.setPhase({ kind: 'ready' });
      }
      let lastPaint = 0;
      const files = await loadAvatarFiles(cache, meta, {
        onProgress: (got, total) => {
          if (quiet || !alive()) return;
          const now = performance.now();
          if (now - lastPaint < 100 && got < total) return;
          lastPaint = now;
          this.setPhase({ kind: 'loading', text: progressText(got, total), fraction: total ? got / total : null }, false);
        },
      });
      if (!alive()) return;
      if (!quiet) this.setPhase({ kind: 'loading', text: tr('Preparando o modelo…'), fraction: null });
      let mod: typeof import('./stage');
      try {
        mod = await stageMod;
      } catch (err) {
        throw new Avatar3dError('network', String(err));
      }
      if (!alive()) return;
      if (!this.stage) {
        try {
          this.stage = mod.createStage(this.host, {
            input: (elapsed, look) => {
              const info = this.live;
              this.life.see(info, elapsed);
              return this.life.input(info, elapsed, { look, breeze: breezeOf(this.meta), locomotion: this.pose.locomotion(this.meta?.clips ?? [], performance.now()) });
            },
            frozen: () => !this.live?.online,
          });
        } catch (err) {
          throw new Avatar3dError('webgl', String(err));
        }
      }
      // A meta nova já vale durante o vestir (os clipes dela decidem o voo parado).
      const before = this.meta;
      this.meta = meta;
      try {
        await this.stage.wear(files, meta);
      } catch (err) {
        this.meta = before;
        console.error('[iris-3d] não consegui abrir o modelo', err);
        throw new Avatar3dError('broken', String(err));
      }
      if (!alive()) return;
      this.stale = stale;
      this.setPhase({ kind: 'ready' });
    } catch (err) {
      if (!alive()) return;
      const problem = err instanceof Avatar3dError ? err.problem : 'network';
      if (problem !== 'offline' && problem !== 'missing') console.warn('[iris-3d]', err);
      // Com ela já na tela, um problema na troca não a tira dali (fica o modelo que estava).
      if (quiet && problem !== 'missing') return;
      this.setPhase({ kind: 'problem', problem });
    }
  }

  /** O modal fechou: solta a cena inteira (renderer, modelo, texturas). */
  private stop(): void {
    this.active = false;
    this.ticket++;
    this.loading = false;
    this.stage?.dispose();
    this.stage = null;
    this.host.replaceChildren();
    this.phase = { kind: 'idle' };
    this.stale = false;
    this.el.classList.remove('is-offline', 'is-loading', 'has-problem');
  }
}
