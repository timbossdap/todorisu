// ============================================================
// DATA & TASK OPERATIONS (local-first)
// ============================================================
// Tasks are rendered from a per-user localStorage cache before Supabase is
// contacted. Inserts, edits, completions and deletes go through a small
// outbox so an offline reload never loses work.
const TASKS_CACHE_PREFIX = "tasks_cache_v1:";
const PENDING_INSERTS_PREFIX = "tasks_pending_inserts:";
const PENDING_UPDATES_PREFIX = "tasks_pending_updates:";
const PENDING_DELETES_PREFIX = "tasks_pending_deletes:";
const LEGACY_PENDING_TASKS_KEY = "tasks_pending_inserts";
// The first Supabase request after opening the Android app can be slow while
// the WebView resolves DNS/TLS or supabase-js refreshes the session. One
// bounded retry avoids showing a false "timed out" error on a cold start.
const TASK_FETCH_TIMEOUT_MS = 15000;
const TASK_FETCH_ATTEMPTS = 2;
const TASK_FETCH_RETRY_DELAY_MS = 800;
const REQUEST_TIMEOUT_MS = 12000;
const WRITE_RETRY_DELAY_MS = 800;
const SYNC_RETRY_MIN_MS = 5000;
const SYNC_RETRY_MAX_MS = 60000;

let tasksLoadToken = 0;
let syncInFlight = null;
let syncRetryTimer = null;
let loadRetryTimer = null;
let loadInFlight = null;
let loadShowErrors = false;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function taskScope() {
  return currentUser && currentUser.id ? currentUser.id : "guest";
}

function scopedKey(prefix) {
  return prefix + taskScope();
}

function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (_) {
    return false;
  }
}

function storageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch (_) {}
}

