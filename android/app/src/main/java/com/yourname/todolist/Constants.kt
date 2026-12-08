package com.yourname.todolist

object Constants {
    // Paste the SAME values you put in web/config.js
    const val SUPABASE_URL = "https://krhdqranidmepepyuxti.supabase.co"
    const val SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtyaGRxcmFuaWRtZXBlcHl1eHRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkwMDc1NTMsImV4cCI6MjEwNDU4MzU1M30.-EYb39lgDUfe3j1O64Z1mqEJUiuF-yD6wKbGz8TN6x8"

    // The URL where you deployed the web app (e.g. GitHub Pages)
    const val WEB_APP_URL = "https://timbossdap.github.io/mizusuite/web/"

    const val NOTIF_CHANNEL_ID = "task_reminders"
    const val SYNC_WORK_NAME = "task_sync_work"

    // Persistent "next few tasks" summary notification (channel + fixed id).
    const val NOTIF_SUMMARY_CHANNEL_ID = "task_summary"
    const val SUMMARY_NOTIFICATION_ID = 1
}
