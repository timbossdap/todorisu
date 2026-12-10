// ============================================================
// MAIL — Gmail provider (real Gmail / Google Workspace mail)
// ============================================================
// A static app cannot speak IMAP, so this talks to the Gmail REST API over
// HTTPS using Google Identity Services' token model. The Google OAuth client
// is a public web client: no client secret is stored here, and tokens are kept
// per signed-in Mizusuite account in localStorage. Google access tokens last
// about an hour; GIS renews them silently while the Google session is alive.
const MAIL_GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAIL_GMAIL_USERINFO = "https://www.googleapis.com/oauth2/v3/userinfo";
const MAIL_GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];
const MAIL_GMAIL_TOKENS_PREFIX = "tasks_mail_gmail_tokens_";
const MAIL_GMAIL_ACCOUNTS_PREFIX = "tasks_mail_gmail_accounts_";
const MAIL_GMAIL_CLIENT_ID_KEY = "tasks_mail_gmail_client_id";
const MAIL_GMAIL_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAIL_GMAIL_PAGE_SIZE = 30;
// Gmail has no Logins label, so that folder is built with a server-side search
// and the results are classified again in the browser.
const MAIL_GMAIL_LOGIN_QUERY = [
  '"security alert"',
  '"security code"',
  '"security notice"',
  '"security activity"',
  '"verification code"',
  '"verification link"',
  '"login code"',
  '"login attempt"',
  '"new login"',
  '"new sign-in"',
  '"sign-in attempt"',
  '"password reset"',
  '"password was changed"',
  '"reset your password"',
  '"account recovery"',
  '"account was recovered"',
  '"recovery contact"',
  '"recovery code"',
  '"recovery email"',
  '"recovery phone"',
  '"2-step"',
  '"two-factor"',
  '"new device"',
  '"suspicious sign-in"',
  '"confirm your email"',
  '"confirm your account"',
  '"verify your email"',
  '"verify your account"',
  '"one-time code"',
  '"one-time password"',
  '"authentication code"',
  '"access code"',
  'otp',
]
  .map((term) => "subject:" + term)
  .join(" OR ");
const MAIL_GMAIL_LOGIN_PAGE_SIZE = 20;
const MAIL_GMAIL_FOLDERS = [
  { id: "inbox", labelId: "INBOX", label: "Inbox" },
  { id: "drafts", labelId: "DRAFT", label: "Drafts" },
  { id: "sent", labelId: "SENT", label: "Sent" },
  { id: "deleted", labelId: "TRASH", label: "Deleted" },
  { id: "junk", labelId: "SPAM", label: "Junk" },
];

const mailGmailState = {
  tokens: null,
  profile: null,
  accounts: [],
  accountsLoaded: false,
  activeId: null,
  needsReconnect: false,
  session: 0,
  connected: false,
  connecting: false,
  initializedFor: null,
  labelsLoaded: false,
  labelsLoading: null,
  labelMeta: {},
  messages: {},
  allInbox: { messages: [], loaded: false, loading: null, error: "", totals: {}, errors: {} },
  logins: { messages: [], loaded: false, loading: null, error: "", errors: {} },
  loaded: {},
  loading: {},
  errors: {},
  lastSync: 0,
  gisPromise: null,
  silentPromise: null,
  // A token request that is waiting for an answer, and a token that came back
  // from Google on a URL before anything was waiting for it.
  pendingAuth: null,
  pendingReturn: null,
};

function mailGmailFolderSpec(folder) {
  return MAIL_GMAIL_FOLDERS.find((entry) => entry.id === folder) || MAIL_GMAIL_FOLDERS[0];
}

function mailGmailIsClientId(value) {
  return /^\d+(?:-[A-Za-z0-9_-]+)?\.apps\.googleusercontent\.com$/.test(String(value || "").trim());
}

function mailGmailOrigin() {
  return window.location.origin;
}

function mailGmailClientId() {
  let saved = "";
  try {
    saved = localStorage.getItem(MAIL_GMAIL_CLIENT_ID_KEY) || "";
  } catch (error) {
    saved = "";
  }
  if (saved.trim()) return saved.trim();
  if (typeof GOOGLE_CLIENT_ID === "string" && GOOGLE_CLIENT_ID.trim()) {
    return GOOGLE_CLIENT_ID.trim();
  }
  return "";
}

function mailGmailSetClientId(clientId) {
  const value = String(clientId || "").trim();
  try {
    if (value) localStorage.setItem(MAIL_GMAIL_CLIENT_ID_KEY, value);
    else localStorage.removeItem(MAIL_GMAIL_CLIENT_ID_KEY);
  } catch (error) {
    // Storage may be unavailable in private modes; connect still works this
    // session, the ID just has to be entered again after a reload.
  }
  return value;
}

function mailGmailErrorText(error) {
  const raw = (error && error.message) || String(error || "Gmail request failed");
  return raw.replace(/\s+/g, " ").trim().slice(0, 240);
}

function mailGmailShowError(error, tone) {
  const message = mailGmailErrorText(error);
  console.warn("Gmail mail:", error);
  if (typeof showSyncToast === "function") showSyncToast(message, tone || "warning");
  return message;
}

function mailGmailNotify() {
  if (typeof window.mailGmailDidChange === "function") {
    try {
      window.mailGmailDidChange();
    } catch (error) {
      console.warn("Mail refresh after Gmail change failed:", error);
    }
  }
}

function mailGmailBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function mailGmailBase64Url(bytes) {
  return mailGmailBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function mailGmailBase64ToBytes(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function mailGmailDecodeBase64Url(value) {
  try {
    return mailGmailBase64ToBytes(value);
  } catch (error) {
    return new Uint8Array(0);
  }
}

function mailGmailDecodeText(value) {
  if (!value) return "";
  try {
    return new TextDecoder("utf-8").decode(mailGmailBase64ToBytes(value));
  } catch (error) {
    return "";
  }
}

function mailGmailDecodeHeader(value) {
  let text = String(value || "");
  text = text.replace(/=\?utf-8\?B\?([^?]+)\?=/gi, (match, data) => {
    try {
      return new TextDecoder("utf-8").decode(mailGmailBase64ToBytes(data));
    } catch (error) {
      return match;
    }
  });
  text = text.replace(/=\?utf-8\?Q\?([^?]*)\?=/gi, (match, data) => {
    try {
      return decodeURIComponent(data.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, "%$1"));
    } catch (error) {
      return match;
    }
  });
  return text;
}

function mailGmailHeaders(raw) {
  const headers = {};
  const list = raw && raw.payload && raw.payload.headers;
  (list || []).forEach((header) => {
    if (header && header.name) {
      headers[String(header.name).toLowerCase()] = mailGmailDecodeHeader(header.value || "");
    }
  });
  return headers;
}

function mailGmailParseAddress(value) {
  const text = String(value || "").trim();
  const match = /^(.*?)<([^>]+)>/.exec(text);
  if (match) {
    const name = match[1].trim().replace(/^"|"$/g, "").trim();
    return { name, email: match[2].trim() };
  }
  return { name: "", email: text };
}

function mailGmailWrapBase64(value) {
  return String(value || "").replace(/.{76}/g, "$&\r\n").trim();
}

function mailGmailEncodeHeader(value) {
  const text = String(value || "").replace(/[\r\n]+/g, " ").trim();
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(text)) return text;
  return "=?UTF-8?B?" + mailGmailBase64(new TextEncoder().encode(text)) + "?=";
}

function mailGmailSafeHeader(value) {
  return String(value || "").replace(/[\r\n"]/g, " ").trim();
}

function mailGmailFileBytes(file) {
  if (file && typeof file.arrayBuffer === "function") {
    return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result || new ArrayBuffer(0)));
    reader.onerror = () => reject(new Error("Could not read " + (file && file.name ? file.name : "an attachment")));
    reader.readAsArrayBuffer(file);
  });
}

function mailGmailUserId() {
  return currentUser && currentUser.id ? currentUser.id : null;
}

function mailGmailNormalizeAccount(account) {
  if (!account) return null;
  const id = String(account.id || account.sub || account.email || "").trim();
  const email = String(account.email || "").trim();
  if (!id) return null;
  return {
    id,
    email,
    name: String(account.name || email || "Gmail").trim(),
  };
}

function mailGmailIndexKey() {
  const userId = mailGmailUserId();
  return userId ? MAIL_GMAIL_ACCOUNTS_PREFIX + userId : null;
}

// Tokens are per mailbox, so connecting a second account leaves the first one
// signed in.
function mailGmailTokenKey(accountId) {
  const userId = mailGmailUserId();
  const id = String(accountId || "").trim();
  if (!userId || !id) return null;
  return MAIL_GMAIL_TOKENS_PREFIX + userId + "_" + id;
}

function mailGmailReadIndex() {
  const key = mailGmailIndexKey();
  const empty = { activeId: null, accounts: [] };
  if (!key) return empty;
  let raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(key) || "null");
  } catch (error) {
    raw = null;
  }
  const accounts = (raw && Array.isArray(raw.accounts) ? raw.accounts : [])
    .map(mailGmailNormalizeAccount)
    .filter(Boolean);
  const wanted = raw && raw.activeId;
  const activeId = accounts.some((account) => account.id === wanted)
    ? wanted
    : accounts.length
      ? accounts[0].id
      : null;
  return { activeId, accounts };
}