function readJson(key, fallback) {
  const raw = storageGet(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function readArray(key) {
  const value = readJson(key, []);
  return Array.isArray(value) ? value : [];
}

function readObject(key) {
  const value = readJson(key, {});
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function getCachedTasks() {
  return readArray(scopedKey(TASKS_CACHE_PREFIX));
}

function cacheExists() {
  return storageGet(scopedKey(TASKS_CACHE_PREFIX)) !== null;
}

function persistTasks() {
  storageSet(scopedKey(TASKS_CACHE_PREFIX), JSON.stringify(tasks));
}

function getPendingTasks() {
  return readArray(scopedKey(PENDING_INSERTS_PREFIX));
}

function savePendingTasks(list) {
  storageSet(scopedKey(PENDING_INSERTS_PREFIX), JSON.stringify(list));
}

function addPendingTask(task) {
  const list = getPendingTasks().filter(t => t.id !== task.id);
  list.push(task);
  savePendingTasks(list);
}

function removePendingTask(id) {
  savePendingTasks(getPendingTasks().filter(t => t.id !== id));
}

function getPendingUpdates() {
  return readObject(scopedKey(PENDING_UPDATES_PREFIX));
}

function savePendingUpdates(map) {
  storageSet(scopedKey(PENDING_UPDATES_PREFIX), JSON.stringify(map));
}

function removePendingUpdate(id) {
  const updates = getPendingUpdates();
  if (!(id in updates)) return;
  delete updates[id];
  savePendingUpdates(updates);
}

function getPendingDeletes() {
  return readArray(scopedKey(PENDING_DELETES_PREFIX));
}

function savePendingDeletes(list) {
  storageSet(scopedKey(PENDING_DELETES_PREFIX), JSON.stringify(list));
}

function removePendingDelete(id) {
  savePendingDeletes(getPendingDeletes().filter(existing => existing !== id));
}

function hasPendingOps() {
  return getPendingTasks().length > 0
    || getPendingDeletes().length > 0
    || Object.keys(getPendingUpdates()).length > 0;
}

function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

function newTaskId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function updateSyncStatus(text, detail) {
  const el = document.getElementById("syncStatusText");
  if (!el) return;
  el.textContent = text;
  el.title = detail || "";
}

function showSyncToast(msg, tone = "error", options = {}) {
  let toast = document.getElementById("syncErrorToast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "syncErrorToast";
    toast.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:9999;background:#dc4c3e;color:#fff;padding:10px 16px;border-radius:8px;font-size:13px;box-shadow:0 4px 16px rgba(0,0,0,0.35);max-width:340px;";
    document.body.appendChild(toast);
  }
  const canRetry = !!options.retry;
  if (canRetry && !/tap to retry/i.test(msg)) msg += " — tap to retry";
  const colors = { error: "#dc4c3e", warning: "#b7791f", success: "#2f855a" };
  toast.style.background = colors[tone] || colors.error;
  toast.style.cursor = canRetry ? "pointer" : "default";
  toast.onclick = canRetry
    ? () => {
        toast.style.display = "none";
        if (options.retrySync) syncPendingTasks();
        else loadTasks();
      }
    : null;
  if (toast.textContent !== msg) toast.textContent = msg;
  toast.style.display = "block";
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => {
    toast.style.display = "none";
  }, tone === "warning" ? 4000 : 6000);
}

function migrateLegacyPendingTasks() {
  if (!currentUser) return;
  const legacy = readArray(LEGACY_PENDING_TASKS_KEY);
  if (!legacy.length) return;
  const merged = new Map(getPendingTasks().map(task => [task.id, task]));
  legacy.forEach(task => {
    if (task && task.id) merged.set(task.id, task);
  });
  savePendingTasks([...merged.values()]);
  storageRemove(LEGACY_PENDING_TASKS_KEY);
}

function migrateGuestPendingTasks() {
  if (!currentUser) return;
  const guestKey = PENDING_INSERTS_PREFIX + "guest";
  const guest = readArray(guestKey);
  if (!guest.length) return;
  const merged = new Map(getPendingTasks().map(task => [task.id, task]));
  guest.forEach(task => {
    if (task && task.id) merged.set(task.id, task);
  });
  savePendingTasks([...merged.values()]);
  storageRemove(guestKey);
}

async function ensureCurrentUser() {
  if (currentUser) return currentUser;
  try {
    // A deadlocked auth lock makes getSession() hang forever; give up after
    // 8s and let the caller carry on with cached state instead.
    const { data } = await withTimeout(sb.auth.getSession(), 8000, "Session check timed out");
    if (data?.session?.user) currentUser = data.session.user;
  } catch (_) {}
  if (currentUser) {
    migrateLegacyPendingTasks();
    migrateGuestPendingTasks();
  }
  return currentUser;
}

function queueTaskUpdate(task, patch) {
  if (!task || !task.id || !patch) return;
  if (getPendingDeletes().includes(task.id)) return;

  // A task that has not reached the server yet is edited in the insert queue.
  if (getPendingTasks().some(pending => pending.id === task.id)) {
    const list = getPendingTasks().map(pending =>
      pending.id === task.id ? { ...pending, ...patch } : pending
    );
    savePendingTasks(list);
    return;
  }

  const updates = getPendingUpdates();
  updates[task.id] = { ...(updates[task.id] || {}), ...patch };
  savePendingUpdates(updates);
}

function queueTaskDelete(id) {
  removePendingTask(id);
  removePendingUpdate(id);
  if (!isUuid(id)) return;
  const deletes = new Set(getPendingDeletes());
  deletes.add(id);
  savePendingDeletes([...deletes]);
}

// Server data + everything still waiting in the local outbox. Pending deletes
// win, pending updates are applied on top, and pending inserts are appended.
const MUTABLE_TASK_FIELDS = [
  "title", "notes", "project", "priority", "due_at", "has_time", "tags",
  "recurrence_rule", "completed", "completed_at", "reminder_minutes_before", "reminder_at",
];

function mutableTaskPatch(task) {
  const patch = {};
  for (const key of MUTABLE_TASK_FIELDS) {
    if (task && Object.prototype.hasOwnProperty.call(task, key)) patch[key] = task[key];
  }
  return patch;
}

function sameMutableTask(a, b) {
  return JSON.stringify(mutableTaskPatch(a)) === JSON.stringify(mutableTaskPatch(b));
}

function applyPendingOps(serverTasks) {
  const deletes = new Set(getPendingDeletes());
  const updates = getPendingUpdates();
  const merged = new Map();

  (serverTasks || []).forEach(task => {
    if (!task || !task.id || deletes.has(task.id)) return;
    merged.set(task.id, { ...task, ...(updates[task.id] || {}) });
  });

  getPendingTasks().forEach(task => {
    if (!task || !task.id || deletes.has(task.id) || merged.has(task.id)) return;
    merged.set(task.id, { ...task, ...(updates[task.id] || {}) });
  });

  return [...merged.values()];
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || "Request timed out")), ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

// A timed-out Supabase request keeps running unless it is aborted. Every
// retry (load, background refresh, outbox flush) used to stack another
// stalled request on the same connection; after a few of those, normal
// writes queued behind them and timed out too.
function runQuery(query, ms = REQUEST_TIMEOUT_MS) {
  if (typeof AbortController !== "function" || !query || typeof query.abortSignal !== "function") {
    return withTimeout(query, ms, "Supabase request timed out");
  }
  const controller = new AbortController();
  return withTimeout(
    query.abortSignal(controller.signal),
    ms,
    "Supabase request timed out"
  ).catch((error) => {
    try { controller.abort(); } catch (_) {}
    throw error;
  });
}

function isNetworkError(error) {
  const message = `${(error && error.message) || error || ""}`;
  return /network|failed to fetch|fetch failed|load failed|timed out|timeout|abort|offline|err_internet/i.test(message);
}

function isTimeoutError(error) {
  const message = `${(error && error.message) || error || ""}`;
  return /timed out|timeout|abort/i.test(message);
}

function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

// An expired access token shows up as a failed query, not as a special
// exception. Recognise it so the client can refresh silently instead of
// calling itself offline.
function isAuthError(error) {
  const message = `${(error && error.message) || ""}`;
  const code = `${(error && error.code) || ""}`;
  const status = error && (error.status || error.statusCode);
  return status === 401
    || code === "PGRST301"
    || /jwt|access token|refresh token|not authenticated|invalid api key|session (?:expired|missing)/i.test(message);
}

function syncErrorMessage(error) {
  const message = `${(error && error.message) || error || ""}`.trim();
  return message || "unknown error";
}

let syncRetryAttempts = 0;
let lastSyncFailureToast = { message: "", at: 0 };

// 5s, 10s, 20s, 40s, then every 60s. A failing outbox should not hammer the
// network (or repeat the same toast) while the connection is bad.
function nextSyncRetryDelay() {
  syncRetryAttempts = Math.min(syncRetryAttempts + 1, 5);
  return Math.min(SYNC_RETRY_MIN_MS * 2 ** (syncRetryAttempts - 1), SYNC_RETRY_MAX_MS);
}

function resetSyncRetry() {
  syncRetryAttempts = 0;
}

function showSyncFailureToast(message, tone) {
  const now = Date.now();
  if (message === lastSyncFailureToast.message && now - lastSyncFailureToast.at < 20000) return;
  lastSyncFailureToast = { message, at: now };
  showSyncToast(message, tone, { retry: true, retrySync: true });
}

function syncFailure(error) {
  const message = syncErrorMessage(error);
  if (isOffline()) {
    updateSyncStatus("Offline", message);
    showSyncFailureToast("Offline — changes saved locally", "warning");
  } else if (isAuthError(error)) {
    updateSyncStatus("Sign in again", message);
    showSyncFailureToast("Session expired — sign in again to sync", "error");
  } else if (isNetworkError(error)) {
    updateSyncStatus("Sync failed", message);
    const detail = message.length > 60 ? message.slice(0, 57) + "…" : message;
    showSyncFailureToast(
      isTimeoutError(error)
        ? "Cloud sync timed out — changes saved locally"
        : "Cloud sync failed: " + detail + " — changes saved locally",
      "warning"
    );
  } else {
    updateSyncStatus("Sync failed", message);
    showSyncFailureToast("Cloud sync failed: " + message, "error");
  }
}

async function findTaskById(id) {
  return runQuery(
    sb.from("tasks").select("*").eq("id", id).limit(1)
  );
}

/**
 * PostgREST reports an unknown column on older schemas. Strip only the
 * column that is actually missing and retry instead of throwing the whole
 * optional patch away (which used to silently drop tags, recurrence and
 * reminder fields on databases created before those migrations).
 */
function missingColumnName(error) {
  const message = `${(error && error.message) || ""}`;
  const match = message.match(/Could not find the '([^']+)' column/i)
    || message.match(/column "?([A-Za-z0-9_]+)"? does not exist/i);
  return match ? match[1] : null;
}

