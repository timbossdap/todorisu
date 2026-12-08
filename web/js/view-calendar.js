// ============================================================
// CALENDAR APP — month grid, day agenda, Canvas pulls
// ============================================================
// The rail app next to Tasks, Mail and Word. It draws one month at a time and
// a full agenda for the selected day, merging three sources:
//   tasks   — Mizusuite tasks with a due date
//   canvas  — tasks pulled by Mizukanvas, recognised through public.assessments
//             (or the `canvas` tag when that migration has not been run)
//   feeds   — Outlook / iCal / Webcal events and the timetable
// A task appears exactly once: an assessment-linked task is Canvas, not Tasks.

const CAL_LAYERS_KEY = "tasks_calendar_layers_v1";
const CAL_ASSESSMENT_TTL_MS = 60 * 1000;
const CAL_ASSESSMENT_TIMEOUT_MS = 20000;

let calendarMonth = startOfCalendarMonth(new Date());
let calendarSelected = startOfCalendarDay(new Date());
let calendarDraft = "";
let calendarLayers = readCalendarLayers();
let calendarAssessments = [];
let calendarAssessmentIndex = new Map();
let calendarAssessmentsLoading = false;
let calendarAssessmentsAt = 0;
let calendarAssessmentsError = null;
let calendarTableMissing = false;

