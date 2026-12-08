// ============================================================
// MAIL — local-first mailbox data
// ============================================================
// Local demo mailbox used when Gmail isn't connected: messages and
// attachments live in this browser's storage, scoped to the signed-in account,
// and "Send" files a message into Sent instead of contacting a provider.
// mail-gmail.js supplies the real Gmail provider when the user connects it.
const MAIL_STORE_PREFIX = "tasks_mail_v1_";
const MAIL_SORT_KEY_PREFIX = "tasks_mail_sort_v1_";
const MAIL_JUNK_THRESHOLD = 35;
const MAIL_SORT_MODES = ["smart", "newest", "oldest", "unread"];
// Login and account-security mail is moved out of the Inbox into its own
// folder. The subjects below are specific enough for newsletters that merely
// mention signing in to stay in the Inbox.
const MAIL_LOGIN_SUBJECT =
  /\b(security (alert|code|notice|activity)|verification code|verification link|verify (your )?(email|account|sign[- ]?in)|confirm your (email|account)|login (code|attempt|alert|link)|sign[- ]?in (alert|attempt|code|link|verification)|new (sign[- ]?in|login|device)|password (was |has been )?(reset|changed|updated)|reset your password|account (recovery|recovered|was recovered)|recovery (contact|code|email|phone|request)|2[- ]?step|two[- ]?factor|suspicious (sign[- ]?in|login|activity)|one[- ]?time (code|password)|authentication code|access code|otp)\b/i;
const MAIL_JUNK_PHRASES = [
  "you have won",
  "claim your prize",
  "claim your reward",
  "free money",
  "risk-free",
  "risk free",
  "act now",
  "limited time offer",
  "guaranteed income",
  "work from home",
  "make money fast",
  "no credit check",
  "wire transfer",
  "unclaimed funds",
  "crypto giveaway",
  "bitcoin giveaway",
  "miracle cure",
  "lose weight fast",
  "exclusive deal",
  "click here to claim",
  "verify your account",
  "account suspended",
  "viagra",
  "casino",
  "lottery",
  "free picks",
  "ends tomorrow",
  "last chance",
  "limited time",
  "shop now",
  "buy now",
  "add to cart",
  "coupon",
  "promo code",
  "discount",
  "% off",
  "save up to",
  "free shipping",
  "new arrivals",
  "clearance",
  "sale ends",
  "deal of the day",
  "exclusive offer",
  "don't miss",
  "unsubscribe",
  "view in browser",
  "newsletter",
  "earn coins",
  "coin pack",
  "extra year",
  "before it expires",
  "special offer",
  "today only",
  "flash sale",
  "free gift",
  "voucher",
  "limited offer",
  "subscribe",
];
const MAIL_MAX_ATTACHMENT_BYTES = 1100 * 1024;
const MAIL_FOLDERS = [
  { id: "inbox", label: "Inbox" },
  { id: "logins", label: "Logins" },
  { id: "drafts", label: "Drafts" },
  { id: "sent", label: "Sent" },
  { id: "deleted", label: "Deleted" },
  { id: "junk", label: "Junk" },
];

const mailState = {
  key: null,
  messages: [],
  loaded: false,
};

function mailUsingGmail() {
  return !!(
    window.MailGmail &&
    typeof window.MailGmail.isConnected === "function" &&
    window.MailGmail.isConnected()
  );
}

// A Gmail account is stored but has not finished restoring (or needs a fresh
// sign-in). The local demo mailbox stays out of the way meanwhile, so its
// sample messages never flash before the real inbox arrives.
function mailGmailPending() {
  return !!(
    window.MailGmail &&
    typeof window.MailGmail.hasAccounts === "function" &&
    window.MailGmail.hasAccounts() &&
    !mailUsingGmail()
  );
}

function mailGmailRestoring() {
  return !!(
    mailGmailPending() &&
    window.MailGmail &&
    typeof window.MailGmail.restoring === "function" &&
    window.MailGmail.restoring()
  );
}

function mailNewId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return "mail_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 9);
}

function mailStoreKey() {
  const userId = currentUser && currentUser.id ? currentUser.id : "local";
  return MAIL_STORE_PREFIX + userId;
}