async function insertToSupabase(payload) {
  const attemptPayload = { ...payload };

  for (let attempt = 0; attempt < 8; attempt++) {
    const { data, error } = await runQuery(sb.from("tasks").insert(attemptPayload).select());
    if (!error) return { data, error: null };

    if (error.code === "23505" && payload.id) {
      const existing = await findTaskById(payload.id);
      if (!existing.error && existing.data && existing.data[0]) {
        return { data: existing.data, error: null };
      }
    }

    const column = missingColumnName(error);
    if (!column || !(column in attemptPayload)) return { data, error };
    delete attemptPayload[column];
  }

  return { data: null, error: new Error("Could not save task: database schema mismatch") };
}

async function updateToSupabase(id, patch) {
  const attemptPatch = { ...patch };

  for (let attempt = 0; attempt < 8; attempt++) {
    if (!Object.keys(attemptPatch).length) return { error: null };
    const { error } = await runQuery(sb.from("tasks").update(attemptPatch).eq("id", id));
    if (!error) return { error: null };

    const column = missingColumnName(error);
    if (!column || !(column in attemptPatch)) return { error };
    delete attemptPatch[column];
  }

  return { error: new Error("Could not update task: database schema mismatch") };
}

async function deleteFromSupabase(id) {
  return runQuery(sb.from("tasks").delete().eq("id", id));
}

