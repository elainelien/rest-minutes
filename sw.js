/* 煦煦休息時間 — background end alert (best-effort).
 *
 * Why the earlier version missed alerts: both the page timers and a service-worker setTimeout are plain
 * JS timers. When Mason switches apps the page is frozen and the browser kills an idle worker within
 * ~30s, so nothing runs at endAt. The only things that can wake a closed page on the web are
 *   1. a notification scheduled with a TimestampTrigger (OS-level; only where the browser ships it),
 *   2. a server-sent push (needs a server — see the optional ntfy relay in app.js),
 *   3. keeping this worker alive with event.waitUntil (works for short rests on Chromium, capped ~5 min).
 * We use 1 when available, 3 as a fallback, and the page covers the foreground case.
 */
const SCHEDULE_DB = "xuxu-rest-sw";
const SCHEDULE_STORE = "schedule";
const SCHEDULE_KEY = "active";
const NOTIFY_TAG_PREFIX = "xuxu-rest-end-";
const SHELL_CACHE = "xuxu-rest-shell-v1";
const KEEPALIVE_MAX_MS = 270000;

let scheduleTimerId = null;
let activeSchedule = null;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SCHEDULE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SCHEDULE_STORE)) {
        db.createObjectStore(SCHEDULE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("idb open failed"));
  });
}

async function writeSchedule(payload) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SCHEDULE_STORE, "readwrite");
    tx.objectStore(SCHEDULE_STORE).put(payload, SCHEDULE_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("idb write failed"));
    };
  });
}

async function readSchedule() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SCHEDULE_STORE, "readonly");
    const req = tx.objectStore(SCHEDULE_STORE).get(SCHEDULE_KEY);
    req.onsuccess = () => {
      db.close();
      resolve(req.result || null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error("idb read failed"));
    };
  });
}

async function clearScheduleStore() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SCHEDULE_STORE, "readwrite");
    tx.objectStore(SCHEDULE_STORE).delete(SCHEDULE_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("idb clear failed"));
    };
  });
}

function clearLocalTimer() {
  if (scheduleTimerId != null) {
    clearTimeout(scheduleTimerId);
    scheduleTimerId = null;
  }
}

function notifyTag(sessionId) {
  return `${NOTIFY_TAG_PREFIX}${sessionId || "unknown"}`;
}

function endNotificationOptions(schedule, extra) {
  const body = schedule.body || "煦煦的休息時間結束了";
  return Object.assign(
    {
      body,
      lang: "zh-Hant",
      tag: notifyTag(schedule.sessionId),
      renotify: true,
      requireInteraction: true,
      silent: false,
      vibrate: [180, 80, 180, 80, 260],
      icon: "assets/icon-192.png",
      badge: "assets/icon-192.png",
      data: {
        sessionId: schedule.sessionId,
        url: "./",
      },
    },
    extra || {}
  );
}

async function showEndNotification(schedule) {
  if (!schedule || !schedule.sessionId) return false;
  const title = schedule.title || "休息時間到";
  try {
    const existing = await self.registration.getNotifications({ tag: notifyTag(schedule.sessionId) });
    if (existing.length > 0) return true;
    await self.registration.showNotification(title, endNotificationOptions(schedule));
    return true;
  } catch {
    return false;
  }
}

function supportsShowTrigger() {
  return (
    typeof self.TimestampTrigger === "function" &&
    typeof Notification !== "undefined" &&
    "showTrigger" in Notification.prototype
  );
}

async function scheduleTriggered(schedule) {
  if (!supportsShowTrigger()) return false;
  try {
    await closeNotificationsFor(schedule.sessionId);
    await self.registration.showNotification(
      schedule.title || "休息時間到",
      endNotificationOptions(schedule, {
        showTrigger: new self.TimestampTrigger(Number(schedule.endAt)),
      })
    );
    return true;
  } catch {
    return false;
  }
}

async function closeNotificationsFor(sessionId) {
  try {
    const opts = { tag: notifyTag(sessionId) };
    if (supportsShowTrigger()) opts.includeTriggered = true;
    const list = await self.registration.getNotifications(opts);
    list.forEach((n) => n.close());
  } catch {
    // ignore
  }
}

function holdWorkerOpen(endAt) {
  const wait = Math.min(KEEPALIVE_MAX_MS, Math.max(0, Number(endAt) - Date.now()) + 800);
  return new Promise((resolve) => setTimeout(resolve, wait));
}

