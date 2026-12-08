// ============================================================
// WEB NOTIFICATIONS & REMINDERS
// ============================================================
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js?v=20", { updateViaCache: "none" })
    .then((reg) => reg.update().catch(() => {}))
    .catch(() => {});

  // sw.js calls skipWaiting(), so a new build takes control of a tab that is
  // already open. Without a reload that tab keeps running the scripts it
  // loaded, which is how a fixed build kept producing the old sync toast.
  // The first-ever install also fires controllerchange; only reload when the
  // page was already controlled, so a fresh visit never reloads itself.
  const hadController = !!navigator.serviceWorker.controller;
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloadingForUpdate) return;
    reloadingForUpdate = true;
    window.location.reload();
  });
}

const NOTIFICATIONS_ENABLED_KEY = "tasks_notifications_enabled";
const DEFAULT_REMINDER_KEY = "tasks_default_reminder";
const BYPASS_SILENT_KEY = "tasks_bypass_silent";
const activeNotificationTimers = new Map();

function isNativeAndroid() {
  return typeof window !== "undefined" && !!window.AndroidBridge;
}

function notificationsEnabled() {
  try {
    return localStorage.getItem(NOTIFICATIONS_ENABLED_KEY) !== "false";
  } catch (_) {
    return true;
  }
}

function setNotificationsEnabled(enabled) {
  try {
    localStorage.setItem(NOTIFICATIONS_ENABLED_KEY, enabled ? "true" : "false");
  } catch (_) {}

  if (isNativeAndroid() && typeof window.AndroidBridge.setNotificationsEnabled === "function") {
    try { window.AndroidBridge.setNotificationsEnabled(!!enabled); } catch (_) {}
  }

  if (!enabled) {
    activeNotificationTimers.forEach((timerId) => clearTimeout(timerId));
    activeNotificationTimers.clear();
  } else {
    scheduleAllWebNotifications();
  }
}

function defaultReminderMinutes() {
  let raw = null;
  try { raw = localStorage.getItem(DEFAULT_REMINDER_KEY); } catch (_) {}
  if (raw === null) return 0; // Existing behaviour: remind at the due time.
  const value = parseInt(raw, 10);
  return Number.isFinite(value) ? value : 0;
}

function setDefaultReminderMinutes(minutes) {
  const parsed = parseInt(minutes, 10);
  const value = Number.isFinite(parsed) ? parsed : 0;
  try { localStorage.setItem(DEFAULT_REMINDER_KEY, String(value)); } catch (_) {}
}

function bypassSilentEnabled() {
  try {
    return localStorage.getItem(BYPASS_SILENT_KEY) === "true";
  } catch (_) {
    return false;
  }
}

function setBypassSilentEnabled(enabled) {
  try {
    localStorage.setItem(BYPASS_SILENT_KEY, enabled ? "true" : "false");
  } catch (_) {}

  if (isNativeAndroid() && typeof window.AndroidBridge.setBypassSilent === "function") {
    try { window.AndroidBridge.setBypassSilent(!!enabled); } catch (_) {}
  }
}

// Opens Android's system alarm-sound picker. The result is stored natively
// and announced back through window.onNativeAlarmSoundChanged().
function pickAlarmSound() {
  if (!isNativeAndroid() || typeof window.AndroidBridge.pickAlarmSound !== "function") return false;
  try {
    window.AndroidBridge.pickAlarmSound();
    return true;
  } catch (_) {
    return false;
  }
}

function previewAlarmSound() {
  if (!isNativeAndroid() || typeof window.AndroidBridge.previewAlarmSound !== "function") return false;
  try {
    return window.AndroidBridge.previewAlarmSound() !== false;
  } catch (_) {
    return false;
  }
}

