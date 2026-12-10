// Runs the real web/js/auth.js to prove a cold start never paints the login
// card for a user who is already signed in, and still shows it when there is
// no session at all.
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
const settle = () => new Promise((r) => setTimeout(r, 30));

function makeEl(id) {
  const classes = new Set(id === "authScreen" ? ["auth-screen", "hidden"] : id === "bootScreen" ? ["boot-screen"] : []);
  const el = {
    id,
    textContent: "",
    value: "",
    disabled: false,
    title: "",
    style: {},
    children: [],
    _classes: classes,
    listeners: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
  };
  return el;
}

function makeEnv({ storedSession = null, sessionFromSdk = null } = {}) {
  const store = new Map();
  if (storedSession) store.set("sb-krhdqranidmepepyuxti-auth-token", JSON.stringify(storedSession));
  const els = new Map();
  ["authScreen", "bootScreen", "app", "authToggle", "authForm", "authSubmit", "authEmail",
    "authPassword", "authError", "signOutBtn", "authGoogleBtn"].forEach((id) => els.set(id, makeEl(id)));
  els.get("app")._classes.add("hidden");

  const env = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    Date,
    navigator: { onLine: true },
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
      getElementById: (id) => els.get(id) || null,
      addEventListener() {},
    },
    history: { replaceState() {} },
    location: { href: "https://timbossdap.github.io/mizusuite/web/", origin: "https://timbossdap.github.io", pathname: "/mizusuite/web/", search: "", hash: "" },
    currentUser: null,
    tasks: [],
    loadTasks: async () => {},
    render: () => {},
    applyAvatarDisplay: () => {},
    mailUpdateRailBadge: () => {},
    showSyncToast: () => {},
    GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com",
    authScreenShownAt: null,
    sb: {
      auth: {
        getSession: async () => ({ data: { session: sessionFromSdk } }),
        onAuthStateChange: () => {},
        setSession: async () => ({ data: {} }),
        signOut: async () => {},
        signInWithPassword: async () => ({ data: {}, error: null }),
        signUp: async () => ({ data: {}, error: null }),
        signInWithOAuth: async () => ({ error: null }),
      },
    },
  };
  env.window = env;
  env.window.addEventListener = () => {};
  env.$ = (id) => els.get(id) || null;
  env.globalThis = env;
  // Spy on the moment the login card would become visible.
  const authEl = els.get("authScreen");
  const realRemove = authEl.classList.remove;
  authEl.classList.remove = (c) => {
    if (c === "hidden" && env.authScreenShownAt === null) env.authScreenShownAt = env.beforeDecision;
    realRemove(c);
  };
  return { env, els, store };
}

function load(env) {
  const src = fs.readFileSync(path.join(__dirname, "..", "web/js/auth.js"), "utf8");
  const ctx = vm.createContext(env);
  vm.runInContext(src, ctx, { filename: "auth.js" });
  return ctx;
}

const session = {
  access_token: "tok",
  refresh_token: "ref",
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: "user-1", email: "a@b.c" },
};

(async () => {
  // 1. Returning user: the app opens, the login card is never revealed.
  {
    const { env, els } = makeEnv({ storedSession: session, sessionFromSdk: session });
    env.beforeDecision = true; // nothing has settled yet
    load(env);
    await settle();
    check("app is shown immediately", !els.get("app")._classes.has("hidden"));
    check("login card stays hidden", els.get("authScreen")._classes.has("hidden"));
    check("login card was never revealed, not even for a frame", env.authScreenShownAt === null, env.authScreenShownAt);
    check("boot cover is removed", els.get("bootScreen")._classes.has("hidden"));
    check("currentUser is set from storage", env.currentUser && env.currentUser.id === "user-1");
  }

  // 2. No session anywhere: the login card is what should be on screen.
  {
    const { env, els } = makeEnv({ storedSession: null, sessionFromSdk: null });
    load(env);
    await settle();
    check("login card is shown when nobody is signed in", !els.get("authScreen")._classes.has("hidden"));
    check("app stays hidden", els.get("app")._classes.has("hidden"));
    check("boot cover is removed", els.get("bootScreen")._classes.has("hidden"));
  }

  // 3. Offline with an expired token: the SDK cannot confirm the session, but
  //    the app must stay open on the cached data instead of bouncing to login.
  {
    const expired = { ...session, expires_at: Math.floor(Date.now() / 1000) - 600 };
    const { env, els } = makeEnv({ storedSession: expired, sessionFromSdk: null });
    load(env);
    await settle();
    check("offline cold start keeps the app open", !els.get("app")._classes.has("hidden"));
    check("login card is not forced on an offline user", els.get("authScreen")._classes.has("hidden"));
    check("boot cover is removed", els.get("bootScreen")._classes.has("hidden"));
  }

  console.log(failures ? "\n" + failures + " FAILED" : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})();
