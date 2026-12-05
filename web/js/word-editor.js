// ============================================================
// WORD — full-screen document editor
// A Word-shaped page (title bar, menu, ribbon, paper) on the
// Mizuki palette, with Vim motions and local .docx import.
// ============================================================

const WORD_DOCS_KEY = "tasks_word_docs";
const WORD_ACTIVE_KEY = "tasks_word_active_doc";
const WORD_PREFS_KEY = "tasks_word_prefs";
// localStorage is roughly 5 MB per origin. A document above this leaves no
// room for the next one, so imports drop embedded photos instead of failing
// the whole write.
const WORD_MAX_HTML = 1400000;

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
  savedRange: null,
  dialogConfirm: null,
  paletteItems: [],
  paletteIndex: 0,
  lastFocus: null,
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
    createdAt: now,
    updatedAt: now,
    starred: false,
  };
}

// ---------- Preferences ----------
function wordDefaultPrefs() {
  return { paper: "plum", width: "standard", ruler: true, vim: true, spellcheck: true, textColor: "#f7e7ef", highlightColor: "#f7e2a1" };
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
  prefs.vim = prefs.vim !== false;
  prefs.spellcheck = prefs.spellcheck !== false;
  wordState.prefs = prefs;
  return prefs;
}

function wordSavePrefs() {
  try {
    localStorage.setItem(WORD_PREFS_KEY, JSON.stringify(wordState.prefs));
  } catch (e) {}
}

