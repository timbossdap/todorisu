// ============================================================
// MAIL — Microsoft Graph provider (real Outlook / Microsoft 365 mail)
// ============================================================
// A static app cannot speak IMAP, so this talks to Microsoft Graph over
// HTTPS using the authorization-code + PKCE flow for single-page apps.
// The Azure app registration is a public client: no client secret is stored
// here. Tokens are kept per signed-in Todorisu account in localStorage.
const MAIL_GRAPH_API = "https://graph.microsoft.com/v1.0";
const MAIL_GRAPH_AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0";
const MAIL_GRAPH_SCOPES = ["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send"];
const MAIL_GRAPH_TOKENS_PREFIX = "tasks_mail_graph_tokens_";
const MAIL_GRAPH_CLIENT_ID_KEY = "tasks_mail_graph_client_id";
const MAIL_GRAPH_PENDING_KEY = "tasks_mail_graph_pending";
const MAIL_GRAPH_MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const MAIL_GRAPH_FOLDERS = [
  { id: "inbox", wellKnown: "inbox", label: "Inbox" },
  { id: "drafts", wellKnown: "drafts", label: "Drafts" },
  { id: "sent", wellKnown: "sentitems", label: "Sent" },
  { id: "deleted", wellKnown: "deleteditems", label: "Deleted" },
  { id: "junk", wellKnown: "junkemail", label: "Junk" },
];

const mailGraphState = {
  tokens: null,
  profile: null,
  connected: false,
  connecting: false,
  initializedFor: null,
  foldersLoaded: false,
  foldersLoading: null,
  folderMeta: {},
  messages: {},
  loaded: {},
  loading: {},
  errors: {},
  refreshPromise: null,
  lastSync: 0,
};

function mailGraphFolderSpec(folder) {
  return MAIL_GRAPH_FOLDERS.find((entry) => entry.id === folder) || MAIL_GRAPH_FOLDERS[0];
}

function mailGraphIsGuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || "").trim());
}

function mailGraphRedirectUri() {
  const url = new URL(window.location.href);
  return url.origin + url.pathname;
}

function mailGraphClientId() {
  let saved = "";
  try {
    saved = localStorage.getItem(MAIL_GRAPH_CLIENT_ID_KEY) || "";
  } catch (error) {
    saved = "";
  }
  if (saved.trim()) return saved.trim();
  if (typeof MICROSOFT_CLIENT_ID === "string" && MICROSOFT_CLIENT_ID.trim()) {
    return MICROSOFT_CLIENT_ID.trim();
  }
  return "";
}

function mailGraphSetClientId(clientId) {
  const value = String(clientId || "").trim();
  try {
    if (value) localStorage.setItem(MAIL_GRAPH_CLIENT_ID_KEY, value);
    else localStorage.removeItem(MAIL_GRAPH_CLIENT_ID_KEY);
  } catch (error) {
    // Storage may be unavailable in private modes; the setup field still works
    // for the current session if the caller keeps the value.
  }
  return value;
}

function mailGraphErrorText(error) {
  const raw = (error && error.message) || String(error || "Outlook request failed");
  return raw.replace(/\s+/g, " ").trim().slice(0, 240);
}

function mailGraphShowError(error, tone) {
  const message = mailGraphErrorText(error);
  console.warn("Outlook mail:", error);
  if (typeof showSyncToast === "function") showSyncToast(message, tone || "warning");
  return message;
}

function mailGraphNotify() {
  if (typeof window.mailGraphDidChange === "function") {
    try {
      window.mailGraphDidChange();
    } catch (error) {
      console.warn("Mail refresh after Outlook change failed:", error);
    }
  }
}

function mailGraphBase64Url(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function mailGraphRandomString(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return mailGraphBase64Url(bytes);
}

async function mailGraphPkce() {
  if (!window.crypto || !window.crypto.subtle || typeof window.crypto.subtle.digest !== "function") {
    throw new Error("Outlook sign-in needs a secure HTTPS page");
  }
  const verifier = mailGraphRandomString(64);
  const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: mailGraphBase64Url(new Uint8Array(digest)) };
}

