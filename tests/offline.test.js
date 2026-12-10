// Runs the real web/js/tasks-data.js against stubs to prove the offline story:
// create/edit while offline, keep it, and flush it when the connection returns.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log("  ok   " + name);
  else {
    failures += 1;
    console.log("  FAIL " + name + (extra !== undefined ? "  -> " + JSON.stringify(extra) : ""));
  }
}
const flush = () => new Promise((r) => setTimeout(r, 0));

function makeEl(tag) {
  return {
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    style: {},
    children: [],
    title: "",
    onclick: null,
    _classes: new Set(),
    classList: {
      add(c) { this._el._classes.add(c); },
      remove(c) { this._el._classes.delete(c); },
      contains(c) { return this._el._classes.has(c); },
      toggle(c, on) { if (on === undefined) this._el._classes.has(c) ? this._el._classes.delete(c) : this._el._classes.add(c); else on ? this._el._classes.add(c) : this._el._classes.delete(c); },
    },
    appendChild(child) { this.children.push(child); return child; },
    addEventListener() {},
    remove() {},
  };
}

function makeEnv({ online = false } = {}) {
  const store = new Map();
  const net = { insertCalls: 0, updateCalls: 0, deleteCalls: 0, failNext: false };
  const elements = new Map();
  const env = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    JSON,
    Date,
    Math,
    Promise,
    Map,
    Set,
    URL,
    crypto: { randomUUID: () => "11111111-2222-4333-8444-555555555555" },
    navigator: { onLine: online },
    localStorage: {
      get length() { return store.size; },
      key: (i) => [...store.keys()][i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: {
      visibilityState: "visible",
      body: makeEl("body"),
      getElementById: (id) => {
        const walk = (el) => {
          if (!el) return null;
          if (el.id === id) return el;
          for (const child of el.children || []) {
            const found = walk(child);
            if (found) return found;
          }
          return null;
        };
        return elements.get(id) || walk(env.document.body);
      },
      createElement: (tag) => {
        const el = makeEl(tag);
        el.classList._el = el;
        return el;
      },
      addEventListener() {},
    },
    tasks: [],
    currentUser: { id: "user-1" },
    render: () => { env.renders += 1; },
    renders: 0,
    requestNativeSync: () => {},
    scheduleWebNotification: () => {},
    scheduleAllWebNotifications: () => {},
    defaultReminderMinutes: () => null,
    nextOccurrence: () => ({ toISOString: () => new Date().toISOString() }),
    sb: {},
    showSyncToast: () => {},
  };
  // One chainable stand-in for every Supabase query the file makes. Every
  // method returns the same object, so .insert().select() keeps its state.
  const query = (state = {}) => {
    const q = {};
    const set = (k, v) => { state[k] = v; return q; };
    q._state = state;
    q.select = () => q;
    q.insert = (rows) => { net.insertCalls += 1; return set("insert", true) && set("rows", rows); };
    q.update = (patch) => { net.updateCalls += 1; return set("update", true) && set("rows", patch); };
    q.delete = () => { net.deleteCalls += 1; return set("delete", true); };
    q.upsert = () => q;
    q.eq = () => q;
    q.order = () => q;
    q.limit = () => q;
    q.single = () => q;
    q.then = (resolve) => {
      if (net.failNext) return Promise.resolve({ data: null, error: new Error("Failed to fetch") }).then(resolve);
      if (state.insert) {
        const rows = Array.isArray(state.rows) ? state.rows : [state.rows];
        return Promise.resolve({ data: rows.map((r, i) => ({ ...r, id: r.id || "srv-" + i })), error: null }).then(resolve);
      }
      if (state.update) return Promise.resolve({ data: [state.rows], error: null }).then(resolve);
      return Promise.resolve({ data: [], error: null }).then(resolve);
    };
    return q;
  };
  env.sb = { from: () => query(), auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => {} } };
  env.window = env;
  env.window.addEventListener = () => {};
  env.globalThis = env;
  return { env, store, net, elements };
}

