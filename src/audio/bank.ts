// 録音（public/audio）を読み込む。1 つのファイルに、機体 1 つ・楽器 1 つぶんの音が並んでいる。
// 区切りの位置は sounds.json。録音を切り出す道具（scripts/data/sound/build.py）が書き出す。
import sounds from './sounds.json';

export type SoundName = keyof typeof sounds;

/** 録音の中の 1 区間。at と len は秒。hz は音の高さ（羽根の音は 1 秒の回数、高さの無い音は 1） */
export interface Part {
  at: number;
  len: number;
  hz: number;
}

export interface Sound {
  buffer: AudioBuffer;
  /** くり返して鳴らし続ける区間。出力や勢いの弱い順 */
  loops: Part[];
  /** 1 回ずつ鳴らす区間 */
  hits: Record<string, Part[]>;
}

interface Entry {
  first: number;
  loops?: number[][];
  hits?: Record<string, number[][]>;
}

/** 音が出始める時刻 [秒]。MP3 を読むと、ブラウザによって頭に無音が入ることがある */
function firstSound(buffer: AudioBuffer): number {
  const d = buffer.getChannelData(0);
  const i = d.findIndex((v) => Math.abs(v) > 0.01);
  return Math.max(0, i) / buffer.sampleRate;
}

export class SoundBank {
  private files = new Map<SoundName, Promise<ArrayBuffer | null>>();
  private loading = new Map<SoundName, Promise<Sound | null>>();
  private ready = new Map<SoundName, Sound>();

  /** ファイルだけ先に取ってくる。最初の操作の前（音をまだ出せないとき）でも呼べる */
  fetch(name: SoundName): Promise<ArrayBuffer | null> {
    let file = this.files.get(name);
    if (!file) {
      file = fetch(`/audio/${name}.mp3`)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null)
        .then((data) => {
          // 取れなかったら、次に要るときにもう一度取りにいく
          if (!data) this.files.delete(name);
          return data;
        });
      this.files.set(name, file);
    }
    return file;
  }

  /** 鳴らせる形にする。読めなければ null（音が無いだけで、ゲームは進む） */
  load(ctx: BaseAudioContext, name: SoundName): Promise<Sound | null> {
    let sound = this.loading.get(name);
    if (!sound) {
      sound = this.fetch(name)
        .then((data) => (data ? ctx.decodeAudioData(data) : null))
        .catch(() => null)
        .then((buffer) => {
          this.files.delete(name);
          if (!buffer) {
            this.loading.delete(name);
            return null;
          }
          const s = this.split(name, buffer);
          this.ready.set(name, s);
          return s;
        });
      this.loading.set(name, sound);
    }
    return sound;
  }

  get(name: SoundName): Sound | undefined {
    return this.ready.get(name);
  }

  private split(name: SoundName, buffer: AudioBuffer): Sound {
    const entry = sounds[name] as Entry;
    const shift = firstSound(buffer) - entry.first;
    const part = ([at, len, hz]: number[]): Part => ({ at: Math.max(0, at + shift), len, hz });
    return {
      buffer,
      loops: (entry.loops ?? []).map(part),
      hits: Object.fromEntries(Object.entries(entry.hits ?? {}).map(([k, v]) => [k, v.map(part)])),
    };
  }
}

/** 区間を鳴らし続ける */
export function startLoop(ctx: BaseAudioContext, sound: Sound, p: Part, dest: AudioNode): AudioBufferSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = sound.buffer;
  src.loop = true;
  src.loopStart = p.at;
  src.loopEnd = p.at + p.len;
  src.connect(dest);
  // 毎回同じ所から始まらないようにする
  src.start(0, p.at + Math.random() * p.len);
  return src;
}

/** 弱い順に並んだループを x (0..1) に応じて混ぜるときの、k 番目の大きさ。at は、それぞれがいちばんよく聞こえる x */
export function blend(at: number[], k: number, x: number): number {
  if (k > 0 && x < at[k]) return Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, (x - at[k - 1]) / (at[k] - at[k - 1]))));
  if (k < at.length - 1 && x > at[k]) return Math.cos((Math.PI / 2) * Math.max(0, Math.min(1, (x - at[k]) / (at[k + 1] - at[k]))));
  return 1;
}
