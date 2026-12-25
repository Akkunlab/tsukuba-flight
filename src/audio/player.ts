// 搭乗者の音楽。1 音ずつ録った楽器の音を、レシピの旋律のとおりに鳴らす。
import type { Instrument, SoundRecipe } from '../content/types';
import { blend, startLoop, type Part, type Sound, type SoundBank, type SoundName } from './bank';
import type { FlightSoundState } from './sound';

export interface MusicInfo {
  bpm: number;
  energy: number;
  density: 0 | 1 | 2;
  shift: number;
  reversed: boolean;
}

export function semitone(base: number, st: number) {
  return base * Math.pow(2, st / 12);
}

/**
 * 楽器の鳴らし方。
 * gate: レシピの gate の長さで切る ／ hold: 休符のあいだも、次の音まで伸ばす ／ ring: 余韻が消えるまで鳴らす ／
 * call: 鳴き終わるまで、次の声を出さない ／ bed: 旋律を持たず、録音を鳴らし続ける
 */
interface Playing {
  sound: SoundName;
  way: 'gate' | 'hold' | 'ring' | 'call' | 'bed';
  /** 旋律の高さに、どれだけ合わせるか (0..1)。省略すると 1。声や太鼓は、変えすぎると作り物に聞こえる */
  bend?: number;
  /** 1 音ごとの高さのばらつき [半音]。何匹もいる・何度も打つ感じを出す */
  loose?: number;
  /** false なら、速いときも 1 拍を 2 つに割らない。早弾きに向かない楽器に付ける */
  quick?: false;
  /** 鳴らし続ける録音の大きさ */
  bed?: number;
  /** ほかの音色と大きさをそろえる倍率 */
  level?: number;
}

/** 録音は小さめにそろえてあるので、レシピの gain (0..1) をこの倍率で鳴らす */
const LOUD = 4;

const INSTRUMENTS: Record<Instrument, Omit<Playing, 'sound'>> = {
  bees: { way: 'bed', bed: 1 },
  synth: { way: 'gate' },
  clarinet: { way: 'hold' },
  trumpet: { way: 'hold', quick: false },
  cat: { way: 'call', bend: 0.3, loose: 1 },
  frogs: { way: 'ring', bend: 0.7, loose: 4, bed: 0.3 },
  bell: { way: 'ring', quick: false },
  'wind-chime': { way: 'ring', bend: 0.6, loose: 0.3 },
  taiko: { way: 'ring', bend: 0.5, loose: 0.8, quick: false },
  'music-box': { way: 'ring' },
  cello: { way: 'hold', quick: false },
  shakuhachi: { way: 'hold', quick: false },
  koto: { way: 'ring' },
  steelpan: { way: 'ring' },
};

/** 自作の音は、選んだ音色の録音を鳴らす */
const WAVES: Record<SoundRecipe['wave'], Playing> = {
  sine: { sound: 'soft', way: 'gate', level: 1.20 },
  triangle: { sound: 'ocarina', way: 'gate', level: 0.95 },
  square: { sound: 'synth', way: 'gate', level: 0.69 },
  sawtooth: { sound: 'saw', way: 'gate', level: 0.77 },
  noise: { sound: 'noise', way: 'gate', bend: 0, level: 3.72 },
};

function playing(r: SoundRecipe): Playing {
  const how = r.instrument && INSTRUMENTS[r.instrument];
  return how ? { sound: r.instrument!, ...how } : (WAVES[r.wave] ?? WAVES.sine);
}

export const recipeSound = (r: SoundRecipe): SoundName => playing(r).sound;

/** レシピ 1 つ分の演奏者。フライト中ずっと鳴らし続け、ステップごとに音を予約する */
export class RecipePlayer {
  private ctx: BaseAudioContext;
  private recipe: SoundRecipe;
  private how: Playing;
  private sound: Sound | null = null;
  private out: GainNode;
  /** 1 音ずつの音が入る所。自作の音は、音色を整えるフィルターを通す */
  private input: AudioNode;
  private filter: BiquadFilterNode | null = null;
  private lfo: OscillatorNode | null = null;
  private beds: { src: AudioBufferSourceNode; gain: GainNode }[] = [];
  private live = new Set<AudioBufferSourceNode>();
  private stepIndex = 0;
  private nextTime = 0;
  private stopped = false;
  /** 旋律をずらす量。数小節ごとに変えて、同じ繰り返しにならないようにする */
  private rotation = 0;
  /** 同じ高さの録音が何本かあるときに、順番に使う */
  private turn = 0;
  /** 伸ばしている音と、鳴き声の終わる時刻 */
  private held: GainNode | null = null;
  private busyUntil = 0;
  state: FlightSoundState = { throttle: 0.5, speed: 0, altitude: 0, speedRatio: 0.5 };
  /** いま鳴らしている音楽の状態（プレイ記録用）。density: 0 半分 / 1 ふつう / 2 細かい */
  info: MusicInfo = { bpm: 0, energy: 0, density: 1, shift: 0, reversed: false };