function load(env) {
  const src = fs.readFileSync(path.join(__dirname, "..", "web/js/tasks-data.js"), "utf8");
  const ctx = vm.createContext(env);
  vm.runInContext(src, ctx, { filename: "tasks-data.js" });
  ctx.$ = (expr) => vm.runInContext(expr, ctx);
  return ctx;
}

(async () => {
  // ---- 1. Offline: a new task is kept, and nothing is sent -----------------
  {
    const { env, store, net } = makeEnv({ online: false });
    const ctx = load(env);
    await ctx.$("addTask")({ title: "Buy milk", due_at: "2030-01-01T10:00:00.000Z", has_time: true, priority: 2 });
    await flush();

    const tasks = env.tasks;
    check("task appears in the list straight away", tasks.length === 1 && tasks[0].title === "Buy milk", tasks);
    check("no write was attempted with no connection", net.insertCalls === 0, net);
    const pending = ctx.$("getPendingTasks")();
    check("insert is queued in the outbox", pending.length === 1 && pending[0].title === "Buy milk", pending);
    check("outbox is on disk, not just in memory", [...store.keys()].some((k) => k.startsWith("tasks_pending_inserts:")), [...store.keys()]);
  }

  // ---- 2. Offline edit of a cached task -----------------------------------
  {
    const { env } = makeEnv({ online: false });
    const ctx = load(env);
    env.tasks = [{ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", title: "Old", completed: false, project: "Inbox" }];
    const task = env.tasks[0];
    ctx.$("queueTaskUpdate")(task, { title: "New" });
    const updates = ctx.$("getPendingUpdates")();
    check("edit of a synced task is queued", updates[task.id] && updates[task.id].title === "New", updates);
    check("merged view shows the edit", ctx.$("applyPendingOps")([env.tasks[0]])[0].title === "New");
  }

  // ---- 3. Offline: queued work survives a reload --------------------------
  {
    const { env, store } = makeEnv({ online: false });
    const ctx = load(env);
    await ctx.$("addTask")({ title: "Offline task", due_at: null, has_time: false, priority: 4 });
    await flush();
    const saved = [...store.entries()];

    // New page: same storage, empty memory.
    const second = makeEnv({ online: false });
    saved.forEach(([k, v]) => second.store.set(k, v));
    const ctx2 = load(second.env);
    const painted = ctx2.$("applyPendingOps")([]);
    check("offline task is still there after a reload", painted.length === 1 && painted[0].title === "Offline task", painted);
  }

  // ---- 4. Back online: the queue is sent and cleared ----------------------
  {
    const { env, net } = makeEnv({ online: false });
    const ctx = load(env);
    await ctx.$("addTask")({ title: "Sync me", due_at: null, has_time: false, priority: 4 });
    await flush();
    check("nothing sent while offline", net.insertCalls === 0);

    env.navigator.onLine = true;
    await ctx.$("syncPendingTasks")();
    await flush();
    check("queued insert reaches Supabase on reconnect", net.insertCalls === 1, net);
    check("outbox is empty afterwards", ctx.$("getPendingTasks")().length === 0, ctx.$("getPendingTasks")());
    check("task kept the server row", env.tasks.length === 1 && env.tasks[0].title === "Sync me", env.tasks);
  }

  // ---- 5. The offline state is visible ------------------------------------
  {
    const { env, elements } = makeEnv({ online: false });
    const ctx = load(env);
    await ctx.$("addTask")({ title: "Chip check", due_at: null, has_time: false, priority: 4 });
    await flush();
    const chip = env.document.getElementById("syncChip");
    check("a chip is created for the offline state", !!chip);
    check("chip says the change is saved here", /Offline.*1 change saved here/.test(chip.textContent), chip.textContent);

    env.navigator.onLine = true;
    await ctx.$("syncPendingTasks")();
    await flush();
    ctx.$("updateSyncChip")();
    check("chip hides once everything is sent", chip.classList.contains("hidden"), chip.textContent);
  }

  console.log(failures ? "\n" + failures + " FAILED" : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})();