function mailMe() {
  const email = (currentUser && currentUser.email) || "you@mizusuite.app";
  const meta = (currentUser && currentUser.user_metadata) || {};
  const rawName = meta.display_name || meta.full_name || meta.name || email.split("@")[0] || "You";
  return { name: String(rawName).trim() || "You", email };
}

function mailTextToHtml(text) {
  const lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
  if (!lines.some((line) => line.trim())) return "<p><br></p>";
  return lines
    .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : "<p><br></p>"))
    .join("");
}

function mailPlainText(html) {
  if (!html) return "";
  const box = document.createElement("div");
  box.innerHTML = String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, "\n");
  return (box.textContent || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function mailPreview(message) {
  const text =
    mailPlainText(message && message.body).replace(/\s+/g, " ").trim() ||
    String((message && message.preview) || "").replace(/\s+/g, " ").trim();
  return text.length > 140 ? text.slice(0, 140) + "…" : text;
}

function mailFormatDate(value) {
  const date = new Date(value || 0);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function mailFormatSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return (size / 1024).toFixed(size < 10 * 1024 ? 1 : 0) + " KB";
  return (size / (1024 * 1024)).toFixed(1) + " MB";
}

function mailAttachmentIsText(name, type) {
  return /^text\//i.test(type || "") || /\.(txt|md|markdown|csv|json|html?|ics|log|xml|ya?ml)$/i.test(name || "");
}

function mailAttachmentMime(name) {
  const ext = String(name || "").split(".").pop().toLowerCase();
  const map = {
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    doc: "application/msword",
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    json: "application/json",
    html: "text/html",
    ics: "text/calendar",
  };
  return map[ext] || "application/octet-stream";
}

function mailAttachmentFromFile(file, maxBytes) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error("No file selected"));
      return;
    }
    const limit = Number(maxBytes) > 0 ? Number(maxBytes) : MAIL_MAX_ATTACHMENT_BYTES;
    if (file.size > limit) {
      const label = limit >= 1024 * 1024 ? (limit / (1024 * 1024)).toFixed(1) + " MB" : Math.round(limit / 1024) + " KB";
      reject(new Error(file.name + " is larger than the " + label + " attachment limit"));
      return;
    }
    const textLike = mailAttachmentIsText(file.name, file.type);
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read " + file.name));
    reader.onload = () => {
      const attachment = {
        id: mailNewId(),
        name: file.name,
        type: file.type || mailAttachmentMime(file.name),
        size: file.size,
      };
      if (textLike && typeof reader.result === "string") attachment.text = reader.result;
      else attachment.data = reader.result;
      resolve(attachment);
    };
    if (textLike) reader.readAsText(file);
    else reader.readAsDataURL(file);
  });
}

function mailAttachmentFile(attachment) {
  if (!attachment) return null;
  try {
    if (typeof attachment.text === "string") {
      return new File([attachment.text], attachment.name, {
        type: attachment.type || mailAttachmentMime(attachment.name),
      });
    }
    if (typeof attachment.data === "string") {
      const comma = attachment.data.indexOf(",");
      const meta = attachment.data.slice(0, comma);
      const base64 = attachment.data.slice(comma + 1);
      const mimeMatch = /data:([^;]+)/.exec(meta);
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new File([bytes], attachment.name, {
        type: (mimeMatch && mimeMatch[1]) || attachment.type || mailAttachmentMime(attachment.name),
      });
    }
  } catch (error) {
    console.warn("Mail attachment could not be restored:", error);
  }
  return null;
}

