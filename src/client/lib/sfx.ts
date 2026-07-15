/**
 * SIEGE procedural SFX via Web Audio API (no asset files).
 * Lazy-inits on first user gesture so mobile browsers unlock audio.
 */

type ToneOpts = {
  type?: OscillatorType;
  freq: number;
  freqEnd?: number;
  duration: number;
  gain?: number;
  delay?: number;
  attack?: number;
  release?: number;
};

class SfxEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private unlocked = false;
  private stretchOsc: OscillatorNode | null = null;
  private stretchGain: GainNode | null = null;
  private muted = false;

  private ensure(): AudioContext | null {
    if (this.muted) return null;
    if (this.ctx) return this.ctx;
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
      return this.ctx;
    } catch (err) {
      console.error("[sfx] AudioContext failed:", err);
      return null;
    }
  }

  /** Call from any pointerdown so iOS/Android unlock the context. */
  unlock(): void {
    const ctx = this.ensure();
    if (!ctx || this.unlocked) return;
    if (ctx.state === "suspended") {
      void ctx.resume().then(() => {
        this.unlocked = true;
      });
    } else {
      this.unlocked = true;
    }
    // tiny silent blip to fully open the pipeline on some WebViews
    this.tone({ type: "sine", freq: 40, duration: 0.01, gain: 0.0001 });
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.stopStretch();
  }

  private now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  private tone(opts: ToneOpts): void {
    const ctx = this.ensure();
    if (!ctx || !this.master) return;
    const t0 = this.now() + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = opts.type ?? "sine";
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), t0 + opts.duration);
    }
    const peak = opts.gain ?? 0.18;
    const attack = opts.attack ?? 0.008;
    const release = opts.release ?? Math.min(0.08, opts.duration * 0.35);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(attack + 0.01, opts.duration - release));
    osc.connect(g);
    g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + opts.duration + 0.02);
  }

  private noiseBurst(duration: number, gain = 0.2, filterFreq = 1200, filterType: BiquadFilterType = "lowpass"): void {
    const ctx = this.ensure();
    if (!ctx || !this.master) return;
    const n = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterFreq;
    const g = ctx.createGain();
    const t0 = this.now();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  /** Soft UI click for gold buttons. */
  click(): void {
    this.unlock();
    this.tone({ type: "triangle", freq: 880, freqEnd: 520, duration: 0.06, gain: 0.12 });
    this.tone({ type: "sine", freq: 1320, duration: 0.04, gain: 0.06, delay: 0.01 });
  }

  /**
   * Continuous stretch tone while aiming. `strength` 0..1 (stretch / MAX_STRETCH).
   * Pitch rises as the slingshot pulls back.
   */
  stretch(strength: number): void {
    const ctx = this.ensure();
    if (!ctx || !this.master) return;
    const s = Math.max(0, Math.min(1, strength));
    const freq = 120 + s * 280;
    const gain = 0.02 + s * 0.07;
    if (!this.stretchOsc || !this.stretchGain) {
      this.stretchOsc = ctx.createOscillator();
      this.stretchGain = ctx.createGain();
      this.stretchOsc.type = "sawtooth";
      this.stretchOsc.frequency.value = freq;
      this.stretchGain.gain.value = gain;
      // light lowpass so it feels elastic not harsh
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 900;
      this.stretchOsc.connect(filter);
      filter.connect(this.stretchGain);
      this.stretchGain.connect(this.master);
      this.stretchOsc.start();
    } else {
      const t = this.now();
      this.stretchOsc.frequency.setTargetAtTime(freq, t, 0.03);
      this.stretchGain.gain.setTargetAtTime(gain, t, 0.04);
    }
  }

  stopStretch(): void {
    if (this.stretchGain && this.ctx) {
      const t = this.now();
      try {
        this.stretchGain.gain.cancelScheduledValues(t);
        this.stretchGain.gain.setTargetAtTime(0.0001, t, 0.02);
      } catch {
        /* node may already be gone */
      }
    }
    const osc = this.stretchOsc;
    const g = this.stretchGain;
    this.stretchOsc = null;
    this.stretchGain = null;
    if (osc && this.ctx) {
      try {
        osc.stop(this.now() + 0.05);
      } catch {
        /* already stopped */
      }
      setTimeout(() => {
        try {
          osc.disconnect();
          g?.disconnect();
        } catch {
          /* ok */
        }
      }, 80);
    }
  }

  /** Launch whoosh: descending noise sweep + airy tone. */
  launch(power = 0.7): void {
    this.unlock();
    this.stopStretch();
    const p = Math.max(0.2, Math.min(1, power));
    this.noiseBurst(0.18 + p * 0.1, 0.22 * p, 2800 + p * 1200, "bandpass");
    this.tone({
      type: "sawtooth",
      freq: 420 + p * 180,
      freqEnd: 90,
      duration: 0.22,
      gain: 0.14 * p,
      release: 0.1,
    });
    this.tone({ type: "sine", freq: 180, freqEnd: 60, duration: 0.16, gain: 0.1 * p });
  }

  /** Wall / bastion thud; heavier for bastion. */
  wallHit(kind: "wall" | "bastion" | "generic" = "generic", intensity = 0.6): void {
    this.unlock();
    const i = Math.max(0.15, Math.min(1, intensity));
    if (kind === "bastion") {
      this.tone({ type: "sine", freq: 70, freqEnd: 40, duration: 0.14, gain: 0.28 * i });
      this.tone({ type: "triangle", freq: 140, freqEnd: 80, duration: 0.1, gain: 0.12 * i });
      this.noiseBurst(0.08, 0.18 * i, 400, "lowpass");
    } else if (kind === "wall") {
      this.tone({ type: "sine", freq: 110, freqEnd: 55, duration: 0.1, gain: 0.2 * i });
      this.noiseBurst(0.06, 0.14 * i, 700, "lowpass");
    } else {
      this.tone({ type: "triangle", freq: 160, freqEnd: 70, duration: 0.08, gain: 0.14 * i });
      this.noiseBurst(0.05, 0.1 * i, 900, "lowpass");
    }
  }

  /** TNT boom with sub thump. */
  boom(): void {
    this.unlock();
    this.noiseBurst(0.35, 0.45, 600, "lowpass");
    this.tone({ type: "sine", freq: 90, freqEnd: 28, duration: 0.4, gain: 0.45, release: 0.18 });
    this.tone({ type: "square", freq: 55, freqEnd: 30, duration: 0.22, gain: 0.12 });
    this.tone({ type: "sawtooth", freq: 220, freqEnd: 40, duration: 0.18, gain: 0.08, delay: 0.02 });
  }

  /** Gem takes a hit: crystalline crack. */
  gemCrack(): void {
    this.unlock();
    this.tone({ type: "sine", freq: 980, freqEnd: 640, duration: 0.1, gain: 0.16 });
    this.tone({ type: "triangle", freq: 1480, freqEnd: 900, duration: 0.08, gain: 0.1, delay: 0.02 });
    this.noiseBurst(0.05, 0.08, 4000, "highpass");
  }

  /** Gem shatters: bright fanfare arpeggio. */
  gemShatter(): void {
    this.unlock();
    this.noiseBurst(0.2, 0.2, 3000, "bandpass");
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this.tone({
        type: "triangle",
        freq: f,
        freqEnd: f * 1.02,
        duration: 0.22,
        gain: 0.14,
        delay: i * 0.07,
        release: 0.1,
      });
      this.tone({
        type: "sine",
        freq: f * 2,
        duration: 0.16,
        gain: 0.05,
        delay: i * 0.07 + 0.02,
      });
    });
  }

  /** Soft coin / loot chime. */
  coin(): void {
    this.unlock();
    this.tone({ type: "sine", freq: 988, duration: 0.08, gain: 0.1 });
    this.tone({ type: "sine", freq: 1319, duration: 0.12, gain: 0.08, delay: 0.04 });
  }

  /** Rating pop success. */
  ratingUp(): void {
    this.unlock();
    this.tone({ type: "triangle", freq: 440, duration: 0.1, gain: 0.1 });
    this.tone({ type: "triangle", freq: 554, duration: 0.12, gain: 0.1, delay: 0.08 });
    this.tone({ type: "triangle", freq: 659, duration: 0.16, gain: 0.12, delay: 0.16 });
  }

  /** Near-miss tick (descending sting so SO CLOSE / NEAR MISS reads). */
  nearMiss(): void {
    this.unlock();
    this.tone({ type: "sine", freq: 820, freqEnd: 420, duration: 0.14, gain: 0.12 });
    this.tone({ type: "triangle", freq: 540, freqEnd: 300, duration: 0.1, gain: 0.06, delay: 0.04 });
  }

  /** Perfect angle ping (bright two-tone + high sparkle). */
  perfect(): void {
    this.unlock();
    this.tone({ type: "sine", freq: 880, duration: 0.08, gain: 0.13 });
    this.tone({ type: "sine", freq: 1320, duration: 0.14, gain: 0.11, delay: 0.05 });
    this.tone({ type: "triangle", freq: 1760, duration: 0.1, gain: 0.07, delay: 0.1 });
  }
}

/** Shared singleton. */
export const sfx = new SfxEngine();