function mailGmailWriteIndex(accounts, activeId) {
  const key = mailGmailIndexKey();
  const list = (accounts || []).map(mailGmailNormalizeAccount).filter(Boolean);
  const active = list.some((account) => account.id === activeId)
    ? activeId
    : list.length
      ? list[0].id
      : null;
  if (key) {
    try {
      localStorage.setItem(key, JSON.stringify({ activeId: active, accounts: list }));
    } catch (error) {
      // Private modes can refuse storage; the accounts still work this session.
    }
  }
  mailGmailState.accounts = list;
  mailGmailState.activeId = active;
  return { activeId: active, accounts: list };
}

// Builds before multiple accounts kept one signed-in mailbox under a single
// key. Move it into the list so connecting another account does not drop it.
function mailGmailMigrateLegacyAccount() {
  const userId = mailGmailUserId();
  if (!userId) return;
  const legacyKey = MAIL_GMAIL_TOKENS_PREFIX + userId;
  let legacy = null;
  try {
    legacy = JSON.parse(localStorage.getItem(legacyKey) || "null");
  } catch (error) {
    legacy = null;
  }
  if (!legacy || !legacy.access_token) return;
  const account = mailGmailNormalizeAccount(legacy.account || {});
  const index = mailGmailReadIndex();
  if (account && !index.accounts.some((entry) => entry.id === account.id)) {
    index.accounts.push(account);
  }
  const targetKey = account ? mailGmailTokenKey(account.id) : null;
  try {
    if (targetKey) localStorage.setItem(targetKey, JSON.stringify(legacy));
    localStorage.removeItem(legacyKey);
  } catch (error) {}
  mailGmailWriteIndex(index.accounts, index.activeId || (account && account.id));
}

function mailGmailEnsureAccounts() {
  if (!mailGmailState.accountsLoaded) {
    mailGmailMigrateLegacyAccount();
    const index = mailGmailReadIndex();
    mailGmailState.accounts = index.accounts;
    mailGmailState.activeId = index.activeId;
    mailGmailState.accountsLoaded = true;
  }
  return mailGmailState.accounts;
}

function mailGmailAccountMeta(accountId) {
  mailGmailEnsureAccounts();
  const id = accountId || mailGmailState.activeId;
  return mailGmailState.accounts.find((account) => account.id === id) || null;
}

function mailGmailLoadStoredTokens(accountId) {
  const key = mailGmailTokenKey(accountId);
  if (!key) return null;
  let tokens = null;
  try {
    tokens = JSON.parse(localStorage.getItem(key) || "null");
  } catch (error) {
    tokens = null;
  }
  if (!tokens || !tokens.access_token) return null;
  if (tokens.client_id && tokens.client_id !== mailGmailClientId()) {
    try { localStorage.removeItem(key); } catch (error) {}
    return null;
  }
  return tokens;
}

function mailGmailLoadTokens() {
  return mailGmailState.activeId ? mailGmailLoadStoredTokens(mailGmailState.activeId) : null;
}

function mailGmailStoreTokens(tokenResponse, accountId) {
  const id = accountId || mailGmailState.activeId;
  const previous =
    (id && id === mailGmailState.activeId ? mailGmailState.tokens : null) ||
    (id ? mailGmailLoadStoredTokens(id) : null) ||
    {};
  const tokens = {
    access_token: tokenResponse.access_token,
    expires_at: Date.now() + (Number(tokenResponse.expires_in) || 3600) * 1000 - 60000,
    scope: tokenResponse.scope || previous.scope || MAIL_GMAIL_SCOPES.join(" "),
    client_id: mailGmailClientId(),
  };
  if (id && id === mailGmailState.activeId) mailGmailState.tokens = tokens;
  const key = id ? mailGmailTokenKey(id) : null;
  if (key) {
    try {
      localStorage.setItem(key, JSON.stringify(tokens));
    } catch (error) {
      mailGmailShowError("This browser could not remember the Gmail session", "warning");
    }
  }
  return tokens;
}

function mailGmailRememberAccount(account) {
  const meta = mailGmailNormalizeAccount(account);
  if (!meta) return null;
  mailGmailEnsureAccounts();
  const accounts = mailGmailState.accounts.slice();
  const index = accounts.findIndex((entry) => entry.id === meta.id);
  if (index === -1) accounts.push(meta);
  else accounts[index] = { ...accounts[index], ...meta };
  mailGmailWriteIndex(accounts, mailGmailState.activeId || meta.id);
  return meta;
}

function mailGmailResetUnifiedInbox() {
  mailGmailState.allInbox = { messages: [], loaded: false, loading: null, error: "", totals: {}, errors: {} };
}

function mailGmailResetLogins() {
  mailGmailState.logins = { messages: [], loaded: false, loading: null, error: "", errors: {} };
}

function mailGmailResetMailboxState() {
  mailGmailResetUnifiedInbox();
  mailGmailResetLogins();
  mailGmailState.labelMeta = {};
  mailGmailState.messages = {};
  mailGmailState.loaded = {};
  mailGmailState.loading = {};
  mailGmailState.errors = {};
  mailGmailState.labelsLoaded = false;
  mailGmailState.labelsLoading = null;
  mailGmailState.silentPromise = null;
  mailGmailState.lastSync = 0;
}

// Drops the tokens for the active mailbox but keeps the account in the list, so
// the sidebar can offer a reconnect instead of silently forgetting it.
function mailGmailClearActiveSession() {
  const key = mailGmailTokenKey(mailGmailState.activeId);
  if (key) {
    try { localStorage.removeItem(key); } catch (error) {}
  }
  mailGmailState.tokens = null;
  mailGmailState.connected = false;
  mailGmailState.needsReconnect = !!mailGmailState.activeId;
  mailGmailResetMailboxState();
}

// Kept for callers that only want the provider to stop using the current
// tokens; the account list itself is managed by connect/remove.
function mailGmailClearTokens(options = {}) {
  const key = mailGmailTokenKey(mailGmailState.activeId);
  if (key) {
    try { localStorage.removeItem(key); } catch (error) {}
  }
  if (!options.keepSession) {
    mailGmailState.tokens = null;
    mailGmailState.connected = false;
    mailGmailState.profile = null;
  }
  mailGmailResetMailboxState();
}

function mailGmailExpireSession(message) {
  mailGmailClearTokens();
  // Keep the account listed and surface the reconnect card instead of leaving
  // the UI in a permanent "Connecting" state.
  mailGmailState.needsReconnect = !!mailGmailState.activeId;
  mailGmailNotify();
  if (typeof showSyncToast === "function") {
    showSyncToast(message || "Gmail session expired — reconnect it from Mail", "warning");
  }
}

// ---------- Google Identity Services ----------
function mailGmailGisReady() {
  return !!(window.google && window.google.accounts && window.google.accounts.oauth2);
}