function mailGraphBuildAuthUrl(clientId, state, challenge, redirectUri) {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: MAIL_GRAPH_SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${MAIL_GRAPH_AUTH}/authorize?${params.toString()}`;
}

function mailGraphTokenKey() {
  const userId = currentUser && currentUser.id ? currentUser.id : null;
  return userId ? MAIL_GRAPH_TOKENS_PREFIX + userId : null;
}

function mailGraphLoadTokens() {
  const key = mailGraphTokenKey();
  if (!key) return null;
  let tokens = null;
  try {
    tokens = JSON.parse(localStorage.getItem(key) || "null");
  } catch (error) {
    tokens = null;
  }
  if (!tokens || !tokens.refresh_token) return null;
  if (tokens.client_id && tokens.client_id !== mailGraphClientId()) {
    try { localStorage.removeItem(key); } catch (error) {}
    return null;
  }
  return tokens;
}

function mailGraphStoreTokens(tokenResponse, account) {
  const key = mailGraphTokenKey();
  if (!key) return null;
  const previous = mailGraphState.tokens || mailGraphLoadTokens() || {};
  const tokens = {
    access_token: tokenResponse.access_token,
    refresh_token: tokenResponse.refresh_token || previous.refresh_token,
    expires_at: Date.now() + (Number(tokenResponse.expires_in) || 3600) * 1000 - 60000,
    scope: tokenResponse.scope || previous.scope || MAIL_GRAPH_SCOPES.join(" "),
    client_id: mailGraphClientId(),
    account: account || previous.account || mailGraphState.profile || null,
  };
  mailGraphState.tokens = tokens;
  try {
    localStorage.setItem(key, JSON.stringify(tokens));
  } catch (error) {
    mailGraphShowError("This browser could not remember the Outlook session", "warning");
  }
  return tokens;
}

function mailGraphSetAccount(account) {
  if (!mailGraphState.tokens) return;
  mailGraphState.tokens.account = account || null;
  const key = mailGraphTokenKey();
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(mailGraphState.tokens));
  } catch (error) {}
}

function mailGraphClearTokens() {
  const key = mailGraphTokenKey();
  if (key) {
    try { localStorage.removeItem(key); } catch (error) {}
  }
  mailGraphState.tokens = null;
  mailGraphState.connected = false;
  mailGraphState.profile = null;
  mailGraphState.folderMeta = {};
  mailGraphState.messages = {};
  mailGraphState.loaded = {};
  mailGraphState.loading = {};
  mailGraphState.errors = {};
  mailGraphState.foldersLoaded = false;
  mailGraphState.foldersLoading = null;
  mailGraphState.refreshPromise = null;
}

function mailGraphAccessToken(forceRefresh) {
  if (!mailGraphState.tokens) throw new Error("Outlook is not connected");
  const token = mailGraphState.tokens;
  if (!forceRefresh && token.access_token && Number(token.expires_at) > Date.now() + 120000) {
    return Promise.resolve(token.access_token);
  }
  return mailGraphRefresh(true).then((refreshed) => refreshed.access_token);
}

function mailGraphRefresh(force) {
  if (mailGraphState.refreshPromise) return mailGraphState.refreshPromise;
  const tokens = mailGraphState.tokens;
  if (!tokens || !tokens.refresh_token) {
    return Promise.reject(new Error("Outlook is not connected"));
  }
  if (!force && Number(tokens.expires_at) > Date.now() + 120000) {
    return Promise.resolve(tokens);
  }

  const body = new URLSearchParams({
    client_id: mailGraphClientId(),
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    scope: MAIL_GRAPH_SCOPES.join(" "),
  });
  mailGraphState.refreshPromise = fetch(`${MAIL_GRAPH_AUTH}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  })
    .then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error_description || data.error || "Outlook session refresh failed");
        error.code = data.error || null;
        throw error;
      }
      const next = mailGraphStoreTokens(data);
      if (!next) throw new Error("Outlook session could not be saved");
      return next;
    })
    .catch((error) => {
      if (error && (error.code === "invalid_grant" || error.code === "interaction_required")) {
        mailGraphClearTokens();
        mailGraphNotify();
        if (typeof showSyncToast === "function") {
          showSyncToast("Outlook connection expired — reconnect it from Mail", "warning");
        }
      }
      throw error;
    })
    .finally(() => {
      mailGraphState.refreshPromise = null;
    });
  return mailGraphState.refreshPromise;
}

async function mailGraphRequest(path, options = {}, retried = false) {
  const token = await mailGraphAccessToken(!!options.forceRefresh);
  const headers = { Authorization: "Bearer " + token };
  const init = { method: options.method || "GET", headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  const response = await fetch(MAIL_GRAPH_API + path, init);
  if (response.status === 401 && !retried) {
    await mailGraphRefresh(true);
    return mailGraphRequest(path, { ...options, forceRefresh: false }, true);
  }
  if (response.status === 204) return null;
  const text = await response.text().catch(() => "");
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (error) { data = null; }
  }
  if (!response.ok) {
    const error = new Error(
      (data && data.error && (data.error.message || data.error.code)) ||
        (data && data.message) ||
        response.statusText ||
        "Outlook request failed"
    );
    error.status = response.status;
    error.code = data && data.error ? data.error.code : null;
    throw error;
  }
  return data;
}

