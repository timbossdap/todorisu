// ============================================================
// AUTH
// ============================================================
let isSignUp = false;

$("authToggle").addEventListener("click", () => {
  isSignUp = !isSignUp;
  $("authSubmit").textContent = isSignUp ? "Create account" : "Sign in";
  $("authToggle").textContent = isSignUp ? "Already have an account? Sign in" : "Need an account? Create one";
});

$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("authError").textContent = "";
  const email = $("authEmail").value.trim();
  const password = $("authPassword").value;
  const fn = isSignUp ? sb.auth.signUp : sb.auth.signInWithPassword;
  const { data, error } = await fn.call(sb.auth, { email, password });
  if (error) { $("authError").textContent = error.message; return; }
  if (isSignUp && !data.session) {
    $("authError").textContent = "Account created. Check your email to confirm, then sign in.";
    return;
  }
  onSignedIn(data.session);
});

let authInitializedUserId = null;
let androidSessionReady = false;

// ---------- First frame ----------
// The page opens on a boot cover, not the login card. A returning user is
// signed in from storage before the network is asked anything, so a cold start
// paints their app from the local cache instead of flashing "Sign in" for half
// a second and then swapping it out.
let bootSettled = false;

function markBootDone() {
  if (bootSettled) return;
  bootSettled = true;
  const boot = document.getElementById("bootScreen");
  if (boot) boot.classList.add("hidden");
}

function showAuthScreen() {
  const auth = $("authScreen");
  if (auth) auth.classList.remove("hidden");
  markBootDone();
}

/**
 * supabase-js keeps the last session in localStorage under sb-<ref>-auth-token.
 * Reading it directly is synchronous, which is the point: it answers "who is
 * signed in?" before any request can be made, so the app can open on the first
 * frame.
 */
function readStoredSession() {
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("sb-") || !key.endsWith("-auth-token")) continue;
      const raw = JSON.parse(localStorage.getItem(key) || "null");
      const session = raw && raw.currentSession ? raw.currentSession : raw;
      if (session && session.access_token && session.user) return session;
    }
  } catch (_) {
    // A corrupt or unavailable store just means the async path decides.
  }
  return null;
}

function pushSessionToAndroid(session) {
  if (!androidSessionReady) return;
  if (!session || !session.access_token || !window.AndroidBridge) return;
  try {
    const expiresAt = session.expires_at
      || (Math.floor(Date.now() / 1000) + (session.expires_in || 3600));
    if (typeof window.AndroidBridge.onAuthSession === "function") {
      window.AndroidBridge.onAuthSession(
        session.access_token,
        session.refresh_token,
        session.user.id,
        String(expiresAt)
      );
    } else if (typeof window.AndroidBridge.onAuth === "function") {
      window.AndroidBridge.onAuth(session.access_token, session.refresh_token, session.user.id);
    }
  } catch (_) {}
}

/**
 * The native sync worker may have refreshed the session while the app was
 * closed. Adopt those tokens before supabase-js restores its older copy,
 * otherwise the two clients keep invalidating each other's refresh tokens.
 */
async function adoptNativeSession() {
  if (!window.AndroidBridge || typeof window.AndroidBridge.getSession !== "function") return;
  try {
    const raw = window.AndroidBridge.getSession();
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || !saved.accessToken || !saved.refreshToken) return;

    const nowSeconds = Math.floor(Date.now() / 1000);
    const savedExpirySeconds = Math.floor(Number(saved.expiresAt || 0) / 1000);
    if (!savedExpirySeconds || savedExpirySeconds <= nowSeconds + 30) return;

    const { data } = await sb.auth.getSession();
    const existing = data && data.session;
    if (existing && existing.access_token === saved.accessToken) return;
    // Keep the WebView's session only when it expires later than the native
    // copy. The worker refreshes in the background, so a later expiry means
    // native has the newer refresh token.
    if (existing && existing.expires_at && savedExpirySeconds <= existing.expires_at + 30) return;

    const { data: adopted } = await sb.auth.setSession({
      access_token: saved.accessToken,
      refresh_token: saved.refreshToken,
    });
    if (adopted && adopted.session && authInitializedUserId === adopted.session.user.id) {
      loadTasks().catch((error) => console.warn("Task reload after session handoff failed:", error));
    }
  } catch (_) {}
}

sb.auth.onAuthStateChange((event, session) => {
  if (!session) return;
  if (event === "TOKEN_REFRESHED") {
    pushSessionToAndroid(session);
    return;
  }
  if (event === "SIGNED_IN" || event === "INITIAL_SESSION") {
    onSignedIn(session);
  }
});

async function onSignedIn(session) {
  const isSameUser = authInitializedUserId === session.user.id;
  currentUser = session.user;
  $("authScreen").classList.add("hidden");
  $("app").classList.remove("hidden");
  markBootDone();

  if (typeof applyAvatarDisplay === "function") {
    applyAvatarDisplay(currentUser);
  }
  if (typeof mailUpdateRailBadge === "function") mailUpdateRailBadge();
  if (window.MailGmail && typeof window.MailGmail.onSignedIn === "function") {
    window.MailGmail.onSignedIn().catch((error) => console.warn("Gmail restore failed:", error));
  }

  pushSessionToAndroid(session);

  if (isSameUser) return;
  authInitializedUserId = session.user.id;
  tasks = [];

  // loadTasks() paints the local cache synchronously, then refreshes in the
  // background. Do not block the first render on the network.
  //
  // Several supabase-js 2.x builds run auth listeners while they still hold
  // the auth lock. A query started from inside this callback then waits on
  // that lock until it times out, so let the callback return first.
  setTimeout(() => {
    loadTasks().catch((error) => console.warn("Initial task load failed:", error));
  }, 0);
  render();
}

