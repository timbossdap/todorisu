package com.yourname.todolist

import android.content.Context
import org.json.JSONObject

object TokenStore {
    private const val PREFS = "tasks_prefs"

    fun save(context: Context, accessToken: String, refreshToken: String, userId: String, expiresAt: Long = 0L) {
        prefs(context).edit()
            .putString("access_token", accessToken)
            .putString("refresh_token", refreshToken)
            .putString("user_id", userId)
            .putLong("expires_at", expiresAt)
            .apply()
    }

    fun clear(context: Context) {
        prefs(context).edit().clear().apply()
    }

    fun accessToken(context: Context) = prefs(context).getString("access_token", null)
    fun refreshToken(context: Context) = prefs(context).getString("refresh_token", null)
    fun userId(context: Context) = prefs(context).getString("user_id", null)
    fun expiresAt(context: Context) = prefs(context).getLong("expires_at", 0L)

    fun updateAccessToken(context: Context, accessToken: String, refreshToken: String, expiresAt: Long) {
        prefs(context).edit()
            .putString("access_token", accessToken)
            .putString("refresh_token", refreshToken)
            .putLong("expires_at", expiresAt)
            .apply()
    }

    /** JSON handed to the WebView so it can adopt tokens refreshed in the background. */
    fun sessionJson(context: Context): String {
        val access = accessToken(context) ?: return ""
        val refresh = refreshToken(context) ?: return ""
        val userId = userId(context) ?: return ""
        return JSONObject()
            .put("accessToken", access)
            .put("refreshToken", refresh)
            .put("userId", userId)
            .put("expiresAt", expiresAt(context))
            .toString()
    }

    // Track which task IDs currently have a scheduled alarm, so SyncWorker
    // can cancel ones that were completed/deleted/rescheduled elsewhere.
    fun scheduledTaskIds(context: Context): Set<String> =
        prefs(context).getStringSet("scheduled_ids", emptySet()) ?: emptySet()

    fun saveScheduledTaskIds(context: Context, ids: Set<String>) {
        prefs(context).edit().putStringSet("scheduled_ids", ids).apply()
    }

    fun notificationsEnabled(context: Context): Boolean =
        prefs(context).getBoolean("notifications_enabled", true)

    fun setNotificationsEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean("notifications_enabled", enabled).apply()
    }

    /** Ring reminders on the alarm stream even when the phone is silent. */
    fun bypassSilentEnabled(context: Context): Boolean =
        prefs(context).getBoolean("bypass_silent", false)

    fun setBypassSilentEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean("bypass_silent", enabled).apply()
    }

    /**
     * Selected alarm sound. Null means the system default alarm, an empty
     * string means deliberately silent, anything else is a ringtone URI.
     */
    fun alarmSoundUri(context: Context): String? =
        prefs(context).getString("alarm_sound_uri", null)

    fun setAlarmSoundUri(context: Context, uri: String) {
        prefs(context).edit().putString("alarm_sound_uri", uri).apply()
    }

    /**
     * The WebView is the owner of the Supabase session while the app is in
     * front. Use a timestamp rather than a boolean so a process kill can't
     * leave the worker thinking the app is still open.
     */
    fun setForeground(context: Context, foreground: Boolean) {
        prefs(context).edit()
            .putLong("foreground_at", if (foreground) System.currentTimeMillis() else 0L)
            .apply()
    }

    fun isForeground(context: Context): Boolean {
        val at = prefs(context).getLong("foreground_at", 0L)
        return at > 0 && System.currentTimeMillis() - at < 5 * 60 * 1000L
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
