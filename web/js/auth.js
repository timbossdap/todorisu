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

  if (typeof applyAvatarDisplay === "function") {
    applyAvatarDisplay(currentUser);
  }
  if (typeof mailUpdateRailBadge === "function") mailUpdateRailBadge();
  if (window.MailGraph && typeof window.MailGraph.onSignedIn === "function") {
    window.MailGraph.onSignedIn().catch((error) => console.warn("Outlook restore failed:", error));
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

(async () => {
  try {
    await adoptNativeSession();
  } finally {
    androidSessionReady = true;
  }
  const { data } = await sb.auth.getSession();
  if (data?.session) {
    pushSessionToAndroid(data.session);
    onSignedIn(data.session);
  }

  // Clean OAuth tokens from URL after Google redirect
  if (window.location.hash && (window.location.hash.includes("access_token") || window.location.hash.includes("error"))) {
    setTimeout(() => {
      try {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch (_) {}
    }, 500);
  }
})();
