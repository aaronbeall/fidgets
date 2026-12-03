/** The thin layer of DOM on top of the canvas: the counter, a name, a mute toggle, and toasts. */
export class Hud {
  private countEl: HTMLElement;
  private nameEl: HTMLElement;
  private toastEl: HTMLElement;
  private muteEl: HTMLButtonElement;
  private shown = 0;
  private target = 0;
  private bumpTimer = 0;

  constructor(root: HTMLElement, opts: { muted: boolean; onMute(m: boolean): void }) {
    root.innerHTML = `
      <header class="counter" aria-live="polite">
        <div class="count">0</div>
        <div class="label">spins</div>
      </header>
      <div class="fidget-name"></div>
      <div class="toast" role="status"></div>
      <button class="mute" type="button" aria-label="Sound"></button>
    `;
    this.countEl = root.querySelector('.count')!;
    this.nameEl = root.querySelector('.fidget-name')!;
    this.toastEl = root.querySelector('.toast')!;
    this.muteEl = root.querySelector('.mute')!;
    let muted = opts.muted;
    const paintMute = () => {
      this.muteEl.innerHTML = muted ? ICON_OFF : ICON_ON;
      this.muteEl.setAttribute('aria-pressed', String(muted));
    };
    paintMute();
    this.muteEl.addEventListener('click', () => {
      muted = !muted;
      paintMute();
      opts.onMute(muted);
    });
  }

  setCount(n: number, instant = false) {
    this.target = n;
    if (instant) {
      this.shown = n;
      this.countEl.textContent = n.toLocaleString();
    }
  }

  setName(name: string) {
    this.nameEl.textContent = name;
  }

  toast(text: string) {
    this.toastEl.textContent = text;
    this.toastEl.classList.remove('show');
    void this.toastEl.offsetWidth;
    this.toastEl.classList.add('show');
  }

  update(dt: number) {
    if (this.shown === this.target) return;
    // Ease the number up so bursts of spins roll rather than jump.
    const diff = this.target - this.shown;
    const stepSize = Math.max(1, Math.ceil(Math.abs(diff) * Math.min(1, dt * 10)));
    this.shown += Math.sign(diff) * Math.min(Math.abs(diff), stepSize);
    this.countEl.textContent = this.shown.toLocaleString();
    this.countEl.classList.add('bump');
    clearTimeout(this.bumpTimer);
    this.bumpTimer = window.setTimeout(() => this.countEl.classList.remove('bump'), 120);
  }
}

const ICON_ON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>`;
const ICON_OFF = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>`;