async function mailGraphRawRequest(path, retried = false) {
  const token = await mailGraphAccessToken(false);
  const response = await fetch(MAIL_GRAPH_API + path, {
    headers: { Authorization: "Bearer " + token },
  });
  if (response.status === 401 && !retried) {
    await mailGraphRefresh(true);
    return mailGraphRawRequest(path, true);
  }
  if (!response.ok) {
    throw new Error("Could not download that Outlook attachment");
  }
  return response;
}

async function mailGraphFetchProfile() {
  const me = await mailGraphRequest("/me?$select=displayName,mail,userPrincipalName");
  return {
    name: me.displayName || "Outlook",
    email: me.mail || me.userPrincipalName || "",
  };
}

async function mailGraphLoadFolders(force) {
  if (mailGraphState.foldersLoading) return mailGraphState.foldersLoading;
  if (mailGraphState.foldersLoaded && !force) return mailGraphState.folderMeta;
  const promise = mailGraphRequest(
    "/me/mailFolders?$top=100&$select=id,displayName,wellKnownName,totalItemCount,unreadItemCount"
  )
    .then((data) => {
      const meta = {};
      (data && data.value ? data.value : []).forEach((folder) => {
        const known = MAIL_GRAPH_FOLDERS.find(
          (entry) => entry.wellKnown === String(folder.wellKnownName || "").toLowerCase()
        );
        if (known) {
          meta[known.id] = {
            id: folder.id,
            displayName: folder.displayName || known.label,
            total: Number(folder.totalItemCount) || 0,
            unread: Number(folder.unreadItemCount) || 0,
          };
        }
      });
      mailGraphState.folderMeta = meta;
      mailGraphState.foldersLoaded = true;
      mailGraphState.lastSync = Date.now();
      mailGraphState.errors.folders = "";
      mailGraphNotify();
      return meta;
    })
    .catch((error) => {
      mailGraphState.errors.folders = mailGraphErrorText(error);
      throw error;
    })
    .finally(() => {
      if (mailGraphState.foldersLoading === promise) mailGraphState.foldersLoading = null;
    });
  mailGraphState.foldersLoading = promise;
  return promise;
}

function mailGraphMapMessage(raw, folder) {
  const from = (raw.from && raw.from.emailAddress) || {};
  const to = (raw.toRecipients || [])
    .map((recipient) => recipient.emailAddress && recipient.emailAddress.address)
    .filter(Boolean)
    .join(", ");
  const date =
    folder === "sent"
      ? raw.sentDateTime
      : folder === "drafts"
        ? raw.lastModifiedDateTime || raw.createdDateTime
        : raw.receivedDateTime;
  return {
    id: raw.id,
    folder,
    remote: true,
    graphMessage: true,
    fromName: from.name || from.address || "Unknown sender",
    fromEmail: from.address || "",
    to,
    subject: raw.subject || "(no subject)",
    body: raw.body && raw.body.content ? raw.body.content : "",
    preview: raw.bodyPreview || "",
    date: date || raw.receivedDateTime || new Date().toISOString(),
    read: raw.isRead !== undefined ? !!raw.isRead : folder === "sent" || folder === "drafts",
    starred: !!(raw.flag && raw.flag.flagStatus === "flagged"),
    attachments: [],
    hasAttachments: !!raw.hasAttachments,
    bodyLoaded: !!(raw.body && raw.body.content),
    isDraft: !!raw.isDraft,
    webLink: raw.webLink || "",
    hydrating: null,
    bodyError: "",
  };
}

const MAIL_GRAPH_MESSAGE_SELECT = [
  "id",
  "conversationId",
  "subject",
  "from",
  "toRecipients",
  "receivedDateTime",
  "sentDateTime",
  "lastModifiedDateTime",
  "isRead",
  "isDraft",
  "flag",
  "hasAttachments",
  "bodyPreview",
  "webLink",
].join(",");

async function mailGraphLoadMessages(folder, force) {
  const spec = mailGraphFolderSpec(folder);
  if (mailGraphState.loading[folder]) return mailGraphState.loading[folder];
  if (mailGraphState.loaded[folder] && !force) return mailGraphState.messages[folder] || [];
  const params = new URLSearchParams({
    $top: "40",
    $select: MAIL_GRAPH_MESSAGE_SELECT,
  });
  if (folder === "drafts") params.set("$orderby", "lastModifiedDateTime desc");
  else if (folder === "sent") params.set("$orderby", "sentDateTime desc");
  else params.set("$orderby", "receivedDateTime desc");
  const promise = mailGraphRequest(`/me/mailFolders/${spec.wellKnown}/messages?${params.toString()}`)
    .then((data) => {
      const messages = (data && data.value ? data.value : []).map((raw) =>
        mailGraphMapMessage(raw, folder)
      );
      mailGraphState.messages[folder] = messages;
      mailGraphState.loaded[folder] = true;
      mailGraphState.errors[folder] = "";
      mailGraphState.lastSync = Date.now();
      mailGraphNotify();
      return messages;
    })
    .catch((error) => {
      mailGraphState.errors[folder] = mailGraphErrorText(error);
      mailGraphShowError(error, "warning");
      throw error;
    })
    .finally(() => {
      if (mailGraphState.loading[folder] === promise) mailGraphState.loading[folder] = null;
    });
  mailGraphState.loading[folder] = promise;
  return promise;
}

