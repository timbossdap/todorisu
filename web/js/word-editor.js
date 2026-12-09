// ============================================================
// WORD — full-screen document editor
// A Word-shaped page (title bar, menu, ribbon, paper) on the
// Mizuki palette, with Vim motions and local .docx import.
// ============================================================

const WORD_DOCS_KEY = "tasks_word_docs";
const WORD_ACTIVE_KEY = "tasks_word_active_doc";
const WORD_PREFS_KEY = "tasks_word_prefs";
const WORD_FS_DB = "mizusuite_word_fs";
const WORD_FS_STORE = "handles";
const WORD_FS_HANDLE_KEY = "autoSaveDir";
const WORD_DOCX_CDN = "https://cdn.jsdelivr.net/npm/docx@9.16.2/dist";
const WORD_DOCX_STYLESHEET = `
  a { color: #1155cc; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #999999; padding: 4pt; vertical-align: top; }
  blockquote { margin-left: 18pt; color: #555555; }
  pre, code { font-family: Consolas, monospace; }
`;
// localStorage is roughly 5 MB per origin. A document above this leaves no
// room for the next one, so imports drop embedded photos instead of failing
// the whole write.
const WORD_MAX_HTML = 1400000;

let wordDocMenuAnchor = null;

const WORD_PAPERS = {
  plum: { bg: "#241722", ink: "#f7e7ef" },
  midnight: { bg: "#141018", ink: "#efe6f0" },
  snow: { bg: "#fbf9f8", ink: "#241a20" },
  cream: { bg: "#f7efe2", ink: "#2b2318" },
  rose: { bg: "#fbdfe8", ink: "#351021" },
};

const WORD_TEXT_COLORS = [
  "#f7e7ef", "#d9bdcb", "#ffb4ab", "#f0c987", "#8fd6a8",
  "#9ecbff", "#d0bcff", "#f4bfd5", "#8a3b60", "#dc4c3e",
  "#f59e0b", "#10b981", "#38bdf8", "#a855f7", "#6b7280", "#1c1419",
];
const WORD_HIGHLIGHT_COLORS = [
  "transparent", "#f7e2a1", "#f6c6d4", "#bfe9cf", "#bfddf7",
  "#d9cdf7", "#ffd6b8", "#e7e0d2", "#f2a9b8",
];

const WORD_SHORTCUTS = [
  ["Ctrl S", "Save the document"],
  ["Ctrl F", "Find in document"],
  ["Ctrl B / I / U", "Bold, italic, underline"],
  ["Ctrl Z", "Undo"],
  ["Ctrl Shift Z", "Redo"],
  ["Alt Q", "Search tools and commands"],
  ["Esc", "Exit insert or visual mode"],
  ["?", "Toggle the Vim cheat sheet"],
  ["G then W", "Open Word from anywhere"],
];

const wordState = {
  open: false,
  docs: [],
  doc: null,
  prefs: null,
  mode: "normal",
  pending: null,
  count: "",
  vimCaret: null,
  visualAnchor: null,
  cursorFrame: 0,
  register: { html: "", text: "", linewise: false },
  saveTimer: null,
  flashTimer: null,
  readOnly: false,
  findMatches: [],
  findIndex: 0,
  zoom: 100,
  tab: "home",
  wasSidebarCollapsed: false,
  mammothPromise: null,
  docxPromise: null,
  imageCache: {},
  savedRange: null,
  dialogConfirm: null,
  paletteItems: [],
  paletteIndex: 0,
  toolMenuKey: null,
  lastFocus: null,
  folderHandle: null,
  folderName: "",
  folderPermission: "unknown",
  folderTimer: null,
  folderSaving: false,
  folderPending: false,
  folderSignature: "",
  folderWarned: false,
  folderDbPromise: null,
};

function wordDocEl() {
  return $("wordDoc");
}

function wordBlocks() {
  const doc = wordDocEl();
  return doc ? [...doc.children].filter((el) => el.nodeType === 1) : [];
}

function wordNewId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return "word_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function wordBlankDoc(title) {
  const now = Date.now();
  return {
    id: wordNewId(),
    title: title || "Untitled document",
    html: "",
    header: "",
    footer: "",
    headerOn: false,
    footerOn: false,
    pageNumbers: "none",
    citations: [],
    folderFile: "",
    createdAt: now,
    updatedAt: now,
    starred: false,
  };
}

// ---------- Preferences ----------

/**
 * Vim motions are a keyboard-first feature, so they default on for a desktop
 * window and off on a phone-sized one (the same 780px breakpoint the rest of
 * the app uses for its mobile layout). An explicit on/off choice always wins.
 */
function wordVimDefault() {
  try {
    return window.innerWidth > 780;
  } catch (e) {
    return true;
  }
}

function wordDefaultPrefs() {
  return {
    paper: "plum",
    width: "standard",
    ruler: true,
    vim: wordVimDefault(),
    spellcheck: true,
    textColor: "#f7e7ef",
    highlightColor: "#f7e2a1",
    margins: "normal",
    customMargins: null,
    orientation: "portrait",
    pageSize: "letter",
    columns: 1,
    lineNumbers: "none",
    pageBorders: "none",
    separatePages: false,
    readingView: false,
    suggesting: false,
    autoSaveFolder: false,
    lastLightPaper: "snow",
  };
}

function wordLoadPrefs() {
  const defaults = wordDefaultPrefs();
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(WORD_PREFS_KEY) || "null");
  } catch (e) {
    saved = null;
  }
  const prefs = { ...defaults, ...(saved && typeof saved === "object" ? saved : {}) };
  if (!WORD_PAPERS[prefs.paper]) prefs.paper = defaults.paper;
  if (!["narrow", "standard", "wide"].includes(prefs.width)) prefs.width = defaults.width;
  prefs.ruler = prefs.ruler !== false;
  // Only follow the device default until the user touches the Vim switch; after
  // that their choice is stored in prefs.vimExplicit and is respected forever.
  // Prefs written before this existed only count as a choice when they say off
  // (on was the old default), so phones that never touched it now start without
  // Vim while a desktop that deliberately turned it off keeps it off.
  const vimWasChosen = saved && (typeof saved.vimExplicit === "boolean"
    ? saved.vimExplicit
    : saved.vim === false);
  prefs.vim = vimWasChosen ? saved.vim !== false : wordVimDefault();
  prefs.spellcheck = prefs.spellcheck !== false;
  if (!["normal", "narrow", "wide", "custom"].includes(prefs.margins)) prefs.margins = defaults.margins;
  if (!["portrait", "landscape"].includes(prefs.orientation)) prefs.orientation = defaults.orientation;
  if (!["letter", "a4", "legal"].includes(prefs.pageSize)) prefs.pageSize = defaults.pageSize;
  prefs.columns = [1, 2, 3].includes(Number(prefs.columns)) ? Number(prefs.columns) : 1;
  if (!["none", "continuous"].includes(prefs.lineNumbers)) prefs.lineNumbers = "none";
  if (!["none", "box", "shadow"].includes(prefs.pageBorders)) prefs.pageBorders = "none";
  prefs.separatePages = !!prefs.separatePages;
  prefs.readingView = false;
  prefs.suggesting = !!prefs.suggesting;
  prefs.autoSaveFolder = !!prefs.autoSaveFolder;
  if (!WORD_PAPERS[prefs.lastLightPaper]) prefs.lastLightPaper = defaults.lastLightPaper;
  wordState.prefs = prefs;
  return prefs;
}

function wordSavePrefs() {
  try {
    localStorage.setItem(WORD_PREFS_KEY, JSON.stringify(wordState.prefs));
  } catch (e) {}
  if (wordState.open && wordState.doc) wordScheduleFolderSave();
}

function wordApplyPrefs() {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const page = $("wordPage");
  if (!page) return;
  page.dataset.paper = prefs.paper;
  page.dataset.width = prefs.width;
  page.dataset.margins = prefs.margins;
  page.dataset.orientation = prefs.orientation;
  page.dataset.pageSize = prefs.pageSize;
  page.dataset.columns = String(prefs.columns);
  page.dataset.lineNumbers = prefs.lineNumbers;
  page.dataset.pageBorders = prefs.pageBorders;
  page.classList.toggle("no-ruler", !prefs.ruler);
  page.classList.toggle("separate-pages", !!prefs.separatePages);
  page.classList.toggle("reading-view", !!prefs.readingView);
  page.classList.toggle("is-suggesting", !!prefs.suggesting);

  const geometry = {
    letter: { width: 860, height: 1056 },
    a4: { width: 840, height: 1123 },
    legal: { width: 900, height: 1408 },
  }[prefs.pageSize] || { width: 860, height: 1056 };
  const landscape = prefs.orientation === "landscape";
  page.style.setProperty("--word-sheet-width", Math.round(landscape ? Math.max(1040, geometry.width * 1.26) : geometry.width) + "px");
  page.style.setProperty("--word-page-min-height", Math.round(landscape ? Math.max(700, geometry.height * 0.72) : geometry.height) + "px");

  const preset = prefs.margins === "narrow" ? 36 : prefs.margins === "wide" ? 144 : 72;
  const custom = prefs.margins === "custom" && prefs.customMargins ? prefs.customMargins : null;
  const margin = (side) => custom && Number.isFinite(Number(custom[side])) ? Math.max(0, Number(custom[side])) * 96 : preset;
  page.style.setProperty("--word-pad-top", Math.round(margin("top")) + "px");
  page.style.setProperty("--word-pad-right", Math.round(margin("right")) + "px");
  page.style.setProperty("--word-pad-bottom", Math.round(margin("bottom")) + "px");
  page.style.setProperty("--word-pad-left", Math.round(margin("left")) + "px");

  wordApplyZoom();
  document.querySelectorAll("[data-word-width]").forEach((button) => {
    button.classList.toggle("is-on", button.dataset.wordWidth === prefs.width);
  });
  page.style.setProperty("--word-text-color", prefs.textColor);
  page.style.setProperty("--word-highlight-color", prefs.highlightColor);
  const doc = wordDocEl();
  if (doc) doc.spellcheck = !!prefs.spellcheck;
  wordUpdateVimUi();
  wordUpdateColorBars();
  wordUpdateZoomLabels();
  wordSyncToolStates();
  if (!$("wordNavigation").classList.contains("hidden")) wordRenderNavigation();
}

function wordUpdateColorBars() {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const textBar = $("wordTextColorBar");
  const highlightBar = $("wordHighlightBar");
  if (textBar) textBar.style.background = prefs.textColor;
  if (highlightBar) {
    highlightBar.style.background = prefs.highlightColor === "transparent" ? "transparent" : prefs.highlightColor;
    highlightBar.style.opacity = prefs.highlightColor === "transparent" ? ".35" : "1";
  }
}

// ---------- Header, footer and page numbers ----------
function wordHeaderHtml() {
  const header = $("wordHeader");
  if (!header) return "";
  const clone = header.cloneNode(true);
  clone.querySelectorAll(".word-page-number-field").forEach((field) => field.remove());
  return clone.innerHTML.trim();
}

function wordFooterHtml() {
  const footer = $("wordFooter");
  if (!footer) return "";
  const clone = footer.cloneNode(true);
  clone.querySelectorAll(".word-page-number-field").forEach((field) => field.remove());
  return clone.innerHTML.trim();
}

function wordUpdatePageNumberFields() {
  document.querySelectorAll(".word-page-number-field").forEach((field) => {
    field.textContent = "1";
  });
}

function wordRenderHeaderFooter() {
  const doc = wordState.doc;
  const header = $("wordHeader");
  const footer = $("wordFooter");
  if (!doc || !header || !footer) return;
  header.querySelectorAll(".word-page-number-field").forEach((field) => field.remove());
  footer.querySelectorAll(".word-page-number-field").forEach((field) => field.remove());
  header.innerHTML = doc.header || "";
  footer.innerHTML = doc.footer || "";
  if (doc.pageNumbers === "header") {
    header.insertAdjacentHTML("beforeend", '<span class="word-page-number-field" contenteditable="false" title="Page number">1</span>');
  } else if (doc.pageNumbers === "footer") {
    footer.insertAdjacentHTML("beforeend", '<span class="word-page-number-field" contenteditable="false" title="Page number">1</span>');
  }
  const showHeader = !!doc.headerOn || !!wordHeaderHtml() || doc.pageNumbers === "header";
  const showFooter = !!doc.footerOn || !!wordFooterHtml() || doc.pageNumbers === "footer";
  header.classList.toggle("hidden", !showHeader);
  footer.classList.toggle("hidden", !showFooter);
  wordUpdatePageNumberFields();
}

// ---------- Documents ----------
function wordLoadDocs() {
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem(WORD_DOCS_KEY) || "[]");
  } catch (e) {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  const docs = list
    .filter((entry) => entry && typeof entry === "object" && entry.id)
    .map((entry) => ({
      id: String(entry.id),
      title: String(entry.title || "Untitled document").slice(0, 160),
      html: typeof entry.html === "string" ? entry.html : "",
      header: typeof entry.header === "string" ? entry.header : "",
      footer: typeof entry.footer === "string" ? entry.footer : "",
      headerOn: !!entry.headerOn,
      footerOn: !!entry.footerOn,
      pageNumbers: ["header", "footer"].includes(entry.pageNumbers) ? entry.pageNumbers : "none",
      citations: Array.isArray(entry.citations) ? entry.citations.filter((source) => source && typeof source === "object").slice(0, 60) : [],
      folderFile: typeof entry.folderFile === "string" ? entry.folderFile : "",
      createdAt: Number(entry.createdAt) || Date.now(),
      updatedAt: Number(entry.updatedAt) || Date.now(),
      starred: !!entry.starred,
    }));
  if (!docs.length) docs.push(wordBlankDoc());
  wordState.docs = docs;
  wordState.doc = null;
  return docs;
}

function wordPersistDocs() {
  try {
    localStorage.setItem(WORD_DOCS_KEY, JSON.stringify(wordState.docs));
    return true;
  } catch (e) {
    wordSetSaveState("Not saved", true);
    wordFlash("This browser is out of local storage — export the document");
    return false;
  }
}

function wordOpenDoc(id) {
  const next = wordState.docs.find((entry) => entry.id === id);
  if (!next) return;
  if (wordState.doc && wordState.doc.id !== next.id) {
    wordSave();
    if (wordState.prefs && wordState.prefs.autoSaveFolder) wordAutoSaveToFolder(true, false);
  }
  wordState.doc = next;
  wordState.folderSignature = "";
  try {
    localStorage.setItem(WORD_ACTIVE_KEY, next.id);
  } catch (e) {}
  $("wordDocTitle").value = next.title;
  wordDocEl().innerHTML = next.html || "";
  wordNormalizeDoc();
  wordRenderHeaderFooter();
  $("wordStarBtn").classList.toggle("is-on", !!next.starred);
  $("wordStarBtn").setAttribute("aria-pressed", next.starred ? "true" : "false");
  wordSetReadOnly(false);
  wordUpdateDocChrome();
  wordUpdateCounts();
  wordUpdateToolbarState();
  wordSetSaveState("Saved");
  wordState.vimCaret = null;
  wordState.visualAnchor = null;
  wordSetMode(wordState.prefs && wordState.prefs.vim ? "normal" : "insert");
}

function wordNewDoc(title) {
  wordSave();
  const doc = wordBlankDoc(title);
  wordState.docs.unshift(doc);
  wordPersistDocs();
  wordOpenDoc(doc.id);
  wordSetTab("home");
  wordFlash("New document");
  window.requestAnimationFrame(() => {
    $("wordDocTitle").focus();
    $("wordDocTitle").select();
  });
}

function wordDuplicateDoc(id) {
  const source = id ? wordState.docs.find((entry) => entry.id === id) : wordState.doc;
  if (!source) return;
  wordSave();
  const copy = wordBlankDoc((source.title || "Untitled document") + " copy");
  copy.html = source.html || "";
  copy.header = source.header || "";
  copy.footer = source.footer || "";
  copy.headerOn = !!source.headerOn;
  copy.footerOn = !!source.footerOn;
  copy.pageNumbers = source.pageNumbers || "none";
  copy.citations = [...(source.citations || [])];
  copy.folderFile = "";
  copy.updatedAt = Date.now();
  wordState.docs.unshift(copy);
  wordPersistDocs();
  wordOpenDoc(copy.id);
  wordRenderDocList();
  wordSetTab("home");
  wordFlash("Made a copy");
}

function wordDeleteDoc(id) {
  const doc = wordState.docs.find((entry) => entry.id === id);
  if (!doc) return;
  const isActive = wordState.doc && wordState.doc.id === id;
  wordDialog({
    title: "Delete document?",
    bodyHtml: `<p>“${escapeHtml(doc.title)}” will be removed from this browser. This cannot be undone.</p>`,
    confirmText: "Delete",
    danger: true,
    onConfirm: () => {
      wordState.docs = wordState.docs.filter((entry) => entry.id !== id);
      if (!wordState.docs.length) wordState.docs.push(wordBlankDoc());
      wordPersistDocs();
      wordRenderDocList();
      if (isActive) {
        const next = [...wordState.docs].sort((a, b) => b.updatedAt - a.updatedAt)[0];
        wordState.doc = null;
        wordOpenDoc(next.id);
      }
      wordFlash("Document deleted");
    },
  });
}

function wordUpdateDocChrome() {
  const doc = wordState.doc;
  if (!doc) return;
  const title = doc.title || "Untitled document";
  if (document.activeElement !== $("wordDocTitle")) $("wordDocTitle").value = title;
  $("wordStarBtn").classList.toggle("is-on", !!doc.starred);
  $("wordStarBtn").setAttribute("aria-pressed", doc.starred ? "true" : "false");
  $("wordDocFoot").textContent = title + " · Mizusuite Word";
  $("wordSheetPage").textContent = "1";
}

function wordHtmlWordCount(html) {
  if (!html) return 0;
  const box = document.createElement("div");
  box.innerHTML = html;
  const text = (box.textContent || "").trim();
  return text ? text.split(/\s+/).length : 0;
}

function wordRelativeTime(timestamp) {
  const diff = Date.now() - (Number(timestamp) || 0);
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min ago";
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + " h ago";
  const days = Math.round(hours / 24);
  if (days < 7) return days + " d ago";
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function wordCloseDocRowMenu() {
  const menu = $("wordDocRowMenu");
  if (wordDocMenuAnchor) {
    wordDocMenuAnchor.setAttribute("aria-expanded", "false");
    wordDocMenuAnchor = null;
  }
  if (!menu) return;
  menu.classList.add("hidden");
  menu.innerHTML = "";
  delete menu.dataset.docId;
  delete menu.dataset.kind;
}

function wordPositionDocRowMenu(anchor) {
  const menu = $("wordDocRowMenu");
  if (!menu || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth || 214;
  const height = menu.offsetHeight || 240;
  const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8));
  menu.style.left = Math.round(left) + "px";
  menu.style.top = Math.round(top) + "px";
}

function wordOpenDocRowMenu(button, doc, kind) {
  const menu = $("wordDocRowMenu");
  if (!menu || !doc) return;
  const wasSame = !menu.classList.contains("hidden") && menu.dataset.docId === doc.id && menu.dataset.kind === kind;
  wordCloseDocRowMenu();
  if (wasSame) return;
  const item = (action, label, danger) =>
    `<button class="word-file-item word-doc-menu-item${danger ? " word-danger" : ""}" type="button" role="menuitem" data-doc-action="${action}"><span class="word-file-label">${label}</span></button>`;
  menu.innerHTML = kind === "share"
    ? [
        item("copy-text", "Copy as plain text"),
        item("copy-html", "Copy as rich text"),
        `<div class="word-file-sep" role="separator"></div>`,
        item("docx", "Download .docx"),
        item("html", "Download .html"),
        item("print", "Print document"),
      ].join("")
    : [
        item("open", "Open"),
        item("duplicate", "Make a copy"),
        item("rename", "Rename"),
        item("docx", "Download .docx"),
        item("pin", doc.starred ? "Unpin" : "Pin to top"),
        `<div class="word-file-sep" role="separator"></div>`,
        item("delete", "Delete", true),
      ].join("");
  menu.dataset.docId = doc.id;
  menu.dataset.kind = kind;
  menu.classList.remove("hidden");
  wordDocMenuAnchor = button;
  button.setAttribute("aria-expanded", "true");
  wordPositionDocRowMenu(button);
}

function wordRunDocRowAction(action, doc) {
  if (!doc) return;
  const useDoc = (callback) => {
    if (!wordState.doc || wordState.doc.id !== doc.id) {
      wordOpenDoc(doc.id);
      wordRenderDocList();
    }
    callback();
  };
  switch (action) {
    case "open":
      wordOpenDoc(doc.id);
      wordSetTab("home");
      window.requestAnimationFrame(() => {
        wordFocusDoc();
        wordPlaceCaretAtEnd();
        wordSetMode(wordState.prefs.vim ? "normal" : "insert");
      });
      break;
    case "duplicate":
      wordDuplicateDoc(doc.id);
      break;
    case "rename":
      wordOpenDoc(doc.id);
      wordSetTab("home");
      window.requestAnimationFrame(() => {
        const input = $("wordDocTitle");
        input.focus();
        input.select();
      });
      break;
    case "pin":
      doc.starred = !doc.starred;
      doc.updatedAt = Date.now();
      wordPersistDocs();
      wordRenderDocList();
      if (wordState.doc && wordState.doc.id === doc.id) wordUpdateDocChrome();
      wordFlash(doc.starred ? "Document pinned" : "Document unpinned");
      break;
    case "delete":
      wordDeleteDoc(doc.id);
      break;
    case "docx":
      useDoc(() => wordExport("docx"));
      break;
    case "html":
      useDoc(() => wordExport("html"));
      break;
    case "copy-text":
      useDoc(() => wordCopyPlainText());
      break;
    case "copy-html":
      useDoc(() => wordCopyRichText());
      break;
    case "print":
      useDoc(() => wordPrint());
      break;
    default:
      break;
  }
}

function wordRenderDocList() {
  const list = $("wordDocList");
  if (!list) return;
  wordCloseDocRowMenu();
  list.innerHTML = "";
  const docs = [...wordState.docs].sort((a, b) => {
    if (!!b.starred !== !!a.starred) return b.starred ? 1 : -1;
    return b.updatedAt - a.updatedAt;
  });
  $("wordDocCount").textContent = docs.length + (docs.length === 1 ? " document" : " documents");
  docs.forEach((doc) => {
    const row = document.createElement("div");
    row.className = "word-doc-row" + (wordState.doc && wordState.doc.id === doc.id ? " is-open" : "");
    const words = wordHtmlWordCount(doc.html);
    const place = doc.folderFile
      ? (wordState.folderName || "Auto-save folder") + " · " + doc.folderFile
      : "Mizusuite Word · " + words + " word" + (words === 1 ? "" : "s");
    row.innerHTML = `
      <button class="word-doc-open" type="button">
        <span class="word-doc-row-icon">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
        </span>
        <span class="word-doc-row-text">
          <span class="word-doc-row-title">${escapeHtml(doc.title)}</span>
          <span class="word-doc-row-meta">${escapeHtml(place)}</span>
        </span>
      </button>
      <span class="word-doc-row-actions">
        <button class="word-icon-btn word-doc-more" type="button" title="More options" aria-label="More options for ${escapeHtml(doc.title)}" aria-haspopup="menu" aria-expanded="false">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.6"></circle><circle cx="12" cy="12" r="1.6"></circle><circle cx="19" cy="12" r="1.6"></circle></svg>
        </button>
        <button class="word-icon-btn word-doc-share-btn" type="button" title="Share and export" aria-label="Share and export ${escapeHtml(doc.title)}" aria-haspopup="menu" aria-expanded="false">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line></svg>
        </button>
        <button class="word-icon-btn word-doc-star${doc.starred ? " is-on" : ""}" type="button" title="${doc.starred ? "Unpin" : "Pin"} document" aria-label="${doc.starred ? "Unpin" : "Pin"} ${escapeHtml(doc.title)}" aria-pressed="${doc.starred ? "true" : "false"}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="${doc.starred ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
        </button>
        <span class="word-doc-row-time">${escapeHtml(wordRelativeTime(doc.updatedAt))}</span>
      </span>
    `;
    row.querySelector(".word-doc-open").addEventListener("click", () => {
      wordOpenDoc(doc.id);
      wordSetTab("home");
      window.requestAnimationFrame(() => {
        wordFocusDoc();
        wordPlaceCaretAtEnd();
        wordSetMode(wordState.prefs.vim ? "normal" : "insert");
      });
    });
    row.querySelector(".word-doc-more").addEventListener("click", (event) => {
      event.stopPropagation();
      wordOpenDocRowMenu(event.currentTarget, doc, "more");
    });
    row.querySelector(".word-doc-share-btn").addEventListener("click", (event) => {
      event.stopPropagation();
      wordOpenDocRowMenu(event.currentTarget, doc, "share");
    });
    row.querySelector(".word-doc-star").addEventListener("click", () => {
      doc.starred = !doc.starred;
      doc.updatedAt = Date.now();
      wordPersistDocs();
      wordRenderDocList();
      if (wordState.doc && wordState.doc.id === doc.id) wordUpdateDocChrome();
      wordFlash(doc.starred ? "Document pinned" : "Document unpinned");
    });
    list.appendChild(row);
  });
}

// ---------- Saving ----------
function wordSetSaveState(text, saving) {
  const el = $("wordSaveState");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("is-saving", !!saving);
}

function wordScheduleSave() {
  if (!wordState.open || wordState.readOnly) return;
  clearTimeout(wordState.saveTimer);
  wordSetSaveState("Saving…", true);
  wordState.saveTimer = setTimeout(() => wordSave(), 650);
}

function wordSave(showFlash) {
  const doc = wordState.doc;
  if (!doc || !wordState.open) return;
  clearTimeout(wordState.saveTimer);
  doc.html = wordDocEl().innerHTML;
  doc.header = wordHeaderHtml();
  doc.footer = wordFooterHtml();
  doc.headerOn = !$("wordHeader").classList.contains("hidden");
  doc.footerOn = !$("wordFooter").classList.contains("hidden");
  doc.title = ($("wordDocTitle").value || "").trim() || "Untitled document";
  doc.updatedAt = Date.now();
  if (wordPersistDocs()) {
    try {
      localStorage.setItem(WORD_ACTIVE_KEY, doc.id);
    } catch (e) {}
    wordSetSaveState("Saved just now");
    if (showFlash) wordFlash("Saved to this browser");
    wordScheduleFolderSave();
  }
  wordUpdateDocChrome();
  wordUpdateCounts();
}

// ---------- Folder auto-save (File System Access API) ----------
function wordFolderSupported() {
  return typeof window.showDirectoryPicker === "function" && window.isSecureContext !== false;
}

