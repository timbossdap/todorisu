// ============================================================
// SIDEBAR COLLAPSE / BURGER MENU
// ============================================================
$("sidebarCollapseBtn").addEventListener("click", () => {
  if (window.innerWidth > 780) {
    // Desktop: toggle .sidebar-collapsed on #app, show/hide burger
    const app = $("app");
    const collapsed = app.classList.toggle("sidebar-collapsed");
    $("menuBtn").classList.toggle("hidden", !collapsed);
  } else {
    // Mobile: close the drawer
    $("sidebar").classList.remove("open");
  }
});

$("menuBtn").addEventListener("click", () => {
  if (window.innerWidth > 780) {
    // Desktop: expand sidebar back
    $("app").classList.remove("sidebar-collapsed");
    $("menuBtn").classList.add("hidden");
  } else {
    // Mobile: open drawer
    $("sidebar").classList.toggle("open");
  }
});


// ============================================================
// SIDEBAR VIEW ORDER (drag a view to reorder it)
// ============================================================
// The order lives in localStorage so the Word tab can sit anywhere the user
// drops it. Without a saved order the markup order is used: Tasks, Word, Today,
// Upcoming, Filters & Labels, Reporting.
const NAV_ORDER_KEY = "tasks_nav_order";
let navDragKey = null;
let navDragMoved = false;

function navViewItems() {
  return [...document.querySelectorAll("#viewNavList > .nav-item[data-nav-key]")];
}

function navSaveOrder() {
  try {
    localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(navViewItems().map((item) => item.dataset.navKey)));
  } catch (e) {}
}

function navApplyOrder() {
  const list = $("viewNavList");
  if (!list) return;
  let saved = [];
  try {
    saved = JSON.parse(localStorage.getItem(NAV_ORDER_KEY) || "[]");
  } catch (e) {
    saved = [];
  }
  if (!Array.isArray(saved) || !saved.length) return;
  const items = navViewItems();
  const byKey = new Map(items.map((item) => [item.dataset.navKey, item]));
  const ordered = [];
  saved.forEach((key) => {
    const item = byKey.get(key);
    if (item) {
      ordered.push(item);
      byKey.delete(key);
    }
  });
  byKey.forEach((item) => ordered.push(item));
  ordered.forEach((item) => list.appendChild(item));
}

function navWireDrag() {
  navViewItems().forEach((item) => {
    item.addEventListener("dragstart", (event) => {
      navDragKey = item.dataset.navKey;
      navDragMoved = false;
      item.classList.add("dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", navDragKey);
      }
    });

    item.addEventListener("dragover", (event) => {
      if (!navDragKey) return;
      event.preventDefault();
      const dragged = navViewItems().find((entry) => entry.dataset.navKey === navDragKey);
      if (!dragged || dragged === item) return;
      navDragMoved = true;
      const rect = item.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      if (after) item.after(dragged);
      else item.before(dragged);
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });

    item.addEventListener("drop", (event) => {
      if (!navDragKey) return;
      event.preventDefault();
      navSaveOrder();
    });

    item.addEventListener("dragend", () => {
      item.classList.remove("dragging");
      document.querySelectorAll("#viewNavList .nav-item.drag-over").forEach((el) => el.classList.remove("drag-over"));
      navSaveOrder();
      if (navDragMoved) {
        // The drag ends with a click on the row; keep it from opening the view.
        item.classList.add("dragged");
        setTimeout(() => item.classList.remove("dragged"), 250);
      }
      navDragKey = null;
      navDragMoved = false;
    });
  });
}

// A drag that reorders a row must not also activate that row on release.
const navList = $("viewNavList");
if (navList) {
  navList.addEventListener("click", (event) => {
    if (!event.target.closest(".nav-item.dragged")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

navApplyOrder();
navWireDrag();