function mailGraphFolderMessages(folder) {
  return mailGraphState.messages[folder] || [];
}

function mailGraphFind(id) {
  for (const folder of Object.keys(mailGraphState.messages)) {
    const found = (mailGraphState.messages[folder] || []).find((message) => message.id === id);
    if (found) return found;
  }
  return null;
}

function mailGraphFolderMeta(folder) {
  return mailGraphState.folderMeta[folder] || null;
}

function mailGraphFolderBadge(folder) {
  const meta = mailGraphFolderMeta(folder);
  if (folder === "inbox") return meta ? meta.unread : mailGraphFolderMessages("inbox").filter((m) => !m.read).length;
  if (folder === "drafts") return meta ? meta.total : mailGraphFolderMessages("drafts").length;
  if (folder === "deleted") return meta ? meta.total : mailGraphFolderMessages("deleted").length;
  if (folder === "junk") return meta ? meta.unread : mailGraphFolderMessages("junk").filter((m) => !m.read).length;
  return 0;
}

function mailGraphUnreadCount() {
  const meta = mailGraphFolderMeta("inbox");
  return meta ? meta.unread : mailGraphFolderMessages("inbox").filter((message) => !message.read).length;
}

function mailGraphAdjustFolder(folder, deltaTotal, deltaUnread) {
  const meta = mailGraphState.folderMeta[folder];
  if (!meta) return;
  meta.total = Math.max(0, (Number(meta.total) || 0) + deltaTotal);
  meta.unread = Math.max(0, (Number(meta.unread) || 0) + (deltaUnread || 0));
}

function mailGraphFolderState(folder) {
  return {
    loaded: !!mailGraphState.loaded[folder],
    loading: !!mailGraphState.loading[folder],
    error: mailGraphState.errors[folder] || "",
  };
}

async function mailGraphHydrateIcsText(message) {
  const calendars = (message.attachments || []).filter(
    (attachment) => attachment.graphAttachment && /\.ics$/i.test(attachment.name || "")
  );
  await Promise.all(
    calendars.map(async (attachment) => {
      try {
        const response = await mailGraphRawRequest(
          `/me/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(attachment.id)}/$value`
        );
        attachment.text = await response.text();
      } catch (error) {
        // The event banner and Add to Tasks still work from the subject.
      }
    })
  );
}

async function mailGraphHydrateMessage(message) {
  if (!message || !message.graphMessage || message.bodyLoaded) return message;
  if (message.hydrating) return message.hydrating;
  const params = new URLSearchParams({
    $select: "id,body,hasAttachments",
    $expand: "attachments($select=id,name,contentType,size,isInline)",
  });
  message.hydrating = mailGraphRequest(`/me/messages/${encodeURIComponent(message.id)}?${params.toString()}`)
    .then(async (data) => {
      message.body = (data.body && data.body.content) || message.body || "";
      message.bodyLoaded = true;
      message.bodyError = "";
      message.attachments = (data.attachments || [])
        .filter((attachment) => !attachment.isInline)
        .filter(
          (attachment) =>
            !attachment["@odata.type"] ||
            attachment["@odata.type"] === "#microsoft.graph.fileAttachment"
        )
        .map((attachment) => ({
          id: attachment.id,
          name: attachment.name || "attachment",
          type: attachment.contentType || "",
          size: Number(attachment.size) || 0,
          graphAttachment: true,
          graphMessageId: message.id,
        }));
      message.hasAttachments = message.attachments.length > 0 || !!data.hasAttachments;
      await mailGraphHydrateIcsText(message);
      message.hydrating = null;
      mailGraphNotify();
      return message;
    })
    .catch((error) => {
      message.hydrating = null;
      message.bodyError = mailGraphErrorText(error);
      mailGraphShowError(error, "warning");
      mailGraphNotify();
      throw error;
    });
  return message.hydrating;
}

async function mailGraphFetchAttachmentFile(attachment) {
  if (!attachment || !attachment.graphAttachment || !attachment.graphMessageId) return null;
  const response = await mailGraphRawRequest(
    `/me/messages/${encodeURIComponent(attachment.graphMessageId)}/attachments/${encodeURIComponent(attachment.id)}/$value`
  );
  const blob = await response.blob();
  return new File([blob], attachment.name || "attachment", {
    type: attachment.type || blob.type || "application/octet-stream",
  });
}

