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
const LAST_SYNC_ERROR_KEY = "tasks_last_sync_error";
const LAST_SYNC_DIAGNOSIS_KEY = "tasks_last_sync_diagnosis";
// The first Supabase request after opening the Android app can be slow while
// the WebView resolves DNS/TLS or supabase-js refreshes the session. One
// bounded retry avoids showing a false "timed out" error on a cold start.
const TASK_FETCH_TIMEOUT_MS = 15000;
const TASK_FETCH_ATTEMPTS = 2;
const TASK_FETCH_RETRY_DELAY_MS = 800;
const REQUEST_TIMEOUT_MS = 12000;
// Writes are never aborted (see runQuery), so they get a longer beat before
// the client stops waiting for the reply.
const WRITE_TIMEOUT_MS = 20000;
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
// writes queued behind them and timed out too. Reads are therefore cancelled
// on timeout. Writes are not: aborting a POST that already reached PostgREST
// leaves the client unsure whether the row was saved, and Firefox reports the
// cancelled request as "NetworkError when attempting to fetch resource" even
// when the connection itself was fine.
function runQuery(query, ms = REQUEST_TIMEOUT_MS, options = {}) {
  const canAbort = options.abort !== false
    && typeof AbortController === "function"
    && query
    && typeof query.abortSignal === "function";
  if (!canAbort) {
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

// An answer from PostgREST is not a broken connection. A 500, a rejected
// policy or a missing column has its own message and that message is the only
// useful thing the user can act on; classifying it as a network failure made
// the toast say "no reply" for a request that got a reply.
function isNetworkError(error) {
  if (!error) return false;
  const status = error.status || error.statusCode;
  if (typeof status === "number" && status >= 400) return false;
  const code = `${error.code || ""}`;
  if (code && code !== "PGRST301") return false;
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

// Kept across reloads so Settings can explain the last failure after the
// toast is gone.
function recordSyncError(error, op) {
  try {
    localStorage.setItem(LAST_SYNC_ERROR_KEY, JSON.stringify({
      at: Date.now(),
      op: op || null,
      message: syncErrorMessage(error),
      code: error && error.code ? String(error.code) : null,
      status: (error && (error.status || error.statusCode)) || null,
      online: !isOffline(),
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    }));
  } catch (_) {}
}

function readLastSyncError() {
  const value = readJson(LAST_SYNC_ERROR_KEY, null);
  return value && typeof value === "object" ? value : null;
}

function clearSyncError() {
  storageRemove(LAST_SYNC_ERROR_KEY);
}

function pendingChangeCount() {
  return getPendingTasks().length
    + Object.keys(getPendingUpdates()).length
    + getPendingDeletes().length;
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

const SYNC_OP_LABEL = {
  insert: "saving a task",
  update: "updating a task",
  delete: "deleting a task",
};

function syncFailure(error, op) {
  recordSyncError(error, op);
  const message = syncErrorMessage(error);
  const doing = SYNC_OP_LABEL[op] || "syncing a change";
  if (isOffline()) {
    updateSyncStatus("Offline", message);
    showSyncFailureToast("Offline — changes saved locally", "warning");
  } else if (isAuthError(error)) {
    updateSyncStatus("Sign in again", message);
    showSyncFailureToast("Session expired — sign in again to sync", "error");
  } else if (isNetworkError(error)) {
    updateSyncStatus("Sync failed", message);
    const detail = message.length > 60 ? message.slice(0, 57) + "…" : message;
    const noReply = /networkerror|failed to fetch|fetch failed|load failed/i.test(message);
    showSyncFailureToast(
      isTimeoutError(error)
        ? `Cloud sync timed out while ${doing} — changes saved locally`
        : noReply
          ? "Cloud sync failed: no reply from Supabase — changes saved locally"
          : `Cloud sync failed while ${doing}: ${detail} — changes saved locally`,
      "warning"
    );
    // Probe live: a verdict cached up to five minutes ago cannot describe this
    // failure, and reusing it is how "dropped connection" kept appearing while
    // the phone was on a different network.
    refreshSyncDiagnosis({ live: true }).then((diagnosis) => {
      if (!diagnosis) return;
      updateSyncStatus("Sync failed", diagnosis.verdict);
      // Only a diagnosis that names a blocked hop may replace the real error.
      // When every probe answers, the failure itself is the best evidence, and
      // overwriting it with "Supabase dropped the request" hid the cause.
      if (diagnosis.blockedAt) showSyncFailureToast(diagnosis.toast, "warning");
    }).catch(() => {});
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

// PostgREST can commit a write whose reply never arrives (HTTP/3 retry, VPN,
// extension rewriting the response). Retrying then shows "Cloud sync failed"
// for a task that is already on the server, so ask what was actually stored
// before reporting a failure.
function isAmbiguousWriteError(error) {
  return !!error && isNetworkError(error) && !isAuthError(error);
}

async function readTaskRow(id) {
  if (!isUuid(id)) return { row: null, error: null };
  try {
    const { data, error } = await findTaskById(id);
    return { row: (data && data[0]) || null, error: error || null };
  } catch (error) {
    return { row: null, error };
  }
}

function patchMatchesRow(patch, row) {
  if (!row || !patch) return false;
  return MUTABLE_TASK_FIELDS.every(key => {
    if (!(key in patch)) return true;
    const left = patch[key] === undefined ? null : patch[key];
    const right = row[key] === undefined ? null : row[key];
    return JSON.stringify(left) === JSON.stringify(right);
  });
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
    const { data, error } = await runQuery(
      sb.from("tasks").insert(attemptPayload).select(),
      WRITE_TIMEOUT_MS,
      { abort: false }
    );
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
    const { error } = await runQuery(
      sb.from("tasks").update(attemptPatch).eq("id", id),
      WRITE_TIMEOUT_MS,
      { abort: false }
    );
    if (!error) return { error: null };

    const column = missingColumnName(error);
    if (!column || !(column in attemptPatch)) return { error };
    delete attemptPatch[column];
  }

  return { error: new Error("Could not update task: database schema mismatch") };
}

async function deleteFromSupabase(id) {
  return runQuery(
    sb.from("tasks").delete().eq("id", id),
    WRITE_TIMEOUT_MS,
    { abort: false }
  );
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
    let { error } = await runWrite(() => deleteFromSupabase(id));
    if (isAmbiguousWriteError(error)) {
      const check = await readTaskRow(id);
      if (!check.error && !check.row) error = null;
    }
    if (error) {
      syncFailure(error, "delete");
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

    let result = await runWrite(() => insertToSupabase(payload));

    if (isAmbiguousWriteError(result.error) && payload.id) {
      const check = await readTaskRow(payload.id);
      if (check.row) result = { data: [check.row], error: null };
    }

    if (result.error) {
      syncFailure(result.error, "insert");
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

    let { error } = await runWrite(() => updateToSupabase(id, updates[id]));
    if (isAmbiguousWriteError(error)) {
      const check = await readTaskRow(id);
      if (check.row && patchMatchesRow(updates[id], check.row)) error = null;
    }
    if (error) {
      syncFailure(error, "update");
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
      clearSyncError();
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

// ---------- Connection diagnostics ----------
// Read-only checks plus a PATCH that matches zero rows, so Settings can show
// exactly where the request path stops without touching real tasks.
const CONNECTION_PROBE_MS = 10000;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

function probeClock() {
  return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
}

async function probeEndpoint(label, url, init = {}) {
  const started = probeClock();
  let controller = null;
  let timer = null;
  if (typeof AbortController === "function") {
    controller = new AbortController();
    timer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, CONNECTION_PROBE_MS);
  }
  try {
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      ...init,
      signal: controller ? controller.signal : undefined,
    });
    const body = await response.text().catch(() => "");
    return {
      label,
      responded: true,
      status: response.status,
      type: response.type,
      serverDate: response.headers.get("date") || null,
      ms: Math.round(probeClock() - started),
      detail: body.replace(/\s+/g, " ").slice(0, 160),
    };
  } catch (error) {
    return {
      label,
      responded: false,
      status: 0,
      type: "error",
      ms: Math.round(probeClock() - started),
      detail: `${(error && error.name) || "Error"}: ${(error && error.message) || error}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// "No reply" has three very different causes: the device is offline, this
// network blocks Supabase by name, or something between the two filters the
// API path. A control request to an unrelated host separates them, so a
// failing phone gets an explanation instead of a generic network error.
const CONTROL_PROBE_URL = "https://www.gstatic.com/generate_204";
const CONTROL_PROBE_FALLBACK_URL = "https://cloudflare.com/cdn-cgi/trace";
const DIAGNOSIS_TTL_MS = 5 * 60 * 1000;
// A failure asks for a verdict that describes right now; only a probe younger
// than this may stand in for a fresh one, so retries cannot re-probe storm.
const DIAGNOSIS_LIVE_REUSE_MS = 15000;
const CLOCK_SKEW_LIMIT_MS = 5 * 60 * 1000;

async function probeInternet() {
  const control = await probeEndpoint(
    "1. Internet (control host)",
    CONTROL_PROBE_URL,
    { mode: "no-cors" }
  );
  if (control.responded) return control;
  return probeEndpoint(
    "1. Internet (control host)",
    CONTROL_PROBE_FALLBACK_URL,
    { mode: "no-cors" }
  );
}

// A wrong device clock breaks TLS to every secure host, which the browser
// reports the same way it reports a blocked connection.
function clockSkew(serverDate) {
  if (!serverDate) return null;
  const server = Date.parse(serverDate);
  if (!Number.isFinite(server)) return null;
  return Date.now() - server;
}

async function runNetworkDiagnosis() {
  const internet = await probeInternet();
  let health = null;
  let read = null;
  let write = null;
  if (internet.responded) {
    health = await probeEndpoint("Supabase host", `${SUPABASE_URL}/auth/v1/health`);
    if (health.responded) {
      read = await probeEndpoint(
        "Supabase read",
        `${SUPABASE_URL}/rest/v1/tasks?select=id&limit=1`,
        { headers: { apikey: SUPABASE_ANON_KEY } }
      );
    }
    // Reads and writes take different paths: a preflight cache, a proxy or an
    // HTTP/3 middlebox can pass GETs and drop PATCH/POST. Only a real write
    // tells the two apart, so probe one that matches zero rows.
    if (read && read.responded) {
      write = await probeEndpoint(
        "Supabase write",
        `${SUPABASE_URL}/rest/v1/tasks?id=eq.${ZERO_UUID}`,
        {
          method: "PATCH",
          headers: {
            apikey: SUPABASE_ANON_KEY,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify({ priority: 4 }),
        }
      );
    }
  }

  const skew = health ? clockSkew(health.serverDate) : null;
  const diagnosis = {
    at: Date.now(),
    internet: internet.responded,
    health: health ? health.responded : false,
    read: read ? read.responded : false,
    write: write ? write.responded : false,
    clockSkewMs: skew,
    blockedAt: null,
    verdict: "Supabase answers reads and writes right now, so the last failure was a dropped connection.",
    remedy: "Retry in a moment; the change sends as soon as the connection allows it.",
    toast: "Cloud sync failed — Supabase dropped the request; changes saved locally",
  };

  if (!internet.responded) {
    diagnosis.blockedAt = "device";
    diagnosis.verdict = "This device could not load any site at all — no internet, a broken VPN, or a wrong device clock.";
    diagnosis.remedy = "Check Wi-Fi/mobile data, turn off any VPN, then retry. If other apps work, set the phone's date and time to automatic.";
    diagnosis.toast = "Cloud sync failed: this phone can't reach the internet — changes saved locally";
  } else if (!health || !health.responded) {
    diagnosis.blockedAt = "host";
    diagnosis.verdict = "Other sites load, but this device cannot reach Supabase.";
    diagnosis.remedy = "Turn off VPNs, private DNS (AdGuard/NextDNS/Cloudflare) and content blockers, or switch between Wi-Fi and mobile data, then retry.";
    diagnosis.toast = "Cloud sync failed: this phone can't reach Supabase (VPN/DNS?) — changes saved locally";
  } else if (!read || !read.responded) {
    diagnosis.blockedAt = "api";
    diagnosis.verdict = "Supabase answers, but its task API does not — a proxy or request filter is intercepting it.";
    diagnosis.remedy = "Turn off VPN/proxy extensions and any data-saving proxy, then retry.";
    diagnosis.toast = "Cloud sync failed: the network is blocking Supabase's API — changes saved locally";
  } else if (write && !write.responded) {
    diagnosis.blockedAt = "write";
    diagnosis.verdict = "Reads reach Supabase, but writes never get a reply:" +
      ` the PATCH probe failed with ${write.detail}.`;
    diagnosis.remedy = "Turn off VPNs, data saving/Lite mode, ad blockers and any proxy, then retry." +
      " If it keeps failing, use Settings > Copy unsynced changes and sync from another device.";
    diagnosis.toast = "Cloud sync failed: this phone can read Supabase but not write to it — changes saved locally";
  }

  if (skew !== null && Math.abs(skew) > CLOCK_SKEW_LIMIT_MS) {
    const minutes = Math.round(Math.abs(skew) / 60000);
    diagnosis.clockOff = true;
    diagnosis.verdict += ` This device's clock is ${minutes} minute${minutes === 1 ? "" : "s"} off, which breaks secure requests to Supabase.`;
    diagnosis.remedy = "Set the phone's date and time to automatic, then retry. " + diagnosis.remedy;
  }

  return diagnosis;
}

let diagnosisInFlight = null;

function readLastDiagnosis() {
  const value = readJson(LAST_SYNC_DIAGNOSIS_KEY, null);
  return value && typeof value === "object" ? value : null;
}

function saveDiagnosis(diagnosis) {
  try {
    localStorage.setItem(LAST_SYNC_DIAGNOSIS_KEY, JSON.stringify(diagnosis));
  } catch (_) {}
}

function refreshSyncDiagnosis(options = {}) {
  const last = readLastDiagnosis();
  // A verdict cached before the write probe existed has no write result; do
  // not let it answer for this build and hide the failing hop again.
  const usable = !!last && typeof last.write === "boolean";
  const maxAge = options.live ? DIAGNOSIS_LIVE_REUSE_MS : DIAGNOSIS_TTL_MS;
  if (usable && Date.now() - last.at < maxAge) {
    return Promise.resolve(last);
  }
  if (diagnosisInFlight) return diagnosisInFlight;
  diagnosisInFlight = runNetworkDiagnosis()
    .then((diagnosis) => {
      saveDiagnosis(diagnosis);
      return diagnosis;
    })
    .catch(() => null)
    .finally(() => {
      diagnosisInFlight = null;
    });
  return diagnosisInFlight;
}

// Four stages: can this device load anything, can it reach Supabase at all,
// do reads complete the CORS round trip, and does a write get a reply.
// Firefox reports both a failed preflight and a blocked write as
// "NetworkError when attempting to fetch resource", so each stage is
// measured separately.
async function testSupabaseConnection() {
  const startedAt = Date.now();
  let session = null;
  try {
    const { data } = await withTimeout(sb.auth.getSession(), 5000, "Session check timed out");
    session = data && data.session ? data.session : null;
  } catch (_) {}

  const baseHeaders = { apikey: SUPABASE_ANON_KEY };
  const authHeaders = session && session.access_token
    ? { ...baseHeaders, Authorization: "Bearer " + session.access_token }
    : baseHeaders;

  const internet = await probeInternet();
  const health = await probeEndpoint(
    "2. Supabase host (DNS + TLS)",
    `${SUPABASE_URL}/auth/v1/health`
  );
  const read = await probeEndpoint(
    "3. Read tasks (CORS preflight + GET)",
    `${SUPABASE_URL}/rest/v1/tasks?select=id&limit=1`,
    { headers: authHeaders }
  );
  const write = await probeEndpoint(
    "4. Write access (CORS preflight + PATCH, matches 0 rows)",
    `${SUPABASE_URL}/rest/v1/tasks?id=eq.${ZERO_UUID}`,
    {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ priority: 4 }),
    }
  );

  let verdict;
  if (!internet.responded) {
    verdict = "This device cannot load any site right now — no internet, a VPN, or a wrong device clock. Fix that before blaming Supabase.";
  } else if (!health.responded) {
    verdict = "Other sites load, but Supabase does not: DNS, private DNS, a VPN/proxy, a content blocker or a firewall is blocking krhdqranidmepepyuxti.supabase.co on this device.";
  } else if (write.responded && (write.status === 401 || write.status === 403)) {
    verdict = "Supabase rejected the write credentials. Sign out and back in, then test again.";
  } else if (!read.responded) {
    verdict = "Supabase is reachable but reading tasks failed — the session may have expired, or a request filter is blocking the preflight.";
  } else if (!write.responded) {
    verdict = "Reads work but writes never get a reply. This is what produces the 'Cloud sync failed' toast — usually a VPN/proxy, HTTP/3, or an extension rewriting POST requests.";
  } else if (write.status >= 500) {
    verdict = "Supabase answered the write with a server error (" + write.status + ").";
  } else {
    verdict = "All three stages answered — writes reach Supabase from this browser, so any failure is intermittent.";
  }

  const skew = clockSkew(health.serverDate);
  if (skew !== null && Math.abs(skew) > CLOCK_SKEW_LIMIT_MS) {
    const minutes = Math.round(Math.abs(skew) / 60000);
    verdict += ` The device clock is ${minutes} minute${minutes === 1 ? "" : "s"} off, which alone can break secure requests.`;
  }

  return {
    at: startedAt,
    verdict,
    steps: [internet, health, read, write],
    clockSkewMs: skew,
    session: {
      signedIn: !!session,
      email: (currentUser && currentUser.email) || (session && session.user && session.user.email) || null,
      expiresAt: session && session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null,
    },
    pending: {
      inserts: getPendingTasks().length,
      updates: Object.keys(getPendingUpdates()).length,
      deletes: getPendingDeletes().length,
    },
    lastError: readLastSyncError(),
    online: typeof navigator === "undefined" ? null : navigator.onLine,
    serviceWorker: typeof navigator !== "undefined" && navigator.serviceWorker && navigator.serviceWorker.controller
      ? navigator.serviceWorker.controller.scriptURL
      : "none",
    browser: typeof navigator === "undefined" ? "" : navigator.userAgent,
    page: typeof window !== "undefined" && window.location ? window.location.href : "",
  };
}

function formatConnectionReport(report) {
  const lines = [];
  lines.push("Todorisu sync report — " + new Date(report.at).toLocaleString());
  lines.push("Verdict: " + report.verdict);
  lines.push("");
  report.steps.forEach(step => {
    const result = step.responded
      ? (step.status ? "HTTP " + step.status : "reachable")
      : "NO RESPONSE";
    lines.push(`${step.label}: ${result} (${step.ms} ms)`);
    if (step.detail) lines.push("   " + step.detail);
  });
  if (typeof report.clockSkewMs === "number") {
    lines.push("Device clock offset: " + Math.round(report.clockSkewMs / 1000) + " s");
  }
  lines.push("");
  lines.push("Signed in: " + (report.session.signedIn ? (report.session.email || "yes") : "no"));
  if (report.session.expiresAt) lines.push("Session expires: " + report.session.expiresAt);
  lines.push(`Pending: ${report.pending.inserts} insert(s), ${report.pending.updates} update(s), ${report.pending.deletes} delete(s)`);
  if (report.lastError) {
    const where = [
      report.lastError.op,
      report.lastError.status ? "HTTP " + report.lastError.status : null,
      report.lastError.code,
    ].filter(Boolean).join(", ");
    lines.push("Last failure: " + new Date(report.lastError.at).toLocaleString()
      + (where ? ` (${where})` : "") + " — " + report.lastError.message);
  }
  lines.push("Online: " + report.online);
  lines.push("Service worker: " + report.serviceWorker);
  lines.push("Browser: " + report.browser);
  if (report.page) lines.push("Page: " + report.page);
  const diagnosis = readLastDiagnosis();
  if (diagnosis && diagnosis.verdict) {
    lines.push("");
    lines.push("Last automatic diagnosis (" + new Date(diagnosis.at).toLocaleString() + "):");
    lines.push("  " + diagnosis.verdict);
    if (diagnosis.remedy) lines.push("  Fix: " + diagnosis.remedy);
  }
  return lines.join("\n");
}

// Writes are queued in localStorage; this hands the user a copy they can keep
// even if the browser profile is wiped.
function exportPendingChanges() {
  const payload = {
    exported_at: new Date().toISOString(),
    account: currentUser ? { id: currentUser.id, email: currentUser.email || null } : null,
    pending_inserts: getPendingTasks(),
    pending_updates: getPendingUpdates(),
    pending_deletes: getPendingDeletes(),
    last_error: readLastSyncError(),
    last_diagnosis: readLastDiagnosis(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `todorisu-unsynced-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return pendingChangeCount();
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
