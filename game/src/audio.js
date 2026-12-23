// Lantern Drift Grand Prix — all sound is synthesised live with WebAudio.
// No audio files, no network: an engine hum that follows your speed, a
// plucked festival melody over a soft bass, and a pocketful of effects.
// The context is only created after the first user gesture (browser rule),
// and screenshot modes never start audio at all.

export class SoundBank {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.engineOsc = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.musicTimer = null;
    this.step = 0;
    this.tempo = 132; // beats per minute, brisk festival pace
  }

  // Must be called from a click or key press. Safe to call repeatedly.
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    // A gentle compressor keeps boost + fanfare + engine from clipping.
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(this.ctx.destination);
    this.startEngine();
    this.startMusic();
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.9;
    return this.muted;
  }

  // -------------------------------------------------------------- engine
  // Two detuned oscillators (saw + square an octave down) through a lowpass
  // whose cutoff opens with speed. setEngine() is called every frame with
  // a 0..1 speed fraction and whether the player is boosting.
  startEngine() {
    const ctx = this.ctx;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 400;
    this.engineFilter.Q.value = 2.5;
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = 55;
    const square = ctx.createOscillator();
    square.type = 'square';
    square.frequency.value = 27.5;
    const squareGain = ctx.createGain();
    squareGain.gain.value = 0.5;
    saw.connect(this.engineFilter);
    square.connect(squareGain).connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain).connect(this.master);
    saw.start();
    square.start();
    this.engineOsc = saw;
    this.engineSub = square;
  }

  setEngine(speedFrac, boosting, racing) {
    if (!this.ctx || !this.engineOsc) return;
    const t = this.ctx.currentTime;
    const base = 52 + speedFrac * 165 + (boosting ? 38 : 0);
    this.engineOsc.frequency.setTargetAtTime(base, t, 0.05);
    this.engineSub.frequency.setTargetAtTime(base / 2, t, 0.05);
    this.engineFilter.frequency.setTargetAtTime(320 + speedFrac * 1900, t, 0.08);
    this.engineGain.gain.setTargetAtTime(racing ? 0.045 + speedFrac * 0.05 : 0.012, t, 0.1);
  }

  // --------------------------------------------------------------- music
  // An original eight-bar festival loop in C major pentatonic: plucked
  // melody (triangle + quick decay), soft bass on the beat, and a shaker
  // made of filtered noise on the off-beats. Scheduled a step at a time
  // with setInterval; timing wobble is inaudible at this density.
  startMusic() {
    if (this.musicTimer) return;
    const melody = [
      523, 0, 587, 659, 0, 784, 659, 587, 523, 0, 587, 523, 440, 0, 392, 0,
      523, 0, 587, 659, 0, 880, 784, 659, 587, 0, 659, 587, 523, 0, 0, 0,
      440, 0, 523, 587, 0, 659, 587, 523, 440, 0, 392, 440, 523, 0, 0, 0,
      587, 0, 659, 784, 0, 880, 784, 659, 587, 659, 523, 0, 523, 0, 0, 0,
    ];
    const bass = [131, 0, 0, 196, 0, 0, 165, 0, 147, 0, 0, 196, 0, 0, 131, 0,
                  131, 0, 0, 196, 0, 0, 220, 0, 196, 0, 0, 147, 0, 0, 131, 0];
    const stepMs = 60000 / this.tempo / 2; // eighth notes
    this.musicTimer = setInterval(() => {
      if (!this.ctx || this.muted) return;
      const i = this.step % melody.length;
      const note = melody[i];
      if (note) this.pluck(note, 0.16, 0.11);
      const b = bass[this.step % bass.length];
      if (b && this.step % 2 === 0) this.pluck(b, 0.34, 0.13, 'sine');
      if (this.step % 2 === 1) this.shaker();
      this.step++;
    }, stepMs);
  }

  pluck(freq, seconds, volume, type = 'triangle') {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + seconds + 0.02);
  }

  shaker() {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * 0.05);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6000;
    const gain = ctx.createGain();
    gain.gain.value = 0.05;
    src.connect(filter).connect(gain).connect(this.master);
    src.start();
  }

  // ----------------------------------------------------------------- sfx
  tone(freq, seconds, volume = 0.18, type = 'sine', slideTo = null, delay = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = ctx.currentTime + delay;
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + seconds);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + seconds + 0.02);
  }

  noise(seconds, volume = 0.15, filterFreq = 1200, delay = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(filter).connect(gain).connect(this.master);
    src.start(ctx.currentTime + delay);
  }

  click() { this.tone(880, 0.07, 0.1, 'triangle'); }
  hover() { this.tone(660, 0.04, 0.04, 'triangle'); }
  countBeep(final) {
    if (final) { this.tone(1046, 0.45, 0.22, 'square'); this.tone(1568, 0.45, 0.12, 'triangle'); }
    else this.tone(523, 0.18, 0.16, 'square');
  }
  pickup() { this.tone(784, 0.1, 0.14, 'triangle'); this.tone(1175, 0.16, 0.14, 'triangle', null, 0.07); }
  coin() { this.tone(1319, 0.08, 0.1, 'square'); this.tone(1760, 0.14, 0.09, 'square', null, 0.05); }
  boost() { this.noise(0.5, 0.2, 900); this.tone(220, 0.5, 0.12, 'sawtooth', 880); }
  driftBoost(tier) { this.noise(0.35, 0.16, 1400); this.tone(330 + tier * 110, 0.35, 0.12, 'sawtooth', 990); }
  shieldUp() { this.tone(587, 0.25, 0.12, 'sine', 1175); }
  shieldPop() { this.noise(0.18, 0.2, 2400); this.tone(880, 0.18, 0.12, 'sine', 220); }
  inkHit() { this.noise(0.3, 0.22, 700); this.tone(196, 0.3, 0.14, 'sawtooth', 98); }
  spin() { this.tone(660, 0.6, 0.14, 'triangle', 165); this.noise(0.5, 0.12, 500); }
  bump() { this.noise(0.12, 0.18, 300); this.tone(98, 0.14, 0.16, 'sine', 65); }
  magnet() { this.tone(440, 0.3, 0.1, 'sine', 880); this.tone(660, 0.3, 0.08, 'sine', 1320, 0.1); }
  soapDrop() { this.tone(392, 0.16, 0.1, 'triangle', 262); }
  lapBell(finalLap) {
    this.tone(1046, 0.5, 0.16, 'sine');
    this.tone(1568, 0.5, 0.1, 'sine', null, 0.02);
    if (finalLap) { this.tone(1319, 0.6, 0.16, 'sine', null, 0.22); this.tone(2093, 0.7, 0.12, 'sine', null, 0.24); }
  }
  fanfare() {
    const notes = [523, 659, 784, 1046, 784, 1046, 1319];
    notes.forEach((n, i) => this.tone(n, 0.42, 0.16, 'triangle', null, i * 0.14));
    this.noise(0.8, 0.05, 5000, 0.2);
  }
  sadTrombone() {
    [392, 370, 349, 311].forEach((n, i) => this.tone(n, 0.34, 0.12, 'sawtooth', n * 0.97, i * 0.3));
  }
}
