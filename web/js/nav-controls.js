// ============================================================
// EVENT LISTENERS & NAVIGATION CONTROLS
// ============================================================
// Week navigation
$("prevWeekBtn").addEventListener("click", () => {
  selectedWeekStart.setDate(selectedWeekStart.getDate() - 7);
  renderUpcomingView();
});

$("nextWeekBtn").addEventListener("click", () => {
  selectedWeekStart.setDate(selectedWeekStart.getDate() + 7);
  renderUpcomingView();
});

$("todayWeekBtn").addEventListener("click", () => {
  selectedWeekStart = getMonday(new Date());
  renderUpcomingView();
});

// Overdue collapse toggle
$("toggleOverdueBtn").addEventListener("click", () => {
  isOverdueCollapsed = !isOverdueCollapsed;
  $("toggleOverdueBtn").classList.toggle("collapsed", isOverdueCollapsed);
  $("overdueTaskList").classList.toggle("hidden", isOverdueCollapsed);
});

// Reschedule Overdue button
$("rescheduleBtn").addEventListener("click", () => {
  $("rescheduleModal").classList.remove("hidden");
});
$("closeRescheduleModal").addEventListener("click", () => {
  $("rescheduleModal").classList.add("hidden");
});

document.querySelectorAll(".reschedule-option").forEach(btn => {
  btn.addEventListener("click", async () => {
    const target = btn.dataset.target;
    const newDate = new Date();
    if (target === "tomorrow") {
      newDate.setDate(newDate.getDate() + 1);
    } else if (target === "nextweek") {
      newDate.setDate(newDate.getDate() + ((1 + 7 - newDate.getDay()) % 7 || 7));
    }
    newDate.setHours(9, 0, 0, 0);

    const overdueTasks = tasks.filter(t => !t.completed && isOverdue(t.due_at));
    for (const t of overdueTasks) {
      t.due_at = newDate.toISOString();
      queueTaskUpdate(t, { due_at: t.due_at });
    }
    persistTasks();
    $("rescheduleModal").classList.add("hidden");
    render();
    if (currentUser) {
      syncPendingTasks().catch((error) => console.warn("Failed to sync reschedule:", error));
    }
  });
});

// Display Dropdown menu
$("displayBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  $("displayDropdown").classList.toggle("hidden");
});
document.addEventListener("click", (e) => {
  if (!$("displayDropdown").contains(e.target) && e.target !== $("displayBtn")) {
    $("displayDropdown").classList.add("hidden");
  }
});

$("displayShowCalendar").checked = showCalendarEvents;
$("displayShowCalendar").addEventListener("change", (e) => {
  showCalendarEvents = e.target.checked;
  localStorage.setItem("tasks_show_calendar", showCalendarEvents ? "true" : "false");
  render();
});

function setShowCompletedTasks(value) {
  showCompletedTasks = value;
  localStorage.setItem("tasks_show_completed", value ? "true" : "false");
  $("displayShowCompleted").checked = value;
  render();
}

$("displayShowCompleted").checked = showCompletedTasks;
$("displayShowCompleted").addEventListener("change", (e) => {
  setShowCompletedTasks(e.target.checked);
});

$("displayManageCalendar").addEventListener("click", () => {
  $("displayDropdown").classList.add("hidden");
  openCalendarModal();
});

// Calendar Modal
function openCalendarModal() {
  $("calendarModal").classList.remove("hidden");
  $("modalTimetableToggle").checked = CalendarManager.isTimetableEnabled();
  if (typeof CalendarManager.updateOutlookUI === "function") {
    CalendarManager.updateOutlookUI();
  }
  renderConnectedFeeds();
}
$("closeCalendarModal").addEventListener("click", () => $("calendarModal").classList.add("hidden"));

$("modalTimetableToggle").addEventListener("change", (e) => {
  CalendarManager.setTimetableEnabled(e.target.checked);
});

$("addFeedBtn").addEventListener("click", async () => {
  const url = $("calendarFeedUrl").value.trim();
  if (!url) return;
  await CalendarManager.addFeed(url);
  $("calendarFeedUrl").value = "";
  renderConnectedFeeds();
});

$("calendarFileInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const parsed = CalendarManager.parseIcs(text);
  const feedId = "file_" + Date.now();
  const feeds = CalendarManager.getFeeds();
  feeds.push({ id: feedId, name: file.name, url: feedId });
  CalendarManager.saveFeeds(feeds);
  localStorage.setItem("tasks_cache_" + feedId, JSON.stringify(parsed));
  renderConnectedFeeds();
});

function renderConnectedFeeds() {
  const list = $("connectedFeedsList");
  list.innerHTML = "";
  const feeds = CalendarManager.getFeeds();
  if (feeds.length === 0) {
    list.innerHTML = `<li style="color:#777; font-size:12px;">No external calendar feeds added.</li>`;
    return;
  }
  feeds.forEach(f => {
    const li = document.createElement("li");
    li.className = "feed-item";
    li.innerHTML = `
      <span class="feed-name">${escapeHtml(f.name)}</span>
      <button class="feed-delete-btn" data-id="${escapeHtml(f.id)}">✕</button>
    `;
    li.querySelector(".feed-delete-btn").addEventListener("click", () => {
      CalendarManager.removeFeed(f.id);
      renderConnectedFeeds();
    });
    list.appendChild(li);
  });
}

