// Keyboard shortcuts: 'q' for quick add, Cmd+K / '/' for search, 'Esc' to close, 'G then ...' for navigation
let lastKeyTime = 0;
let pendingKeyG = false;
let pendingKeyO = false;

document.addEventListener("keydown", (e) => {
  const active = document.activeElement;
  const tag = active ? active.tagName : "";
  // Contenteditable is not an INPUT, so the Word editor and any future rich
  // text field would otherwise fire "q" (Quick Add) while the user types.
  const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(tag) || !!(active && active.isContentEditable);

  if (e.key === "Escape") {
    $("quickAdd").classList.add("hidden");
    $("calendarModal").classList.add("hidden");
    $("rescheduleModal").classList.add("hidden");
    $("displayDropdown").classList.add("hidden");
    closeSearch();
    closeTaskEdit();
    closeSettings();
    closeProfileDropdown();
    return;
  }

  if (inInput) return;

  // The full-screen Word editor owns its own keys (Vim, Alt+Q, find). Global
  // navigation must not fire from its toolbar buttons either.
  const wordPage = document.getElementById("wordPage");
  if (wordPage && !wordPage.classList.contains("hidden")) return;

  if (e.key === "q") {
    e.preventDefault();
    openQuickAdd();
    return;
  }

  if (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key === "k")) {
    e.preventDefault();
    openSearch();
    return;
  }

  const now = Date.now();

  // Handle "O then S" (Settings), "O then P" (Profile/Account)
  if (e.key.toLowerCase() === "o") {
    pendingKeyO = true;
    pendingKeyG = false;
    lastKeyTime = now;
    return;
  }

  if (pendingKeyO && now - lastKeyTime < 1200) {
    pendingKeyO = false;
    const k = e.key.toLowerCase();
    if (k === "s") {
      e.preventDefault();
      openSettings("notifications");
      return;
    } else if (k === "p") {
      e.preventDefault();
      openSettings("account");
      return;
    }
  } else {
    pendingKeyO = false;
  }

  // Handle "G then H", "G then I", "G then A", etc.
  if (e.key.toLowerCase() === "g") {
    pendingKeyG = true;
    pendingKeyO = false;
    lastKeyTime = now;
    return;
  }

  if (pendingKeyG && now - lastKeyTime < 1200) {
    pendingKeyG = false;
    const k = e.key.toLowerCase();
    const goRoutes = {
      h: ["upcoming", "Upcoming"],
      u: ["upcoming", "Upcoming"],
      i: ["inbox", "Tasks"],
      t: ["today", "Today"],
      v: ["filters", "Filters & Labels"],
      a: ["reporting", "Reporting"],
      c: ["calendar", "Calendar"],
    };
    if (k === "w") {
      e.preventDefault();
      if (typeof openWordEditor === "function") openWordEditor();
      return;
    }
    if (goRoutes[k]) {
      e.preventDefault();
      const [view, label] = goRoutes[k];
      switchToView(view, { label });
    }
  } else {
    pendingKeyG = false;
  }
});