function wordFolderOpenDb() {
  if (!("indexedDB" in window)) return Promise.reject(new Error("IndexedDB is unavailable"));
  if (wordState.folderDbPromise) return wordState.folderDbPromise;
  wordState.folderDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(WORD_FS_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WORD_FS_STORE)) db.createObjectStore(WORD_FS_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      wordState.folderDbPromise = null;
      reject(request.error || new Error("Could not open the folder store"));
    };
  });
  return wordState.folderDbPromise;
}

function wordFolderStoreHandle(handle) {
  return wordFolderOpenDb().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction(WORD_FS_STORE, "readwrite");
    transaction.objectStore(WORD_FS_STORE).put(handle, WORD_FS_HANDLE_KEY);
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error || new Error("Could not remember the folder"));
  }));
}

function wordFolderLoadHandle() {
  return wordFolderOpenDb().then((db) => new Promise((resolve, reject) => {
    const request = db.transaction(WORD_FS_STORE, "readonly").objectStore(WORD_FS_STORE).get(WORD_FS_HANDLE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("Could not load the folder"));
  }));
}

function wordFolderClearHandle() {
  return wordFolderOpenDb().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction(WORD_FS_STORE, "readwrite");
    transaction.objectStore(WORD_FS_STORE).delete(WORD_FS_HANDLE_KEY);
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error || new Error("Could not clear the folder"));
  }));
}

function wordFolderWithTimeout(promise, milliseconds, fallback) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), milliseconds)),
  ]);
}

async function wordFolderPermission(handle, request) {
  if (!handle) return "unknown";
  const options = { mode: "readwrite" };
  try {
    let state = handle.queryPermission
      ? await wordFolderWithTimeout(handle.queryPermission(options), 4000, "error")
      : "granted";
    if (state === "prompt" && request && handle.requestPermission) {
      state = await handle.requestPermission(options);
    }
    return state;
  } catch (e) {
    return "error";
  }
}

function wordUpdateFolderUi() {
  const hint = $("wordFileFolderHint");
  const reconnect = $("wordFileFolderReconnect");
  const saveNow = $("wordFileFolderSave");
  const turnOff = $("wordFileFolderOff");
  if (!hint && !reconnect && !saveNow && !turnOff) return;
  const enabled = !!(wordState.prefs && wordState.prefs.autoSaveFolder);
  const hasHandle = !!wordState.folderHandle;
  const granted = wordState.folderPermission === "granted";
  const supported = wordFolderSupported();
  let label = "Off";
  if (enabled) label = !supported ? "Unsupported" : granted ? "On" : hasHandle ? "Reconnect" : "Choose";
  if (hint) {
    hint.textContent = label;
    hint.classList.toggle("is-on", enabled && granted);
    hint.title = enabled && wordState.folderName ? wordState.folderName : "Auto-save a .docx copy to a local folder";
  }
  if (reconnect) reconnect.classList.toggle("hidden", !enabled || (hasHandle && granted) || !supported);
  if (saveNow) saveNow.disabled = !enabled || !hasHandle || !supported;
  if (turnOff) turnOff.disabled = !enabled;
}

function wordFolderSignature(doc) {
  const prefs = wordState.prefs || {};
  return JSON.stringify([
    doc.id, doc.title, doc.html, doc.header, doc.footer, doc.headerOn, doc.footerOn, doc.pageNumbers,
    prefs.pageSize, prefs.orientation, prefs.margins, prefs.customMargins, prefs.columns,
  ]);
}

async function wordFolderFilename(handle, doc) {
  const base = wordSafeFilenameFor(doc);
  const owned = new Set((wordState.docs || [])
    .filter((entry) => entry.id !== doc.id && entry.folderFile)
    .map((entry) => entry.folderFile));
  for (let index = 1; index <= 50; index++) {
    const name = base + (index === 1 ? "" : " (" + index + ")") + ".docx";
    if (owned.has(name)) continue;
    let exists = false;
    try {
      await handle.getFileHandle(name);
      exists = true;
    } catch (error) {
      if (error && error.name !== "NotFoundError") throw error;
    }
    // Overwrite the file this document already owns; leave unrelated files be.
    if (!exists || name === doc.folderFile) return name;
  }
  return base + " (" + Date.now().toString(36) + ").docx";
}

function wordScheduleFolderSave(delay) {
  if (!wordState.prefs || !wordState.prefs.autoSaveFolder || !wordState.doc) return;
  clearTimeout(wordState.folderTimer);
  wordState.folderTimer = setTimeout(() => {
    wordState.folderTimer = null;
    wordAutoSaveToFolder(false, false);
  }, typeof delay === "number" ? delay : 1400);
}

async function wordAutoSaveToFolder(force, manual) {
  const targetDoc = wordState.doc;
  if (!targetDoc) return;
  if (!wordState.prefs || !wordState.prefs.autoSaveFolder) {
    if (manual) wordFlash("Turn on auto-save to a folder first");
    return;
  }
  if (wordState.folderSaving) {
    wordState.folderPending = true;
    return;
  }
  let handle = wordState.folderHandle;
  if (!handle) {
    try {
      handle = await wordFolderLoadHandle();
    } catch (e) {
      handle = null;
    }
    if (handle) {
      wordState.folderHandle = handle;
      wordState.folderName = handle.name || "";
    }
  }
  if (!handle) {
    wordState.folderPermission = "unknown";
    wordUpdateFolderUi();
    if (manual) wordFlash("Choose an auto-save folder first");
    return;
  }
  let permission = wordState.folderPermission;
  if (permission !== "granted") {
    permission = await wordFolderPermission(handle, !!manual);
    wordState.folderPermission = permission;
    wordUpdateFolderUi();
  }
  if (permission !== "granted") {
    if (manual || !wordState.folderWarned) {
      wordFlash("Reconnect the auto-save folder to resume saving");
      wordState.folderWarned = true;
    }
    return;
  }
  const doc = targetDoc;
  const signature = wordFolderSignature(doc);
  if (!force && signature === wordState.folderSignature) return;
  wordState.folderSaving = true;
  wordState.folderPending = false;
  if (manual) wordSetSaveState("Saving to folder…", true);
  try {
    const blob = await wordBuildDocxBlob(doc);
    const filename = await wordFolderFilename(handle, doc);
    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    if (doc.folderFile && doc.folderFile !== filename) {
      try {
        await handle.removeEntry(doc.folderFile);
      } catch (e) {}
    }
    doc.folderFile = filename;
    wordPersistDocs();
    wordState.folderSignature = signature;
    wordState.folderWarned = false;
    wordSetSaveState("Saved to folder");
    if (manual) wordFlash("Saved " + filename + " to " + (handle.name || "folder"));
  } catch (error) {
    wordSetSaveState("Folder save failed");
    if (manual || !wordState.folderWarned) {
      wordFlash("Folder save failed: " + (error && error.message ? error.message : "unknown error"));
      wordState.folderWarned = true;
    }
  } finally {
    wordState.folderSaving = false;
    if (wordState.folderPending) {
      wordState.folderPending = false;
      wordScheduleFolderSave(600);
    }
  }
}

async function wordChooseAutoSaveFolder() {
  if (!wordFolderSupported()) {
    wordFlash("Folder auto-save needs Chrome or Edge on desktop");
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ id: "mizusuite-word-autosave", mode: "readwrite" });
    const permission = await wordFolderPermission(handle, true);
    if (permission !== "granted") {
      wordFlash("Folder access was not granted");
      return;
    }
    wordState.folderHandle = handle;
    wordState.folderName = handle.name || "";
    wordState.folderPermission = "granted";
    wordState.folderSignature = "";
    wordState.folderWarned = false;
    wordState.prefs.autoSaveFolder = true;
    wordSavePrefs();
    wordState.docs.forEach((doc) => { doc.folderFile = ""; });
    wordPersistDocs();
    try {
      await wordFolderStoreHandle(handle);
    } catch (e) {
      wordFlash("Folder set for this session, but could not be remembered");
    }
    wordUpdateFolderUi();
    wordFlash("Auto-save folder: " + (handle.name || "folder"));
    wordAutoSaveToFolder(true, true);
  } catch (error) {
    if (error && error.name === "AbortError") return;
    wordFlash("Could not use that folder: " + (error && error.message ? error.message : "unknown error"));
  }
}

async function wordReconnectAutoSaveFolder() {
  if (!wordFolderSupported()) {
    wordFlash("Folder auto-save needs Chrome or Edge on desktop");
    return;
  }
  let handle = wordState.folderHandle;
  if (!handle) {
    try {
      handle = await wordFolderLoadHandle();
    } catch (e) {
      handle = null;
    }
  }
  if (!handle) {
    wordFlash("Choose an auto-save folder first");
    return;
  }
  wordState.folderHandle = handle;
  wordState.folderName = handle.name || "";
  const permission = await wordFolderPermission(handle, true);
  wordState.folderPermission = permission;
  wordState.folderWarned = false;
  wordUpdateFolderUi();
  if (permission !== "granted") {
    wordFlash("Folder access was not restored");
    return;
  }
  wordState.prefs.autoSaveFolder = true;
  wordSavePrefs();
  wordFlash("Folder access restored");
  wordAutoSaveToFolder(true, true);
}

function wordTurnOffAutoSaveFolder() {
  clearTimeout(wordState.folderTimer);
  wordState.folderTimer = null;
  wordState.folderHandle = null;
  wordState.folderName = "";
  wordState.folderPermission = "unknown";
  wordState.folderSignature = "";
  wordState.folderWarned = false;
  wordState.prefs.autoSaveFolder = false;
  wordSavePrefs();
  wordFolderClearHandle().catch(() => {});
  wordUpdateFolderUi();
  wordFlash("Folder auto-save turned off");
}

async function wordRestoreAutoSaveFolder() {
  if (!wordState.prefs || !wordState.prefs.autoSaveFolder) {
    wordUpdateFolderUi();
    return;
  }
  if (!wordFolderSupported()) {
    wordUpdateFolderUi();
    return;
  }
  let handle = wordState.folderHandle;
  if (!handle) {
    try {
      handle = await wordFolderLoadHandle();
    } catch (e) {
      handle = null;
    }
  }
  if (!handle) {
    wordState.folderPermission = "unknown";
    wordUpdateFolderUi();
    return;
  }
  wordState.folderHandle = handle;
  wordState.folderName = handle.name || "";
  const permission = await wordFolderPermission(handle, false);
  wordState.folderPermission = permission;
  wordUpdateFolderUi();
  if (permission === "granted") wordScheduleFolderSave(900);
}

function wordFlash(message) {
  const el = $("wordFlash");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(wordState.flashTimer);
  wordState.flashTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

// ---------- Open / close ----------
function wordOpenEditor() {
  if (wordState.open) return;
  const page = $("wordPage");
  if (!page) return;
  wordLoadPrefs();
  if (!wordState.docs.length) wordLoadDocs();
  const activeId = localStorage.getItem(WORD_ACTIVE_KEY);
  const doc = wordState.docs.find((entry) => entry.id === activeId) || wordState.docs[0];

  wordState.open = true;
  wordState.lastFocus = document.activeElement;
  page.classList.remove("hidden", "backstage-open", "drawer-open", "focus-mode");
  page.classList.toggle("ribbon-collapsed", false);
  $("wordFocusExit").classList.add("hidden");
  $("wordReadingExit").classList.add("hidden");

  const app = $("app");
  wordState.wasSidebarCollapsed = app.classList.contains("sidebar-collapsed");
  app.classList.add("word-open", "sidebar-collapsed");
  app.classList.remove("word-sidebar-open");
  $("menuBtn").classList.add("hidden");
  document
    .querySelectorAll("#viewNavList .nav-item.active, #sidebar .project-item.active")
    .forEach((row) => row.classList.remove("active"));
  $("wordDrawerBackdrop").classList.add("hidden");
  $("sidebar").classList.remove("open");

  wordApplyPrefs();
  wordUpdateAvatar();
  wordOpenDoc(doc.id);
  wordUpdateFolderUi();
  wordRestoreAutoSaveFolder();
  wordSetTab("home");
  wordSetMode(wordState.prefs.vim ? "normal" : "insert");
  wordUpdateZoomLabels();

  window.requestAnimationFrame(() => {
    wordFocusDoc();
    try {
      document.execCommand("defaultParagraphSeparator", false, "p");
    } catch (e) {}
    if (!wordDocEl().textContent.trim()) wordPlaceCaretAtStart();
    else wordPlaceCaretAtEnd();
    wordUpdateCursorPos();
    if (wordState.prefs.vim) {
      wordFlash("Vim motions are on — press i to write, ? for the cheat sheet");
    }
  });
}

function wordCloseEditor() {
  if (!wordState.open) return;
  wordSave();
  clearTimeout(wordState.folderTimer);
  wordState.folderTimer = null;
  if (wordState.prefs && wordState.prefs.autoSaveFolder) wordAutoSaveToFolder(true, false);
  wordState.open = false;
  const page = $("wordPage");
  page.classList.add("hidden");
  page.classList.remove("backstage-open", "drawer-open", "focus-mode");
  document.querySelectorAll(".word-pop").forEach((pop) => pop.classList.add("hidden"));
  $("wordVimPanel").classList.add("hidden");
  $("wordFindBar").classList.add("hidden");
  $("wordPalette").classList.add("hidden");
  wordCloseCmdline();
  wordDialogClose();
  wordCloseFileMenu();
  wordCloseToolMenu();
  wordCloseDocRowMenu();
  wordToggleNavigation(false);
  wordCloseImmersive();
  wordState.savedRange = null;
  wordHideVimCursor();
  wordState.mode = "normal";
  wordState.pending = null;
  wordState.count = "";

  const app = $("app");
  app.classList.remove("word-open", "word-sidebar-open");
  $("wordDrawerBackdrop").classList.add("hidden");
  $("sidebar").classList.remove("open");
  // Put the task view's own active row (and counts) back.
  if (typeof render === "function") render();
  if (wordState.wasSidebarCollapsed) {
    app.classList.add("sidebar-collapsed");
    $("menuBtn").classList.remove("hidden");
  } else {
    app.classList.remove("sidebar-collapsed");
    $("menuBtn").classList.add("hidden");
  }
  if (wordState.lastFocus && typeof wordState.lastFocus.focus === "function") {
    try {
      wordState.lastFocus.focus();
    } catch (e) {}
  }
}

function wordToggleSidebar(show) {
  const app = $("app");
  const want = typeof show === "boolean" ? show : !app.classList.contains("word-sidebar-open");
  app.classList.toggle("word-sidebar-open", want);
  $("wordPage").classList.toggle("drawer-open", want);
  $("wordDrawerBackdrop").classList.toggle("hidden", !want);
  $("sidebar").classList.toggle("open", want);
}

function wordUpdateAvatar() {
  const avatar = $("wordAvatar");
  if (!avatar) return;
  const source = $("userAvatar");
  let initial = "T";
  if (source && source.textContent && source.textContent.trim()) initial = source.textContent.trim().charAt(0);
  else if (currentUser && currentUser.email) initial = currentUser.email.charAt(0);
  avatar.textContent = initial.toUpperCase();
}

// ---------- Tabs, backstage and popovers ----------
function wordSetTab(tab) {
  wordCloseFileMenu();
  wordCloseToolMenu();
  wordCloseDocRowMenu();
  wordState.tab = tab;
  const page = $("wordPage");
  const isFile = tab === "file";
  page.classList.toggle("backstage-open", isFile);
  // Choosing a tab should always show its tools, even if the ribbon was
  // collapsed with the chevron.
  if (!isFile) page.classList.remove("ribbon-collapsed");
  document.querySelectorAll("#wordMenuTabs .word-menu-tab").forEach((button) => {
    const active = button.dataset.wordMenu === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll("#wordRibbon .word-ribbon-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.wordPanel !== tab);
  });
  $("wordBackstage").classList.toggle("hidden", !isFile);
  if (isFile) {
    wordToggleNavigation(false);
    wordCloseImmersive();
    wordUpdateFolderUi();
    wordRenderDocList();
    wordSave();
  }
  wordScheduleVimCursor();
}

function wordToggleRibbon() {
  wordCloseToolMenu();
  if (wordState.tab === "file") {
    wordSetTab("home");
    return;
  }
  const page = $("wordPage");
  const collapsed = page.classList.toggle("ribbon-collapsed");
  page.classList.remove("backstage-open");
  document.querySelectorAll("#wordMenuTabs .word-menu-tab").forEach((button) => {
    button.classList.toggle("active", !collapsed && button.dataset.wordMenu === wordState.tab);
  });
  wordScheduleVimCursor();
}

function wordPositionFileMenu() {
  const menu = $("wordFileMenu");
  const anchor = document.querySelector('#wordMenuTabs [data-word-menu="file"]');
  if (!menu || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth || 316;
  const height = menu.offsetHeight || 470;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8));
  menu.style.left = Math.round(left) + "px";
  menu.style.top = Math.round(top) + "px";
}

function wordToggleFileMenu(force) {
  const menu = $("wordFileMenu");
  const tab = document.querySelector('#wordMenuTabs [data-word-menu="file"]');
  if (!menu) return;
  const open = typeof force === "boolean" ? force : menu.classList.contains("hidden");
  menu.classList.toggle("hidden", !open);
  if (tab) {
    tab.classList.toggle("is-open", open);
    tab.setAttribute("aria-expanded", open ? "true" : "false");
  }
  if (open) {
    wordCloseToolMenu();
    wordUpdateFolderUi();
    wordPositionFileMenu();
    menu.scrollTop = 0;
  } else {
    menu.querySelectorAll(".word-file-group").forEach((group) => {
      group.classList.remove("is-open");
      const button = group.querySelector(":scope > .word-file-item");
      if (button) button.setAttribute("aria-expanded", "false");
    });
  }
}

function wordCloseFileMenu() {
  const menu = $("wordFileMenu");
  if (menu && !menu.classList.contains("hidden")) wordToggleFileMenu(false);
}

function wordTogglePop(pop, anchor) {
  const el = $(pop);
  if (!el) return;
  const willOpen = el.classList.contains("hidden");
  document.querySelectorAll(".word-pop").forEach((other) => other.classList.add("hidden"));
  if (!willOpen) return;
  if (pop === "wordColorPop" && anchor) {
    wordBuildColorPop(anchor);
  }
  el.classList.remove("hidden");
}

function wordClosePops() {
  document.querySelectorAll(".word-pop").forEach((pop) => pop.classList.add("hidden"));
}

// ---------- Ribbon: selection helpers ----------
function wordFocusDoc() {
  const doc = wordDocEl();
  if (!doc || wordState.readOnly) return;
  try {
    doc.focus({ preventScroll: true });
  } catch (e) {
    doc.focus();
  }
  wordScheduleVimCursor();
}

function wordSelectionInDoc() {
  const selection = window.getSelection();
  return !!(selection && selection.rangeCount && wordDocEl().contains(selection.anchorNode));
}

function wordRestoreSelection() {
  const hadSelection = wordSelectionInDoc();
  wordFocusDoc();
  if (hadSelection && wordSelectionInDoc()) return;
  // Clicking a ribbon select moves focus out of the page. Put back the range
  // that was selected before that, then fall back to the Vim caret.
  const saved = wordState.savedRange;
  const doc = wordDocEl();
  if (saved && doc && doc.contains(saved.startContainer)) {
    try {
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(saved);
      return;
    } catch (e) {}
  }
  if (wordState.vimCaret) wordSelectPoint(wordState.vimCaret);
  else wordPlaceCaretAtStart();
}

function wordReadOnlyBlock() {
  if (!wordState.readOnly) return false;
  wordFlash("Read-only — switch to Editing to make changes");
  return true;
}

function wordExec(command) {
  if (wordState.readOnly && command !== "copy") {
    wordReadOnlyBlock();
    return;
  }
  wordRestoreSelection();
  try {
    document.execCommand(command, false, null);
  } catch (e) {}
  wordAfterChange();
}

function wordExecValue(command, value) {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  try {
    document.execCommand(command, false, value);
  } catch (e) {}
  wordAfterChange();
}

function wordClearFormat() {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  try {
    document.execCommand("removeFormat", false, null);
  } catch (e) {}
  const blocks = wordBlocks();
  const point = wordCaretPoint();
  if (point) {
    const block = blocks[point.blockIndex];
    if (block) {
      const range = document.createRange();
      range.selectNodeContents(block);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      document.execCommand("removeFormat", false, null);
      document.execCommand("formatBlock", false, "<p>");
      wordSelectPoint({ blockIndex: Math.max(0, blocks.indexOf(block)), offset: 0 });
    }
  }
  wordAfterChange();
}

function wordPasteFromClipboard() {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
    wordFlash("Press Ctrl+V to paste");
    return;
  }
  navigator.clipboard.readText().then((text) => {
    if (!text) return;
    wordRestoreSelection();
    document.execCommand("insertText", false, text);
    wordAfterChange();
    wordFlash("Pasted");
  }).catch(() => wordFlash("Press Ctrl+V to paste"));
}

function wordApplyFontSize(size) {
  if (!size || wordReadOnlyBlock()) return;
  wordRestoreSelection();
  document.execCommand("styleWithCSS", false, false);
  document.execCommand("fontSize", false, "7");
  wordDocEl().querySelectorAll('font[size="7"]').forEach((font) => {
    const span = document.createElement("span");
    span.style.fontSize = size + "px";
    while (font.firstChild) span.appendChild(font.firstChild);
    font.replaceWith(span);
  });
  wordAfterChange();
}

function wordApplyFontFamily(family) {
  if (!family || wordReadOnlyBlock()) return;
  wordRestoreSelection();
  document.execCommand("fontName", false, family);
  wordAfterChange();
}

function wordApplyLineHeight(value) {
  if (!value || wordReadOnlyBlock()) return;
  const blocks = wordSelectedBlocks();
  blocks.forEach((block) => {
    block.style.lineHeight = value;
  });
  wordAfterChange();
  wordFlash("Line spacing " + value);
}

function wordSelectedBlocks() {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return [];
  const range = selection.getRangeAt(0);
  const first = wordBlockOf(range.startContainer);
  const last = wordBlockOf(range.endContainer);
  const blocks = wordBlocks();
  if (!first || !last) return [];
  const a = blocks.indexOf(first);
  const b = blocks.indexOf(last);
  return blocks.slice(Math.min(a, b), Math.max(a, b) + 1);
}

function wordApplyIndent(side, inches) {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  const blocks = wordSelectedBlocks();
  if (!blocks.length) {
    wordFlash("Place the cursor in a paragraph first");
    return;
  }
  const value = Math.max(0, Math.min(4, Number(inches) || 0));
  blocks.forEach((block) => {
    if (side === "right") block.style.marginRight = value + "in";
    else block.style.marginLeft = value + "in";
  });
  wordAfterChange();
  wordFlash((side === "right" ? "Right" : "Left") + " indent: " + value + " in");
}

function wordApplySpacing(position, points) {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  const blocks = wordSelectedBlocks();
  if (!blocks.length) {
    wordFlash("Place the cursor in a paragraph first");
    return;
  }
  const value = Math.max(0, Math.min(72, Number(points) || 0));
  blocks.forEach((block) => {
    if (position === "after") block.style.marginBottom = value + "pt";
    else block.style.marginTop = value + "pt";
  });
  wordAfterChange();
  wordFlash("Spacing " + position + ": " + value + " pt");
}

function wordUpdateLayoutInputs() {
  if (!wordState.open || wordState.readOnly) return;
  const active = document.activeElement;
  if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
  const selection = window.getSelection();
  const block = selection && selection.rangeCount ? wordBlockOf(selection.anchorNode) : null;
  if (!block) return;
  const style = window.getComputedStyle(block);
  const left = $("wordIndentLeft");
  const right = $("wordIndentRight");
  const before = $("wordSpacingBefore");
  const after = $("wordSpacingAfter");
  if (left) left.value = String(Math.round(((parseFloat(style.marginLeft) || 0) / 96) * 100) / 100);
  if (right) right.value = String(Math.round(((parseFloat(style.marginRight) || 0) / 96) * 100) / 100);
  if (before) before.value = String(Math.round(parseFloat(style.marginTop) || 0));
  if (after) after.value = String(Math.round(parseFloat(style.marginBottom) || 0));
}

// ---------- Track changes ----------
function wordCaretCanTrack() {
  if (!wordState.prefs || !wordState.prefs.suggesting || wordState.readOnly) return false;
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return false;
  return wordSelectionInDoc();
}

function wordTrackInsertion(length) {
  if (!wordCaretCanTrack() || !length) return;
  const selection = window.getSelection();
  const range = selection.getRangeAt(0);
  if (!range.collapsed) return;
  const node = range.startContainer;
  if (!node || node.nodeType !== 3) return;
  const offset = range.startOffset;
  if (offset < length) return;
  const parent = node.parentElement;
  if (!parent || parent.closest(".word-insertion, .word-deletion, .word-page-break, .word-bibliography")) return;
  try {
    const insertedNode = node.splitText(offset - length);
    const tail = insertedNode.splitText(length);
    const insertion = document.createElement("span");
    insertion.className = "word-insertion";
    insertion.textContent = insertedNode.nodeValue;
    parent.replaceChild(insertion, insertedNode);
    const previous = insertion.previousSibling;
    if (previous && previous.nodeType === 1 && previous.classList.contains("word-insertion")) {
      previous.appendChild(document.createTextNode(insertion.textContent));
      insertion.remove();
      const after = document.createRange();
      after.setStart(previous.lastChild, previous.lastChild.nodeValue.length);
      after.collapse(true);
      selection.removeAllRanges();
      selection.addRange(after);
    } else {
      const after = document.createRange();
      after.setStart(tail, 0);
      after.collapse(true);
      selection.removeAllRanges();
      selection.addRange(after);
    }
  } catch (e) {}
}

function wordTrackDeletion(event) {
  if (!wordCaretCanTrack()) return;
  const backward = event.inputType === "deleteContentBackward";
  if (!backward && event.inputType !== "deleteContentForward") return;
  const selection = window.getSelection();
  const range = selection.getRangeAt(0);
  if (!wordDocEl().contains(range.startContainer) && !wordDocEl().contains(range.endContainer)) return;
  const startParent = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
  if (startParent && startParent.closest && startParent.closest(".word-insertion, .word-deletion")) return;
  let target = null;
  if (!range.collapsed) {
    target = range.cloneRange();
  } else if (range.startContainer.nodeType === 3) {
    const node = range.startContainer;
    const offset = range.startOffset;
    if (backward && offset > 0) {
      target = document.createRange();
      target.setStart(node, offset - 1);
      target.setEnd(node, offset);
    } else if (!backward && offset < node.length) {
      target = document.createRange();
      target.setStart(node, offset);
      target.setEnd(node, offset + 1);
    }
  }
  if (!target) return;
  const removed = target.toString();
  if (!removed || !removed.trim()) return;
  event.preventDefault();
  const deletion = document.createElement("span");
  deletion.className = "word-deletion";
  deletion.contentEditable = "false";
  deletion.title = "Deleted: " + removed;
  deletion.textContent = removed;
  target.deleteContents();
  target.insertNode(deletion);
  const caret = document.createRange();
  if (backward) caret.setStartBefore(deletion);
  else caret.setStartAfter(deletion);
  caret.collapse(true);
  selection.removeAllRanges();
  selection.addRange(caret);
  wordAfterChange();
}