function getNativeNotificationStatus() {
  if (!isNativeAndroid() || typeof window.AndroidBridge.getNotificationStatus !== "function") return null;
  try {
    const raw = window.AndroidBridge.getNotificationStatus();
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function requestNativeSync() {
  if (!isNativeAndroid() || typeof window.AndroidBridge.requestSync !== "function") return;
  clearTimeout(requestNativeSync._timer);
  requestNativeSync._timer = setTimeout(() => {
    try { window.AndroidBridge.requestSync(); } catch (_) {}
  }, 750);
}

function cancelWebNotification(taskId) {
  if (activeNotificationTimers.has(taskId)) {
    clearTimeout(activeNotificationTimers.get(taskId));
    activeNotificationTimers.delete(taskId);
  }
}

function scheduleWebNotification(task) {
  if (!task || !task.id) return;
  cancelWebNotification(task.id);

  // Android uses native AlarmManager notifications through the companion
  // app. The WebView's JavaScript timers are suspended when the app is
  // backgrounded, so scheduling here would only duplicate/lose reminders.
  if (isNativeAndroid()) return;
  if (!notificationsEnabled()) return;
  if (task.completed) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;

  let targetTimeMs = null;
  let bodyText = "Due now";

  // Check custom reminder timestamp first
  if (task.reminder_at) {
    targetTimeMs = new Date(task.reminder_at).getTime();
    bodyText = "Reminder for this task";
  } else if (task.reminder_minutes_before !== null && task.reminder_minutes_before !== undefined && task.reminder_minutes_before !== -1 && task.reminder_minutes_before !== "none") {
    if (!task.due_at) return;
    const mins = parseInt(task.reminder_minutes_before, 10);
    if (!Number.isFinite(mins) || mins < 0) return;
    targetTimeMs = new Date(task.due_at).getTime() - (mins * 60 * 1000);
    if (mins === 0) {
      bodyText = "Due now";
    } else if (mins < 60) {
      bodyText = `Due in ${mins} minute${mins === 1 ? "" : "s"}`;
    } else if (mins < 1440) {
      const hrs = Math.floor(mins / 60);
      bodyText = `Due in ${hrs} hour${hrs === 1 ? "" : "s"}`;
    } else {
      const days = Math.floor(mins / 1440);
      bodyText = `Due in ${days} day${days === 1 ? "" : "s"}`;
    }
  } else if (task.due_at) {
    // Default notification at due date/time if set
    targetTimeMs = new Date(task.due_at).getTime();
    bodyText = "Due now";
  }

  if (!targetTimeMs || isNaN(targetTimeMs)) return;

  const ms = targetTimeMs - Date.now();
  // Only schedule if within next 7 days and in the future
  if (ms <= 0 || ms > 7 * 24 * 60 * 60 * 1000) return;

  const timerId = setTimeout(() => {
    try {
      const projLabel = task.project && task.project !== "Inbox" ? ` · #${task.project}` : "";
      const n = new Notification(task.title || "Mizusuite Task Reminder", {
        body: `${bodyText}${projLabel}`,
        tag: task.id,
      });
      n.onclick = () => {
        window.focus();
        if (typeof openTaskEdit === "function") {
          openTaskEdit(task.id);
        }
      };
    } catch (err) {
      console.warn("Notification dispatch failed:", err);
    }
    activeNotificationTimers.delete(task.id);
  }, ms);

  activeNotificationTimers.set(task.id, timerId);
}

function scheduleAllWebNotifications() {
  if (isNativeAndroid()) return;
  if (!notificationsEnabled()) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (!Array.isArray(tasks)) return;
  tasks.filter(t => !t.completed).forEach(scheduleWebNotification);
}

async function showTestNotification() {
  if (isNativeAndroid() && typeof window.AndroidBridge.testNotification === "function") {
    try {
      return window.AndroidBridge.testNotification() !== false;
    } catch (_) {}
  }

  if (typeof Notification === "undefined") return false;
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") return false;

  new Notification("Mizusuite reminders are working", {
    body: "This is what a task reminder will look like.",
    tag: "mizusuite-test",
  });
  return true;
}
