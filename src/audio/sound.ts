// 音の出口。飛行音・風・搭乗者の音楽・効果音をまとめて鳴らす。音はすべて録音（public/audio）で、計算では作らない。
import type { EngineKind, SoundRecipe } from '../content/types';
import { SoundBank, blend, startLoop, type SoundName } from './bank';
import { EngineSound, engineSound } from './engines';
import { RecipePlayer, recipeSound, type MusicInfo } from './player';

export type { MusicInfo } from './player';

export interface FlightSoundState {
  throttle: number;
  speed: number;
  altitude: number;
  /** 最高速度に対する今の速さ (0..1.5) */
  speedRatio?: number;
  /** 左右の操作 (-1..1) */
  turn?: number;
  /** 上昇の速さ [m/s] */
  climb?: number;
}

export interface Volumes {
  master: number;
  engine: number;
  passengers: number;
}

/** 効果音。同じ音の録音が何本かあるときは、そのつど選ぶ */
const EFFECTS = {
  click: { sound: 'event', hit: 'click', gain: 0.47 },
  ready: { sound: 'event', hit: 'ready', gain: 1.05 },
  start: { sound: 'event', hit: 'start', gain: 1.15 },
  beep: { sound: 'event', hit: 'beep', gain: 0.63 },
  go: { sound: 'event', hit: 'go', gain: 0.73 },
  checkpoint: { sound: 'event', hit: 'ring', gain: 1.43 },
  pop: { sound: 'event', hit: 'pop', gain: 3.05 },
  warning: { sound: 'event', hit: 'warning', gain: 0.75 },
  paved: { sound: 'event', hit: 'paved', gain: 1.53 },
  grass: { sound: 'event', hit: 'grass', gain: 0.86 },
  crash: { sound: 'crash', hit: 'crash', gain: 2.43 },
  landed: { sound: 'landed', hit: 'landed', gain: 1.14 },
} satisfies Record<string, { sound: SoundName; hit: string; gain: number }>;

/** どの機体でも使う音 */
const COMMON: SoundName[] = ['wind', ...new Set(Object.values(EFFECTS).map((e) => e.sound))];

/** 風。速さで混ざり方と高さが変わり、旋回と急降下で別の鳴り方が重なる */
class Wind {
  private ctx: BaseAudioContext;
  private layers: { src: AudioBufferSourceNode; gain: GainNode }[];
  private turn: { src: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode };

  constructor(ctx: BaseAudioContext, bank: SoundBank, dest: AudioNode) {
    this.ctx = ctx;
    const sound = bank.get('wind')!;
    const layer = (k: number, to: AudioNode) => {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(dest);
      return { src: startLoop(ctx, sound, sound.loops[k], to === dest ? gain : to), gain };
    };
    this.layers = sound.loops.map((_, k) => layer(k, dest));
    // 旋回では、強い風の高い所だけを取り出して、翼が空気を切る音にする
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.5;
    const { src, gain } = layer(1, filter);
    filter.connect(gain);
    this.turn = { src, filter, gain };
  }

  update(s: FlightSoundState) {
    const t = this.ctx.currentTime;
    const fast = Math.min(1, s.speed / 100);
    const bank = Math.min(1, Math.abs(s.turn ?? 0));
    const fall = Math.max(0, Math.min(1, (-(s.climb ?? 0) - 5) / 35));
    const level = [blend([0.15, 0.75], 0, fast) * fast * 0.9, blend([0.15, 0.75], 1, fast) * fast * 0.9, fall * fall * 0.9];
    const rate = [0.85 + fast * 0.4, 0.8 + fast * 0.4, 0.75 + fall * 0.5];
    this.layers.forEach((l, k) => {
      l.gain.gain.setTargetAtTime(level[k], t, 0.25);
      l.src.playbackRate.setTargetAtTime(rate[k], t, 0.25);
    });
    this.turn.gain.gain.setTargetAtTime(bank * fast * 1.2, t, 0.25);
    this.turn.filter.frequency.setTargetAtTime(700 + fast * 900 + bank * 500, t, 0.2);
    this.turn.src.playbackRate.setTargetAtTime(1 + bank * 0.25, t, 0.2);
  }

  stop() {
    const all = [...this.layers, this.turn];
    for (const l of all) l.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
    setTimeout(() => all.forEach((l) => l.src.stop()), 900);
  }
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private bank = new SoundBank();
  private master!: GainNode;
  private engineBus!: GainNode;
  private passengerBus!: GainNode;
  private sfxBus!: GainNode;
  private analyser!: AnalyserNode;
  private analyserData = new Uint8Array(256);
  private engine: EngineSound | null = null;
  private wind: Wind | null = null;
  private players: RecipePlayer[] = [];
  /** 何回目のフライトか。読み込みを待つあいだに次のフライトが始まったら、前の音は鳴らさない */
  private flight = 0;
  private preview: RecipePlayer | null = null;
  private previewTimer = 0;
  private previewInterval = 0;
  volumes: Volumes = { master: 0.8, engine: 0.7, passengers: 0.9 };
  muted = false;