async function mailGraphMarkRead(message, read) {
  if (!message || !message.graphMessage) return;
  const next = !!read;
  if (message.read === next) return;
  const folder = message.folder;
  message.read = next;
  mailGraphAdjustFolder(folder, 0, next ? -1 : 1);
  mailGraphNotify();
  try {
    await mailGraphRequest(`/me/messages/${encodeURIComponent(message.id)}`, {
      method: "PATCH",
      body: { isRead: next },
    });
  } catch (error) {
    message.read = !next;
    mailGraphAdjustFolder(folder, 0, next ? 1 : -1);
    mailGraphNotify();
    mailGraphShowError(error, "warning");
  }
}

async function mailGraphSetFlag(message, starred) {
  if (!message || !message.graphMessage) return;
  const next = !!starred;
  message.starred = next;
  mailGraphNotify();
  try {
    await mailGraphRequest(`/me/messages/${encodeURIComponent(message.id)}`, {
      method: "PATCH",
      body: { flag: { flagStatus: next ? "flagged" : "notFlagged" } },
    });
  } catch (error) {
    message.starred = !next;
    mailGraphNotify();
    mailGraphShowError(error, "warning");
  }
}

function mailGraphRemoveFromFolderCache(message) {
  const list = mailGraphState.messages[message.folder];
  if (Array.isArray(list)) {
    mailGraphState.messages[message.folder] = list.filter((entry) => entry.id !== message.id);
  }
}

async function mailGraphMoveMessage(message, folder) {
  if (!message || !message.graphMessage) return;
  const destination = mailGraphFolderSpec(folder);
  const source = message.folder;
  mailGraphRemoveFromFolderCache(message);
  mailGraphAdjustFolder(source, -1, message.read ? 0 : -1);
  mailGraphAdjustFolder(folder, 1, message.read ? 0 : 1);
  mailGraphState.loaded[folder] = false;
  mailGraphNotify();
  try {
    await mailGraphRequest(`/me/messages/${encodeURIComponent(message.id)}/move`, {
      method: "POST",
      body: { destinationId: destination.wellKnown },
    });
  } catch (error) {
    mailGraphState.loaded[source] = false;
    mailGraphState.loaded[folder] = false;
    mailGraphLoadFolders(true).catch(() => {});
    mailGraphNotify();
    mailGraphShowError(error, "warning");
  }
}

async function mailGraphDeleteMessage(message) {
  if (!message || !message.graphMessage) return;
  mailGraphRemoveFromFolderCache(message);
  mailGraphAdjustFolder(message.folder, -1, message.read ? 0 : -1);
  mailGraphNotify();
  try {
    await mailGraphRequest(`/me/messages/${encodeURIComponent(message.id)}`, { method: "DELETE" });
  } catch (error) {
    mailGraphState.loaded[message.folder] = false;
    mailGraphLoadFolders(true).catch(() => {});
    mailGraphNotify();
    mailGraphShowError(error, "warning");
  }
}

async function mailGraphMarkAllRead(folder) {
  const messages = mailGraphFolderMessages(folder).filter((message) => !message.read);
  if (!messages.length) return 0;
  messages.forEach((message) => { message.read = true; });
  const meta = mailGraphFolderMeta(folder);
  // Only the loaded page is marked; leave any remaining unread count intact.
  if (meta) meta.unread = Math.max(0, (Number(meta.unread) || 0) - messages.length);
  mailGraphNotify();
  const results = await Promise.allSettled(
    messages.map((message) =>
      mailGraphRequest(`/me/messages/${encodeURIComponent(message.id)}`, {
        method: "PATCH",
        body: { isRead: true },
      })
    )
  );
  if (results.some((result) => result.status === "rejected")) {
    mailGraphState.loaded[folder] = false;
    mailGraphLoadFolders(true).catch(() => {});
    mailGraphNotify();
    mailGraphShowError("Some messages could not be marked read", "warning");
  }
  return messages.length;
}

function mailGraphRecipients(value) {
  return String(value || "")
    .split(/[;,]/)
    .map((address) => address.trim())
    .filter(Boolean)
    .map((address) => ({ emailAddress: { address } }));
}

function mailGraphMessagePayload(compose) {
  const payload = {
    subject: compose.subject || "(no subject)",
    body: { contentType: "HTML", content: compose.bodyHtml || "<p><br></p>" },
    toRecipients: mailGraphRecipients(compose.to),
  };
  return payload;
}