function mailDownloadAttachment(attachment) {
  const file = mailAttachmentFile(attachment);
  if (!file) {
    if (typeof showSyncToast === "function") showSyncToast("That attachment is no longer in this mailbox", "warning");
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = attachment.name || "attachment";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function mailIcsStamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function mailNextFridayAt(hour) {
  const date = new Date();
  const delta = (5 - date.getDay() + 7) % 7;
  date.setDate(date.getDate() + (delta === 0 && date.getHours() >= hour ? 7 : delta));
  date.setHours(hour, 0, 0, 0);
  return date;
}

function mailSeedMessages() {
  const me = mailMe();
  const now = Date.now();
  const ago = (minutes) => new Date(now - minutes * 60 * 1000).toISOString();
  const eventDate = mailNextFridayAt(14);
  const invitation = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Mizusuite Mail//EN",
    "BEGIN:VEVENT",
    "UID:" + mailNewId() + "@mizusuite.app",
    "DTSTAMP:" + mailIcsStamp(new Date()),
    "DTSTART:" + mailIcsStamp(eventDate),
    "SUMMARY:Design review",
    "LOCATION:Atelier",
    "DESCRIPTION:Bring the new Tasks and Mail layout sketches.",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const atelierNotes = [
    "# Atelier notes",
    "",
    "## Mail sidebar",
    "- Inbox, Drafts, Sent, Deleted, Junk",
    "- Keep the task app's sidebar visible as an icon column",
    "",
    "## Capture",
    "- Mail can become a task",
    "- Mail can become a Word note",
    "- Attachments open in Word and stay editable",
    "",
    "> Read it, edit it, save it.",
  ].join("\n");

  return [
    {
      id: "seed-design-review",
      folder: "inbox",
      fromName: "Mizuki Akiyama",
      fromEmail: "mizuki@atelier.studio",
      to: me.email,
      subject: "Design review on Friday",
      body: mailTextToHtml(
        "Hi " + me.name + ",\n\nWe're reviewing the new Tasks and Mail layout on Friday at 2pm in the atelier. Bring the sidebar sketches and your notes on the task rebrand.\n\nThe invitation is attached.\n\n— Mizuki"
      ),
      date: ago(38),
      read: false,
      starred: true,
      attachments: [
        {
          id: "seed-ics",
          name: "design-review.ics",
          type: "text/calendar",
          size: invitation.length,
          text: invitation,
        },
      ],
    },
    {
      id: "seed-digest",
      folder: "inbox",
      fromName: "Mizusuite Weekly",
      fromEmail: "digest@mizusuite.app",
      to: me.email,
      subject: "Your week in tasks",
      body: mailTextToHtml(
        "Hello " + me.name + ",\n\nYou completed 12 tasks this week and kept a 6-day streak going. Upcoming holds three deadlines, and the new Mail tab now lives in the left rail.\n\nHave a calm week.\n— Mizusuite"
      ),
      date: ago(60 * 5),
      read: true,
      starred: false,
      attachments: [],
    },
    {
      id: "seed-atelier",
      folder: "inbox",
      fromName: "Mizuki Akiyama",
      fromEmail: "mizuki@atelier.studio",
      to: me.email,
      subject: "Notes from the atelier",
      body: mailTextToHtml(
        "I left my notes attached — open them in Word if you want to add anything before the review.\n\nMostly it's the folder list and the capture actions. Nothing fancy.\n\n— Mizuki"
      ),
      date: ago(60 * 26),
      read: false,
      starred: false,
      attachments: [
        {
          id: "seed-atelier-notes",
          name: "atelier-notes.md",
          type: "text/markdown",
          size: atelierNotes.length,
          text: atelierNotes,
        },
      ],
    },
    {
      id: "seed-sent-checklist",
      folder: "sent",
      fromName: me.name,
      fromEmail: me.email,
      to: "mizuki@atelier.studio",
      subject: "Re: Launch checklist",
      body: mailTextToHtml(
        "Sounds good. I'll bring the checklist and the attachment flow tomorrow.\n\n— " + me.name
      ),
      date: ago(60 * 30),
      read: true,
      starred: false,
      attachments: [],
    },
    {
      id: "seed-draft",
      folder: "drafts",
      fromName: me.name,
      fromEmail: me.email,
      to: "team@atelier.studio",
      subject: "Ideas for the mail sidebar",
      body: mailTextToHtml(
        "A few things I want to try:\n\n- Folders stay narrow and quiet\n- New mail opens over the app, not a new page\n- Turn a message into a task in one click"
      ),
      date: ago(60 * 8),
      read: true,
      starred: false,
      attachments: [],
    },
    {
      id: "seed-deleted",
      folder: "deleted",
      fromName: "Calendar",
      fromEmail: "calendar@mizusuite.app",
      to: me.email,
      subject: "Old reminder: submit timesheet",
      body: mailTextToHtml("This reminder was moved to Deleted.\n\nDue last Monday."),
      date: ago(60 * 50),
      read: true,
      starred: false,
      attachments: [],
    },
    {
      id: "seed-junk",
      folder: "junk",
      fromName: "Prize Desk",
      fromEmail: "winner@example.invalid",
      to: me.email,
      subject: "You have won a lifetime of inbox zero",
      body: mailTextToHtml("Claim your prize by replying with every password you own.\n\nThis is an obviously fake message for the Junk folder."),
      date: ago(60 * 74),
      read: false,
      starred: false,
      attachments: [],
    },
  ];
}

function mailNormalizeMessage(message) {
  if (!message || typeof message !== "object" || !message.id) return null;
  const folder = MAIL_FOLDERS.some((entry) => entry.id === message.folder) ? message.folder : "inbox";
  return {
    id: String(message.id),
    folder,
    fromName: String(message.fromName || "Unknown sender"),
    fromEmail: String(message.fromEmail || ""),
    to: String(message.to || ""),
    subject: String(message.subject || "(no subject)"),
    body: typeof message.body === "string" ? message.body : "",
    date: message.date || new Date().toISOString(),
    read: !!message.read,
    starred: !!message.starred,
    attachments: Array.isArray(message.attachments)
      ? message.attachments
          .filter((attachment) => attachment && attachment.name)
          .map((attachment) => ({
            id: String(attachment.id || mailNewId()),
            name: String(attachment.name),
            type: String(attachment.type || mailAttachmentMime(attachment.name)),
            size: Number(attachment.size) || 0,
            text: typeof attachment.text === "string" ? attachment.text : undefined,
            data: typeof attachment.data === "string" ? attachment.data : undefined,
          }))
      : [],
  };
}

function mailLoad() {
  const key = mailStoreKey();
  if (mailState.loaded && mailState.key === key) return mailState.messages;
  mailState.key = key;
  mailState.loaded = true;
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(key) || "null");
  } catch (error) {
    stored = null;
  }
  if (!stored || !Array.isArray(stored.messages)) {
    mailState.messages = mailSeedMessages();
    mailPersist();
  } else {
    mailState.messages = stored.messages.map(mailNormalizeMessage).filter(Boolean);
  }
  return mailState.messages;
}

