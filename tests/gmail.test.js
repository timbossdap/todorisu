// Exercises the Gmail sign-in return paths in web/js/mail-gmail.js with stubs.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const GMAIL_URL =
  "https://timbossdap.github.io/mizusuite/web/#access_token=ya29.TOKEN&token_type=Bearer&expires_in=3599&scope=https://www.googleapis.com/auth/gmail.modify%20https://www.googleapis.com/auth/userinfo.email&authuser=0&prompt=consent";
const SUPABASE_URL =
  "https://timbossdap.github.io/mizusuite/web/#access_token=eyJhbGci&expires_at=1&expires_in=3600&refresh_token=r3fr3sh&token_type=bearer";

function makeEnv(href, opts = {}) {
  const store = new Map();
  const calls = { replaceState: 0, toasts: [] };
  const env = {
    console,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
    Promise,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    location: { href, origin: "https://timbossdap.github.io", pathname: "/mizusuite/web/", search: "" },
    history: { replaceState: () => calls.replaceState++ },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    currentUser: { id: "user-1" },
    GOOGLE_CLIENT_ID: "417937124569-e8rn55u1v9h2pcimr8q5knrp7evlk5qi.apps.googleusercontent.com",
    showSyncToast: (m, t) => calls.toasts.push([m, t]),
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ sub: "123", email: "a@b.c" }), text: async () => "" }),
  };
  env.window = env;
  env.document = { querySelector: () => null, scripts: [], head: { appendChild() {} }, addEventListener() {} };
  env.window.addEventListener = () => {};
  env.window.opener = opts.opener || null;
  env.window.location = env.location;
  return { env, calls, store };
}

function load(env) {
  const src = fs.readFileSync(path.join(__dirname, "..", "web/js/mail-gmail.js"), "utf8");
  const ctx = vm.createContext(env);
  vm.runInContext(src, ctx, { filename: "mail-gmail.js" });
  // const/let at the top of the script live in the context's lexical scope,
  // not on the global object, so read them by evaluating in that scope.
  ctx.$ = (expr) => vm.runInContext(expr, ctx);
  return ctx;
}

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log("  ok   " + name);
  else {
    failures++;
    console.log("  FAIL " + name + (extra ? "  -> " + JSON.stringify(extra) : ""));
  }
}

function flush() {
  return new Promise((r) => setTimeout(r, 0));
}

(async () => {
  // 1. A Gmail token in the URL is read at parse time and taken off the URL.
  {
    const { env, calls } = makeEnv(GMAIL_URL);
    const ctx = load(env);
    await flush();
    check("gmail token parsed out of the address bar", !!ctx.$("mailGmailState.pendingReturn"));
    check("token value kept", ctx.$("mailGmailState.pendingReturn").access_token === "ya29.TOKEN");
    check("scope kept (so the account can be named later)", /gmail\.modify/.test(ctx.$("mailGmailState.pendingReturn").scope));
    check("query string cleared from the URL", calls.replaceState === 1);
  }

  // 1b. The full phone path: the page came back with the token and then signs
  //     the user in, which is when the parked token is used.
  {
    const { env } = makeEnv(GMAIL_URL);
    const ctx = load(env);
    check("token parked before sign-in", !!ctx.$("mailGmailState.pendingReturn"));
    await env.MailGmail.onSignedIn();
    await flush();
    check("connect finished after sign-in", env.MailGmail.isConnected() === true);
    check("parked token consumed", ctx.$("mailGmailState.pendingReturn") === null);
  }

  // 2. A Supabase session in the URL is NOT claimed by the mail module.
  {
    const { env, calls } = makeEnv(SUPABASE_URL);
    const ctx = load(env);
    await flush();
    check("supabase session left alone", ctx.$("mailGmailState.pendingReturn") === null);
    check("supabase URL untouched", calls.replaceState === 0);
    check("isAuthReturn() says no for a supabase session", ctx.MailGmail.isAuthReturn(SUPABASE_URL) === false);
  }

  // 3. Inside Google's own popup the URL is left for the Identity Services
  //    script (it posts the token back to the opener itself).
  {
    const { env, calls } = makeEnv(GMAIL_URL, { opener: {} });
    const ctx = load(env);
    await flush();
    check("popup URL not consumed by the page", ctx.$("mailGmailState.pendingReturn") === null);
    check("popup URL untouched", calls.replaceState === 0);
  }

  // 4. A live request is finished by the URL Android hands over.
  {
    const { env } = makeEnv("https://timbossdap.github.io/mizusuite/web/");
    const ctx = load(env);
    let resolved = null;
    let rejected = null;
    // Stand in for an open sign-in window.
    ctx.$("mailGmailState").pendingAuth = {
      resolve: (p) => { resolved = p; },
      fail: (c, d) => { rejected = { c, d }; },
    };
    const outcome = ctx.mizusuiteGmailAuth(GMAIL_URL);
    check("hand-off reports it finished the request", outcome === "resolved", outcome);
    check("token reached the waiting request", resolved && resolved.access_token === "ya29.TOKEN");
    check("nothing rejected", rejected === null);
    check("resolved payload is the Gmail one, not a session", !!resolved && !resolved.refresh_token);
  }

  // 5. No live request (the page reloaded): the hand-off still connects.
  {
    const { env } = makeEnv("https://timbossdap.github.io/mizusuite/web/");
    const ctx = load(env);
    const outcome = env.MailGmail.authReturn(GMAIL_URL);
    await flush();
    await flush();
    check("hand-off accepted with no window waiting", outcome === "queued", outcome);
    check("mailbox connected from the handed-over token", env.MailGmail.isConnected() === true);
    check("account list has the Google account", env.MailGmail.accounts().some((a) => a.email === "a@b.c"));
  }

  // 6. A cancelled window (Close / back) releases a waiting request with a
  //    message a person can act on, instead of hanging on "Connecting".
  {
    const { env } = makeEnv("https://timbossdap.github.io/mizusuite/web/");
    const ctx = load(env);
    let code = null;
    ctx.$("mailGmailState").pendingAuth = { resolve: () => {}, fail: (c) => { code = c; } };
    ctx.mizusuiteGmailAuthCancel();
    check("cancel closes the waiting request", code === "popup_closed", code);
  }

  // 7. Google's refusal is surfaced, not swallowed.
  {
    const { env, store } = makeEnv("https://timbossdap.github.io/mizusuite/web/");
    const ctx = load(env);
    store.set("tasks_mail_gmail_pending_connect", String(Date.now()));
    const err = ctx.$("mailGmailParseAuthReturn")(
      "https://timbossdap.github.io/mizusuite/web/#error=admin_policy_enforced&error_description=blocked"
    );
    check("a refusal during a connect is recognised", err && err.error === "admin_policy_enforced", err);
    const stray = makeEnv("https://timbossdap.github.io/mizusuite/web/");
    const ctx2 = load(stray.env);
    check(
      "a stray error with no connect in flight is ignored",
      ctx2.mailGmailParseAuthReturn("https://x/#error=access_denied") === null
    );
  }

  // 8. Old connect flag expires instead of hijacking a later URL.
  {
    const { env, store } = makeEnv("https://timbossdap.github.io/mizusuite/web/");
    const ctx = load(env);
    store.set("tasks_mail_gmail_pending_connect", String(Date.now() - 31 * 60 * 1000));
    check(
      "an hour-old connect no longer claims a URL",
      ctx.$("mailGmailParseAuthReturn")("https://x/#error=access_denied") === null
    );
  }

  console.log(failures ? "\n" + failures + " FAILED" : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})();
