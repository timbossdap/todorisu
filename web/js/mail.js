// ============================================================
// MAIL — mailbox UI, compose and app integrations
// ============================================================

const MAIL_ICONS = {
  inbox:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path></svg>',
  logins:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="10" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>',
  drafts:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>',
  sent:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>',
  deleted:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>',
  junk:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
  star:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>',
  clip:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>',
  calendar:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>',
  task:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>',
  note:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="8" y1="13" x2="16" y2="13"></line><line x1="8" y1="17" x2="13" y2="17"></line></svg>',
  back:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>',
};

let mailActiveFolder = "inbox";
let mailActiveMessageId = null;
let mailShowLikelyJunk = false;
let mailCompose = { id: null, remoteDraftId: null, provider: "local", attachments: [], busy: false };
let mailWasSidebarCollapsed = false;
let mailFoldersPending = false;

function mailGmailReady() {
  return !!(
    window.MailGmail &&
    typeof window.MailGmail.isConnected === "function" &&
    window.MailGmail.isConnected()
  );
}

function mailIsOpen() {
  const app = $("app");
  return !!app && app.classList.contains("mail-open");
}

function mailSetRailActive(active) {
  document.querySelectorAll("#appRail .rail-app[data-rail-app]").forEach((button) => {
    button.classList.toggle("active", button.dataset.railApp === active);
  });
}

function mailUpdateRailBadge() {
  const badges = [$("railMailBadge"), $("wordRailMailBadge")].filter(Boolean);
  if (!badges.length) return;
  if (!currentUser) {
    badges.forEach((badge) => {
      badge.textContent = "";
      badge.classList.add("hidden");
    });
    return;
  }
  if (!mailGmailReady() && (!mailState.loaded || mailState.key !== mailStoreKey())) mailLoad();
  const unread = mailTotalUnread();
  badges.forEach((badge) => {
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.classList.toggle("hidden", unread === 0);
  });
}

function mailRenderFolders() {
  const list = $("mailFolderList");
  if (!list) return;
  list.innerHTML = mailFolderList().map((folder) => {
    const count = mailFolderBadge(folder.id);
    const active = folder.id === mailActiveFolder ? " active" : "";
    const badge = count > 0 ? `<span class="mail-folder-count">${count > 99 ? "99+" : count}</span>` : "";
    return `<button class="mail-folder${active}" data-mail-folder="${folder.id}" title="${escapeHtml(folder.label)}">
      <span class="mail-folder-icon">${MAIL_ICONS[folder.id] || ""}</span>
      <span class="mail-folder-label">${escapeHtml(folder.label)}</span>
      ${badge}
    </button>`;
  }).join("");

  list.querySelectorAll("[data-mail-folder]").forEach((button) => {
    button.addEventListener("click", () => {
      mailSetFolder(button.dataset.mailFolder);
      document.querySelectorAll("#mailFolderList .mail-folder").forEach((row) => {
        row.classList.toggle("active", row.dataset.mailFolder === button.dataset.mailFolder);
      });
      const app = $("app");
      if (app) app.classList.remove("mail-folders-open");
      const backdrop = $("mailDrawerBackdrop");
      if (backdrop) backdrop.classList.add("hidden");
    });
  });

  mailRenderAccounts();
}

function mailGmailAccounts() {
  return window.MailGmail && typeof window.MailGmail.accounts === "function"
    ? window.MailGmail.accounts()
    : [];
}

let mailAccountsOpen = false;

function mailFolderList() {
  return mailGmailAccounts().length > 1
    ? [{ id: "all", label: "All inboxes" }, ...MAIL_FOLDERS]
    : MAIL_FOLDERS;
}

function mailAccountInfo(account) {
  const email = String((account && account.email) || "").trim();
  const name = String((account && account.name) || "").trim();
  return {
    email,
    name: name && name.toLowerCase() !== email.toLowerCase() ? name : "",
    initial: (name || email || "?").charAt(0).toUpperCase(),
  };
}

function mailAccountAvatar(account) {
  return `<span class="mail-account-avatar" aria-hidden="true">${escapeHtml(mailAccountInfo(account).initial)}</span>`;
}

function mailSetAccountsOpen(open) {
  mailAccountsOpen = !!open;
  mailRenderAccounts();
  const toggle = $("mailAccountCurrent");
  if (toggle) toggle.focus();
}

function mailRenderAccounts() {
  const box = $("mailAccounts");
  if (!box) return;
  const accounts = mailGmailAccounts();
  const activeId = window.MailGmail ? window.MailGmail.activeId() : null;
  const connected = mailGmailReady();
  const me = mailMe();

  if (!accounts.length) {
    mailAccountsOpen = false;
    box.innerHTML = `<div class="mail-account local">
      ${mailAccountAvatar({ email: me.email })}
      <span class="mail-account-email">${escapeHtml(me.email || "you@mizusuite.app")}</span>
    </div>
    <button type="button" class="mail-account-add" id="mailAddAccountBtn">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
      <span>Add Gmail account</span>
    </button>`;
    const add = $("mailAddAccountBtn");
    if (add) add.addEventListener("click", () => mailOpenGmailAccountDialog(""));
    return;
  }

  const active = accounts.find((account) => account.id === activeId) || accounts[0];
  const current = mailAccountInfo(active);
  const options = accounts.map((account) => {
    const info = mailAccountInfo(account);
    const isActive = account.id === active.id;
    const needs = isActive && !connected;
    return `<div class="mail-account-option${isActive ? " active" : ""}${needs ? " needs-reconnect" : ""}">
      <button type="button" class="mail-account-main" data-mail-account="${escapeHtml(account.id)}" role="menuitem" title="Switch to ${escapeHtml(info.email || info.name)}">
        ${mailAccountAvatar(account)}
        <span class="mail-account-text">
          ${info.name ? `<span class="mail-account-name">${escapeHtml(info.name)}</span>` : ""}
          <span class="mail-account-email">${escapeHtml(info.email || "Gmail")}</span>
        </span>
        ${isActive ? `<span class="mail-account-check" aria-label="Current account"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg></span>` : ""}
      </button>
      <button type="button" class="mail-account-remove" data-mail-account-remove="${escapeHtml(account.id)}" title="Remove this account" aria-label="Remove ${escapeHtml(info.email || "this account")}">×</button>
    </div>`;
  }).join("");

  box.innerHTML = `<button type="button" class="mail-account-current" id="mailAccountCurrent" aria-expanded="${mailAccountsOpen ? "true" : "false"}" aria-haspopup="menu" aria-controls="mailAccountMenu" title="Switch Gmail account">
      ${mailAccountAvatar(active)}
      <span class="mail-account-current-text">
        ${current.name ? `<span class="mail-account-name">${escapeHtml(current.name)}</span>` : ""}
        <span class="mail-account-email">${escapeHtml(current.email || "Gmail")}</span>
      </span>
      <svg class="mail-account-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
    </button>
    ${mailAccountsOpen ? `<div class="mail-account-menu" id="mailAccountMenu" role="menu" aria-label="Gmail accounts">
      ${options}
      <button type="button" class="mail-account-add" id="mailAddAccountBtn" role="menuitem">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>Add another account</span>
      </button>
    </div>` : ""}`;

  const toggle = $("mailAccountCurrent");
  if (toggle) toggle.addEventListener("click", () => mailSetAccountsOpen(!mailAccountsOpen));
  box.querySelectorAll("[data-mail-account]").forEach((button) => {
    button.addEventListener("click", () => mailSwitchAccount(button.dataset.mailAccount));
  });
  box.querySelectorAll("[data-mail-account-remove]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      mailAccountsOpen = false;
      mailRemoveAccount(button.dataset.mailAccountRemove);
    });
  });
  const add = $("mailAddAccountBtn");
  if (add) {
    add.addEventListener("click", () => {
      mailAccountsOpen = false;
      mailOpenGmailAccountDialog("");
    });
  }
}

function mailApplySortMenu() {
  const mode = mailSortMode();
  const labels = {
    smart: "Smart · junk last",
    newest: "Newest first",
    oldest: "Oldest first",
    unread: "Unread first",
  };
  document.querySelectorAll("[data-mail-sort]").forEach((option) => {
    const active = option.dataset.mailSort === mode;
    option.classList.toggle("active", active);
    option.setAttribute("aria-checked", active ? "true" : "false");
  });
  const button = $("mailSortBtn");
  if (button) button.title = "Sort: " + labels[mode];
}

