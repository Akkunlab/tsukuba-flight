import { describe, expect, it } from 'vitest';
import { ResolutionGovernor, STEPS } from '../src/render/dynamicResolution';

/** ms(step) の速さで seconds 秒ぶん動かし、段の移り変わりを返す */
function run(g: ResolutionGovernor, from: number, seconds: number, ms: (step: number, t: number) => number, gpu: (step: number) => number | null) {
  const steps = [g.step];
  let now = from;
  while (now < from + seconds * 1000) {
    now += ms(g.step, now - from);
    if (g.frame(now, gpu(g.step), false)) steps.push(g.step);
  }
  return { now, steps };
}
const cost = (full: number) => (step: number) => full * STEPS[step] ** 2;

describe('描画の細かさの自動調整', () => {
  it('速ければ変えない。一時的な引っかかりでも下げない', () => {
    const g = new ResolutionGovernor();
    const { steps } = run(g, 1000, 30, (_, t) => (Math.floor(t / 16) % 200 === 0 ? 400 : Math.floor(t / 16) % 90 < 5 ? 60 : 16.7), cost(8));
    expect(steps).toEqual([0]);
  });

  it('遅い状態が続くと 1 段ずつ下げ、間に合う段で止まる', () => {
    const g = new ResolutionGovernor();
    const c = cost(32);
    const { steps } = run(g, 1000, 60, (s) => Math.max(16.7, c(s)), c);
    expect(steps).toEqual([0, 1, 2]);
  });

  it('余裕が続けば元に戻す', () => {
    const g = new ResolutionGovernor();
    const heavy = cost(32);
    const { now } = run(g, 1000, 30, (s) => Math.max(16.7, heavy(s)), heavy);
    const { steps } = run(g, now, 40, () => 16.7, cost(7));
    expect(steps[steps.length - 1]).toBe(0);
  });

  it('計算のほうが遅いときは、3 段まで試して元に戻す', () => {
    const withTimer = new ResolutionGovernor();
    expect(run(withTimer, 1000, 30, () => 30, cost(6)).steps).toEqual([0]);
    const noTimer = new ResolutionGovernor();
    expect(run(noTimer, 1000, 30, () => 30, () => null).steps).toEqual([0, 1, 2, 3, 0]);
  });

  it('30 fps に抑えられている環境で、下げては戻す動きを繰り返さない', () => {
    const g = new ResolutionGovernor();
    expect(run(g, 1000, 600, () => 33.3, () => null).steps.length).toBeLessThan(14);
    expect(g.step).toBe(0);
  });

  it('時間が測れない環境で、戻してはまた下げる動きを繰り返さない', () => {
    const g = new ResolutionGovernor();
    const c = cost(26);
    const { steps } = run(g, 1000, 300, (s) => Math.max(16.7, c(s)), () => null);
    expect(steps.length).toBeLessThan(12);
  });

  it('1 枚の時間が画面の更新に合わせて飛び飛びになる環境でも、間に合う段まで下げる', () => {
    const g = new ResolutionGovernor();
    const c = cost(40);
    const { now } = run(g, 1000, 40, (s) => Math.ceil(c(s) / 16.7) * 16.7, () => null);
    expect(Math.ceil(c(g.step) / 16.7)).toBe(1);
    expect(run(g, now, 20, (s) => Math.ceil(c(s) / 16.7) * 16.7, () => null).steps.length).toBeLessThan(5);
  });
});