function mailGmailLoadGis() {
  if (mailGmailGisReady()) return Promise.resolve();
  if (mailGmailState.gisPromise) return mailGmailState.gisPromise;
  mailGmailState.gisPromise = new Promise((resolve, reject) => {
    const loaded = () => {
      if (mailGmailGisReady()) resolve();
      else {
        mailGmailState.gisPromise = null;
        reject(new Error("Google sign-in loaded but did not start — reload the page and try again."));
      }
    };
    const failed = () => {
      mailGmailState.gisPromise = null;
      reject(new Error("Could not load Google sign-in. Check your connection and try again."));
    };
    const existing = document.querySelector('script[data-mail-gis="1"]') ||
      [...document.scripts].find((script) => /accounts\.google\.com\/gsi\/client/.test(script.src || ""));
    if (existing) {
      if (mailGmailGisReady()) {
        resolve();
        return;
      }
      existing.addEventListener("load", loaded, { once: true });
      existing.addEventListener("error", failed, { once: true });
      // The script may have started loading before this listener was attached,
      // and its load/error event may already have fired.
      setTimeout(() => {
        if (mailGmailGisReady()) resolve();
        else {
          mailGmailState.gisPromise = null;
          reject(new Error("Could not load Google sign-in. Check your connection and try again."));
        }
      }, 8000);
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.dataset.mailGis = "1";
    script.onload = loaded;
    script.onerror = failed;
    document.head.appendChild(script);
  });
  return mailGmailState.gisPromise;
}

function mailGmailOAuthMessage(type, description) {
  const code = String(type || "").toLowerCase();
  if (code === "popup_closed") return "Google sign-in was closed before it finished.";
  if (code === "popup_failed_to_open") {
    return "Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.";
  }
  if (code === "access_denied") {
    return "Google did not grant access. If this is a school or work account, an admin may have blocked third-party apps.";
  }
  if (code === "admin_policy_enforced") {
    return "Your Google Workspace admin has blocked this app. Ask IT to allow Gmail access for it.";
  }
  if (code === "interaction_required" || code === "login_required") {
    return "Google needs you to sign in again.";
  }
  if (code === "invalid_client") {
    return "Google rejected that OAuth client ID. Check it in the Mail setup dialog.";
  }
  return String(description || type || "Google sign-in did not finish").slice(0, 240);
}

// ---------- Where the token comes back ----------
// Google can answer a token request in three places: the Identity Services
// callback (desktop popup), the address bar of this page (Android hands the
// sign-in window's last URL to the app), or not at all. The last two used to be
// dropped, which is why a phone finished 2FA and then sat on an empty page.
const MAIL_GMAIL_PENDING_KEY = "tasks_mail_gmail_pending_connect";

function mailGmailMarkPendingConnect(active) {
  try {
    if (active) localStorage.setItem(MAIL_GMAIL_PENDING_KEY, String(Date.now()));
    else localStorage.removeItem(MAIL_GMAIL_PENDING_KEY);
  } catch (error) {
    // Private modes can refuse storage; the flow still works in one page life.
  }
}

function mailGmailPendingConnect() {
  try {
    const started = Number(localStorage.getItem(MAIL_GMAIL_PENDING_KEY) || 0);
    // A tab left open overnight should not claim a stray URL hours later.
    return !!started && Date.now() - started < 30 * 60 * 1000;
  } catch (error) {
    return false;
  }
}

/**
 * Reads a token request's answer out of a URL. Returns null for anything that
 * is not this module's, so a Supabase session coming back with the same shape
 * is left to auth.js.
 */
function mailGmailParseAuthReturn(raw) {
  const text = String(raw || "");
  if (!text) return null;
  const cut = text.search(/[#?]/);
  if (cut === -1) return null;
  let values;
  try {
    values = new URLSearchParams(text.slice(cut + 1));
  } catch (error) {
    return null;
  }
  const accessToken = values.get("access_token") || "";
  const error = values.get("error") || "";
  if (!accessToken && !error) return null;
  const scope = values.get("scope") || "";
  // A Supabase sign-in returns a refresh token and no Gmail scope; a Gmail
  // token is the opposite. An error has no scope to check, so it only counts
  // while this device says a Gmail connect is in flight.
  const gmailScoped = /gmail/i.test(scope) && !values.get("refresh_token");
  if (!gmailScoped && !(error && mailGmailPendingConnect())) return null;
  return {
    access_token: accessToken,
    scope,
    expires_in: Number(values.get("expires_in")) || 3600,
    error,
    error_description: values.get("error_description") || "",
  };
}

/** Finishes a request that is waiting, or parks the token until sign-in is ready. */
function mailGmailDeliverAuthReturn(raw) {
  const payload = mailGmailParseAuthReturn(raw);
  if (!payload) return "ignored";
  if (mailGmailState.pendingAuth) {
    mailGmailState.pendingAuth.resolve(payload);
    return "resolved";
  }
  mailGmailState.pendingReturn = payload;
  mailGmailMarkPendingConnect(false);
  if (currentUser) {
    mailGmailConsumePendingReturn().catch(() => {});
  }
  return "queued";
}

/** The sign-in window was dismissed without finishing. */
function mailGmailDeliverAuthCancel() {
  mailGmailMarkPendingConnect(false);
  if (mailGmailState.pendingAuth) {
    mailGmailState.pendingAuth.fail("popup_closed", "");
    return "resolved";
  }
  return "ignored";
}

function mailGmailRequestToken(mode, hint) {
  return mailGmailLoadGis().then(
    () =>
      new Promise((resolve, reject) => {
        if (!mailGmailGisReady()) {
          reject(new Error("Google sign-in is unavailable in this browser."));
          return;
        }
        let settled = false;
        const done = (fn, value) => {
          if (settled) return;
          settled = true;
          mailGmailState.pendingAuth = null;
          fn(value);
        };
        // Only a window the person opened can be answered from outside; a
        // silent renewal must not be finished by a stray URL.
        const interactive = mode !== "silent";
        const fail = (code, description) => {
          const error = new Error(mailGmailOAuthMessage(code, description));
          error.code = String(code || "").toLowerCase();
          done(reject, error);
        };
        // On a phone the sign-in window is a WebView the app owns, so nothing
        // is posted back to window.opener. The app forwards the window's last
        // URL here instead, and either route finishes this same request.
        if (interactive) {
          mailGmailState.pendingAuth = {
            resolve: (payload) => {
              if (!payload || payload.error) {
                fail(payload ? payload.error : "popup_closed", payload && payload.error_description);
                return;
              }
              if (!payload.access_token) {
                done(reject, new Error("Google did not return an access token."));
                return;
              }
              done(resolve, payload);
            },
            fail,
          };
        }
        try {
          const config = {
            client_id: mailGmailClientId(),
            scope: MAIL_GMAIL_SCOPES.join(" "),
            ux_mode: "popup",
            callback: (response) => {
              if (response && response.error) {
                fail(response.error, response.error_description);
                return;
              }
              if (!response || !response.access_token) {
                done(reject, new Error("Google did not return an access token."));
                return;
              }
              done(resolve, response);
            },
            error_callback: (error) => {
              fail(error && error.type, error && error.message);
            },
          };
          // The hint keeps a silent renewal on the mailbox the user picked when
          // several Google accounts are signed in to the browser.
          if (hint) config.hint = hint;
          const client = window.google.accounts.oauth2.initTokenClient(config);
          client.requestAccessToken(mode === "silent" ? { prompt: "" } : { prompt: "select_account" });
        } catch (error) {
          done(reject, error);
        }
      })
  );
}

function mailGmailSilentToken(hint) {
  if (!hint && mailGmailState.silentPromise) return mailGmailState.silentPromise;
  const promise = mailGmailRequestToken("silent", hint);
  if (!hint) {
    mailGmailState.silentPromise = promise;
    const clear = () => {
      if (mailGmailState.silentPromise === promise) mailGmailState.silentPromise = null;
    };
    promise.then(clear, clear);
  }
  return promise;
}

async function mailGmailAccessToken(forceRefresh) {
  const tokens = mailGmailState.tokens;
  if (!tokens || !tokens.access_token) throw new Error("Gmail is not connected");
  if (!forceRefresh && Number(tokens.expires_at) > Date.now() + 120000) {
    return tokens.access_token;
  }
  // Name the mailbox being renewed: with several Google sessions signed in,
  // a bare silent request can hand back the browser's default account.
  const active = mailGmailState.profile || mailGmailAccountMeta();
  const response = await mailGmailSilentToken(active && active.email ? active.email : "");
  const next = mailGmailStoreTokens(response);
  if (!next) throw new Error("Gmail session could not be saved");
  return next.access_token;
}

// A token for any connected mailbox, not just the active one, so "All
// inboxes" can read several accounts side by side.
async function mailGmailAccessTokenFor(account, forceRefresh) {
  if (!account || !account.id) throw new Error("Gmail is not connected");
  const stored =
    account.id === mailGmailState.activeId && mailGmailState.tokens
      ? mailGmailState.tokens
      : mailGmailLoadStoredTokens(account.id);
  if (!stored || !stored.access_token) {
    throw new Error("Sign in to " + (account.email || "this account") + " again from the account menu.");
  }
  if (!forceRefresh && Number(stored.expires_at) > Date.now() + 120000) {
    return stored.access_token;
  }
  const response = await mailGmailSilentToken(account.email || "");
  const next = mailGmailStoreTokens(response, account.id);
  if (!next) throw new Error("Gmail session could not be saved");
  return next.access_token;
}

async function mailGmailRequest(path, options = {}, retried = false, account = null) {
  const token = account
    ? await mailGmailAccessTokenFor(account, !!options.forceRefresh)
    : await mailGmailAccessToken(!!options.forceRefresh);
  const headers = { Authorization: "Bearer " + token };
  const init = { method: options.method || "GET", headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(MAIL_GMAIL_API + path, init);
  if (response.status === 401 && !retried) {
    try {
      if (account) await mailGmailAccessTokenFor(account, true);
      else await mailGmailAccessToken(true);
    } catch (error) {
      if (!account) mailGmailExpireSession();
      throw error;
    }
    return mailGmailRequest(path, { ...options, forceRefresh: false }, true, account);
  }
  if (response.status === 204) return null;
  const text = await response.text().catch(() => "");
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (error) { data = null; }
  }
  if (!response.ok) {
    const error = new Error(mailGmailApiError(response, data));
    error.status = response.status;
    error.code = data && data.error ? data.error.status || data.error.code : null;
    throw error;
  }
  return data;
}

function mailGmailApiError(response, data) {
  const error = data && data.error;
  const detail = error && error.errors && error.errors[0];
  const reason = detail && detail.reason;
  if (response.status === 401) return "Gmail sign-in expired — reconnect it from Mail";
  if (reason === "accessNotConfigured") {
    return "The Gmail API is not enabled in your Google Cloud project.";
  }
  if (reason === "insufficientPermissions") {
    return "Gmail permissions are missing — disconnect and connect Gmail again.";
  }
  if (reason === "userRateLimitExceeded" || reason === "rateLimitExceeded" || response.status === 429) {
    return "Gmail is rate-limiting requests — try again in a moment.";
  }
  if (error && error.message) return error.message;
  return response.statusText || "Gmail request failed";
}

async function mailGmailFetchProfile(accessTokenOverride) {
  let token = accessTokenOverride || (await mailGmailAccessToken(false));
  let response = await fetch(MAIL_GMAIL_USERINFO, {
    headers: { Authorization: "Bearer " + token },
  });
  if (response.status === 401) {
    // A just-issued token cannot be renewed from the active account, so a
    // failed call with an override means the new sign-in itself was rejected.
    if (accessTokenOverride) throw new Error("Google rejected the new sign-in — try connecting again");
    token = await mailGmailAccessToken(true);
    response = await fetch(MAIL_GMAIL_USERINFO, {
      headers: { Authorization: "Bearer " + token },
    });
  }
  if (!response.ok) throw new Error("Could not read the connected Google account");
  const data = await response.json().catch(() => ({}));
  return {
    id: String(data.sub || data.email || ""),
    name: data.name || data.email || "Gmail",
    email: data.email || "",
    picture: data.picture || "",
  };
}

// ---------- Cache helpers ----------
function mailGmailFolderMeta(folder) {
  if (folder === "logins") return mailGmailLoginsMeta();
  return mailGmailState.labelMeta[folder] || null;
}

function mailGmailFolderMessages(folder) {
  if (folder === "logins") return mailGmailState.logins.messages || [];
  return mailGmailState.messages[folder] || [];
}

function mailGmailFolderBadge(folder) {
  const meta = mailGmailFolderMeta(folder);
  if (folder === "logins") {
    return meta ? meta.unread : mailGmailFolderMessages("logins").filter((message) => !message.read).length;
  }
  if (folder === "inbox") {
    return meta ? meta.unread : mailGmailFolderMessages("inbox").filter((message) => !message.read).length;
  }
  if (folder === "drafts") {
    return meta ? meta.total : mailGmailFolderMessages("drafts").length;
  }
  if (folder === "deleted") {
    return meta ? meta.total : mailGmailFolderMessages("deleted").length;
  }
  if (folder === "junk") {
    return meta ? meta.unread : mailGmailFolderMessages("junk").filter((message) => !message.read).length;
  }
  return 0;
}

function mailGmailUnreadCount() {
  const meta = mailGmailFolderMeta("inbox");
  return meta ? meta.unread : mailGmailFolderMessages("inbox").filter((message) => !message.read).length;
}

function mailGmailAdjustFolder(folder, deltaTotal, deltaUnread) {
  const meta = mailGmailState.labelMeta[folder];
  if (!meta) return;
  meta.total = Math.max(0, (Number(meta.total) || 0) + deltaTotal);
  meta.unread = Math.max(0, (Number(meta.unread) || 0) + (deltaUnread || 0));
}

function mailGmailFolderState(folder) {
  if (folder === "logins") return mailGmailLoginsState();
  return {
    loaded: !!mailGmailState.loaded[folder],
    loading: !!mailGmailState.loading[folder],
    error: mailGmailState.errors[folder] || "",
  };
}

function mailGmailFind(id) {
  const unified = (mailGmailState.allInbox.messages || []).find((message) => message.id === id);
  if (unified) return unified;
  const login = (mailGmailState.logins.messages || []).find((message) => message.id === id);
  if (login) return login;
  for (const folder of Object.keys(mailGmailState.messages)) {
    const found = (mailGmailState.messages[folder] || []).find((message) => message.id === id);
    if (found) return found;
  }
  return null;
}

async function mailGmailLoadLabels(force) {
  if (mailGmailState.labelsLoading) return mailGmailState.labelsLoading;
  if (mailGmailState.labelsLoaded && !force) return mailGmailState.labelMeta;
  const session = mailGmailState.session;
  const promise = mailGmailRequest("/labels")
    .then((data) => {
      // A mailbox switch while this was in flight must not feed the new
      // account's folder counts with the old account's numbers.
      if (session !== mailGmailState.session) return mailGmailState.labelMeta;
      const meta = {};
      (data && data.labels ? data.labels : []).forEach((label) => {
        const known = MAIL_GMAIL_FOLDERS.find((entry) => entry.labelId === label.id);
        if (!known) return;
        meta[known.id] = {
          id: label.id,
          displayName: label.name || known.label,
          total: Number(label.messagesTotal) || 0,
          unread: Number(label.messagesUnread) || 0,
        };
      });
      mailGmailState.labelMeta = meta;
      mailGmailState.labelsLoaded = true;
      mailGmailState.lastSync = Date.now();
      mailGmailState.errors.labels = "";
      mailGmailNotify();
      return meta;
    })
    .catch((error) => {
      if (session === mailGmailState.session) mailGmailState.errors.labels = mailGmailErrorText(error);
      throw error;
    })
    .finally(() => {
      if (mailGmailState.labelsLoading === promise) mailGmailState.labelsLoading = null;
    });
  mailGmailState.labelsLoading = promise;
  return promise;
}

// ---------- Messages ----------
async function mailGmailFetchMetadata(id, account) {
  const params = new URLSearchParams({ format: "metadata" });
  ["Subject", "From", "To", "Date", "List-Unsubscribe", "Precedence"].forEach((header) =>
    params.append("metadataHeaders", header)
  );
  return mailGmailRequest(
    `/messages/${encodeURIComponent(id)}?${params.toString()}`,
    {},
    false,
    account || null
  );
}

function mailGmailMapMessage(raw, folder, draftId) {
  const headers = mailGmailHeaders(raw);
  const from = mailGmailParseAddress(headers.from);
  const labelIds = Array.isArray(raw.labelIds) ? raw.labelIds : [];
  const internal = Number(raw.internalDate);
  const headerDate = headers.date ? new Date(headers.date) : null;
  const date =
    Number.isFinite(internal) && internal > 0
      ? new Date(internal).toISOString()
      : headerDate && !Number.isNaN(headerDate.getTime())
        ? headerDate.toISOString()
        : new Date().toISOString();
  return {
    id: raw.id,
    folder,
    remote: true,
    gmailMessage: true,
    gmailDraftId: draftId || null,
    gmailPromotions: labelIds.includes("CATEGORY_PROMOTIONS"),
    inInbox: labelIds.includes("INBOX"),
    listUnsubscribe: !!headers["list-unsubscribe"],
    precedence: headers.precedence || "",
    fromName: from.name || from.email || "Unknown sender",
    fromEmail: from.email || "",
    to: headers.to || "",
    subject: headers.subject || "(no subject)",
    body: "",
    preview: raw.snippet || "",
    date,
    read: folder === "sent" || folder === "drafts" ? true : !labelIds.includes("UNREAD"),
    starred: labelIds.includes("STARRED"),
    attachments: [],
    hasAttachments: false,
    bodyLoaded: false,
    isDraft: folder === "drafts",
    webLink: raw.id ? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(raw.id)}` : "",
    hydrating: null,
    bodyError: "",
  };
}

async function mailGmailMapPool(items, worker, limit) {
  const results = new Array(items.length).fill(null);
  const errors = [];
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  const runners = [];
  const count = Math.max(1, Math.min(limit || 5, items.length));
  for (let i = 0; i < count; i += 1) runners.push(run());
  await Promise.all(runners);
  if (!results.some(Boolean) && errors.length) throw errors[0];
  return results.filter(Boolean);
}

async function mailGmailFetchFolder(folder) {
  if (folder === "drafts") {
    const data = await mailGmailRequest(`/drafts?maxResults=${MAIL_GMAIL_PAGE_SIZE}`);
    const drafts = (data && data.drafts ? data.drafts : []).filter(
      (draft) => draft && draft.message && draft.message.id
    );
    return mailGmailMapPool(drafts, async (draft) => {
      const raw = await mailGmailFetchMetadata(draft.message.id);
      return mailGmailMapMessage(raw, folder, draft.id);
    });
  }
  const spec = mailGmailFolderSpec(folder);
  const spamTrash = folder === "deleted" || folder === "junk" ? "&includeSpamTrash=true" : "";
  const data = await mailGmailRequest(
    `/messages?labelIds=${encodeURIComponent(spec.labelId)}&maxResults=${MAIL_GMAIL_PAGE_SIZE}${spamTrash}`
  );
  const refs = (data && data.messages ? data.messages : []).filter((ref) => ref && ref.id);
  const messages = await mailGmailMapPool(refs, async (ref) => {
    const raw = await mailGmailFetchMetadata(ref.id);
    return mailGmailMapMessage(raw, folder);
  });
  // Login alerts get their own folder; keeping them out of the Inbox here
  // means both the list and All inboxes stay focused on normal mail.
  return folder === "inbox" ? messages.filter((message) => !mailIsLoginMessage(message)) : messages;
}

async function mailGmailLoadMessages(folder, force) {
  if (folder === "logins") return mailGmailLoadLogins(force);
  if (mailGmailState.loading[folder]) return mailGmailState.loading[folder];
  if (mailGmailState.loaded[folder] && !force) return mailGmailState.messages[folder] || [];
  const session = mailGmailState.session;
  const promise = mailGmailFetchFolder(folder)
    .then((messages) => {
      if (session !== mailGmailState.session) return messages;
      mailGmailState.messages[folder] = messages;
      mailGmailState.loaded[folder] = true;
      mailGmailState.errors[folder] = "";
      mailGmailState.lastSync = Date.now();
      mailGmailNotify();
      return messages;
    })
    .catch((error) => {
      if (session !== mailGmailState.session) throw error;
      mailGmailState.loaded[folder] = false;
      mailGmailState.errors[folder] = mailGmailErrorText(error);
      mailGmailShowError(error, "warning");
      throw error;
    })
    .finally(() => {
      if (mailGmailState.loading[folder] === promise) mailGmailState.loading[folder] = null;
    });
  mailGmailState.loading[folder] = promise;
  return promise;
}

function mailGmailWebLink(account, id) {
  return id
    ? "https://mail.google.com/mail/u/?authuser=" +
        encodeURIComponent(account.email || "") +
        "#all/" +
        encodeURIComponent(id)
    : "";
}

function mailGmailAccountMessage(raw, account, prefix, folder) {
  const message = mailGmailMapMessage(raw, folder);
  return {
    ...message,
    id: prefix + ":" + account.id + ":" + raw.id,
    gmailId: raw.id,
    accountId: account.id,
    accountEmail: account.email || "",
    accountName: account.name || "",
    webLink: mailGmailWebLink(account, raw.id),
  };
}

// ---------- All inboxes ----------
function mailGmailUnifiedMessage(raw, account) {
  return mailGmailAccountMessage(raw, account, "all", "inbox");
}

// Fetches one account's inbox with that account's own token. A failure here is
// kept per account so the other inboxes still appear.
async function mailGmailFetchAccountInbox(account) {
  const list = await mailGmailRequest(
    `/messages?labelIds=INBOX&maxResults=${Math.min(MAIL_GMAIL_PAGE_SIZE, 20)}`,
    {},
    false,
    account
  );
  const refs = (list && list.messages ? list.messages : []).filter((ref) => ref && ref.id);
  const [rawMessages, label] = await Promise.all([
    mailGmailMapPool(refs, (ref) => mailGmailFetchMetadata(ref.id, account)),
    mailGmailRequest("/labels/INBOX", {}, false, account).catch(() => null),
  ]);
  const messages = rawMessages
    .map((raw) => mailGmailUnifiedMessage(raw, account))
    .filter((message) => !mailIsLoginMessage(message));
  return {
    messages,
    total: label && Number.isFinite(Number(label.messagesTotal)) ? Number(label.messagesTotal) : messages.length,
    unread:
      label && Number.isFinite(Number(label.messagesUnread))
        ? Number(label.messagesUnread)
        : messages.filter((message) => !message.read).length,
  };
}

function mailGmailAllInboxMeta() {
  const totals = mailGmailState.allInbox.totals || {};
  return Object.keys(totals).reduce(
    (acc, id) => {
      acc.total += Number(totals[id].total) || 0;
      acc.unread += Number(totals[id].unread) || 0;
      return acc;
    },
    { total: 0, unread: 0 }
  );
}

function mailGmailAllInboxState() {
  const state = mailGmailState.allInbox;
  return {
    loaded: !!state.loaded,
    loading: !!state.loading,
    error: state.error || "",
    errors: { ...(state.errors || {}) },
  };
}

function mailGmailLoadAllInbox(force) {
  const state = mailGmailState.allInbox;
  if (state.loading) return state.loading;
  if (state.loaded && !force) return Promise.resolve(state.messages);
  if (!mailGmailState.connected) return Promise.resolve([]);
  const session = mailGmailState.session;
  const accounts = mailGmailEnsureAccounts().slice();
  const promise = Promise.all(
    accounts.map(async (account) => {
      try {
        return { account, ...(await mailGmailFetchAccountInbox(account)) };
      } catch (error) {
        return {
          account,
          messages: [],
          total: 0,
          unread: 0,
          error: (account.email ? account.email + ": " : "") + mailGmailErrorText(error),
        };
      }
    })
  )
    .then((results) => {
      if (session !== mailGmailState.session) return state.messages;
      const messages = [];
      const totals = {};
      const errors = {};
      results.forEach((result) => {
        messages.push(...result.messages);
        totals[result.account.id] = { total: result.total, unread: result.unread };
        if (result.error) errors[result.account.id] = result.error;
      });
      messages.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
      state.messages = messages;
      state.totals = totals;
      state.errors = errors;
      state.error =
        accounts.length && Object.keys(errors).length === accounts.length
          ? Object.values(errors)[0]
          : "";
      state.loaded = true;
      mailGmailNotify();
      return messages;
    })
    .catch((error) => {
      if (session !== mailGmailState.session) throw error;
      state.loaded = false;
      state.error = mailGmailErrorText(error);
      mailGmailShowError(error, "warning");
      throw error;
    })
    .finally(() => {
      if (state.loading === promise) state.loading = null;
    });
  state.loading = promise;
  return promise;
}

// ---------- Logins ----------
function mailGmailLoginMessage(raw, account) {
  const labels = Array.isArray(raw && raw.labelIds) ? raw.labelIds : [];
  // A sent note that happens to mention a password reset is not a login alert.
  if (labels.includes("SENT") || labels.includes("DRAFT")) return null;
  return mailGmailAccountMessage(raw, account, "login", "logins");
}

function mailGmailLoginsMeta() {
  const messages = mailGmailState.logins.messages || [];
  return {
    id: "logins",
    displayName: "Logins",
    total: messages.length,
    unread: messages.filter((message) => !message.read).length,
  };
}

function mailGmailLoginsState() {
  const state = mailGmailState.logins;
  return {
    loaded: !!state.loaded,
    loading: !!state.loading,
    error: state.error || "",
    errors: { ...(state.errors || {}) },
  };
}

function mailGmailLoadLogins(force) {
  const state = mailGmailState.logins;
  if (state.loading) return state.loading;
  if (state.loaded && !force) return Promise.resolve(state.messages);
  if (!mailGmailState.connected) return Promise.resolve([]);
  const session = mailGmailState.session;
  const accounts = mailGmailEnsureAccounts().slice();
  if (!accounts.length) return Promise.resolve([]);
  const promise = Promise.all(
    accounts.map(async (account) => {
      try {
        const params = new URLSearchParams({
          q: MAIL_GMAIL_LOGIN_QUERY,
          maxResults: String(MAIL_GMAIL_LOGIN_PAGE_SIZE),
        });
        const data = await mailGmailRequest(
          `/messages?${params.toString()}`,
          {},
          false,
          account
        );
        const refs = (data && data.messages ? data.messages : []).filter((ref) => ref && ref.id);
        const raws = await mailGmailMapPool(refs, (ref) =>
          mailGmailFetchMetadata(ref.id, account)
        );
        return {
          account,
          messages: raws
            .map((raw) => mailGmailLoginMessage(raw, account))
            .filter((message) => message && mailIsLoginMessage(message)),
        };
      } catch (error) {
        return {
          account,
          messages: [],
          error: (account.email ? account.email + ": " : "") + mailGmailErrorText(error),
        };
      }
    })
  )
    .then((results) => {
      if (session !== mailGmailState.session) return state.messages;
      const messages = [];
      const errors = {};
      results.forEach((result) => {
        messages.push(...result.messages);
        if (result.error) errors[result.account.id] = result.error;
      });
      messages.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
      state.messages = messages;
      state.errors = errors;
      state.error =
        accounts.length && Object.keys(errors).length === accounts.length
          ? Object.values(errors)[0]
          : "";
      state.loaded = true;
      mailGmailNotify();
      return messages;
    })
    .catch((error) => {
      if (session !== mailGmailState.session) throw error;
      state.loaded = false;
      state.error = mailGmailErrorText(error);
      mailGmailShowError(error, "warning");
      throw error;
    })
    .finally(() => {
      if (state.loading === promise) state.loading = null;
    });
  state.loading = promise;
  return promise;
}

// Opens a message from a merged list in place. The active mailbox is left
// alone; reading, starring and moving use the message's own account token, so
// opening account B's mail while account A is selected no longer switches the
// whole Mail view.
async function mailGmailOpenUnified(message) {
  if (!message || !message.accountId) return null;
  const account = mailGmailAccountMeta(message.accountId);
  if (!account) throw new Error("That Gmail account is no longer connected.");
  return message;
}

// ---------- Reading ----------
function mailGmailParsePayload(payload) {
  const state = { html: [], text: [], attachments: [] };
  const walk = (part) => {
    if (!part) return;
    const mime = String(part.mimeType || "").toLowerCase();
    const filename = String(part.filename || "");
    const dispositionHeader = (part.headers || []).find(
      (header) => /^content-disposition$/i.test(header.name || "")
    );
    const disposition = String((dispositionHeader && dispositionHeader.value) || "");
    const attachmentId = part.body && part.body.attachmentId;
    if (filename && attachmentId) {
      // Inline images are referenced by cid from the HTML body; leave them out
      // instead of showing them as downloadable attachments.
      if (/^\s*inline/i.test(disposition)) return;
      state.attachments.push({
        id: attachmentId,
        name: filename,
        type: part.mimeType || "application/octet-stream",
        size: Number(part.body && part.body.size) || 0,
        gmailAttachment: true,
      });
      return;
    }
    if (part.body && part.body.data) {
      if (mime === "text/html") state.html.push(mailGmailDecodeText(part.body.data));
      else if (mime === "text/plain") state.text.push(mailGmailDecodeText(part.body.data));
    }
    (part.parts || []).forEach(walk);
  };
  walk(payload);
  return {
    html: state.html.join(""),
    text: state.text.join("\n\n"),
    attachments: state.attachments,
  };
}

function mailGmailTextToHtml(text) {
  if (typeof mailTextToHtml === "function") return mailTextToHtml(text);
  const escaped = String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `<p>${line}</p>` : "<p><br></p>"))
    .join("");
}

async function mailGmailHydrateIcsText(message) {
  const calendars = (message.attachments || []).filter(
    (attachment) => attachment.gmailAttachment && /\.ics$/i.test(attachment.name || "")
  );
  const account = message.accountId ? mailGmailAccountMeta(message.accountId) : null;
  const gmailId = message.gmailId || message.id;
  await Promise.all(
    calendars.map(async (attachment) => {
      try {
        const data = await mailGmailRequest(
          `/messages/${encodeURIComponent(attachment.gmailMessageId || gmailId)}/attachments/${encodeURIComponent(attachment.id)}`,
          {},
          false,
          account
        );
        attachment.text = mailGmailDecodeText(data && data.data);
      } catch (error) {
        // The event banner and Add to Tasks still work from the subject.
      }
    })
  );
}

async function mailGmailHydrateMessage(message) {
  if (!message || !message.gmailMessage || message.bodyLoaded) return message;
  if (message.hydrating) return message.hydrating;
  const account = message.accountId ? mailGmailAccountMeta(message.accountId) : null;
  const gmailId = message.gmailId || message.id;
  message.hydrating = mailGmailRequest(
    `/messages/${encodeURIComponent(gmailId)}?format=full`,
    {},
    false,
    account
  )
    .then(async (data) => {
      const parsed = mailGmailParsePayload(data && data.payload ? data.payload : {});
      message.body =
        parsed.html ||
        (parsed.text ? mailGmailTextToHtml(parsed.text) : "") ||
        "<p><br></p>";
      message.preview = (data && data.snippet) || message.preview || "";
      message.attachments = parsed.attachments.map((attachment) => ({
        ...attachment,
        gmailMessageId: gmailId,
        accountId: message.accountId || null,
      }));
      message.hasAttachments = message.attachments.length > 0;
      message.bodyLoaded = true;
      message.bodyError = "";
      await mailGmailHydrateIcsText(message);
      message.hydrating = null;
      mailGmailNotify();
      return message;
    })
    .catch((error) => {
      message.hydrating = null;
      message.bodyError = mailGmailErrorText(error);
      mailGmailShowError(error, "warning");
      mailGmailNotify();
      throw error;
    });
  return message.hydrating;
}

async function mailGmailFetchAttachmentFile(attachment) {
  if (!attachment || !attachment.gmailAttachment || !attachment.gmailMessageId) return null;
  const account = attachment.accountId ? mailGmailAccountMeta(attachment.accountId) : null;
  const data = await mailGmailRequest(
    `/messages/${encodeURIComponent(attachment.gmailMessageId)}/attachments/${encodeURIComponent(attachment.id)}`,
    {},
    false,
    account
  );
  const bytes = mailGmailDecodeBase64Url(data && data.data);
  return new File([bytes], attachment.name || "attachment", {
    type: attachment.type || "application/octet-stream",
  });
}

// ---------- Actions ----------
async function mailGmailModify(id, addLabelIds, removeLabelIds, accountId) {
  return mailGmailRequest(
    `/messages/${encodeURIComponent(id)}/modify`,
    {
      method: "POST",
      body: { addLabelIds: addLabelIds || [], removeLabelIds: removeLabelIds || [] },
    },
    false,
    accountId ? mailGmailAccountMeta(accountId) : null
  );
}

function mailGmailAdjustAccountMeta(accountId, deltaTotal, deltaUnread) {
  const meta = accountId ? mailGmailState.allInbox.totals[accountId] : null;
  if (!meta) return;
  meta.total = Math.max(0, (Number(meta.total) || 0) + deltaTotal);
  meta.unread = Math.max(0, (Number(meta.unread) || 0) + (deltaUnread || 0));
}

// Counts only belong to the active mailbox's labels. A message opened from
// All inboxes or Logins may belong to another account, so changing the active
// labels here would corrupt the sidebar numbers.
function mailGmailAdjustSourceMeta(message, deltaTotal, deltaUnread) {
  if (!message.accountId) {
    mailGmailAdjustFolder(message.folder, deltaTotal, deltaUnread);
    return;
  }
  if (message.folder === "inbox") {
    mailGmailAdjustAccountMeta(message.accountId, deltaTotal, deltaUnread);
    if (message.accountId === mailGmailState.activeId) {
      mailGmailAdjustFolder("inbox", deltaTotal, deltaUnread);
    }
    return;
  }
  // Logins are searched across all mail, so only ones still in the Inbox
  // should move the active mailbox's Inbox count.
  if (
    message.folder === "logins" &&
    message.inInbox &&
    message.accountId === mailGmailState.activeId
  ) {
    mailGmailAdjustFolder("inbox", deltaTotal, deltaUnread);
  }
}

async function mailGmailMarkRead(message, read) {
  if (!message || !message.gmailMessage) return;
  const next = !!read;
  if (message.read === next) return;
  message.read = next;
  mailGmailAdjustSourceMeta(message, 0, next ? -1 : 1);
  mailGmailNotify();
  try {
    await mailGmailModify(
      message.gmailId || message.id,
      next ? [] : ["UNREAD"],
      next ? ["UNREAD"] : [],
      message.accountId
    );
  } catch (error) {
    message.read = !next;
    mailGmailAdjustSourceMeta(message, 0, next ? 1 : -1);
    mailGmailNotify();
    mailGmailShowError(error, "warning");
  }
}

async function mailGmailSetFlag(message, starred) {
  if (!message || !message.gmailMessage) return;
  const next = !!starred;
  message.starred = next;
  mailGmailNotify();
  try {
    await mailGmailModify(
      message.gmailId || message.id,
      next ? ["STARRED"] : [],
      next ? [] : ["STARRED"],
      message.accountId
    );
  } catch (error) {
    message.starred = !next;
    mailGmailNotify();
    mailGmailShowError(error, "warning");
  }
}

function mailGmailSameMessage(entry, message) {
  if (entry === message) return true;
  if (entry.id === message.id) return true;
  if (!message.accountId) return false;
  const gmailId = message.gmailId || message.id;
  if (entry.accountId && entry.accountId === message.accountId && entry.gmailId === gmailId) {
    return true;
  }
  // The active mailbox's Inbox cache uses raw ids and belongs to the same
  // account, so a message opened through All inboxes should leave it too.
  return (
    !entry.accountId &&
    message.accountId === mailGmailState.activeId &&
    entry.id === gmailId
  );
}

function mailGmailRemoveFromFolderCache(message) {
  const isSame = (entry) => mailGmailSameMessage(entry, message);
  const list = mailGmailState.messages[message.folder];
  if (Array.isArray(list)) {
    mailGmailState.messages[message.folder] = list.filter((entry) => !isSame(entry));
  }
  mailGmailState.allInbox.messages = (mailGmailState.allInbox.messages || []).filter(
    (entry) => !isSame(entry)
  );
  mailGmailState.logins.messages = (mailGmailState.logins.messages || []).filter(
    (entry) => !isSame(entry)
  );
}

async function mailGmailMoveMessage(message, folder) {
  if (!message || !message.gmailMessage) return;
  const source = message.folder;
  const id = message.gmailId || message.id;
  const account = message.accountId ? mailGmailAccountMeta(message.accountId) : null;
  mailGmailRemoveFromFolderCache(message);
  mailGmailAdjustSourceMeta(message, -1, message.read ? 0 : -1);
  if (!message.accountId) {
    mailGmailAdjustFolder(folder, 1, message.read ? 0 : 1);
  }
  mailGmailState.loaded[folder] = false;
  mailGmailNotify();
  try {
    if (folder === "deleted") {
      await mailGmailRequest(
        `/messages/${encodeURIComponent(id)}/trash`,
        { method: "POST" },
        false,
        account
      );
    } else if (folder === "junk") {
      await mailGmailModify(id, ["SPAM"], ["INBOX"], message.accountId);
    } else if (folder === "inbox") {
      if (source === "deleted") {
        await mailGmailRequest(
          `/messages/${encodeURIComponent(id)}/untrash`,
          { method: "POST" },
          false,
          account
        );
      }
      await mailGmailModify(id, ["INBOX"], ["SPAM", "TRASH"], message.accountId);
    } else {
      throw new Error("Gmail cannot move a message into " + folder + ".");
    }
  } catch (error) {
    mailGmailState.loaded[source] = false;
    mailGmailState.loaded[folder] = false;
    mailGmailLoadLabels(true).catch(() => {});
    mailGmailNotify();
    mailGmailShowError(error, "warning");
  }
}

async function mailGmailDeleteMessage(message) {
  if (!message || !message.gmailMessage) return;
  const id = message.gmailId || message.id;
  const account = message.accountId ? mailGmailAccountMeta(message.accountId) : null;
  mailGmailRemoveFromFolderCache(message);
  mailGmailAdjustSourceMeta(message, -1, message.read ? 0 : -1);
  mailGmailNotify();
  try {
    await mailGmailRequest(
      `/messages/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      false,
      account
    );
  } catch (error) {
    mailGmailState.loaded[message.folder] = false;
    mailGmailLoadLabels(true).catch(() => {});
    mailGmailNotify();
    mailGmailShowError(error, "warning");
  }
}

async function mailGmailMarkAllRead(folder) {
  const messages = mailGmailFolderMessages(folder).filter(
    (message) => !message.read && message.gmailMessage
  );
  if (!messages.length) return 0;
  messages.forEach((message) => { message.read = true; });
  const meta = mailGmailFolderMeta(folder);
  // Only the loaded page is marked; leave any remaining unread count intact.
  if (meta) meta.unread = Math.max(0, (Number(meta.unread) || 0) - messages.length);
  mailGmailNotify();
  try {
    for (let i = 0; i < messages.length; i += 1000) {
      const ids = messages.slice(i, i + 1000).map((message) => message.id);
      await mailGmailRequest("/messages/batchModify", {
        method: "POST",
        body: { ids, removeLabelIds: ["UNREAD"] },
      });
    }
  } catch (error) {
    mailGmailState.loaded[folder] = false;
    mailGmailLoadLabels(true).catch(() => {});
    mailGmailNotify();
    mailGmailShowError("Some messages could not be marked read", "warning");
  }
  return messages.length;
}

// ---------- Compose / drafts ----------
async function mailGmailBuildRaw(compose) {
  const boundaryMixed = "mizusuite_mixed_" + Math.random().toString(36).slice(2);
  const boundaryAlt = "mizusuite_alt_" + Math.random().toString(36).slice(2);
  const html = compose.bodyHtml || "<p><br></p>";
  const text = typeof mailPlainText === "function" ? mailPlainText(html) : "";
  const attachments = compose.attachments || [];
  const totalBytes = attachments.reduce(
    (total, attachment) => total + (Number(attachment.size) || 0),
    0
  );
  if (totalBytes > MAIL_GMAIL_MAX_ATTACHMENT_BYTES) {
    throw new Error("Gmail accepts up to 10 MB of attachments per message");
  }

  const to = String(compose.to || "").replace(/[\r\n]+/g, " ").trim();
  const lines = [
    "Subject: " + mailGmailEncodeHeader(compose.subject || "(no subject)"),
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundaryMixed}"`,
    "",
    "--" + boundaryMixed,
    `Content-Type: multipart/alternative; boundary="${boundaryAlt}"`,
    "",
    "--" + boundaryAlt,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    mailGmailWrapBase64(mailGmailBase64(new TextEncoder().encode(text || " "))),
    "--" + boundaryAlt,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    mailGmailWrapBase64(mailGmailBase64(new TextEncoder().encode(html))),
    "--" + boundaryAlt + "--",
  ];
  if (to) lines.unshift("To: " + to);

  for (const attachment of attachments) {
    let file = typeof mailAttachmentFile === "function" ? mailAttachmentFile(attachment) : null;
    if (!file && attachment.gmailAttachment) {
      try {
        file = await mailGmailFetchAttachmentFile(attachment);
      } catch (error) {
        file = null;
      }
    }
    if (!file) throw new Error("Could not re-read " + (attachment.name || "an attachment") + " from Gmail");
    const bytes = await mailGmailFileBytes(file);
    const name = mailGmailSafeHeader(attachment.name || file.name || "attachment");
    const asciiName = name.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'") || "attachment";
    const filenameParam = /^[\x20-\x7E]*$/.test(name)
      ? `filename="${name.replace(/"/g, "'")}"`
      : `filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    lines.push("--" + boundaryMixed);
    lines.push(
      `Content-Type: ${attachment.type || file.type || "application/octet-stream"}; name="${asciiName}"`
    );
    lines.push("Content-Transfer-Encoding: base64");
    lines.push(`Content-Disposition: attachment; ${filenameParam}`);
    lines.push("");
    lines.push(mailGmailWrapBase64(mailGmailBase64(bytes)));
  }

  lines.push("--" + boundaryMixed + "--");
  lines.push("");
  return mailGmailBase64Url(new TextEncoder().encode(lines.join("\r\n")));
}

async function mailGmailCreateDraft(compose) {
  const raw = await mailGmailBuildRaw(compose);
  const created = await mailGmailRequest("/drafts", {
    method: "POST",
    body: { message: { raw } },
  });
  if (!created || !created.id) throw new Error("Gmail did not return the new draft");
  mailGmailAdjustFolder("drafts", 1, 0);
  mailGmailState.loaded.drafts = false;
  mailGmailNotify();
  return {
    id: created.id,
    messageId: created.message && created.message.id,
    attachments: compose.attachments || [],
  };
}

async function mailGmailUpdateDraft(compose) {
  const id = compose.remoteDraftId;
  if (!id) throw new Error("Gmail draft is missing its id");
  const raw = await mailGmailBuildRaw(compose);
  const updated = await mailGmailRequest(`/drafts/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: { message: { raw } },
  });
  mailGmailState.loaded.drafts = false;
  mailGmailNotify();
  return {
    id: (updated && updated.id) || id,
    messageId: updated && updated.message && updated.message.id,
    attachments: compose.attachments || [],
  };
}