function mailBindSortMenu() {
  const button = $("mailSortBtn");
  const menu = $("mailSortMenu");
  if (!button || !menu) return;
  mailApplySortMenu();
  const close = (focus) => {
    menu.classList.add("hidden");
    button.setAttribute("aria-expanded", "false");
    if (focus) button.focus();
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const nowHidden = menu.classList.toggle("hidden");
    button.setAttribute("aria-expanded", nowHidden ? "false" : "true");
  });
  menu.querySelectorAll("[data-mail-sort]").forEach((option) => {
    option.addEventListener("click", (event) => {
      event.stopPropagation();
      mailSetSortMode(option.dataset.mailSort);
      close(true);
      mailApplySortMenu();
      mailRenderList();
    });
  });
  document.addEventListener("click", (event) => {
    if (menu.classList.contains("hidden")) return;
    if (event.target && event.target.closest && event.target.closest("#mailSort")) return;
    close(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || menu.classList.contains("hidden")) return;
    close(true);
  });
}

function mailBindAccountsOnce() {
  document.addEventListener("click", (event) => {
    if (!mailAccountsOpen) return;
    // The toggle re-renders itself, so by the time the click bubbles here it
    // may already be detached from #mailAccounts. Match it on its own too.
    if (
      event.target &&
      event.target.closest &&
      event.target.closest("#mailAccounts, .mail-account-current")
    ) {
      return;
    }
    mailAccountsOpen = false;
    mailRenderAccounts();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !mailAccountsOpen) return;
    mailSetAccountsOpen(false);
  });
}

async function mailSwitchAccount(accountId) {
  if (!window.MailGmail || !accountId) return;
  mailAccountsOpen = false;
  const result = await window.MailGmail.switchAccount(accountId);
  if (result && result.error && typeof showSyncToast === "function") showSyncToast(result.error, "warning");
  mailActiveMessageId = null;
  mailCompose.remoteDraftId = null;
  if (mailIsOpen()) mailRenderAll();
  mailUpdateRailBadge();
}

function mailRemoveAccount(accountId) {
  if (!window.MailGmail || !accountId) return;
  const account = mailGmailAccounts().find((entry) => entry.id === accountId);
  const label = account && account.email ? account.email : "this account";
  if (!window.confirm("Remove " + label + " from Mail? Its messages stay in Gmail.")) return;
  mailActiveMessageId = null;
  mailCompose.remoteDraftId = null;
  window.MailGmail.removeAccount(accountId);
  if (mailIsOpen()) mailRenderAll();
  mailUpdateRailBadge();
}

function mailRenderConnection() {
  const box = $("mailConnection");
  if (!box) return;
  if (!window.MailGmail) {
    box.innerHTML = `<div class="mail-connection-card"><strong>Mail unavailable</strong><span>The mail provider script did not load.</span></div>`;
    return;
  }
  const accounts = mailGmailAccounts();
  const active = window.MailGmail.account();
  if (window.MailGmail.restoring && window.MailGmail.restoring()) {
    const pending = accounts.find((entry) => entry.id === window.MailGmail.activeId()) || accounts[0];
    box.innerHTML = `<div class="mail-connection-card connected">
      <div class="mail-connection-line"><span class="mail-connection-dot"></span><strong>Gmail</strong><span class="mail-connection-state">Connecting</span></div>
      <span class="mail-connection-email">${escapeHtml((pending && pending.email) || "Google Account")}</span>
      <span class="mail-connection-sync">Checking your Gmail session…</span>
    </div>`;
    return;
  }
  if (mailGmailReady()) {
    const folderState = window.MailGmail.folderState(mailActiveFolder);
    const syncError = window.MailGmail.foldersError() || folderState.error || "";
    const loading = !window.MailGmail.foldersLoaded() || (folderState.loading && !folderState.loaded);
    box.innerHTML = `<div class="mail-connection-card connected">
      <div class="mail-connection-line"><span class="mail-connection-dot"></span><strong>Gmail</strong><span class="mail-connection-state">Connected</span></div>
      <span class="mail-connection-email">${escapeHtml((active && active.email) || "Google Account")}${accounts.length > 1 ? ` · ${accounts.length} accounts` : ""}</span>
      ${loading ? `<span class="mail-connection-sync">Syncing messages…</span>` : ""}
      ${syncError ? `<span class="mail-connection-error">${escapeHtml(syncError)}</span>` : ""}
      <div class="mail-connection-actions">
        <button id="mailGmailRefreshBtn" class="mail-mini-btn" type="button">Refresh</button>
        <button id="mailGmailDisconnectBtn" class="mail-mini-btn" type="button">Remove</button>
      </div>
    </div>`;
    const refresh = $("mailGmailRefreshBtn");
    if (refresh) refresh.addEventListener("click", mailRefreshMailbox);
    const remove = $("mailGmailDisconnectBtn");
    if (remove) remove.addEventListener("click", () => mailRemoveAccount(window.MailGmail.activeId()));
    return;
  }
  if (accounts.length && active) {
    box.innerHTML = `<div class="mail-connection-card needs-reconnect">
      <div class="mail-connection-line"><span class="mail-connection-dot local"></span><strong>${escapeHtml(active.email || "Gmail")}</strong><span class="mail-connection-state">Sign in again</span></div>
      <span class="mail-connection-email">This mailbox needs a fresh Google sign-in.</span>
      <div class="mail-connection-actions">
        <button id="mailGmailConnectBtn" class="mail-mini-btn primary" type="button">Reconnect</button>
        <button id="mailGmailSetupBtn" class="mail-mini-btn" type="button">Setup</button>
      </div>
    </div>`;
    const connect = $("mailGmailConnectBtn");
    if (connect) connect.addEventListener("click", () => mailGmailConnectFlow());
    const setup = $("mailGmailSetupBtn");
    if (setup) setup.addEventListener("click", mailOpenGmailSetup);
    return;
  }
  const needsSetup = window.MailGmail.needsSetup();
  box.innerHTML = `<div class="mail-connection-card">
    <div class="mail-connection-line"><span class="mail-connection-dot local"></span><strong>Local mailbox</strong></div>
    <span class="mail-connection-email">No Gmail account connected — messages stay in this browser.</span>
    <div class="mail-connection-actions">
      <button id="mailGmailConnectBtn" class="mail-mini-btn primary" type="button">${needsSetup ? "Set up Gmail" : "Connect Gmail"}</button>
      <button id="mailGmailSetupBtn" class="mail-mini-btn" type="button">Setup</button>
    </div>
  </div>`;
  const connect = $("mailGmailConnectBtn");
  if (connect) connect.addEventListener("click", () => mailGmailConnectFlow());
  const setup = $("mailGmailSetupBtn");
  if (setup) setup.addEventListener("click", mailOpenGmailSetup);
}

function mailRenderToolbar() {
  const folder = mailFolderList().find((entry) => entry.id === mailActiveFolder);
  const title = $("mailFolderTitle");
  const sub = $("mailFolderSub");
  if (title) title.textContent = folder ? folder.label : "Mail";
  const messages = mailFolderMessages(mailActiveFolder);
  const gmailState = mailGmailReady() ? window.MailGmail.folderState(mailActiveFolder) : null;
  const meta = mailGmailReady() ? window.MailGmail.folderMeta(mailActiveFolder) : null;
  const total = meta ? meta.total : messages.length;
  const unread = meta ? meta.unread : messages.filter((message) => !message.read).length;
  if (sub) {
    if (mailGmailPending()) {
      sub.textContent = mailGmailRestoring() ? "Loading messages…" : "Sign in to Gmail to load messages";
    } else if (gmailState && !gmailState.error && !gmailState.loaded) sub.textContent = "Loading messages…";
    else if (gmailState && gmailState.error && !gmailState.loaded) sub.textContent = "Could not load this folder";
    else if (total) {
      sub.textContent = `${total} message${total === 1 ? "" : "s"}${
        unread ? ` · ${unread} unread` : ""
      }`;
    } else {
      sub.textContent = "No messages";
    }
  }
  const markAll = $("mailMarkAllReadBtn");
  if (markAll) {
    const canMark = mailActiveFolder === "inbox" || mailActiveFolder === "junk";
    markAll.classList.toggle("hidden", !canMark);
  }
  const refresh = $("mailRefreshBtn");
  if (refresh) refresh.classList.toggle("hidden", !mailGmailReady());
}

