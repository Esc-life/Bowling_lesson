/**
 * 동작 인식 중에는 화면이 꺼지지 않게 붙잡는다.
 *
 * 몸으로만 던지면 마우스도 키보드도 건드리지 않는다. 그대로 두면 윈도우가 쓰는 사람이
 * 없는 줄 알고 게임 도중에 화면을 꺼 버린다.
 */

let wanted = false;
let lock: WakeLockSentinel | null = null;
let asking = false;

/** 같은 값으로 여러 번 불러도 된다 */
export function keepScreenOn(on: boolean): void {
  if (on && !wanted) document.addEventListener('visibilitychange', sync);
  if (!on && wanted) document.removeEventListener('visibilitychange', sync);
  wanted = on;
  sync();
}

/** 창을 내리면 브라우저가 놓아 버린다. 다시 올렸을 때도 여기로 온다 */
function sync(): void {
  if (!wanted) {
    void lock?.release();
    lock = null;
    return;
  }
  const held = lock !== null && !lock.released;
  if (held || asking || document.hidden || !('wakeLock' in navigator)) return;
  asking = true;
  navigator.wakeLock
    .request('screen')
    .then((got) => {
      lock = got;
    })
    // 배터리가 얼마 없으면 거절당한다. 그때는 윈도우 설정대로 둔다
    .catch(() => undefined)
    .finally(() => {
      asking = false;
      // 기다리는 사이에 동작 인식을 껐다
      if (!wanted) sync();
    });
}