function wordApplyPrefs() {
  const prefs = wordState.prefs || wordDefaultPrefs();
  const page = $("wordPage");
  if (!page) return;
  page.dataset.paper = prefs.paper;
  page.dataset.width = prefs.width;
  page.classList.toggle("no-ruler", !prefs.ruler);
  wordApplyZoom();
  document.querySelectorAll("[data-word-width]").forEach((button) => {
    button.classList.toggle("is-on", button.dataset.wordWidth === prefs.width);
  });
  page.style.setProperty("--word-text-color", prefs.textColor);
  page.style.setProperty("--word-highlight-color", prefs.highlightColor);
  const paperSelect = $("wordPagePaper");
  if (paperSelect) paperSelect.value = prefs.paper;
  const doc = wordDocEl();
  if (doc) doc.spellcheck = !!prefs.spellcheck;
  wordUpdateVimUi();
  wordUpdateColorBars();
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
  if (wordState.doc && wordState.doc.id !== next.id) wordSave();
  wordState.doc = next;
  try {
    localStorage.setItem(WORD_ACTIVE_KEY, next.id);
  } catch (e) {}
  $("wordDocTitle").value = next.title;
  wordDocEl().innerHTML = next.html || "";
  wordNormalizeDoc();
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

function wordDuplicateDoc() {
  if (!wordState.doc) return;
  wordSave();
  const copy = wordBlankDoc((wordState.doc.title || "Untitled document") + " copy");
  copy.html = wordState.doc.html || "";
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
  $("wordDocFoot").textContent = title + " · Todorisu Word";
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

function wordRenderDocList() {
  const list = $("wordDocList");
  if (!list) return;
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
    row.innerHTML = `
      <button class="word-doc-open" type="button">
        <span class="word-doc-row-icon">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
        </span>
        <span class="word-doc-row-text">
          <span class="word-doc-row-title">${escapeHtml(doc.title)}</span>
          <span class="word-doc-row-meta">${words} word${words === 1 ? "" : "s"} · edited ${wordRelativeTime(doc.updatedAt)}</span>
        </span>
      </button>
      <span class="word-doc-row-actions">
        <button class="word-icon-btn word-doc-star${doc.starred ? " is-on" : ""}" type="button" title="${doc.starred ? "Unpin" : "Pin"} document">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="${doc.starred ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
        </button>
        <button class="word-icon-btn word-doc-delete" type="button" title="Delete document">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        </button>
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
    row.querySelector(".word-doc-star").addEventListener("click", () => {
      doc.starred = !doc.starred;
      doc.updatedAt = Date.now();
      wordPersistDocs();
      wordRenderDocList();
      if (wordState.doc && wordState.doc.id === doc.id) wordUpdateDocChrome();
    });
    row.querySelector(".word-doc-delete").addEventListener("click", () => wordDeleteDoc(doc.id));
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
  doc.title = ($("wordDocTitle").value || "").trim() || "Untitled document";
  doc.updatedAt = Date.now();
  if (wordPersistDocs()) {
    try {
      localStorage.setItem(WORD_ACTIVE_KEY, doc.id);
    } catch (e) {}
    wordSetSaveState("Saved just now");
    if (showFlash) wordFlash("Saved to this browser");
  }
  wordUpdateDocChrome();
  wordUpdateCounts();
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

  const app = $("app");
  wordState.wasSidebarCollapsed = app.classList.contains("sidebar-collapsed");
  app.classList.add("word-open", "sidebar-collapsed");
  app.classList.remove("word-sidebar-open");
  $("menuBtn").classList.add("hidden");
  document
    .querySelectorAll("#viewNavList .nav-item.active, #sidebar .project-item.active")
    .forEach((row) => row.classList.remove("active"));
  $("wordNavBtn").classList.add("active");
  $("wordDrawerBackdrop").classList.add("hidden");
  $("sidebar").classList.remove("open");

  wordApplyPrefs();
  wordUpdateAvatar();
  wordOpenDoc(doc.id);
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
  wordState.savedRange = null;
  wordHideVimCursor();
  wordState.mode = "normal";
  wordState.pending = null;
  wordState.count = "";

  const app = $("app");
  app.classList.remove("word-open", "word-sidebar-open");
  $("wordDrawerBackdrop").classList.add("hidden");
  $("wordNavBtn").classList.remove("active");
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
    wordRenderDocList();
    wordSave();
  }
  wordScheduleVimCursor();
}

function wordToggleRibbon() {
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
  pop.style.top = Math.min(rect.bottom + 7, window.innerHeight - 200) + "px";
}

// ---------- Insert ----------
function wordInsertHtml(html) {
  if (wordReadOnlyBlock()) return;
  wordRestoreSelection();
  try {
    document.execCommand("insertHTML", false, html);
  } catch (e) {}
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

function wordDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function wordSafeFilename() {
  const title = (wordState.doc && wordState.doc.title) || "document";
  return title.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "document";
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

function wordExport(kind) {
  wordSave();
  const title = wordSafeFilename();
  if (kind === "html") {
    wordDownload(title + ".html", wordBuildExportHtml(), "text/html;charset=utf-8");
    wordFlash("Exported " + title + ".html");
  } else if (kind === "md") {
    wordDownload(title + ".md", wordToMarkdown(), "text/markdown;charset=utf-8");
    wordFlash("Exported " + title + ".md");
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
  if (label) label.textContent = value;
  if (ribbonValue) ribbonValue.textContent = value;
}

function wordApplyZoom() {
  const page = $("wordPage");
  if (!page) return;
  page.style.setProperty("--word-zoom", wordState.zoom + "%");
  page.style.setProperty("--word-zoom-scale", String(wordState.zoom / 100));
  page.classList.toggle("is-zoomed", wordState.zoom > 100);
}

function wordSetZoom(zoom) {
  wordState.zoom = Math.max(50, Math.min(160, Math.round(zoom / 10) * 10));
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
  const pages = Math.max(1, Math.ceil((docEl.scrollHeight || 0) / 880));
  $("wordPageCount").textContent = "Page 1 of " + pages;
  const empty = !docEl.textContent.trim() && !docEl.querySelector("img, table, hr, .word-page-break");
  docEl.classList.toggle("is-empty", empty);
  if (wordState.doc) {
    $("wordDocFoot").textContent = (wordState.doc.title || "Untitled document") + " · " + stats.words + " words";
  }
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
    if (child.classList.contains("word-page-break") || child.classList.contains("word-toc")) return;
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
  if (!$("wordDialog").classList.contains("hidden")) {
    wordDialogClose();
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
    { title: "Import a .docx file", hint: "Home", run: () => $("wordDocxInput").click() },
    { title: "Find in document", hint: "Ctrl F", run: () => wordOpenFind() },
    { title: "Toggle Vim motions", hint: "Vim", run: () => wordToggleVim() },
    { title: "Open the Vim cheat sheet", hint: "?", run: () => wordToggleVimPanel(true) },
    { title: "Insert a table", hint: "Insert", run: () => wordInsertTableDialog() },
    { title: "Insert an image", hint: "Insert", run: () => wordInsertImageDialog() },
    { title: "Insert a link", hint: "Insert", run: () => wordInsertLinkDialog() },
    { title: "Insert a table of contents", hint: "References", run: () => wordInsertTableOfContents() },
    { title: "Document statistics", hint: "Review", run: () => wordShowStats() },
    { title: "Toggle focus mode", hint: "Layout", run: () => wordToggleFocusMode() },
    { title: "Toggle the ruler", hint: "Layout", run: () => wordToggleRuler() },
    { title: "Toggle read-only view", hint: "Review", run: () => wordSetReadOnly() },
    { title: "Export as .html", hint: "Home", run: () => wordExport("html") },
    { title: "Export as Markdown", hint: "Home", run: () => wordExport("md") },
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
      <p><strong>Word</strong> is Todorisu's local document editor: a full-screen page with a ribbon, Vim motions and Microsoft Word import, living beside your tasks.</p>
      <p>Documents are saved in this browser only. Use <strong>Home → Export</strong> or <strong>File → Download</strong> to keep a copy, and import a <strong>.docx</strong> to bring an existing document in.</p>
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

// ---------- Runtime wiring ----------
function wordWire() {
  const navButton = $("wordNavBtn");
  if (navButton) {
    navButton.addEventListener("click", () => {
      if (navButton.classList.contains("dragged")) return;
      wordOpenEditor();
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
    runFileAction("wordFileOpen", () => wordSetTab("file"));
    runFileAction("wordFileCopy", wordDuplicateDoc);
    runFileAction("wordFileShareRich", wordCopyRichText);
    runFileAction("wordFileShareText", wordCopyPlainText);
    runFileAction("wordFileDownloadHtml", () => wordExport("html"));
    runFileAction("wordFileDownloadMd", () => wordExport("md"));
    runFileAction("wordFileDownloadTxt", () => wordExport("txt"));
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

  // Insert tab
  $("wordInsertTableBtn").addEventListener("click", wordInsertTableDialog);
  $("wordInsertImageBtn").addEventListener("click", wordInsertImageDialog);
  $("wordInsertLinkBtn").addEventListener("click", wordInsertLinkDialog);
  $("wordInsertDateBtn").addEventListener("click", () => {
    if (wordReadOnlyBlock()) return;
    const now = new Date();
    wordRestoreSelection();
    document.execCommand("insertText", false, now.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }));
    wordAfterChange();
  });
  $("wordInsertRuleBtn").addEventListener("click", () => wordInsertHtml("<hr><p><br></p>"));
  $("wordInsertPageBreakBtn").addEventListener("click", () => {
    wordInsertHtml('<div class="word-page-break" contenteditable="false">Page break</div><p><br></p>');
    wordFlash("Page break inserted");
  });
  $("wordInsertQuoteBtn").addEventListener("click", () => wordApplyBlockStyle("blockquote"));
  $("wordInsertCodeBtn").addEventListener("click", () => wordApplyBlockStyle("pre"));

  // Layout tab
  $("wordPagePaper").addEventListener("change", (event) => {
    wordState.prefs.paper = event.target.value;
    wordSavePrefs();
    wordApplyPrefs();
    wordFlash("Page set to " + event.target.value);
  });
  $("wordRulerToggle").addEventListener("click", wordToggleRuler);
  $("wordRulerToggle2").addEventListener("click", wordToggleRuler);
  $("wordFocusModeBtn").addEventListener("click", wordToggleFocusMode);
  $("wordFocusModeBtn2").addEventListener("click", wordToggleFocusMode);
  $("wordFocusExit").addEventListener("click", wordToggleFocusMode);

  // Review / view
  $("wordStatsBtn").addEventListener("click", wordShowStats);
  $("wordSpellcheckBtn").addEventListener("click", () => {
    wordState.prefs.spellcheck = !wordState.prefs.spellcheck;
    wordSavePrefs();
    wordDocEl().spellcheck = wordState.prefs.spellcheck;
    wordFlash("Spellcheck " + (wordState.prefs.spellcheck ? "on" : "off"));
  });
  $("wordReadOnlyBtn").addEventListener("click", () => wordSetReadOnly());
  $("wordReadOnlyBtn2").addEventListener("click", () => wordSetReadOnly());
  $("wordZoomOut").addEventListener("click", () => wordSetZoom(wordState.zoom - 10));
  $("wordZoomIn").addEventListener("click", () => wordSetZoom(wordState.zoom + 10));
  $("wordZoomOut2").addEventListener("click", () => wordSetZoom(wordState.zoom - 10));
  $("wordZoomIn2").addEventListener("click", () => wordSetZoom(wordState.zoom + 10));
  $("wordVimToggle").addEventListener("click", wordToggleVim);
  $("wordVimChip").addEventListener("click", () => wordToggleVimPanel(true));
  $("wordVimHelpBtn").addEventListener("click", () => wordToggleVimPanel());
  $("wordVimHelpBtn2").addEventListener("click", () => wordToggleVimPanel(true));
  $("wordVimHelpBtn3").addEventListener("click", () => wordToggleVimPanel(true));
  $("wordVimPanelClose").addEventListener("click", () => wordToggleVimPanel(false));
  $("wordShortcutsBtn").addEventListener("click", wordShowShortcuts);
  $("wordAboutBtn").addEventListener("click", wordShowAbout);

  // References
  $("wordTocBtn").addEventListener("click", wordInsertTableOfContents);
  $("wordLinkRefBtn").addEventListener("click", wordInsertLinkDialog);

  // Home: the actions the File tab used to front
  $("wordHomeNewBtn").addEventListener("click", () => wordNewDoc());
  $("wordHomeOpenBtn").addEventListener("click", () => wordSetTab("file"));
  $("wordHomeImportBtn").addEventListener("click", () => $("wordDocxInput").click());
  $("wordHomePrintBtn").addEventListener("click", wordPrint);
  $("wordHomeExportHtml").addEventListener("click", () => wordExport("html"));
  $("wordHomeExportMd").addEventListener("click", () => wordExport("md"));
  $("wordHomeExportTxt").addEventListener("click", () => wordExport("txt"));

  // File backstage
  $("wordNewDocBtn").addEventListener("click", () => wordNewDoc());
  $("wordImportDocxBtn").addEventListener("click", () => $("wordDocxInput").click());
  $("wordImportDocxBtn2").addEventListener("click", () => $("wordDocxInput").click());
  $("wordImportHelpBtn").addEventListener("click", () => $("wordDocxInput").click());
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

  wordDocEl().addEventListener("input", () => {
    wordUpdateCounts();
    wordScheduleSave();
    wordScheduleVimCursor();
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
    if (event.target.closest(".sidebar")) {
      wordToggleSidebar(false);
      // The drawer is the task app: picking anything in it (Quick Add, Search,
      // a project, Settings) means leaving the page so the action is visible.
      // Clicking the Word row itself keeps the editor open.
      if (!event.target.closest("#wordNavBtn")) wordCloseEditor();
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
      wordDialogClose();
      wordInsertHtml('<img src="' + reader.result + '" alt="">');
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
    if (document.visibilityState === "hidden" && wordState.open) wordSave();
  });
}

wordWire();

window.WordEditor = {
  open: wordOpenEditor,
  close: wordCloseEditor,
  isOpen: () => wordState.open,
  toggleVim: wordToggleVim,
  newDoc: wordNewDoc,
  importDocx: (file) => wordImportDocx(file),
};

window.openWordEditor = wordOpenEditor;
window.closeWordEditor = wordCloseEditor;
