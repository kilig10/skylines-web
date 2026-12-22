// 天际线 Web Service Worker（v2.2）：让游戏在断网时也能打开（PWA 离线缓存）
// 策略：
//   · 页面导航（index.html）→ 网络优先，超时/离线回退到缓存（这样上线新版本后能第一时间拿到新的资源哈希）
//   · /assets/ 下的带哈希静态资源 → 缓存优先（文件名带哈希，内容不会变）
//   · 其他同源资源（图标 / manifest 等）→ 缓存优先，未命中再走网络
const CACHE = 'skylines-web-v2.3.0';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(CORE.map(async (u) => {
      try { await cache.add(new Request(u, { cache: 'reload' })); } catch (_) {}
    }));
    // 把当前 index.html 引用的资源（./assets/index-xxxx.js / .css）一并缓存，保证首次安装后即可离线
    try {
      const res = await fetch('./index.html', { cache: 'no-store' });
      const html = await res.text();
      await cache.put('./index.html', new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
      const scope = self.registration.scope;
      const refs = [...html.matchAll(/(?:src|href)="(\.?\/?assets\/[^"]+)"/g)].map((m) => new URL(m[1], scope).href);
      await Promise.all(refs.map(async (u) => {
        try { await cache.add(new Request(u, { cache: 'reload' })); } catch (_) {}
      }));
    } catch (_) {}
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE && k.startsWith('skylines-web-')).map((k) => caches.delete(k)));
    } catch (_) {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1) 页面导航：网络优先（3.5 秒超时）→ 回退缓存
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await Promise.race([
          fetch(req),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500)),
        ]);
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE);
          try { cache.put('./index.html', fresh.clone()); } catch (_) {}
          return fresh;
        }
        throw new Error('bad status');
      } catch (_) {
        const cache = await caches.open(CACHE);
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  // 2) 带哈希的静态资源：缓存优先
  if (url.pathname.includes('/assets/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch (_) {
        return Response.error();
      }
    })());
    return;
  }

  // 3) 其他同源资源：缓存优先 → 网络
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (_) {
      return Response.error();
    }
  })());
});