function wordApplyBlockStyle(tag) {
  if (!tag || wordReadOnlyBlock()) return;
  wordRestoreSelection();
  document.execCommand("formatBlock", false, "<" + tag + ">");
  wordAfterChange();
  wordUpdateToolbarState();
}

function wordApplyColor(kind, color) {
  if (wordReadOnlyBlock()) return;
  const prefs = wordState.prefs;
  if (kind === "highlight") {
    prefs.highlightColor = color;
    wordRestoreSelection();
    document.execCommand("styleWithCSS", false, true);
    document.execCommand("hiliteColor", false, color);
  } else {
    prefs.textColor = color;
    wordRestoreSelection();
    document.execCommand("styleWithCSS", false, true);
    document.execCommand("foreColor", false, color);
  }
  wordSavePrefs();
  wordApplyPrefs();
  wordClosePops();
  wordAfterChange();
}

function wordBuildColorPop(anchor) {
  const pop = $("wordColorPop");
  if (!pop || !anchor) return;
  const kind = anchor.id === "wordHighlightBtn" ? "highlight" : "text";
  const colors = kind === "highlight" ? WORD_HIGHLIGHT_COLORS : WORD_TEXT_COLORS;
  pop.dataset.kind = kind;
  pop.innerHTML = `<div class="word-pop-title">${kind === "highlight" ? "Highlight" : "Text color"}</div><div class="word-color-grid"></div>`;
  const grid = pop.querySelector(".word-color-grid");
  colors.forEach((color, index) => {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "word-swatch" + (color === "transparent" ? " word-swatch-clear" : "");
    swatch.title = color === "transparent" ? "No highlight" : color;
    if (color !== "transparent") swatch.style.background = color;
    swatch.innerHTML = color === "transparent" ? "∅" : "";
    if ((kind === "highlight" ? wordState.prefs.highlightColor : wordState.prefs.textColor) === color) {
      swatch.classList.add("is-on");
    }
    swatch.addEventListener("click", () => wordApplyColor(kind, color));
    grid.appendChild(swatch);
  });
  const rect = anchor.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 206)) + "px";
  // The phone quick bar sits on the bottom edge, so its popover opens upwards.
  if (anchor.closest(".word-mobilebar")) {
    pop.style.top = Math.max(8, rect.top - 214) + "px";
  } else {
    pop.style.top = Math.min(rect.bottom + 7, window.innerHeight - 200) + "px";
  }
}

// ---------- Insert ----------
function wordInsertHtmlAtCaret(html) {
  const doc = wordDocEl();
  if (!doc) return;
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || !doc.contains(selection.anchorNode)) {
    doc.insertAdjacentHTML("beforeend", html);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const template = document.createElement("template");
  template.innerHTML = html;
  const last = template.content.lastChild;
  range.insertNode(template.content);
  if (last) {
    range.setStartAfter(last);
    range.collapse(true);
  } else {
    range.collapse(true);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function wordInsertHtml(html) {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  let inserted = false;
  try {
    inserted = document.execCommand("insertHTML", false, html);
  } catch (e) {}
  if (!inserted) wordInsertHtmlAtCaret(html);
  wordNormalizeDoc();
  wordAfterChange();
}

function wordInsertTable(rows, columns) {
  const r = Math.max(1, Math.min(8, parseInt(rows, 10) || 2));
  const c = Math.max(1, Math.min(8, parseInt(columns, 10) || 2));
  let html = '<table class="word-table"><tbody>';
  for (let row = 0; row < r; row++) {
    html += "<tr>";
    for (let col = 0; col < c; col++) {
      html += row === 0 ? "<th>" + (col === 0 ? "Heading" : "") + "</th>" : "<td><br></td>";
    }
    html += "</tr>";
  }
  html += "</tbody></table><p><br></p>";
  wordInsertHtml(html);
  wordFlash(r + " × " + c + " table inserted");
}

function wordInsertImageFromUrl(url) {
  if (wordReadOnlyBlock()) return;
  const clean = String(url || "").trim();
  if (!clean) return;
  if (!/^(https?:|data:image\/)/i.test(clean)) {
    wordFlash("Use an http(s) image link");
    return;
  }
  wordInsertHtml('<img src="' + escapeHtml(clean) + '" alt="">');
  wordFlash("Image inserted");
}

function wordInsertLink(url) {
  if (wordReadOnlyBlock()) return;
  const clean = String(url || "").trim();
  if (!clean) return;
  if (!/^(https?:|mailto:|#)/i.test(clean)) {
    wordFlash("Use an http(s) or mailto link");
    return;
  }
  wordRestoreSelection();
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && wordSelectionInDoc()) {
    document.execCommand("createLink", false, clean);
    wordAfterChange();
  } else {
    wordInsertHtml('<a href="' + escapeHtml(clean) + '">' + escapeHtml(clean) + "</a> ");
  }
  wordFlash("Link inserted");
}

function wordInsertTableOfContents() {
  const headings = [...wordDocEl().querySelectorAll("h1, h2, h3")];
  if (!headings.length) {
    wordFlash("Add a Title or Heading first");
    return;
  }
  const stamp = Date.now().toString(36);
  const items = headings.map((heading, index) => {
    const id = "word-toc-" + stamp + "-" + index;
    heading.id = id;
    const label = (heading.textContent || "").trim() || "Untitled heading";
    const indent = heading.tagName === "H3" ? ' style="margin-left:18px"' : heading.tagName === "H2" ? ' style="margin-left:9px"' : "";
    return '<li' + indent + '><a href="#' + id + '">' + escapeHtml(label) + "</a></li>";
  }).join("");
  wordInsertHtml('<ul class="word-toc">' + items + "</ul>");
  wordFlash(headings.length + " heading" + (headings.length === 1 ? "" : "s") + " in the contents");
}

// ---------- Import / export ----------
function wordLoadMammoth() {
  if (window.mammoth) return Promise.resolve(true);
  if (wordState.mammothPromise) return wordState.mammothPromise;
  wordState.mammothPromise = new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js";
    script.onload = () => {
      if (!window.mammoth) wordState.mammothPromise = null;
      resolve(!!window.mammoth);
    };
    script.onerror = () => {
      // Leave the promise unset so a later import can retry once online.
      wordState.mammothPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });
  return wordState.mammothPromise;
}

function wordSanitizeHtml(html) {
  const box = document.createElement("div");
  box.innerHTML = html || "";
  box.querySelectorAll("script, style, iframe, object, embed, link, meta, form, input, button, textarea").forEach((el) => el.remove());
  box.querySelectorAll("*").forEach((el) => {
    [...el.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcset" || name === "contenteditable") el.removeAttribute(name);
      if (name === "href" && /^\s*javascript:/i.test(attr.value)) el.removeAttribute("href");
      if (name === "src" && /^\s*javascript:/i.test(attr.value)) el.removeAttribute("src");
    });
  });
  return box.innerHTML;
}

function wordTrimImportedImages(html) {
  if (html.length <= WORD_MAX_HTML) return { html, dropped: 0 };
  const box = document.createElement("div");
  box.innerHTML = html;
  const images = [...box.querySelectorAll('img[src^="data:"]')];
  images.forEach((img) => img.remove());
  return { html: box.innerHTML, dropped: images.length };
}

async function wordImportDocx(file) {
  if (!file) return;
  if (!/\.docx$/i.test(file.name)) {
    wordFlash("Only .docx files can be imported");
    return;
  }
  const ready = await wordLoadMammoth();
  if (!ready || !window.mammoth) {
    wordFlash("The .docx importer could not load — check your connection");
    return;
  }
  wordSetSaveState("Importing…", true);
  try {
    const arrayBuffer = await file.arrayBuffer();
    // Embed images as data URIs; mammoth leaves them out by default.
    const options = window.mammoth.images && window.mammoth.images.imgElement
      ? {
          convertImage: window.mammoth.images.imgElement((image) =>
            image.read("base64").then((base64) => ({ src: "data:" + image.contentType + ";base64," + base64 }))
          ),
        }
      : {};
    const result = await window.mammoth.convertToHtml({ arrayBuffer }, options);
    let html = wordSanitizeHtml(result.value || "");
    const trimmed = wordTrimImportedImages(html);
    html = trimmed.html;
    if (!html.trim()) html = "<p><br></p>";
    const title = file.name.replace(/\.docx$/i, "").slice(0, 160) || "Imported document";
    wordSave();
    const doc = wordBlankDoc(title);
    doc.html = html;
    wordState.docs.unshift(doc);
    wordPersistDocs();
    wordOpenDoc(doc.id);
    wordSetTab("home");
    window.requestAnimationFrame(() => {
      wordFocusDoc();
      wordPlaceCaretAtEnd();
    });
    const notices = (result.messages || []).length;
    if (trimmed.dropped) {
      wordFlash("Imported " + title + " — " + trimmed.dropped + " large image(s) left out");
    } else if (notices) {
      wordFlash("Imported " + title + " — some formatting was simplified");
    } else {
      wordFlash("Imported " + title);
    }
  } catch (error) {
    wordSetSaveState("Saved");
    wordFlash("Could not import that .docx: " + (error && error.message ? error.message : "unknown error"));
  }
}

function wordTextFileToHtml(text, markdown) {
  const source = String(text || "").replace(/\r\n/g, "\n");
  if (!markdown) {
    return source
      .split("\n")
      .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : "<p><br></p>"))
      .join("") || "<p><br></p>";
  }

  const out = [];
  let listTag = null;
  let codeLines = null;
  let paragraph = [];
  const closeList = () => {
    if (!listTag) return;
    out.push(`</${listTag}>`);
    listTag = null;
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    out.push(`<p>${paragraph.join("<br>")}</p>`);
    paragraph = [];
  };
  const inline = (line) =>
    escapeHtml(line)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  source.split("\n").forEach((raw) => {
    const line = raw.replace(/\s+$/, "");
    if (/^```/.test(line.trim())) {
      closeList();
      flushParagraph();
      if (codeLines) {
        out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
        codeLines = null;
      } else {
        codeLines = [];
      }
      return;
    }
    if (codeLines) {
      codeLines.push(raw);
      return;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      flushParagraph();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      return;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+\.\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const tag = bullet ? "ul" : "ol";
      if (listTag !== tag) {
        closeList();
        out.push(`<${tag}>`);
        listTag = tag;
      }
      out.push(`<li>${inline((bullet || numbered)[1])}</li>`);
      return;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      closeList();
      flushParagraph();
      out.push(`<blockquote>${inline(quote[1])}</blockquote>`);
      return;
    }
    if (!line.trim()) {
      closeList();
      flushParagraph();
      out.push("<p><br></p>");
      return;
    }
    closeList();
    paragraph.push(inline(line));
  });
  closeList();
  flushParagraph();
  if (codeLines) out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
  return out.join("") || "<p><br></p>";
}

/** Opens a mail attachment in Word as a new editable local document. */
function wordOpenAttachment(file) {
  if (!file) return;
  const name = file.name || "attachment";
  if (/\.docx$/i.test(name)) {
    if (!wordState.open) wordOpenEditor();
    wordImportDocx(file);
    return;
  }
  if (/\.(txt|md|markdown|csv|json|html?|ics|log|xml|ya?ml)$/i.test(name) || /^text\//i.test(file.type || "")) {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const title = name.replace(/\.[^.]+$/, "").slice(0, 160) || "Attachment";
      const html = /\.html?$/i.test(name)
        ? wordSanitizeHtml(text)
        : wordTextFileToHtml(text, /\.(md|markdown)$/i.test(name));
      if (!wordState.open) wordOpenEditor();
      wordSave();
      const doc = wordBlankDoc(title);
      doc.html = wordTrimImportedImages(html).html || "<p><br></p>";
      wordState.docs.unshift(doc);
      wordPersistDocs();
      wordOpenDoc(doc.id);
      wordSetTab("home");
      wordFlash("Opened " + name + " — edits save as a Word note");
    };
    reader.onerror = () => wordFlash("Could not read " + name);
    reader.readAsText(file);
    return;
  }
  wordFlash("Open .docx, .txt, .md, .html, .csv, .json or .ics files in Word");
}

/** Saves mail content as a new Word note and opens it for editing. */
function wordOpenNote(title, html) {
  if (!wordState.open) wordOpenEditor();
  wordSave();
  const trimmed = wordTrimImportedImages(wordSanitizeHtml(html || "<p><br></p>"));
  const doc = wordBlankDoc(String(title || "Mail note").slice(0, 160));
  doc.html = trimmed.html || "<p><br></p>";
  wordState.docs.unshift(doc);
  wordPersistDocs();
  wordOpenDoc(doc.id);
  wordSetTab("home");
  wordFlash("Saved to Word notes");
}

function wordDownloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function wordDownload(filename, content, mime) {
  wordDownloadBlob(filename, new Blob([content], { type: mime || "text/plain;charset=utf-8" }));
}

function wordSafeFilenameFor(doc) {
  const title = (doc && doc.title) || "document";
  return title.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "document";
}

function wordSafeFilename() {
  return wordSafeFilenameFor(wordState.doc);
}

function wordBuildExportHtml() {
  const doc = wordState.doc || { title: "Untitled document", html: "" };
  // Export the page as it is right now, not the last autosaved snapshot.
  const liveHtml = wordState.open && wordDocEl() ? wordDocEl().innerHTML : doc.html;
  const paper = WORD_PAPERS[wordState.prefs.paper] || WORD_PAPERS.plum;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title)}</title>
<style>
  :root { color-scheme: ${wordState.prefs.paper === "snow" || wordState.prefs.paper === "cream" || wordState.prefs.paper === "rose" ? "light" : "dark"}; }
  body { margin: 0; padding: 56px 24px; background: ${paper.bg}; color: ${paper.ink}; font-family: 'Google Sans Flex', 'Noto Sans', 'Segoe UI', Roboto, sans-serif; line-height: 1.72; font-size: 16px; }
  article { max-width: 780px; margin: 0 auto; }
  h1, h2 { font-family: 'Cherry Bomb One', 'Google Sans Flex', sans-serif; font-weight: 400; line-height: 1.12; }
  h1 { font-size: 38px; } h2 { font-size: 28px; margin-top: 26px; } h3 { font-size: 18px; }
  p { margin: 0 0 12px; }
  a { color: ${wordState.prefs.paper === "snow" || wordState.prefs.paper === "cream" || wordState.prefs.paper === "rose" ? "#8a3b60" : "#ddaacc"}; }
  blockquote { margin: 0 0 14px; padding-left: 16px; border-left: 3px solid ${wordState.prefs.paper === "snow" || wordState.prefs.paper === "cream" || wordState.prefs.paper === "rose" ? "#8a3b60" : "#ddaacc"}; font-style: italic; }
  pre { padding: 14px 16px; border-radius: 10px; background: rgba(127,127,127,.12); white-space: pre-wrap; font-family: 'Maple Mono', ui-monospace, monospace; font-size: 13px; }
  code { font-family: 'Maple Mono', ui-monospace, monospace; font-size: .92em; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0 18px; }
  th, td { border: 1px solid rgba(127,127,127,.4); padding: 8px 10px; text-align: left; }
  th { background: rgba(127,127,127,.1); }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  .word-page-break { margin: 26px 0; border-top: 1px dashed rgba(127,127,127,.4); font-family: 'Maple Mono', monospace; font-size: 10px; letter-spacing: .14em; text-transform: uppercase; text-align: center; color: rgba(127,127,127,.85); page-break-after: always; }
  ul.word-toc { list-style: none; padding: 12px 16px; border: 1px dashed rgba(127,127,127,.35); border-radius: 10px; }
</style>
</head>
<body>
<article>
${liveHtml || "<p></p>"}
</article>
</body>
</html>
`;
}

function wordInlineMarkdown(node) {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === 3) {
      out += child.nodeValue.replace(/\s+/g, " ");
      return;
    }
    if (child.nodeType !== 1) return;
    const tag = child.tagName;
    if (tag === "BR") {
      out += "\n";
      return;
    }
    if (tag === "IMG") {
      out += "![" + (child.getAttribute("alt") || "") + "](" + (child.getAttribute("src") || "") + ")";
      return;
    }
    const inner = wordInlineMarkdown(child);
    if (tag === "STRONG" || tag === "B") out += "**" + inner + "**";
    else if (tag === "EM" || tag === "I") out += "*" + inner + "*";
    else if (tag === "U") out += "<u>" + inner + "</u>";
    else if (tag === "S" || tag === "STRIKE") out += "~~" + inner + "~~";
    else if (tag === "CODE") out += "`" + inner + "`";
    else if (tag === "A") out += "[" + inner + "](" + (child.getAttribute("href") || "") + ")";
    else out += inner;
  });
  return out;
}

function wordListMarkdown(list, depth) {
  const items = [...list.children].filter((child) => child.tagName === "LI");
  return items.map((item, index) => {
    const marker = list.tagName === "OL" ? index + 1 + ". " : "- ";
    const nested = [...item.children].filter((child) => child.tagName === "UL" || child.tagName === "OL");
    const clone = item.cloneNode(true);
    clone.querySelectorAll("ul, ol").forEach((nestedList) => nestedList.remove());
    const text = wordInlineMarkdown(clone).trim();
    const children = nested.map((nestedList) => wordListMarkdown(nestedList, depth + 1)).join("\n");
    return "  ".repeat(depth) + marker + text + (children ? "\n" + children : "");
  }).join("\n");
}

function wordToMarkdown() {
  const parts = [];
  wordBlocks().forEach((block) => {
    const tag = block.tagName;
    if (tag === "H1") parts.push("# " + wordInlineMarkdown(block).trim());
    else if (tag === "H2") parts.push("## " + wordInlineMarkdown(block).trim());
    else if (tag === "H3") parts.push("### " + wordInlineMarkdown(block).trim());
    else if (tag === "H4") parts.push("#### " + wordInlineMarkdown(block).trim());
    else if (tag === "UL" || tag === "OL") parts.push(wordListMarkdown(block, 0));
    else if (tag === "BLOCKQUOTE") parts.push("> " + wordInlineMarkdown(block).trim().replace(/\n/g, "\n> "));
    else if (tag === "PRE") parts.push("```\n" + (block.textContent || "").replace(/\n$/, "") + "\n```");
    else if (tag === "TABLE") {
      const rows = [...block.querySelectorAll("tr")];
      const cells = rows.map((row) => [...row.children].map((cell) => wordInlineMarkdown(cell).trim()));
      if (cells.length) {
        const width = Math.max(...cells.map((row) => row.length));
        const pad = (row) => row.concat(Array(Math.max(0, width - row.length)).fill(""));
        const lines = [
          "| " + pad(cells[0]).join(" | ") + " |",
          "| " + Array(width).fill("---").join(" | ") + " |",
          ...cells.slice(1).map((row) => "| " + pad(row).join(" | ") + " |"),
        ];
        parts.push(lines.join("\n"));
      }
    } else if (block.classList.contains("word-page-break")) {
      parts.push("---");
    } else if (tag === "HR") {
      parts.push("---");
    } else {
      const text = wordInlineMarkdown(block).trim();
      if (text) parts.push(text);
    }
  });
  return parts.join("\n\n") + "\n";
}

function wordLoadScript(src) {
  return new Promise((resolve) => {
    const script = document.createElement("script");
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!ok) script.remove();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 15000);
    script.src = src;
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });
}

function wordLoadDocxLibrary() {
  if (window.docx && window.docxHtml) return Promise.resolve({ docx: window.docx, html: window.docxHtml });
  if (wordState.docxPromise) return wordState.docxPromise;
  wordState.docxPromise = new Promise(async (resolve) => {
    for (const file of ["index.iife.js", "math.iife.js", "html.iife.js"]) {
      const loaded = await wordLoadScript(WORD_DOCX_CDN + "/" + file);
      if (!loaded) {
        wordState.docxPromise = null;
        resolve(null);
        return;
      }
    }
    if (!window.docx || !window.docxHtml) {
      wordState.docxPromise = null;
      resolve(null);
      return;
    }
    resolve({ docx: window.docx, html: window.docxHtml });
  });
  return wordState.docxPromise;
}

async function wordDocxImageData(src) {
  if (Object.prototype.hasOwnProperty.call(wordState.imageCache, src)) {
    return wordState.imageCache[src] || null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(src, { mode: "cors", credentials: "omit", signal: controller.signal });
    if (!response.ok) throw new Error("image fetch failed");
    const blob = await response.blob();
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("image read failed"));
      reader.readAsDataURL(blob);
    });
    wordState.imageCache[src] = data;
    return data;
  } catch (e) {
    wordState.imageCache[src] = false;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function wordDocxPrepareHtml(html) {
  const box = document.createElement("div");
  box.innerHTML = html || "";
  box.querySelectorAll(".word-comment-marker").forEach((element) => element.remove());
  box.querySelectorAll(".word-deletion").forEach((element) => element.remove());
  box.querySelectorAll(".word-insertion, .word-comment").forEach((element) => wordUnwrap(element));
  box.querySelectorAll(".word-page-break").forEach((element) => {
    element.replaceWith(document.createComment("pagebreak"));
  });
  box.querySelectorAll(".word-column-break").forEach((element) => element.remove());
  box.querySelectorAll(".word-video").forEach((element) => {
    const frame = element.querySelector("iframe");
    const source = frame ? frame.getAttribute("src") : "";
    const paragraph = document.createElement("p");
    if (source) {
      const link = document.createElement("a");
      link.href = source;
      link.textContent = "Embedded video";
      paragraph.appendChild(link);
    } else {
      paragraph.textContent = "Embedded video";
    }
    element.replaceWith(paragraph);
  });
  box.querySelectorAll(".word-page-number-field").forEach((element) => element.remove());
  box.querySelectorAll("[contenteditable]").forEach((element) => element.removeAttribute("contenteditable"));

  for (const image of [...box.querySelectorAll("img")]) {
    const source = image.getAttribute("src") || "";
    if (/^data:image\//i.test(source)) continue;
    if (!/^(https?:|blob:)/i.test(source)) {
      image.remove();
      continue;
    }
    const data = await wordDocxImageData(source);
    if (data) image.setAttribute("src", data);
    else image.remove();
  }
  return box.innerHTML;
}

function wordDocxSectionProperties(docx) {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const dimensions = {
    letter: [12240, 15840],
    a4: [11906, 16838],
    legal: [12240, 20160],
  }[prefs.pageSize] || [12240, 15840];
  // docx swaps width/height itself when orientation is landscape.
  const [width, height] = dimensions;
  const landscape = prefs.orientation === "landscape";
  const preset = prefs.margins === "narrow" ? 36 : prefs.margins === "wide" ? 144 : 72;
  const custom = prefs.margins === "custom" && prefs.customMargins ? prefs.customMargins : null;
  const margin = (side) => custom && Number.isFinite(Number(custom[side]))
    ? Math.max(0, Number(custom[side])) * 1440
    : Math.round(preset * 15);
  const properties = {
    page: {
      size: {
        width,
        height,
        orientation: landscape ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
      },
      margin: {
        top: Math.round(margin("top")),
        right: Math.round(margin("right")),
        bottom: Math.round(margin("bottom")),
        left: Math.round(margin("left")),
        header: 720,
        footer: 720,
      },
    },
  };
  if (prefs.columns > 1) properties.column = { count: prefs.columns, space: 708 };
  return properties;
}

function wordDocxPageNumberParagraph(docx) {
  return new docx.Paragraph({
    alignment: docx.AlignmentType.RIGHT,
    children: [
      new docx.TextRun("Page "),
      new docx.TextRun({ children: [docx.PageNumber.CURRENT] }),
      new docx.TextRun(" of "),
      new docx.TextRun({ children: [docx.PageNumber.TOTAL_PAGES] }),
    ],
  });
}

async function wordBuildDocxBlob(docOverride) {
  const libraries = await wordLoadDocxLibrary();
  if (!libraries) throw new Error("The .docx exporter could not load — check your connection");
  const { docx, html } = libraries;
  const doc = docOverride || wordState.doc;
  if (!doc) throw new Error("No document is open");
  const isCurrent = wordState.doc && wordState.doc.id === doc.id;
  const liveHtml = isCurrent && wordState.open && wordDocEl() ? wordDocEl().innerHTML : doc.html;
  const bodyHtml = await wordDocxPrepareHtml(liveHtml);
  const body = bodyHtml.trim()
    ? html.htmlToContent(bodyHtml, { stylesheet: WORD_DOCX_STYLESHEET, maxImageWidth: 601 })
    : [];
  if (!body.length) body.push(new docx.Paragraph(""));
  const section = { properties: wordDocxSectionProperties(docx), children: body };

  const liveHeader = isCurrent && wordState.open ? wordHeaderHtml() : doc.header;
  const headerHtml = await wordDocxPrepareHtml(liveHeader || "");
  const headerParts = headerHtml.trim()
    ? html.htmlToContent(headerHtml, { stylesheet: WORD_DOCX_STYLESHEET, maxImageWidth: 601 })
    : [];
  if (doc.pageNumbers === "header") headerParts.push(wordDocxPageNumberParagraph(docx));
  if (headerParts.length) section.headers = { default: new docx.Header({ children: headerParts }) };

  const liveFooter = isCurrent && wordState.open ? wordFooterHtml() : doc.footer;
  const footerHtml = await wordDocxPrepareHtml(liveFooter || "");
  const footerParts = footerHtml.trim()
    ? html.htmlToContent(footerHtml, { stylesheet: WORD_DOCX_STYLESHEET, maxImageWidth: 601 })
    : [];
  if (doc.pageNumbers === "footer") footerParts.push(wordDocxPageNumberParagraph(docx));
  if (footerParts.length) section.footers = { default: new docx.Footer({ children: footerParts }) };

  const document = new docx.Document({
    creator: "Mizusuite",
    title: doc.title || "Untitled document",
    description: "Exported from Mizusuite Word",
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    sections: [section],
  });
  return docx.Packer.toBlob(document);
}

async function wordExportDocx() {
  if (!wordState.doc) return;
  const title = wordSafeFilename();
  wordFlash("Building .docx…");
  try {
    const blob = await wordBuildDocxBlob();
    wordDownloadBlob(title + ".docx", blob);
    wordFlash("Exported " + title + ".docx");
  } catch (error) {
    wordFlash("Could not export .docx: " + (error && error.message ? error.message : "unknown error"));
  }
}

function wordExport(kind) {
  wordSave();
  const title = wordSafeFilename();
  if (kind === "html") {
    wordDownload(title + ".html", wordBuildExportHtml(), "text/html;charset=utf-8");
    wordFlash("Exported " + title + ".html");
  } else if (kind === "md") {
    wordDownload(title + ".md", wordToMarkdown(), "text/markdown;charset=utf-8");
    wordFlash("Exported " + title + ".md");
  } else if (kind === "docx") {
    wordExportDocx();
  } else {
    const text = wordBlocks().map((block) => block.textContent).join("\n\n");
    wordDownload(title + ".txt", text, "text/plain;charset=utf-8");
    wordFlash("Exported " + title + ".txt");
  }
}

function wordPrint() {
  wordSave();
  wordFlash("Preparing print view…");
  setTimeout(() => window.print(), 120);
}

async function wordCopyRichText() {
  const html = wordDocEl().innerHTML;
  const text = wordBlocks().map((block) => block.textContent).join("\n\n");
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
    } else {
      throw new Error("rich clipboard unavailable");
    }
    wordFlash("Copied the document");
    } catch (e) {
    wordDownload(wordSafeFilename() + ".html", wordBuildExportHtml(), "text/html");
    wordFlash("Clipboard unavailable — downloaded it instead");
  }
}