async function mailRefreshMailbox() {
  if (!mailGmailReady()) return;
  const button = $("mailGmailRefreshBtn") || $("mailRefreshBtn");
  if (button) button.disabled = true;
  const folder = mailActiveFolder;
  try {
    await Promise.all([
      window.MailGmail.ensureFolders(true),
      window.MailGmail.ensureFolder(folder, true),
    ]);
    if (mailActiveMessageId) {
      const message = mailFind(mailActiveMessageId);
      if (message && message.gmailMessage && !message.bodyLoaded) {
        await window.MailGmail.hydrate(message).catch(() => {});
      }
    }
    if (typeof showSyncToast === "function") showSyncToast("Mailbox refreshed", "success");
  } catch (error) {
    if (typeof showSyncToast === "function") showSyncToast("Could not refresh the mailbox", "warning");
  } finally {
    if (button) button.disabled = false;
    if (mailIsOpen()) mailRenderAll();
  }
}

function mailEnsureMailbox() {
  if (!mailGmailReady()) return;
  if (!window.MailGmail.foldersLoaded() && !window.MailGmail.foldersError() && !mailFoldersPending) {
    mailFoldersPending = true;
    window.MailGmail.ensureFolders()
      .catch(() => {})
      .finally(() => {
        mailFoldersPending = false;
        if (mailIsOpen()) {
          mailRenderFolders();
          mailRenderConnection();
          mailRenderToolbar();
        }
      });
  }
  const folderState = window.MailGmail.folderState(mailActiveFolder);
  if (!folderState.loaded && !folderState.loading && !folderState.error) {
    window.MailGmail.ensureFolder(mailActiveFolder)
      .catch(() => {})
      .finally(() => {
        if (mailIsOpen()) mailRenderAll();
      });
  }
}

function mailSenderLabel(message) {
  if (message.folder === "drafts") return "Draft";
  if (message.folder === "sent") return "To: " + (message.to || "—");
  return message.fromName || message.fromEmail || "Unknown";
}

function mailListRow(message) {
  const unread = !message.read && message.folder !== "drafts" && message.folder !== "sent";
  const event = mailEventInfo(message);
  const attachments = (message.attachments || []).length;
  const hasAttachments = attachments || message.hasAttachments;
  const likelyJunk = message.folder !== "junk" && mailIsLikelyJunk(message);
  const row = document.createElement("div");
  row.className = "mail-row" + (unread ? " unread" : "") + (message.id === mailActiveMessageId ? " selected" : "");
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.setAttribute("aria-label", message.subject || "(no subject)");
  row.dataset.mailId = message.id;
  row.innerHTML = `
    <span class="mail-unread-dot" aria-hidden="true"></span>
    <div class="mail-row-main">
      <div class="mail-row-top">
        <span class="mail-row-sender">${escapeHtml(mailSenderLabel(message))}</span>
        <span class="mail-row-date">${escapeHtml(mailFormatDate(message.date))}</span>
      </div>
      <div class="mail-row-subject">${escapeHtml(message.subject || "(no subject)")}</div>
      <div class="mail-row-preview">${escapeHtml(mailPreview(message))}</div>
      <div class="mail-row-tags">
        ${event && event.date ? `<span class="mail-tag event">${MAIL_ICONS.calendar}${escapeHtml(mailFormatDate(event.date))}</span>` : ""}
        ${hasAttachments ? `<span class="mail-tag">${MAIL_ICONS.clip}${attachments || ""}</span>` : ""}
        ${message.accountEmail ? `<span class="mail-tag account" title="${escapeHtml(message.accountEmail)}">${escapeHtml(message.accountEmail)}</span>` : ""}
        ${likelyJunk ? `<span class="mail-tag junk" title="Matched the junk heuristic">${MAIL_ICONS.junk}Likely junk</span>` : ""}
      </div>
    </div>
    <button class="mail-star-btn${message.starred ? " starred" : ""}" data-mail-star="${message.id}" title="${message.starred ? "Unstar" : "Star"}" aria-label="${message.starred ? "Unstar" : "Star"}">
      ${MAIL_ICONS.star}
    </button>`;
  row.addEventListener("click", (event) => {
    if (event.target.closest("[data-mail-star]")) return;
    mailOpenMessage(message.id);
  });
  row.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      mailOpenMessage(message.id);
    }
  });
  const star = row.querySelector("[data-mail-star]");
  if (star) {
    star.addEventListener("click", (event) => {
      event.stopPropagation();
      if (message.gmailMessage) {
        window.MailGmail.setFlag(message, !message.starred);
        return;
      }
      mailToggleStar(message.id);
      mailPersist();
      mailRenderList();
      mailRenderReader();
    });
  }
  return row;
}

function mailJunkNote(hidden) {
  const note = document.createElement("button");
  note.type = "button";
  note.className = "mail-junk-note";
  note.textContent = hidden ? `${hidden} likely junk hidden · Show` : "Hide likely junk";
  note.title = hidden
    ? "Show messages that look like ads or spam"
    : "Hide messages that look like ads or spam";
  note.addEventListener("click", () => {
    mailShowLikelyJunk = !!hidden;
    mailRenderList();
  });
  return note;
}

function mailRenderList() {
  const list = $("mailList");
  const empty = $("mailEmpty");
  if (!list) return;
  const allMessages = mailFolderMessages(mailActiveFolder);
  const junkHideable = mailActiveFolder === "inbox" || mailActiveFolder === "all";
  const junkCount = junkHideable
    ? allMessages.filter((message) => mailIsLikelyJunk(message)).length
    : 0;
  const hiddenJunk = junkHideable && !mailShowLikelyJunk ? junkCount : 0;
  const messages = hiddenJunk
    ? allMessages.filter((message) => !mailIsLikelyJunk(message))
    : allMessages;
  list.innerHTML = "";
  const gmailState = mailGmailReady() ? window.MailGmail.folderState(mailActiveFolder) : null;
  if (mailGmailPending() && !allMessages.length) {
    if (empty) {
      empty.classList.remove("hidden");
      empty.innerHTML = mailGmailRestoring()
        ? `<span class="mail-list-loading"><span class="mail-loading-dot"></span>Loading messages…</span>`
        : `<span>Gmail needs a fresh sign-in.</span><span class="mail-empty-error">Reconnect the account from the sidebar to load this folder.</span>`;
    }
    return;
  }
  if (gmailState && !gmailState.loaded && !allMessages.length) {
    if (empty) {
      empty.classList.remove("hidden");
      if (gmailState.error) {
        empty.innerHTML = `<span>Could not load this folder.</span><span class="mail-empty-error">${escapeHtml(gmailState.error)}</span><button type="button" class="mail-mini-btn" id="mailFolderRetryBtn">Try again</button>`;
        const retry = $("mailFolderRetryBtn");
        if (retry) {
          retry.addEventListener("click", () => {
            window.MailGmail.ensureFolder(mailActiveFolder, true).catch(() => {});
            mailRenderList();
          });
        }
      } else {
        empty.innerHTML = `<span class="mail-list-loading"><span class="mail-loading-dot"></span>Loading messages…</span>`;
      }
    }
    return;
  }
  if (!messages.length) {
    if (hiddenJunk) list.appendChild(mailJunkNote(hiddenJunk));
    if (empty) {
      empty.textContent =
        hiddenJunk
          ? "Nothing here besides likely junk."
          : mailActiveFolder === "drafts"
          ? "No drafts. New mail is saved here when you close it."
          : mailActiveFolder === "deleted"
          ? "Deleted is empty."
          : "Nothing in this folder.";
      empty.classList.remove("hidden");
    }
    return;
  }
  if (empty) empty.classList.add("hidden");
  if (
    (mailActiveFolder === "all" || mailActiveFolder === "logins") &&
    gmailState &&
    gmailState.errors
  ) {
    const failed = Object.values(gmailState.errors).filter(Boolean);
    if (failed.length) {
      const note = document.createElement("div");
      note.className = "mail-all-errors";
      note.textContent = "Some accounts could not load: " + failed.join(" · ");
      list.appendChild(note);
    }
  }
  if (junkHideable && (hiddenJunk || (mailShowLikelyJunk && junkCount))) {
    list.appendChild(mailJunkNote(hiddenJunk));
  }
  messages.forEach((message) => list.appendChild(mailListRow(message)));
}

function mailSafeHtml(html) {
  const box = document.createElement("div");
  box.innerHTML = html || "";
  box
    .querySelectorAll("script, style, iframe, object, embed, form, input, button, textarea, link, meta")
    .forEach((element) => element.remove());
  box.querySelectorAll("*").forEach((element) => {
    [...element.attributes].forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on")) element.removeAttribute(attribute.name);
      if (name === "href" && /^\s*javascript:/i.test(attribute.value)) element.removeAttribute(attribute.name);
      if (name === "src" && /^\s*javascript:/i.test(attribute.value)) element.removeAttribute(attribute.name);
    });
  });
  return box.innerHTML;
}

