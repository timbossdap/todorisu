// ============================================================
// PROJECTS, TAGS & ITEM CONTEXT MENUS
// ============================================================
// Projects are names on tasks, so a project with no tasks only exists in the
// sidebar because it is listed in localStorage. Tags work the same way through
// customLabels. Deleting a project never deletes its tasks: they move to Tasks
// (Inbox), which matches what a folder removal should do.

const CUSTOM_PROJECTS_KEY = "tasks_custom_projects";
const CUSTOM_LABELS_KEY = "tasks_custom_labels";
const MIZUKANVAS_TARGET_KEY = "tasks_mizukanvas_project";

function saveCustomProjects() {
  try {
    localStorage.setItem(CUSTOM_PROJECTS_KEY, JSON.stringify(customProjects));
  } catch (_) {}
}

function saveCustomLabels() {
  try {
    localStorage.setItem(CUSTOM_LABELS_KEY, JSON.stringify(customLabels));
  } catch (_) {}
}

function normalizeItemName(value) {
  return String(value || "").trim().replace(/^#/, "").replace(/^@/, "");
}

function syncTaskChanges() {
  render();
  if (typeof requestNativeSync === "function") requestNativeSync();
  if (currentUser) {
    syncPendingTasks().catch((error) => console.warn("Failed to sync project/tag change:", error));
  }
}

// ---------- Custom projects ----------

function projectExists(name) {
  const key = String(name || "").trim().toLowerCase();
  return getProjects().some(p => p.toLowerCase() === key);
}

function createProjectFlow() {
  const raw = prompt("New project name:");
  const name = normalizeItemName(raw);
  if (!name) return;
  if (name.toLowerCase() === "inbox" || name.toLowerCase() === "tasks") {
    alert("“Tasks” is the default project and cannot be created again.");
    return;
  }
  if (projectExists(name)) {
    alert(`A project called “${name}” already exists.`);
    return;
  }
  customProjects.push(name);
  saveCustomProjects();
  render();
  switchToView("project", { project: name, label: name });
}

async function renameProject(oldName) {
  const raw = prompt(`Rename project “${oldName}” to:`, oldName);
  if (raw === null) return;
  const name = normalizeItemName(raw);
  if (!name || name === oldName) return;
  if (name.toLowerCase() === "inbox" || name.toLowerCase() === "tasks") {
    alert("That name is reserved for the default project.");
    return;
  }
  const clash = getProjects().find(p => p.toLowerCase() === name.toLowerCase() && p !== oldName);
  if (clash) {
    alert(`A project called “${clash}” already exists.`);
    return;
  }

  let changed = false;
  tasks.forEach(task => {
    if ((task.project || "Inbox") === oldName) {
      task.project = name;
      queueTaskUpdate(task, { project: name });
      changed = true;
    }
  });

  customProjects = customProjects.map(p => p === oldName ? name : p);
  if (!customProjects.includes(name) && !tasks.some(t => (t.project || "Inbox") === name)) {
    customProjects.push(name);
  }
  saveCustomProjects();
  if (changed) persistTasks();
  if (currentProject === oldName) currentProject = name;
  if (getMizukanvasTargetProject() === oldName) setMizukanvasTargetProject(name);
  if (!changed) {
    render();
    return;
  }
  syncTaskChanges();
}

async function deleteProject(name) {
  const affected = tasks.filter(t => (t.project || "Inbox") === name);
  const message = affected.length
    ? `Delete project “${name}”?\n\n${affected.length} task${affected.length === 1 ? "" : "s"} will move to Tasks.`
    : `Delete project “${name}”?`;
  if (!confirm(message)) return;

  tasks.forEach(task => {
    if ((task.project || "Inbox") === name) {
      task.project = "Inbox";
      queueTaskUpdate(task, { project: "Inbox" });
    }
  });
  customProjects = customProjects.filter(p => p !== name);
  saveCustomProjects();
  persistTasks();
  if (getMizukanvasTargetProject() === name) setMizukanvasTargetProject("");

  if (currentProject === name) {
    switchToView("inbox", { label: "Tasks" });
  } else {
    syncTaskChanges();
  }
}

// ---------- Tags ----------

async function renameTag(oldTag) {
  const raw = prompt(`Rename tag “@${oldTag}” to:`, oldTag);
  if (raw === null) return;
  const name = normalizeItemName(raw);
  if (!name || sameTag(name, oldTag)) return;
  const clash = [...customLabels, ...getTags()].find(tag => sameTag(tag, name) && !sameTag(tag, oldTag));
  if (clash) {
    alert(`A tag called “@${clash}” already exists.`);
    return;
  }

  let changed = false;
  tasks.forEach(task => {
    if (!taskHasTag(task, oldTag)) return;
    const next = [];
    (task.tags || []).forEach(tag => {
      const value = sameTag(tag, oldTag) ? name : tag;
      if (!next.some(existing => sameTag(existing, value))) next.push(value);
    });
    task.tags = next;
    queueTaskUpdate(task, { tags: next });
    changed = true;
  });

  customLabels = customLabels.map(tag => sameTag(tag, oldTag) ? name : tag);
  customLabels = customLabels.filter((tag, index) =>
    customLabels.findIndex(other => sameTag(other, tag)) === index);
  saveCustomLabels();
  if (changed) persistTasks();
  if (sameTag(currentTag, oldTag)) currentTag = name;
  if (!changed) {
    render();
    return;
  }
  syncTaskChanges();
}

async function deleteTag(name) {
  const affected = tasks.filter(t => taskHasTag(t, name));
  const message = affected.length
    ? `Delete tag “@${name}”?\n\nIt will be removed from ${affected.length} task${affected.length === 1 ? "" : "s"}.`
    : `Delete tag “@${name}”?`;
  if (!confirm(message)) return;

  tasks.forEach(task => {
    if (!taskHasTag(task, name)) return;
    task.tags = (task.tags || []).filter(tag => !sameTag(tag, name));
    queueTaskUpdate(task, { tags: task.tags });
  });
  customLabels = customLabels.filter(tag => !sameTag(tag, name));
  saveCustomLabels();
  persistTasks();
  if (sameTag(currentTag, name)) {
    switchToView("inbox", { label: "Tasks" });
    return;
  }
  syncTaskChanges();
}

// ---------- Context menu ----------

let itemContextMenuEl = null;

function closeItemContextMenu() {
  if (itemContextMenuEl && itemContextMenuEl.parentNode) itemContextMenuEl.remove();
  itemContextMenuEl = null;
}

function openItemContextMenu(x, y, items) {
  closeItemContextMenu();
  const menu = document.createElement("div");
  menu.id = "itemContextMenu";
  menu.className = "item-context-menu";
  menu.setAttribute("role", "menu");

  items.forEach(item => {
    if (item.separator) {
      const line = document.createElement("div");
      line.className = "item-context-separator";
      menu.appendChild(line);
      return;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "item-context-item" + (item.danger ? " danger" : "");
    button.textContent = item.label;
    button.setAttribute("role", "menuitem");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      closeItemContextMenu();
      item.action();
    });
    menu.appendChild(button);
  });

  menu.style.left = "0px";
  menu.style.top = "0px";
  document.body.appendChild(menu);
  itemContextMenuEl = menu;

  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = left + "px";
  menu.style.top = top + "px";
}

