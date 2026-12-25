/**
 * 동작 인식 전용 앱(motion.html)의 서비스 워커 — 인터넷이 없어도 앱이 켜지게 한다.
 *
 * 체험실 PC는 전원이 들어오자마자 앱을 띄우는데, 그때는 와이파이가 아직 안 붙어 있기
 * 쉽다. 게임 파일과 인식 모델을 보관해 두었다가, 인터넷이 없거나 느리면 그걸로 연다.
 *
 * 맡는 범위(scope)가 motion.html뿐이라 기본 주소로 들어온 사람에게는 끼어들지 않는다.
 *
 * PAGE_HTML(빌드된 motion.html), FILES(딸린 파일들), VERSION은 빌드할 때
 * vite.config.ts가 이 파일 맨 앞에 적어 넣는다.
 */

const SHELL_PREFIX = 'bowling-motion-shell-';
const SHELL = SHELL_PREFIX + VERSION;
/** 게임 파일이 아닌 것들: 티처블 머신 모델, 관절 인식 부품, 글꼴, 배경 그림 */
const KEPT = 'bowling-motion-kept';

/** 인터넷이 이만큼 답이 없으면 보관해 둔 것을 쓴다 (ms) */
const PATIENCE_MS = 3000;

const MODEL_HOST = 'teachablemachine.withgoogle.com';
/** 관절 인식 부품과 글꼴. 여기 없는 곳(온라인 대전 서버 등)은 건드리지 않는다 */
const KEPT_HOSTS = ['storage.googleapis.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(FILES)));
});

// 새 판은 앱을 껐다 켤 때 넘겨받는다. 열려 있는 화면의 파일을 도중에 지우면 안 되므로
// skipWaiting()으로 앞당기지 않는다
self.addEventListener('activate', (event) => {
  event.waitUntil(dropOldShells().then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const answer = answerFor(event);
  if (answer !== undefined) event.respondWith(answer);
});

async function dropOldShells() {
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.startsWith(SHELL_PREFIX) && n !== SHELL).map((n) => caches.delete(n)));
}

/**
 * 새 판이 나왔으면 받아 둔다. 브라우저가 알아서도 하지만 화면이 한가해진 뒤에야 하는데,
 * 느린 PC에서는 게임이 계속 바빠서 그때가 오지 않는다. 그러면 다음에 인터넷 없이
 * 켰을 때 옛 판이 뜬다. 여기서 청해 두면 늦어도 켠 지 1분쯤 뒤에는 한다 (크롬 158에서 잼).
 */
function lookForNewVersion() {
  self.registration.update().catch(() => undefined);
}

/** 이 요청에 줄 답. undefined면 끼어들지 않는다 */
function answerFor(event) {
  const { request } = event;
  if (request.method !== 'GET') return undefined;
  if (request.mode === 'navigate') {
    lookForNewVersion();
    return freshOr(freshPage(request.url), keptPage());
  }

  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.includes('/assets/')) return shellFile(request);
    return url.pathname.includes('/posters/') ? keptFirst(event) : undefined;
  }
  // 모델은 같은 링크에 새로 학습한 것을 다시 올릴 수 있다. 늘 새것부터 찾는다
  if (url.host === MODEL_HOST) return freshFirst(event);
  return KEPT_HOSTS.includes(url.host) ? keptFirst(event) : undefined;
}

// ---- 화면과 딸린 파일 ----

/**
 * 새 화면. 딸린 파일까지 다 받아질 때만 쓴다 — 배포 직후에는 서버가 옛 화면을 주면서
 * 옛 파일은 이미 지웠을 수 있고, 그대로 열면 빈 화면이 된다.
 */
async function freshPage(url) {
  const res = await fetch(url, { cache: 'no-cache', redirect: 'error' });
  const parts = (await res.clone().text()).match(/assets\/[\w.-]+/g);
  if (!res.ok || parts === null) return undefined;
  const missing = parts.filter((f) => !FILES.includes(f));
  const got = await Promise.all(missing.map((f) => fetch(f)));
  return got.every((r) => r.ok) ? res : undefined;
}

function keptPage() {
  return new Response(PAGE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/** 이름에 내용이 새겨진 파일(Game-xxxx.js)이라 보관한 것이 곧 맞는 것이다 */
async function shellFile(request) {
  return (await caches.match(request)) ?? fetch(request);
}

// ---- 그 밖의 것 ----

/** 새것부터. 인터넷이 없거나 느리면 보관해 둔 것 */
async function freshFirst(event) {
  const fresh = fetchAndKeep(event);
  const kept = await caches.match(event.request);
  return kept === undefined ? fresh : freshOr(fresh, kept);
}

/** 보관해 둔 것부터. 새것은 뒤에서 받아 다음에 쓴다 */
async function keptFirst(event) {
  const fresh = fetchAndKeep(event);
  return (await caches.match(event.request)) ?? fresh;
}

/** 새것이 제때 제대로 오면 새것을, 아니면 보관해 둔 것을 */
async function freshOr(fresh, kept) {
  const late = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS));
  const res = await Promise.race([fresh, late]).catch(() => undefined);
  return res?.ok ? res : kept;
}

/** 받아서 돌려주고, 다음을 위해 보관한다. 늦게 와서 이번에 못 썼어도 보관은 한다 */
function fetchAndKeep(event) {
  const fetched = fetch(event.request);
  const stored = fetched.then(async (res) => {
    // 글꼴 목록은 성공했는지 알 수 없는 응답(opaque)으로 온다. 잘못 왔어도 다음에 새것으로 바뀐다
    if (!res.ok && res.type !== 'opaque') return;
    const copy = res.clone();
    await (await caches.open(KEPT)).put(event.request, copy);
  });
  event.waitUntil(stored.catch(() => undefined));
  return fetched;
}