function mailAttachmentCanOpenInWord(attachment) {
  return (
    /\.(docx|txt|md|markdown|csv|json|html?|ics|log|xml|ya?ml)$/i.test(attachment.name || "") ||
    /^text\//i.test(attachment.type || "")
  );
}

async function mailOpenAttachmentInWord(attachment) {
  const file = await mailResolveAttachmentFile(attachment);
  if (!file) {
    if (typeof showSyncToast === "function") showSyncToast("That attachment could not be opened", "warning");
    return;
  }
  if (window.WordEditor && typeof window.WordEditor.openFile === "function") {
    window.WordEditor.openFile(file);
  } else if (typeof showSyncToast === "function") {
    showSyncToast("The Word editor is still loading — try again", "warning");
  }
}

async function mailDownloadAttachmentFlow(attachment) {
  if (!attachment) return;
  if (!attachment.gmailAttachment) {
    mailDownloadAttachment(attachment);
    return;
  }
  const file = await mailResolveAttachmentFile(attachment);
  if (!file) return;
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = attachment.name || "attachment";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function mailAttachmentHtml(attachment) {
  const canOpen = mailAttachmentCanOpenInWord(attachment);
  return `<div class="mail-attachment" data-mail-attachment="${escapeHtml(attachment.id)}">
    <span class="mail-attachment-icon">${escapeHtml((attachment.name || "").split(".").pop().slice(0, 4).toUpperCase())}</span>
    <div class="mail-attachment-text">
      <strong>${escapeHtml(attachment.name)}</strong>
      <span>${escapeHtml(mailFormatSize(attachment.size))}</span>
    </div>
    <div class="mail-attachment-actions">
      ${canOpen ? `<button class="mail-action-btn" data-mail-open-attachment="${escapeHtml(attachment.id)}">${MAIL_ICONS.note}<span>Open in Word</span></button>` : ""}
      <button class="mail-action-btn" data-mail-download-attachment="${escapeHtml(attachment.id)}">${MAIL_ICONS.clip}<span>Download</span></button>
    </div>
  </div>`;
}

function mailRenderReader() {
  const reader = $("mailReader");
  if (!reader) return;
  const message = mailActiveMessageId ? mailFind(mailActiveMessageId) : null;
  if (!message) {
    reader.innerHTML = `<div class="mail-reader-empty">
      <span class="mail-reader-empty-icon">${MAIL_ICONS.inbox}</span>
      <h3>Select a message</h3>
      <p>Read it here, then turn it into a task or a Word note.</p>
    </div>`;
    const main = $("mailMain");
    if (main) main.classList.remove("reading");
    return;
  }

  const event = mailEventInfo(message);
  const eventLabel = event && event.date
    ? `${event.date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}${
        event.hasTime ? " at " + event.date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : ""
      }${event.location ? " · " + event.location : ""}`
    : "";
  const inTrash = message.folder === "deleted" || message.folder === "junk";
  const actions = [];
  actions.push(`<button class="mail-primary-action" id="mailSaveTaskBtn" title="Create a task from this message">
    ${MAIL_ICONS.task}<span>${event ? "Save event to Tasks" : "Add to Tasks"}</span>
  </button>`);
  actions.push(`<button class="mail-action-btn" id="mailSaveNoteBtn" title="Open this message as a Word note">
    ${MAIL_ICONS.note}<span>Save as note</span>
  </button>`);
  if (inTrash) {
    actions.push(`<button class="mail-action-btn" id="mailRestoreBtn">${MAIL_ICONS.inbox}<span>Restore</span></button>`);
    actions.push(`<button class="mail-action-btn mail-danger-btn" id="mailDeleteForeverBtn">${MAIL_ICONS.deleted}<span>Delete forever</span></button>`);
  } else {
    actions.push(`<button class="mail-action-btn" id="mailJunkBtn">${MAIL_ICONS.junk}<span>Junk</span></button>`);
    actions.push(`<button class="mail-action-btn mail-danger-btn" id="mailDeleteBtn">${MAIL_ICONS.deleted}<span>Delete</span></button>`);
  }

  const loading = !!(message.gmailMessage && !message.bodyLoaded && !message.bodyError);
  const bodyHtml = loading
    ? `<div class="mail-reader-loading"><span class="mail-loading-dot"></span><span>Loading message…</span></div>`
    : message.bodyError
      ? `<div class="mail-reader-loading error"><strong>Could not load this message</strong><span>${escapeHtml(message.bodyError)}</span><button type="button" class="mail-mini-btn" id="mailReaderRetryBtn">Try again</button></div>`
      : `<div class="mail-reader-paper">${mailSafeHtml(message.body || "<p><br></p>")}</div>`;
  const footer = mailGmailReady()
    ? "Synced with Gmail · changes are saved to your mailbox."
    : "Saved in this browser only — no mail server is connected.";
  const readerFolderId =
    mailActiveFolder === "all" || mailActiveFolder === "logins"
      ? mailActiveFolder
      : message.folder;
  const readerFolder =
    (MAIL_FOLDERS.find((folder) => folder.id === readerFolderId) || {}).label || "Mail";
  const readerAccount = message.accountEmail ? " · " + message.accountEmail : "";

  reader.innerHTML = `
    <div class="mail-reader-head">
      <button class="mail-reader-back" id="mailReaderBackBtn" title="Back to messages">${MAIL_ICONS.back}<span>Back</span></button>
      <div class="mail-reader-topline">
        <span class="mail-reader-folder">${escapeHtml(readerFolder + readerAccount)}</span>
        <button class="mail-star-btn${message.starred ? " starred" : ""}" id="mailReaderStarBtn" title="${message.starred ? "Unstar" : "Star"}">
          ${MAIL_ICONS.star}
        </button>
      </div>
      <h2>${escapeHtml(message.subject || "(no subject)")}</h2>
      <div class="mail-reader-meta">
        <span class="mail-reader-avatar">${escapeHtml((message.fromName || message.fromEmail || "?").charAt(0).toUpperCase())}</span>
        <div class="mail-reader-from">
          <strong>${escapeHtml(message.fromName || message.fromEmail || "Unknown")}</strong>
          <span>${escapeHtml(message.fromEmail || "")}${message.to ? " → " + escapeHtml(message.to) : ""}</span>
        </div>
        <span class="mail-reader-date">${escapeHtml(new Date(message.date).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</span>
      </div>
      ${event && event.date ? `<div class="mail-event-banner">${MAIL_ICONS.calendar}<div><strong>${escapeHtml(event.title)}</strong><span>${escapeHtml(eventLabel)}</span></div></div>` : ""}
      <div class="mail-reader-actions">${actions.join("")}</div>
    </div>
    <div class="mail-reader-body">${bodyHtml}</div>
    ${(message.attachments || []).length ? `<div class="mail-attachments"><h3>Attachments</h3>${message.attachments.map(mailAttachmentHtml).join("")}</div>` : ""}
    <div class="mail-reader-foot">${footer}</div>`;

  const main = $("mailMain");
  if (main) main.classList.add("reading");

  const back = $("mailReaderBackBtn");
  if (back) {
    back.addEventListener("click", () => {
      mailActiveMessageId = null;
      if (main) main.classList.remove("reading");
      mailRenderList();
      mailRenderReader();
    });
  }
  const star = $("mailReaderStarBtn");
  if (star) {
    star.addEventListener("click", () => {
      if (message.gmailMessage) {
        window.MailGmail.setFlag(message, !message.starred);
        return;
      }
      mailToggleStar(message.id);
      mailPersist();
      mailRenderList();
      mailRenderReader();
    });
  }
  const taskBtn = $("mailSaveTaskBtn");
  if (taskBtn) taskBtn.addEventListener("click", () => mailMessageToTask(message));
  const noteBtn = $("mailSaveNoteBtn");
  if (noteBtn) noteBtn.addEventListener("click", () => mailMessageToNote(message));

  const moveMessage = (folder, label) => {
    if (message.gmailMessage) window.MailGmail.move(message, folder);
    else {
      mailMove(message.id, folder);
      mailPersist();
    }
    mailActiveMessageId = null;
    mailRenderAll();
    if (typeof showSyncToast === "function") showSyncToast(label, "success");
  };

  const junkBtn = $("mailJunkBtn");
  if (junkBtn) junkBtn.addEventListener("click", () => moveMessage("junk", "Moved to Junk"));
  const deleteBtn = $("mailDeleteBtn");
  if (deleteBtn) deleteBtn.addEventListener("click", () => moveMessage("deleted", "Moved to Deleted"));
  const restoreBtn = $("mailRestoreBtn");
  if (restoreBtn) restoreBtn.addEventListener("click", () => moveMessage("inbox", "Restored to Inbox"));
  const foreverBtn = $("mailDeleteForeverBtn");
  if (foreverBtn) {
    foreverBtn.addEventListener("click", () => {
      if (message.gmailMessage) window.MailGmail.deleteMessage(message);
      else {
        mailRemove(message.id);
        mailPersist();
      }
      mailActiveMessageId = null;
      mailRenderAll();
      if (typeof showSyncToast === "function") showSyncToast("Message deleted", "success");
    });
  }
  const retry = $("mailReaderRetryBtn");
  if (retry) {
    retry.addEventListener("click", () => {
      message.bodyError = "";
      message.hydrating = null;
      mailRenderReader();
      window.MailGmail.hydrate(message)
        .then(() => {
          if (mailIsOpen() && mailActiveMessageId === message.id) mailRenderReader();
        })
        .catch(() => {
          if (mailIsOpen() && mailActiveMessageId === message.id) mailRenderReader();
        });
    });
  }
  reader.querySelectorAll("[data-mail-open-attachment]").forEach((button) => {
    button.addEventListener("click", async () => {
      const attachment = (message.attachments || []).find((entry) => entry.id === button.dataset.mailOpenAttachment);
      if (attachment) await mailOpenAttachmentInWord(attachment);
    });
  });
  reader.querySelectorAll("[data-mail-download-attachment]").forEach((button) => {
    button.addEventListener("click", async () => {
      const attachment = (message.attachments || []).find((entry) => entry.id === button.dataset.mailDownloadAttachment);
      if (attachment) await mailDownloadAttachmentFlow(attachment);
    });
  });

  if (message.gmailMessage && !message.bodyLoaded && !message.bodyError && !message.hydrating) {
    window.MailGmail.hydrate(message)
      .then(() => {
        if (mailIsOpen() && mailActiveMessageId === message.id) mailRenderReader();
      })
      .catch(() => {
        if (mailIsOpen() && mailActiveMessageId === message.id) mailRenderReader();
      });
  }
}

window.mailGmailDidChange = function () {
  if (!currentUser) return;
  if (mailIsOpen()) mailRenderAll();
  else mailUpdateRailBadge();
};

function mailRenderAll() {
  if (!mailGmailReady() && !mailLoad()) return;
  if (mailActiveFolder === "all" && mailGmailAccounts().length < 2) mailActiveFolder = "inbox";
  mailRenderFolders();
  mailRenderConnection();
  mailRenderToolbar();
  mailRenderList();
  mailRenderReader();
  mailUpdateRailBadge();
  mailSetRailActive("mail");
  mailEnsureMailbox();
}

function mailSetFolder(folder) {
  mailActiveFolder = mailFolderList().some((entry) => entry.id === folder) ? folder : "inbox";
  mailActiveMessageId = null;
  const main = $("mailMain");
  if (main) main.classList.remove("reading");
  mailRenderAll();
}

async function mailOpenMessage(id) {
  const message = mailFind(id);
  if (!message) return;
  if (mailActiveFolder === "all" || message.accountId) {
    await mailOpenUnifiedMessage(message);
    return;
  }
  if (message.folder === "drafts") {
    await mailComposeOpen(message);
    return;
  }
  mailActiveMessageId = id;
  if (!message.read) {
    if (message.gmailMessage) {
      window.MailGmail.markRead(message, true);
    } else {
      message.read = true;
      mailPersist();
      mailUpdateRailBadge();
      mailRenderFolders();
      mailRenderToolbar();
    }
  }
  mailRenderList();
  mailRenderReader();
  const main = $("mailMain");
  if (main) main.classList.add("reading");
}

async function mailOpenUnifiedMessage(message) {
  if (!window.MailGmail || typeof window.MailGmail.openUnified !== "function") return;
  if (message.folder === "drafts") return;
  // Stay in the merged list. The provider routes every action through the
  // message's own account token, so reading it must not change the mailbox
  // the rest of the app is using.
  let target = null;
  try {
    target = await window.MailGmail.openUnified(message);
  } catch (error) {
    if (typeof showSyncToast === "function") {
      showSyncToast((error && error.message) || "That message could not be opened", "warning");
    }
    if (mailIsOpen()) mailRenderAll();
    return;
  }
  if (!target) {
    if (typeof showSyncToast === "function") showSyncToast("That message is no longer in its inbox", "warning");
    if (mailIsOpen()) mailRenderAll();
    return;
  }
  mailActiveMessageId = target.id;
  mailRenderAll();
  if (!target.read) window.MailGmail.markRead(target, true);
  mailRenderList();
  mailRenderReader();
  const main = $("mailMain");
  if (main) main.classList.add("reading");
}

function mailOpen(folder) {
  const app = $("app");
  if (!app) return;
  if (!mailGmailReady()) mailLoad();
  if (typeof window.closeWordEditor === "function" && window.WordEditor && window.WordEditor.isOpen()) {
    window.closeWordEditor();
  }
  if (!mailIsOpen()) {
    mailWasSidebarCollapsed = app.classList.contains("sidebar-collapsed");
    app.dataset.mailWasCollapsed = mailWasSidebarCollapsed ? "1" : "0";
  }
  app.classList.add("mail-open");
  app.classList.remove("sidebar-collapsed", "calendar-open");
  $("sidebar").classList.remove("open");
  $("mailSidebar").classList.remove("hidden");
  $("mailMain").classList.remove("hidden");
  $("mainContent").classList.add("hidden");
  $("menuBtn").classList.add("hidden");
  const previousFolder = mailActiveFolder;
  if (folder) mailActiveFolder = folder;
  else if (!mailActiveFolder) mailActiveFolder = previousFolder || "inbox";
  mailActiveMessageId = null;
  mailRenderAll();
}

function mailClose(options = {}) {
  const app = $("app");
  if (!app || !mailIsOpen()) return;
  mailAccountsOpen = false;
  const composeOverlay = $("mailComposeOverlay");
  if (composeOverlay && !composeOverlay.classList.contains("hidden")) {
    if (mailCompose.busy) return;
    mailComposeClose({ save: true });
  }
  app.classList.remove("mail-open", "mail-folders-open");
  app.classList.remove("sidebar-collapsed");
  $("mailSidebar").classList.add("hidden");
  $("mailMain").classList.add("hidden");
  $("mainContent").classList.remove("hidden");
  const backdrop = $("mailDrawerBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
  const wasCollapsed = app.dataset.mailWasCollapsed === "1";
  delete app.dataset.mailWasCollapsed;
  if (wasCollapsed) {
    app.classList.add("sidebar-collapsed");
    $("menuBtn").classList.remove("hidden");
  } else {
    $("menuBtn").classList.add("hidden");
  }
  mailSetRailActive("tasks");
  if (!options.silent && typeof render === "function") render();
}

function mailBack() {
  if (!mailIsOpen()) return false;
  const composeOverlay = $("mailComposeOverlay");
  if (composeOverlay && !composeOverlay.classList.contains("hidden")) {
    mailComposeClose({ save: true });
    return true;
  }
  const app = $("app");
  if (app && app.classList.contains("mail-folders-open")) {
    app.classList.remove("mail-folders-open");
    const backdrop = $("mailDrawerBackdrop");
    if (backdrop) backdrop.classList.add("hidden");
    return true;
  }
  if (mailActiveMessageId) {
    mailActiveMessageId = null;
    const main = $("mailMain");
    if (main) main.classList.remove("reading");
    mailRenderList();
    mailRenderReader();
    return true;
  }
  mailClose();
  return true;
}

window.MailApp = {
  open: mailOpen,
  close: mailClose,
  isOpen: mailIsOpen,
  back: mailBack,
};

async function mailMessageToTask(message) {
  if (typeof addTask !== "function") return;
  if (message.gmailMessage && !message.bodyLoaded) {
    await window.MailGmail.hydrate(message).catch(() => {});
  }
  const event = mailEventInfo(message);
  const title = (event && event.title) || message.subject || "Email";
  const notes = [
    "From: " + (message.fromName || "") + " <" + (message.fromEmail || "") + ">",
    "To: " + (message.to || ""),
    "Received: " + new Date(message.date).toLocaleString(),
    "",
    mailPlainText(message.body),
  ].join("\n");
  addTask({
    title,
    notes,
    project: "Inbox",
    due_at: event && event.date ? event.date.toISOString() : null,
    has_time: !!(event && event.hasTime),
    priority: 4,
    recurrence_rule: null,
    tags: ["mail"],
  }).then(() => {
    if (typeof showSyncToast === "function") {
      showSyncToast(event ? "Event saved to Tasks" : "Message saved to Tasks", "success");
    }
  }).catch((error) => {
    console.warn("Mail to task failed:", error);
    if (typeof showSyncToast === "function") showSyncToast("Could not save that task", "error");
  });
}

async function mailMessageToNote(message) {
  if (message.gmailMessage && !message.bodyLoaded) {
    await window.MailGmail.hydrate(message).catch(() => {});
  }
  if (window.WordEditor && typeof window.WordEditor.openNote === "function") {
    window.WordEditor.openNote(message.subject || "Mail note", mailNoteHtml(message));
    if (typeof showSyncToast === "function") showSyncToast("Opened as a Word note", "success");
    return;
  }
  if (typeof showSyncToast === "function") showSyncToast("The Word editor is still loading — try again", "warning");
}

// ---------- Compose ----------
function mailComposeSnapshot() {
  return {
    to: ($("mailComposeTo").value || "").trim(),
    subject: ($("mailComposeSubject").value || "").trim(),
    body: $("mailComposeBody").value || "",
    attachments: [...mailCompose.attachments],
  };
}

function mailComposeHasContent(snapshot) {
  return !!(snapshot.to || snapshot.subject || snapshot.body.trim() || snapshot.attachments.length);
}

function mailComposeRenderAttachments() {
  const box = $("mailComposeAttachments");
  if (!box) return;
  box.innerHTML = mailCompose.attachments.length
    ? mailCompose.attachments.map((attachment) => `<span class="mail-attachment-chip">
        ${MAIL_ICONS.clip}
        <span>${escapeHtml(attachment.name)}</span>
        <button type="button" data-mail-remove-attachment="${escapeHtml(attachment.id)}" title="Remove attachment" aria-label="Remove ${escapeHtml(attachment.name)}">✕</button>
      </span>`).join("")
    : "";
  box.querySelectorAll("[data-mail-remove-attachment]").forEach((button) => {
    button.addEventListener("click", () => {
      mailCompose.attachments = mailCompose.attachments.filter((entry) => entry.id !== button.dataset.mailRemoveAttachment);
      mailComposeRenderAttachments();
    });
  });
}

function mailComposeShowError(text) {
  const error = $("mailComposeError");
  if (!error) return;
  error.textContent = text || "";
  error.classList.toggle("hidden", !text);
}

function mailComposeSetBusy(busy, label) {
  mailCompose.busy = !!busy;
  ["mailComposeClose", "mailComposeDiscard", "mailComposeDraft", "mailComposeSend", "mailComposeAttachBtn"].forEach((id) => {
    const button = $(id);
    if (button) button.disabled = !!busy;
  });
  const send = $("mailComposeSend");
  if (send) send.textContent = busy && label ? label : "Send";
}

async function mailComposeOpen(draft) {
  const overlay = $("mailComposeOverlay");
  if (!overlay) return;
  if (draft && draft.gmailMessage && !draft.bodyLoaded) {
    try {
      await window.MailGmail.hydrate(draft);
    } catch (error) {
      return;
    }
  }
  const gmailDraft = !!(draft && draft.gmailMessage);
  mailCompose = {
    id: gmailDraft ? null : draft ? draft.id : null,
    remoteDraftId: gmailDraft ? draft.gmailDraftId || draft.id : null,
    provider: mailUsingGmail() ? "gmail" : "local",
    attachments: draft ? [...(draft.attachments || [])] : [],
    busy: false,
  };
  $("mailComposeHeading").textContent = draft ? "Edit draft" : "New message";
  $("mailComposeTo").value = draft ? draft.to || "" : "";
  $("mailComposeSubject").value = draft ? draft.subject || "" : "";
  $("mailComposeBody").value = draft ? mailPlainText(draft.body) : "";
  const hint = $("mailComposeHint");
  if (hint) {
    hint.textContent = mailCompose.provider === "gmail"
      ? "Gmail accepts up to 10 MB of attachments per message."
      : ".docx, .txt, .md and more — open them in Word later";
  }
  mailComposeShowError("");
  mailComposeRenderAttachments();
  overlay.classList.remove("hidden");
  window.requestAnimationFrame(() => {
    if (draft && !draft.to) $("mailComposeTo").focus();
    else if (draft) $("mailComposeBody").focus();
    else $("mailComposeTo").focus();
  });
}

function mailComposeHide() {
  const overlay = $("mailComposeOverlay");
  if (overlay) overlay.classList.add("hidden");
  mailComposeShowError("");
  mailCompose = { id: null, remoteDraftId: null, provider: "local", attachments: [], busy: false };
}

async function mailComposeSaveDraft(showToast) {
  const snapshot = mailComposeSnapshot();
  const empty = !snapshot.to && !snapshot.subject && !snapshot.body.trim() && !snapshot.attachments.length;

  if (mailCompose.provider === "gmail") {
    if (mailCompose.busy) return false;
    if (empty) {
      if (mailCompose.remoteDraftId) {
        const id = mailCompose.remoteDraftId;
        mailCompose.remoteDraftId = null;
        await window.MailGmail.deleteDraft(id);
      }
      return false;
    }
    mailComposeSetBusy(true);
    try {
      const saved = await window.MailGmail.saveDraft({
        to: snapshot.to,
        subject: snapshot.subject,
        bodyHtml: mailTextToHtml(snapshot.body),
        attachments: snapshot.attachments,
        remoteDraftId: mailCompose.remoteDraftId,
      });
      mailCompose.remoteDraftId = saved.id;
      mailCompose.attachments = saved.attachments || [];
      $("mailComposeHeading").textContent = "Edit draft";
      mailComposeRenderAttachments();
      mailComposeShowError("");
      if (mailIsOpen()) mailRenderAll();
      if (showToast && typeof showSyncToast === "function") showSyncToast("Draft saved to Gmail", "success");
      return true;
    } catch (error) {
      mailComposeShowError((error && error.message) || "Could not save the draft to Gmail.");
      return false;
    } finally {
      mailComposeSetBusy(false);
    }
  }

  if (empty) {
    if (mailCompose.id) {
      mailRemove(mailCompose.id);
      mailPersist();
      mailCompose.id = null;
      mailRenderAll();
    }
    return false;
  }
  const existing = mailCompose.id ? mailFind(mailCompose.id) : null;
  const me = mailMe();
  const draft = {
    id: mailCompose.id || mailNewId(),
    folder: "drafts",
    fromName: me.name,
    fromEmail: me.email,
    to: snapshot.to,
    subject: snapshot.subject || "(no subject)",
    body: mailTextToHtml(snapshot.body),
    date: new Date().toISOString(),
    read: true,
    starred: existing ? existing.starred : false,
    attachments: snapshot.attachments,
  };
  mailCompose.id = draft.id;
  mailUpsert(draft);
  mailPersist();
  mailRenderAll();
  if (showToast && typeof showSyncToast === "function") showSyncToast("Draft saved", "success");
  return true;
}

async function mailComposeClose(options = {}) {
  const overlay = $("mailComposeOverlay");
  if (!overlay || overlay.classList.contains("hidden")) return;
  if (mailCompose.busy) return;
  const hadContent = mailComposeHasContent(mailComposeSnapshot());
  if (options.save) {
    const saved = await mailComposeSaveDraft(false);
    if (hadContent && !saved) return;
  } else if (mailCompose.provider === "gmail" && mailCompose.remoteDraftId) {
    const id = mailCompose.remoteDraftId;
    mailCompose.remoteDraftId = null;
    await window.MailGmail.deleteDraft(id);
  } else if (mailCompose.id) {
    mailRemove(mailCompose.id);
    mailPersist();
  }
  mailComposeHide();
  if (mailIsOpen()) mailRenderAll();
}

async function mailComposeSend() {
  if (mailCompose.busy) return;
  const snapshot = mailComposeSnapshot();
  const addresses = String(snapshot.to || "")
    .split(/[;,]/)
    .map((address) => address.trim())
    .filter(Boolean);
  if (!addresses.length) {
    mailComposeShowError("Add at least one recipient in To.");
    $("mailComposeTo").focus();
    return;
  }
  const badAddress = addresses.find((address) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
  if (badAddress) {
    mailComposeShowError("That recipient address does not look right: " + badAddress);
    $("mailComposeTo").focus();
    return;
  }

  if (mailCompose.provider === "gmail") {
    mailComposeSetBusy(true, "Sending…");
    try {
      await window.MailGmail.send({
        to: addresses.join(", "),
        subject: snapshot.subject,
        bodyHtml: mailTextToHtml(snapshot.body),
        attachments: snapshot.attachments,
        remoteDraftId: mailCompose.remoteDraftId,
      });
      mailCompose.remoteDraftId = null;
      mailComposeHide();
      mailActiveFolder = "sent";
      mailActiveMessageId = null;
      mailRenderAll();
      if (typeof showSyncToast === "function") showSyncToast("Message sent with Gmail", "success");
    } catch (error) {
      mailComposeShowError((error && error.message) || "Gmail could not send that message.");
    } finally {
      mailComposeSetBusy(false);
    }
    return;
  }

  if (mailCompose.id) mailRemove(mailCompose.id);
  const me = mailMe();
  const sent = {
    id: mailNewId(),
    folder: "sent",
    fromName: me.name,
    fromEmail: me.email,
    to: snapshot.to,
    subject: snapshot.subject || "(no subject)",
    body: mailTextToHtml(snapshot.body),
    date: new Date().toISOString(),
    read: true,
    starred: false,
    attachments: snapshot.attachments,
  };
  mailUpsert(sent);
  mailPersist();
  mailComposeHide();
  mailActiveFolder = "sent";
  mailActiveMessageId = null;
  mailRenderAll();
  if (typeof showSyncToast === "function") showSyncToast("Message sent to Sent", "success");
}

function mailBindCompose() {
  const overlay = $("mailComposeOverlay");
  if (!overlay) return;
  $("mailComposeNewBtn").addEventListener("click", () => mailComposeOpen(null));
  $("mailComposeToolbarBtn").addEventListener("click", () => mailComposeOpen(null));
  $("mailComposeClose").addEventListener("click", () => mailComposeClose({ save: true }));
  $("mailComposeDiscard").addEventListener("click", () => mailComposeClose({ save: false }));
  $("mailComposeDraft").addEventListener("click", () => mailComposeSaveDraft(true));
  $("mailComposeSend").addEventListener("click", mailComposeSend);
  $("mailComposeAttachBtn").addEventListener("click", () => $("mailComposeFileInput").click());
  $("mailComposeFileInput").addEventListener("change", async (event) => {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    for (const file of files) {
      try {
        const attachment = await mailAttachmentFromFile(
          file,
          mailCompose.provider === "gmail" ? 10 * 1024 * 1024 : undefined
        );
        mailCompose.attachments.push(attachment);
        mailComposeRenderAttachments();
        mailComposeShowError("");
      } catch (error) {
        mailComposeShowError(error && error.message ? error.message : "Could not attach that file");
      }
    }
  });
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) mailComposeClose({ save: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.classList.contains("hidden")) {
      event.preventDefault();
      mailComposeClose({ save: true });
    }
  });
}

// ---------- Gmail connection ----------
function mailHandleGmailConnect(result) {
  if (!result) return;
  if (result.needsSetup) {
    mailOpenGmailSetup();
    return;
  }
  if (result.blocked) {
    mailOpenGmailAccountDialog(
      "",
      "Google blocked the account it picked. Type the Gmail address you want to use — a personal account works even when a school or work admin blocks third-party apps."
    );
    return;
  }
  if (result.error) {
    if (typeof showSyncToast === "function") showSyncToast(result.error, "warning");
    return;
  }
  if (result.started) {
    mailActiveMessageId = null;
    mailRenderAll();
    mailUpdateRailBadge();
  }
}

function mailGmailActiveEmail() {
  const active = window.MailGmail && typeof window.MailGmail.account === "function"
    ? window.MailGmail.account()
    : null;
  return active && active.email ? active.email : "";
}

function mailGmailConnectFlow() {
  if (!window.MailGmail) {
    if (typeof showSyncToast === "function") showSyncToast("The Gmail connector is still loading — try again", "warning");
    return;
  }
  if (window.MailGmail.needsSetup()) {
    mailOpenGmailSetup();
    return;
  }
  // Ask first: Google would otherwise use the browser's default Google
  // session, which is a dead end when that session is a blocked school account.
  mailOpenGmailAccountDialog(mailGmailActiveEmail());
}

function mailOpenGmailAccountDialog(prefill, note) {
  const overlay = $("mailGmailAccountOverlay");
  if (!overlay) return;
  const input = $("mailGmailAccountEmail");
  if (input) input.value = prefill || "";
  const hint = $("mailGmailAccountNote");
  if (hint) {
    hint.textContent = note ||
      "Leave this blank to use the account the browser already has, or type an address to send Google straight to that account.";
  }
  const error = $("mailGmailAccountError");
  if (error) {
    error.textContent = "";
    error.classList.add("hidden");
  }
  overlay.classList.remove("hidden");
  window.requestAnimationFrame(() => {
    if (input) input.focus();
  });
}

function mailCloseGmailAccountDialog() {
  const overlay = $("mailGmailAccountOverlay");
  if (overlay) overlay.classList.add("hidden");
}

function mailSubmitGmailAccount() {
  if (!window.MailGmail) return;
  const input = $("mailGmailAccountEmail");
  const error = $("mailGmailAccountError");
  const value = input ? input.value.trim() : "";
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    if (error) {
      error.textContent = "Enter a full address like you@gmail.com, or leave it blank.";
      error.classList.remove("hidden");
    }
    if (input) input.focus();
    return;
  }
  mailCloseGmailAccountDialog();
  window.MailGmail.connect(value).then(mailHandleGmailConnect);
}