function scheduleLoadRetry() {
  if (loadRetryTimer || !currentUser) return;
  loadRetryTimer = setTimeout(() => {
    loadRetryTimer = null;
    if (currentUser) loadTasks({ showErrors: false });
  }, 30000);
}

async function refreshAuthSession() {
  try {
    const { error } = await runQuery(sb.auth.refreshSession(), 8000);
    return !error;
  } catch (_) {
    return false;
  }
}

async function callWrite(operation) {
  try {
    return await operation();
  } catch (error) {
    return { error };
  }
}

/**
 * postgrest-js retries GET/HEAD after a network hiccup but never writes, so
 * one dropped POST surfaced a toast even when the next attempt a second
 * later would have worked. Writes here are idempotent (stable UUIDs and
 * 23505 handling), so retry one network failure and refresh an expired
 * session once before reporting anything.
 */
async function runWrite(operation) {
  let refreshed = false;
  let result = await callWrite(operation);

  for (let attempt = 0; attempt < 2; attempt++) {
    if (!result || !result.error) return result;
    const error = result.error;

    if (isAuthError(error) && !refreshed) {
      refreshed = true;
      if (!(await refreshAuthSession())) return result;
    } else if (isNetworkError(error) && !isAuthError(error) && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, WRITE_RETRY_DELAY_MS));
    } else {
      return result;
    }
    result = await callWrite(operation);
  }
  return result;
}

async function fetchAllTasks() {
  let lastError = null;
  let refreshedAuth = false;
  for (let attempt = 1; attempt <= TASK_FETCH_ATTEMPTS; attempt++) {
    try {
      const { data, error } = await runQuery(
        sb.from("tasks").select("*").order("created_at", { ascending: true }),
        TASK_FETCH_TIMEOUT_MS
      );
      if (error) throw error;
      return data || [];
    } catch (error) {
      lastError = error;
      // A long-idle tab can hold an access token that the server no longer
      // accepts. Refresh once and retry before reporting a sync failure.
      if (!refreshedAuth && isAuthError(error)) {
        refreshedAuth = true;
        if (await refreshAuthSession()) continue;
      }
      if (attempt < TASK_FETCH_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, TASK_FETCH_RETRY_DELAY_MS));
      }
    }
  }
  throw lastError || new Error("Supabase request timed out");
}

// One load at a time. The 60s background refresh, the 30s retry and a manual
// sync used to run concurrently on a slow connection, so each new request
// made the previous one time out and the app kept flapping to "Offline".
function loadTasks(options = {}) {
  if (options.showErrors !== false) loadShowErrors = true;
  if (loadInFlight) return loadInFlight;
  loadShowErrors = options.showErrors !== false;
  loadInFlight = loadTasksFromServer().finally(() => {
    loadInFlight = null;
    loadShowErrors = false;
  });
  return loadInFlight;
}

