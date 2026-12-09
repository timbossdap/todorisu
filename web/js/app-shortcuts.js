/* app-shortcuts.js — open one suite tool straight from a launch URL.
 *
 * Android ships a launcher icon per tool (see the activity-alias entries in
 * app/src/main/AndroidManifest.xml). A cold start from one of those loads the
 * page with ?tool=mail (or #mail, or a mizusuite://mail deep link the native
 * side forwards as the same parameter). A warm start calls
 * window.mizusuiteOpenTool("mail") through the WebView instead of reloading.
 *
 * The launch tool is held until the app is actually on screen: the login screen
 * still comes first, and the pending tool opens right after sign-in.
 */
(function () {
  "use strict";

  var TOOLS = ["tasks", "calendar", "mail", "word"];
  var pendingTool = null;
  var observer = null;

  function appEl() {
    return document.getElementById("app");
  }

  function appReady() {
    var app = appEl();
    return !!app && !app.classList.contains("hidden") && typeof window.switchToView === "function";
  }

  /* ---------- reading the launch request ---------- */

  function toolFromLocation() {
    var tool = null;
    try {
      var params = new URLSearchParams(location.search);
      tool = (params.get("tool") || "").toLowerCase();
      if (!tool && location.hash) {
        tool = location.hash.replace(/^#\/?/, "").split(/[?&]/)[0].toLowerCase();
      }
    } catch (err) {
      return null;
    }
    if (TOOLS.indexOf(tool) === -1) return null;

    // Consume the request so a reload, a bookmark or an in-app navigation does
    // not pull the user back into that tool.
    try {
      var url = new URL(location.href);
      url.searchParams.delete("tool");
      if (url.hash) url.hash = "";
      history.replaceState(null, "", url.pathname + url.search);
    } catch (err) {
      /* file:// or a WebView that refuses history changes: harmless */
    }
    return tool;
  }

  /* ---------- opening a tool ---------- */

  function openTool(tool) {
    if (TOOLS.indexOf(tool) === -1) return false;
    var app = appEl();
    try {
      if (tool === "mail" && typeof window.mailOpen === "function") {
        window.mailOpen();
        return true;
      }
      if (tool === "calendar" && typeof window.calendarOpen === "function") {
        window.calendarOpen();
        return true;
      }
      if (tool === "word" && typeof window.openWordEditor === "function") {
        window.openWordEditor();
        return true;
      }
      if (tool === "tasks") {
        if (typeof window.closeWordEditor === "function" && window.WordEditor && window.WordEditor.isOpen()) {
          window.closeWordEditor();
        }
        if (typeof window.mailClose === "function" && app && app.classList.contains("mail-open")) {
          window.mailClose({ silent: true });
        }
        if (typeof window.switchToView === "function") {
          window.switchToView("inbox", { label: "Tasks" });
        }
        return true;
      }
    } catch (err) {
      console.warn("Opening the " + tool + " shortcut failed:", err);
      return false;
    }
    return false;
  }

  /**
   * Public entry point. Returns true when the tool opened right away, false
   * when it is waiting for the app to come on screen (the native side uses
   * that answer to decide whether it needs to reload the page).
   */
  window.mizusuiteOpenTool = function (tool) {
    var name = String(tool || "").toLowerCase();
    if (TOOLS.indexOf(name) === -1) return false;
    if (!appReady()) {
      pendingTool = name;
      waitForApp();
      return false;
    }
    pendingTool = null;
    // Let the current frame paint before switching, so the tap feels instant.
    setTimeout(function () {
      openTool(name);
    }, 0);
    return true;
  };

  /* ---------- waiting for sign-in ---------- */

  function flush() {
    if (!pendingTool || !appReady()) return;
    var tool = pendingTool;
    pendingTool = null;
    stopWaiting();
    setTimeout(function () {
      openTool(tool);
    }, 60);
  }

  function stopWaiting() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function waitForApp() {
    var app = appEl();
    if (app && !observer && typeof MutationObserver === "function") {
      observer = new MutationObserver(function () {
        if (appReady()) flush();
      });
      observer.observe(app, { attributes: true, attributeFilter: ["class"] });
    }
    // Also check on a short timer: onSignedIn only toggles the class, but a
    // cached render can finish later than the class change.
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (appReady()) flush();
      if (!pendingTool || tries > 150) clearInterval(timer); // 30s at 200ms
    }, 200);
  }

  /* ---------- wiring ---------- */

  var initial = toolFromLocation();
  if (initial) {
    pendingTool = initial;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", waitForApp);
    } else {
      waitForApp();
    }
  }

  // A hash-only change (mizusuite://mail while the page is already open, or a
  // typed #calendar) switches tools without a reload.
  window.addEventListener("hashchange", function () {
    var tool = toolFromLocation();
    if (tool) window.mizusuiteOpenTool(tool);
  });
})();