function mailOpenGmailSetup() {
  const overlay = $("mailGmailSetupOverlay");
  if (!overlay) return;
  const input = $("mailGmailClientId");
  if (input) input.value = window.MailGmail ? window.MailGmail.clientId() || "" : "";
  const redirect = $("mailGmailOriginUri");
  if (redirect && window.MailGmail) redirect.textContent = window.MailGmail.origin();
  const error = $("mailGmailSetupError");
  if (error) {
    error.textContent = "";
    error.classList.add("hidden");
  }
  overlay.classList.remove("hidden");
  window.requestAnimationFrame(() => {
    if (input) input.focus();
  });
}

function mailCloseGmailSetup() {
  const overlay = $("mailGmailSetupOverlay");
  if (overlay) overlay.classList.add("hidden");
}

function mailSaveGmailSetup() {
  if (!window.MailGmail) return;
  const input = $("mailGmailClientId");
  const error = $("mailGmailSetupError");
  const value = input ? input.value.trim() : "";
  if (!/^\d+(?:-[A-Za-z0-9_-]+)?\.apps\.googleusercontent\.com$/.test(value)) {
    if (error) {
      error.textContent = "Paste the OAuth 2.0 Client ID from Google Cloud — it ends with .apps.googleusercontent.com.";
      error.classList.remove("hidden");
    }
    if (input) input.focus();
    return;
  }
  window.MailGmail.setClientId(value);
  mailCloseGmailSetup();
  mailOpenGmailAccountDialog("");
}