function mailGraphAttachmentBytes(attachment) {
  return Math.max(0, Number(attachment && attachment.size) || 0);
}

async function mailGraphFileAttachmentPayload(attachment) {
  const file = typeof mailAttachmentFile === "function" ? mailAttachmentFile(attachment) : null;
  if (!file) return null;
  const contentBytes = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Could not read " + (attachment.name || "attachment")));
    reader.readAsDataURL(file);
  });
  return {
    "@odata.type": "#microsoft.graph.fileAttachment",
    name: attachment.name || file.name || "attachment",
    contentType: attachment.type || file.type || "application/octet-stream",
    contentBytes,
  };
}

async function mailGraphBuildOutgoing(compose) {
  const message = mailGraphMessagePayload(compose);
  const localAttachments = (compose.attachments || []).filter((attachment) => !attachment.graphAttachment);
  const totalBytes = localAttachments.reduce(
    (total, attachment) => total + mailGraphAttachmentBytes(attachment),
    0
  );
  if (totalBytes > MAIL_GRAPH_MAX_ATTACHMENT_BYTES) {
    throw new Error("Outlook accepts up to 3 MB of attachments per message");
  }
  const attachments = [];
  for (const attachment of localAttachments) {
    const payload = await mailGraphFileAttachmentPayload(attachment);
    if (payload) attachments.push(payload);
  }
  if (attachments.length) message.attachments = attachments;
  return message;
}

async function mailGraphDraftAttachments(messageId) {
  const params = new URLSearchParams({ $select: "id,name,contentType,size,isInline" });
  const data = await mailGraphRequest(
    `/me/messages/${encodeURIComponent(messageId)}/attachments?${params.toString()}`
  );
  return (data && data.value ? data.value : [])
    .filter((attachment) => !attachment.isInline)
    .map((attachment) => ({
      id: attachment.id,
      name: attachment.name || "attachment",
      type: attachment.contentType || "",
      size: Number(attachment.size) || 0,
      graphAttachment: true,
      graphMessageId: messageId,
    }));
}

async function mailGraphCreateDraft(compose) {
  const message = await mailGraphBuildOutgoing(compose);
  const created = await mailGraphRequest("/me/messages", { method: "POST", body: message });
  if (!created || !created.id) throw new Error("Outlook did not return the new draft");
  let attachments = compose.attachments || [];
  try {
    attachments = await mailGraphDraftAttachments(created.id);
  } catch (error) {
    // The draft exists; keep going so a slow attachment read cannot create a
    // duplicate draft on the next save. The local list is reconciled later.
  }
  mailGraphAdjustFolder("drafts", 1, 0);
  mailGraphState.loaded.drafts = false;
  mailGraphNotify();
  return { id: created.id, attachments };
}

