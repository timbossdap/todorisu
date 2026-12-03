package com.yourname.todolist

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val taskId = intent.getStringExtra("taskId") ?: return
        val title = intent.getStringExtra("title") ?: "Task due"

        val pending = goAsync()
        if (!NotificationHelper.showTaskNotification(context, taskId, title)) {
            pending.finish()
            return
        }

        // Keep the receiver (and its process) alive while the alarm-stream
        // tone plays, then finish. The tone itself stops after six seconds.
        Handler(Looper.getMainLooper()).postDelayed({ pending.finish() }, 7_000)
    }
}
