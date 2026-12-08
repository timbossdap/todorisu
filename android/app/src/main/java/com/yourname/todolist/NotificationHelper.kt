package com.yourname.todolist

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.OffsetDateTime
import java.util.Calendar
import java.util.Date
import java.util.Locale

object NotificationHelper {
    private val toneHandler = Handler(Looper.getMainLooper())
    private var activeTone: Ringtone? = null
    private val stopToneRunnable = Runnable { stopTone() }

    fun hasNotificationPermission(context: Context): Boolean {
        val runtimeGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        return runtimeGranted && NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = context.getSystemService(NotificationManager::class.java)

            val reminderChannel = NotificationChannel(
                Constants.NOTIF_CHANNEL_ID,
                "Task reminders",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Reminders for tasks with a due date or custom reminder"
            }
            manager.createNotificationChannel(reminderChannel)

            // Low importance: no sound/heads-up popup on every refresh, since
            // this one gets updated frequently (every sync) and is meant to
            // just sit quietly in the shade.
            val summaryChannel = NotificationChannel(
                Constants.NOTIF_SUMMARY_CHANNEL_ID,
                "Upcoming tasks (persistent)",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "An always-visible summary of your next few tasks"
                setShowBadge(false)
            }
            manager.createNotificationChannel(summaryChannel)
        }
    }

    fun isChannelEnabled(context: Context, channelId: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val channel = context.getSystemService(NotificationManager::class.java)
            .getNotificationChannel(channelId) ?: return true
        return channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** True when notifications would normally be muted: silent/vibrate or DND. */
    fun isSilenced(context: Context): Boolean {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        if (audio != null && audio.ringerMode != AudioManager.RINGER_MODE_NORMAL) return true
        val manager = context.getSystemService(NotificationManager::class.java)
        return manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
    }

    /**
     * Plays the default alarm tone on the alarm audio stream. Android mutes
     * the notification stream in silent/vibrate and Do Not Disturb, but the
     * alarm stream keeps ringing unless the user has muted alarms or told
     * Do Not Disturb to silence alarms. Returns true when a tone started.
     */
    @Synchronized
    fun playBypassTone(context: Context): Boolean {
        if (!TokenStore.bypassSilentEnabled(context)) return false
        if (!isSilenced(context)) return false

        // Ringtone creates a MediaPlayer, which needs a thread with a Looper.
        // Callers include the WebView bridge and WorkManager threads, so
        // always start playback on the main thread.
        val appContext = context.applicationContext
        toneHandler.post { startTone(appContext) }
        return true
    }

    /** Resolves the user's chosen alarm sound; null when they picked Silent. */
    fun alarmSoundUri(context: Context): Uri? {
        val stored = TokenStore.alarmSoundUri(context)
        if (stored != null && stored.isEmpty()) return null
        val preferred = stored?.let { runCatching { Uri.parse(it) }.getOrNull() }
        return preferred
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    }

    fun alarmSoundLabel(context: Context): String {
        if (TokenStore.alarmSoundUri(context) == "") return "Silent"
        val uri = alarmSoundUri(context) ?: return "System default"
        return try {
            RingtoneManager.getRingtone(context, uri)
                ?.getTitle(context)
                ?.takeIf { it.isNotBlank() }
                ?: "System default"
        } catch (_: Exception) {
            "System default"
        }
    }

    /** Plays the selected sound once, even when the phone is not silenced. */
    fun previewTone(context: Context): Boolean {
        if (TokenStore.alarmSoundUri(context) == "") return false
        val appContext = context.applicationContext
        toneHandler.post { startTone(appContext, force = true, durationMs = 4_000L) }
        return true
    }

    @Synchronized
    private fun startTone(context: Context, force: Boolean = false, durationMs: Long = 6_000L) {
        // The setting or ringer mode may have changed between posting and
        // running this on the main thread.
        if (!force) {
            if (!TokenStore.notificationsEnabled(context)) return
            if (!TokenStore.bypassSilentEnabled(context)) return
            if (!isSilenced(context)) return
        }

        stopToneNow()
        try {
            val alarmUri = alarmSoundUri(context) ?: return
            val ringtone = RingtoneManager.getRingtone(context, alarmUri) ?: return
            ringtone.audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            ringtone.play()
            activeTone = ringtone
            toneHandler.removeCallbacks(stopToneRunnable)
            toneHandler.postDelayed(stopToneRunnable, durationMs)
        } catch (_: Exception) {
            activeTone = null
        }
    }

    fun stopTone() {
        toneHandler.removeCallbacks(stopToneRunnable)
        stopToneNow()
    }

    @Synchronized
    private fun stopToneNow() {
        try {
            activeTone?.stop()
        } catch (_: Exception) {
        }
        activeTone = null
    }

    /**
     * Posts (or refreshes) a persistent, ongoing notification listing the
     * next few upcoming tasks. `setOngoing(true)` is what makes it
     * non-dismissible - it can't be swiped away or cleared with "Clear all",
     * only replaced/updated by us or removed if the app is uninstalled.
     *
     * Call this after every sync (periodic, boot, sign-in, app open) so the
     * pinned notification stays accurate. Pass an empty list to show an
     * "all caught up" state - the notification itself stays put either way.
     */
    fun updateSummaryNotification(context: Context, tasks: List<TaskDto>, maxItems: Int = 5) {
        if (!TokenStore.notificationsEnabled(context) || !hasNotificationPermission(context)) return
        ensureChannel(context)
        if (!isChannelEnabled(context, Constants.NOTIF_SUMMARY_CHANNEL_ID)) return

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val contentIntent = launchIntent?.let {
            PendingIntent.getActivity(
                context, 0, it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val builder = NotificationCompat.Builder(context, Constants.NOTIF_SUMMARY_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setShowWhen(false)

        contentIntent?.let { builder.setContentIntent(it) }

        val upcoming = tasks.filter { !it.completed }

        if (upcoming.isEmpty()) {
            builder
                .setContentTitle("Tasks")
                .setContentText("No upcoming tasks - you're all caught up")
        } else {
            val shown = upcoming.take(maxItems)
            val inbox = NotificationCompat.InboxStyle()
            for (task in shown) {
                inbox.addLine("${task.title} \u2022 ${formatDueDate(task.dueAt)}")
            }
            val extra = upcoming.size - shown.size
            if (extra > 0) {
                inbox.setSummaryText("+$extra more")
            }

            builder
                .setContentTitle(
                    if (upcoming.size == 1) "1 upcoming task" else "${upcoming.size} upcoming tasks"
                )
                .setContentText("${shown.first().title} \u2022 ${formatDueDate(shown.first().dueAt)}")
                .setStyle(inbox)
        }

        try {
            NotificationManagerCompat.from(context)
                .notify(Constants.SUMMARY_NOTIFICATION_ID, builder.build())
        } catch (_: SecurityException) {
        }
    }

    fun showTaskNotification(context: Context, taskId: String, title: String): Boolean {
        if (!TokenStore.notificationsEnabled(context) || !hasNotificationPermission(context)) return false
        ensureChannel(context)
        if (!isChannelEnabled(context, Constants.NOTIF_CHANNEL_ID)) return false

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val contentIntent = launchIntent?.let {
            PendingIntent.getActivity(
                context, taskId.hashCode(), it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val builder = NotificationCompat.Builder(context, Constants.NOTIF_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText("Due now")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)

        contentIntent?.let { builder.setContentIntent(it) }

        return try {
            NotificationManagerCompat.from(context).notify(taskId.hashCode(), builder.build())
            playBypassTone(context)
        } catch (_: Exception) {
            false
        }
    }

    fun showTestNotification(context: Context): Boolean {
        if (!TokenStore.notificationsEnabled(context)) return false
        ensureChannel(context)
        if (!hasNotificationPermission(context)) return false
        if (!isChannelEnabled(context, Constants.NOTIF_CHANNEL_ID)) return false

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val contentIntent = launchIntent?.let {
            PendingIntent.getActivity(
                context, 99, it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val builder = NotificationCompat.Builder(context, Constants.NOTIF_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Mizusuite reminders are working")
            .setContentText("This is what a task reminder will look like.")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)

        contentIntent?.let { builder.setContentIntent(it) }

        return try {
            NotificationManagerCompat.from(context).notify(99, builder.build())
            playBypassTone(context)
            true
        } catch (_: Exception) {
            false
        }
    }

    /** Called on sign-out - there's nothing to show once there's no logged-in user. */
    fun cancelSummaryNotification(context: Context) {
        NotificationManagerCompat.from(context).cancel(Constants.SUMMARY_NOTIFICATION_ID)
    }

    private fun formatDueDate(iso: String?): String {
        if (iso.isNullOrBlank()) return "No due date"
        return try {
            val millis = try {
                OffsetDateTime.parse(iso).toInstant().toEpochMilli()
            } catch (_: Exception) {
                Instant.parse(iso).toEpochMilli()
            }
            val date = Date(millis)

            val due = Calendar.getInstance().apply { time = date }
            val now = Calendar.getInstance()
            val timeFmt = SimpleDateFormat("h:mm a", Locale.getDefault())

            val sameDay = due.get(Calendar.YEAR) == now.get(Calendar.YEAR) &&
                due.get(Calendar.DAY_OF_YEAR) == now.get(Calendar.DAY_OF_YEAR)

            val tomorrowCal = (now.clone() as Calendar).apply { add(Calendar.DAY_OF_YEAR, 1) }
            val isTomorrow = due.get(Calendar.YEAR) == tomorrowCal.get(Calendar.YEAR) &&
                due.get(Calendar.DAY_OF_YEAR) == tomorrowCal.get(Calendar.DAY_OF_YEAR)

            when {
                sameDay -> "Today ${timeFmt.format(date)}"
                isTomorrow -> "Tomorrow ${timeFmt.format(date)}"
                else -> SimpleDateFormat("MMM d, h:mm a", Locale.getDefault()).format(date)
            }
        } catch (e: Exception) {
            "No due date"
        }
    }
}
