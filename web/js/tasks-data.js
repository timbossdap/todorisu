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
// A phone that cannot reach *.supabase.co at all (blocked host, VPN, filtered
// DNS) used to retry the full load every 30s forever, and the load plus the
// outbox each produced their own toast. Back off to five minutes and hold the
// outbox until a load actually succeeds.
const LOAD_RETRY_MIN_MS = 30000;
const LOAD_RETRY_MAX_MS = 300000;

let tasksLoadToken = 0;
let loadRetryAttempts = 0;
let supabaseUnreachable = false;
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
  if (typeof updateSyncChip === "function") updateSyncChip();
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
  if (el) {
    el.textContent = text;
    el.title = detail || "";
  }
  updateSyncChip();
}

/**
 * The one visible sign that the app is working offline: what is waiting, and
 * whether it is waiting because there is no connection. Every write below
 * lands in localStorage first, so this is the promise that nothing was lost.
 */
function updateSyncChip() {
  if (typeof document === "undefined" || !document.body) return;
  let chip = document.getElementById("syncChip");
  if (!chip) {
    chip = document.createElement("div");
    chip.id = "syncChip";
    chip.className = "sync-chip hidden";
    document.body.appendChild(chip);
  }
  if (!currentUser) {
    chip.classList.add("hidden");
    return;
  }
  const offline = isOffline();
  const pending = pendingChangeCount();
  if (!offline && !pending) {
    chip.classList.add("hidden");
    return;
  }
  const changes = pending === 1 ? "1 change" : pending + " changes";
  chip.classList.toggle("offline", offline);
  chip.classList.remove("hidden");
  chip.textContent = offline
    ? pending
      ? "Offline — " + changes + " saved here"
      : "Offline — showing your saved tasks"
    : "Saving " + changes + "…";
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
  }, tone === "warning" && !canRetry ? 4000 : 6000);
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
function recordSyncError(error, op, meta = {}) {
  try {
    localStorage.setItem(LAST_SYNC_ERROR_KEY, JSON.stringify({
      at: Date.now(),
      op: op || null,
      via: meta.via || null,
      payloadBytes: typeof meta.payloadBytes === "number" ? meta.payloadBytes : null,
      readBack: meta.readBack || null,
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
  // One failure is one toast. The load path and the outbox retry the same
  // unreachable host, and two stacked toasts for one dead connection made
  // every retry look like a second, different bug.
  if (now - lastSyncFailureToast.at < 20000) return;
  lastSyncFailureToast = { message, at: now };
  showSyncToast(message, tone, { retry: true, retrySync: true });
}

const SYNC_OP_LABEL = {
  insert: "saving a task",
  update: "updating a task",
  delete: "deleting a task",
};

function syncFailure(error, op, meta = {}) {
  recordSyncError(error, op, meta);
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
    if (noReply) supabaseUnreachable = true;
    showSyncFailureToast(
      isTimeoutError(error)
        ? `Cloud sync timed out while ${doing} — changes saved locally`
        : noReply
          ? "Can't reach Supabase — changes saved locally"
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
  const result = await runQuery(
    sb.from("tasks").select("*").eq("id", id).limit(1)
  );
  if (!result.error || !isNetworkError(result.error) || isTimeoutError(result.error)) {
    return result;
  }
  return directSupabaseRequest(
    "GET",
    `/rest/v1/tasks?select=*&id=eq.${encodeURIComponent(id)}&limit=1`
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

const missingTaskColumns = new Set();
let preferDirectWrites = false;

// PostgREST tells us which column does not exist, and the write loops strip
// it. Settings/Report can then explain why an optional field (for example a
// custom reminder) is not reaching the server.
function getMissingTaskColumns() {
  return [...missingTaskColumns];
}

async function getSyncAccessToken() {
  try {
    const { data } = await withTimeout(sb.auth.getSession(), 5000, "Session check timed out");
    if (data && data.session && data.session.access_token) {
      return data.session.access_token;
    }
  } catch (_) {}
  return null;
}

/**
 * Minimal REST call using raw fetch (no X-Client-Info, Content-Profile,
 * Accept-Profile, Prefer, credentials, or response representation).
 * Bypasses supabase-js header/wrapper interference when a middlebox or
 * browser extension drops SDK writes.
 */
async function directSupabaseRequest(method, pathWithQuery, body = undefined, extraHeaders = {}) {
  const token = await getSyncAccessToken();
  if (!token) {
    return {
      data: null,
      error: { status: 401, code: "PGRST301", message: "Session expired — sign in again" },
    };
  }
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: "Bearer " + token,
  };
  // Keep this fallback to the smallest header set. The SDK-only headers
  // (Content-Profile, X-Client-Info, Prefer) are exactly the difference
  // between a read that works and a write that gets no reply behind some
  // proxies, so never forward them here.
  for (const [key, value] of Object.entries(extraHeaders || {})) {
    const lower = key.toLowerCase();
    if (lower === "prefer" || lower === "content-profile"
      || lower === "x-client-info" || lower === "accept-profile") continue;
    headers[key] = value;
  }
  const init = {
    method,
    headers,
    cache: "no-store",
    credentials: "omit",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let controller = null;
  let ceilingTimer = null;
  if (typeof AbortController === "function") {
    controller = new AbortController();
    init.signal = controller.signal;
    ceilingTimer = setTimeout(() => {
      try { controller.abort(); } catch (_) {}
    }, SUPABASE_REQUEST_CEILING_MS);
  }
  try {
    const response = await withTimeout(
      fetch(`${SUPABASE_URL}${pathWithQuery}`, init),
      WRITE_TIMEOUT_MS,
      "Supabase request timed out"
    );
    const text = await response.text().catch(() => "");
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch (_) {}
    }
    if (!response.ok) {
      const errObj = parsed && typeof parsed === "object" ? parsed : {};
      return {
        data: null,
        error: {
          status: response.status,
          code: errObj.code || null,
          message: errObj.message || response.statusText || `HTTP ${response.status}`,
          details: errObj.details || null,
          hint: errObj.hint || null,
        },
      };
    }
    return { data: parsed, error: null };
  } catch (error) {
    // withTimeout rejects before the ceiling timer fires; abort the
    // underlying fetch so a silent socket cannot outlive the request.
    if (controller) {
      try { controller.abort(); } catch (_) {}
    }
    return { data: null, error };
  } finally {
    if (ceilingTimer) clearTimeout(ceilingTimer);
  }
}

function compactInsertPayload(payload) {
  const out = {};
  if (payload.id) out.id = payload.id;
  if (payload.user_id) out.user_id = payload.user_id;
  out.title = payload.title;
  if (payload.notes) out.notes = payload.notes;
  if (payload.project && payload.project !== "Inbox") out.project = payload.project;
  if (payload.priority !== undefined && payload.priority !== null && payload.priority !== 4) {
    out.priority = payload.priority;
  }
  if (payload.due_at) out.due_at = payload.due_at;
  if (payload.has_time) out.has_time = true;
  if (Array.isArray(payload.tags) && payload.tags.length > 0) out.tags = payload.tags;
  if (payload.recurrence_rule) out.recurrence_rule = payload.recurrence_rule;
  if (payload.completed) out.completed = true;
  if (payload.completed_at) out.completed_at = payload.completed_at;
  // DB default is 0, so null ("no reminder") must be sent explicitly.
  if (payload.reminder_minutes_before !== undefined && payload.reminder_minutes_before !== 0) {
    out.reminder_minutes_before = payload.reminder_minutes_before;
  }
  if (payload.reminder_at) out.reminder_at = payload.reminder_at;
  if (payload.position) out.position = payload.position;
  for (const col of missingTaskColumns) {
    delete out[col];
  }
  return out;
}

function compactUpdatePatch(patch) {
  const out = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (value !== undefined && !missingTaskColumns.has(key)) out[key] = value;
  }
  return out;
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

async function resolveDuplicateInsert(id) {
  if (!id) return null;
  const existing = await findTaskById(id);
  if (!existing.error && existing.data && existing.data[0]) {
    return existing.data;
  }
  return null;
}

async function trySplitInsert(originalPayload, attemptPayload) {
  if (!isUuid(attemptPayload.id) || !attemptPayload.user_id) return null;
  const fullJson = JSON.stringify(attemptPayload);
  if (fullJson.length <= 200) return null;

  const fullTitle = String(attemptPayload.title || "");
  const coreTitle = fullTitle.length > 80 ? fullTitle.slice(0, 80) : fullTitle;
  const corePayload = {
    id: attemptPayload.id,
    user_id: attemptPayload.user_id,
    title: coreTitle,
  };
  const remainingPatch = { ...attemptPayload };
  delete remainingPatch.id;
  delete remainingPatch.user_id;
  if (coreTitle === fullTitle) delete remainingPatch.title;
  if (!Object.keys(remainingPatch).length) return null;

  const step1 = await directSupabaseRequest(
    "POST",
    "/rest/v1/tasks",
    corePayload,
    { Prefer: "return=minimal" }
  );
  if (step1.error) {
    if (step1.error.code === "23505") {
      const existing = await resolveDuplicateInsert(attemptPayload.id);
      if (existing) {
        const step2 = await updateToSupabase(attemptPayload.id, remainingPatch);
        if (!step2.error) return { data: [{ ...originalPayload, ...attemptPayload }], error: null, via: "split-insert" };
        return {
          data: [{ ...originalPayload, ...corePayload }],
          error: null,
          via: "split-insert-partial",
          pendingPatch: remainingPatch,
          partialError: step2.error,
        };
      }
    }
    return { data: null, error: step1.error, via: "split-insert", payloadBytes: JSON.stringify(corePayload).length };
  }

  preferDirectWrites = true;
  const step2 = await updateToSupabase(attemptPayload.id, remainingPatch);
  if (!step2.error) {
    return { data: [{ ...originalPayload, ...attemptPayload }], error: null, via: "split-insert" };
  }
  return {
    data: [{ ...originalPayload, ...corePayload }],
    error: null,
    via: "split-insert-partial",
    pendingPatch: remainingPatch,
    partialError: step2.error,
  };
}

async function insertToSupabase(payload) {
  const attemptPayload = compactInsertPayload(payload);

  for (let attempt = 0; attempt < 8; attempt++) {
    const payloadBytes = JSON.stringify(attemptPayload).length;
    let via = "supabase-js";
    let result;

    if (!preferDirectWrites) {
      result = await runQuery(
        sb.from("tasks").insert(attemptPayload).select(),
        WRITE_TIMEOUT_MS,
        { abort: false }
      );
      if (!result.error) return { data: result.data, error: null, via };
      if (result.error.code === "23505") {
        const existing = await resolveDuplicateInsert(payload.id);
        if (existing) return { data: existing, error: null, via };
      }
      const column = missingColumnName(result.error);
      if (column && column in attemptPayload) {
        missingTaskColumns.add(column);
        delete attemptPayload[column];
        continue;
      }
      // A timeout is also "no reply", and the direct request below strips
      // the headers that can cause that drop. An insert that actually
      // committed is caught by the 23505 / read-back paths.
      if (!isNetworkError(result.error)) {
        return { data: result.data, error: result.error, via, payloadBytes };
      }
    }

    via = "direct-fetch";
    const direct = await directSupabaseRequest(
      "POST",
      "/rest/v1/tasks",
      attemptPayload,
      { Prefer: "return=minimal" }
    );
    if (!direct.error) {
      preferDirectWrites = true;
      return { data: [{ ...payload, ...attemptPayload }], error: null, via };
    }
    if (direct.error.code === "23505") {
      const existing = await resolveDuplicateInsert(payload.id);
      if (existing) return { data: existing, error: null, via };
    }
    const directCol = missingColumnName(direct.error);
    if (directCol && directCol in attemptPayload) {
      missingTaskColumns.add(directCol);
      delete attemptPayload[directCol];
      continue;
    }
    if (!isNetworkError(direct.error) || isTimeoutError(direct.error)) {
      return { data: null, error: direct.error, via, payloadBytes };
    }

    const split = await trySplitInsert(payload, attemptPayload);
    if (split) return split;
    return { data: null, error: direct.error, via, payloadBytes };
  }

  return { data: null, error: new Error("Could not save task: database schema mismatch") };
}

async function updateToSupabase(id, patch) {
  const attemptPatch = compactUpdatePatch(patch);
  const path = `/rest/v1/tasks?id=eq.${encodeURIComponent(id)}`;

  for (let attempt = 0; attempt < 8; attempt++) {
    if (!Object.keys(attemptPatch).length) return { error: null };
    const payloadBytes = JSON.stringify(attemptPatch).length;
    let via = "supabase-js";

    if (!preferDirectWrites) {
      const { error } = await runQuery(
        sb.from("tasks").update(attemptPatch).eq("id", id),
        WRITE_TIMEOUT_MS,
        { abort: false }
      );
      if (!error) return { error: null, via };
      const column = missingColumnName(error);
      if (column && column in attemptPatch) {
        missingTaskColumns.add(column);
        delete attemptPatch[column];
        continue;
      }
      // Same as inserts: a timed-out write may have committed, and the
      // direct PATCH is idempotent, so it is safe to retry without the
      // SDK-only headers instead of giving up on a timeout.
      if (!isNetworkError(error)) {
        return { error, via, payloadBytes };
      }
    }

    via = "direct-fetch";
    const direct = await directSupabaseRequest("PATCH", path, attemptPatch, { Prefer: "return=minimal" });
    if (!direct.error) {
      preferDirectWrites = true;
      return { error: null, via };
    }
    const directCol = missingColumnName(direct.error);
    if (directCol && directCol in attemptPatch) {
      missingTaskColumns.add(directCol);
      delete attemptPatch[directCol];
      continue;
    }
    return { error: direct.error, via, payloadBytes };
  }

  return { error: new Error("Could not update task: database schema mismatch") };
}

async function deleteFromSupabase(id) {
  const path = `/rest/v1/tasks?id=eq.${encodeURIComponent(id)}`;
  if (!preferDirectWrites) {
    const result = await runQuery(
      sb.from("tasks").delete().eq("id", id),
      WRITE_TIMEOUT_MS,
      { abort: false }
    );
    if (!result.error || !isNetworkError(result.error)) {
      return { ...result, via: "supabase-js" };
    }
  }
  const direct = await directSupabaseRequest("DELETE", path);
  if (!direct.error) preferDirectWrites = true;
  return { ...direct, via: "direct-fetch" };
}

function scheduleLoadRetry() {
  if (loadRetryTimer || !currentUser) return;
  loadRetryAttempts = Math.min(loadRetryAttempts + 1, 5);
  const delay = Math.min(
    LOAD_RETRY_MIN_MS * 2 ** (loadRetryAttempts - 1),
    LOAD_RETRY_MAX_MS
  );
  loadRetryTimer = setTimeout(() => {
    loadRetryTimer = null;
    if (currentUser) loadTasks({ showErrors: false });
  }, delay);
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
      let { data, error } = await runQuery(
        sb.from("tasks").select("*").order("created_at", { ascending: true }),
        TASK_FETCH_TIMEOUT_MS
      );
      if (error && isNetworkError(error) && !isTimeoutError(error)) {
        const direct = await directSupabaseRequest(
          "GET",
          "/rest/v1/tasks?select=*&order=created_at.asc"
        );
        if (!direct.error) {
          data = direct.data;
          error = null;
        }
      }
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
    // A failed load used to leave "Sync failed" behind after the next load
    // worked; a healthy read must not hide a write that is still stuck.
    const lastFailure = readLastSyncError();
    if (!lastFailure || !lastFailure.op || lastFailure.op === "load") clearSyncError();
    loadRetryAttempts = 0;
    supabaseUnreachable = false;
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
    // A blocked load is a sync failure: without this, Settings kept saying
    // "Everything is synced" while no read had reached Supabase for days.
    recordSyncError(error, "load");
    if (isNetworkError(error) && !isAuthError(error) && !isOffline()) {
      // Both the SDK request and the minimal-header fallback failed, so the
      // host itself is unreachable from this device. Hold the outbox until a
      // load succeeds instead of firing a second toast for every retry.
      supabaseUnreachable = true;
    }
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
      } else if (supabaseUnreachable) {
        showSyncToast(
          hadLocal
            ? "Can't reach Supabase — saved tasks stay safe"
            : "Can't reach Supabase from this phone",
          "warning",
          { retry: true }
        );
        lastSyncFailureToast = { message, at: Date.now() };
      } else {
        showSyncToast(
          (hadLocal ? "Sync failed — showing saved tasks: " : "Could not load tasks: ") + message,
          hadLocal ? "warning" : "error",
          { retry: true }
        );
        lastSyncFailureToast = { message, at: Date.now() };
      }
    }
  }
}

async function syncPass() {
  let changed = false;

  for (const id of [...getPendingDeletes()]) {
    const deleteRes = await runWrite(() => deleteFromSupabase(id));
    let error = deleteRes.error;
    let readBack = null;
    if (isAmbiguousWriteError(error)) {
      const check = await readTaskRow(id);
      readBack = check.error
        ? "failed: " + syncErrorMessage(check.error)
        : (check.row ? "ok (row still exists)" : "ok (not found)");
      if (!check.error && !check.row) error = null;
    }
    if (error) {
      syncFailure(error, "delete", { via: deleteRes.via || null, readBack });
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
    let readBack = null;

    if (isAmbiguousWriteError(result.error) && payload.id) {
      const check = await readTaskRow(payload.id);
      readBack = check.error
        ? "failed: " + syncErrorMessage(check.error)
        : (check.row ? "ok (row exists)" : "ok (0 rows)");
      if (check.row) result = { data: [check.row], error: null };
    }

    if (result.error) {
      syncFailure(result.error, "insert", {
        via: result.via || null,
        payloadBytes: result.payloadBytes || JSON.stringify(compactInsertPayload(payload)).length,
        readBack,
      });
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

    let serverRow = { ...pending, ...result.data[0] };
    if (result.pendingPatch && Object.keys(result.pendingPatch).length) {
      serverRow = { ...serverRow, ...result.pendingPatch };
      queueTaskUpdate(serverRow, result.pendingPatch);
    }
    if (!sameMutableTask(latestPending, pending)) {
      serverRow = { ...serverRow, ...mutableTaskPatch(latestPending) };
      queueTaskUpdate(serverRow, mutableTaskPatch(latestPending));
    }

    const index = tasks.findIndex(task => task.id === pending.id);
    if (index !== -1) tasks[index] = serverRow;
    else tasks.push(serverRow);

    if (result.partialError) {
      syncFailure(result.partialError, "update", { via: result.via || null });
      return { changed, continue: false };
    }
  }

  const updates = getPendingUpdates();
  for (const id of Object.keys(updates)) {
    if (getPendingTasks().some(task => task.id === id)) {
      removePendingUpdate(id);
      changed = true;
      continue;
    }

    const updateRes = await runWrite(() => updateToSupabase(id, updates[id]));
    let error = updateRes.error;
    let readBack = null;
    if (isAmbiguousWriteError(error)) {
      const check = await readTaskRow(id);
      readBack = check.error
        ? "failed: " + syncErrorMessage(check.error)
        : (check.row ? "ok (row read)" : "ok (0 rows)");
      if (check.row && patchMatchesRow(updates[id], check.row)) error = null;
    }
    if (error) {
      syncFailure(error, "update", {
        via: updateRes.via || null,
        payloadBytes: updateRes.payloadBytes || JSON.stringify(compactUpdatePatch(updates[id])).length,
        readBack,
      });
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
  // Nothing to try with no connection: the change is already in localStorage
  // and the outbox keeps it. Bailing here is what makes an offline edit feel
  // instant instead of waiting out a request timeout first.
  if (isOffline()) {
    updateSyncStatus("Offline — changes saved locally");
    scheduleSyncRetry();
    return Promise.resolve();
  }
  // The last load could not reach the host. A successful load flushes the
  // outbox itself, so sending here would only add a duplicate failing
  // request and a second toast for one dead connection.
  if (supabaseUnreachable) return Promise.resolve();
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
      supabaseUnreachable = false;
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

async function addTask({ title, notes, project, due_at, has_time, priority, recurrence_rule, tags: taskTags }) {
  await ensureCurrentUser();

  const tempTask = {
    id: newTaskId(),
    title,
    notes: notes || "",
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

async function getDiagnosisSession() {
  try {
    const { data } = await withTimeout(sb.auth.getSession(), 5000, "Session check timed out");
    return data && data.session ? data.session : null;
  } catch (_) {
    return null;
  }
}

async function probeSignedInShapes(token) {
  if (!token) return null;
  const authHeaders = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: "Bearer " + token,
  };
  const sdkWriteHeaders = {
    ...authHeaders,
    "Content-Profile": "public",
    "Content-Type": "application/json",
    "X-Client-Info": "supabase-js/2.120.0; platform=browser",
  };
  const largeNotes = "x".repeat(420);
  const [authRead, authWriteSmall, authWriteLarge, authPost, minimalPost] = await Promise.all([
    probeEndpoint(
      "5. Read tasks — signed in (GET + token)",
      `${SUPABASE_URL}/rest/v1/tasks?select=id&limit=1`,
      { headers: authHeaders }
    ),
    probeEndpoint(
      "6. Write probe — signed in 14 B PATCH",
      `${SUPABASE_URL}/rest/v1/tasks?id=eq.${ZERO_UUID}`,
      {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ priority: 4 }),
      }
    ),
    probeEndpoint(
      "7. Write probe — signed in ~450 B PATCH + headers",
      `${SUPABASE_URL}/rest/v1/tasks?id=eq.${ZERO_UUID}`,
      {
        method: "PATCH",
        headers: { ...sdkWriteHeaders, Prefer: "return=minimal" },
        body: JSON.stringify({ notes: largeNotes }),
      }
    ),
    probeEndpoint(
      "8. Write probe — signed in ~480 B POST + headers",
      `${SUPABASE_URL}/rest/v1/tasks?select=*`,
      {
        method: "POST",
        headers: { ...sdkWriteHeaders, Prefer: "return=representation" },
        body: JSON.stringify({ id: ZERO_UUID, user_id: ZERO_UUID, title: null, notes: largeNotes.slice(0, 380) }),
      }
    ),
    probeEndpoint(
      "9. Write probe — signed in ~105 B minimal POST",
      `${SUPABASE_URL}/rest/v1/tasks`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ id: ZERO_UUID, user_id: ZERO_UUID, title: null }),
      }
    ),
  ]);

  // All five probes above fail together, so they cannot say whether the
  // Authorization header is being dropped or the token itself is at fault.
  // A tiny well-formed JWT answers 401 whenever the header may be sent at
  // all, and the real token cut short answers the same way when only its
  // size is the problem.
  const probeUrl = `${SUPABASE_URL}/rest/v1/tasks?select=id&limit=1`;
  const dummyToken = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJkdW1teSIsInJvbGUiOiJhdXRoZW50aWNhdGVkIn0.c2lnbmF0dXJlc2hvcnQ";
  const shortToken = token.length > 340 ? token.slice(0, 300) : null;
  const dummyRead = await probeEndpoint(
    "10. Read tasks — 79-char dummy token",
    probeUrl,
    { headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + dummyToken } }
  );
  const shortRead = shortToken
    ? await probeEndpoint(
        `11. Read tasks — real token cut to ${shortToken.length} chars`,
        probeUrl,
        { headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + shortToken } }
      )
    : null;

  return {
    authRead,
    authWriteSmall,
    authWriteLarge,
    authPost,
    minimalPost,
    dummyRead,
    shortRead,
    shortTokenLength: shortToken ? shortToken.length : 0,
  };
}

async function runNetworkDiagnosis() {
  const session = await getDiagnosisSession();
  const token = session && session.access_token ? session.access_token : null;
  const internet = await probeInternet();
  let health = null;
  let read = null;
  let write = null;
  let signed = null;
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
    if (write && write.responded && token) {
      signed = await probeSignedInShapes(token);
    }
  }

  const skew = health ? clockSkew(health.serverDate) : null;
  const tokenLength = token ? token.length : 0;
  const diagnosis = {
    at: Date.now(),
    internet: internet.responded,
    health: health ? health.responded : false,
    read: read ? read.responded : false,
    write: write ? write.responded : false,
    authRead: signed ? signed.authRead.responded : null,
    authWriteSmall: signed ? signed.authWriteSmall.responded : null,
    authWriteLarge: signed ? signed.authWriteLarge.responded : null,
    authPost: signed ? signed.authPost.responded : null,
    minimalPost: signed ? signed.minimalPost.responded : null,
    dummyRead: signed && signed.dummyRead ? signed.dummyRead.responded : null,
    shortRead: signed && signed.shortRead ? signed.shortRead.responded : null,
    shortTokenLength: signed ? signed.shortTokenLength : 0,
    tokenLength,
    clockSkewMs: skew,
    blockedAt: null,
    verdict: "Supabase answers reads and authenticated writes right now, so the last failure was transient.",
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
  } else if (signed && signed.dummyRead && !signed.dummyRead.responded) {
    diagnosis.blockedAt = "auth-header";
    diagnosis.verdict = "The same request answers with only the apikey header, but not with a 79-char dummy Authorization header (" +
      `${signed.dummyRead.detail}) — something between this browser and Supabase drops signed-in requests.`;
    diagnosis.remedy = "Open Mizusuite in a private window with extensions off, or in another browser. If sync works there, disable the extension or antivirus web shield that blocks supabase.co.";
    diagnosis.toast = "Cloud sync failed: this browser drops signed-in requests to Supabase — changes saved locally";
  } else if (signed && !signed.authRead.responded && signed.shortRead && signed.shortRead.responded) {
    diagnosis.blockedAt = "auth-token";
    diagnosis.verdict = `Your ${tokenLength}-char access token got no reply, while the first ${signed.shortTokenLength} chars of the same token did (HTTP ${signed.shortRead.status}) — the token is too large for this path.`;
    diagnosis.remedy = "The token carries your profile photo: run supabase/fix_avatar_metadata.sql in the Supabase SQL editor (it removes data-URL avatars), then sign out and back in here.";
    diagnosis.toast = "Cloud sync failed: your sign-in token is too large — changes saved locally";
  } else if (signed && !signed.authRead.responded) {
    diagnosis.blockedAt = "auth-read";
    diagnosis.verdict = `Anonymous requests reach Supabase, but signed-in reads (${tokenLength}-char token) failed: ${signed.authRead.detail}.`;
    diagnosis.remedy = "Sign out and back in; if the issue persists, disable VPNs/proxies or remove large profile photos in Account settings.";
    diagnosis.toast = "Cloud sync failed: signed-in requests to Supabase are being dropped — changes saved locally";
  } else if (signed && !signed.authWriteSmall.responded) {
    diagnosis.blockedAt = "auth-write";
    diagnosis.verdict = `Anonymous writes succeed, but signed-in writes (${tokenLength}-char token) got no reply: ${signed.authWriteSmall.detail}.`;
    diagnosis.remedy = "Turn off VPNs/proxies/content blockers or try switching between Wi-Fi and mobile data.";
    diagnosis.toast = "Cloud sync failed: signed-in writes to Supabase are being dropped — changes saved locally";
  } else if (signed && !signed.authWriteLarge.responded) {
    diagnosis.blockedAt = "mtu-write";
    diagnosis.verdict = `Small signed-in writes succeed (14 B), but ~450 B writes failed (${signed.authWriteLarge.detail}) — likely Path-MTU, VPN, Data Saver, or HTTP/3.`;
    diagnosis.remedy = "Turn off VPN, Data Saver/Lite mode, or switch between Wi-Fi and mobile data, then retry.";
    diagnosis.toast = "Cloud sync failed: larger writes are being dropped on this network — changes saved locally";
  } else if (signed && !signed.authPost.responded) {
    diagnosis.blockedAt = "post-write";
    diagnosis.verdict = signed.minimalPost && signed.minimalPost.responded
      ? `Minimal POST answered (HTTP ${signed.minimalPost.status}) while SDK-header POST failed (${signed.authPost.detail}).`
      : `PATCH writes work, but POST task-creation requests got no reply (${signed.authPost.detail}).`;
    diagnosis.remedy = "Turn off VPN/proxy/content blockers or switch between Wi-Fi and mobile data, then retry.";
    diagnosis.toast = "Cloud sync failed: task creation requests (POST) are being dropped — changes saved locally";
  }

  if (tokenLength > 16000) {
    diagnosis.verdict += ` Note: access token is ${tokenLength} chars, which can trigger proxy/gateway drops.`;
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
  // A verdict cached before the write probes existed must not answer for this build.
  const usable = !!last && typeof last.write === "boolean"
    && ("dummyRead" in last) && ("shortTokenLength" in last)
    && (!currentUser || typeof last.authPost === "boolean");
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

// Staged probe: control host, DNS+TLS, anon GET/PATCH, and (when signed in)
// authenticated GET, small PATCH, ~450 B PATCH, ~480 B POST, and minimal POST.
async function testSupabaseConnection() {
  const startedAt = Date.now();
  const session = await getDiagnosisSession();
  const token = session && session.access_token ? session.access_token : null;
  const tokenLength = token ? token.length : 0;

  const internet = await probeInternet();
  const health = await probeEndpoint(
    "2. Supabase host (DNS + TLS)",
    `${SUPABASE_URL}/auth/v1/health`
  );
  const readAnon = await probeEndpoint(
    "3. Read tasks — anon (CORS + GET)",
    `${SUPABASE_URL}/rest/v1/tasks?select=id&limit=1`,
    { headers: { apikey: SUPABASE_ANON_KEY } }
  );
  const writeAnon = await probeEndpoint(
    "4. Write probe — anon 14 B PATCH (0 rows)",
    `${SUPABASE_URL}/rest/v1/tasks?id=eq.${ZERO_UUID}`,
    {
      method: "PATCH",
      headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ priority: 4 }),
    }
  );
  const signed = token ? await probeSignedInShapes(token) : null;
  const steps = [internet, health, readAnon, writeAnon];
  if (signed) {
    steps.push(signed.authRead, signed.authWriteSmall, signed.authWriteLarge, signed.authPost, signed.minimalPost);
    steps.push(signed.dummyRead);
    if (signed.shortRead) steps.push(signed.shortRead);
  }

  let verdict;
  if (!internet.responded) {
    verdict = "This device cannot load any site right now — no internet, a VPN, or a wrong device clock. Fix that before blaming Supabase.";
  } else if (!health.responded) {
    verdict = "Other sites load, but Supabase does not: DNS, private DNS, a VPN/proxy, a content blocker or a firewall is blocking krhdqranidmepepyuxti.supabase.co on this device.";
  } else if (!readAnon.responded) {
    verdict = "Supabase is reachable but its REST API did not answer — a proxy or request filter is blocking /rest/v1/.";
  } else if (!writeAnon.responded) {
    verdict = "Reads work but even anonymous writes never get a reply — usually a VPN/proxy, HTTP/3, or a request filter blocking PATCH/POST.";
  } else if (signed && !signed.dummyRead.responded) {
    verdict = "The same GET answers with only the apikey header, but a dummy 79-char Authorization header gets no reply — an extension, antivirus web shield, proxy or network filter is dropping requests that carry credentials on this device.";
  } else if (signed && !signed.authRead.responded && signed.shortRead && signed.shortRead.responded) {
    verdict = `The first ${signed.shortTokenLength} chars of your token answered (HTTP ${signed.shortRead.status}) but the full ${tokenLength}-char token did not — the token is too large for this path.`;
  } else if (signed && !signed.authRead.responded) {
    verdict = `Anonymous requests work, but signed-in GET (${tokenLength}-char token) failed — check VPN/proxy or oversized profile metadata.`;
  } else if (signed && !signed.authWriteSmall.responded) {
    verdict = `Anonymous writes work, but signed-in 14 B PATCH (${tokenLength}-char token) got no reply — Authorization on writes is being dropped.`;
  } else if (signed && (signed.authWriteSmall.status === 401 || signed.authWriteSmall.status === 403)) {
    verdict = "Supabase rejected the write credentials. Sign out and back in, then test again.";
  } else if (signed && !signed.authWriteLarge.responded) {
    verdict = "Small signed-in writes work (14 B), but ~450 B writes never get a reply — points to Path-MTU black hole, VPN, Data Saver, or HTTP/3 upload drop.";
  } else if (signed && !signed.authPost.responded) {
    verdict = signed.minimalPost && signed.minimalPost.responded
      ? `Minimal POST answered (HTTP ${signed.minimalPost.status}), while full SDK-header POST got no reply.`
      : "PATCH writes reach Supabase, but POST requests never get a reply.";
  } else if (signed && signed.authWriteSmall.status >= 500) {
    verdict = "Supabase answered the write with a server error (" + signed.authWriteSmall.status + ").";
  } else {
    verdict = "All stages answered — authenticated reads and writes reach Supabase from this browser, so any failure is intermittent.";
  }

  if (tokenLength > 16000) {
    verdict += ` Warning: access token is ${tokenLength} chars (likely an embedded profile image), which can break proxy/gateway requests.`;
  }

  const skew = clockSkew(health.serverDate);
  if (skew !== null && Math.abs(skew) > CLOCK_SKEW_LIMIT_MS) {
    const minutes = Math.round(Math.abs(skew) / 60000);
    verdict += ` The device clock is ${minutes} minute${minutes === 1 ? "" : "s"} off, which alone can break secure requests.`;
  }

  return {
    at: startedAt,
    build: typeof APP_BUILD === "string" ? APP_BUILD : "unknown",
    verdict,
    steps,
    clockSkewMs: skew,
    session: {
      signedIn: !!session,
      email: (currentUser && currentUser.email) || (session && session.user && session.user.email) || null,
      expiresAt: session && session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null,
      tokenLength,
      shortTokenLength: signed ? signed.shortTokenLength : 0,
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
  lines.push("Mizusuite sync report — build " + (report.build || "unknown")
    + " — " + new Date(report.at).toLocaleString()
    + (report.session.signedIn ? ` — token ${report.session.tokenLength || 0} chars` : ""));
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
  if (report.session.signedIn) lines.push("Access token length: " + (report.session.tokenLength || 0) + " chars");
  const missingColumns = typeof getMissingTaskColumns === "function" ? getMissingTaskColumns() : [];
  if (missingColumns.length) {
    lines.push("Database missing columns: " + missingColumns.join(", ")
      + " — run supabase/migration_v4.sql in the Supabase SQL editor.");
  }
  if (report.session.expiresAt) lines.push("Session expires: " + report.session.expiresAt);
  lines.push(`Pending: ${report.pending.inserts} insert(s), ${report.pending.updates} update(s), ${report.pending.deletes} delete(s)`);
  if (report.lastError) {
    const where = [
      report.lastError.op,
      report.lastError.via,
      report.lastError.payloadBytes ? report.lastError.payloadBytes + " B" : null,
      report.lastError.status ? "HTTP " + report.lastError.status : null,
      report.lastError.code,
    ].filter(Boolean).join(", ");
    lines.push("Last failure: " + new Date(report.lastError.at).toLocaleString()
      + (where ? ` (${where})` : "") + " — " + report.lastError.message);
    if (report.lastError.readBack) {
      lines.push("Follow-up read-back: " + report.lastError.readBack);
    }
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
  link.download = `mizusuite-unsynced-${new Date().toISOString().slice(0, 10)}.json`;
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
    // A reconnect deserves immediate attempts again, not the five-minute
    // backoff that a blocked network had built up.
    loadRetryAttempts = 0;
    loadRetryTimer = null;
    syncRetryAttempts = 0;
    supabaseUnreachable = false;
    // Send what was written while offline first, then refresh the list; a
    // load also flushes the outbox, but this makes the reconnect immediate.
    if (currentUser) {
      syncPendingTasks().catch(() => {});
      refreshFromServer();
    }
    updateSyncChip();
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
