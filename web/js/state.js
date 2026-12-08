// ---------- Supabase setup ----------
// supabase-js has no request timeout of its own. On a phone a socket can go
// silent mid-request (Wi-Fi handing over to mobile data, a VPN, a sleeping
// radio) and that promise never settles; the auth client holds its navigator
// lock for as long as it waits, so every later write queues behind it and
// dies with "no reply" even though the network is fine. A hard ceiling
// guarantees the lock is released and the failure surfaces as a real error.
const SUPABASE_REQUEST_CEILING_MS = 30000;

function fetchWithCeiling(input, init) {
  if (typeof AbortController !== "function" || typeof fetch !== "function") {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const outer = init && init.signal;
  const abort = () => { try { controller.abort(); } catch (_) {} };
  if (outer) {
    if (outer.aborted) abort();
    else if (outer.addEventListener) outer.addEventListener("abort", abort, { once: true });
  }
  const timer = setTimeout(abort, SUPABASE_REQUEST_CEILING_MS);
  const done = () => {
    clearTimeout(timer);
    if (outer && outer.removeEventListener) outer.removeEventListener("abort", abort);
  };
  return fetch(input, { ...(init || {}), signal: controller.signal }).then(
    (response) => { done(); return response; },
    (error) => { done(); throw error; }
  );
}

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: { fetch: fetchWithCeiling },
});

let currentUser = null;
let tasks = [];
let currentView = "inbox"; // Opening Mizusuite always starts in Tasks.
let currentProject = null;
let currentTag = null;
let currentFilter = null;
let recentViews = ["Tasks", "Today", "Upcoming"];
// Projects can exist before a task uses them, and labels/projects must survive
// a reload. Both lists are kept in localStorage next to the other UI prefs.
function readStoredList(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback.slice();
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : fallback.slice();
  } catch (_) {
    return fallback.slice();
  }
}
let customProjects = readStoredList("tasks_custom_projects", []);
let customLabels = readStoredList("tasks_custom_labels", ["read", "Exams/Tests", "Homework", "Hobby"]);
let isMyFiltersCollapsed = false;
let isLabelsCollapsed = false;
let editingTaskId = null;
let selectedWeekStart = getMonday(new Date());
let isOverdueCollapsed = false;
let collapsedCalendarDays = {};
let showCalendarEvents = localStorage.getItem("tasks_show_calendar") !== "false";
let showCompletedTasks = localStorage.getItem("tasks_show_completed") === "true";

function recordRecentView(name) {
  if (!name) return;
  recentViews = [name, ...recentViews.filter(v => v.toLowerCase() !== name.toLowerCase())].slice(0, 5);
}

// In-app page history for the Android back gesture. Opening a view from the
// drawer should not make back exit the app immediately.
let viewHistory = [];
let suppressViewHistory = false;

function viewSnapshot() {
  return { view: currentView, project: currentProject, tag: currentTag, filter: currentFilter };
}

function sameViewState(a, b) {
  return a.view === b.view && a.project === b.project && a.tag === b.tag && a.filter === b.filter;
}

/**
 * Switch the active view/project/tag/filter and re-render.
 */
function switchToView(view, { project = null, tag = null, filter = null, label = null } = {}) {
  // Navigating from the drawer belongs to the task app: leave the Word page
  // and the Mail client first so the chosen view is what the user sees.
  if (typeof closeWordEditor === "function") closeWordEditor();
  if (typeof mailIsOpen === "function" && mailIsOpen() && typeof mailClose === "function") {
    mailClose({ silent: true });
  }

  const next = { view, project, tag, filter };
  if (!suppressViewHistory && !sameViewState(viewSnapshot(), next)) {
    viewHistory.push(viewSnapshot());
    if (viewHistory.length > 40) viewHistory.shift();
  }

  currentView = view;
  currentProject = project;
  currentTag = tag;
  currentFilter = filter;
  recordRecentView(label || (view.charAt(0).toUpperCase() + view.slice(1)));
  render();

  // The mobile drawer is an overlay: once a row navigates, it should get out
  // of the way instead of covering the page that just opened.
  if (typeof window !== "undefined" && window.innerWidth <= 780) {
    document.getElementById("sidebar")?.classList.remove("open");
  }
}

/** Returns to the previous in-app view; false when there is nowhere to go. */
function goBackInApp() {
  // With Mail open, back unwinds compose/folder/reader first. Leave Word alone:
  // its page sits above Mail and owns its own Escape handling.
  const wordPage = document.getElementById("wordPage");
  const wordOpen = wordPage && !wordPage.classList.contains("hidden");
  if (!wordOpen && typeof mailIsOpen === "function" && mailIsOpen() && typeof mailBack === "function") {
    if (mailBack()) return true;
  }
  if (!viewHistory.length) return false;
  const previous = viewHistory.pop();
  suppressViewHistory = true;
  try {
    switchToView(previous.view, {
      project: previous.project,
      tag: previous.tag,
      filter: previous.filter,
    });
  } finally {
    suppressViewHistory = false;
  }
  return true;
}

const $ = (id) => document.getElementById(id);

function getMonday(d) {
  const date = new Date(d);
  const day = date.getDay();
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(date.setDate(diff));
  monday.setHours(0, 0, 0, 0);
  return monday;
}