function armTimeout(schedule) {
  clearLocalTimer();
  activeSchedule = schedule;
  if (!schedule || !schedule.endAt) return;
  const delay = Math.max(0, Number(schedule.endAt) - Date.now());
  // Browsers often clamp long timeouts; still best-effort for short rests.
  scheduleTimerId = setTimeout(async () => {
    scheduleTimerId = null;
    const current = activeSchedule;
    if (!current || current.sessionId !== schedule.sessionId) return;
    if (Date.now() + 500 < Number(current.endAt || 0)) {
      armTimeout(current);
      return;
    }
    await showEndNotification(current);
    activeSchedule = null;
    try {
      await clearScheduleStore();
    } catch {
      // ignore
    }
  }, delay);
}

async function applySchedule(schedule) {
  if (!schedule || !schedule.sessionId || !schedule.endAt) {
    clearLocalTimer();
    activeSchedule = null;
    try {
      await clearScheduleStore();
    } catch {
      // ignore
    }
    return { mode: "none" };
  }
  await writeSchedule(schedule);
  if (Date.now() >= Number(schedule.endAt)) {
    await showEndNotification(schedule);
    activeSchedule = null;
    clearLocalTimer();
    try {
      await clearScheduleStore();
    } catch {
      // ignore
    }
    return { mode: "fired" };
  }
  activeSchedule = schedule;
  if (await scheduleTriggered(schedule)) {
    clearLocalTimer();
    return { mode: "trigger" };
  }
  armTimeout(schedule);
  return { mode: "sw-timer" };
}

async function cancelSchedule(sessionId, keepShown) {
  const target = sessionId || (activeSchedule && activeSchedule.sessionId) || null;
  if (sessionId && activeSchedule && activeSchedule.sessionId !== sessionId) {
    return;
  }
  clearLocalTimer();
  activeSchedule = null;
  if (target && !keepShown) await closeNotificationsFor(target);
  try {
    await clearScheduleStore();
  } catch {
    // ignore
  }
}

async function restoreAndCheck() {
  try {
    const saved = await readSchedule();
    if (!saved) return;
    if (Date.now() >= Number(saved.endAt)) {
      await showEndNotification(saved);
      await clearScheduleStore();
      activeSchedule = null;
      return;
    }
    activeSchedule = saved;
    if (!supportsShowTrigger()) armTimeout(saved);
  } catch {
    // ignore
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL_CACHE);
        await cache.addAll(["./", "index.html", "styles.css", "app.js", "manifest.webmanifest", "assets/icon-192.png"]);
      } catch {
        // offline shell is optional
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error()))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== SHELL_CACHE && k.startsWith("xuxu-rest-shell-")).map((k) => caches.delete(k)));
      } catch {
        // ignore
      }
      await self.clients.claim();
      await restoreAndCheck();
    })()
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  const reply = (payload) => {
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage(payload);
    }
  };

  if (data.type === "schedule") {
    const schedule = {
      endAt: Number(data.endAt),
      sessionId: String(data.sessionId || ""),
      purpose: data.purpose || "",
      title: data.title || "休息時間到",
      body: data.body || "煦煦的休息時間結束了",
    };
    event.waitUntil(
      applySchedule(schedule)
        .then((result) => reply({ ok: true, mode: result.mode }))
        .catch(() => reply({ ok: false }))
    );
    // Chromium kills an idle worker after ~30s; an open waitUntil keeps the setTimeout alive (<= ~5 min).
    if (Date.now() < schedule.endAt && !supportsShowTrigger()) {
      event.waitUntil(holdWorkerOpen(schedule.endAt));
    }
    return;
  }

  if (data.type === "cancel") {
    event.waitUntil(
      cancelSchedule(data.sessionId ? String(data.sessionId) : null, Boolean(data.keepShown))
        .then(() => reply({ ok: true }))
        .catch(() => reply({ ok: false }))
    );
    return;
  }

  if (data.type === "notify-now") {
    event.waitUntil(
      showEndNotification({
        sessionId: String(data.sessionId || ""),
        title: data.title || "休息時間到",
        body: data.body || "煦煦的休息時間結束了",
        purpose: data.purpose || "",
      })
        .then(() => reply({ ok: true }))
        .catch(() => reply({ ok: false }))
    );
    return;
  }

  if (data.type === "ping") {
    reply({
      ok: true,
      hasSchedule: Boolean(activeSchedule),
      trigger: supportsShowTrigger(),
    });
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL("./", self.registration.scope).href;
  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of clientsList) {
        if ("focus" in client) {
          await client.focus();
          if ("navigate" in client) {
            try {
              await client.navigate(targetUrl);
            } catch {
              // ignore navigate failures
            }
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