  constructor(ctx: BaseAudioContext, bank: SoundBank, recipe: SoundRecipe, dest: AudioNode) {
    this.ctx = ctx;
    this.recipe = recipe;
    this.how = playing(recipe);
    this.out = ctx.createGain();
    this.out.gain.value = recipe.gain * LOUD * (this.how.level ?? 1);
    this.out.connect(dest);
    this.input = this.out;
    if (!recipe.instrument) {
      const noise = recipe.wave === 'noise';
      this.filter = ctx.createBiquadFilter();
      this.filter.type = noise ? 'bandpass' : 'lowpass';
      this.filter.frequency.value = noise ? recipe.base : recipe.filter;
      this.filter.Q.value = noise ? 4 : 0.7;
      this.filter.connect(this.out);
      this.input = this.filter;
      if (recipe.vibratoHz > 0 && recipe.vibratoDepth > 0) {
        this.lfo = ctx.createOscillator();
        this.lfo.frequency.value = recipe.vibratoHz;
        this.lfo.start();
      }
    }
    this.nextTime = ctx.currentTime + 0.05;
    void bank.load(ctx, this.how.sound).then((s) => s && !this.stopped && this.begin(s));
  }

  private begin(sound: Sound) {
    this.sound = sound;
    // 読み込みを待つあいだに進んだ分を戻して、旋律の頭から鳴らす
    this.stepIndex = 0;
    this.nextTime = this.ctx.currentTime + 0.05;
    if (!this.how.bed) return;
    this.beds = sound.loops.map((p) => {
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.input);
      return { src: startLoop(this.ctx, sound, p, gain), gain };
    });
  }

  /**
   * 先読みスケジューラ。こまめに呼ぶ。
   * 音色はレシピのまま、テンポ・リズム・旋律は飛び方で変わる：
   * 速さとスロットル → テンポと細かさ（遅いと半分、速いと 16 分）、上昇・下降 → オクターブ、
   * 右旋回 → 移調、左旋回 → 逆再生、数小節ごと → 旋律のずらし。
   */
  tick() {
    if (this.stopped) return;
    const r = this.recipe;
    const st8 = this.state;
    const now = this.ctx.currentTime;
    const energy = Math.min(1, Math.max(0, (st8.speedRatio ?? 0.5) * 0.65 + st8.throttle * 0.35));
    const speedMul = 1 + (r.follow?.speed ?? 0) * Math.min(st8.speed / 60, 2);
    const stepDur = 60 / (r.bpm * speedMul * (0.75 + energy * 0.7)) / 2;
    const transpose = (r.follow?.altitude ?? 0) * Math.min(Math.max(st8.altitude, 0) / 100, 6);
    const turn = st8.turn ?? 0;
    const climb = st8.climb ?? 0;
    const len = r.pattern.length;
    const gate = Math.min(1, r.gate);
    const sustained = gate >= 0.99 && len === 1;
    const split = energy > 0.72 && this.how.quick !== false;
    this.info = {
      bpm: Math.round(30 / stepDur),
      energy,
      density: energy < 0.28 ? 0 : split ? 2 : 1,
      shift: Math.round(transpose + (turn > 0.35 ? 6 : 0) + (climb < -4 ? -12 : 0)),
      reversed: turn < -0.35,
    };
    this.beds.forEach((b, k) => {
      b.gain.gain.setTargetAtTime(this.how.bed! * (this.beds.length > 1 ? blend([0.25, 0.9], k, energy) : 0.5 + energy * 0.5), now, 0.3);
      b.src.playbackRate.setTargetAtTime(semitone(1, transpose + Math.abs(turn) * 1.5), now, 0.3);
    });
    // 読み込みが間に合わなかったときも、あとからまとめて鳴らさない
    if (this.nextTime < now) this.nextTime = now;

    const octaves = this.octaves(this.info.shift);
    const indexAt = (i: number) => {
      const k = (i + this.rotation) % len;
      return turn < -0.35 ? len - 1 - k : k;
    };
    // ゆっくりだと裏拍を休む
    const noteAt = (i: number) => (energy < 0.28 && i % 2 === 1 && !sustained ? null : r.pattern[indexAt(i)]);
    while (this.nextTime < now + 0.15) {
      const i = this.stepIndex;
      if (i > 0 && i % 32 === 0) this.rotation = (this.rotation + 1 + Math.floor(Math.random() * 3)) % Math.max(len, 1);
      const t = this.nextTime;
      const note = noteAt(i);
      const shift = transpose + (turn > 0.35 ? (i % 8 < 4 ? 5 : 7) : 0) + (climb < -4 ? -12 : 0) + octaves;
      const accent = i % 4 === 0 ? 1 : 0.55 + 0.45 * st8.throttle;
      if (note !== null) {
        let rests = 0;
        while (this.how.way === 'hold' && rests < 4 && noteAt(i + 1 + rests) === null) rests++;
        if (sustained && energy < 0.5) {
          // 1 音だけのレシピは、切れ目を作らずに伸ばす
          if (t + stepDur > this.busyUntil - 0.75) this.play(t, note + shift, 9, 1);
        } else if (split) {
          // 速いときは 1 拍を 2 つに割り、後ろは次の音（上昇中は 1 オクターブ上）
          const next = r.pattern[(indexAt(i) + 1) % len] ?? note;
          this.play(t, note + shift, (stepDur / 2) * gate, accent);
          this.play(t + stepDur / 2, (climb > 3 ? note + 12 : next) + shift, stepDur * (rests + gate / 2), accent * 0.8);
        } else {
          this.play(t, note + shift + (climb > 3 && i % 4 === 2 ? 12 : 0), stepDur * (rests + gate), accent);
        }
      }
      this.nextTime += stepDur;
      this.stepIndex++;
    }
  }

  /**
   * 録音から離れすぎた高さは作り物に聞こえるので、旋律をまるごと何オクターブか寄せる [半音]。
   * 1 音ずつ寄せると旋律の形が崩れる。自作の音は、作ったとおりの高さで鳴らす
   */
  private octaves(shift: number): number {
    const parts = this.sound?.hits.note;
    if (!parts || !this.recipe.instrument || this.how.bend !== undefined) return 0;
    const notes = this.recipe.pattern.filter((n) => n !== null);
    const middle = semitone(this.recipe.base, (Math.min(...notes) + Math.max(...notes)) / 2 + shift);
    let st = 0;
    while (semitone(middle, st) > parts[parts.length - 1].hz * 1.6) st -= 12;
    while (semitone(middle, st) < parts[0].hz * 0.55) st += 12;
    return st;
  }

  /** いちばん近い高さの録音を選ぶ */
  private pick(parts: Part[], hz: number): Part {
    const far = (p: Part) => Math.abs(Math.log2(hz / p.hz));
    const near = Math.min(...parts.map(far));
    const same = parts.filter((p) => far(p) < near + 0.01);
    return same[this.turn++ % same.length];
  }

  /** dur は音を伸ばす長さ [秒]。余韻まで鳴らす楽器では使わない */
  private play(t: number, st: number, dur: number, vel: number) {
    const parts = this.sound?.hits.note;
    const { way, bend = 1, loose = 0 } = this.how;
    if (!parts || (way === 'call' && t < this.busyUntil)) return;
    const { ctx, recipe: r } = this;
    // 毎回まったく同じ強さと間隔だと、機械が鳴らしているように聞こえる
    if (r.instrument && r.instrument !== 'synth') {
      t += Math.random() * 0.016;
      vel *= 0.75 + Math.random() * 0.35;
    }
    const hz = semitone(r.base, st);
    const p = this.pick(parts, hz);
    const rate = Math.pow(hz / p.hz, bend) * semitone(1, (Math.random() - 0.5) * loose);
    const sounding = p.len / rate;
    const attack = Math.max(r.attack, 0.003);
    const release = Math.max(r.release, 0.01) / 3;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(vel, t + attack);
    env.connect(this.input);
    let end = t + sounding;
    if (way === 'gate' || way === 'hold') {
      // 前の音は、次の音が出るところで消す
      this.held?.gain.setTargetAtTime(0, t, 0.03);
      this.held = env;
      const stop = t + Math.max(dur, attack);
      env.gain.setTargetAtTime(0, stop, release);
      end = Math.min(end, stop + release * 6);
    }
    this.busyUntil = t + (way === 'call' ? sounding + 0.4 : Math.min(dur, sounding));
    if (!r.instrument && r.wave === 'noise') this.filter!.frequency.setTargetAtTime(hz, t, Math.max(r.glide, 0.005));

    const voices = r.instrument ? 1 : r.voices;
    for (let i = 0; i < voices; i++) {
      const spread = voices > 1 ? (i / (voices - 1) - 0.5) * 2 : 0;
      const v = rate * Math.pow(2, (spread * r.detune) / 1200);
      const src = ctx.createBufferSource();
      src.buffer = this.sound!.buffer;
      src.playbackRate.value = v;
      const depth = this.lfo && ctx.createGain();
      if (this.lfo && depth) {
        // 声ごとにビブラートの深さを少しずらすと群れっぽくなる
        depth.gain.value = v * (semitone(1, r.vibratoDepth) - 1) * (1 + spread * 0.3);
        this.lfo.connect(depth).connect(src.playbackRate);
      }
      const level = ctx.createGain();
      level.gain.value = 1 / Math.sqrt(voices);
      src.connect(level).connect(env);
      src.start(t, p.at, Math.min(p.len, (end - t) * v));
      this.live.add(src);
      src.onended = () => {
        this.live.delete(src);
        // 揺れをつないだままにすると、鳴り終わった音がたまり続けて重くなる
        if (depth) this.lfo?.disconnect(depth);
        if (this.live.size === 0 || i === voices - 1) env.disconnect();
      };
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
    setTimeout(() => {
      for (const src of this.live) src.stop();
      for (const b of this.beds) b.src.stop();
      this.lfo?.stop();
      this.out.disconnect();
    }, 700);
  }
}
