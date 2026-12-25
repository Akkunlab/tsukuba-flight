// 飛行音。出力の弱い順に録った音を、スロットルに合わせて混ぜ、再生の速さで高さを変える。
import type { EngineKind } from '../content/types';
import { blend, startLoop, type Sound, type SoundName } from './bank';
import type { FlightSoundState } from './sound';

interface EngineDef {
  sound: SoundName;
  /** 録音のそれぞれが、いちばんよく聞こえる所 (0..1) */
  at: number[];
  /** 混ぜる位置。省略するとスロットル */
  mix?: (s: FlightSoundState) => number;
  /** 鳴らす高さ。録音の高さ（sounds.json）と同じ単位。高さの無い録音では、再生の速さ */
  pitch: (s: FlightSoundState) => number;
  /** 大きさ。飛び方で変わる分 */
  gain: (s: FlightSoundState) => number;
  /** 機体どうしの大きさをそろえる倍率 */
  level: number;
  /** 火がつくスロットル。上に越えると on、下に越えると off の音が 1 回鳴る */
  light?: number;
}

const ratio = (s: FlightSoundState) => Math.min(1, s.speedRatio ?? 0.5);

// EngineKind を足したのにここに無いと、型チェックで落ちる
const ENGINES: Record<Exclude<EngineKind, 'none'>, EngineDef> = {
  prop: { sound: 'engine-prop', at: [0, 0.55, 1], pitch: (s) => 58 + s.throttle * 34 + ratio(s) * 6, gain: (s) => 0.3 + s.throttle * 0.6, level: 1.88 },
  rotor: { sound: 'engine-rotor', at: [0.35, 0.95], pitch: (s) => 8.6 + s.throttle * 1.9 + ratio(s) * 0.5, gain: (s) => 0.45 + s.throttle * 0.5, level: 1.80 },
  airship: { sound: 'engine-airship', at: [0, 0.8], pitch: (s) => 112 + s.throttle * 32, gain: (s) => 0.2 + s.throttle * 0.35, level: 1.97 },
  multirotor: { sound: 'engine-multirotor', at: [0.2, 0.9], pitch: (s) => 128 + s.throttle * 52 + Math.abs(s.turn ?? 0) * 9, gain: (s) => 0.25 + s.throttle * 0.4, level: 2.12 },
  fans: { sound: 'engine-fans', at: [0, 0.9], pitch: (s) => 1.1 + s.throttle * 0.4, gain: (s) => 0.2 + s.throttle * 0.4, level: 1.78 },
  jet: { sound: 'engine-jet', at: [0, 0.6, 1], pitch: (s) => 0.85 + s.throttle * 0.3, gain: (s) => 0.2 + s.throttle * 0.9, level: 1.91 },
  rocket: { sound: 'engine-rocket', at: [0.05, 0.3], pitch: (s) => 0.88 + s.throttle * 0.17, gain: (s) => 0.1 + s.throttle, level: 1.63, light: 0.12 },
  rocketbike: { sound: 'engine-rocketbike', at: [0.05, 0.3], pitch: (s) => 0.9 + s.throttle * 0.2, gain: (s) => 0.1 + s.throttle * 0.9, level: 1.84, light: 0.12 },
  burner: { sound: 'engine-burner', at: [0.38, 0.46], pitch: () => 1, gain: (s) => (s.throttle < 0.42 ? 0.08 : 0.2 + (s.throttle - 0.4) * 0.8), level: 2.29, light: 0.42 },
  hiss: { sound: 'engine-hiss', at: [0.1, 0.8], pitch: (s) => 0.92 + s.throttle * 0.16, gain: (s) => 0.05 + s.throttle, level: 1.64 },
  pedal: { sound: 'engine-pedal', at: [0.1, 0.9], pitch: (s) => 0.75 + s.throttle * 0.5, gain: (s) => 0.2 + s.throttle * 0.4, level: 1.42 },
  ufo: { sound: 'engine-ufo', at: [0, 1], mix: ratio, pitch: (s) => 0.85 + s.throttle * 0.2 + ratio(s) * 0.2, gain: (s) => 0.4 + s.throttle * 0.4, level: 1.68 },
  whoosh: { sound: 'engine-whoosh', at: [0.05, 0.8], mix: ratio, pitch: (s) => 0.85 + ratio(s) * 0.35, gain: (s) => 0.08 + s.throttle * 0.1 + ratio(s) * 0.25, level: 1.86 },
  paper: { sound: 'engine-paper', at: [0.05, 1.4], mix: ratio, pitch: (s) => 0.9 + ratio(s) * 0.2, gain: (s) => 0.06 + s.throttle * 0.08 + ratio(s) * 0.25, level: 1.80 },
  shimmer: { sound: 'engine-shimmer', at: [0, 0.8], mix: ratio, pitch: (s) => 0.9 + ratio(s) * 0.2 + Math.abs(s.turn ?? 0) * 0.06, gain: (s) => 0.14 + s.throttle * 0.15 + ratio(s) * 0.2, level: 1.84 },
  soar: { sound: 'engine-soar', at: [0.1, 0.9], mix: ratio, pitch: (s) => 0.8 + ratio(s) * 0.35 + Math.abs(s.turn ?? 0) * 0.08, gain: (s) => 0.05 + ratio(s) * 0.35, level: 2.00 },
};

