package com.yourname.todolist

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class TaskDto(
    val id: String,
    val title: String,
    val dueAt: String?,
    val reminderAt: String?,
    val reminderMinutesBefore: Int,
    val completed: Boolean
)

data class RefreshResult(val accessToken: String, val refreshToken: String, val expiresAt: Long)

object SupabaseApi {

    private const val TIMEOUT_MS = 10_000

    /** Exchanges a refresh token for a fresh access token. Returns null on failure. */
    fun refreshAccessToken(refreshToken: String): RefreshResult? {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("${Constants.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                setRequestProperty("apikey", Constants.SUPABASE_ANON_KEY)
                setRequestProperty("Content-Type", "application/json")
                doOutput = true
            }
            val payload = JSONObject().put("refresh_token", refreshToken).toString()
            conn.outputStream.use { it.write(payload.toByteArray()) }

            if (conn.responseCode != 200) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val expiresIn = json.optLong("expires_in", 3600L)
            RefreshResult(
                json.getString("access_token"),
                json.getString("refresh_token"),
                System.currentTimeMillis() + expiresIn * 1000L
            )
        } catch (e: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Fetches this user's next incomplete tasks for the persistent summary
     * notification - soonest due date first, tasks with no due date last.
     */
    fun fetchUpcomingTasks(accessToken: String, userId: String, limit: Int = 5): List<TaskDto>? {
        val query = "?user_id=eq.$userId&completed=eq.false" +
            "&select=id,title,due_at,reminder_at,reminder_minutes_before,completed" +
            "&order=due_at.asc.nullslast&limit=$limit"
        val withReminder = fetchTasks(accessToken, query)
        if (withReminder != null) return withReminder

        val legacyQuery = "?user_id=eq.$userId&completed=eq.false" +
            "&select=id,title,due_at,reminder_minutes_before,completed" +
            "&order=due_at.asc.nullslast&limit=$limit"
        return fetchTasks(accessToken, legacyQuery)
    }

    /**
     * Fetches incomplete tasks that have either a due date or a custom
     * reminder. Older databases without `reminder_at` fall back to the
     * due-date-only query instead of returning nothing.
     */
    /** Returns null when the request failed (as opposed to a genuinely empty list). */
    fun fetchDueTasks(accessToken: String, userId: String): List<TaskDto>? {
        val query = "?user_id=eq.$userId&completed=eq.false" +
            "&or=(due_at.not.is.null,reminder_at.not.is.null)" +
            "&select=id,title,due_at,reminder_at,reminder_minutes_before,completed"
        val withReminder = fetchTasks(accessToken, query)
        if (withReminder != null) return withReminder

        val legacyQuery = "?user_id=eq.$userId&completed=eq.false&due_at=not.is.null" +
            "&select=id,title,due_at,reminder_minutes_before,completed"
        return fetchTasks(accessToken, legacyQuery)
    }

    private fun fetchTasks(accessToken: String, query: String): List<TaskDto>? {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("${Constants.SUPABASE_URL}/rest/v1/tasks$query")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                setRequestProperty("apikey", Constants.SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $accessToken")
            }

            if (conn.responseCode != 200) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val arr = JSONArray(body)
            val results = mutableListOf<TaskDto>()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                results.add(
                    TaskDto(
                        id = o.getString("id"),
                        title = o.getString("title"),
                        dueAt = if (o.isNull("due_at")) null else o.getString("due_at"),
                        reminderAt = if (o.isNull("reminder_at")) null else o.getString("reminder_at"),
                        reminderMinutesBefore = o.optInt("reminder_minutes_before", 0),
                        completed = o.optBoolean("completed", false)
                    )
                )
            }
            results
        } catch (e: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }
}