function wordCopyPlainText() {
  const text = wordBlocks().map((block) => block.textContent).join("\n\n");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => wordFlash("Copied the text"))
      .catch(() => wordFlash("Clipboard unavailable"));
  } else {
    wordFlash("Clipboard unavailable");
  }
}


// ---------- Zoom, focus mode, read-only ----------
function wordUpdateZoomLabels() {
  const value = wordState.zoom + "%";
  const label = $("wordZoomLabel");
  const ribbonValue = $("wordZoomValue");
  const menuValue = $("wordZoomMenuLabel");
  if (label) label.textContent = value;
  if (ribbonValue) ribbonValue.textContent = value;
  if (menuValue) menuValue.textContent = value;
}

function wordApplyZoom() {
  const page = $("wordPage");
  if (!page) return;
  page.style.setProperty("--word-zoom", wordState.zoom + "%");
  page.style.setProperty("--word-zoom-scale", String(wordState.zoom / 100));
  page.classList.toggle("is-zoomed", wordState.zoom > 100);
}

function wordSetZoom(zoom) {
  wordState.zoom = Math.max(50, Math.min(200, Math.round(zoom / 10) * 10));
  wordUpdateZoomLabels();
  wordApplyZoom();
  wordScheduleVimCursor();
}

function wordToggleFocusMode() {
  const page = $("wordPage");
  const on = page.classList.toggle("focus-mode");
  $("wordFocusExit").classList.toggle("hidden", !on);
  wordScheduleVimCursor();
  if (!on) window.requestAnimationFrame(() => wordUpdateCounts());
}

function wordToggleRuler() {
  wordState.prefs.ruler = !wordState.prefs.ruler;
  wordSavePrefs();
  wordApplyPrefs();
  wordScheduleVimCursor();
  wordFlash(wordState.prefs.ruler ? "Ruler shown" : "Ruler hidden");
}

function wordSetReadOnly(on) {
  if (typeof on !== "boolean") on = !wordState.readOnly;
  wordState.readOnly = on;
  $("wordPage").classList.toggle("read-only", on);
  $("wordDoc").setAttribute("contenteditable", on ? "false" : "true");
  $("wordHeader").setAttribute("contenteditable", on ? "false" : "true");
  $("wordFooter").setAttribute("contenteditable", on ? "false" : "true");
  $("wordReadOnlyLabel").textContent = on ? "Viewing" : "Editing";
  if (on) {
    wordSetMode("normal");
    $("wordDocTitle").blur();
  } else {
    wordSetMode(wordState.prefs && wordState.prefs.vim ? "normal" : "insert");
  }
}

// ---------- Find ----------
function wordOpenFind() {
  $("wordFindBar").classList.remove("hidden");
  const input = $("wordFindInput");
  input.focus();
  input.select();
  wordUpdateFind(true);
}

function wordCloseFind() {
  $("wordFindBar").classList.add("hidden");
  $("wordFindCount").textContent = "0/0";
  wordState.findMatches = [];
  wordState.findIndex = 0;
  wordFocusDoc();
}

function wordCollectMatches(query) {
  const needle = String(query || "").toLowerCase();
  if (!needle) return [];
  const matches = [];
  const walker = document.createTreeWalker(wordDocEl(), NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node;
  while ((node = walker.nextNode())) {
    const haystack = node.nodeValue.toLowerCase();
    let index = haystack.indexOf(needle);
    while (index !== -1) {
      matches.push({ node, index, length: needle.length });
      index = haystack.indexOf(needle, index + needle.length);
    }
  }
  return matches;
}

function wordSelectFindMatch(index) {
  const match = wordState.findMatches[index];
  if (!match) return;
  const range = document.createRange();
  range.setStart(match.node, match.index);
  range.setEnd(match.node, match.index + match.length);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const block = wordBlockOf(match.node);
  if (block) block.scrollIntoView({ block: "center", behavior: "smooth" });
}

function wordUpdateFind(reset) {
  const query = $("wordFindInput").value;
  wordState.findMatches = wordCollectMatches(query);
  if (reset || wordState.findIndex >= wordState.findMatches.length) wordState.findIndex = 0;
  const count = wordState.findMatches.length;
  $("wordFindCount").textContent = count ? wordState.findIndex + 1 + "/" + count : "0/0";
  if (count) wordSelectFindMatch(wordState.findIndex);
}

function wordFindStep(delta) {
  const count = wordState.findMatches.length;
  if (!count) {
    wordUpdateFind(true);
    return;
  }
  wordState.findIndex = (wordState.findIndex + delta + count) % count;
  $("wordFindCount").textContent = wordState.findIndex + 1 + "/" + count;
  wordSelectFindMatch(wordState.findIndex);
}

// ---------- Toolbar state ----------
/** Shows or hides the desktop ribbon on a phone, optionally on a given tab. */
function wordMobileToggleTools(tab) {
  const page = $("wordPage");
  if (!page) return;
  const willOpen = !page.classList.contains("mobile-tools-open");
  page.classList.toggle("mobile-tools-open", willOpen);
  if (!willOpen) {
    wordClosePops();
    return;
  }
  page.classList.remove("ribbon-collapsed");
  if (tab) wordSetTab(tab);
  wordFocusDoc();
}

function wordSetToolActive(selector, active) {
  document.querySelectorAll(selector).forEach((button) => {
    button.classList.toggle("is-on", !!active);
    button.classList.toggle("active", !!active);
  });
}

function wordUpdateToolbarState() {
  if (!wordState.open || !wordSelectionInDoc()) return;
  const state = (command) => {
    try {
      return document.queryCommandState(command);
    } catch (e) {
      return false;
    }
  };
  wordSetToolActive('[data-word-cmd="bold"]', state("bold"));
  wordSetToolActive('[data-word-cmd="italic"]', state("italic"));
  wordSetToolActive('[data-word-cmd="underline"]', state("underline"));
  wordSetToolActive('[data-word-cmd="strikeThrough"]', state("strikeThrough"));
  wordSetToolActive('[data-word-cmd="insertUnorderedList"]', state("insertUnorderedList"));
  wordSetToolActive('[data-word-cmd="insertOrderedList"]', state("insertOrderedList"));
  ["justifyLeft", "justifyCenter", "justifyRight", "justifyFull"].forEach((command) => {
    wordSetToolActive('[data-word-align="' + command + '"]', state(command));
  });
  const block = wordBlockOf(window.getSelection().anchorNode);
  const select = $("wordBlockStyle");
  if (select) {
    const tag = block ? block.tagName.toLowerCase() : "p";
    const match = [...select.options].find((option) => option.value === tag);
    select.value = match ? tag : "p";
  }
}

// ---------- Counts and caret status ----------
function wordStats() {
  const doc = wordDocEl();
  // innerText is the better count because it preserves visible line breaks;
  // joining the blocks is the fallback for engines without innerText.
  const text = doc
    ? (typeof doc.innerText === "string" ? doc.innerText : wordBlocks().map((block) => block.textContent).join("\n")) || ""
    : "";
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const characters = text.length;
  const charactersNoSpaces = text.replace(/\s/g, "").length;
  const paragraphs = wordBlocks().length;
  const minutes = Math.max(1, Math.round(words / 200));
  return { words, characters, charactersNoSpaces, paragraphs, minutes };
}

function wordUpdateCounts() {
  if (!wordState.open) return;
  const stats = wordStats();
  $("wordWordCount").textContent = stats.words + " word" + (stats.words === 1 ? "" : "s");
  $("wordReadTime").textContent = stats.minutes + " min read";
  const docEl = wordDocEl();
  const pageHeight = Math.max(560, (parseFloat(getComputedStyle($("wordPage")).getPropertyValue("--word-page-min-height")) || 900) - 160);
  const pages = Math.max(1, Math.ceil((docEl.scrollHeight || 0) / pageHeight));
  $("wordPageCount").textContent = "Page 1 of " + pages;
  const empty = !docEl.textContent.trim() && !docEl.querySelector("img, table, hr, .word-page-break");
  docEl.classList.toggle("is-empty", empty);
  if (wordState.doc) {
    $("wordDocFoot").textContent = (wordState.doc.title || "Untitled document") + " · " + stats.words + " words";
  }
  wordUpdatePageNumberFields();
}

function wordUpdateCursorPos() {
  wordScheduleVimCursor();
  const point = wordState.mode.startsWith("visual") ? wordState.vimCaret : wordCaretPoint();
  const label = $("wordCursorPos");
  if (!label) return;
  if (!point) {
    label.textContent = "Ln 1, Col 1";
    return;
  }
  label.textContent = "Ln " + (point.blockIndex + 1) + ", Col " + (point.offset + 1);
}

function wordUpdateVimUi() {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const label = $("wordVimChipLabel");
  if (label) label.textContent = prefs.vim ? "Vim: on" : "Vim: off";
  // The NORMAL/INSERT chip and the cheat-sheet button are Vim chrome. With Vim
  // off (the mobile default) the status bar shows only word count and zoom,
  // which is what the phone layout is meant to look like.
  const page = $("wordPage");
  if (page) page.dataset.vim = prefs.vim ? "on" : "off";
  const dot = document.querySelector("#wordVimChip .word-mode-dot");
  if (dot) dot.dataset.mode = wordState.mode;
  wordSetMode(wordState.mode);
}

function wordSetMode(mode) {
  wordState.mode = mode;
  const page = $("wordPage");
  if (page) page.dataset.mode = mode;
  const chip = $("wordModeChip");
  if (chip) {
    chip.dataset.mode = mode;
    chip.textContent = mode === "visual-line" ? "V-LINE" : mode.toUpperCase();
  }
  const dot = document.querySelector("#wordVimChip .word-mode-dot");
  if (dot) dot.dataset.mode = mode;
  wordUpdateCursorPos();
}

function wordVimResetCount() {
  wordState.count = "";
}

function wordVimTakeCount() {
  const count = Math.max(1, parseInt(wordState.count, 10) || 1);
  wordState.count = "";
  return count;
}

// ---------- Caret helpers ----------
function wordBlockOf(node) {
  if (!node) return null;
  const doc = wordDocEl();
  if (!doc || !doc.contains(node)) return null;
  let element = node.nodeType === 1 ? node : node.parentElement;
  while (element && element.parentElement !== doc) element = element.parentElement;
  return element;
}

function wordBlockIndex(block) {
  return wordBlocks().indexOf(block);
}

function wordPointAtOffset(block, offset) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, offset);
  let node;
  let last = null;
  while ((node = walker.nextNode())) {
    const length = node.nodeValue.length;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
    last = node;
  }
  if (last) return { node: last, offset: last.nodeValue.length };
  return { node: block, offset: 0 };
}

function wordOffsetAtPoint(block, container, offset) {
  if (!block) return 0;
  const range = document.createRange();
  range.selectNodeContents(block);
  try {
    range.setEnd(container, offset);
  } catch (e) {
    return 0;
  }
  return range.toString().length;
}

function wordCaretPoint() {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return wordState.vimCaret || null;
  const range = selection.getRangeAt(0);
  if (!wordDocEl().contains(range.endContainer)) return wordState.vimCaret || null;
  const block = wordBlockOf(range.endContainer);
  // A selection parked on the editable root (for example after a browser
  // focus change) still has a last known paragraph to fall back to.
  if (!block) return wordState.vimCaret || null;
  return {
    blockIndex: wordBlockIndex(block),
    offset: wordOffsetAtPoint(block, range.endContainer, range.endOffset),
  };
}

function wordApplyRange(range) {
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

function wordSelectPoint(point) {
  const blocks = wordBlocks();
  if (!point || !blocks[point.blockIndex]) return;
  const start = wordPointAtOffset(blocks[point.blockIndex], point.offset);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.collapse(true);
  wordApplyRange(range);
  wordState.vimCaret = { blockIndex: point.blockIndex, offset: point.offset };
  wordUpdateCursorPos();
}

function wordSelectBetween(a, b) {
  if (!a || !b) return;
  const blocks = wordBlocks();
  let start = a;
  let end = b;
  if (start.blockIndex > end.blockIndex || (start.blockIndex === end.blockIndex && start.offset > end.offset)) {
    start = b;
    end = a;
  }
  const firstBlock = blocks[start.blockIndex];
  const lastBlock = blocks[end.blockIndex];
  if (!firstBlock || !lastBlock) return;
  const first = wordPointAtOffset(firstBlock, start.offset);
  const last = wordPointAtOffset(lastBlock, end.offset);
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset);
  wordApplyRange(range);
  wordUpdateCursorPos();
}

function wordSelectLinewise(firstIndex, lastIndex) {
  const blocks = wordBlocks();
  if (!blocks.length) return;
  const low = Math.max(0, Math.min(firstIndex, lastIndex));
  const high = Math.min(blocks.length - 1, Math.max(firstIndex, lastIndex));
  const first = wordPointAtOffset(blocks[low], 0);
  const last = wordPointAtOffset(blocks[high], blocks[high].textContent.length);
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset);
  wordApplyRange(range);
  wordScheduleVimCursor();
}

// ---------- Vim block cursor ----------
// The native caret is a thin bar that disappears as soon as the page loses
// focus, which makes Vim navigation feel blind. Normal and visual modes draw
// their own block over the character instead.
function wordVimCursorEligible() {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const mode = wordState.mode || "normal";
  if (!wordState.open || !prefs.vim || wordState.readOnly) return false;
  return mode === "normal" || mode === "visual" || mode === "visual-line";
}

function wordCaretBox(point) {
  const blocks = wordBlocks();
  const block = point ? blocks[point.blockIndex] : null;
  if (!block) return null;
  const style = window.getComputedStyle(block);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight) || Math.round(fontSize * 1.7);
  const text = block.textContent || "";
  const offset = Math.max(0, Math.min(point.offset, text.length));
  let rect = null;
  if (text.length) {
    try {
      // Sitting after the last character ("$", "l" at the end) still shows a
      // block on that last character, the way Vim does, instead of a 1px sliver.
      const from = Math.min(offset, text.length - 1);
      const start = wordPointAtOffset(block, from);
      const end = wordPointAtOffset(block, from + 1);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      const box = range.getBoundingClientRect();
      if (box && box.height) rect = box;
    } catch (e) {}
  }
  const blockRect = block.getBoundingClientRect();
  // Empty paragraphs and non-text blocks have no character box to measure.
  if (!rect) {
    return {
      left: blockRect.left,
      top: blockRect.top,
      width: Math.max(6, Math.round(fontSize * 0.55)),
      height: lineHeight,
    };
  }
  // An element-level range reports the whole paragraph; keep only its left
  // edge so the block never stretches across the page.
  if (rect.width > fontSize * 3) {
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(6, Math.round(fontSize * 0.55)),
      height: rect.height || lineHeight,
    };
  }
  return {
    left: rect.left,
    top: rect.top,
    width: Math.max(1, rect.width),
    height: rect.height || lineHeight,
  };
}

function wordHideVimCursor() {
  const el = $("wordVimCursor");
  if (el) el.classList.remove("is-visible");
}

function wordDrawVimCursor() {
  wordState.cursorFrame = 0;
  const el = $("wordVimCursor");
  if (!el) return;
  const active = document.activeElement;
  if (!wordVimCursorEligible() || (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) {
    wordHideVimCursor();
    return;
  }
  const point = wordState.mode.startsWith("visual") ? wordState.vimCaret : (wordCaretPoint() || wordState.vimCaret);
  const box = wordCaretBox(point);
  if (!box || ![box.left, box.top, box.width, box.height].every(Number.isFinite)) {
    wordHideVimCursor();
    return;
  }
  const canvas = $("wordCanvas");
  const bounds = canvas ? canvas.getBoundingClientRect() : null;
  if (bounds && (box.top + box.height < bounds.top + 4 || box.top > bounds.bottom - 4 || box.left + box.width < bounds.left || box.left > bounds.right)) {
    wordHideVimCursor();
    return;
  }
  el.style.transform = "translate3d(" + Math.round(box.left) + "px, " + Math.round(box.top) + "px, 0)";
  el.style.width = Math.max(1, Math.round(box.width)) + "px";
  el.style.height = Math.max(10, Math.round(box.height)) + "px";
  el.classList.add("is-visible");
}

function wordScheduleVimCursor() {
  if (wordState.cursorFrame) return;
  wordState.cursorFrame = window.requestAnimationFrame(wordDrawVimCursor);
}

function wordPlaceCaretAtStart() {
  const blocks = wordBlocks();
  if (!blocks.length) return;
  wordSelectPoint({ blockIndex: 0, offset: 0 });
}

function wordPlaceCaretAtEnd() {
  const blocks = wordBlocks();
  if (!blocks.length) return;
  const last = blocks.length - 1;
  wordSelectPoint({ blockIndex: last, offset: blocks[last].textContent.length });
}

function wordNormalizeDoc() {
  const doc = wordDocEl();
  if (!doc) return;
  if (!doc.children.length) {
    doc.innerHTML = "<p><br></p>";
    return;
  }
  [...doc.children].forEach((child) => {
    if (child.tagName !== "DIV") return;
    if (child.classList.contains("word-page-break") || child.classList.contains("word-toc") ||
        child.classList.contains("word-notes") || child.classList.contains("word-bibliography") ||
        child.classList.contains("word-column-break") || child.classList.contains("word-equation") ||
        child.classList.contains("word-video")) return;
    const paragraph = document.createElement("p");
    while (child.firstChild) paragraph.appendChild(child.firstChild);
    child.replaceWith(paragraph);
  });
}

function wordAfterChange() {
  wordUpdateCounts();
  wordUpdateToolbarState();
  wordScheduleSave();
}

// ---------- Vim: words and motions ----------
function wordCharClass(char) {
  if (!char || /\s/.test(char)) return "space";
  if (/[\p{L}\p{N}_]/u.test(char)) return "word";
  return "punct";
}

function wordNextWordStart(text, position) {
  const length = text.length;
  let index = Math.min(Math.max(0, position), length);
  if (index >= length) return length;
  const kind = wordCharClass(text[index]);
  if (kind !== "space") {
    while (index < length && wordCharClass(text[index]) === kind) index++;
  }
  while (index < length && wordCharClass(text[index]) === "space") index++;
  return index;
}

function wordPrevWordStart(text, position) {
  let index = Math.max(0, Math.min(position, text.length));
  if (index > 0) index--;
  while (index > 0 && wordCharClass(text[index]) === "space") index--;
  const kind = wordCharClass(text[index]);
  if (kind !== "space") {
    while (index > 0 && wordCharClass(text[index - 1]) === kind) index--;
  }
  return index;
}

function wordEndWord(text, position) {
  const length = text.length;
  if (!length) return 0;
  let index = Math.min(Math.max(0, position), length - 1);
  // Sitting on the final character of a word still means "e" should reach the
  // next word end; otherwise "ee" would stick on the same character.
  if (index < length - 1 && wordCharClass(text[index]) !== "space" && wordCharClass(text[index + 1]) !== wordCharClass(text[index])) {
    index++;
  }
  while (index < length - 1 && wordCharClass(text[index]) === "space") index++;
  if (wordCharClass(text[index]) === "space") return Math.max(0, length - 1);
  const kind = wordCharClass(text[index]);
  while (index < length - 1 && wordCharClass(text[index + 1]) === kind) index++;
  return index;
}

function wordMotionTarget(start, motion, count) {
  const blocks = wordBlocks();
  if (!blocks.length || !start) return null;
  let blockIndex = Math.max(0, Math.min(start.blockIndex, blocks.length - 1));
  let offset = Math.max(0, Math.min(start.offset, blocks[blockIndex].textContent.length));

  if (motion === "gg") return { blockIndex: 0, offset: 0 };
  if (motion === "G") {
    const last = blocks.length - 1;
    return { blockIndex: last, offset: 0 };
  }
  if (motion === "j" || motion === "k") {
    const target = motion === "j" ? Math.min(blocks.length - 1, blockIndex + count) : Math.max(0, blockIndex - count);
    return { blockIndex: target, offset: Math.min(offset, blocks[target].textContent.length) };
  }
  if (motion === "0") return { blockIndex, offset: 0 };
  if (motion === "^") {
    const text = blocks[blockIndex].textContent;
    const first = text.search(/\S/);
    return { blockIndex, offset: first >= 0 ? first : 0 };
  }
  if (motion === "$") return { blockIndex, offset: blocks[blockIndex].textContent.length };
  // Like Vim, h and l stop at the ends of the line instead of wrapping into
  // the next paragraph; j and k are the paragraph motions.
  if (motion === "h") return { blockIndex, offset: Math.max(0, offset - count) };
  if (motion === "l") return { blockIndex, offset: Math.min(blocks[blockIndex].textContent.length, offset + count) };
  if (motion === "w" || motion === "b" || motion === "e") {
    for (let step = 0; step < count; step++) {
      const text = blocks[blockIndex].textContent;
      if (motion === "w") {
        const next = wordNextWordStart(text, offset);
        if (next >= text.length && blockIndex < blocks.length - 1) {
          blockIndex++;
          offset = 0;
        } else {
          offset = next;
        }
      } else if (motion === "b") {
        if (offset === 0 && blockIndex > 0) {
          blockIndex--;
          offset = blocks[blockIndex].textContent.length;
        }
        offset = wordPrevWordStart(blocks[blockIndex].textContent, offset);
      } else {
        if (offset >= text.length - 1 && blockIndex < blocks.length - 1) {
          blockIndex++;
          offset = 0;
        } else {
          offset = wordEndWord(text, offset);
        }
      }
    }
    return { blockIndex, offset };
  }
  return null;
}

function wordMoveVimCaret(motion) {
  const count = wordVimTakeCount();
  const mode = wordState.mode;
  const current = mode.startsWith("visual") ? wordState.vimCaret : wordCaretPoint();
  if (!current) return;
  const target = wordMotionTarget(current, motion, count);
  if (!target) return;
  wordState.vimCaret = target;
  if (mode === "visual") {
    wordSelectBetween(wordState.visualAnchor, target);
  } else if (mode === "visual-line") {
    wordSelectLinewise(wordState.visualAnchor.blockIndex, target.blockIndex);
  } else {
    wordSelectPoint(target);
  }
}

// ---------- Vim: insert ----------
function wordEnterInsert(kind) {
  const point = wordCaretPoint() || wordState.vimCaret;
  const blocks = wordBlocks();
  wordFocusDoc();
  if (kind === "i" && point) {
    wordSelectPoint(point);
  } else if (kind === "a" && point) {
    const text = blocks[point.blockIndex] ? blocks[point.blockIndex].textContent : "";
    wordSelectPoint({ blockIndex: point.blockIndex, offset: Math.min(text.length, point.offset + 1) });
  } else if (kind === "A" && point) {
    const text = blocks[point.blockIndex] ? blocks[point.blockIndex].textContent : "";
    wordSelectPoint({ blockIndex: point.blockIndex, offset: text.length });
  } else if (kind === "I" && point) {
    const text = blocks[point.blockIndex] ? blocks[point.blockIndex].textContent : "";
    const first = text.search(/\S/);
    wordSelectPoint({ blockIndex: point.blockIndex, offset: first >= 0 ? first : 0 });
  } else if (kind === "o" || kind === "O") {
    const index = point ? point.blockIndex : blocks.length - 1;
    const block = blocks[index];
    if (block) {
      // Build the new line explicitly: execCommand("insertParagraph") at a
      // caret parked on the block boundary was unreliable about whether the
      // fresh line ended up above or below the current paragraph.
      const paragraph = document.createElement("p");
      paragraph.appendChild(document.createElement("br"));
      if (kind === "O") block.before(paragraph);
      else block.after(paragraph);
      wordNormalizeDoc();
      wordSelectPoint({ blockIndex: kind === "O" ? index : index + 1, offset: 0 });
      wordAfterChange();
    } else {
      wordDocEl().innerHTML = "<p><br></p>";
      wordPlaceCaretAtStart();
      wordAfterChange();
    }
  }
  wordSetMode("insert");
  wordUpdateCursorPos();
}

function wordExitInsert() {
  const point = wordCaretPoint() || wordState.vimCaret;
  if (point && point.offset > 0) {
    wordSelectPoint({ blockIndex: point.blockIndex, offset: point.offset - 1 });
  }
  wordSetMode("normal");
}

// ---------- Vim: operators ----------
function wordRangeBetween(a, b) {
  const blocks = wordBlocks();
  let start = a;
  let end = b;
  if (start.blockIndex > end.blockIndex || (start.blockIndex === end.blockIndex && start.offset > end.offset)) {
    start = b;
    end = a;
  }
  const firstBlock = blocks[start.blockIndex];
  const lastBlock = blocks[end.blockIndex];
  if (!firstBlock || !lastBlock) return null;
  const first = wordPointAtOffset(firstBlock, start.offset);
  const last = wordPointAtOffset(lastBlock, end.offset);
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset);
  return range;
}

function wordRangeInBlock(block, start, end) {
  const first = wordPointAtOffset(block, start);
  const last = wordPointAtOffset(block, end);
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset);
  return range;
}

function wordRangeLinewise(firstIndex, lastIndex) {
  const blocks = wordBlocks();
  if (!blocks.length) return null;
  const low = Math.max(0, Math.min(firstIndex, lastIndex));
  const high = Math.min(blocks.length - 1, Math.max(firstIndex, lastIndex));
  const first = wordPointAtOffset(blocks[low], 0);
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  if (high + 1 < blocks.length) {
    const next = wordPointAtOffset(blocks[high + 1], 0);
    range.setEnd(next.node, next.offset);
  } else {
    // The last line has no next paragraph to select up to, so take its whole
    // content. (Collapsing here would delete nothing at all.)
    range.selectNodeContents(blocks[high]);
  }
  return range;
}

function wordStoreRegister(range) {
  if (!range) return;
  const box = document.createElement("div");
  box.appendChild(range.cloneContents());
  wordState.register = { html: box.innerHTML, text: range.toString(), linewise: false };
}

function wordDeleteRange(range, flashText) {
  if (!range) return;
  wordFocusDoc();
  wordApplyRange(range);
  try {
    document.execCommand("delete", false, null);
  } catch (e) {
    range.deleteContents();
  }
  wordNormalizeDoc();
  wordAfterVimChange();
  if (flashText) wordFlash(flashText);
}