async function mailGmailSaveDraft(compose) {
  if (compose.remoteDraftId) return mailGmailUpdateDraft(compose);
  return mailGmailCreateDraft(compose);
}

async function mailGmailSendCompose(compose) {
  if (compose.remoteDraftId) {
    await mailGmailUpdateDraft(compose);
    await mailGmailRequest("/drafts/send", {
      method: "POST",
      body: { id: compose.remoteDraftId },
    });
    mailGmailAdjustFolder("drafts", -1, 0);
    mailGmailAdjustFolder("sent", 1, 0);
    mailGmailState.loaded.drafts = false;
    mailGmailState.loaded.sent = false;
    mailGmailNotify();
    return { id: null, attachments: compose.attachments || [] };
  }
  const raw = await mailGmailBuildRaw(compose);
  await mailGmailRequest("/messages/send", {
    method: "POST",
    body: { raw },
  });
  mailGmailAdjustFolder("sent", 1, 0);
  mailGmailState.loaded.sent = false;
  mailGmailNotify();
  return { id: null, attachments: compose.attachments || [] };
}

async function mailGmailDeleteDraft(id) {
  if (!id) return;
  try {
    await mailGmailRequest(`/drafts/${encodeURIComponent(id)}`, { method: "DELETE" });
    mailGmailAdjustFolder("drafts", -1, 0);
    mailGmailState.loaded.drafts = false;
    mailGmailNotify();
  } catch (error) {
    mailGmailShowError(error, "warning");
  }
}

