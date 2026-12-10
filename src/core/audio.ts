/**
 * Tiny synthesized sound kit. No audio files: everything is generated so it stays soft
 * and can be tuned per fidget. The context starts on the first user gesture.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private lastTick = 0;
  private lastVoice = new Map<string, number>();
  private voices = 0;
  muted = false;

  /** Call from a user gesture. */
  wake() {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as any).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.7;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05);
  }

  /** A soft mechanical click. `level` 0..1, `pitch` around 1. */
  tick(level = 0.5, pitch = 1) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise || level <= 0.01) return;
    const now = ctx.currentTime;
    if (now - this.lastTick < 0.012) return; // keep very fast spins from turning into a buzz
    this.lastTick = now;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2600 * pitch;
    bp.Q.value = 6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.5 * level, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    src.connect(bp).connect(g).connect(this.master);
    src.start(now, Math.random() * 0.5, 0.06);
  }

  /** True if a voice called `name` played less than `gap` seconds ago (keeps bursts from buzzing). */
  private throttled(name: string, gap: number) {
    const ctx = this.ctx;
    if (!ctx || this.voices > 28) return true;
    const last = this.lastVoice.get(name) ?? -1;
    if (ctx.currentTime - last < gap) return true;
    this.lastVoice.set(name, ctx.currentTime);
    return false;
  }

  private track(node: AudioScheduledSourceNode) {
    this.voices++;
    node.onended = () => this.voices--;
  }

  /**
   * A filtered noise burst: the base of clicks, clacks, snaps and taps.
   * `freq` is the band center, `q` its sharpness, `decay` the tail in seconds.
   */
  noiseHit(o: { level: number; freq: number; q?: number; decay?: number; type?: BiquadFilterType; name?: string; gap?: number }) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise || o.level <= 0.01) return;
    if (this.throttled(o.name ?? 'noise', o.gap ?? 0.012)) return;
    const now = ctx.currentTime;
    const decay = o.decay ?? 0.04;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = o.type ?? 'bandpass';
    f.frequency.value = o.freq;
    f.Q.value = o.q ?? 4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.5 * Math.min(1, o.level), now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + decay);
    src.connect(f).connect(g).connect(this.master);
    this.track(src);
    src.start(now, Math.random() * 0.5, decay + 0.02);
  }

  /**
   * A short pitched ring (sine with optional overtone), for metal, glass and jade.
   * `bend` slides the pitch by that ratio over the note (e.g. 0.5 drops an octave: a thump).
   */
  ring(o: { level: number; freq: number; decay?: number; overtone?: number; bend?: number; type?: OscillatorType; name?: string; gap?: number }) {
    const ctx = this.ctx;
    if (!ctx || !this.master || o.level <= 0.01) return;
    if (this.throttled(o.name ?? 'ring', o.gap ?? 0.015)) return;
    const now = ctx.currentTime;
    const decay = o.decay ?? 0.25;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.18 * Math.min(1, o.level), now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, now + decay);
    g.connect(this.master);
    const partials: [number, number][] = [[1, 1]];
    if (o.overtone) partials.push([o.overtone, 0.35]);
    for (const [mult, amp] of partials) {
      const osc = ctx.createOscillator();
      osc.type = o.type ?? 'sine';
      osc.frequency.setValueAtTime(o.freq * mult, now);
      if (o.bend) osc.frequency.exponentialRampToValueAtTime(o.freq * mult * o.bend, now + decay * 0.6);
      let out: AudioNode = osc;
      if (amp !== 1) {
        const pg = ctx.createGain();
        pg.gain.value = amp;
        out = osc.connect(pg);
      }
      out.connect(g);
      this.track(osc);
      osc.start(now);
      osc.stop(now + decay + 0.02);
    }
  }

  /** A soft plastic pop: a dull thump under a crisp snap. */
  pop(level = 0.6, pitch = 1) {
    this.ring({ level: level * 0.9, freq: 260 * pitch, bend: 0.35, decay: 0.09, name: 'pop-body', gap: 0.02 });
    this.noiseHit({ level: level * 0.8, freq: 1700 * pitch, q: 1.2, decay: 0.035, name: 'pop-snap', gap: 0.02 });
  }

  /** Gentle two-note chime for unlocks. */
  chime() {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const now = ctx.currentTime;
    [523.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const g = ctx.createGain();
      const t = now + i * 0.11;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
      o.connect(g).connect(this.master!);
      o.start(t);
      o.stop(t + 1.7);
    });
  }

  /**
   * A continuous airy hum whose loudness and brightness follow a value you set each frame.
   * Returns a handle; call `set(level, brightness)` with 0..1 values.
   */
  hum(baseFreq = 180) {
    let gain: GainNode | null = null;
    let filter: BiquadFilterNode | null = null;
    const ensure = () => {
      const ctx = this.ctx;
      if (gain || !ctx || !this.master || !this.noise) return;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 1.2;
      filter.frequency.value = baseFreq;
      gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
    };
    return {
      set: (level: number, brightness: number) => {
        ensure();
        if (!gain || !filter || !this.ctx) return;
        const t = this.ctx.currentTime;
        gain.gain.setTargetAtTime(Math.min(1, level) * 0.16, t, 0.08);
        filter.frequency.setTargetAtTime(baseFreq * (1 + brightness * 5), t, 0.08);
      },
    };
  }
}