function wordAfterVimChange() {
  wordState.findMatches = [];
  wordUpdateCounts();
  wordSaveTimerReset();
  wordScheduleSave();
}

function wordSaveTimerReset() {
  clearTimeout(wordState.saveTimer);
}

function wordVimOperator(operator, motion) {
  const count = wordVimTakeCount();
  const start = wordCaretPoint();
  if (!start) return;
  const blocks = wordBlocks();

  if (["j", "k", "gg", "G"].includes(motion)) {
    const target = wordMotionTarget(start, motion, count);
    if (!target) return;
    if (operator === "y") {
      const low = Math.min(start.blockIndex, target.blockIndex);
      const high = Math.max(start.blockIndex, target.blockIndex);
      const html = blocks.slice(low, high + 1).map((block) => block.outerHTML).join("");
      wordState.register = {
        html,
        text: blocks.slice(low, high + 1).map((block) => block.textContent).join("\n"),
        linewise: true,
      };
      wordSelectPoint(start);
      wordFlash("Yanked " + (high - low + 1) + " line(s)");
      return;
    }
    const range = wordRangeLinewise(start.blockIndex, target.blockIndex);
    wordDeleteRange(range, operator === "c" ? null : "Deleted " + (Math.abs(target.blockIndex - start.blockIndex) + 1) + " line(s)");
    wordSetMode("normal");
    wordSelectPoint({ blockIndex: Math.min(start.blockIndex, Math.max(0, wordBlocks().length - 1)), offset: 0 });
    if (operator === "c") wordEnterInsert("i");
    return;
  }

  const target = wordMotionTarget(start, motion, count);
  if (!target) return;
  if (motion === "e") {
    const block = blocks[target.blockIndex];
    if (block) target.offset = Math.min(block.textContent.length, target.offset + 1);
  }
  const range = wordRangeBetween(start, target);
  if (!range) return;
  if (operator === "y") {
    wordStoreRegister(range);
    wordSelectPoint(start);
    wordFlash('Yanked "' + (range.toString().slice(0, 24) || "selection") + '"');
    return;
  }
  wordDeleteRange(range, operator === "d" ? "Deleted" : null);
  wordSetMode("normal");
  wordSelectPoint({ blockIndex: start.blockIndex, offset: start.offset });
  if (operator === "c") wordEnterInsert("i");
}

function wordVimLinewise(operator) {
  const count = wordVimTakeCount();
  const start = wordCaretPoint();
  if (!start) return;
  const blocks = wordBlocks();
  const high = Math.min(blocks.length - 1, start.blockIndex + count - 1);
  if (operator === "y") {
    wordState.register = {
      html: blocks.slice(start.blockIndex, high + 1).map((block) => block.outerHTML).join(""),
      text: blocks.slice(start.blockIndex, high + 1).map((block) => block.textContent).join("\n"),
      linewise: true,
    };
    wordFlash("Yanked " + (high - start.blockIndex + 1) + " line(s)");
    wordSelectPoint(start);
    return;
  }
  const range = wordRangeLinewise(start.blockIndex, high);
  wordDeleteRange(range, operator === "d" ? "Deleted " + (high - start.blockIndex + 1) + " line(s)" : null);
  if (operator === "c") {
    wordEnterInsert("i");
  } else {
    const remaining = wordBlocks();
    const target = Math.min(start.blockIndex, Math.max(0, remaining.length - 1));
    wordSelectPoint({ blockIndex: target, offset: 0 });
    wordSetMode("normal");
  }
}

function wordVimReplace(char) {
  const count = wordVimTakeCount();
  const point = wordCaretPoint();
  if (!point) return;
  const blocks = wordBlocks();
  const block = blocks[point.blockIndex];
  if (!block) return;
  const text = block.textContent;
  if (point.offset >= text.length) {
    wordFlash("Nothing to replace at the end of the line");
    return;
  }
  const end = Math.min(text.length, point.offset + count);
  const range = wordRangeInBlock(block, point.offset, end);
  const replacement = new Array(Math.max(1, end - point.offset)).fill(char).join("");
  wordFocusDoc();
  wordApplyRange(range);
  let inserted = false;
  try {
    inserted = document.execCommand("insertText", false, replacement);
  } catch (e) {}
  if (!inserted) {
    // Replace through the DOM when execCommand is unavailable.
    range.deleteContents();
    range.insertNode(document.createTextNode(replacement));
  }
  // Vim leaves the cursor on the last replaced character.
  wordSelectPoint({ blockIndex: point.blockIndex, offset: Math.max(point.offset, end - 1) });
  wordSetMode("normal");
  wordAfterVimChange();
}

function wordVimDeleteChar(back) {
  const count = wordVimTakeCount();
  const point = wordCaretPoint();
  if (!point) return;
  const blocks = wordBlocks();
  const block = blocks[point.blockIndex];
  if (!block) return;
  const text = block.textContent;
  let start = back ? Math.max(0, point.offset - count) : point.offset;
  const end = back ? point.offset : Math.min(text.length, point.offset + count);
  if (start === end) {
    // At the end of a paragraph "x" deletes the last character rather than
    // joining the next paragraph; an empty line has nothing to delete.
    if (back || !text.length) return;
    start = text.length - 1;
  }
  const range = wordRangeInBlock(block, start, end);
  wordDeleteRange(range, null);
  wordSelectPoint({ blockIndex: point.blockIndex, offset: start });
}

function wordVimPaste(before) {
  const register = wordState.register;
  if (!register.html && !register.text) {
    wordFlash("The register is empty — yank or delete something first");
    return;
  }
  wordFocusDoc();
  const point = wordCaretPoint();
  const blocks = wordBlocks();
  const index = point ? point.blockIndex : Math.max(0, blocks.length - 1);
  if (register.linewise) {
    const box = document.createElement("div");
    box.innerHTML = register.html;
    const fragment = document.createDocumentFragment();
    while (box.firstChild) fragment.appendChild(box.firstChild);
    const reference = before ? blocks[index] : blocks[index] ? blocks[index].nextSibling : null;
    const parent = blocks[index] ? blocks[index].parentElement : wordDocEl();
    if (before && blocks[index]) parent.insertBefore(fragment, blocks[index]);
    else if (blocks[index]) parent.insertBefore(fragment, reference);
    else parent.appendChild(fragment);
    wordNormalizeDoc();
    const inserted = Math.max(0, Math.min(before ? index : index + 1, wordBlocks().length - 1));
    wordSelectPoint({ blockIndex: inserted, offset: 0 });
    wordFlash("Pasted lines");
  } else {
    if (point) wordSelectPoint(point);
    const html = register.html || escapeHtml(register.text).replace(/\n/g, "<br>");
    document.execCommand("insertHTML", false, html);
    wordAfterVimChange();
    wordFlash("Pasted");
  }
  wordSetMode("normal");
}

// ---------- Vim: visual ----------
function wordVimStartVisual(linewise) {
  const point = wordCaretPoint();
  if (!point) return;
  wordState.visualAnchor = point;
  wordState.vimCaret = point;
  wordSetMode(linewise ? "visual-line" : "visual");
  if (linewise) {
    wordSelectLinewise(point.blockIndex, point.blockIndex);
  } else {
    const blocks = wordBlocks();
    const block = blocks[point.blockIndex];
    const end = block ? Math.min(block.textContent.length, point.offset + 1) : point.offset;
    wordSelectBetween(point, { blockIndex: point.blockIndex, offset: end });
  }
  wordUpdateCursorPos();
}

function wordVimExitVisual() {
  const focus = wordState.vimCaret;
  wordState.visualAnchor = null;
  wordSetMode("normal");
  if (focus) wordSelectPoint(focus);
}

function wordVimVisualApply(operator) {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) {
    wordSetMode("normal");
    return;
  }
  const range = selection.getRangeAt(0);
  if (operator === "y") {
    wordStoreRegister(range);
    wordFlash("Yanked the selection");
    wordVimExitVisual();
    return;
  }
  const anchorIndex = wordState.visualAnchor ? wordState.visualAnchor.blockIndex : 0;
  wordDeleteRange(range, operator === "d" ? "Deleted the selection" : null);
  wordState.visualAnchor = null;
  wordSetMode("normal");
  const remaining = wordBlocks();
  const target = Math.min(anchorIndex, Math.max(0, remaining.length - 1));
  wordSelectPoint({ blockIndex: target, offset: 0 });
  if (operator === "c") wordEnterInsert("i");
}

// ---------- Vim: command line ----------
function wordOpenCmdline(initial) {
  $("wordCmdline").classList.remove("hidden");
  const input = $("wordCmdlineInput");
  input.value = initial || "";
  wordSetMode("command");
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function wordCloseCmdline() {
  $("wordCmdline").classList.add("hidden");
  $("wordCmdlineInput").value = "";
  if (wordState.open) wordSetMode(wordState.prefs && wordState.prefs.vim ? "normal" : "insert");
}

function wordRunCommand(value) {
  const raw = String(value || "").trim().replace(/^:/, "");
  const parts = raw.split(/\s+/);
  const command = (parts[0] || "").toLowerCase();
  wordCloseCmdline();
  switch (command) {
    case "":
      break;
    case "w":
    case "write":
      wordSave(true);
      break;
    case "q":
    case "quit":
      wordCloseEditor();
      return;
    case "wq":
    case "x":
      wordSave();
      wordCloseEditor();
      return;
    case "new":
    case "enew":
      wordNewDoc();
      return;
    case "help":
      wordToggleVimPanel();
      return;
    case "import":
      $("wordDocxInput").click();
      return;
    default:
      wordFlash('Not a command: ":' + raw + '" — try :w, :q, :new or :help');
  }
  if (wordState.open) {
    wordFocusDoc();
    wordSetMode(wordState.prefs.vim ? "normal" : "insert");
  }
}

// ---------- Vim key handling ----------
function wordHandleEscape() {
  if (!$("wordImmersive").classList.contains("hidden")) {
    wordCloseImmersive();
    return true;
  }
  if (!$("wordDialog").classList.contains("hidden")) {
    wordDialogClose();
    return true;
  }
  if (wordState.toolMenuKey) {
    wordCloseToolMenu();
    return true;
  }
  if ($("wordFileMenu") && !$("wordFileMenu").classList.contains("hidden")) {
    wordToggleFileMenu(false);
    return true;
  }
  if (!$("wordPalette").classList.contains("hidden")) {
    $("wordPalette").classList.add("hidden");
    wordFocusDoc();
    return true;
  }
  if (!$("wordSharePop").classList.contains("hidden") || !$("wordColorPop").classList.contains("hidden")) {
    wordClosePops();
    return true;
  }
  if (!$("wordCmdline").classList.contains("hidden")) {
    wordCloseCmdline();
    wordFocusDoc();
    return true;
  }
  if (!$("wordFindBar").classList.contains("hidden")) {
    wordCloseFind();
    return true;
  }
  if (!$("wordBackstage").classList.contains("hidden")) {
    wordSetTab("home");
    return true;
  }
  if ($("wordPage").classList.contains("focus-mode")) {
    wordToggleFocusMode();
    return true;
  }
  if (!$("wordNavigation").classList.contains("hidden")) {
    wordToggleNavigation(false);
    return true;
  }
  if (wordState.prefs && wordState.prefs.readingView) {
    wordToggleReadingView(false);
    return true;
  }
  const app = $("app");
  if (app.classList.contains("word-sidebar-open")) {
    wordToggleSidebar(false);
    return true;
  }
  return false;
}

function wordDocKeydown(event) {
  if (!wordState.open) return;
  // The global app shortcuts (q, /, G then I, …) must never fire while the
  // document has focus: typing "q" has to insert a q, not open Quick Add.
  event.stopPropagation();

  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      wordSave(true);
      return;
    }
    if (key === "o") {
      event.preventDefault();
      wordSetTab("file");
      return;
    }
    if (key === "f") {
      event.preventDefault();
      wordOpenFind();
      return;
    }
    if (key === "b") {
      event.preventDefault();
      wordExec("bold");
      return;
    }
    if (key === "i") {
      event.preventDefault();
      wordExec("italic");
      return;
    }
    if (key === "u") {
      event.preventDefault();
      wordExec("underline");
      return;
    }
    return;
  }
  if (event.altKey && event.key.toLowerCase() === "q") {
    event.preventDefault();
    wordOpenPalette();
    return;
  }
  if (event.altKey) return;
  if (!wordState.prefs || !wordState.prefs.vim) return;
  if (wordState.readOnly) return;

  const key = event.key;
  if (event.key === "Shift" || event.key === "Control" || event.key === "Alt" || event.key === "Meta" || event.key === "CapsLock") return;

  if (wordState.mode === "insert") {
    if (key === "Escape") {
      event.preventDefault();
      wordExitInsert();
    }
    return;
  }

  if (key === "Escape") {
    event.preventDefault();
    wordVimResetCount();
    wordState.pending = null;
    if (wordHandleEscape()) return;
    if (wordState.mode.startsWith("visual")) {
      wordVimExitVisual();
    } else {
      wordFlash("Normal mode — press i to write");
    }
    return;
  }

  if (key === "?") {
    event.preventDefault();
    wordToggleVimPanel();
    return;
  }

  event.preventDefault();

  if (wordState.mode.startsWith("visual")) {
    wordVimVisualKey(key);
    return;
  }
  wordVimNormalKey(key);
}

function wordVimNormalKey(key) {
  if (wordState.pending) {
    const pending = wordState.pending;
    wordState.pending = null;
    if (pending === "g") {
      if (key === "g") wordMoveVimCaret("gg");
      else {
        wordVimResetCount();
        wordFlash('Only "gg" is mapped');
      }
      return;
    }
    if (pending === "r") {
      wordVimReplace(key);
      return;
    }
    if (pending === "d" || pending === "c" || pending === "y") {
      if (key === pending) {
        wordVimLinewise(pending);
        return;
      }
      if (["h", "j", "k", "l", "w", "b", "e", "0", "^", "$", "G"].includes(key)) {
        wordVimOperator(pending, key);
        return;
      }
      wordVimResetCount();
      wordFlash('Motion "' + key + '" is not mapped');
      return;
    }
    return;
  }

  if (/^[1-9]$/.test(key) || (key === "0" && wordState.count)) {
    wordState.count += key;
    wordUpdateCursorPos();
    return;
  }

  switch (key) {
    case "h":
    case "j":
    case "k":
    case "l":
    case "w":
    case "b":
    case "e":
    case "0":
    case "^":
    case "$":
    case "G":
      wordMoveVimCaret(key);
      return;
    case "g":
      wordState.pending = "g";
      return;
    case "i":
      wordEnterInsert("i");
      return;
    case "a":
      wordEnterInsert("a");
      return;
    case "I":
      wordEnterInsert("I");
      return;
    case "A":
      wordEnterInsert("A");
      return;
    case "o":
      wordEnterInsert("o");
      return;
    case "O":
      wordEnterInsert("O");
      return;
    case "x":
      wordVimDeleteChar(false);
      return;
    case "X":
      wordVimDeleteChar(true);
      return;
    case "D":
      wordVimOperator("d", "$");
      return;
    case "C":
      wordVimOperator("c", "$");
      return;
    case "S":
      wordVimLinewise("c");
      return;
    case "Y":
      wordVimLinewise("y");
      return;
    case "d":
    case "c":
    case "y":
    case "r":
      wordState.pending = key;
      return;
    case "p":
      wordVimPaste(false);
      return;
    case "P":
      wordVimPaste(true);
      return;
    case "u":
      wordExec("undo");
      wordVimResetCount();
      return;
    case "v":
      wordVimStartVisual(false);
      return;
    case "V":
      wordVimStartVisual(true);
      return;
    case ":":
      wordOpenCmdline("");
      return;
    case "/":
      wordOpenFind();
      wordVimResetCount();
      return;
    default:
      wordVimResetCount();
  }
}

function wordVimVisualKey(key) {
  if (/^[1-9]$/.test(key) || (key === "0" && wordState.count)) {
    wordState.count += key;
    return;
  }
  if (key === "d" || key === "x") {
    wordVimVisualApply("d");
    return;
  }
  if (key === "y") {
    wordVimVisualApply("y");
    return;
  }
  if (key === "c" || key === "s") {
    wordVimVisualApply("c");
    return;
  }
  if (key === "v") {
    wordVimExitVisual();
    return;
  }
  if (key === "V") {
    const point = wordState.vimCaret || wordCaretPoint();
    if (!point) return;
    wordState.visualAnchor = point;
    wordSetMode(wordState.mode === "visual-line" ? "visual" : "visual-line");
    if (wordState.mode === "visual-line") wordSelectLinewise(point.blockIndex, point.blockIndex);
    return;
  }
  if (key === "g") {
    wordMoveVimCaret("gg");
    return;
  }
  if (["h", "j", "k", "l", "w", "b", "e", "0", "^", "$", "G"].includes(key)) {
    wordMoveVimCaret(key);
    return;
  }
  if (key === "Escape") {
    wordVimExitVisual();
    return;
  }
  wordVimResetCount();
}

// ---------- Palette ----------
function wordCommands() {
  return [
    { title: "New document", hint: "Home", run: () => wordNewDoc() },
    { title: "Open recent documents", hint: "Home", run: () => wordSetTab("file") },
    { title: "Make a copy", hint: "File", run: () => wordDuplicateDoc() },
    { title: "Import a .docx file", hint: "File", run: () => $("wordDocxInput").click() },
    { title: "Insert a page break", hint: "Insert", run: () => wordRunAction("pageBreak") },
    { title: "Insert a drawing", hint: "Insert", run: () => wordRunAction("drawing") },
    { title: "Insert a footnote", hint: "References", run: () => wordInsertNoteDialog("footnote") },
    { title: "Insert an endnote", hint: "References", run: () => wordInsertNoteDialog("endnote") },
    { title: "Add a comment", hint: "Review", run: () => wordAddCommentDialog() },
    { title: "Edit header & footer", hint: "Insert", run: () => wordEditHeaderFooterDialog() },
    { title: "Add page numbers", hint: "Insert", run: () => wordPageNumbersDialog() },
    { title: "Insert an equation", hint: "Insert", run: () => wordEquationDialog() },
    { title: "Insert a symbol", hint: "Insert", run: () => wordOpenSymbolPicker("common") },
    { title: "Insert an emoji", hint: "Insert", run: () => wordOpenEmojiPicker("people") },
    { title: "Find in document", hint: "Ctrl F", run: () => wordOpenFind() },
    { title: "Toggle Vim motions", hint: "Vim", run: () => wordToggleVim() },
    { title: "Open the Vim cheat sheet", hint: "?", run: () => wordToggleVimPanel(true) },
    { title: "Insert a table", hint: "Insert", run: () => wordInsertTableDialog() },
    { title: "Insert an image", hint: "Insert", run: () => wordInsertImageDialog() },
    { title: "Insert a link", hint: "Insert", run: () => wordInsertLinkDialog() },
    { title: "Insert a table of contents", hint: "References", run: () => wordInsertTableOfContents() },
    { title: "Document statistics", hint: "Review", run: () => wordShowStats() },
    { title: "Check spelling & grammar", hint: "Review", run: () => wordShowProofing() },
    { title: "Check accessibility", hint: "Review", run: () => wordShowAccessibility() },
    { title: "Translate the document", hint: "Review", run: () => wordTranslateDialog() },
    { title: "Toggle focus mode", hint: "View", run: () => wordToggleFocusMode() },
    { title: "Toggle reading view", hint: "View", run: () => wordToggleReadingView() },
    { title: "Open the immersive reader", hint: "View", run: () => wordOpenImmersive() },
    { title: "Toggle the document outline", hint: "View", run: () => wordToggleNavigation() },
    { title: "Toggle track changes", hint: "Review", run: () => wordSetSuggesting(!wordState.prefs.suggesting) },
    { title: "Toggle the ruler", hint: "View", run: () => wordToggleRuler() },
    { title: "Toggle read-only view", hint: "Review", run: () => wordSetReadOnly() },
    { title: "Export as .html", hint: "Home", run: () => wordExport("html") },
    { title: "Export as Markdown", hint: "Home", run: () => wordExport("md") },
    { title: "Export as .docx", hint: "File", run: () => wordExport("docx") },
    { title: "Choose an auto-save folder", hint: "File", run: () => wordChooseAutoSaveFolder() },
    { title: "Print the document", hint: "Ctrl P", run: () => wordPrint() },
    { title: "Keyboard shortcuts", hint: "Help", run: () => wordShowShortcuts() },
  ];
}

function wordOpenPalette() {
  if (!wordState.open) return;
  $("wordPalette").classList.remove("hidden");
  const input = $("wordPaletteInput");
  input.focus();
  input.select();
  wordState.paletteIndex = 0;
  wordRenderPalette(input.value);
}

function wordRenderPalette(query) {
  const list = $("wordPaletteList");
  if (!list) return;
  const needle = String(query || "").trim().toLowerCase();
  const commands = wordCommands().filter((command) => {
    if (!needle) return true;
    return command.title.toLowerCase().includes(needle) || command.hint.toLowerCase().includes(needle);
  });
  wordState.paletteItems = commands;
  wordState.paletteIndex = Math.max(0, Math.min(wordState.paletteIndex, commands.length - 1));
  list.innerHTML = "";
  if (!commands.length) {
    list.innerHTML = '<div class="word-palette-empty">No tool matches "' + escapeHtml(query) + '".</div>';
    return;
  }
  commands.forEach((command, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "word-palette-item" + (index === wordState.paletteIndex ? " selected" : "");
    row.innerHTML = "<span>" + escapeHtml(command.title) + "</span><small>" + escapeHtml(command.hint) + "</small>";
    row.addEventListener("mouseenter", () => {
      wordState.paletteIndex = index;
      list.querySelectorAll(".word-palette-item").forEach((item, itemIndex) => item.classList.toggle("selected", itemIndex === index));
    });
    row.addEventListener("click", () => {
      $("wordPalette").classList.add("hidden");
      command.run();
    });
    list.appendChild(row);
  });
}

function wordPaletteKeydown(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    $("wordPalette").classList.add("hidden");
    wordFocusDoc();
    return;
  }
  const items = wordState.paletteItems;
  if (!items.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    wordState.paletteIndex = (wordState.paletteIndex + 1) % items.length;
    wordRenderPalette($("wordPaletteInput").value);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    wordState.paletteIndex = (wordState.paletteIndex - 1 + items.length) % items.length;
    wordRenderPalette($("wordPaletteInput").value);
  } else if (event.key === "Enter") {
    event.preventDefault();
    const command = items[wordState.paletteIndex];
    $("wordPalette").classList.add("hidden");
    if (command) command.run();
  }
}

// ---------- Dialogs ----------
function wordDialog(options) {
  const settings = options || {};
  $("wordDialogTitle").textContent = settings.title || "Word";
  const body = $("wordDialogBody");
  if (settings.bodyHtml) {
    body.innerHTML = settings.bodyHtml;
  } else if (settings.label || settings.message) {
    body.innerHTML = (settings.message ? "<p>" + escapeHtml(settings.message) + "</p>" : "") +
      '<div class="word-dialog-field"><label>' + escapeHtml(settings.label || "Value") + "</label>" +
      '<input id="wordDialogInput" type="text" value="' + escapeHtml(settings.value || "") + '" placeholder="' + escapeHtml(settings.placeholder || "") + '" /></div>';
  } else {
    body.innerHTML = "";
  }
  const ok = $("wordDialogOk");
  const cancel = $("wordDialogCancel");
  ok.textContent = settings.confirmText || "Insert";
  ok.classList.toggle("hidden", !!settings.hideActions);
  cancel.textContent = settings.cancelText || "Cancel";
  cancel.classList.toggle("hidden", !!settings.hideCancel);
  ok.classList.toggle("btn-primary", !settings.danger);
  ok.classList.toggle("btn-danger-ghost", !!settings.danger);
  wordState.dialogConfirm = typeof settings.onConfirm === "function" ? settings.onConfirm : null;
  $("wordDialog").classList.remove("hidden");
  window.requestAnimationFrame(() => {
    const input = $("wordDialogInput");
    if (input) {
      input.focus();
      input.select();
    }
  });
}

function wordDialogClose() {
  const dialog = $("wordDialog");
  if (!dialog) return;
  dialog.classList.add("hidden");
  wordState.dialogConfirm = null;
  if (wordState.open) wordFocusDoc();
}

function wordDialogSubmit() {
  const input = $("wordDialogInput");
  const value = input ? input.value : "";
  const confirm = wordState.dialogConfirm;
  $("wordDialog").classList.add("hidden");
  wordState.dialogConfirm = null;
  if (confirm) confirm(value);
  if (wordState.open) wordFocusDoc();
}

function wordShowStats() {
  const stats = wordStats();
  wordDialog({
    title: "Document statistics",
    hideActions: false,
    confirmText: "Close",
    hideCancel: true,
    bodyHtml: `
      <div class="word-dialog-stats">
        <div class="word-dialog-stat"><b>${stats.words}</b><span>Words</span></div>
        <div class="word-dialog-stat"><b>${stats.characters}</b><span>Characters</span></div>
        <div class="word-dialog-stat"><b>${stats.charactersNoSpaces}</b><span>No spaces</span></div>
        <div class="word-dialog-stat"><b>${stats.paragraphs}</b><span>Paragraphs</span></div>
        <div class="word-dialog-stat"><b>${stats.minutes}</b><span>Min read</span></div>
        <div class="word-dialog-stat"><b>${wordDocEl().querySelectorAll("img").length}</b><span>Images</span></div>
      </div>
      <p>Counting happens in this browser, on the local draft. Nothing is uploaded.</p>
    `,
  });
}

function wordShowShortcuts() {
  wordDialog({
    title: "Keyboard shortcuts",
    hideCancel: true,
    confirmText: "Close",
    bodyHtml: '<div class="word-dialog-keys">' + WORD_SHORTCUTS.map(([keys, description]) =>
      "<div><span>" + keys.split(" ").map((key) => "<kbd>" + escapeHtml(key) + "</kbd>").join(" ") + "</span><span>" + escapeHtml(description) + "</span></div>"
    ).join("") + "</div>",
  });
}

function wordShowAbout() {
  wordDialog({
    title: "About Word",
    hideCancel: true,
    confirmText: "Close",
    bodyHtml: `
      <p><strong>Word</strong> is Mizusuite's local document editor: a full-screen page with a ribbon, Vim motions and Microsoft Word import/export, living beside your tasks.</p>
      <p>Documents are saved in this browser. Use <strong>Home → Export</strong> or <strong>File → Download</strong> to keep a copy, and import a <strong>.docx</strong> to bring an existing document in.</p>
      <p>On Chrome or Edge, <strong>File → Auto-save to folder</strong> writes a <strong>.docx</strong> copy after each save. Pick a OneDrive-synced folder to keep it in the cloud without connecting a Microsoft account.</p>
      <p>Vim is on by default: press <strong>i</strong> to write, <strong>Esc</strong> to return to normal mode, and <strong>?</strong> for every motion.</p>
    `,
  });
}