async function loadTasksFromServer() {
  if (loadRetryTimer) {
    clearTimeout(loadRetryTimer);
    loadRetryTimer = null;
  }
  if (currentUser) {
    migrateLegacyPendingTasks();
    migrateGuestPendingTasks();
  }

  // Paint the last known state immediately, before touching the network.
  const cached = getCachedTasks();
  if (cached.length || getPendingTasks().length) {
    tasks = applyPendingOps(cached);
    render();
    if (typeof scheduleAllWebNotifications === "function") scheduleAllWebNotifications();
  }

  const token = ++tasksLoadToken;
  updateSyncStatus("Syncing...");
  try {
    const data = await fetchAllTasks();
    if (token !== tasksLoadToken) return;

    const nextTasks = applyPendingOps(data);
    const remoteChanged = JSON.stringify(nextTasks) !== JSON.stringify(tasks);
    tasks = nextTasks;
    persistTasks();
    render();
    if (remoteChanged) requestNativeSync();
    updateSyncStatus("Just now");
    if (loadRetryTimer) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = null;
    }
    if (typeof scheduleAllWebNotifications === "function") scheduleAllWebNotifications();
    if (hasPendingOps()) await syncPendingTasks();
  } catch (error) {
    if (token !== tasksLoadToken) return;
    if (!tasks.length) {
      tasks = applyPendingOps([]);
      render();
    }
    const message = syncErrorMessage(error);
    if (isOffline()) {
      updateSyncStatus("Offline", message);
    } else if (isAuthError(error)) {
      updateSyncStatus("Sign in again", message);
    } else {
      // The browser is online but the request failed (server error, timeout,
      // blocked request). Calling that "Offline" is what made the web app
      // look like it kept losing its connection.
      updateSyncStatus("Sync failed", message);
    }
    console.warn("Task sync failed; using local cache:", message);
    scheduleLoadRetry();
    if (loadShowErrors) {
      const hadLocal = cacheExists() || hasPendingOps();
      if (isOffline()) {
        showSyncToast(
          hadLocal
            ? "Offline — showing saved tasks"
            : "Offline — connect to load your tasks",
          "warning"
        );
      } else if (isAuthError(error)) {
        showSyncToast("Session expired — sign in again to sync", "error");
      } else {
        showSyncToast(
          (hadLocal ? "Sync failed — showing saved tasks: " : "Could not load tasks: ") + message,
          hadLocal ? "warning" : "error",
          { retry: true }
        );
      }
    }
  }
}

async function syncPass() {
  let changed = false;

  for (const id of [...getPendingDeletes()]) {
    const { error } = await runWrite(() => deleteFromSupabase(id));
    if (error) {
      syncFailure(error);
      return { changed, continue: false };
    }
    removePendingDelete(id);
    tasks = tasks.filter(task => task.id !== id);
    changed = true;
  }

  for (const pending of getPendingTasks()) {
    if (!getPendingTasks().some(task => task.id === pending.id)) continue;

    const payload = { ...pending, user_id: currentUser.id };
    delete payload.created_at;
    if (!isUuid(payload.id)) delete payload.id;

    const result = await runWrite(() => insertToSupabase(payload));

    if (result.error) {
      syncFailure(result.error);
      return { changed, continue: false };
    }
    if (!result.data || !result.data[0]) {
      showSyncToast("Supabase did not save the task; it will retry", "error");
      return { changed, continue: false };
    }

    const latestPending = getPendingTasks().find(task => task.id === pending.id);
    const deleted = getPendingDeletes().includes(pending.id);
    removePendingTask(pending.id);
    changed = true;

    // The user may have edited or deleted this task while the insert was in
    // flight. Never resurrect it or discard the newer local fields.
    if (deleted || !latestPending) {
      const serverId = result.data[0] && result.data[0].id;
      if (serverId) {
        const deletes = new Set(getPendingDeletes());
        deletes.add(serverId);
        savePendingDeletes([...deletes]);
      }
      continue;
    }

    let serverRow = result.data[0];
    if (!sameMutableTask(latestPending, pending)) {
      serverRow = { ...serverRow, ...mutableTaskPatch(latestPending) };
      queueTaskUpdate(serverRow, mutableTaskPatch(latestPending));
    }

    const index = tasks.findIndex(task => task.id === pending.id);
    if (index !== -1) tasks[index] = serverRow;
    else tasks.push(serverRow);
  }

  const updates = getPendingUpdates();
  for (const id of Object.keys(updates)) {
    if (getPendingTasks().some(task => task.id === id)) {
      removePendingUpdate(id);
      changed = true;
      continue;
    }

    const { error } = await runWrite(() => updateToSupabase(id, updates[id]));
    if (error) {
      syncFailure(error);
      return { changed, continue: false };
    }
    // Keep a patch that arrived while this update was in flight; the next
    // pass will send the newer version.
    const latestUpdate = getPendingUpdates()[id];
    if (!latestUpdate || JSON.stringify(latestUpdate) === JSON.stringify(updates[id])) {
      removePendingUpdate(id);
    }
    changed = true;
  }

  return { changed, continue: true };
}