export function engineSound(kind: EngineKind): SoundName | null {
  return kind === 'none' ? null : ENGINES[kind].sound;
}

export class EngineSound {
  private ctx: BaseAudioContext;
  private def: EngineDef;
  private sound: Sound;
  private pitch: number;
  private gain: GainNode;
  private layers: { src: AudioBufferSourceNode; gain: GainNode; hz: number }[];
  private lit = false;
  private phase = Math.random() * 6;

  constructor(ctx: BaseAudioContext, kind: Exclude<EngineKind, 'none'>, sound: Sound, pitch: number, dest: AudioNode) {
    this.ctx = ctx;
    this.def = ENGINES[kind];
    this.sound = sound;
    this.pitch = pitch;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.gain.connect(dest);
    this.layers = sound.loops.map((p) => {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.gain);
      return { src: startLoop(ctx, sound, p, gain), gain, hz: p.hz };
    });
  }

  update(s: FlightSoundState) {
    const t = this.ctx.currentTime;
    const { at, mix, pitch, gain, level, light } = this.def;
    const x = mix ? mix(s) : s.throttle;
    // 風に揺られるように、高さと大きさをゆっくり揺らす。くり返しも目立たなくなる
    const sway = Math.sin(t * 0.83 + this.phase) * 0.6 + Math.sin(t * 2.17 + this.phase * 2) * 0.4;
    this.gain.gain.setTargetAtTime(gain(s) * level * (1 + sway * 0.09), t, 0.12);
    this.layers.forEach((l, k) => {
      l.gain.gain.setTargetAtTime(blend(at, k, x), t, 0.15);
      l.src.playbackRate.setTargetAtTime(((pitch(s) * this.pitch) / l.hz) * (1 + sway * 0.011), t, 0.18);
    });
    if (light !== undefined && this.lit !== s.throttle > light) {
      this.lit = !this.lit;
      this.once(this.lit ? 'on' : 'off');
    }
  }

  /** 火がつく音・消える音。下で鳴り続けている音とは別の大きさで重ねる */
  private once(name: string) {
    const p = this.sound.hits[name]?.[0];
    if (!p) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.sound.buffer;
    src.playbackRate.value = this.pitch;
    src.connect(this.gain);
    src.start(0, p.at, p.len);
  }

  stop() {
    this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
    setTimeout(() => {
      for (const l of this.layers) l.src.stop();
      this.gain.disconnect();
    }, 900);
  }
}