async function mailCopyGmailOrigin() {
  if (!window.MailGmail) return;
  const value = window.MailGmail.origin();
  try {
    await navigator.clipboard.writeText(value);
    if (typeof showSyncToast === "function") showSyncToast("JavaScript origin copied", "success");
  } catch (error) {
    if (typeof showSyncToast === "function") showSyncToast("Select the JavaScript origin and copy it", "warning");
  }
}

function mailBindGmailAccountDialog() {
  const overlay = $("mailGmailAccountOverlay");
  if (!overlay) return;
  const cancel = $("mailGmailAccountCancel");
  if (cancel) cancel.addEventListener("click", mailCloseGmailAccountDialog);
  const close = $("mailGmailAccountClose");
  if (close) close.addEventListener("click", mailCloseGmailAccountDialog);
  const cont = $("mailGmailAccountContinue");
  if (cont) cont.addEventListener("click", mailSubmitGmailAccount);
  const input = $("mailGmailAccountEmail");
  if (input) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        mailSubmitGmailAccount();
      }
    });
  }
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) mailCloseGmailAccountDialog();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.classList.contains("hidden")) {
      event.preventDefault();
      mailCloseGmailAccountDialog();
    }
  });
}

function mailGmailCloudAccount() {
  return typeof GOOGLE_CLOUD_ACCOUNT === "string" ? GOOGLE_CLOUD_ACCOUNT.trim() : "";
}

