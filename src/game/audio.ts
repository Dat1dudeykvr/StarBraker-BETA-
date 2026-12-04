import { SurfaceType } from './types';

class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private muted = false;

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public unlock() {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.buildNoiseBuffer();
      this.setupWind();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private buildNoiseBuffer() {
    if (!this.ctx) return;
    const length = this.ctx.sampleRate * 2;
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.12;
    }
    this.noiseBuffer = buffer;
  }

  private setupWind() {
    if (!this.ctx || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.value = 0;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start();

    this.windFilter = filter;
    this.windGain = gain;
  }

  public updateWind(speed: number) {
    if (!this.ctx || !this.windGain || !this.windFilter) return;
    if (this.muted || this.ctx.state !== 'running') {
      this.windGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      return;
    }
    const norm = Math.max(0, Math.min(1, (speed - 4.5) / 14));
    const targetGain = norm * norm * 0.14;
    const targetFreq = 260 + norm * 780;
    this.windGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.08);
    this.windFilter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.08);
  }

  public playHandImpact(surface: SurfaceType, intensity = 0.7) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const vol = Math.max(0.08, Math.min(0.45, intensity * 0.36));

    // Body thump oscillator
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();

    let baseFreq = 120;
    let endFreq = 48;
    let duration = 0.09;
    let noiseFreq = 700;

    if (surface === 'wood') {
      baseFreq = 210;
      endFreq = 95;
      duration = 0.11;
      noiseFreq = 1100;
    } else if (surface === 'stone') {
      baseFreq = 280;
      endFreq = 130;
      duration = 0.07;
      noiseFreq = 1900;
    } else if (surface === 'bark') {
      baseFreq = 150;
      endFreq = 65;
      duration = 0.095;
      noiseFreq = 850;
    } else if (surface === 'leaves') {
      baseFreq = 100;
      endFreq = 50;
      duration = 0.12;
      noiseFreq = 2400;
    } else if (surface === 'water') {
      baseFreq = 165;
      endFreq = 82;
      duration = 0.14;
      noiseFreq = 2900;
    } else {
      // grass
      baseFreq = 110;
      endFreq = 44;
      duration = 0.09;
      noiseFreq = 580;
    }

    osc.type = surface === 'wood' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(baseFreq * (0.94 + Math.random() * 0.12), now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);

    oscGain.gain.setValueAtTime(vol, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);

    // Tactile slap transient noise
    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = noiseFreq;
      filter.Q.value = surface === 'leaves' || surface === 'water' ? 0.65 : 1.8;

      const nGain = this.ctx.createGain();
      const nVol = surface === 'water' ? vol * 1.0 : surface === 'leaves' ? vol * 0.85 : vol * 0.45;
      nGain.gain.setValueAtTime(nVol, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + duration * 0.9);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.ctx.destination);
      noise.start(now, Math.random() * 0.5, duration);
    }
  }

  public playTagHit(isLava: boolean) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const freqs = isLava ? [220, 330, 165] : [380, 570];
    freqs.forEach((f, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = isLava ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.03);
      osc.frequency.exponentialRampToValueAtTime(f * 0.55, now + 0.22 + idx * 0.04);

      gain.gain.setValueAtTime(0.18, now + idx * 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26 + idx * 0.04);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.03);
      osc.stop(now + 0.3 + idx * 0.04);
    });
  }

  public playCheckpoint(index: number) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const base = 440 * Math.pow(1.06, index);
    [base, base * 1.5].forEach((f, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.05);
      gain.gain.setValueAtTime(0.18, now + idx * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28 + idx * 0.06);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.05);
      osc.stop(now + 0.35 + idx * 0.06);
    });
  }

  public playVictory() {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.07);
      gain.gain.setValueAtTime(0.16, now + idx * 0.07);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45 + idx * 0.07);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.07);
      osc.stop(now + 0.55 + idx * 0.07);
    });
  }

  public dispose() {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

export const soundEngine = new SoundEngine();