function wordInsertTableDialog() {
  wordDialog({
    title: "Insert table",
    confirmText: "Insert table",
    bodyHtml: `
      <p>Pick a size. The first row becomes a header row.</p>
      <div class="word-dialog-field"><label>Rows</label><input id="wordDialogInput" type="number" min="1" max="8" value="3" /></div>
      <div class="word-dialog-field"><label>Columns</label><input id="wordDialogColumns" type="number" min="1" max="8" value="3" /></div>
    `,
    onConfirm: () => {
      const rows = $("wordDialogInput") ? $("wordDialogInput").value : "3";
      const columns = $("wordDialogColumns") ? $("wordDialogColumns").value : "3";
      wordInsertTable(rows, columns);
    },
  });
}

function wordInsertImageDialog() {
  wordDialog({
    title: "Insert image",
    confirmText: "Insert image",
    bodyHtml: `
      <div class="word-dialog-field"><label>Image URL</label><input id="wordDialogInput" type="url" placeholder="https://…" /></div>
      <p>Or <button type="button" id="wordImagePick" class="link-btn">choose an image</button> from this device.</p>
    `,
    onConfirm: (url) => wordInsertImageFromUrl(url),
  });
  $("wordImagePick").addEventListener("click", () => $("wordImageFileInput").click());
}

function wordInsertLinkDialog() {
  wordDialog({
    title: "Insert link",
    confirmText: "Insert link",
    bodyHtml: '<div class="word-dialog-field"><label>Link URL</label><input id="wordDialogInput" type="url" placeholder="https://…" /></div>',
    onConfirm: (url) => wordInsertLink(url),
  });
}

// ---------- Ribbon tool menus ----------
function wordMenuItems(key) {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const doc = wordState.doc || {};
  const bookmarks = wordDocEl() ? [...wordDocEl().querySelectorAll(".word-bookmark")] : [];
  switch (key) {
    case "table":
      return [
        { label: "Insert table…", action: "table" },
        { separator: true },
        { label: "2 × 2 table", action: "table", value: "2x2" },
        { label: "3 × 3 table", action: "table", value: "3x3" },
        { label: "4 × 4 table", action: "table", value: "4x4" },
        { label: "5 × 5 table", action: "table", value: "5x5" },
      ];
    case "pictures":
      return [
        { label: "Upload from computer", action: "pictureUpload" },
        { label: "By URL", action: "pictureUrl" },
      ];
    case "toc":
      return [
        { label: "Insert table of contents", action: "toc" },
        { label: "Update table of contents", action: "tocRefresh" },
      ];
    case "bookmarks":
      return [
        { label: "Insert bookmark…", action: "bookmark" },
        { separator: true },
        ...(bookmarks.length
          ? bookmarks.map((bookmark) => ({
              label: bookmark.dataset.name || bookmark.id || "Bookmark",
              action: "bookmarkJump",
              value: bookmark.id,
            }))
          : [{ label: "No bookmarks in this document", disabled: true }]),
      ];
    case "headerFooter":
      return [
        { label: "Edit header & footer…", action: "headerFooterEdit" },
        { label: "Remove header & footer", action: "headerFooterRemove" },
        { separator: true },
        { label: "Page numbers…", action: "pageNumbers" },
      ];
    case "pageNumbers":
      return [
        { label: "Bottom of page", action: "pageNumbersSet", value: "footer", checked: doc.pageNumbers === "footer" },
        { label: "Top of page", action: "pageNumbersSet", value: "header", checked: doc.pageNumbers === "header" },
        { separator: true },
        { label: "Remove page numbers", action: "pageNumbersSet", value: "none", checked: !doc.pageNumbers || doc.pageNumbers === "none" },
      ];
    case "margins":
      return [
        { label: "Normal", action: "margins", value: "normal", checked: prefs.margins === "normal" },
        { label: "Narrow", action: "margins", value: "narrow", checked: prefs.margins === "narrow" },
        { label: "Wide", action: "margins", value: "wide", checked: prefs.margins === "wide" },
        { separator: true },
        { label: "Custom margins…", action: "margins", value: "custom", checked: prefs.margins === "custom" },
      ];
    case "orientation":
      return [
        { label: "Portrait", action: "orientation", value: "portrait", checked: prefs.orientation === "portrait" },
        { label: "Landscape", action: "orientation", value: "landscape", checked: prefs.orientation === "landscape" },
      ];
    case "pageSize":
      return [
        { label: "Letter (8.5 × 11 in)", action: "pageSize", value: "letter", checked: prefs.pageSize === "letter" },
        { label: "A4 (210 × 297 mm)", action: "pageSize", value: "a4", checked: prefs.pageSize === "a4" },
        { label: "Legal (8.5 × 14 in)", action: "pageSize", value: "legal", checked: prefs.pageSize === "legal" },
      ];
    case "columns":
      return [1, 2, 3].map((count) => ({
        label: count + (count === 1 ? " column" : " columns"),
        action: "columns",
        value: String(count),
        checked: Number(prefs.columns) === count,
      }));
    case "breaks":
      return [
        { label: "Page break", action: "break", value: "page" },
        { label: "Column break", action: "break", value: "column" },
        { label: "Section break", action: "break", value: "section" },
      ];
    case "lineNumbers":
      return [
        { label: "None", action: "lineNumbers", value: "none", checked: prefs.lineNumbers === "none" },
        { label: "Continuous", action: "lineNumbers", value: "continuous", checked: prefs.lineNumbers === "continuous" },
      ];
    case "pageBorders":
      return [
        { label: "None", action: "pageBorders", value: "none", checked: prefs.pageBorders === "none" },
        { label: "Box", action: "pageBorders", value: "box", checked: prefs.pageBorders === "box" },
        { label: "Shadow", action: "pageBorders", value: "shadow", checked: prefs.pageBorders === "shadow" },
      ];
    case "pageColor":
    case "background":
      return [
        { label: "Plum", action: "paper", value: "plum", checked: prefs.paper === "plum" },
        { label: "Midnight", action: "paper", value: "midnight", checked: prefs.paper === "midnight" },
        { label: "Snow", action: "paper", value: "snow", checked: prefs.paper === "snow" },
        { label: "Cream", action: "paper", value: "cream", checked: prefs.paper === "cream" },
        { label: "Rose", action: "paper", value: "rose", checked: prefs.paper === "rose" },
      ];
    case "citations":
      return [
        { label: "Add citation source…", action: "citationAdd" },
        { label: "Insert bibliography", action: "bibliography", disabled: !(doc.citations && doc.citations.length) },
        { separator: true },
        { label: "Clear citation sources", action: "citationsClear", disabled: !(doc.citations && doc.citations.length) },
      ];
    case "editor":
      return [
        { label: "Writing insights", action: "editorInsights" },
        { label: "Check spelling & grammar", action: "spelling" },
        { label: "Word count", action: "wordCount" },
        { label: "Check accessibility", action: "accessibility" },
      ];
    case "translate":
      return [
        { label: "English", action: "translate", value: "en" },
        { label: "Spanish", action: "translate", value: "es" },
        { label: "French", action: "translate", value: "fr" },
        { label: "German", action: "translate", value: "de" },
        { label: "Portuguese", action: "translate", value: "pt" },
        { label: "Japanese", action: "translate", value: "ja" },
        { label: "Korean", action: "translate", value: "ko" },
        { label: "Chinese (Simplified)", action: "translate", value: "zh-CN" },
        { label: "Arabic", action: "translate", value: "ar" },
        { label: "Hindi", action: "translate", value: "hi" },
        { separator: true },
        { label: "Choose another language…", action: "translateDialog" },
      ];
    case "commentsDelete":
      return [
        { label: "Delete selected comment", action: "commentsDeleteSelected" },
        { label: "Delete all comments", action: "commentsDeleteAll" },
      ];
    case "trackChanges":
      return [
        { label: "Suggesting", action: "trackMode", value: "on", checked: !!prefs.suggesting },
        { label: "Editing", action: "trackMode", value: "off", checked: !prefs.suggesting },
        { separator: true },
        { label: "Accept all suggestions", action: "trackAccept" },
        { label: "Reject all suggestions", action: "trackReject" },
      ];
    case "zoom":
      return [
        ...[50, 75, 90, 100, 125, 150, 200].map((value) => ({
          label: value + "%",
          action: "zoom",
          value: String(value),
          checked: wordState.zoom === value,
        })),
        { separator: true },
        { label: "Fit width", action: "zoom", value: "fit" },
      ];
    case "symbol":
      return [
        { label: "Common symbols", action: "symbol", value: "common" },
        { label: "Math symbols", action: "symbol", value: "math" },
        { label: "Currency", action: "symbol", value: "currency" },
        { label: "Arrows", action: "symbol", value: "arrows" },
      ];
    case "emoji":
      return [
        { label: "Smileys & people", action: "emoji", value: "people" },
        { label: "Nature", action: "emoji", value: "nature" },
        { label: "Food & objects", action: "emoji", value: "objects" },
        { label: "Travel & symbols", action: "emoji", value: "travel" },
      ];
    default:
      return [];
  }
}

function wordCloseToolMenu() {
  const menu = $("wordToolMenu");
  if (!menu) return;
  menu.classList.add("hidden");
  document.querySelectorAll("#wordRibbon [data-word-menu].is-open").forEach((button) => {
    button.classList.remove("is-open");
    button.setAttribute("aria-expanded", "false");
  });
  wordState.toolMenuKey = null;
  wordState.toolMenuAnchor = null;
}

function wordPositionToolMenu() {
  const menu = $("wordToolMenu");
  const anchor = wordState.toolMenuAnchor;
  if (!menu || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth || 236;
  const height = menu.offsetHeight || 300;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const below = rect.bottom + 6;
  const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
  menu.style.left = Math.round(left) + "px";
  menu.style.top = Math.round(top) + "px";
}

function wordToggleToolMenu(key, anchor) {
  const menu = $("wordToolMenu");
  if (!menu || !anchor) return;
  const isOpen = wordState.toolMenuKey === key && !menu.classList.contains("hidden");
  wordCloseToolMenu();
  wordCloseFileMenu();
  wordClosePops();
  if (isOpen) return;
  const items = wordMenuItems(key);
  if (!items.length) return;
  wordState.toolMenuKey = key;
  wordState.toolMenuAnchor = anchor;
  menu.innerHTML = items.map((item) => {
    if (item.separator) return '<div class="word-tool-menu-sep" role="separator"></div>';
    return '<button class="word-tool-menu-item" type="button" role="menuitem"' +
      (item.disabled ? " disabled" : "") +
      ' data-menu-action="' + escapeHtml(item.action || "") + '" data-menu-value="' + escapeHtml(item.value || "") + '">' +
      '<span class="word-tool-menu-check">' + (item.checked ? "✓" : "") + "</span>" +
      '<span class="word-tool-menu-label">' + escapeHtml(item.label) + "</span>" +
      (item.hint ? '<span class="word-tool-menu-hint">' + escapeHtml(item.hint) + "</span>" : "") +
      "</button>";
  }).join("");
  menu.querySelectorAll(".word-tool-menu-item").forEach((button) => {
    if (button.disabled) return;
    button.addEventListener("click", () => {
      const action = button.dataset.menuAction;
      const value = button.dataset.menuValue;
      wordCloseToolMenu();
      wordRunAction(action, value);
    });
  });
  anchor.classList.add("is-open");
  anchor.setAttribute("aria-expanded", "true");
  menu.classList.remove("hidden");
  wordPositionToolMenu();
  menu.scrollTop = 0;
}

function wordSyncToolStates() {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const set = (action, on) => {
    document.querySelectorAll('[data-word-action="' + action + '"]').forEach((button) => {
      button.classList.toggle("is-on", !!on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
  };
  set("ruler", prefs.ruler);
  set("separatePages", prefs.separatePages);
  set("readingView", prefs.readingView);
  set("markupView", !$("wordPage").classList.contains("markup-hidden"));
  set("navigation", !$("wordNavigation").classList.contains("hidden"));
  set("darkMode", prefs.paper === "midnight");
}

function wordUpdatePrefs(patch, message) {
  wordState.prefs = { ...(wordState.prefs || wordDefaultPrefs()), ...patch };
  wordSavePrefs();
  wordApplyPrefs();
  if (message) wordFlash(message);
}

// ---------- Page setup ----------
function wordSetMargins(kind) {
  if (kind === "custom") {
    wordCustomMarginsDialog();
    return;
  }
  if (!["normal", "narrow", "wide"].includes(kind)) return;
  wordUpdatePrefs({ margins: kind }, "Margins: " + kind);
}

function wordCustomMarginsDialog() {
  const prefs = wordState.prefs;
  const current = prefs.margins === "custom" && prefs.customMargins
    ? prefs.customMargins
    : { top: 0.75, right: 0.75, bottom: 0.75, left: 0.75 };
  wordDialog({
    title: "Custom margins",
    confirmText: "Apply margins",
    bodyHtml: `
      <p>Set each margin in inches.</p>
      <div class="word-dialog-grid">
        <div class="word-dialog-field"><label>Top</label><input id="wordMarginTop" type="number" min="0" max="4" step="0.05" value="${escapeHtml(current.top)}" /></div>
        <div class="word-dialog-field"><label>Bottom</label><input id="wordMarginBottom" type="number" min="0" max="4" step="0.05" value="${escapeHtml(current.bottom)}" /></div>
        <div class="word-dialog-field"><label>Left</label><input id="wordMarginLeft" type="number" min="0" max="4" step="0.05" value="${escapeHtml(current.left)}" /></div>
        <div class="word-dialog-field"><label>Right</label><input id="wordMarginRight" type="number" min="0" max="4" step="0.05" value="${escapeHtml(current.right)}" /></div>
      </div>
    `,
    onConfirm: () => {
      const read = (id, fallback) => {
        const raw = parseFloat($(id) && $(id).value);
        return Number.isFinite(raw) ? Math.max(0, Math.min(4, raw)) : fallback;
      };
      wordUpdatePrefs({
        margins: "custom",
        customMargins: {
          top: read("wordMarginTop", current.top),
          bottom: read("wordMarginBottom", current.bottom),
          left: read("wordMarginLeft", current.left),
          right: read("wordMarginRight", current.right),
        },
      }, "Custom margins applied");
    },
  });
}

function wordSetPaper(paper) {
  if (!WORD_PAPERS[paper]) return;
  const prefs = wordState.prefs;
  const patch = { paper };
  if (["snow", "cream", "rose"].includes(paper)) patch.lastLightPaper = paper;
  if (paper === "midnight" && ["snow", "cream", "rose"].includes(prefs.paper)) patch.lastLightPaper = prefs.paper;
  wordUpdatePrefs(patch, "Page color: " + paper);
}

function wordToggleDarkMode() {
  const prefs = wordState.prefs;
  if (prefs.paper === "midnight") wordSetPaper(prefs.lastLightPaper || "snow");
  else {
    if (["snow", "cream", "rose"].includes(prefs.paper)) prefs.lastLightPaper = prefs.paper;
    wordSetPaper("midnight");
  }
}

function wordToggleSeparatePages() {
  const on = !wordState.prefs.separatePages;
  wordUpdatePrefs({ separatePages: on }, on ? "Separate pages on" : "Continuous pages");
}

function wordToggleReadingView(force) {
  const prefs = wordState.prefs;
  const on = typeof force === "boolean" ? force : !prefs.readingView;
  wordUpdatePrefs({ readingView: on });
  $("wordReadingExit").classList.toggle("hidden", !on);
  if (on) wordCloseToolMenu();
  wordFlash(on ? "Reading view — use Exit reading view to leave" : "Reading view closed");
}

function wordSetZoomTo(value) {
  if (value === "fit") {
    const canvas = $("wordCanvas");
    const page = $("wordPage");
    const width = parseFloat(getComputedStyle(page).getPropertyValue("--word-sheet-width")) || 860;
    const available = Math.max(320, (canvas.clientWidth || 900) - 48);
    wordSetZoom(Math.max(50, Math.min(200, Math.round((available / width) * 100))));
    wordFlash("Zoomed to fit the window");
    return;
  }
  wordSetZoom(parseInt(value, 10) || 100);
}

// ---------- Header, footer and page numbers ----------
function wordEditHeaderFooterDialog() {
  const doc = wordState.doc;
  if (!doc) return;
  const headerText = (() => {
    const box = document.createElement("div");
    box.innerHTML = doc.header || "";
    return (box.textContent || "").trim();
  })();
  const footerText = (() => {
    const box = document.createElement("div");
    box.innerHTML = doc.footer || "";
    return (box.textContent || "").trim();
  })();
  wordDialog({
    title: "Header & footer",
    confirmText: "Apply",
    bodyHtml: `
      <p>Header and footer text is repeated on every printed page.</p>
      <div class="word-dialog-field"><label>Header</label><input id="wordHeaderInput" type="text" value="${escapeHtml(headerText)}" placeholder="Leave empty to hide" /></div>
      <div class="word-dialog-field"><label>Footer</label><input id="wordFooterInput" type="text" value="${escapeHtml(footerText)}" placeholder="Leave empty to hide" /></div>
    `,
    onConfirm: () => {
      const header = ($("wordHeaderInput").value || "").trim();
      const footer = ($("wordFooterInput").value || "").trim();
      doc.header = header ? escapeHtml(header) : "";
      doc.footer = footer ? escapeHtml(footer) : "";
      doc.headerOn = !!doc.header;
      doc.footerOn = !!doc.footer;
      wordRenderHeaderFooter();
      wordAfterChange();
      wordFlash("Header and footer updated");
    },
  });
}

function wordRemoveHeaderFooter() {
  const doc = wordState.doc;
  if (!doc) return;
  doc.header = "";
  doc.footer = "";
  doc.headerOn = false;
  doc.footerOn = false;
  doc.pageNumbers = "none";
  wordRenderHeaderFooter();
  wordAfterChange();
  wordFlash("Header and footer removed");
}

function wordSetPageNumbers(position) {
  const doc = wordState.doc;
  if (!doc) return;
  const next = ["header", "footer"].includes(position) ? position : "none";
  doc.pageNumbers = next;
  if (next !== "none") {
    if (next === "header") doc.headerOn = true;
    if (next === "footer") doc.footerOn = true;
  } else {
    if (!wordHeaderHtml()) doc.headerOn = false;
    if (!wordFooterHtml()) doc.footerOn = false;
  }
  wordRenderHeaderFooter();
  wordAfterChange();
  wordFlash(next === "none" ? "Page numbers removed" : "Page numbers added to the " + next);
}

function wordPageNumbersDialog() {
  const doc = wordState.doc;
  if (!doc) return;
  wordDialog({
    title: "Page numbers",
    confirmText: "Apply",
    bodyHtml: `
      <div class="word-dialog-field"><label>Position</label>
        <select id="wordPageNumberPosition">
          <option value="none"${doc.pageNumbers === "none" || !doc.pageNumbers ? " selected" : ""}>No page numbers</option>
          <option value="footer"${doc.pageNumbers === "footer" ? " selected" : ""}>Bottom of page</option>
          <option value="header"${doc.pageNumbers === "header" ? " selected" : ""}>Top of page</option>
        </select>
      </div>
      <p>Page numbers are inserted into the header or footer and update with the document.</p>
    `,
    onConfirm: () => {
      const select = $("wordPageNumberPosition");
      wordSetPageNumbers(select ? select.value : "none");
    },
  });
}

// ---------- Insert tools ----------
function wordInsertText(text) {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  let inserted = false;
  try {
    inserted = document.execCommand("insertText", false, text);
  } catch (e) {}
  if (!inserted) wordInsertHtmlAtCaret(escapeHtml(text));
  wordAfterChange();
}

function wordRefreshTableOfContents() {
  const doc = wordDocEl();
  const toc = doc ? doc.querySelector("ul.word-toc") : null;
  if (!toc) {
    wordInsertTableOfContents();
    return;
  }
  const headings = [...doc.querySelectorAll("h1, h2, h3")];
  if (!headings.length) {
    wordFlash("Add a Title or Heading first");
    return;
  }
  const stamp = Date.now().toString(36);
  toc.innerHTML = headings.map((heading, index) => {
    if (!heading.id) heading.id = "word-toc-" + stamp + "-" + index;
    const label = (heading.textContent || "").trim() || "Untitled heading";
    const indent = heading.tagName === "H3" ? ' style="margin-left:18px"' : heading.tagName === "H2" ? ' style="margin-left:9px"' : "";
    return '<li' + indent + '><a href="#' + heading.id + '">' + escapeHtml(label) + "</a></li>";
  }).join("");
  wordAfterChange();
  wordFlash("Table of contents updated");
}

function wordInsertBookmarkDialog() {
  wordDialog({
    title: "Insert bookmark",
    confirmText: "Insert bookmark",
    bodyHtml: '<div class="word-dialog-field"><label>Bookmark name</label><input id="wordDialogInput" type="text" placeholder="Chapter 1" /></div>',
    onConfirm: (name) => {
      const label = String(name || "").trim();
      if (!label) return;
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "bookmark";
      const id = "word-bm-" + slug.slice(0, 40) + "-" + Date.now().toString(36);
      wordInsertHtml('<span class="word-bookmark" id="' + escapeHtml(id) + '" data-name="' + escapeHtml(label) + '" contenteditable="false" title="Bookmark: ' + escapeHtml(label) + '"></span>');
      wordFlash("Bookmark “" + label + "” inserted");
    },
  });
}

function wordJumpToBookmark(id) {
  const target = id ? document.getElementById(id) : null;
  if (!target) {
    wordFlash("That bookmark no longer exists");
    return;
  }
  target.scrollIntoView({ block: "center", behavior: "smooth" });
  const block = wordBlockOf(target);
  if (block) wordSelectPoint({ blockIndex: wordBlockIndex(block), offset: 0 });
  wordFlash("Jumped to " + (target.dataset.name || "bookmark"));
}

function wordInsertVideoDialog() {
  wordDialog({
    title: "Insert online video",
    confirmText: "Insert video",
    bodyHtml: '<div class="word-dialog-field"><label>YouTube or Vimeo link</label><input id="wordDialogInput" type="url" placeholder="https://www.youtube.com/watch?v=…" /></div>',
    onConfirm: (url) => wordInsertVideo(url),
  });
}

function wordInsertVideo(url) {
  const clean = String(url || "").trim();
  if (!clean) return;
  let embed = "";
  const youtube = clean.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/i);
  const vimeo = clean.match(/vimeo\.com\/(\d+)/i);
  if (youtube) embed = "https://www.youtube-nocookie.com/embed/" + youtube[1];
  else if (vimeo) embed = "https://player.vimeo.com/video/" + vimeo[1];
  if (!embed) {
    wordFlash("Use a YouTube or Vimeo link");
    return;
  }
  wordInsertHtml('<div class="word-video" contenteditable="false"><iframe src="' + embed + '" title="Embedded video" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div><p><br></p>');
  wordFlash("Video inserted");
}

function wordEquationDialog() {
  wordDialog({
    title: "Insert equation",
    confirmText: "Insert equation",
    bodyHtml: '<div class="word-dialog-field"><label>Equation</label><input id="wordDialogInput" type="text" placeholder="E = mc^{2}" /></div><p>Use ^{…} for a superscript and _{…} for a subscript.</p>',
    onConfirm: (value) => {
      const source = String(value || "").trim();
      if (!source) return;
      let html = escapeHtml(source)
        .replace(/\^\{([^}]+)\}/g, "<sup>$1</sup>")
        .replace(/\^([A-Za-z0-9+-])/g, "<sup>$1</sup>")
        .replace(/_\{([^}]+)\}/g, "<sub>$1</sub>")
        .replace(/_([A-Za-z0-9+-])/g, "<sub>$1</sub>");
      const greek = { alpha: "α", beta: "β", gamma: "γ", delta: "δ", theta: "θ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", omega: "ω", infinity: "∞" };
      html = html.replace(/\\(alpha|beta|gamma|delta|theta|lambda|mu|pi|sigma|omega|infinity)\b/g, (match, name) => greek[name] || match);
      wordInsertHtml('<div class="word-equation" contenteditable="true">' + html + '</div><p><br></p>');
      wordFlash("Equation inserted");
    },
  });
}

function wordOpenSymbolPicker(category) {
  const groups = {
    common: ["©", "®", "™", "§", "¶", "°", "†", "‡", "•", "…", "–", "—", "“", "”", "‘", "’"],
    math: ["±", "×", "÷", "≠", "≤", "≥", "≈", "∞", "√", "∑", "∏", "∫", "π", "Δ", "μ", "Ω"],
    currency: ["$", "€", "£", "¥", "₹", "₩", "₽", "¢", "₿", "₫", "₴", "₺"],
    arrows: ["→", "←", "↑", "↓", "↔", "↕", "⇒", "⇐", "⇔", "↗", "↘", "↙", "↖", "⟶", "⟵", "⇢"],
  };
  const symbols = groups[category] || groups.common;
  wordDialog({
    title: "Insert symbol",
    hideActions: true,
    hideCancel: true,
    bodyHtml: '<div class="word-symbol-grid">' + symbols.map((symbol) => '<button type="button" class="word-symbol" data-symbol="' + escapeHtml(symbol) + '">' + symbol + "</button>").join("") + "</div>",
  });
  document.querySelectorAll(".word-symbol").forEach((button) => {
    button.addEventListener("click", () => {
      wordInsertText(button.dataset.symbol || "");
      wordDialogClose();
    });
  });
}

function wordOpenEmojiPicker(category) {
  const groups = {
    people: ["😀", "😄", "😁", "😂", "🤣", "😊", "😍", "🥰", "😘", "😎", "🤔", "😴", "😢", "😭", "😤", "🥳", "🤝", "👏", "🙌", "👍", "👎", "🙏", "💪", "👀"],
    nature: ["🌱", "🌿", "🍀", "🌵", "🌴", "🌳", "🌲", "🌻", "🌹", "🌸", "🍁", "🍂", "🌙", "⭐", "☀️", "🌈", "🔥", "💧", "🌊", "❄️", "🐱", "🐶", "🦊", "🐼"],
    objects: ["💡", "📌", "📎", "🔖", "📚", "📝", "✏️", "🖊️", "📅", "⏰", "🎧", "🎨", "🎵", "☕", "🍰", "🍕", "🎁", "🏆", "🔑", "💎", "🔍", "🛠️", "💻", "📱"],
    travel: ["🚀", "✈️", "🚗", "🚲", "🚆", "⛵", "🗺️", "📍", "🏕️", "🏖️", "🏔️", "🌍", "🌞", "🌤️", "🌧️", "⚡", "✅", "❌", "⚠️", "❗", "❓", "💯", "🔔", "💬"],
  };
  const emoji = groups[category] || groups.people;
  wordDialog({
    title: "Insert emoji",
    hideActions: true,
    hideCancel: true,
    bodyHtml: '<div class="word-symbol-grid">' + emoji.map((symbol) => '<button type="button" class="word-symbol" data-symbol="' + escapeHtml(symbol) + '">' + symbol + "</button>").join("") + "</div>",
  });
  document.querySelectorAll(".word-symbol").forEach((button) => {
    button.addEventListener("click", () => {
      wordInsertText(button.dataset.symbol || "");
      wordDialogClose();
    });
  });
}

// ---------- Drawing ----------
function wordOpenDrawingDialog() {
  const ink = (getComputedStyle($("wordPage")).getPropertyValue("--word-ink") || "#f7e7ef").trim();
  wordDialog({
    title: "Insert drawing",
    confirmText: "Insert drawing",
    bodyHtml: `
      <div class="word-drawing-pad"><canvas id="wordDrawingCanvas" width="560" height="300"></canvas></div>
      <div class="word-drawing-controls">
        <input id="wordDrawingColor" type="color" value="${/^#[0-9a-f]{6}$/i.test(ink) ? ink : "#f7e7ef"}" title="Pen color" />
        <input id="wordDrawingSize" type="range" min="1" max="16" value="3" title="Pen size" />
        <button id="wordDrawingClear" type="button" class="btn-ghost">Clear</button>
      </div>
      <p class="word-drawing-hint">Draw with a mouse, trackpad or finger.</p>
    `,
    onConfirm: () => {
      const canvas = $("wordDrawingCanvas");
      if (!canvas) return;
      let data = "";
      try {
        data = canvas.toDataURL("image/png");
      } catch (e) {}
      if (!data) {
        wordFlash("The drawing could not be saved");
        return;
      }
      wordInsertHtml('<img class="word-drawing" src="' + data + '" alt="Drawing">');
      wordFlash("Drawing inserted");
    },
  });
  const canvas = $("wordDrawingCanvas");
  if (!canvas) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.lineCap = "round";
  context.lineJoin = "round";
  let drawing = false;
  let last = null;
  const pointOf = (event) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / Math.max(1, rect.width)),
      y: (event.clientY - rect.top) * (canvas.height / Math.max(1, rect.height)),
    };
  };
  const styleOf = () => {
    const color = $("wordDrawingColor");
    const size = $("wordDrawingSize");
    context.strokeStyle = color ? color.value : "#f7e7ef";
    context.lineWidth = size ? Number(size.value) : 3;
  };
  canvas.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    drawing = true;
    last = pointOf(event);
    styleOf();
    context.beginPath();
    context.moveTo(last.x, last.y);
    context.lineTo(last.x + 0.1, last.y + 0.1);
    context.stroke();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    const point = pointOf(event);
    styleOf();
    context.beginPath();
    context.moveTo(last.x, last.y);
    context.lineTo(point.x, point.y);
    context.stroke();
    last = point;
  });
  const stop = () => { drawing = false; last = null; };
  canvas.addEventListener("pointerup", stop);
  canvas.addEventListener("pointercancel", stop);
  canvas.addEventListener("pointerleave", stop);
  const clear = $("wordDrawingClear");
  if (clear) clear.addEventListener("click", () => context.clearRect(0, 0, canvas.width, canvas.height));
}