// ---------- Connect / accounts ----------
async function mailGmailRefreshTokensFor(meta) {
  const response = await mailGmailSilentToken(meta.email || "");
  if (meta.email) {
    const profile = await mailGmailFetchProfile(response.access_token);
    if (profile.email && profile.email.toLowerCase() !== meta.email.toLowerCase()) {
      throw new Error(
        "Google signed in " + profile.email + " instead of " + meta.email + " — reconnect that account"
      );
    }
  }
  return mailGmailStoreTokens(response, meta.id);
}

/**
 * Turns a Google token into a connected mailbox. Shared by the window that is
 * still open and by a token that came back on a URL after a reload.
 */
async function mailGmailAdoptToken(response, hint) {
  mailGmailEnsureAccounts();
  const profile = await mailGmailFetchProfile(response.access_token);
  const meta = mailGmailNormalizeAccount(profile);
  if (!meta) throw new Error("Google did not say which account signed in");
  const wanted = String(hint || "").trim();
  if (wanted && meta.email && meta.email.toLowerCase() !== wanted.toLowerCase()) {
    throw new Error(
      "Google signed in " + meta.email + " instead of " + wanted + " — try again and pick that account in the Google window"
    );
  }
  const known = mailGmailState.accounts.some((account) => account.id === meta.id);
  mailGmailRememberAccount(meta);
  mailGmailWriteIndex(mailGmailState.accounts, meta.id);
  mailGmailState.session += 1;
  mailGmailResetMailboxState();
  mailGmailStoreTokens(response, meta.id);
  mailGmailState.profile = meta;
  mailGmailState.connected = true;
  mailGmailState.needsReconnect = false;
  mailGmailState.initializedFor = currentUser ? currentUser.id : mailGmailState.initializedFor;
  await mailGmailLoadLabels(true);
  mailGmailNotify();
  if (typeof showSyncToast === "function") {
    showSyncToast(
      known ? "Signed in again to " + meta.email : "Gmail connected: " + meta.email,
      "success"
    );
  }
  return meta;
}