function mailPersist() {
  if (!mailState.key) mailState.key = mailStoreKey();
  try {
    localStorage.setItem(
      mailState.key,
      JSON.stringify({ version: 1, messages: mailState.messages })
    );
    return true;
  } catch (error) {
    console.warn("Mailbox could not be saved:", error);
    if (typeof showSyncToast === "function") {
      showSyncToast("Mailbox storage is full — remove a large attachment", "warning");
    }
    return false;
  }
}

function mailAll() {
  return mailLoad();
}

function mailSortStoreKey() {
  const userId = currentUser && currentUser.id ? currentUser.id : "local";
  return MAIL_SORT_KEY_PREFIX + userId;
}

function mailSortMode() {
  let saved = "";
  try {
    saved = localStorage.getItem(mailSortStoreKey()) || "";
  } catch (error) {
    saved = "";
  }
  return MAIL_SORT_MODES.includes(saved) ? saved : "smart";
}

function mailSetSortMode(mode) {
  if (!MAIL_SORT_MODES.includes(mode)) return mailSortMode();
  try {
    localStorage.setItem(mailSortStoreKey(), mode);
  } catch (error) {
    // Private modes can refuse storage; sorting still applies this session.
  }
  return mode;
}

// Security alerts are account mail, not junk, even when they use urgent
// wording or a no-reply sender.
function mailIsLoginMessage(message) {
  if (!message) return false;
  if (message.folder === "sent" || message.folder === "drafts") return false;
  if (message.gmailPromotions) return false;
  return MAIL_LOGIN_SUBJECT.test(String(message.subject || ""));
}

