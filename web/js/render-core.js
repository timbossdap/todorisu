// ============================================================
// RENDER MAIN VIEWS
// ============================================================
function render() {
  document.querySelectorAll(".nav-item[data-view]").forEach(b =>
    b.classList.toggle("active", b.dataset.view === currentView && !currentProject && !currentTag && !currentFilter));
  document.querySelectorAll(".nav-item[data-favorite]").forEach(b =>
    b.classList.toggle("active", currentView === "tag" && !!currentTag && sameTag(currentTag, b.dataset.favorite)));
  if (typeof updateMobileNavActive === "function") updateMobileNavActive();

  // Today & Tasks count badges
  const todayCount = tasks.filter(t => !t.completed && (isToday(t.due_at) || isOverdue(t.due_at))).length;
  $("countToday").textContent = todayCount || "";
  const inboxCount = tasks.filter(t => !t.completed && (t.project || "Inbox") === "Inbox").length;
  $("countInbox").textContent = inboxCount || "";
  $("todayIconDay").textContent = new Date().getDate();

  // Populate projects list
  const projectList = $("projectList");
  projectList.innerHTML = "";
  const projColors = ["#dc4c3e", "#2196f3", "#4caf50", "#ff9800", "#9c27b0", "#009688"];
  getProjects().forEach((p, idx) => {
    const btn = document.createElement("button");
    btn.className = "nav-item project-item" + (currentProject === p ? " active" : "");
    const color = projColors[idx % projColors.length];
    btn.innerHTML = `<span class="project-dot" style="background:${color}"></span><span class="nav-label">${escapeHtml(p)}</span>`;
    btn.title = "Right-click for rename or delete";
    btn.addEventListener("click", () => {
      switchToView("project", { project: p, label: p });
    });
    if (typeof bindItemContextMenu === "function") {
      bindItemContextMenu(btn, () => projectMenuItems(p));
    }
    projectList.appendChild(btn);
  });

  // Populate tags list. Custom labels are shown even before a task uses them,
  // so every label in Filters & Labels has a working sidebar shortcut.
  const tagList = $("tagList");
  tagList.innerHTML = "";
  const sidebarTags = [];
  const seenTags = new Set();
  [...customLabels, ...getTags()].forEach(tag => {
    const key = String(tag || "").toLowerCase();
    if (!key || seenTags.has(key)) return;
    seenTags.add(key);
    sidebarTags.push(tag);
  });
  sidebarTags.sort((a, b) => a.localeCompare(b));
  sidebarTags.forEach(tag => {
    const btn = document.createElement("button");
    btn.className = "nav-item project-item" + (sameTag(currentTag, tag) ? " active" : "");
    btn.innerHTML = `<span class="nav-label">@${escapeHtml(tag)}</span>`;
    btn.title = "Right-click for rename or delete";
    btn.addEventListener("click", () => {
      switchToView("tag", { tag, label: "@" + tag });
    });
    if (typeof bindItemContextMenu === "function") {
      bindItemContextMenu(btn, () => tagMenuItems(tag));
    }
    tagList.appendChild(btn);
  });

  // Populate quick add projects
  const qp = $("quickAddProject");
  qp.innerHTML = `<option value="Inbox">Tasks</option>` + getProjects().map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");

  // Switch view containers
  const isReporting = currentView === "reporting";
  const isCalendar = currentView === "calendar";
  $("displayBtn").classList.toggle("hidden", isReporting || isCalendar);
  $("exportBtn").classList.toggle("hidden", !isReporting);

  const allViewElements = ["upcomingView", "standardTaskView", "reportingView", "filtersView", "calendarView"];
  allViewElements.forEach(id => {
    const el = $(id);
    if (el) el.classList.add("hidden");
  });

  const todayTasks = tasks.filter(t => {
    if (!t.due_at) return false;
    const d = new Date(t.due_at);
    const now = new Date();
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  });
  const todayCompleted = todayTasks.filter(t => t.completed).length;
  const dailyGoal = parseInt(localStorage.getItem("tasks_daily_goal") || "5", 10) || 5;
  const menuGoalSub = $("menuUserTasksCount");
  if (menuGoalSub) {
    menuGoalSub.textContent = `${todayCompleted}/${dailyGoal} tasks`;
  }

  if (currentView === "upcoming") {
    $("upcomingView").classList.remove("hidden");
    renderUpcomingView();
  } else if (currentView === "reporting") {
    $("reportingView").classList.remove("hidden");
    renderReportingView();
  } else if (currentView === "filters") {
    $("filtersView").classList.remove("hidden");
    renderFiltersView();
  } else if (currentView === "calendar") {
    $("calendarView").classList.remove("hidden");
    renderCalendarView();
  } else {
    $("standardTaskView").classList.remove("hidden");
    renderStandardView();
  }

  // Calendar is the fourth rail app: give it the full width without the Tasks
  // sidebar and light up its rail icon, then hand the icon back to Tasks.
  const appShell = $("app");
  if (appShell) {
    appShell.classList.toggle("calendar-open", isCalendar);
    if (isCalendar) {
      if (typeof calendarActivateRail === "function") calendarActivateRail();
    } else if (typeof calendarDeactivateRail === "function") {
      calendarDeactivateRail();
    }
  }
}
