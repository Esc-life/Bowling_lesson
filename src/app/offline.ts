/**
 * 동작 인식 전용 앱(motion.html)이 인터넷 없이도 켜지게 한다. 하는 일은 motion-sw.js에 있다.
 *
 * 개발 서버에서는 고친 것이 바로 보여야 하므로 켜지 않는다.
 */
export function keepForOffline(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('motion-sw.js', { scope: 'motion.html' }).catch((e: unknown) => {
    // 없어도 게임은 된다. 켤 때 인터넷이 있어야 할 뿐이다
    console.warn('[앱] 인터넷 없이 켜는 준비를 못 했어요', e);
  });
  // 디스크가 모자라도 모델 링크와 보관한 파일을 지우지 말아 달라고 청한다. 설치한 앱이면 들어준다
  void navigator.storage.persist();
}
