package com.yourname.todolist

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import java.time.Instant
import java.time.OffsetDateTime

/**
 * Runs periodically (via WorkManager) and right after boot / sign-in.
 * Pulls tasks with due dates or custom reminders from Supabase directly
 * (independent of the WebView) and schedules exact native alarms.
 * This is what makes reminders survive the browser/app being closed.
 */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    // Schedule up to a week ahead. WorkManager keeps refreshing this list and
    // cancels alarms that are no longer relevant.
    private val LOOKAHEAD_MS = 7L * 24 * 60 * 60 * 1000

    override suspend fun doWork(): Result {
        val ctx = applicationContext

        if (!TokenStore.notificationsEnabled(ctx)) {
            cancelAllScheduledAlarms(ctx)
            NotificationHelper.cancelSummaryNotification(ctx)
            return Result.success()
        }

        var accessToken = TokenStore.accessToken(ctx) ?: return Result.success()
        val refreshToken = TokenStore.refreshToken(ctx) ?: return Result.success()
        val userId = TokenStore.userId(ctx) ?: return Result.success()

        val now = System.currentTimeMillis()
        val expiresAt = TokenStore.expiresAt(ctx)
        val expiringSoon = expiresAt <= 0L || expiresAt - now < 2 * 60 * 1000L

        if (expiringSoon) {
            // While the WebView is in front it owns the Supabase session and
            // pushes fresh tokens through AndroidBridge. Refreshing here at
            // the same time would rotate the refresh token out from under it.
            if (!TokenStore.isForeground(ctx)) {
                val refreshed = SupabaseApi.refreshAccessToken(refreshToken)
                if (refreshed != null) {
                    accessToken = refreshed.accessToken
                    TokenStore.updateAccessToken(
                        ctx,
                        refreshed.accessToken,
                        refreshed.refreshToken,
                        refreshed.expiresAt
                    )
                } else if (expiresAt <= now) {
                    return Result.success()
                }
            } else if (expiresAt <= now) {
                return Result.success()
            }
        }

        // A failed request must not look like "no tasks": that would cancel
        // alarms and overwrite the summary with an empty state.
        val tasks = SupabaseApi.fetchDueTasks(accessToken, userId) ?: return Result.retry()
        val previouslyScheduled = TokenStore.scheduledTaskIds(ctx).toMutableSet()
        val nowScheduled = mutableSetOf<String>()

        for (task in tasks) {
            val dueMillis = parseIso(task.dueAt)
            val reminderMillis = parseIso(task.reminderAt)
            val minutes = task.reminderMinutesBefore

            // -1 means the user explicitly turned reminders off for this task.
            if (reminderMillis == null && minutes < 0) continue

            val triggerAt = when {
                reminderMillis != null -> reminderMillis
                dueMillis != null -> dueMillis - minutes * 60_000L
                else -> null
            } ?: continue

            var notifyAt = triggerAt
            if (notifyAt < now) {
                // Missed the reminder while the app was closed. If the task is
                // still due in the future, fall back to the due time;
                // otherwise there is nothing useful left to send.
                if (dueMillis != null && dueMillis > now) notifyAt = dueMillis
                else continue
            }
            if (notifyAt - now > LOOKAHEAD_MS) continue

            scheduleAlarm(ctx, task.id, task.title, notifyAt)
            nowScheduled.add(task.id)
        }

        // Cancel alarms for tasks that were scheduled before but are no
        // longer due-soon (completed, deleted, or edited elsewhere).
        for (staleId in previouslyScheduled - nowScheduled) {
            cancelAlarm(ctx, staleId)
        }

        TokenStore.saveScheduledTaskIds(ctx, nowScheduled)

        // Refresh the persistent "next few tasks" notification every time we
        // sync, so it never goes stale even if the app is closed for days.
        val upcoming = SupabaseApi.fetchUpcomingTasks(accessToken, userId)
        if (upcoming != null) NotificationHelper.updateSummaryNotification(ctx, upcoming)

        return Result.success()
    }

    private fun scheduleAlarm(context: Context, taskId: String, title: String, triggerAt: Long) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            putExtra("taskId", taskId)
            putExtra("title", title)
        }
        val pendingIntent = PendingIntent.getBroadcast(
            context, taskId.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        if (canExact) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent)
        } else {
            // Fallback if the user hasn't granted exact-alarm permission:
            // still fires, just with some system-controlled slack.
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent)
        }
    }

    private fun cancelAlarm(context: Context, taskId: String) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java)
        val pendingIntent = PendingIntent.getBroadcast(
            context, taskId.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pendingIntent)
    }

    private fun parseIso(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        return try {
            OffsetDateTime.parse(value).toInstant().toEpochMilli()
        } catch (_: Exception) {
            try {
                Instant.parse(value).toEpochMilli()
            } catch (_: Exception) {
                null
            }
        }
    }

    companion object {
        fun cancelAllScheduledAlarms(context: Context) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            for (taskId in TokenStore.scheduledTaskIds(context)) {
                val intent = Intent(context, AlarmReceiver::class.java)
                val pendingIntent = PendingIntent.getBroadcast(
                    context, taskId.hashCode(), intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                am.cancel(pendingIntent)
            }
            TokenStore.saveScheduledTaskIds(context, emptySet())
        }
    }
}