function startOfCalendarDay(value) {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfCalendarMonth(value) {
  const d = new Date(value);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function addCalendarDays(value, days) {
  const d = new Date(value);
  d.setDate(d.getDate() + days);
  return d;
}

/** Monday on or before the first of the month — the grid always starts Monday. */
function startOfCalendarWeek(value) {
  const d = startOfCalendarDay(value);
  const shift = (d.getDay() + 6) % 7;
  return addCalendarDays(d, -shift);
}

function readCalendarLayers() {
  const fallback = { tasks: true, canvas: true, feeds: true };
  try {
    const stored = JSON.parse(localStorage.getItem(CAL_LAYERS_KEY) || "null");
    if (!stored || typeof stored !== "object") return fallback;
    return {
      tasks: stored.tasks !== false,
      canvas: stored.canvas !== false,
      feeds: stored.feeds !== false,
    };
  } catch (_) {
    return fallback;
  }
}

function saveCalendarLayers() {
  try {
    localStorage.setItem(CAL_LAYERS_KEY, JSON.stringify(calendarLayers));
  } catch (_) {}
}

// ---------- Canvas data ----------
// Mizukanvas writes through the upsert_assessment RPC, so `assessments` is the
// durable source of truth for what a Canvas pull actually is (course, type,
// weighting, marks). It is read-only here: the calendar never edits it.

function calendarAssessmentFor(task) {
  return (task && calendarAssessmentIndex.get(task.id)) || null;
}

function calendarIsCanvasTask(task) {
  if (calendarAssessmentFor(task)) return true;
  return (task.tags || []).some((tag) => String(tag).toLowerCase() === "canvas");
}

function calendarCanvasStatus() {
  if (calendarTableMissing) return "Canvas not set up";
  if (calendarAssessmentsLoading) return "Syncing Canvas…";
  if (calendarAssessmentsError) return "Canvas unavailable";
  if (!calendarAssessmentsAt) return "Canvas not synced yet";
  const minutes = Math.max(0, Math.round((Date.now() - calendarAssessmentsAt) / 60000));
  if (minutes < 1) return "Canvas synced just now";
  if (minutes < 60) return `Canvas synced ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `Canvas synced ${hours}h ago`;
}

function calendarCanvasLastSync() {
  let newest = 0;
  calendarAssessments.forEach((row) => {
    const at = row.last_synced_at ? new Date(row.last_synced_at).getTime() : 0;
    if (at > newest) newest = at;
  });
  if (!newest) return "";
  const minutes = Math.max(0, Math.round((Date.now() - newest) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

function calendarLooksLikeMissingTable(error) {
  if (!error) return false;
  const code = String(error.code || "");
  const message = String(error.message || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /could not find the table|relation .*assessments.* does not exist|schema cache/i.test(message)
  );
}

async function loadCalendarAssessments({ force = false } = {}) {
  if (!currentUser || calendarAssessmentsLoading) return;
  if (!force && Date.now() - calendarAssessmentsAt < CAL_ASSESSMENT_TTL_MS && !calendarAssessmentsError) {
    return;
  }
  calendarAssessmentsLoading = true;
  calendarAssessmentsError = null;
  calendarRefreshCanvasBadge();
  try {
    const request = sb
      .from("assessments")
      .select(
        "id,task_id,canvas_url,course_name,assessment_type,max_marks,weighting_percent,earned_marks,last_synced_at"
      );
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Canvas data timed out")), CAL_ASSESSMENT_TIMEOUT_MS)
    );
    const { data, error } = await Promise.race([request, timeout]);
    if (error) throw error;
    calendarAssessments = Array.isArray(data) ? data : [];
    calendarAssessmentIndex = new Map(
      calendarAssessments.filter((row) => row && row.task_id).map((row) => [row.task_id, row])
    );
    calendarAssessmentsAt = Date.now();
    calendarTableMissing = false;
  } catch (error) {
    calendarAssessmentsError = String((error && error.message) || "Canvas sync failed");
    calendarTableMissing = calendarLooksLikeMissingTable(error);
  } finally {
    calendarAssessmentsLoading = false;
    calendarRefreshCanvasBadge();
    if (currentView === "calendar") renderCalendarView();
  }
}

// ---------- Items for one day ----------

function calendarTaskItem(task, kind, meta) {
  const due = new Date(task.due_at);
  const timed = !!task.has_time;
  return {
    kind,
    sort: timed ? due.getHours() * 60 + due.getMinutes() : 24 * 60 + (kind === "canvas" ? 0 : kind === "task" ? 1 : 2),
    time: timed
      ? due.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
      : "",
    title: task.title || "Untitled task",
    project: task.project || "Inbox",
    priority: Number(task.priority) || 4,
    task,
    meta,
    location: "",
  };
}

function calendarItemsForDate(date) {
  const items = [];

  if (calendarLayers.tasks || calendarLayers.canvas) {
    tasks.forEach((task) => {
      if (task.completed || !task.due_at || !isSameDay(task.due_at, date)) return;
      const canvas = calendarIsCanvasTask(task);
      if (canvas && !calendarLayers.canvas) return;
      if (!canvas && !calendarLayers.tasks) return;
      items.push(
        calendarTaskItem(task, canvas ? "canvas" : "task", canvas ? calendarAssessmentFor(task) : null)
      );
    });
  }

  if (calendarLayers.feeds) {
    const events = CalendarManager.getEventsForDate(date) || [];
    events.forEach((event) => {
      if (event.isPastGroup) return;
      items.push({
        kind: "feed",
        sort: typeof event.sortKey === "number" ? event.sortKey : 24 * 60 + 3,
        time: event.time || "",
        title: event.title || "Event",
        project: "",
        priority: 4,
        task: null,
        meta: null,
        location: event.location || "",
        isOutlook: !!event.isOutlook,
      });
    });
  }

  return items.sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));
}

// ---------- Rendering ----------

function calendarPillHtml(item) {
  if (item.kind === "feed") {
    const title = item.location ? `${item.title} (${item.location})` : item.title;
    return `<span class="cal-pill cal-pill-feed" title="${escapeHtml(title)}">
      ${item.time ? `<span class="cal-pill-time">${escapeHtml(item.time)}</span>` : ""}
      <span class="cal-pill-text">${escapeHtml(item.title)}</span>
    </span>`;
  }
  const label = item.kind === "canvas" ? (item.meta && item.meta.course_name) || item.project : item.project;
  const title = item.time ? `${item.time} · ${item.title} · ${label}` : `${item.title} · ${label}`;
  const priorityClass = item.kind === "task" ? ` p${item.priority}` : "";
  return `<span class="cal-pill cal-pill-${item.kind}${priorityClass}" title="${escapeHtml(title)}">
    ${item.time ? `<span class="cal-pill-time">${escapeHtml(item.time)}</span>` : ""}
    <span class="cal-pill-text">${escapeHtml(item.title)}</span>
  </span>`;
}

function calendarCellHtml(day, today) {
  const key = toLocalDateKey(day);
  const items = calendarItemsForDate(day);
  const outside = day.getMonth() !== calendarMonth.getMonth();
  const isToday = isSameDay(day, today);
  const selected = isSameDay(day, calendarSelected);
  const shown = items.slice(0, 3);
  const more = items.length - shown.length;
  const classes = ["cal-cell"];
  if (outside) classes.push("is-outside");
  if (isToday) classes.push("is-today");
  if (selected) classes.push("is-selected");
  if (day.getDay() === 0 || day.getDay() === 6) classes.push("is-weekend");
  return `<button type="button" class="${classes.join(" ")}" data-cal-date="${key}"
      aria-label="${escapeHtml(day.toDateString())}${items.length ? `, ${items.length} items` : ""}"
      aria-pressed="${selected ? "true" : "false"}">
    <span class="cal-cell-head">
      <span class="cal-daynum">${day.getDate()}</span>
      ${isToday ? `<span class="cal-today-tag">Today</span>` : ""}
    </span>
    <span class="cal-cell-items">
      ${shown.map(calendarPillHtml).join("")}
      ${more > 0 ? `<span class="cal-more">+${more} more</span>` : ""}
    </span>
  </button>`;
}

function calendarToolbarHtml() {
  const monthLabel = calendarMonth.toLocaleString(undefined, { month: "long", year: "numeric" });
  const layers = [
    ["tasks", "Tasks"],
    ["canvas", "Canvas"],
    ["feeds", "Calendars"],
  ];
  const chips = layers
    .map(
      ([key, label]) => `<button type="button" class="cal-layer-chip${calendarLayers[key] ? " is-on" : ""}"
        data-cal-layer="${key}" aria-pressed="${calendarLayers[key] ? "true" : "false"}">
        <span class="cal-layer-dot cal-dot-${key}"></span>${label}
      </button>`
    )
    .join("");
  const canvasNote = calendarTableMissing
    ? `<span class="cal-canvas-note" title="Run supabase/migration_v5_mizukanvas.sql in the Supabase SQL editor">
        Canvas sync not set up · see README</span>`
    : `<span class="cal-canvas-note" id="calendarCanvasStatus">${escapeHtml(calendarCanvasStatus())}</span>`;
  return `<header class="cal-toolbar">
    <div class="cal-toolbar-left">
      <h1 class="view-main-title cal-title">Calendar</h1>
      <div class="cal-month-controls">
        <button type="button" class="cal-nav-btn" id="calPrevBtn" title="Previous month" aria-label="Previous month">‹</button>
        <span class="cal-month-label" id="calMonthLabel">${escapeHtml(monthLabel)}</span>
        <button type="button" class="cal-nav-btn" id="calNextBtn" title="Next month" aria-label="Next month">›</button>
        <button type="button" class="cal-today-btn" id="calTodayBtn">Today</button>
      </div>
    </div>
    <div class="cal-toolbar-right">
      <div class="cal-layers" role="group" aria-label="Calendar layers">${chips}</div>
      ${canvasNote}
    </div>
  </header>`;
}

function calendarRelativeLabel(day) {
  const today = startOfCalendarDay(new Date());
  const diff = Math.round((startOfCalendarDay(day) - today) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff < 7) return `In ${diff} days`;
  if (diff < -1 && diff > -7) return `${Math.abs(diff)} days ago`;
  return "";
}

function calendarSectionHtml(title, tone, count, bodyHtml) {
  return `<section class="cal-agenda-section cal-tone-${tone}">
    <header class="cal-agenda-section-head">
      <span class="cal-section-dot cal-dot-${tone}"></span>
      <span class="cal-section-title">${escapeHtml(title)}</span>
      <span class="cal-section-count">${count}</span>
    </header>
    <div class="cal-agenda-section-body">${bodyHtml}</div>
  </section>`;
}

function calendarCanvasRowHtml(item) {
  const meta = item.meta || {};
  const bits = [];
  if (meta.assessment_type && meta.assessment_type !== "assignment") {
    bits.push(String(meta.assessment_type).replace(/_/g, " "));
  }
  if (meta.weighting_percent) bits.push(`${Number(meta.weighting_percent)}%`);
  if (meta.earned_marks != null && meta.max_marks) {
    bits.push(`${Number(meta.earned_marks)}/${Number(meta.max_marks)}`);
  } else if (meta.max_marks) {
    bits.push(`${Number(meta.max_marks)} marks`);
  }
  const url = typeof meta.canvas_url === "string" && /^https?:\/\//i.test(meta.canvas_url) ? meta.canvas_url : "";
  const course = meta.course_name || item.project || "Canvas";
  const inner = `
    <span class="cal-canvas-badge">${escapeHtml(course)}</span>
    <span class="cal-canvas-main">
      <span class="cal-canvas-title">${escapeHtml(item.title)}</span>
      <span class="cal-canvas-meta">${escapeHtml(bits.join(" · ") || calendarCanvasLastSync() || "")}</span>
    </span>
    ${item.time ? `<span class="cal-row-time">${escapeHtml(item.time)}</span>` : ""}
    ${url ? `<span class="cal-canvas-open" aria-hidden="true">↗</span>` : ""}`;
  if (url) {
    return `<button type="button" class="cal-canvas-row" data-canvas-url="${escapeHtml(url)}"
      title="Open in Canvas">${inner}</button>`;
  }
  return `<div class="cal-canvas-row">${inner}</div>`;
}

function calendarFeedRowHtml(item) {
  const title = item.location ? `${item.title} · ${item.location}` : item.title;
  return `<div class="cal-feed-row" title="${escapeHtml(title)}">
    <span class="cal-feed-stripe${item.isOutlook ? " is-outlook" : ""}"></span>
    <span class="cal-feed-title">${escapeHtml(item.title)}</span>
    ${item.isOutlook ? `<span class="cal-feed-tag">Outlook</span>` : ""}
    ${item.time ? `<span class="cal-row-time">${escapeHtml(item.time)}</span>` : ""}
  </div>`;
}

function calendarAgendaHtml() {
  const day = calendarSelected;
  const items = calendarItemsForDate(day);
  const canvas = items.filter((item) => item.kind === "canvas");
  const taskItems = items.filter((item) => item.kind === "task");
  const feeds = items.filter((item) => item.kind === "feed");

  // Overdue work belongs on the agenda for today, where it can be dealt with.
  const showOverdue = isSameDay(day, new Date());
  const overdue = showOverdue
    ? tasks.filter((task) => !task.completed && task.due_at && isOverdue(task.due_at))
    : [];

  const weekday = day.toLocaleDateString(undefined, { weekday: "long" });
  const monthName = day.toLocaleDateString(undefined, { month: "long" });
  const relative = calendarRelativeLabel(day);

  const sections = [];
  if (overdue.length) {
    sections.push(
      calendarSectionHtml(
        "Overdue",
        "overdue",
        overdue.length,
        `<ul class="task-list cal-task-list">${overdue
          .sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)))
          .map((task) => taskRow(task))
          .join("")}</ul>`
      )
    );
  }
  if (canvas.length) {
    sections.push(
      calendarSectionHtml("Canvas", "canvas", canvas.length, canvas.map(calendarCanvasRowHtml).join(""))
    );
  }
  if (taskItems.length) {
    sections.push(
      calendarSectionHtml(
        "Tasks",
        "tasks",
        taskItems.length,
        `<ul class="task-list cal-task-list">${taskItems.map((item) => taskRow(item.task)).join("")}</ul>`
      )
    );
  }
  if (feeds.length) {
    sections.push(
      calendarSectionHtml("Calendars", "feeds", feeds.length, feeds.map(calendarFeedRowHtml).join(""))
    );
  }
  if (!sections.length) {
    sections.push(`<div class="cal-empty">
      <p class="cal-empty-title">Nothing planned.</p>
      <p class="cal-empty-sub">Add a task below — dates and tags are parsed as you type.</p>
    </div>`);
  }

  return `<aside class="cal-agenda" aria-label="Agenda for ${escapeHtml(day.toDateString())}">
    <header class="cal-agenda-head">
      <div class="cal-agenda-date">
        <span class="cal-agenda-weekday">${escapeHtml(weekday)}</span>
        <span class="cal-agenda-daynum">${day.getDate()}</span>
        <span class="cal-agenda-month">${escapeHtml(monthName)}</span>
      </div>
      <div class="cal-agenda-head-right">
        ${relative ? `<span class="cal-agenda-rel">${escapeHtml(relative)}</span>` : ""}
        <button type="button" class="cal-agenda-add" id="calAgendaAddBtn" title="Add a task on this day">+</button>
      </div>
    </header>
    <div class="cal-agenda-scroll" id="calAgendaScroll">${sections.join("")}</div>
    <form class="cal-quick-add" id="calQuickAdd">
      <input type="text" class="cal-quick-input" id="calQuickInput" autocomplete="off"
        placeholder="Add task — try “essay friday 5pm #School @writing”"
        value="${escapeHtml(calendarDraft)}" aria-label="New task for the selected day" />
      <button type="submit" class="btn-primary cal-quick-save">Add</button>
    </form>
  </aside>`;
}

function renderCalendarView() {
  const root = $("calendarView");
  if (!root) return;

  // Keep typing alive across re-renders caused by a task edit or a sync tick.
  const active = document.activeElement;
  const wasComposeFocused = !!(active && active.id === "calQuickInput");
  const caret = wasComposeFocused ? active.selectionStart : null;
  const focusedCell = active && active.dataset ? active.dataset.calDate : null;

  const today = new Date();
  const start = startOfCalendarWeek(calendarMonth);
  const cells = [];
  for (let i = 0; i < 42; i += 1) cells.push(calendarCellHtml(addCalendarDays(start, i), today));

  root.innerHTML = `<div class="cal-shell">
    ${calendarToolbarHtml()}
    <div class="cal-body">
      <section class="cal-grid-panel" aria-label="Month grid">
        <div class="cal-weekdays">
          ${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
            .map((name) => `<span class="cal-weekday${name === "Sat" || name === "Sun" ? " is-weekend" : ""}">${name}</span>`)
            .join("")}
        </div>
        <div class="cal-grid">${cells.join("")}</div>
      </section>
      ${calendarAgendaHtml()}
    </div>
  </div>`;

  calendarWire(root);

  if (wasComposeFocused) {
    const input = $("calQuickInput");
    if (input) {
      input.focus();
      if (caret != null) {
        try {
          input.setSelectionRange(caret, caret);
        } catch (_) {}
      }
    }
  } else if (focusedCell) {
    const cell = root.querySelector(`[data-cal-date="${focusedCell}"]`);
    if (cell) cell.focus({ preventScroll: true });
  }

  // Canvas is refreshed when the calendar is opened and at most once a minute.
  loadCalendarAssessments();
}

function calendarRefreshCanvasBadge() {
  const el = $("calendarCanvasStatus");
  if (el) el.textContent = calendarCanvasStatus();
}

function calendarSelectDay(day, { keepMonth = false } = {}) {
  calendarSelected = startOfCalendarDay(day);
  if (!keepMonth && calendarSelected.getMonth() !== calendarMonth.getMonth()) {
    calendarMonth = startOfCalendarMonth(calendarSelected);
  } else if (!keepMonth && calendarSelected.getFullYear() !== calendarMonth.getFullYear()) {
    calendarMonth = startOfCalendarMonth(calendarSelected);
  }
  renderCalendarView();
}

function calendarWire(root) {
  root.querySelectorAll(".cal-cell").forEach((cell) => {
    cell.addEventListener("click", () => {
      const parts = String(cell.dataset.calDate || "").split("-").map(Number);
      if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return;
      calendarSelectDay(new Date(parts[0], parts[1] - 1, parts[2]));
    });
  });

  const prev = $("calPrevBtn");
  if (prev) {
    prev.addEventListener("click", () => {
      calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1);
      renderCalendarView();
    });
  }
  const next = $("calNextBtn");
  if (next) {
    next.addEventListener("click", () => {
      calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1);
      renderCalendarView();
    });
  }
  const todayBtn = $("calTodayBtn");
  if (todayBtn) {
    todayBtn.addEventListener("click", () => {
      calendarSelected = startOfCalendarDay(new Date());
      calendarMonth = startOfCalendarMonth(calendarSelected);
      renderCalendarView();
    });
  }

  root.querySelectorAll("[data-cal-layer]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const layer = chip.dataset.calLayer;
      if (!layer) return;
      calendarLayers[layer] = !calendarLayers[layer];
      saveCalendarLayers();
      if (layer === "canvas" && calendarLayers.canvas) loadCalendarAssessments({ force: true });
      renderCalendarView();
    });
  });

  root.querySelectorAll("[data-canvas-url]").forEach((row) => {
    row.addEventListener("click", () => {
      const url = row.dataset.canvasUrl;
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    });
  });

  const addBtn = $("calAgendaAddBtn");
  const input = $("calQuickInput");
  if (addBtn && input) {
    addBtn.addEventListener("click", () => input.focus());
  }
  if (input) {
    input.addEventListener("input", () => {
      calendarDraft = input.value;
    });
  }
  const form = $("calQuickAdd");
  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const raw = (input && input.value.trim()) || "";
      if (!raw) return;
      const parsed = parseSmartInput(raw);
      const fallback = new Date(calendarSelected);
      fallback.setHours(9, 0, 0, 0);
      const when = parsed.dueDate || fallback;
      addTask({
        title: parsed.cleanTitle || raw,
        project: parsed.project || "Inbox",
        due_at: when.toISOString(),
        has_time: parsed.hasTime,
        priority: parsed.priority || 4,
        recurrence_rule: parsed.recurrence || null,
        tags: parsed.tags || [],
      });
      calendarDraft = "";
      if (input) input.value = "";
    });
  }
}

// ---------- Rail integration ----------

/** Open the calendar from the app rail, leaving Mail or Word first. */
function calendarOpen() {
  if (typeof mailIsOpen === "function" && mailIsOpen() && typeof mailClose === "function") {
    mailClose({ silent: true });
  }
  if (typeof window.closeWordEditor === "function" && window.WordEditor && window.WordEditor.isOpen()) {
    window.closeWordEditor();
  }
  calendarSelected = startOfCalendarDay(calendarSelected);
  switchToView("calendar", { label: "Calendar" });
  loadCalendarAssessments({ force: true });
}

function calendarActivateRail() {
  document.querySelectorAll("#appRail .rail-app[data-rail-app], #wordRail .rail-app[data-rail-app]").forEach((button) => {
    button.classList.toggle("active", button.dataset.railApp === "calendar");
  });
}

function calendarDeactivateRail() {
  // Mail owns the rail while it is open; only hand the icon back to Tasks on a
  // surface where the Tasks sidebar is actually visible.
  const app = document.getElementById("app");
  if (app && app.classList.contains("mail-open")) return;
  document.querySelectorAll("#appRail .rail-app[data-rail-app], #wordRail .rail-app[data-rail-app]").forEach((button) => {
    if (button.dataset.railApp === "calendar") button.classList.remove("active");
    if (button.dataset.railApp === "tasks") button.classList.add("active");
  });
}

(function calendarWireRail() {
  const wire = (button) => {
    if (!button) return;
    button.addEventListener("click", () => calendarOpen());
  };
  const start = () => {
    wire($("railCalendarBtn"));
    wire($("wordRailCalendarBtn"));
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  // Arrow keys move the selected day while the calendar is on screen. Typing
  // in the quick-add field keeps its own arrow behaviour.
  document.addEventListener("keydown", (event) => {
    if (currentView !== "calendar") return;
    const active = document.activeElement;
    const tag = active ? active.tagName : "";
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || (active && active.isContentEditable)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    let shift = 0;
    if (event.key === "ArrowLeft") shift = -1;
    else if (event.key === "ArrowRight") shift = 1;
    else if (event.key === "ArrowUp") shift = -7;
    else if (event.key === "ArrowDown") shift = 7;
    else return;
    event.preventDefault();
    const nextDay = addCalendarDays(calendarSelected, shift);
    calendarSelected = startOfCalendarDay(nextDay);
    if (nextDay.getMonth() !== calendarMonth.getMonth() || nextDay.getFullYear() !== calendarMonth.getFullYear()) {
      calendarMonth = startOfCalendarMonth(nextDay);
    }
    renderCalendarView();
    const cell = document.querySelector(`[data-cal-date="${toLocalDateKey(nextDay)}"]`);
    if (cell) cell.focus({ preventScroll: true });
  });

  // Keep Canvas pulls fresh while the calendar is visible: on focus and every
  // few minutes. Both paths throttle themselves.
  window.addEventListener("focus", () => {
    if (currentView === "calendar") loadCalendarAssessments();
  });
  setInterval(() => {
    if (currentView === "calendar") loadCalendarAssessments();
  }, 4 * 60 * 1000);
})();