async function handleSignOut() {
  await sb.auth.signOut();
  if (window.AndroidBridge && window.AndroidBridge.onSignOut) window.AndroidBridge.onSignOut();
  location.reload();
}
const signOutBtnEl = $("signOutBtn");
if (signOutBtnEl) {
  signOutBtnEl.addEventListener("click", handleSignOut);
}

// Google / Gmail Sign In
const authGoogleBtn = $("authGoogleBtn");
if (authGoogleBtn) {
  authGoogleBtn.addEventListener("click", async () => {
    $("authError").textContent = "";
    authGoogleBtn.disabled = true;
    try {
      const redirectUrl = window.location.origin + window.location.pathname;
      const { error } = await sb.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirectUrl,
          queryParams: {
            access_type: "offline",
            prompt: "consent"
          }
        }
      });
      if (error) {
        $("authError").textContent = error.message;
        authGoogleBtn.disabled = false;
      }
    } catch (err) {
      $("authError").textContent = err.message || "Failed to start Google sign-in.";
      authGoogleBtn.disabled = false;
    }
  });
}

// The worker can refresh tokens while the WebView is suspended. Re-check on
// every resume so supabase-js adopts the native copy instead of trying to
// refresh with a rotated-out token.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && androidSessionReady) {
    adoptNativeSession().catch(() => {});
  }
});
window.addEventListener("focus", () => {
  if (androidSessionReady) adoptNativeSession().catch(() => {});
});

// ---------- Returning from Google ----------
// Supabase hands the result back in the URL: the session in the hash (implicit)
// or a ?code= (PKCE), and a failure as #error=…&error_description=… . A failure
// used to be deleted without a word, so a phone that came back from Google with
// nothing looked like a dead end on a blank page.
function readAuthReturnParams() {
  // Connecting Gmail comes back on this same URL with Google's token. That one
  // belongs to the Gmail connector, so the session restore must not read it as
  // a Supabase sign-in, report it as empty, or strip it before Mail sees it.
  if (typeof window.MailGmail?.isAuthReturn === "function" && window.MailGmail.isAuthReturn(window.location.href)) {
    return { error: "", description: "", hasToken: false, hasCode: false };
  }
  const parse = (raw) => {
    try { return new URLSearchParams(String(raw || "").replace(/^[#?]/, "")); }
    catch (_) { return new URLSearchParams(); }
  };
  const hash = parse(window.location.hash);
  const search = parse(window.location.search);
  const pick = (key) => hash.get(key) || search.get(key) || "";
  return {
    error: pick("error"),
    description: pick("error_description") || pick("error_code"),
    hasToken: hash.has("access_token"),
    hasCode: Boolean(search.get("code") || hash.get("code")),
  };
}

const OAUTH_ERROR_TEXT = {
  access_denied: "Google sign-in was cancelled or blocked. A school or work account can be blocked by its admin — a personal Gmail account works.",
  server_error: "Google could not finish the sign-in. Try again in a moment.",
  temporarily_unavailable: "Google is temporarily unavailable. Try again in a moment.",
  unauthorized_client: "Google rejected this app's OAuth client. Check it in the Supabase provider settings.",
};

function showAuthMessage(text) {
  const el = $("authError");
  if (el) el.textContent = text;
}

/** supabase-js may still be exchanging tokens after getSession() returns. */
async function waitForAuthSession(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const { data } = await sb.auth.getSession();
    if (data?.session) return data.session;
  }
  return null;
}

(async () => {
  const oauthReturn = readAuthReturnParams();
  // Open the app on the first frame when this device already knows the user.
  const cachedSession = readStoredSession();
  const bootedFromCache = !!cachedSession;
  if (cachedSession) {
    try {
      onSignedIn(cachedSession);
    } catch (error) {
      console.warn("Could not restore the cached session:", error);
    }
  }
  // The boot cover must never stick, however this turns out.
  setTimeout(markBootDone, 8000);
  try {
    await adoptNativeSession();
  } finally {
    androidSessionReady = true;
  }
  const { data } = await sb.auth.getSession();
  if (data?.session) {
    pushSessionToAndroid(data.session);
    onSignedIn(data.session);
  } else if (oauthReturn.hasToken || oauthReturn.hasCode) {
    const late = await waitForAuthSession(5000);
    if (late) {
      pushSessionToAndroid(late);
      onSignedIn(late);
    } else {
      showAuthMessage(
        oauthReturn.description
          ? "Google sign-in did not finish: " + oauthReturn.description
          : "Google sent you back without a session. Try again; if it keeps happening, clear this site's data and sign in once more."
      );
      showAuthScreen();
    }
  } else if (oauthReturn.error) {
    showAuthMessage(
      OAUTH_ERROR_TEXT[oauthReturn.error]
        || oauthReturn.description
        || ("Google sign-in failed: " + oauthReturn.error)
    );
    showAuthScreen();
  } else if (!bootedFromCache) {
    // No session anywhere: this really is the login screen.
    showAuthScreen();
  }
  // A cached session the server could not confirm (offline, or a token that
  // needs re-signing) keeps the app open on purpose: the local cache is still
  // the user's data, and the sync chip says what is waiting to be sent.

  // Clean OAuth tokens from URL after Google redirect. The message above keeps
  // the reason visible, so removing the hash hides the tokens, not the problem.
  if (window.location.hash && (oauthReturn.hasToken || oauthReturn.error)) {
    setTimeout(() => {
      try {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch (_) {}
    }, 500);
  }
})();