/** Finishes a connect that came back as a token on the page's own URL. */
async function mailGmailConsumePendingReturn() {
  const payload = mailGmailState.pendingReturn;
  if (!payload || !currentUser) return null;
  mailGmailState.pendingReturn = null;
  mailGmailMarkPendingConnect(false);
  if (payload.error) {
    if (typeof showSyncToast === "function") {
      showSyncToast(mailGmailOAuthMessage(payload.error, payload.error_description), "warning");
    }
    return null;
  }
  try {
    const meta = await mailGmailAdoptToken(payload, "");
    if (typeof mailIsOpen === "function" && mailIsOpen() && typeof mailRenderAll === "function") {
      mailRenderAll();
    }
    return meta;
  } catch (error) {
    mailGmailShowError(error, "warning");
    return null;
  }
}

async function mailGmailConnect(hint) {
  if (!currentUser) return { error: "Sign in to Mizusuite before connecting Gmail." };
  if (mailGmailState.connecting) return { started: false };
  const clientId = mailGmailClientId();
  if (!clientId || !mailGmailIsClientId(clientId)) {
    return { needsSetup: true };
  }
  // Google uses the browser's signed-in account unless it is told which one to
  // use. A school account that an admin blocks otherwise wins by default and
  // the popup dies before it can offer a chooser, so the address is passed as
  // a login hint.
  const wanted = String(hint || "").trim();
  mailGmailState.connecting = true;
  // A phone can answer a token request by reloading this page with the token
  // on the URL, so remember that a connect was started; the reload then knows
  // the token it finds is a Gmail one.
  mailGmailMarkPendingConnect(true);
  try {
    const response = await mailGmailRequestToken("select_account", wanted);
    const meta = await mailGmailAdoptToken(response, wanted);
    return { started: true, account: meta };
  } catch (error) {
    const code = String((error && error.code) || "");
    return {
      error: mailGmailErrorText(error),
      blocked: code === "admin_policy_enforced" || code === "access_denied",
    };
  } finally {
    mailGmailState.connecting = false;
    mailGmailMarkPendingConnect(false);
  }
}