  /** ユーザー操作の中で呼ぶ（スマホは操作なしでは音が出せない） */
  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      const ctx = this.ctx;
      this.master = ctx.createGain();
      // 音が重なったときの音割れを防ぐ。ふだんは効かず、墜落など大きい音だけを抑える
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.knee.value = 10;
      limiter.ratio.value = 8;
      this.master.connect(limiter).connect(ctx.destination);
      this.engineBus = ctx.createGain();
      this.passengerBus = ctx.createGain();
      this.sfxBus = ctx.createGain();
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.engineBus.connect(this.master);
      this.passengerBus.connect(this.analyser).connect(this.master);
      this.sfxBus.connect(this.master);
      this.applyVolumes();
      for (const name of COMMON) void this.bank.load(ctx, name);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** 選んだ機体と搭乗者の録音を、飛ぶ前に読んでおく */
  prepare(engine: EngineKind, recipes: SoundRecipe[]): Promise<unknown> {
    const names = [...COMMON, engineSound(engine), ...recipes.map(recipeSound)].filter((n): n is SoundName => n !== null);
    return Promise.all(names.map((n) => (this.ctx ? this.bank.load(this.ctx, n) : this.bank.fetch(n))));
  }

  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volumes.master, t, 0.05);
    this.engineBus.gain.setTargetAtTime(this.volumes.engine, t, 0.05);
    this.passengerBus.gain.setTargetAtTime(this.volumes.passengers, t, 0.05);
  }

  startFlight(engine: EngineKind, pitch: number, recipes: SoundRecipe[]) {
    this.stopFlight();
    const ctx = this.ctx;
    if (!ctx) return;
    const flight = ++this.flight;
    const name = engineSound(engine);
    if (engine !== 'none' && name) {
      void this.bank.load(ctx, name).then((s) => {
        if (s && flight === this.flight) this.engine = new EngineSound(ctx, engine, s, pitch, this.engineBus);
      });
    }
    void this.bank.load(ctx, 'wind').then((s) => {
      if (s && flight === this.flight) this.wind = new Wind(ctx, this.bank, this.engineBus);
    });
    this.players = recipes.map((r) => new RecipePlayer(ctx, this.bank, r, this.passengerBus));
  }

  /** 搭乗者の音楽の今の状態（最初の搭乗者。誰も乗っていなければ null） */
  musicState(): MusicInfo | null {
    return this.players[0]?.info ?? null;
  }

  update(s: FlightSoundState) {
    if (!this.ctx) return;
    this.engine?.update(s);
    this.wind?.update(s);
    for (const p of this.players) {
      p.state = s;
      p.tick();
    }
  }

  /** 搭乗者の音の大きさ (0..1)。軌跡の太さに使う */
  passengerLevel(): number {
    if (!this.ctx || this.players.length === 0) return 0;
    this.analyser.getByteTimeDomainData(this.analyserData);
    let sum = 0;
    for (const v of this.analyserData) {
      const x = (v - 128) / 128;
      sum += x * x;
    }
    return Math.min(1, Math.sqrt(sum / this.analyserData.length) * 4);
  }

  stopFlight() {
    this.flight++;
    this.engine?.stop();
    this.engine = null;
    this.wind?.stop();
    this.wind = null;
    for (const p of this.players) p.stop();
    this.players = [];
  }

  previewRecipe(r: SoundRecipe, seconds = 4) {
    this.unlock();
    if (!this.ctx) return;
    this.stopPreview();
    const p = new RecipePlayer(this.ctx, this.bank, r, this.passengerBus);
    this.preview = p;
    this.previewInterval = window.setInterval(() => p.tick(), 40);
    // 読み込みが終わってから、試聴の長さを数える
    void this.bank.load(this.ctx, recipeSound(r)).then(() => {
      if (this.preview === p) this.previewTimer = window.setTimeout(() => this.stopPreview(), seconds * 1000);
    });
  }

  stopPreview() {
    if (!this.preview) return;
    clearInterval(this.previewInterval);
    clearTimeout(this.previewTimer);
    this.preview.stop();
    this.preview = null;
  }

  sfx(name: keyof typeof EFFECTS) {
    const { sound, hit, gain } = EFFECTS[name];
    const s = this.bank.get(sound);
    if (!this.ctx || !s) return;
    const takes = s.hits[hit];
    const p = takes[Math.floor(Math.random() * takes.length)];
    const src = this.ctx.createBufferSource();
    src.buffer = s.buffer;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(this.sfxBus);
    src.start(0, p.at, p.len);
  }
}