// ---------- Bookmarks, notes and citations ----------
function wordInsertNoteDialog(kind) {
  wordDialog({
    title: kind === "footnote" ? "Insert footnote" : "Insert endnote",
    confirmText: "Insert " + kind,
    bodyHtml: '<div class="word-dialog-field"><label>' + (kind === "footnote" ? "Footnote" : "Endnote") + ' text</label><input id="wordDialogInput" type="text" placeholder="Add a note…" /></div>',
    onConfirm: (text) => wordInsertNote(kind, text),
  });
}

function wordInsertNote(kind, text) {
  if (wordReadOnlyBlock()) return;
  const noteKind = kind === "endnote" ? "endnote" : "footnote";
  const doc = wordDocEl();
  const count = doc.querySelectorAll('.word-note-ref[data-kind="' + noteKind + '"]').length + 1;
  const id = "word-" + noteKind + "-" + Date.now().toString(36) + "-" + count;
  const ref = '<sup class="word-note-ref" data-kind="' + noteKind + '" data-note-id="' + id + '" contenteditable="false">' + count + "</sup>";
  wordInsertHtml(ref);
  let section = doc.querySelector('.word-notes[data-kind="' + noteKind + '"]');
  if (!section) {
    section = document.createElement("div");
    section.className = "word-notes";
    section.dataset.kind = noteKind;
    doc.appendChild(section);
  }
  const note = document.createElement("p");
  note.className = "word-note";
  note.id = id;
  note.innerHTML = '<span class="word-note-number">' + count + '</span><span class="word-note-text">' + escapeHtml(String(text || "").trim() || "Add note text") + "</span>";
  section.appendChild(note);
  wordAfterChange();
  wordFlash((noteKind === "footnote" ? "Footnote" : "Endnote") + " " + count + " inserted");
}

function wordCitationDialog() {
  wordDialog({
    title: "Add citation source",
    confirmText: "Insert citation",
    bodyHtml: `
      <div class="word-dialog-grid">
        <div class="word-dialog-field"><label>Author</label><input id="wordCitationAuthor" type="text" placeholder="Mizuki, A." /></div>
        <div class="word-dialog-field"><label>Year</label><input id="wordCitationYear" type="text" placeholder="2026" /></div>
      </div>
      <div class="word-dialog-field"><label>Title</label><input id="wordCitationTitle" type="text" placeholder="Book or article title" /></div>
      <div class="word-dialog-field"><label>URL (optional)</label><input id="wordCitationUrl" type="url" placeholder="https://…" /></div>
    `,
    onConfirm: () => {
      const source = {
        author: ($("wordCitationAuthor").value || "").trim() || "Unknown author",
        year: ($("wordCitationYear").value || "").trim() || "n.d.",
        title: ($("wordCitationTitle").value || "").trim() || "Untitled source",
        url: ($("wordCitationUrl").value || "").trim(),
      };
      wordAddCitation(source);
    },
  });
}

function wordAddCitation(source) {
  const doc = wordState.doc;
  if (!doc || !source) return;
  if (!Array.isArray(doc.citations)) doc.citations = [];
  doc.citations.push(source);
  const label = source.author.split(",")[0].trim() + ", " + source.year;
  wordInsertText("(" + label + ")");
  wordUpdateBibliography();
  wordAfterChange();
  wordFlash("Citation inserted");
}

function wordUpdateBibliography() {
  const doc = wordDocEl();
  if (!doc) return;
  const sources = (wordState.doc && wordState.doc.citations) || [];
  let block = doc.querySelector(".word-bibliography");
  if (!sources.length) {
    if (block) block.remove();
    return;
  }
  if (!block) {
    block = document.createElement("div");
    block.className = "word-bibliography";
    doc.appendChild(block);
  }
  block.innerHTML = '<h3>References</h3>' + sources.map((source) => {
    const author = escapeHtml(source.author || "Unknown author");
    const year = escapeHtml(source.year || "n.d.");
    const title = escapeHtml(source.title || "Untitled source");
    const url = source.url && /^https?:/i.test(source.url) ? ' <a href="' + escapeHtml(source.url) + '">' + escapeHtml(source.url) + "</a>" : "";
    return '<p>' + author + " (" + year + "). <em>" + title + "</em>." + url + "</p>";
  }).join("");
}

function wordInsertBibliography() {
  if (!(wordState.doc && wordState.doc.citations && wordState.doc.citations.length)) {
    wordFlash("Add a citation source first");
    return;
  }
  wordUpdateBibliography();
  wordAfterChange();
  wordFlash("Bibliography inserted");
}

function wordClearCitations() {
  if (!wordState.doc) return;
  wordState.doc.citations = [];
  const block = wordDocEl().querySelector(".word-bibliography");
  if (block) block.remove();
  wordAfterChange();
  wordFlash("Citation sources cleared");
}

// ---------- Comments ----------
function wordAddCommentDialog() {
  wordDialog({
    title: "Add comment",
    confirmText: "Comment",
    bodyHtml: '<div class="word-dialog-field"><label>Comment</label><input id="wordDialogInput" type="text" placeholder="Leave a note…" /></div><p>Select text first to anchor the comment to it.</p>',
    onConfirm: (text) => wordAddComment(text),
  });
}

function wordAddComment(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  wordRestoreSelection();
  const selection = window.getSelection();
  if (selection && selection.rangeCount && !selection.isCollapsed && wordSelectionInDoc()) {
    const range = selection.getRangeAt(0);
    const span = document.createElement("span");
    span.className = "word-comment";
    span.dataset.comment = clean;
    span.title = clean;
    try {
      range.surroundContents(span);
    } catch (e) {
      span.appendChild(range.extractContents());
      range.insertNode(span);
    }
    wordAfterChange();
  } else {
    wordInsertHtml('<span class="word-comment word-comment-marker" data-comment="' + escapeHtml(clean) + '" title="' + escapeHtml(clean) + '" contenteditable="false">💬</span>');
  }
  wordFlash("Comment added");
}

function wordShowComments() {
  const comments = [...wordDocEl().querySelectorAll(".word-comment")];
  if (!comments.length) {
    wordDialog({
      title: "Comments",
      hideCancel: true,
      confirmText: "Close",
      bodyHtml: '<p>No comments in this document yet. Select text and choose <strong>New Comment</strong> to add one.</p>',
    });
    return;
  }
  wordDialog({
    title: "Comments",
    hideCancel: true,
    confirmText: "Close",
    bodyHtml: '<div class="word-comment-list">' + comments.map((comment, index) => {
      const snippet = (comment.textContent || "").trim().slice(0, 90) || "Comment marker";
      return '<div class="word-comment-row"><span class="word-comment-index">' + (index + 1) + '</span><div><p class="word-comment-quote">' + escapeHtml(snippet) + '</p><p>' + escapeHtml(comment.dataset.comment || comment.title || "") + '</p></div></div>';
    }).join("") + "</div>",
  });
}

function wordDeleteSelectedComment() {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) {
    wordFlash("Select a highlighted comment first");
    return;
  }
  const commentOf = (start) => {
    let node = start;
    if (node && node.nodeType === 3) node = node.parentElement;
    return node && node.closest ? node.closest(".word-comment") : null;
  };
  let comment = commentOf(selection.anchorNode);
  if (!comment && wordState.savedRange) comment = commentOf(wordState.savedRange.startContainer);
  if (!comment) {
    wordFlash("Select a highlighted comment first");
    return;
  }
  comment.replaceWith(...comment.childNodes);
  wordAfterChange();
  wordFlash("Comment removed");
}

function wordDeleteAllComments() {
  const comments = [...wordDocEl().querySelectorAll(".word-comment")];
  if (!comments.length) {
    wordFlash("There are no comments to delete");
    return;
  }
  wordDialog({
    title: "Delete all comments?",
    confirmText: "Delete comments",
    danger: true,
    bodyHtml: '<p>' + comments.length + ' comment' + (comments.length === 1 ? "" : "s") + ' will be removed. The text they are attached to stays.</p>',
    onConfirm: () => {
      comments.forEach((comment) => comment.replaceWith(...comment.childNodes));
      wordAfterChange();
      wordFlash("Comments deleted");
    },
  });
}

function wordToggleMarkupView() {
  const page = $("wordPage");
  const visible = page.classList.toggle("markup-hidden");
  wordSyncToolStates();
  wordFlash(visible ? "Comment markup hidden" : "Comment markup shown");
}

// ---------- Track changes ----------
function wordSetSuggesting(on) {
  wordState.prefs.suggesting = !!on;
  wordSavePrefs();
  $("wordPage").classList.toggle("is-suggesting", !!on);
  wordSyncToolStates();
  wordFlash(on ? "Suggesting mode — edits are marked" : "Editing mode");
}

function wordUnwrap(element) {
  if (!element || !element.parentNode) return;
  const parent = element.parentNode;
  while (element.firstChild) parent.insertBefore(element.firstChild, element);
  element.remove();
}

function wordAcceptAllChanges() {
  const doc = wordDocEl();
  doc.querySelectorAll(".word-insertion").forEach(wordUnwrap);
  doc.querySelectorAll(".word-deletion").forEach((element) => element.remove());
  wordAfterChange();
  wordFlash("All suggestions accepted");
}

function wordRejectAllChanges() {
  const doc = wordDocEl();
  doc.querySelectorAll(".word-insertion").forEach((element) => element.remove());
  doc.querySelectorAll(".word-deletion").forEach(wordUnwrap);
  wordAfterChange();
  wordFlash("All suggestions rejected");
}

// ---------- Vim panel ----------
function wordToggleVimPanel(show) {
  const panel = $("wordVimPanel");
  if (!panel) return;
  const open = typeof show === "boolean" ? show : panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !open);
  if (open) {
    wordClosePops();
    $("wordPalette").classList.add("hidden");
  }
}

function wordToggleVim() {
  wordState.prefs.vim = !wordState.prefs.vim;
  // Remember that this was a deliberate choice, so the mobile/desktop default
  // never overrides it again.
  wordState.prefs.vimExplicit = true;
  wordSavePrefs();
  wordUpdateVimUi();
  if (wordState.prefs.vim) {
    wordSetMode("normal");
    wordFocusDoc();
    wordFlash("Vim motions on — press i to write");
  } else {
    wordSetMode("insert");
    wordFocusDoc();
    wordFlash("Vim motions off — the page now behaves like a normal text box");
  }
}

// ---------- Proofing, accessibility and translation ----------
const WORD_MISSPELLINGS = {
  teh: "the", adn: "and", recieve: "receive", seperate: "separate",
  definately: "definitely", occured: "occurred", untill: "until",
  wierd: "weird", alot: "a lot", cant: "can't", wont: "won't",
  dont: "don't", im: "I'm", ive: "I've", thats: "that's",
  youre: "you're", theyre: "they're", couldnt: "couldn't",
};

function wordProofText(text) {
  return String(text || "")
    .replace(/ {2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\b([\p{L}]+)(\s+)\1\b/giu, "$1")
    .replace(/\b(teh|adn|recieve|seperate|definately|occured|untill|wierd|alot|cant|wont|dont|im|ive|thats|youre|theyre|couldnt)\b/gi, (match) => {
      const replacement = WORD_MISSPELLINGS[match.toLowerCase()];
      if (!replacement) return match;
      return match[0] === match[0].toUpperCase() ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
    })
    .replace(/([.!?]\s+)([a-z])/g, (match, punctuation, letter) => punctuation + letter.toUpperCase());
}

function wordCollectProofIssues() {
  const issues = [];
  wordBlocks().forEach((block, index) => {
    if (block.querySelector("pre, code")) return;
    const text = block.textContent || "";
    if (!text.trim()) return;
    const snippet = text.trim().slice(0, 70);
    if (/ {2,}/.test(text)) issues.push({ index, message: "Extra space", snippet });
    if (/\s+[,.;:!?]/.test(text)) issues.push({ index, message: "Space before punctuation", snippet });
    if (/\b([\p{L}]+)\s+\1\b/iu.test(text)) issues.push({ index, message: "Repeated word", snippet });
    if (/[.!?]\s+[a-z]/.test(text)) issues.push({ index, message: "Sentence not capitalized", snippet });
    const misspelled = text.match(/\b(teh|adn|recieve|seperate|definately|occured|untill|wierd|alot|cant|wont|dont|im|ive|thats|youre|theyre|couldnt)\b/i);
    if (misspelled) issues.push({ index, message: "Possible spelling: “" + misspelled[0] + "”", snippet });
  });
  return issues;
}

function wordFixProofing() {
  const walker = document.createTreeWalker(wordDocEl(), NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest("pre, code, .word-page-break, .word-bibliography")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);
  nodes.forEach((textNode) => {
    const next = wordProofText(textNode.nodeValue);
    if (next !== textNode.nodeValue) textNode.nodeValue = next;
  });
  wordAfterChange();
  wordFlash("Safe spelling and spacing fixes applied");
}

function wordShowProofing() {
  const issues = wordCollectProofIssues();
  if (!issues.length) {
    wordDialog({
      title: "Spelling & grammar",
      hideCancel: true,
      confirmText: "Close",
      bodyHtml: '<p>No spelling or grammar issues found in this document.</p>',
    });
    return;
  }
  wordDialog({
    title: "Spelling & grammar",
    confirmText: "Fix all",
    bodyHtml: '<p>' + issues.length + ' possible issue' + (issues.length === 1 ? "" : "s") + ' found.</p><div class="word-proof-list">' +
      issues.slice(0, 10).map((issue) => '<div class="word-proof-row"><strong>' + escapeHtml(issue.message) + '</strong><span>' + escapeHtml(issue.snippet) + '</span></div>').join("") +
      (issues.length > 10 ? '<p class="word-proof-more">and ' + (issues.length - 10) + ' more…</p>' : "") +
      '</div><p>“Fix all” repairs spacing, repeated words, capitalization and common typos. It does not change your wording.</p>',
    onConfirm: wordFixProofing,
  });
}

function wordShowEditorInsights() {
  const text = (wordDocEl().innerText || "").trim();
  const words = text ? text.split(/\s+/).length : 0;
  const sentences = text ? text.split(/[.!?]+(?=\s|$)/).filter((sentence) => sentence.trim()).length : 0;
  const average = sentences ? Math.round(words / sentences) : 0;
  const longSentences = text ? text.split(/[.!?]+(?=\s|$)/).filter((sentence) => sentence.trim().split(/\s+/).length > 24).length : 0;
  const passive = (text.match(/\b(am|is|are|was|were|be|been|being)\s+\w+(ed|en)\b/gi) || []).length;
  const adverbs = (text.match(/\b\w+ly\b/gi) || []).length;
  const issues = wordCollectProofIssues().length;
  wordDialog({
    title: "Writing insights",
    hideCancel: true,
    confirmText: "Close",
    bodyHtml: `
      <div class="word-dialog-stats">
        <div class="word-dialog-stat"><b>${words}</b><span>Words</span></div>
        <div class="word-dialog-stat"><b>${sentences}</b><span>Sentences</span></div>
        <div class="word-dialog-stat"><b>${average}</b><span>Avg words</span></div>
        <div class="word-dialog-stat"><b>${longSentences}</b><span>Long sentences</span></div>
        <div class="word-dialog-stat"><b>${passive}</b><span>Passive hints</span></div>
        <div class="word-dialog-stat"><b>${adverbs}</b><span>Adverbs</span></div>
      </div>
      <p>${issues ? issues + " spelling or spacing issue" + (issues === 1 ? "" : "s") + " can be fixed from Spelling & Grammar." : "No spelling or spacing issues found."}</p>
      <p>Insights are calculated locally from the current draft.</p>
    `,
  });
}

function wordShowAccessibility() {
  const issues = [];
  const doc = wordDocEl();
  doc.querySelectorAll("img").forEach((image, index) => {
    if (!(image.getAttribute("alt") || "").trim()) issues.push("Image " + (index + 1) + " has no alt text");
  });
  doc.querySelectorAll("a").forEach((link) => {
    const label = (link.textContent || "").trim().toLowerCase();
    if (!label) issues.push("A link has no text");
    else if (["click here", "here", "link", "read more"].includes(label)) issues.push("Link text “" + label + "” is not descriptive");
  });
  if (!doc.querySelector("h1, h2, h3") && doc.textContent.trim()) issues.push("The document has no headings, so it has no outline");
  doc.querySelectorAll("table").forEach((table, index) => {
    if (!table.querySelector("th")) issues.push("Table " + (index + 1) + " has no header row");
  });
  wordDialog({
    title: "Accessibility check",
    hideCancel: true,
    confirmText: "Close",
    bodyHtml: issues.length
      ? '<p>' + issues.length + ' item' + (issues.length === 1 ? "" : "s") + ' to review:</p><div class="word-proof-list">' + issues.map((issue) => '<div class="word-proof-row"><strong>' + escapeHtml(issue) + '</strong></div>').join("") + '</div>'
      : '<p>No automated accessibility issues found. Images have alt text, links have labels, headings form an outline and tables have headers.</p>',
  });
}

function wordTranslateDialog() {
  wordDialog({
    title: "Translate document",
    confirmText: "Open translation",
    bodyHtml: `
      <div class="word-dialog-field"><label>Translate into</label>
        <select id="wordTranslateLanguage">
          <option value="en">English</option>
          <option value="es">Spanish</option>
          <option value="fr">French</option>
          <option value="de">German</option>
          <option value="pt">Portuguese</option>
          <option value="ja">Japanese</option>
          <option value="ko">Korean</option>
          <option value="zh-CN">Chinese (Simplified)</option>
          <option value="ar">Arabic</option>
          <option value="hi">Hindi</option>
          <option value="ru">Russian</option>
        </select>
      </div>
      <p>The document text opens in Google Translate in a new tab. Nothing is uploaded from this editor.</p>
    `,
    onConfirm: () => {
      const select = $("wordTranslateLanguage");
      wordOpenTranslation(select ? select.value : "en");
    },
  });
}

function wordOpenTranslation(language) {
  const text = (wordDocEl().innerText || "").trim().slice(0, 5000);
  if (!text) {
    wordFlash("Write something before translating");
    return;
  }
  const url = "https://translate.google.com/?sl=auto&tl=" + encodeURIComponent(language || "en") + "&text=" + encodeURIComponent(text) + "&op=translate";
  const opened = window.open(url, "_blank", "noopener,noreferrer");
  wordFlash(opened ? "Opened in Google Translate" : "Allow pop-ups to open the translation");
}

// ---------- Immersive reader and outline ----------
function wordOpenImmersive() {
  const body = $("wordImmersiveBody");
  if (!body) return;
  body.innerHTML = wordDocEl().innerHTML;
  body.querySelectorAll(".word-page-break").forEach((mark) => mark.remove());
  $("wordImmersiveTitle").textContent = (wordState.doc && wordState.doc.title) || "Untitled document";
  $("wordImmersive").classList.remove("hidden");
  wordCloseToolMenu();
}

function wordStopNarration() {
  if (window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
  const button = $("wordImmersiveRead");
  if (button) button.textContent = "Read aloud";
}

function wordCloseImmersive() {
  wordStopNarration();
  const overlay = $("wordImmersive");
  if (overlay) overlay.classList.add("hidden");
}

function wordToggleReadAloud() {
  const button = $("wordImmersiveRead");
  if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== "function") {
    wordFlash("Read aloud is not available in this browser");
    return;
  }
  if (window.speechSynthesis.speaking) {
    wordStopNarration();
    return;
  }
  const text = (wordDocEl().innerText || "").trim();
  if (!text) return;
  const utterance = new window.SpeechSynthesisUtterance(text.slice(0, 12000));
  utterance.rate = 0.95;
  utterance.onend = () => { if (button) button.textContent = "Read aloud"; };
  utterance.onerror = () => { if (button) button.textContent = "Read aloud"; };
  if (button) button.textContent = "Stop reading";
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

function wordRenderNavigation() {
  const list = $("wordNavigationList");
  if (!list) return;
  const headings = [...wordDocEl().querySelectorAll("h1, h2, h3")];
  if (!headings.length) {
    list.innerHTML = '<p class="word-navigation-empty">Add a Title or Heading to build an outline.</p>';
    return;
  }
  list.innerHTML = "";
  headings.forEach((heading) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "word-navigation-item level-" + heading.tagName.toLowerCase();
    button.textContent = (heading.textContent || "").trim() || "Untitled heading";
    button.addEventListener("click", () => {
      heading.scrollIntoView({ block: "start", behavior: "smooth" });
      const block = wordBlockOf(heading);
      if (block) wordSelectPoint({ blockIndex: wordBlockIndex(block), offset: 0 });
    });
    list.appendChild(button);
  });
}

function wordToggleNavigation(force) {
  const panel = $("wordNavigation");
  if (!panel) return;
  const open = typeof force === "boolean" ? force : panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !open);
  if (open) wordRenderNavigation();
  wordSyncToolStates();
}

// ---------- Ribbon action dispatcher ----------
function wordRunAction(action, value) {
  switch (action) {
    case "pageBreak":
      wordInsertHtml('<div class="word-page-break" contenteditable="false">Page break</div><p><br></p>');
      wordFlash("Page break inserted");
      break;
    case "table":
      if (/^\d+x\d+$/.test(value || "")) {
        const parts = value.split("x");
        wordInsertTable(parts[0], parts[1]);
      } else {
        wordInsertTableDialog();
      }
      break;
    case "pictureUpload":
      $("wordImageFileInput").click();
      break;
    case "pictureUrl":
      wordInsertImageDialog();
      break;
    case "drawing":
      wordOpenDrawingDialog();
      break;
    case "link":
      wordInsertLinkDialog();
      break;
    case "toc":
      wordInsertTableOfContents();
      break;
    case "tocRefresh":
      wordRefreshTableOfContents();
      break;
    case "bookmark":
      wordInsertBookmarkDialog();
      break;
    case "bookmarkJump":
      wordJumpToBookmark(value);
      break;
    case "video":
      wordInsertVideoDialog();
      break;
    case "comment":
      wordAddCommentDialog();
      break;
    case "headerFooterEdit":
      wordEditHeaderFooterDialog();
      break;
    case "headerFooterRemove":
      wordRemoveHeaderFooter();
      break;
    case "pageNumbers":
      wordPageNumbersDialog();
      break;
    case "pageNumbersSet":
      wordSetPageNumbers(value);
      break;
    case "equation":
      wordEquationDialog();
      break;
    case "symbol":
      wordOpenSymbolPicker(value || "common");
      break;
    case "emoji":
      wordOpenEmojiPicker(value || "people");
      break;
    case "margins":
      wordSetMargins(value);
      break;
    case "orientation":
      wordUpdatePrefs({ orientation: value === "landscape" ? "landscape" : "portrait" }, "Orientation: " + value);
      break;
    case "pageSize":
      if (["letter", "a4", "legal"].includes(value)) wordUpdatePrefs({ pageSize: value }, "Page size: " + value.toUpperCase());
      break;
    case "columns":
      wordUpdatePrefs({ columns: Math.max(1, Math.min(3, parseInt(value, 10) || 1)) }, "Columns: " + value);
      break;
    case "break":
      if (value === "page") {
        wordRunAction("pageBreak");
      } else if (value === "column") {
        wordInsertHtml('<div class="word-column-break" contenteditable="false">Column break</div><p><br></p>');
        wordFlash("Column break inserted");
      } else {
        wordInsertHtml('<hr class="word-section-break"><p><br></p>');
        wordFlash("Section break inserted");
      }
      break;
    case "lineNumbers":
      wordUpdatePrefs({ lineNumbers: value === "continuous" ? "continuous" : "none" }, value === "continuous" ? "Line numbers on" : "Line numbers off");
      break;
    case "pageBorders":
      wordUpdatePrefs({ pageBorders: value || "none" }, "Page border: " + value);
      break;
    case "paper":
      wordSetPaper(value);
      break;
    case "citationAdd":
      wordCitationDialog();
      break;
    case "bibliography":
      wordInsertBibliography();
      break;
    case "citationsClear":
      wordClearCitations();
      break;
    case "footnote":
      wordInsertNoteDialog("footnote");
      break;
    case "endnote":
      wordInsertNoteDialog("endnote");
      break;
    case "editorInsights":
      wordShowEditorInsights();
      break;
    case "spelling":
      wordShowProofing();
      break;
    case "wordCount":
      wordShowStats();
      break;
    case "accessibility":
      wordShowAccessibility();
      break;
    case "translate":
      wordOpenTranslation(value || "en");
      break;
    case "translateDialog":
      wordTranslateDialog();
      break;
    case "commentsShow":
      wordShowComments();
      break;
    case "commentsDeleteSelected":
      wordDeleteSelectedComment();
      break;
    case "commentsDeleteAll":
      wordDeleteAllComments();
      break;
    case "markupView":
      wordToggleMarkupView();
      break;
    case "trackMode":
      wordSetSuggesting(value === "on");
      break;
    case "trackAccept":
      wordAcceptAllChanges();
      break;
    case "trackReject":
      wordRejectAllChanges();
      break;
    case "separatePages":
      wordToggleSeparatePages();
      break;
    case "readingView":
      wordToggleReadingView();
      break;
    case "immersive":
      wordOpenImmersive();
      break;
    case "zoom":
      wordSetZoomTo(value);
      break;
    case "ruler":
      wordToggleRuler();
      break;
    case "navigation":
      wordToggleNavigation();
      break;
    case "darkMode":
      wordToggleDarkMode();
      break;
    case "searchTools":
      wordOpenPalette();
      break;
    default:
      break;
  }
}