async function mailGmailRestore() {
  if (!currentUser) return false;
  mailGmailEnsureAccounts();
  const meta = mailGmailAccountMeta();
  mailGmailState.initializedFor = currentUser.id;
  if (!meta) {
    mailGmailState.tokens = null;
    mailGmailState.connected = false;
    mailGmailState.profile = null;
    mailGmailState.needsReconnect = false;
    return false;
  }
  mailGmailState.profile = meta;
  const tokens = mailGmailLoadStoredTokens(meta.id);
  if (!tokens) {
    mailGmailState.tokens = null;
    mailGmailState.connected = false;
    mailGmailState.needsReconnect = true;
    mailGmailNotify();
    return false;
  }
  mailGmailState.tokens = tokens;
  try {
    if ((Number(tokens.expires_at) || 0) <= Date.now() + 120000) {
      await mailGmailRefreshTokensFor(meta);
    }
    mailGmailState.connected = true;
    mailGmailState.needsReconnect = false;
    await mailGmailLoadLabels(true);
    mailGmailNotify();
    return true;
  } catch (error) {
    const message = mailGmailErrorText(error);
    mailGmailClearActiveSession();
    mailGmailState.errors.labels = message;
    mailGmailNotify();
    if (typeof showSyncToast === "function") {
      showSyncToast(
        "Gmail could not reconnect " + (meta.email || "this account") + " — open Mail and connect it again",
        "warning"
      );
    }
    return false;
  }
}

