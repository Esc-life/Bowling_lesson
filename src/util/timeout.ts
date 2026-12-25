/** withTimeout이 기다리다 포기했다 */
export class TimeoutError extends Error {}

/**
 * 영영 안 끝날 수도 있는 일을 정해진 시간까지만 기다린다. 일 자체를 멈추지는
 * 못한다 — 늦게라도 끝나면 그 결과는 버려진다.
 */
export function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError('시간 초과')), ms);
    task.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