function scheduleSyncRetry() {
  if (syncRetryTimer || !currentUser) return;
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    if (currentUser && hasPendingOps()) syncPendingTasks();
  }, nextSyncRetryDelay());
}

function syncPendingTasks() {
  if (!currentUser || !hasPendingOps()) return Promise.resolve();
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    let changed = false;
    for (let pass = 0; pass < 3; pass++) {
      const result = await syncPass();
      changed = changed || result.changed;
      if (!result.continue || !result.changed || !hasPendingOps()) break;
    }

    if (changed) {
      persistTasks();
      render();
      requestNativeSync();
    }

    if (hasPendingOps()) {
      scheduleSyncRetry();
    } else {
      resetSyncRetry();
      updateSyncStatus("Just now");
      if (syncRetryTimer) {
        clearTimeout(syncRetryTimer);
        syncRetryTimer = null;
      }
    }
  })().catch((error) => {
    console.warn("Pending task sync failed:", (error && error.message) || error);
    scheduleSyncRetry();
  }).finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}

async function addTask({ title, project, due_at, has_time, priority, recurrence_rule, tags: taskTags }) {
  await ensureCurrentUser();

  const tempTask = {
    id: newTaskId(),
    title,
    project: project || "Inbox",
    due_at: due_at || null,
    has_time: !!has_time,
    priority: priority || 4,
    recurrence_rule: recurrence_rule || null,
    tags: taskTags || [],
    completed: false,
    reminder_minutes_before: due_at && typeof defaultReminderMinutes === "function"
      ? defaultReminderMinutes()
      : null,
    reminder_at: null,
    created_at: new Date().toISOString(),
  };

  tasks.push(tempTask);
  addPendingTask(tempTask);
  persistTasks();
  render();
  if (typeof scheduleWebNotification === "function") scheduleWebNotification(tempTask);
  requestNativeSync();

  if (!currentUser) {
    showSyncToast("Sign in to sync this task", "warning");
    return;
  }
  await syncPendingTasks();
}

async function toggleTask(id) {
  const t = tasks.find(task => task.id === id);
  if (!t) return;

  // If completing a recurring task, record a completed occurrence for Reporting,
  // then advance the recurring series to its next occurrence.
  if (!t.completed && t.recurrence_rule) {
    const fromIso = t.due_at || new Date().toISOString();
    const next = nextOccurrence(t.recurrence_rule, fromIso);
    const now = new Date().toISOString();

    const completionInstance = {
      id: newTaskId(),
      user_id: currentUser ? currentUser.id : null,
      title: t.title,
      notes: t.notes || "",
      project: t.project || "Inbox",
      priority: t.priority || 4,
      has_time: !!t.has_time,
      due_at: t.due_at || now,
      tags: t.tags || [],
      recurrence_rule: null,
      completed: true,
      completed_at: now,
      created_at: now,
    };

    t.due_at = next.toISOString();
    tasks.push(completionInstance);
    addPendingTask(completionInstance);
    queueTaskUpdate(t, { due_at: t.due_at });
    persistTasks();
    if (typeof scheduleWebNotification === "function") scheduleWebNotification(t);
    render();
    requestNativeSync();

    await ensureCurrentUser();
    if (currentUser) await syncPendingTasks();
    return;
  }

  t.completed = !t.completed;
  t.completed_at = t.completed ? new Date().toISOString() : null;
  queueTaskUpdate(t, { completed: t.completed, completed_at: t.completed_at });
  persistTasks();
  if (typeof scheduleWebNotification === "function") scheduleWebNotification(t);
  render();
  requestNativeSync();

  await ensureCurrentUser();
  if (currentUser) await syncPendingTasks();
}

async function deleteTask(id) {
  if (typeof cancelWebNotification === "function") cancelWebNotification(id);
  queueTaskDelete(id);
  tasks = tasks.filter(task => task.id !== id);
  persistTasks();
  render();
  requestNativeSync();

  await ensureCurrentUser();
  if (currentUser) await syncPendingTasks();
}