// ---------- Runtime wiring ----------
function wordWire() {
  // The Word page carries the same three-icon app rail as the task page.
  const railTasks = $("wordRailTasksBtn");
  const railMail = $("wordRailMailBtn");
  if (railTasks) {
    railTasks.addEventListener("click", () => {
      wordCloseEditor();
      if (typeof switchToView === "function") switchToView("inbox", { label: "Tasks" });
    });
  }
  if (railMail) {
    railMail.addEventListener("click", () => {
      wordCloseEditor();
      if (window.MailApp && typeof window.MailApp.open === "function") window.MailApp.open();
    });
  }

  $("wordMenuBtn").addEventListener("click", () => wordToggleSidebar(true));
  $("wordDrawerBackdrop").addEventListener("click", () => wordToggleSidebar(false));
  $("wordCloseBtn").addEventListener("click", wordCloseEditor);
  $("wordCloseDocBtn").addEventListener("click", wordCloseEditor);
  $("wordStarBtn").addEventListener("click", () => {
    if (!wordState.doc) return;
    wordState.doc.starred = !wordState.doc.starred;
    wordState.doc.updatedAt = Date.now();
    wordPersistDocs();
    wordUpdateDocChrome();
    wordFlash(wordState.doc.starred ? "Document pinned" : "Document unpinned");
  });
  $("wordAvatar").addEventListener("click", () => {
    if (typeof closeWordEditor === "function") wordCloseEditor();
    if (typeof openSettings === "function") openSettings("account");
  });
  $("wordSettingsBtn").addEventListener("click", () => wordSetTab("view"));
  $("wordRibbonToggle").addEventListener("click", wordToggleRibbon);

  const docRowMenu = $("wordDocRowMenu");
  docRowMenu.addEventListener("click", (event) => {
    const button = event.target.closest("[data-doc-action]");
    if (!button) return;
    const doc = wordState.docs.find((entry) => entry.id === docRowMenu.dataset.docId);
    const action = button.dataset.docAction;
    wordCloseDocRowMenu();
    wordRunDocRowAction(action, doc);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") wordCloseDocRowMenu();
  });
  $("wordBackstage").addEventListener("scroll", wordCloseDocRowMenu, true);
  window.addEventListener("resize", wordCloseDocRowMenu);

  document.querySelectorAll("#wordMenuTabs .word-menu-tab").forEach((button) => {
    if (button.dataset.wordMenu === "file") {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        wordToggleFileMenu();
      });
      return;
    }
    button.addEventListener("click", () => wordSetTab(button.dataset.wordMenu));
  });

  // File dropdown
  const fileMenu = $("wordFileMenu");
  if (fileMenu) {
    fileMenu.addEventListener("click", (event) => event.stopPropagation());
    fileMenu.querySelectorAll(".word-file-group > .word-file-item").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const group = button.parentElement;
        const open = !group.classList.contains("is-open");
        fileMenu.querySelectorAll(".word-file-group").forEach((other) => {
          other.classList.remove("is-open");
          const otherButton = other.querySelector(":scope > .word-file-item");
          if (otherButton) otherButton.setAttribute("aria-expanded", "false");
        });
        group.classList.toggle("is-open", open);
        button.setAttribute("aria-expanded", open ? "true" : "false");
      });
    });
    const runFileAction = (id, action) => {
      const button = $(id);
      if (button) button.addEventListener("click", () => {
        wordToggleFileMenu(false);
        action();
      });
    };
    runFileAction("wordFileBlank", () => wordNewDoc());
    runFileAction("wordFileImport", () => $("wordDocxInput").click());
    runFileAction("wordFileImportTop", () => $("wordDocxInput").click());
    runFileAction("wordFileOpen", () => wordSetTab("file"));
    runFileAction("wordFileCopy", wordDuplicateDoc);
    runFileAction("wordFileShareRich", wordCopyRichText);
    runFileAction("wordFileShareText", wordCopyPlainText);
    runFileAction("wordFileDownloadDocx", () => wordExport("docx"));
    runFileAction("wordFileDownloadHtml", () => wordExport("html"));
    runFileAction("wordFileDownloadMd", () => wordExport("md"));
    runFileAction("wordFileDownloadTxt", () => wordExport("txt"));
    runFileAction("wordFileFolderChoose", wordChooseAutoSaveFolder);
    runFileAction("wordFileFolderReconnect", wordReconnectAutoSaveFolder);
    runFileAction("wordFileFolderSave", () => wordAutoSaveToFolder(true, true));
    runFileAction("wordFileFolderOff", wordTurnOffAutoSaveFolder);
    runFileAction("wordFileRename", () => {
      $("wordDocTitle").focus();
      $("wordDocTitle").select();
      wordFlash("Rename the document in the title bar");
    });
    runFileAction("wordFileDelete", () => {
      if (wordState.doc) wordDeleteDoc(wordState.doc.id);
    });
    runFileAction("wordFileDetails", wordShowStats);
    runFileAction("wordFilePageSetup", () => wordSetTab("layout"));
    runFileAction("wordFilePrint", wordPrint);
  }

  // Formatting toolbar
  document.querySelectorAll("[data-word-cmd]").forEach((button) => {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => wordExec(button.dataset.wordCmd));
  });
  document.querySelectorAll("[data-word-align]").forEach((button) => {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => wordExec(button.dataset.wordAlign));
  });
  document.querySelectorAll("[data-word-width]").forEach((button) => {
    button.addEventListener("click", () => {
      wordState.prefs.width = button.dataset.wordWidth;
      wordSavePrefs();
      wordApplyPrefs();
      wordFlash("Page width: " + button.dataset.wordWidth);
    });
  });

  $("wordUndoBtn").addEventListener("click", () => wordExec("undo"));
  $("wordRedoBtn").addEventListener("click", () => wordExec("redo"));
  $("wordPasteBtn").addEventListener("click", wordPasteFromClipboard);
  $("wordClearFormatBtn").addEventListener("click", wordClearFormat);
  $("wordFindBtn").addEventListener("click", wordOpenFind);
  $("wordFindChip").addEventListener("click", wordOpenFind);

  // Phone chrome: back out of the editor and the quick-format bar. The rail is
  // hidden inside Word on a phone, so this button is the way back to the app.
  const wordBackBtn = $("wordBackBtn");
  if (wordBackBtn) {
    wordBackBtn.addEventListener("click", () => {
      if (typeof window.closeWordEditor === "function") window.closeWordEditor();
    });
  }
  const mobileInsert = $("wordMobileInsertBtn");
  if (mobileInsert) {
    mobileInsert.addEventListener("click", () => wordMobileToggleTools("insert"));
  }
  const mobileMore = $("wordMobileMoreBtn");
  if (mobileMore) {
    mobileMore.addEventListener("click", () => wordMobileToggleTools("home"));
  }
  const mobileColor = $("wordMobileColorBtn");
  if (mobileColor) {
    mobileColor.addEventListener("mousedown", (event) => event.preventDefault());
    mobileColor.addEventListener("click", (event) => {
      event.stopPropagation();
      wordTogglePop("wordColorPop", mobileColor);
    });
  }
  // A command picked from the ribbon closes the phone drawer again.
  document.querySelectorAll(".word-ribbon [data-word-cmd], .word-ribbon [data-word-align]").forEach((button) => {
    button.addEventListener("click", () => {
      const page = $("wordPage");
      if (page && window.innerWidth <= 780) page.classList.remove("mobile-tools-open");
    });
  });

  $("wordFontFamily").addEventListener("change", (event) => wordApplyFontFamily(event.target.value));
  $("wordFontSize").addEventListener("change", (event) => wordApplyFontSize(event.target.value));
  $("wordGrowFontBtn").addEventListener("click", () => {
    const select = $("wordFontSize");
    const next = Math.min(select.options.length - 1, select.selectedIndex + 1);
    select.selectedIndex = next;
    wordApplyFontSize(select.value);
  });
  $("wordShrinkFontBtn").addEventListener("click", () => {
    const select = $("wordFontSize");
    const next = Math.max(0, select.selectedIndex - 1);
    select.selectedIndex = next;
    wordApplyFontSize(select.value);
  });
  $("wordLineHeight").addEventListener("change", (event) => wordApplyLineHeight(event.target.value));
  $("wordBlockStyle").addEventListener("change", (event) => wordApplyBlockStyle(event.target.value));
  $("wordTextColorBtn").addEventListener("click", (event) => {
    event.stopPropagation();
    wordTogglePop("wordColorPop", $("wordTextColorBtn"));
  });
  $("wordHighlightBtn").addEventListener("click", (event) => {
    event.stopPropagation();
    wordTogglePop("wordColorPop", $("wordHighlightBtn"));
  });
  $("wordColorPop").addEventListener("click", (event) => event.stopPropagation());

  // Ribbon menus and tool actions
  document.querySelectorAll("#wordRibbon [data-word-menu]").forEach((button) => {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      wordToggleToolMenu(button.dataset.wordMenu, button);
    });
  });
  document.querySelectorAll("#wordRibbon [data-word-action]").forEach((button) => {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      wordRunAction(button.dataset.wordAction);
    });
  });
  $("wordToolMenu").addEventListener("click", (event) => event.stopPropagation());

  // Layout number fields
  const bindLayoutNumber = (id, apply) => {
    const input = $(id);
    if (!input) return;
    input.addEventListener("keydown", (event) => event.stopPropagation());
    input.addEventListener("change", () => apply(parseFloat(input.value) || 0));
  };
  bindLayoutNumber("wordIndentLeft", (value) => wordApplyIndent("left", value));
  bindLayoutNumber("wordIndentRight", (value) => wordApplyIndent("right", value));
  bindLayoutNumber("wordSpacingBefore", (value) => wordApplySpacing("before", value));
  bindLayoutNumber("wordSpacingAfter", (value) => wordApplySpacing("after", value));

  $("wordFocusExit").addEventListener("click", wordToggleFocusMode);
  $("wordReadingExit").addEventListener("click", () => wordToggleReadingView(false));
  $("wordNavigationClose").addEventListener("click", () => wordToggleNavigation(false));
  $("wordImmersiveClose").addEventListener("click", wordCloseImmersive);
  $("wordImmersiveRead").addEventListener("click", wordToggleReadAloud);
  $("wordImmersive").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      wordCloseImmersive();
    }
  });
  $("wordVimToggle").addEventListener("click", wordToggleVim);
  $("wordVimChip").addEventListener("click", () => wordToggleVimPanel(true));
  $("wordVimHelpBtn").addEventListener("click", () => wordToggleVimPanel());
  $("wordVimHelpBtn2").addEventListener("click", () => wordToggleVimPanel(true));
  $("wordVimHelpBtn3").addEventListener("click", () => wordToggleVimPanel(true));
  $("wordVimPanelClose").addEventListener("click", () => wordToggleVimPanel(false));
  $("wordShortcutsBtn").addEventListener("click", wordShowShortcuts);
  $("wordAboutBtn").addEventListener("click", wordShowAbout);

  // Logo: the same all-documents page the File tab opens
  $("wordLogoBtn").addEventListener("click", () => wordSetTab("file"));

  // Home: the actions the File tab used to front
  $("wordHomeNewBtn").addEventListener("click", () => wordNewDoc());
  $("wordHomeOpenBtn").addEventListener("click", () => wordSetTab("file"));
  $("wordHomeExportDocx").addEventListener("click", () => wordExport("docx"));
  $("wordHomeExportHtml").addEventListener("click", () => wordExport("html"));
  $("wordHomeExportMd").addEventListener("click", () => wordExport("md"));
  $("wordHomeExportTxt").addEventListener("click", () => wordExport("txt"));

  // File backstage
  $("wordNewDocBtn").addEventListener("click", () => wordNewDoc());
  $("wordImportDocxBtn").addEventListener("click", () => $("wordDocxInput").click());
  $("wordExportDocxBtn").addEventListener("click", () => wordExport("docx"));
  $("wordExportHtmlBtn").addEventListener("click", () => wordExport("html"));
  $("wordExportMdBtn").addEventListener("click", () => wordExport("md"));
  $("wordExportTxtBtn").addEventListener("click", () => wordExport("txt"));
  $("wordPrintBtn").addEventListener("click", wordPrint);
  $("wordDeleteDocBtn").addEventListener("click", () => {
    if (wordState.doc) wordDeleteDoc(wordState.doc.id);
  });

  // Share
  $("wordShareBtn").addEventListener("click", (event) => {
    event.stopPropagation();
    wordTogglePop("wordSharePop", $("wordShareBtn"));
  });
  $("wordSharePop").addEventListener("click", (event) => event.stopPropagation());
  document.querySelectorAll("[data-word-share]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.wordShare;
      wordClosePops();
      if (action === "text") {
        navigator.clipboard.writeText(wordBlocks().map((block) => block.textContent).join("\n\n"))
          .then(() => wordFlash("Copied the text"))
          .catch(() => wordFlash("Clipboard unavailable"));
      } else if (action === "html") {
        wordCopyRichText();
      } else if (action === "html-file") {
        wordExport("html");
      } else if (action === "print") {
        wordPrint();
      }
    });
  });

  // Find bar
  $("wordFindInput").addEventListener("input", () => wordUpdateFind(true));
  $("wordFindInput").addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      wordFindStep(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      wordCloseFind();
    }
  });
  $("wordFindPrev").addEventListener("click", () => wordFindStep(-1));
  $("wordFindNext").addEventListener("click", () => wordFindStep(1));
  $("wordFindClose").addEventListener("click", wordCloseFind);

  // Palette
  $("wordPaletteInput").addEventListener("input", (event) => {
    wordState.paletteIndex = 0;
    wordRenderPalette(event.target.value);
  });
  $("wordPaletteInput").addEventListener("focus", () => {
    $("wordPalette").classList.remove("hidden");
    wordRenderPalette($("wordPaletteInput").value);
  });
  $("wordPaletteInput").addEventListener("keydown", wordPaletteKeydown);

  // Document title / content
  $("wordDocTitle").addEventListener("input", () => {
    if (!wordState.doc) return;
    wordState.doc.title = ($("wordDocTitle").value || "").trim() || "Untitled document";
    wordUpdateDocChrome();
    wordScheduleSave();
    if (wordState.tab === "file") wordRenderDocList();
  });
  $("wordDocTitle").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("wordDocTitle").blur();
      wordFocusDoc();
    } else if (event.key === "Escape") {
      event.preventDefault();
      $("wordDocTitle").blur();
      wordFocusDoc();
    }
  });

  wordDocEl().addEventListener("input", (event) => {
    if (wordState.prefs && wordState.prefs.suggesting && event.inputType === "insertText" && event.data) {
      wordTrackInsertion(event.data.length);
    }
    wordUpdateCounts();
    wordScheduleSave();
    wordScheduleVimCursor();
    wordUpdateLayoutInputs();
  });
  wordDocEl().addEventListener("beforeinput", (event) => {
    if (event.inputType && event.inputType.startsWith("delete")) wordTrackDeletion(event);
  });

  // Header and footer edit in place, but save with the document.
  ["wordHeader", "wordFooter"].forEach((id) => {
    const element = $(id);
    if (!element) return;
    const sync = () => {
      if (!wordState.doc) return;
      if (id === "wordHeader") {
        wordState.doc.header = wordHeaderHtml();
        wordState.doc.headerOn = !element.classList.contains("hidden");
      } else {
        wordState.doc.footer = wordFooterHtml();
        wordState.doc.footerOn = !element.classList.contains("hidden");
      }
      wordScheduleSave();
    };
    element.addEventListener("input", sync);
    element.addEventListener("blur", () => { sync(); wordSave(); });
    element.addEventListener("paste", () => window.setTimeout(() => { sync(); wordAfterChange(); }, 0));
  });

  wordDocEl().addEventListener("click", (event) => {
    const ref = event.target.closest ? event.target.closest(".word-note-ref") : null;
    if (!ref) return;
    const note = document.getElementById(ref.dataset.noteId || "");
    if (!note) return;
    note.scrollIntoView({ block: "center", behavior: "smooth" });
    wordFlash("Note " + (ref.textContent || ""));
  });
  wordDocEl().addEventListener("blur", () => {
    if (!wordState.open) return;
    wordSave();
  });
  wordDocEl().addEventListener("keydown", wordDocKeydown);
  // Keep the Vim block cursor glued to the text while the page scrolls or the
  // window changes size.
  $("wordCanvas").addEventListener("scroll", wordScheduleVimCursor, { passive: true });
  window.addEventListener("resize", wordScheduleVimCursor);
  window.addEventListener("resize", () => {
    const menu = $("wordFileMenu");
    if (menu && !menu.classList.contains("hidden")) wordPositionFileMenu();
    wordPositionToolMenu();
  });
  if (typeof ResizeObserver === "function") {
    const cursorObserver = new ResizeObserver(() => wordScheduleVimCursor());
    cursorObserver.observe(wordDocEl());
    cursorObserver.observe($("wordCanvas"));
  }
  wordDocEl().addEventListener("paste", (event) => {
    const html = event.clipboardData ? event.clipboardData.getData("text/html") : "";
    if (html && /<script|<iframe|on\w+=/i.test(html)) {
      event.preventDefault();
      wordInsertHtml(wordSanitizeHtml(html));
    }
    window.setTimeout(() => wordAfterChange(), 0);
  });

  wordDocEl().addEventListener("mouseup", () => {
    if (!wordState.prefs || !wordState.prefs.vim || wordState.readOnly) return;
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.isCollapsed) {
      // Clicking inside a paragraph while typing must not drop out of insert
      // mode; only the other modes need to settle back to normal.
      if (wordState.mode !== "insert") wordSetMode("normal");
      const point = wordCaretPoint();
      if (point) wordState.vimCaret = point;
      wordUpdateCursorPos();
      return;
    }
    const range = selection.getRangeAt(0);
    const anchorBlock = wordBlockOf(range.startContainer);
    const focusBlock = wordBlockOf(range.endContainer);
    if (!anchorBlock || !focusBlock) return;
    const anchor = {
      blockIndex: wordBlockIndex(anchorBlock),
      offset: wordOffsetAtPoint(anchorBlock, range.startContainer, range.startOffset),
    };
    const focus = {
      blockIndex: wordBlockIndex(focusBlock),
      offset: wordOffsetAtPoint(focusBlock, range.endContainer, range.endOffset),
    };
    wordState.visualAnchor = anchor;
    wordState.vimCaret = focus;
    wordSetMode("visual");
  });

  document.addEventListener("selectionchange", () => {
    if (!wordState.open) return;
    if (!wordSelectionInDoc()) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount) {
      try {
        wordState.savedRange = selection.getRangeAt(0).cloneRange();
      } catch (e) {}
    }
    if (selection && selection.rangeCount && selection.isCollapsed) {
      const point = wordCaretPoint();
      if (point) wordState.vimCaret = point;
    }
    wordUpdateCursorPos();
    wordUpdateToolbarState();
    wordUpdateLayoutInputs();
  });

  // Command line
  $("wordCmdlineInput").addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      wordRunCommand($("wordCmdlineInput").value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      wordCloseCmdline();
      wordFocusDoc();
    }
  });
  $("wordCmdline").addEventListener("click", () => $("wordCmdlineInput").focus());

  // Page-level Escape for inputs and open sheets
  $("wordPage").addEventListener("keydown", (event) => {
    if (!wordState.open) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      wordSetTab("file");
      return;
    }
    if (event.altKey && event.key.toLowerCase() === "q") {
      event.preventDefault();
      wordOpenPalette();
      return;
    }
    if (event.key === "Escape" && !wordDocEl().contains(event.target)) {
      if (!wordHandleEscape() && event.target === $("wordPaletteInput")) {
        $("wordPalette").classList.add("hidden");
        wordFocusDoc();
      }
    }
  });

  // Vim motions must keep working when focus drifts to the page chrome (a
  // ribbon button, the menubar, or the body after clicking the paper).
  document.addEventListener("keydown", (event) => {
    if (!wordState.open || event.defaultPrevented) return;
    const menu = $("wordFileMenu");
    if (menu && !menu.classList.contains("hidden")) {
      if (event.key === "Escape") {
        event.preventDefault();
        wordCloseFileMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      if (event.target && event.target.closest && event.target.closest("#wordPage")) return;
      event.preventDefault();
      wordHandleEscape();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      wordSetTab("file");
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!wordState.prefs || !wordState.prefs.vim || wordState.readOnly) return;
    if (wordState.mode === "insert") return;
    if (event.key.length !== 1 || event.key === " ") return;
    const target = event.target;
    if (target && target.closest && target.closest("input, textarea, select, [contenteditable='true'], .word-dialog, #wordPalette, #wordFindBar, #wordCmdline, #wordFileMenu")) return;
    wordFocusDoc();
    wordDocKeydown(event);
  });

  // Click-away for popovers and the palette
  document.addEventListener("click", (event) => {
    if (!wordState.open) return;
    if (!event.target.closest(".word-pop-wrap") && !event.target.closest("#wordColorPop") &&
        event.target.id !== "wordTextColorBtn" && event.target.id !== "wordHighlightBtn") {
      wordClosePops();
    }
    if (!event.target.closest(".word-commandbar") && !event.target.closest("#wordPalette")) {
      $("wordPalette").classList.add("hidden");
    }
    if (!event.target.closest("#wordFileMenu") && !event.target.closest('#wordMenuTabs [data-word-menu="file"]')) {
      wordCloseFileMenu();
    }
    if (!event.target.closest("#wordToolMenu") && !event.target.closest("#wordRibbon [data-word-menu]")) {
      wordCloseToolMenu();
    }
    if (!event.target.closest("#wordDocRowMenu")) wordCloseDocRowMenu();
    if (event.target.closest(".sidebar")) {
      wordToggleSidebar(false);
      // The drawer is the task app: picking anything in it (Quick Add, Search,
      // a project, Settings) means leaving the page so the action is visible.
      // Clicking the Word row itself keeps the editor open.
      wordCloseEditor();
    }
  });

  // Dialogs
  $("wordDialogBody").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      wordDialogSubmit();
    }
  });
  $("wordDialogOk").addEventListener("click", wordDialogSubmit);
  $("wordDialogCancel").addEventListener("click", wordDialogClose);
  $("wordDialogClose").addEventListener("click", wordDialogClose);
  $("wordDialog").addEventListener("click", (event) => {
    if (event.target === $("wordDialog")) wordDialogClose();
  });
  $("wordDialog").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      wordDialogClose();
    }
  });

  // Imports and images
  $("wordDocxInput").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (file) wordImportDocx(file);
  });
  $("wordImageFileInput").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      wordFlash("That file is not an image");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      wordInsertHtml('<img src="' + reader.result + '" alt="">');
      wordDialogClose();
      wordFlash("Image inserted");
    };
    reader.onerror = () => wordFlash("Could not read that image");
    reader.readAsDataURL(file);
  });

  // Drop a .docx anywhere on the editor.
  ["dragenter", "dragover"].forEach((type) => {
    $("wordPage").addEventListener(type, (event) => {
      if (!wordState.open || !event.dataTransfer) return;
      const hasFiles = Array.from(event.dataTransfer.types || []).includes("Files");
      if (!hasFiles) return;
      event.preventDefault();
      $("wordPage").classList.add("drag-over");
    });
  });
  $("wordPage").addEventListener("dragleave", (event) => {
    if (event.target !== $("wordPage")) return;
    $("wordPage").classList.remove("drag-over");
  });
  $("wordPage").addEventListener("drop", (event) => {
    $("wordPage").classList.remove("drag-over");
    if (!wordState.open || !event.dataTransfer) return;
    // Stop the browser from navigating away for other file types.
    event.preventDefault();
    const file = [...event.dataTransfer.files].find((entry) => /\.docx$/i.test(entry.name));
    if (!file) {
      wordFlash("Only .docx files can be imported");
      return;
    }
    wordImportDocx(file);
  });

  // Persist the draft when the tab is hidden or closed.
  window.addEventListener("beforeunload", () => {
    if (wordState.open) wordSave();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && wordState.open) {
      wordSave();
      if (wordState.prefs && wordState.prefs.autoSaveFolder) {
        clearTimeout(wordState.folderTimer);
        wordState.folderTimer = null;
        wordAutoSaveToFolder(true, false);
      }
    }
  });
}

wordWire();
wordUpdateFolderUi();

// The phone layout hides the app rail inside Word, so the system back gesture
// has to unwind the editor itself: drawer first, then the tool drawer, then out.
(function wordWireAndroidBack() {
  const previous = window.handleAndroidBack;
  window.handleAndroidBack = function () {
    if (wordState.open) {
      const page = $("wordPage");
      if ($("app").classList.contains("word-sidebar-open")) {
        wordToggleSidebar(false);
        return true;
      }
      if (page && page.classList.contains("mobile-tools-open")) {
        page.classList.remove("mobile-tools-open");
        wordClosePops();
        return true;
      }
      if (typeof window.closeWordEditor === "function") {
        window.closeWordEditor();
        return true;
      }
    }
    return typeof previous === "function" ? previous() : false;
  };
})();

window.WordEditor = {
  open: wordOpenEditor,
  close: wordCloseEditor,
  isOpen: () => wordState.open,
  toggleVim: wordToggleVim,
  newDoc: wordNewDoc,
  importDocx: (file) => wordImportDocx(file),
  openFile: (file) => wordOpenAttachment(file),
  openNote: (title, html) => wordOpenNote(title, html),
  exportDocx: () => wordExport("docx"),
  chooseAutoSaveFolder: wordChooseAutoSaveFolder,
};

window.openWordEditor = wordOpenEditor;
window.closeWordEditor = wordCloseEditor;