// Deliberately conservative: a single marketing phrase or a no-reply sender is
// not enough. Only a combination crosses the threshold and earns the badge or
// the bottom slot in Smart sort. Gmail's own Promotions category and bulk
// headers are strong ad signals, so they cross it on their own.
function mailJunkScore(message) {
  if (!message) return 0;
  if (message.folder === "junk") return 100;
  if (message.folder === "sent" || message.folder === "drafts") return 0;
  if (mailIsLoginMessage(message)) return 0;
  if (message.gmailPromotions) return 100;
  let score = 0;
  if (message.listUnsubscribe) score += 20;
  if (/bulk|list|junk/i.test(String(message.precedence || ""))) score += 15;
  const subject = String(message.subject || "");
  const lowerSubject = subject.toLowerCase();
  const from = String(message.fromEmail || "").toLowerCase();
  const preview = String(message.preview || "");
  const body =
    typeof message.body === "string" ? message.body.replace(/<[^>]*>/g, " ").slice(0, 2000) : "";
  const text = (lowerSubject + " " + preview + " " + body).toLowerCase();
  MAIL_JUNK_PHRASES.forEach((phrase) => {
    if (text.includes(phrase)) score += 12;
  });
  const local = from.split("@")[0] || "";
  if (
    /^(winner|winnings|promo|promotions?|marketing|offers?|deals?|prize|lottery|noreply|no-reply|mailer-daemon|newsletter|news|digest|hello|updates?|notifications?)$/.test(
      local
    )
  ) {
    score += 15;
  }
  const domain = from.split("@")[1] || "";
  if (/\.(top|xyz|click|loan|win|work|zip|country|buzz)$/.test(domain)) score += 20;
  if (
    subject.replace(/[^A-Za-z]/g, "").length > 10 &&
    subject === subject.toUpperCase()
  ) {
    score += 10;
  }
  if (/!{2,}|\${2,}/.test(subject)) score += 6;
  if (/\b(verify your account|account suspended|final notice|urgent action|act immediately)\b/.test(lowerSubject)) {
    score += 12;
  }
  return Math.min(100, score);
}

function mailIsLikelyJunk(message) {
  return mailJunkScore(message) >= MAIL_JUNK_THRESHOLD;
}

function mailSortMessages(messages) {
  const list = Array.isArray(messages) ? messages.slice() : [];
  const mode = mailSortMode();
  const dateDesc = (a, b) => new Date(b.date || 0) - new Date(a.date || 0);
  if (mode === "oldest") {
    list.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
  } else if (mode === "unread") {
    list.sort((a, b) => (a.read === b.read ? 0 : a.read ? 1 : -1) || dateDesc(a, b));
  } else if (mode === "smart") {
    list.sort(
      (a, b) =>
        (mailIsLikelyJunk(a) ? 1 : 0) - (mailIsLikelyJunk(b) ? 1 : 0) || dateDesc(a, b)
    );
  } else {
    list.sort(dateDesc);
  }
  return list;
}

function mailFolderMessages(folder) {
  if (folder === "all") {
    return mailSortMessages(
      window.MailGmail && typeof window.MailGmail.allInboxMessages === "function"
        ? window.MailGmail.allInboxMessages()
        : []
    );
  }
  if (mailUsingGmail()) return mailSortMessages(window.MailGmail.folderMessages(folder));
  if (mailGmailPending()) return [];
  if (folder === "logins") {
    return mailSortMessages(
      mailLoad().filter((message) => message.folder === "inbox" && mailIsLoginMessage(message))
    );
  }
  if (folder === "inbox") {
    return mailSortMessages(
      mailLoad().filter((message) => message.folder === "inbox" && !mailIsLoginMessage(message))
    );
  }
  return mailSortMessages(mailLoad().filter((message) => message.folder === folder));
}

function mailFind(id) {
  if (mailUsingGmail()) return window.MailGmail.find(id);
  if (mailGmailPending()) return null;
  return mailLoad().find((message) => message.id === id) || null;
}

function mailUnreadCount(folder) {
  if (mailUsingGmail()) {
    return mailFolderMessages(folder).filter((message) => !message.read).length;
  }
  if (mailGmailPending()) return 0;
  return mailLoad().filter((message) => message.folder === folder && !message.read).length;
}

function mailFolderBadge(folder) {
  if (mailUsingGmail()) return window.MailGmail.folderBadge(folder);
  if (mailGmailPending()) return 0;
  if (folder === "inbox") return mailUnreadCount("inbox");
  if (folder === "logins") return mailUnreadCount("logins");
  if (folder === "drafts") return mailFolderMessages("drafts").length;
  if (folder === "deleted") return mailFolderMessages("deleted").length;
  if (folder === "junk") return mailUnreadCount("junk");
  return 0;
}

function mailTotalUnread() {
  if (mailUsingGmail()) return window.MailGmail.unreadCount();
  if (mailGmailPending()) return 0;
  return mailUnreadCount("inbox");
}