// Delete only the current occurrence of a repeating task (advances to next occurrence)
async function deleteTaskOccurrence(id) {
  const t = tasks.find(task => task.id === id);
  if (!t) return;
  if (t.recurrence_rule) {
    const fromIso = t.due_at || new Date().toISOString();
    const next = nextOccurrence(t.recurrence_rule, fromIso);
    t.due_at = next.toISOString();
    queueTaskUpdate(t, { due_at: t.due_at });
    persistTasks();
    if (typeof scheduleWebNotification === "function") scheduleWebNotification(t);
    render();
    await ensureCurrentUser();
    if (currentUser) await syncPendingTasks();
  } else {
    await deleteTask(id);
  }
}

// Delete the entire repeating series permanently
async function deleteTaskSeries(id) {
  await deleteTask(id);
}

function nextOccurrence(rule, fromIso) {
  const d = new Date(fromIso);
  if (rule === "daily") { d.setDate(d.getDate() + 1); return d; }
  if (rule === "weekday") {
    do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
    return d;
  }
  if (rule === "weekly") { d.setDate(d.getDate() + 7); return d; }
  if (rule === "biweekly") { d.setDate(d.getDate() + 14); return d; }
  if (rule === "monthly") { d.setMonth(d.getMonth() + 1); return d; }
  if (rule === "bimonthly") { d.setMonth(d.getMonth() + 2); return d; }
  if (rule === "yearly") { d.setFullYear(d.getFullYear() + 1); return d; }
  let m = /^every:(\d+):days$/.exec(rule || "");
  if (m) { d.setDate(d.getDate() + parseInt(m[1], 10)); return d; }
  m = /^every:(\d+):weeks$/.exec(rule || "");
  if (m) { d.setDate(d.getDate() + parseInt(m[1], 10) * 7); return d; }
  m = /^every:(\d+):months$/.exec(rule || "");
  if (m) { d.setMonth(d.getMonth() + parseInt(m[1], 10)); return d; }
  m = /^every:(\d+):years$/.exec(rule || "");
  if (m) { d.setFullYear(d.getFullYear() + parseInt(m[1], 10)); return d; }
  return d;
}

const RECUR_LABEL = {
  daily: "Daily",
  weekday: "Weekdays",
  weekly: "Weekly",
  biweekly: "Biweekly",
  monthly: "Monthly",
  bimonthly: "Every 2 months",
  yearly: "Yearly",
};

function getRecurLabel(rule) {
  if (!rule) return "";
  if (RECUR_LABEL[rule]) return RECUR_LABEL[rule];
  let m = /^every:(\d+):days$/.exec(rule);
  if (m) return `Every ${m[1]} days`;
  m = /^every:(\d+):weeks$/.exec(rule);
  if (m) return `Every ${m[1]} weeks`;
  m = /^every:(\d+):months$/.exec(rule);
  if (m) return `Every ${m[1]} months`;
  m = /^every:(\d+):years$/.exec(rule);
  if (m) return `Every ${m[1]} years`;
  return "Repeats";
}

function toLocalDatetimeString(date, hasTime) {
  if (!date) return "";
  const pad = (n) => String(n).padStart(2, "0");
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = hasTime ? pad(date.getHours()) : "09";
  const mm = hasTime ? pad(date.getMinutes()) : "00";
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

// Keep other clients in view. Without this, a task added on desktop would
// stay invisible in an already-open Android WebView until the app restarts.
if (typeof window !== "undefined") {
  let lastForegroundRefresh = 0;
  let foregroundRefreshInFlight = false;

  const refreshFromServer = () => {
    if (!currentUser) return;
    if (typeof document !== "undefined" && document.visibilityState && document.visibilityState !== "visible") return;
    const now = Date.now();
    if (foregroundRefreshInFlight || now - lastForegroundRefresh < 10000) return;
    foregroundRefreshInFlight = true;
    lastForegroundRefresh = now;
    loadTasks({ showErrors: false })
      .catch(() => {})
      .finally(() => { foregroundRefreshInFlight = false; });
  };

  // A reconnect used to be throttled by the 10s focus guard, so coming back
  // online could leave the app sitting on "Offline" until the next minute.
  window.addEventListener("online", () => {
    lastForegroundRefresh = 0;
    if (currentUser) refreshFromServer();
  });
  window.addEventListener("offline", () => updateSyncStatus("Offline"));
  window.addEventListener("focus", refreshFromServer);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshFromServer();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") refreshFromServer();
  }, 60000);
}