async function mailGraphUpdateDraft(compose) {
  const id = compose.remoteDraftId;
  const base = mailGraphMessagePayload(compose);
  await mailGraphRequest(`/me/messages/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: base,
  });

  const current = await mailGraphDraftAttachments(id);
  const keep = new Set(
    (compose.attachments || [])
      .filter((attachment) => attachment.graphAttachment)
      .map((attachment) => attachment.id)
  );
  for (const attachment of current) {
    if (!keep.has(attachment.id)) {
      await mailGraphRequest(
        `/me/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachment.id)}`,
        { method: "DELETE" }
      );
    }
  }
  const locals = (compose.attachments || []).filter((attachment) => !attachment.graphAttachment);
  const totalBytes = locals.reduce((total, attachment) => total + mailGraphAttachmentBytes(attachment), 0);
  if (totalBytes > MAIL_GRAPH_MAX_ATTACHMENT_BYTES) {
    throw new Error("Outlook accepts up to 3 MB of attachments per message");
  }
  for (const attachment of locals) {
    const payload = await mailGraphFileAttachmentPayload(attachment);
    if (!payload) continue;
    await mailGraphRequest(`/me/messages/${encodeURIComponent(id)}/attachments`, {
      method: "POST",
      body: payload,
    });
  }
  let attachments = compose.attachments || [];
  try {
    attachments = await mailGraphDraftAttachments(id);
  } catch (error) {
    // Keep the draft id and the compose attachment list usable; a later save
    // reconciles the remote attachment set.
  }
  mailGraphState.loaded.drafts = false;
  mailGraphNotify();
  return { id, attachments };
}

async function mailGraphSaveDraft(compose) {
  if (compose.remoteDraftId) return mailGraphUpdateDraft(compose);
  return mailGraphCreateDraft(compose);
}

async function mailGraphSendCompose(compose) {
  if (compose.remoteDraftId) {
    const saved = await mailGraphUpdateDraft(compose);
    await mailGraphRequest(`/me/messages/${encodeURIComponent(saved.id)}/send`, { method: "POST" });
    mailGraphAdjustFolder("drafts", -1, 0);
    mailGraphAdjustFolder("sent", 1, 0);
    mailGraphState.loaded.drafts = false;
    mailGraphState.loaded.sent = false;
    mailGraphNotify();
    return saved;
  }
  const message = await mailGraphBuildOutgoing(compose);
  await mailGraphRequest("/me/sendMail", {
    method: "POST",
    body: { message, saveToSentItems: true },
  });
  mailGraphAdjustFolder("sent", 1, 0);
  mailGraphState.loaded.sent = false;
  mailGraphNotify();
  return { id: null, attachments: compose.attachments || [] };
}

async function mailGraphDeleteDraft(id) {
  if (!id) return;
  try {
    await mailGraphRequest(`/me/messages/${encodeURIComponent(id)}`, { method: "DELETE" });
    mailGraphAdjustFolder("drafts", -1, 0);
    mailGraphState.loaded.drafts = false;
    mailGraphNotify();
  } catch (error) {
    mailGraphShowError(error, "warning");
  }
}

async function mailGraphConnect() {
  if (!currentUser) return { error: "Sign in to Todorisu before connecting Outlook." };
  if (mailGraphState.connecting) return { started: false };
  const clientId = mailGraphClientId();
  if (!clientId || !mailGraphIsGuid(clientId)) {
    return { needsSetup: true };
  }
  mailGraphState.connecting = true;
  try {
    const { verifier, challenge } = await mailGraphPkce();
    const state = mailGraphRandomString(24);
    const redirectUri = mailGraphRedirectUri();
    const pending = {
      state,
      verifier,
      clientId,
      redirectUri,
      userId: currentUser.id,
      created: Date.now(),
    };
    sessionStorage.setItem(MAIL_GRAPH_PENDING_KEY, JSON.stringify(pending));
    const url = mailGraphBuildAuthUrl(clientId, state, challenge, redirectUri);
    window.location.assign(url);
    return { started: true };
  } catch (error) {
    mailGraphState.connecting = false;
    mailGraphShowError(error, "error");
    return { error: mailGraphErrorText(error) };
  }
}

function mailGraphReadPending() {
  let pending = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(MAIL_GRAPH_PENDING_KEY) || "null");
  } catch (error) {
    pending = null;
  }
  if (!pending || !pending.state || !pending.verifier || !pending.created) return null;
  if (Date.now() - Number(pending.created) > 15 * 60 * 1000) {
    try { sessionStorage.removeItem(MAIL_GRAPH_PENDING_KEY); } catch (error) {}
    return null;
  }
  return pending;
}

function mailGraphCleanRedirectUrl() {
  const url = new URL(window.location.href);
  ["code", "state", "session_state", "error", "error_description", "error_uri"].forEach((key) =>
    url.searchParams.delete(key)
  );
  const next = url.pathname + (url.search || "") + url.hash;
  try {
    window.history.replaceState({}, "", next);
  } catch (error) {}
}

async function mailGraphHandleRedirect() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("code");
  const oauthError = url.searchParams.get("error");
  if (!code && !oauthError) return false;
  const pending = mailGraphReadPending();
  if (!pending) return false;

  if (oauthError) {
    const description = url.searchParams.get("error_description") || oauthError;
    try { sessionStorage.removeItem(MAIL_GRAPH_PENDING_KEY); } catch (error) {}
    mailGraphCleanRedirectUrl();
    mailGraphState.connecting = false;
    throw new Error(description);
  }
  if (!code || pending.state !== url.searchParams.get("state")) {
    try { sessionStorage.removeItem(MAIL_GRAPH_PENDING_KEY); } catch (error) {}
    mailGraphCleanRedirectUrl();
    mailGraphState.connecting = false;
    throw new Error("Outlook sign-in did not match this tab. Try connecting again.");
  }
  if (!currentUser || pending.userId !== currentUser.id) {
    try { sessionStorage.removeItem(MAIL_GRAPH_PENDING_KEY); } catch (error) {}
    mailGraphCleanRedirectUrl();
    mailGraphState.connecting = false;
    throw new Error("Sign in to Todorisu as the same account, then connect Outlook again.");
  }

  mailGraphCleanRedirectUrl();
  if (!mailGraphClientId()) mailGraphSetClientId(pending.clientId);
  const body = new URLSearchParams({
    client_id: pending.clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
    scope: MAIL_GRAPH_SCOPES.join(" "),
  });
  try {
    const response = await fetch(`${MAIL_GRAPH_AUTH}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error_description || data.error || "Microsoft did not complete the sign-in");
    }
    mailGraphStoreTokens(data);
    mailGraphState.connected = true;
    try {
      const profile = await mailGraphFetchProfile();
      mailGraphState.profile = profile;
      mailGraphSetAccount(profile);
    } catch (error) {
      // The mailbox still works even if the profile call is transiently down.
    }
    try { sessionStorage.removeItem(MAIL_GRAPH_PENDING_KEY); } catch (error) {}
    mailGraphState.connecting = false;
    if (typeof showSyncToast === "function") showSyncToast("Outlook connected", "success");
    return true;
  } catch (error) {
    try { sessionStorage.removeItem(MAIL_GRAPH_PENDING_KEY); } catch (error2) {}
    mailGraphState.connecting = false;
    throw error;
  }
}

