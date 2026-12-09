package com.mizusuite.app

object Constants {
    // Paste the SAME values you put in web/config.js
    const val SUPABASE_URL = "https://krhdqranidmepepyuxti.supabase.co"
    const val SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtyaGRxcmFuaWRtZXBlcHl1eHRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkwMDc1NTMsImV4cCI6MjEwNDU4MzU1M30.-EYb39lgDUfe3j1O64Z1mqEJUiuF-yD6wKbGz8TN6x8"

    // The URL where you deployed the web app (e.g. GitHub Pages)
    const val WEB_APP_URL = "https://timbossdap.github.io/mizusuite/web/"

    // Suite tools that have their own launcher icon (see AndroidManifest aliases).
    // Must match the tool names the web app understands in web/js/app-shortcuts.js.
    const val TOOL_EXTRA = "mizusuite_tool"
    val TOOLS = listOf("tasks", "calendar", "mail", "word")

    /** Web app URL that opens straight into [tool]; plain URL when tool is null/null. */
    fun webUrlForTool(tool: String?): String {
        if (tool.isNullOrEmpty() || !TOOLS.contains(tool)) return WEB_APP_URL
        val separator = if (WEB_APP_URL.contains('?')) "&" else "?"
        return "$WEB_APP_URL$separator" + "tool=" + tool
    }

    const val NOTIF_CHANNEL_ID = "task_reminders"
    const val SYNC_WORK_NAME = "task_sync_work"

    // Persistent "next few tasks" summary notification (channel + fixed id).
    const val NOTIF_SUMMARY_CHANNEL_ID = "task_summary"
    const val SUMMARY_NOTIFICATION_ID = 1
}
