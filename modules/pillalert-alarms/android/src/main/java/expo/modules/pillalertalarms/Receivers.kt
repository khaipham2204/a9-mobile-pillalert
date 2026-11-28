package expo.modules.pillalertalarms

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** A dose time has come: show the reminder, arm tomorrow's, tell the app if it is open. */
class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    if (intent.action != AlarmScheduler.ACTION_FIRE) return
    val id = intent.getStringExtra(AlarmScheduler.EXTRA_ID) ?: return
    val reminder = ReminderStore.load(ctx).find { it.id == id } ?: return

    // Arm the next occurrence first so a failure below can't break the chain.
    // +60 s: we may be woken a few ms before the minute, which would re-arm today.
    AlarmScheduler.arm(ctx, reminder, System.currentTimeMillis() + 60_000)
    post(ctx, reminder)
    PillAlertAlarmsModule.instance?.emitReminder(reminder)
  }

  private fun post(ctx: Context, r: Reminder) {
    val nm = NotificationManagerCompat.from(ctx)
    if (!nm.areNotificationsEnabled()) return

    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      putExtra("pillalertSlotIndex", r.slotIndex)
    }
    val content = launch?.let {
      PendingIntent.getActivity(
        ctx, r.id.hashCode(), it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
    val res = ctx.resources
    val icon = res.getIdentifier("notification_icon", "drawable", ctx.packageName)
      .takeIf { it != 0 } ?: ctx.applicationInfo.icon

    val notification = NotificationCompat.Builder(ctx, ReminderStore.channel(ctx))
      .setSmallIcon(icon)
      .setContentTitle(r.title)
      .setContentText(r.body)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .apply { if (content != null) setContentIntent(content) }
      .build()
    try {
      nm.notify(r.id, 0, notification)
    } catch (_: SecurityException) {
      // POST_NOTIFICATIONS revoked between the check and the post.
    }
  }
}

/** Alarms are wiped on reboot and skewed by clock changes: arm them again. */
class RearmReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    AlarmScheduler.rearmAll(ctx)
  }
}