async function mailGraphRestore() {
  if (!currentUser) return false;
  const tokens = mailGraphLoadTokens();
  if (!tokens) {
    mailGraphClearTokens();
    return false;
  }
  mailGraphState.tokens = tokens;
  mailGraphState.connected = true;
  mailGraphState.profile = tokens.account || null;
  mailGraphState.initializedFor = currentUser.id;
  try {
    if ((Number(tokens.expires_at) || 0) <= Date.now() + 120000) {
      await mailGraphRefresh(true);
    }
    if (!mailGraphState.profile || !mailGraphState.profile.email) {
      try {
        mailGraphState.profile = await mailGraphFetchProfile();
        mailGraphSetAccount(mailGraphState.profile);
      } catch (error) {
        // Folder sync below will surface a more useful error if the token is dead.
      }
    }
    await mailGraphLoadFolders(true);
    mailGraphNotify();
    return true;
  } catch (error) {
    mailGraphState.errors.folders = mailGraphErrorText(error);
    mailGraphShowError(error, "warning");
    mailGraphNotify();
    return false;
  }
}

async function mailGraphOnSignedIn() {
  if (!currentUser) return;
  let redirected = false;
  try {
    redirected = await mailGraphHandleRedirect();
  } catch (error) {
    mailGraphShowError(error, "error");
  }
  if (!redirected && mailGraphState.initializedFor === currentUser.id && mailGraphState.connected) {
    if (typeof mailUpdateRailBadge === "function") mailUpdateRailBadge();
    return;
  }
  await mailGraphRestore();
  if (typeof mailUpdateRailBadge === "function") mailUpdateRailBadge();
  if (typeof mailIsOpen === "function" && mailIsOpen() && typeof mailRenderAll === "function") {
    mailRenderAll();
  }
}

function mailGraphDisconnect() {
  mailGraphClearTokens();
  mailGraphState.initializedFor = null;
  mailGraphNotify();
  if (typeof showSyncToast === "function") {
    showSyncToast("Outlook disconnected — the local demo mailbox is back", "success");
  }
}

// Returning from Microsoft through the back/forward cache should not leave the
// connect button permanently disabled.
window.addEventListener("pageshow", () => {
  mailGraphState.connecting = false;
});

window.MailGraph = {
  isConnected: () => mailGraphState.connected && !!mailGraphState.tokens,
  account: () => mailGraphState.profile || (mailGraphState.tokens && mailGraphState.tokens.account) || null,
  connect: mailGraphConnect,
  disconnect: mailGraphDisconnect,
  handleRedirect: mailGraphHandleRedirect,
  onSignedIn: mailGraphOnSignedIn,
  restore: mailGraphRestore,
  clientId: mailGraphClientId,
  setClientId: mailGraphSetClientId,
  redirectUri: mailGraphRedirectUri,
  needsSetup: () => !mailGraphIsGuid(mailGraphClientId()),
  foldersLoaded: () => mailGraphState.foldersLoaded,
  foldersError: () => mailGraphState.errors.folders || "",
  ensureFolders: (force) => mailGraphLoadFolders(!!force),
  folderMeta: mailGraphFolderMeta,
  folderMessages: mailGraphFolderMessages,
  folderBadge: mailGraphFolderBadge,
  unreadCount: mailGraphUnreadCount,
  folderState: mailGraphFolderState,
  ensureFolder: (folder, force) => mailGraphLoadMessages(folder, !!force),
  find: mailGraphFind,
  hydrate: mailGraphHydrateMessage,
  fetchAttachmentFile: mailGraphFetchAttachmentFile,
  markRead: mailGraphMarkRead,
  setFlag: mailGraphSetFlag,
  move: mailGraphMoveMessage,
  deleteMessage: mailGraphDeleteMessage,
  markAllRead: mailGraphMarkAllRead,
  saveDraft: mailGraphSaveDraft,
  send: mailGraphSendCompose,
  deleteDraft: mailGraphDeleteDraft,
  _buildAuthUrl: mailGraphBuildAuthUrl,
  _mapMessage: mailGraphMapMessage,
};