// Send the console to a named Google account. accountchooser.com's Email
// parameter switches Google away from whichever session the browser defaulted
// to, which a bare console link cannot do.
function mailGmailConsoleUrl(target) {
  const base = target || "https://console.cloud.google.com/";
  const email = mailGmailCloudAccount();
  if (!email) return base;
  let next = base;
  try {
    const url = new URL(base);
    url.searchParams.set("authuser", email);
    next = url.toString();
  } catch (error) {
    next = base;
  }
  return (
    "https://accounts.google.com/AccountChooser?Email=" + encodeURIComponent(email) +
    "&continue=" + encodeURIComponent(next)
  );
}

function mailApplyGmailConsoleLinks() {
  document.querySelectorAll("[data-gcloud]").forEach((link) => {
    link.href = mailGmailConsoleUrl(link.dataset.gcloud);
  });
  const label = $("mailGmailConsoleAccount");
  if (label) label.textContent = mailGmailCloudAccount() || "your Google account";
}

function mailBindGmailSetup() {
  const overlay = $("mailGmailSetupOverlay");
  if (!overlay) return;
  mailApplyGmailConsoleLinks();
  const cancel = $("mailGmailSetupCancel");
  if (cancel) cancel.addEventListener("click", mailCloseGmailSetup);
  const close = $("mailGmailSetupClose");
  if (close) close.addEventListener("click", mailCloseGmailSetup);
  const save = $("mailGmailSetupSave");
  if (save) save.addEventListener("click", mailSaveGmailSetup);
  const copy = $("mailGmailCopyOrigin");
  if (copy) copy.addEventListener("click", mailCopyGmailOrigin);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) mailCloseGmailSetup();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.classList.contains("hidden")) {
      event.preventDefault();
      mailCloseGmailSetup();
    }
  });
}

