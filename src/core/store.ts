const KEY = 'fidgets.progress.v1';

export interface Progress {
  total: number;
  spins: Record<string, number>;
  unlocked: string[];
  focus: string | null;
  muted: boolean;
}

function blank(): Progress {
  return { total: 0, spins: {}, unlocked: [], focus: null, muted: false };
}

/** Progress kept in localStorage, saved lazily so spinning never stutters on writes. */
export class Store {
  data: Progress;
  private dirty = false;
  private listeners = new Set<() => void>();

  /**
   * @param persist false keeps progress in memory only (test mode), so the real save is never touched.
   */
  constructor(private persist = true) {
    this.data = blank();
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) this.data = { ...blank(), ...JSON.parse(raw) };
    } catch {
      /* private mode or corrupted: start fresh */
    }
    setInterval(() => this.flush(), 1500);
    const flushNow = () => this.flush();
    addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushNow();
    });
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  spinsOf(id: string) {
    return this.data.spins[id] ?? 0;
  }

  isUnlocked(id: string) {
    return this.data.unlocked.includes(id);
  }

  addSpins(id: string, n: number) {
    this.data.spins[id] = this.spinsOf(id) + n;
    this.data.total += n;
    this.touch();
  }

  unlock(id: string) {
    if (this.isUnlocked(id)) return false;
    this.data.unlocked.push(id);
    this.touch();
    return true;
  }

  set<K extends keyof Progress>(key: K, value: Progress[K]) {
    this.data[key] = value;
    this.touch();
  }

  reset() {
    this.data = blank();
    this.touch();
    this.flush();
  }

  private touch() {
    this.dirty = true;
    this.listeners.forEach((fn) => fn());
  }

  flush() {
    if (!this.dirty || !this.persist) return;
    this.dirty = false;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      /* storage full or blocked */
    }
  }
}
