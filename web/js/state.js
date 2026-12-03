// ---------- Supabase setup ----------
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let currentUser = null;
let tasks = [];
let currentView = "inbox"; // Opening Todorisu always starts in the Inbox.
let currentProject = null;
let currentTag = null;
let currentFilter = null;
let recentViews = ["Inbox", "Today", "Upcoming"];
let customLabels = ["read", "Exams/Tests", "Homework", "Hobby"];
let isMyFiltersCollapsed = false;
let isLabelsCollapsed = false;
let editingTaskId = null;
let selectedWeekStart = getMonday(new Date());
let isOverdueCollapsed = false;
let collapsedCalendarDays = {};
let showCalendarEvents = localStorage.getItem("tasks_show_calendar") !== "false";
let showCompletedTasks = false;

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