document.addEventListener("pointerdown", (event) => {
  if (itemContextMenuEl && !itemContextMenuEl.contains(event.target)) closeItemContextMenu();
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeItemContextMenu();
});
window.addEventListener("scroll", closeItemContextMenu, true);
window.addEventListener("resize", closeItemContextMenu);

/** Attach right-click (and touch long-press) actions to a sidebar row. */
function bindItemContextMenu(element, buildItems) {
  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openItemContextMenu(event.clientX, event.clientY, buildItems());
  });

  // Long-press is the touch equivalent of a right click.
  let timer = null;
  const start = (event) => {
    if (event.touches && event.touches.length > 1) return;
    const touch = event.touches ? event.touches[0] : event;
    timer = setTimeout(() => {
      timer = null;
      openItemContextMenu(touch.clientX, touch.clientY, buildItems());
    }, 550);
  };
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  element.addEventListener("touchstart", start, { passive: true });
  element.addEventListener("touchend", cancel);
  element.addEventListener("touchmove", cancel, { passive: true });
  element.addEventListener("touchcancel", cancel);
}

function projectMenuItems(name) {
  return [
    { label: "Open project", action: () => switchToView("project", { project: name, label: name }) },
    { label: "Rename project", action: () => renameProject(name) },
    { label: "New project", action: createProjectFlow },
    { separator: true },
    { label: "Delete project", danger: true, action: () => deleteProject(name) },
  ];
}

function tagMenuItems(name) {
  return [
    { label: "Open tag", action: () => switchToView("tag", { tag: name, label: "@" + name }) },
    { label: "Rename tag", action: () => renameTag(name) },
    { separator: true },
    { label: "Delete tag", danger: true, action: () => deleteTag(name) },
  ];
}

// ---------- Mizukanvas destination project ----------

function getMizukanvasTargetProject() {
  try {
    return localStorage.getItem(MIZUKANVAS_TARGET_KEY) || "";
  } catch (_) {
    return "";
  }
}

function rememberMizukanvasTargetProject(value) {
  try {
    localStorage.setItem(MIZUKANVAS_TARGET_KEY, value);
  } catch (_) {}
}

/** Read the account's Canvas destination from Supabase and mirror it locally. */
async function loadMizukanvasTargetProject() {
  const local = getMizukanvasTargetProject();
  if (!currentUser) return local;
  try {
    const { data, error } = await sb
      .from("mizukanvas_settings")
      .select("target_project")
      .eq("user_id", currentUser.id)
      .maybeSingle();
    if (!error && data && typeof data.target_project === "string") {
      const value = data.target_project.trim();
      rememberMizukanvasTargetProject(value);
      return value;
    }
  } catch (_) {}
  return local;
}

/**
 * Set the project every Canvas capture is filed into. An empty value keeps the
 * old behaviour: one project per Canvas course.
 */
async function setMizukanvasTargetProject(value) {
  const clean = String(value || "").trim();
  rememberMizukanvasTargetProject(clean);
  if (!currentUser) return { ok: true, localOnly: true };
  try {
    const { error } = await sb.from("mizukanvas_settings").upsert({
      user_id: currentUser.id,
      target_project: clean,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    if (error) return { ok: false, message: error.message };
    return { ok: true };
  } catch (error) {
    return { ok: false, message: (error && error.message) || String(error) };
  }
}

// ---------- Wiring ----------

const addProjectBtn = $("addProjectBtn");
if (addProjectBtn) addProjectBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  createProjectFlow();
});