// Quick Add Global Bar
if (window.DatePicker) DatePicker.attach("quickAddDate", "quickAddDateBtn", { allowTime: true });

function openQuickAdd() {
  // Quick Add lives in the Tasks view, so leave Mail before showing it.
  if (typeof mailIsOpen === "function" && mailIsOpen() && typeof mailClose === "function") {
    mailClose({ silent: true });
  }
  if (currentProject) $("quickAddProject").value = currentProject;
  if (currentTag && !$("quickAddTags").value.trim()) $("quickAddTags").value = currentTag;
  if ((currentView === "today" || currentView === "upcoming") && !$("quickAddDate").value) {
    if (window.DatePicker) {
      DatePicker.setValue("quickAddDate", DatePicker.formatPickerValue(new Date(), false));
    } else {
      $("quickAddDate").value = toLocalDatetimeString(new Date(), false);
    }
  }
  $("quickAdd").classList.remove("hidden");
  $("quickAdd").scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("quickAddInput").focus();
}

$("quickAddBtn").addEventListener("click", openQuickAdd);
$("standardInlineAddBtn").addEventListener("click", openQuickAdd);
$("quickAddCancel").addEventListener("click", () => $("quickAdd").classList.add("hidden"));
$("quickAddSave").addEventListener("click", saveQuickAdd);
$("quickAddInput").addEventListener("keydown", (e) => { if (e.key === "Enter") saveQuickAdd(); });
$("quickAddInput").addEventListener("input", renderSmartPreview);

function saveQuickAdd() {
  const raw = $("quickAddInput").value.trim();
  if (!raw) return;
  const parsed = parseSmartInput(raw);
  const title = parsed.cleanTitle || raw;

  const manualTags = $("quickAddTags").value.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  const tags = [...new Set([...(parsed.tags || []), ...manualTags])];

  const manualDateVal = $("quickAddDate").value;
  let due_at = null, has_time = false;
  if (parsed.dueDate) {
    due_at = parsed.dueDate.toISOString();
    has_time = parsed.hasTime;
  } else if (manualDateVal) {
    if (window.DatePicker) {
      const pv = DatePicker.parsePickerValue(manualDateVal);
      if (pv.date) {
        due_at = pv.date.toISOString();
        has_time = pv.hasTime;
      }
    } else {
      due_at = new Date(manualDateVal).toISOString();
      has_time = true;
    }
  }

  addTask({
    title,
    project: parsed.project || $("quickAddProject").value,
    due_at, has_time,
    priority: parsed.priority || parseInt($("quickAddPriority").value, 10),
    recurrence_rule: parsed.recurrence || $("quickAddRecurrence").value || null,
    tags,
  });

  $("quickAddInput").value = "";
  if (window.DatePicker) DatePicker.setValue("quickAddDate", "");
  else $("quickAddDate").value = "";
  $("quickAddTags").value = "";
  $("quickAddRecurrence").value = "";
  $("quickAddPriority").value = "4";
  $("smartPreview").classList.add("hidden");
  $("quickAdd").classList.add("hidden");
}

$("toggleCompleted").addEventListener("click", () => {
  setShowCompletedTasks(!showCompletedTasks);
});

// ============================================================
// VIEW SWITCHING (sidebar nav items + mobile bottom nav)
// ============================================================
document.querySelectorAll(".nav-item[data-view]").forEach(btn => {
  btn.addEventListener("click", () => {
    switchToView(btn.dataset.view);
    if (window.innerWidth <= 780) $("sidebar").classList.remove("open");
  });
});

// Static favorites (currently Hobby) are tag shortcuts in the sidebar.
document.querySelectorAll(".nav-item[data-favorite]").forEach(btn => {
  btn.addEventListener("click", () => {
    const tag = btn.dataset.favorite;
    switchToView("tag", { tag, label: "@" + tag });
    if (window.innerWidth <= 780) $("sidebar").classList.remove("open");
  });
});

document.querySelectorAll(".mobile-nav-item[data-mobile-view]").forEach(btn => {
  btn.addEventListener("click", () => {
    switchToView(btn.dataset.mobileView);
    $("sidebar").classList.remove("open");
  });
});

const mobileBrowseBtn = $("mobileBrowseBtn");
if (mobileBrowseBtn) {
  mobileBrowseBtn.addEventListener("click", () => {
    $("sidebar").classList.toggle("open");
  });
}

const mobileFab = $("mobileFab");
if (mobileFab) {
  mobileFab.addEventListener("click", openQuickAdd);
}

function updateMobileNavActive() {
  document.querySelectorAll(".mobile-nav-item[data-mobile-view]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.mobileView === currentView && !currentProject && !currentTag && !currentFilter);
  });
}