async function mailResolveAttachmentFile(attachment) {
  if (!attachment) return null;
  if (attachment.gmailAttachment) {
    if (!window.MailGmail) return null;
    try {
      return await window.MailGmail.fetchAttachmentFile(attachment);
    } catch (error) {
      console.warn("Gmail attachment could not be downloaded:", error);
      if (typeof showSyncToast === "function") {
        showSyncToast("That Gmail attachment could not be downloaded", "warning");
      }
      return null;
    }
  }
  return mailAttachmentFile(attachment);
}


function mailUpsert(message) {
  const normalized = mailNormalizeMessage(message);
  if (!normalized) return null;
  const index = mailState.messages.findIndex((entry) => entry.id === normalized.id);
  if (index >= 0) mailState.messages[index] = normalized;
  else mailState.messages.push(normalized);
  return normalized;
}

function mailRemove(id) {
  mailState.messages = mailState.messages.filter((message) => message.id !== id);
}

function mailSetRead(id, read) {
  const message = mailFind(id);
  if (!message) return;
  message.read = !!read;
}

function mailToggleStar(id) {
  const message = mailFind(id);
  if (!message) return false;
  message.starred = !message.starred;
  return message.starred;
}

function mailMove(id, folder) {
  const message = mailFind(id);
  if (!message) return null;
  message.folder = folder;
  return message;
}

function mailIcsDate(value) {
  const text = String(value || "").trim();
  let match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(text);
  if (match) {
    const parts = [
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    ];
    return match[7] ? new Date(Date.UTC(...parts)) : new Date(...parts);
  }
  match = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return null;
}

function mailParseIcs(text) {
  const unfolded = String(text || "").replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const block = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/.exec(unfolded);
  if (!block) return null;
  const body = block[1];
  const field = (name) => {
    const match = new RegExp("^" + name + "(?:;[^:\\n]*)?:(.*)$", "mi").exec(body);
    return match ? match[1].trim() : "";
  };
  const start = mailIcsDate(field("DTSTART"));
  if (!start) return null;
  return {
    summary: field("SUMMARY").replace(/\\,/g, ",").replace(/\\n/gi, " "),
    location: field("LOCATION").replace(/\\,/g, ","),
    description: field("DESCRIPTION").replace(/\\n/gi, "\n").replace(/\\,/g, ","),
    date: start,
    hasTime: !/^\d{8}$/.test(field("DTSTART")),
  };
}

function mailEventInfo(message) {
  if (!message) return null;
  const invitation = (message.attachments || []).find(
    (attachment) => typeof attachment.text === "string" && /\.ics$/i.test(attachment.name || "")
  );
  if (invitation) {
    const event = mailParseIcs(invitation.text);
    if (event && event.date) {
      return {
        title: event.summary || message.subject || "Event",
        date: event.date,
        hasTime: event.hasTime,
        location: event.location || "",
      };
    }
  }
  try {
    if (typeof parseSmartInput === "function") {
      let parsed = parseSmartInput(message.subject || "");
      // Only look in the body for plainly invitation-shaped subjects, so a
      // newsletter mentioning "this week" cannot turn into a fake event.
      if ((!parsed || !parsed.dueDate) && /\b(invite|invitation|rsvp|meeting|event)\b/i.test(message.subject || "")) {
        parsed = parseSmartInput(
          [message.subject || "", mailPlainText(message.body).slice(0, 300)].join(". ")
        );
      }
      if (parsed && parsed.dueDate) {
        return {
          title: message.subject || "Email",
          date: parsed.dueDate,
          hasTime: !!parsed.hasTime,
          location: "",
        };
      }
    }
  } catch (error) {
    // Natural-language dates are a bonus, not a requirement.
  }
  return null;
}

function mailNoteHtml(message) {
  const event = mailEventInfo(message);
  const rows = [
    `<p><strong>From:</strong> ${escapeHtml(message.fromName || "")} &lt;${escapeHtml(message.fromEmail || "")}&gt;</p>`,
    `<p><strong>To:</strong> ${escapeHtml(message.to || "")}</p>`,
    `<p><strong>Received:</strong> ${escapeHtml(new Date(message.date).toLocaleString())}</p>`,
  ];
  if (event && event.date) {
    rows.push(`<p><strong>Event:</strong> ${escapeHtml(event.date.toLocaleString())}${event.location ? " · " + escapeHtml(event.location) : ""}</p>`);
  }
  rows.push("<hr />");
  rows.push(message.body || "<p><br></p>");
  return rows.join("");
}
