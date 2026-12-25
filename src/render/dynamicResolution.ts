// 描画の細かさを、1 枚を描くのにかかった時間に合わせて自動で変える。
// 何秒も続けて遅いときだけ 1 段ずつ下げ、余裕が続けば 1 段ずつ戻す。一時的な引っかかりでは動かさない。
// ?res=fixed で止める。自動テストや撮影のブラウザでは、はじめから止まっている（?res=auto で動かせる）。

/** 画質の設定で決まる細かさに掛ける割合 */
export const STEPS = [1, 0.86, 0.73, 0.62, 0.52] as const;
/** 1 枚の時間 [ms] がこれを超え続けたら遅いとみなす（約 48 fps） */
const SLOW = 21;
/** 描画装置の時間 [ms] がこれより短いのに遅いなら、細かさのせいではない */
const BUSY = 12;
/** 1 つ上の段でも、描画装置の時間 [ms] がこれに収まる見込みなら戻す */
const ROOMY = 11;
/** 判断に使う長さ [ms]。下げるのは早め、戻すのはゆっくり */
const WINDOW = 1500;
const RAISE_AFTER = 6000;
/** 下げても無駄だったとき、次に試すまでの長さ [ms]。無駄が続くほど延ばす（30 fps に抑える省電力の設定などで、下げては戻す動きを繰り返さない） */
const RETRY = 60000;
const RETRY_MAX = 540000;
/** これより長い間隔 [ms] は、タブの切り替えや読み込みによる引っかかりとみなして数えない */
const HICCUP = 250;

const median = (v: number[]) => v.slice().sort((a, b) => a - b)[v.length >> 1];

/** 細かさを決める部分。時刻と、描画装置の時間（測れない環境では null）を毎フレーム渡す */
export class ResolutionGovernor {
  step = 0;
  private last = 0;
  private start = 0;
  private gaps: number[] = [];
  private gpu: number[] = [];
  private roomySince = 0;
  /** 描画装置の時間が測れない環境で、下げはじめる前の時間と段。3 段下げても速くならなければ、原因は細かさではない */
  private before = 0;
  private from = 0;
  /** この時刻までは下げない、戻さない */
  private holdLower = 0;
  private holdRaise = 0;
  private lowerWait = RETRY;
  private raiseWait = RAISE_AFTER;

  private settle(now: number) {
    this.gaps = [];
    this.gpu = [];
    // 切り替えた直後は、画像の作り直しで乱れるので少し待つ
    this.start = now + 500;
    this.roomySince = 0;
  }

  /** 段を変えたら true */
  frame(now: number, gpuMs: number | null, hidden: boolean): boolean {
    const gap = now - this.last;
    this.last = now;
    if (hidden || gap > HICCUP || !this.start) {
      this.settle(now);
      return false;
    }
    if (now < this.start) return false;
    this.gaps.push(gap);
    if (gpuMs !== null) this.gpu.push(gpuMs);
    if (now - this.start < WINDOW || this.gaps.length < 12) return false;
    const time = median(this.gaps);
    const gpu = this.gpu.length > 5 ? median(this.gpu) : null;
    this.gaps = [];
    this.gpu = [];
    this.start = now;

    if (this.before > 0) {
      // 1 枚の時間は画面の更新に合わせて飛び飛びに変わるので、効果が無く見えても 3 段までは続けて下げる。
      // それでも変わらないなら、描画装置のせいではない。元に戻して、しばらく触らない
      if (time > this.before * 0.94 && time > SLOW) {
        if (this.step < Math.min(this.from + 3, STEPS.length - 1)) this.step++;
        else {
          this.holdLower = now + this.lowerWait;
          this.lowerWait = Math.min(this.lowerWait * 3, RETRY_MAX);
          this.step = this.from;
          this.before = 0;
        }
        this.settle(now);
        return true;
      }
      this.before = 0;
      this.lowerWait = RETRY;
    }
    if (time > SLOW) {
      this.roomySince = 0;
      if (this.step === STEPS.length - 1 || now < this.holdLower || (gpu !== null && gpu < BUSY)) return false;
      // 戻した直後にまた遅くなったのなら、次に戻すまでの時間を延ばして、行ったり来たりを防ぐ
      if (now < this.holdRaise) this.raiseWait = Math.min(this.raiseWait * 3, 180000);
      this.before = gpu === null ? time : 0;
      this.from = this.step;
      this.step++;
      this.settle(now);
      return true;
    }
    if (this.step === 0) return false;
    const grow = (STEPS[this.step - 1] / STEPS[this.step]) ** 2;
    if (gpu !== null && gpu * grow > ROOMY) {
      this.roomySince = 0;
      return false;
    }
    if (!this.roomySince) this.roomySince = now;
    if (now - this.roomySince < this.raiseWait) return false;
    this.step--;
    this.settle(now);
    this.holdRaise = now + 8000;
    return true;
  }
}

/** 描画装置が 1 枚にかけた時間を測る（対応するブラウザだけ） */
function gpuTimer(gl: WebGL2RenderingContext) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  if (!ext) return null;
  const waiting: WebGLQuery[] = [];
  const free: WebGLQuery[] = [];
  let open = false;
  return {
    begin() {
      if (waiting.length > 3) return;
      const q = free.pop() ?? gl.createQuery();
      if (!q) return;
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      waiting.push(q);
      open = true;
    },
    end() {
      if (open) gl.endQuery(ext.TIME_ELAPSED_EXT);
      open = false;
    },
    /** 測り終えた時間 [ms]。まだなら null */
    read(): number | null {
      const q = waiting[0];
      if (!q || !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return null;
      waiting.shift();
      free.push(q);
      return gl.getParameter(ext.GPU_DISJOINT_EXT) ? null : (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
    },
  };
}

/** draw を、細かさを自動で変えながら呼ぶ関数にして返す。apply には、画質の設定に掛ける割合が渡る */
export function withDynamicResolution(gl: WebGL2RenderingContext, apply: (scale: number) => void, draw: () => void): () => void {
  const mode = new URLSearchParams(location.search).get('res');
  if (mode === 'fixed' || (navigator.webdriver && mode !== 'auto')) return draw;
  const governor = new ResolutionGovernor();
  const timer = gpuTimer(gl);
  return () => {
    if (governor.frame(performance.now(), timer?.read() ?? null, document.hidden)) apply(STEPS[governor.step]);
    timer?.begin();
    draw();
    timer?.end();
  };
}