async function mailGmailSwitchAccount(accountId) {
  const meta = mailGmailAccountMeta(accountId);
  if (!meta) return { error: "That Gmail account is not connected." };
  if (meta.id === mailGmailState.activeId && mailGmailState.connected) return { started: true };
  mailGmailWriteIndex(mailGmailState.accounts, meta.id);
  mailGmailState.session += 1;
  mailGmailResetMailboxState();
  mailGmailState.profile = meta;
  mailGmailState.tokens = mailGmailLoadStoredTokens(meta.id);
  mailGmailState.connected = false;
  mailGmailState.needsReconnect = !mailGmailState.tokens;
  mailGmailState.initializedFor = currentUser ? currentUser.id : null;
  mailGmailNotify();
  if (!mailGmailState.tokens) return { needsReconnect: true, account: meta };
  try {
    if ((Number(mailGmailState.tokens.expires_at) || 0) <= Date.now() + 120000) {
      await mailGmailRefreshTokensFor(meta);
    }
    mailGmailState.connected = true;
    mailGmailState.needsReconnect = false;
    await mailGmailLoadLabels(true);
    mailGmailNotify();
    return { started: true, account: meta };
  } catch (error) {
    const message = mailGmailErrorText(error);
    mailGmailClearActiveSession();
    mailGmailState.errors.labels = message;
    mailGmailNotify();
    return { error: message, account: meta };
  }
}

async function mailGmailOnSignedIn() {
  if (!currentUser) return;
  // A different Mizusuite account means a different list of mailboxes.
  if (mailGmailState.initializedFor !== currentUser.id) mailGmailState.accountsLoaded = false;
  // A token that arrived while the page was still signing in finishes here.
  if (mailGmailState.pendingReturn) await mailGmailConsumePendingReturn();
  if (mailGmailState.initializedFor === currentUser.id && mailGmailState.connected) {
    if (typeof mailUpdateRailBadge === "function") mailUpdateRailBadge();
    return;
  }
  await mailGmailRestore();
  if (typeof mailUpdateRailBadge === "function") mailUpdateRailBadge();
  if (typeof mailIsOpen === "function" && mailIsOpen() && typeof mailRenderAll === "function") {
    mailRenderAll();
  }
}

function mailGmailDisconnect(accountId) {
  mailGmailEnsureAccounts();
  const id = accountId || mailGmailState.activeId;
  if (!id) return;
  const wasActive = id === mailGmailState.activeId;
  const tokens = mailGmailLoadStoredTokens(id) || (wasActive ? mailGmailState.tokens : null);
  const token = tokens && tokens.access_token;
  if (token && mailGmailGisReady() && typeof window.google.accounts.oauth2.revoke === "function") {
    try {
      window.google.accounts.oauth2.revoke(token, () => {});
    } catch (error) {}
  }
  const key = mailGmailTokenKey(id);
  if (key) {
    try { localStorage.removeItem(key); } catch (error) {}
  }
  const remaining = mailGmailState.accounts.filter((account) => account.id !== id);
  const nextActive = !remaining.length
    ? null
    : wasActive
      ? remaining[0].id
      : mailGmailState.activeId;
  mailGmailWriteIndex(remaining, nextActive);
  if (!nextActive) {
    mailGmailState.session += 1;
    mailGmailState.tokens = null;
    mailGmailState.connected = false;
    mailGmailState.profile = null;
    mailGmailState.needsReconnect = false;
    mailGmailState.initializedFor = null;
    mailGmailResetMailboxState();
    mailGmailNotify();
    if (typeof showSyncToast === "function") {
      showSyncToast("Gmail disconnected — the local demo mailbox is back", "success");
    }
    return;
  }
  if (wasActive) {
    mailGmailState.connected = false;
    mailGmailSwitchAccount(nextActive);
  } else {
    mailGmailNotify();
  }
  if (typeof showSyncToast === "function") showSyncToast("Gmail account removed", "success");
}

// Returning from the Google popup through the back/forward cache should not
// leave the connect button permanently disabled.
window.addEventListener("pageshow", () => {
  mailGmailState.connecting = false;
});

window.MailGmail = {
  isConnected: () => mailGmailState.connected && !!mailGmailState.tokens,
  account: () => mailGmailState.profile || mailGmailAccountMeta(),
  accounts: () => mailGmailEnsureAccounts().map((account) => ({ ...account })),
  activeId: () => (mailGmailEnsureAccounts(), mailGmailState.activeId),
  hasAccounts: () => mailGmailEnsureAccounts().length > 0,
  restoring: () =>
    mailGmailEnsureAccounts().length > 0 &&
    !mailGmailState.connected &&
    !mailGmailState.needsReconnect,
  allInboxMessages: () => mailGmailState.allInbox.messages,
  allInboxState: mailGmailAllInboxState,
  allInboxMeta: mailGmailAllInboxMeta,
  ensureAllInbox: mailGmailLoadAllInbox,
  openUnified: mailGmailOpenUnified,
  switchAccount: mailGmailSwitchAccount,
  removeAccount: mailGmailDisconnect,
  needsReconnect: () =>
    !!mailGmailState.activeId && !(mailGmailState.connected && !!mailGmailState.tokens),
  connect: mailGmailConnect,
  disconnect: mailGmailDisconnect,
  // The app's own sign-in window (Android) hands Google's answer here.
  authReturn: mailGmailDeliverAuthReturn,
  authCancel: mailGmailDeliverAuthCancel,
  isAuthReturn: (raw) => !!mailGmailParseAuthReturn(raw),
  onSignedIn: mailGmailOnSignedIn,
  restore: mailGmailRestore,
  clientId: mailGmailClientId,
  setClientId: mailGmailSetClientId,
  origin: mailGmailOrigin,
  needsSetup: () => !mailGmailIsClientId(mailGmailClientId()),
  foldersLoaded: () => mailGmailState.labelsLoaded,
  foldersError: () => mailGmailState.errors.labels || "",
  ensureFolders: (force) => mailGmailLoadLabels(!!force),
  folderMeta: (folder) => (folder === "all" ? mailGmailAllInboxMeta() : mailGmailFolderMeta(folder)),
  folderMessages: (folder) =>
    folder === "all" ? mailGmailState.allInbox.messages : mailGmailFolderMessages(folder),
  folderBadge: (folder) =>
    folder === "all" ? mailGmailAllInboxMeta().unread : mailGmailFolderBadge(folder),
  unreadCount: mailGmailUnreadCount,
  folderState: (folder) =>
    folder === "all" ? mailGmailAllInboxState() : mailGmailFolderState(folder),
  ensureFolder: (folder, force) =>
    folder === "all" ? mailGmailLoadAllInbox(!!force) : mailGmailLoadMessages(folder, !!force),
  find: mailGmailFind,
  hydrate: mailGmailHydrateMessage,
  fetchAttachmentFile: mailGmailFetchAttachmentFile,
  markRead: mailGmailMarkRead,
  setFlag: mailGmailSetFlag,
  move: mailGmailMoveMessage,
  deleteMessage: mailGmailDeleteMessage,
  markAllRead: mailGmailMarkAllRead,
  saveDraft: mailGmailSaveDraft,
  send: mailGmailSendCompose,
  deleteDraft: mailGmailDeleteDraft,
  _buildRaw: mailGmailBuildRaw,
  _mapMessage: mailGmailMapMessage,
};

// Android's sign-in window is a WebView the app owns, so Google's answer is
// read off its last URL and forwarded by name instead of being posted to
// window.opener.
window.mizusuiteGmailAuth = (raw) => {
  try {
    return mailGmailDeliverAuthReturn(raw);
  } catch (error) {
    console.warn("Gmail sign-in hand-off failed:", error);
    return "error";
  }
};

window.mizusuiteGmailAuthCancel = () => {
  try {
    return mailGmailDeliverAuthCancel();
  } catch (error) {
    return "error";
  }
};

// Google Identity Services answers a token request by loading the page with
// the token on the URL. Reading it here, at parse time and before auth.js runs,
// keeps the token away from the session restore, which would otherwise delete
// it as an unknown sign-in or report that Google came back empty.
(function mailGmailReadUrlReturn() {
  // Inside Google's own popup the Identity Services script reads this URL.
  if (window.opener) return;
  const payload = mailGmailParseAuthReturn(window.location.href);
  if (!payload) return;
  mailGmailState.pendingReturn = payload;
  mailGmailMarkPendingConnect(false);
  try {
    history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch (error) {
    // A failure here only leaves the token in the address bar; it is spent.
  }
})();