// ---------- Folder column width ----------
const MAIL_SIDEBAR_WIDTH_KEY = "tasks_mail_sidebar_width";
const MAIL_SIDEBAR_MIN = 200;
const MAIL_SIDEBAR_MAX = 460;
const MAIL_SIDEBAR_DEFAULT = 246;

function mailSidebarWidthBounds() {
  // Never let the folder column squeeze the message list out of the window.
  const room = Math.max(MAIL_SIDEBAR_MIN + 20, window.innerWidth - 560);
  return { min: MAIL_SIDEBAR_MIN, max: Math.min(MAIL_SIDEBAR_MAX, room) };
}

function mailApplySidebarWidth(width) {
  const sidebar = $("mailSidebar");
  if (!sidebar) return null;
  const bounds = mailSidebarWidthBounds();
  const next = Math.max(bounds.min, Math.min(bounds.max, Math.round(Number(width) || MAIL_SIDEBAR_DEFAULT)));
  sidebar.style.setProperty("--mail-sidebar-w", next + "px");
  const resizer = $("mailResizer");
  if (resizer) {
    resizer.setAttribute("aria-valuemin", String(bounds.min));
    resizer.setAttribute("aria-valuemax", String(bounds.max));
    resizer.setAttribute("aria-valuenow", String(next));
  }
  return next;
}

function mailSidebarLiveWidth() {
  const sidebar = $("mailSidebar");
  if (!sidebar) return MAIL_SIDEBAR_DEFAULT;
  const stored = parseFloat(sidebar.style.getPropertyValue("--mail-sidebar-w"));
  return stored || sidebar.getBoundingClientRect().width || MAIL_SIDEBAR_DEFAULT;
}

function mailSaveSidebarWidth() {
  try {
    localStorage.setItem(MAIL_SIDEBAR_WIDTH_KEY, String(Math.round(mailSidebarLiveWidth())));
  } catch (error) {
    // Private modes can refuse storage; the width still holds for this session.
  }
}

function mailStoredSidebarWidth() {
  try {
    return Number(localStorage.getItem(MAIL_SIDEBAR_WIDTH_KEY)) || 0;
  } catch (error) {
    return 0;
  }
}

function mailInitSidebarResizer() {
  const resizer = $("mailResizer");
  if (!resizer || !$("mailSidebar")) return;
  const saved = mailStoredSidebarWidth();
  if (saved) mailApplySidebarWidth(saved);

  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  const stop = () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove("dragging");
    document.body.classList.remove("mail-resizing");
    mailSaveSidebarWidth();
  };

  resizer.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    dragging = true;
    startX = event.clientX;
    startWidth = mailSidebarLiveWidth();
    resizer.classList.add("dragging");
    document.body.classList.add("mail-resizing");
    try {
      resizer.setPointerCapture(event.pointerId);
    } catch (error) {
      // Capture is a nicety; the drag works without it.
    }
    event.preventDefault();
  });
  resizer.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    mailApplySidebarWidth(startWidth + event.clientX - startX);
  });
  resizer.addEventListener("pointerup", stop);
  resizer.addEventListener("pointercancel", stop);
  resizer.addEventListener("lostpointercapture", stop);
  resizer.addEventListener("dblclick", () => {
    mailApplySidebarWidth(MAIL_SIDEBAR_DEFAULT);
    mailSaveSidebarWidth();
  });
  resizer.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 40 : 12;
    const bounds = mailSidebarWidthBounds();
    let next = null;
    if (event.key === "ArrowLeft") next = mailSidebarLiveWidth() - step;
    else if (event.key === "ArrowRight") next = mailSidebarLiveWidth() + step;
    else if (event.key === "Home") next = bounds.min;
    else if (event.key === "End") next = bounds.max;
    if (next === null) return;
    event.preventDefault();
    mailApplySidebarWidth(next);
    mailSaveSidebarWidth();
  });
  // A narrower window can strand a width that no longer fits.
  window.addEventListener("resize", () => {
    const stored = parseFloat($("mailSidebar").style.getPropertyValue("--mail-sidebar-w"));
    if (stored) mailApplySidebarWidth(stored);
  });
}

// ---------- Wiring ----------
(function mailWire() {
  const railTasks = $("railTasksBtn");
  const railMail = $("railMailBtn");
  const railWord = $("railWordBtn");
  const railSettings = $("railSettingsBtn");
  const railAvatar = $("railAvatar");
  if (!railTasks || !railMail) return;

  railTasks.addEventListener("click", () => {
    if (mailIsOpen()) mailClose({ silent: true });
    if (typeof switchToView === "function") switchToView("inbox", { label: "Tasks" });
  });
  railMail.addEventListener("click", () => mailOpen());
  if (railWord) {
    railWord.addEventListener("click", () => {
      if (typeof window.openWordEditor === "function") window.openWordEditor();
    });
  }
  const openAccount = () => {
    if (mailIsOpen()) mailClose({ silent: true });
    if (typeof openSettings === "function") openSettings("account");
  };
  if (railSettings) railSettings.addEventListener("click", openAccount);
  if (railAvatar) railAvatar.addEventListener("click", openAccount);

  const markAll = $("mailMarkAllReadBtn");
  if (markAll) {
    markAll.addEventListener("click", async () => {
      if (mailGmailReady()) {
        const count = await window.MailGmail.markAllRead(mailActiveFolder);
        if (count && typeof showSyncToast === "function") showSyncToast("Folder marked read", "success");
        return;
      }
      let changed = false;
      mailFolderMessages(mailActiveFolder).forEach((message) => {
        if (!message.read) {
          message.read = true;
          changed = true;
        }
      });
      if (changed) {
        mailPersist();
        mailRenderAll();
        if (typeof showSyncToast === "function") showSyncToast("Folder marked read", "success");
      }
    });
  }

  // Phone layout: compose lives in a floating button, Gmail/Outlook style.
  const composeFab = $("mailComposeFab");
  if (composeFab) composeFab.addEventListener("click", () => mailComposeOpen(null));

  const refresh = $("mailRefreshBtn");
  if (refresh) refresh.addEventListener("click", mailRefreshMailbox);

  const foldersBtn = $("mailFoldersBtn");
  if (foldersBtn) {
    foldersBtn.addEventListener("click", () => {
      const app = $("app");
      const open = app.classList.toggle("mail-folders-open");
      const backdrop = $("mailDrawerBackdrop");
      if (backdrop) backdrop.classList.toggle("hidden", !open);
    });
  }
  const backdrop = $("mailDrawerBackdrop");
  if (backdrop) {
    backdrop.addEventListener("click", () => {
      $("app").classList.remove("mail-folders-open");
      backdrop.classList.add("hidden");
    });
  }

  // Anything in the Tasks sidebar should pull Mail out of the way first.
  const sidebar = $("sidebar");
  if (sidebar) {
    sidebar.addEventListener(
      "click",
      (event) => {
        if (!mailIsOpen()) return;
        if (event.target.closest("#sidebarCollapseBtn")) return;
        mailClose({ silent: true });
      },
      true
    );
  }

  mailBindCompose();
  mailBindGmailSetup();
  mailBindGmailAccountDialog();
  mailBindAccountsOnce();
  mailBindSortMenu();
  mailInitSidebarResizer();
  mailUpdateRailBadge();
})();
