package expo.modules.pillalertalarms

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Daily dose time, snooze / re-notify, or test: show the reminder and, for a
 * real dose, tell the app if it is open. directBootAware (manifest) so it also
 * runs before the first unlock after a reboot.
 */
class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val now = System.currentTimeMillis()
    when (intent.action) {
      AlarmScheduler.ACTION_DAILY ->
        onDaily(ctx, intent.getIntExtra(AlarmScheduler.EXTRA_SLOT, -1), now)
      AlarmScheduler.ACTION_FIRE -> {
        // Alarm armed by an older build (hash request code): same handling.
        val id = intent.getStringExtra(AlarmScheduler.EXTRA_ID) ?: return
        val slot = ReminderStore.load(ctx).find { it.id == id }?.slotIndex ?: return
        onDaily(ctx, slot, now)
      }
      AlarmScheduler.ACTION_FOLLOW_UP -> onFollowUp(ctx, intent, now)
      AlarmScheduler.ACTION_TEST -> ReminderNotifier.postTest(
        ctx,
        intent.getStringExtra(AlarmScheduler.EXTRA_CHANNEL) ?: ReminderStore.channel(ctx),
        intent.getStringExtra(AlarmScheduler.EXTRA_TITLE) ?: "PillAlert test",
        intent.getStringExtra(AlarmScheduler.EXTRA_BODY) ?: "",
      )
    }
  }

  private fun onDaily(ctx: Context, slot: Int, now: Long) {
    var emit: Pair<Reminder, String>? = null
    synchronized(AlarmScheduler.LOCK) {
      val r = ReminderStore.load(ctx).find { it.slotIndex == slot } ?: return
      // Arm the next occurrence first so a failure below can't break the chain.
      // +60 s: we may be woken a few ms before the minute, which would re-arm today.
      AlarmScheduler.arm(ctx, r, now + 60_000)

      val at = ReminderTime.firedOccurrenceAt(r.hour, r.minute, now)
      val day = ReminderTime.dayKey(at)
      val key = ReminderTime.occurrenceKey(day, r.hour, r.minute)
      // Once per occurrence: a duplicate alarm, a clock set back, or the boot
      // catch-up having posted it already.
      if (ReminderStore.lastFired(ctx, slot) == key) return
      ReminderStore.setLastFired(ctx, slot, key)
      if (now - at > ReminderTime.CATCH_UP_MS) return
      // Answered already today (e.g. the dose was moved later after taking it).
      if (ReminderStore.isResolved(ctx, slot, day)) return

      ReminderNotifier.post(ctx, r, day, ReminderNotifier.Kind.DUE)
      AlarmScheduler.armFollowUp(ctx, slot, now + ReminderTime.RENOTIFY_MS, 1, key)
      emit = r to day
    }
    emit?.let { (r, day) -> PillAlertAlarmsModule.instance?.emitReminder(r, day) }
  }

  private fun onFollowUp(ctx: Context, intent: Intent, now: Long) {
    val slot = intent.getIntExtra(AlarmScheduler.EXTRA_SLOT, -1)
    val attempt = intent.getIntExtra(AlarmScheduler.EXTRA_ATTEMPT, 0)
    val occurrence = intent.getStringExtra(AlarmScheduler.EXTRA_OCCURRENCE) ?: return
    var emit: Pair<Reminder, String>? = null
    synchronized(AlarmScheduler.LOCK) {
      val r = ReminderStore.load(ctx).find { it.slotIndex == slot } ?: return
      // Moved to another time, or a new day: this follow-up is stale.
      if (!ReminderTime.followUpIsCurrent(r.hour, r.minute, now, occurrence)) return
      // The occurrence's OWN day: yesterday's for a 23:58 dose re-notified at
      // 00:08, answered on yesterday's sheet.
      val day = ReminderTime.dayOf(occurrence)
      if (ReminderStore.isResolved(ctx, slot, day)) return

      ReminderNotifier.post(ctx, r, day, ReminderNotifier.Kind.AGAIN)
      if (attempt < ReminderTime.MAX_RENOTIFY) {
        AlarmScheduler.armFollowUp(ctx, slot, now + ReminderTime.RENOTIFY_MS, attempt + 1, occurrence)
      }
      emit = r to day
    }
    // The app learns which day's dose this is: it must not ask about it as today's.
    emit?.let { (r, day) -> PillAlertAlarmsModule.instance?.emitReminder(r, day) }
  }
}

/** Builds / cancels the reminder notifications. One tag per slot for every kind. */
object ReminderNotifier {
  enum class Kind { DUE, AGAIN, MISSED }

  const val EXTRA_TAP_SLOT = "pillalertSlotIndex"
  const val EXTRA_TAP_DAY = "pillalertDay"
  /** Day of the dose a posted notification is for (in its extras). */
  private const val EXTRA_POSTED_DAY = "pillalertPostedDay"
  private const val TEST_TAG = "pillalert-test"

  fun tag(slot: Int) = "pillalert-slot-$slot"

  private fun icon(ctx: Context): Int =
    ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName)
      .takeIf { it != 0 } ?: ctx.applicationInfo.icon

  private fun contentIntent(ctx: Context, requestCode: Int, slot: Int, day: String?): PendingIntent? {
    // Null before the first unlock (the launcher activity is not direct-boot
    // aware): the notification then simply has no tap action.
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (slot >= 0 && day != null) {
      launch.putExtra(EXTRA_TAP_SLOT, slot)
      launch.putExtra(EXTRA_TAP_DAY, day)
    }
    return PendingIntent.getActivity(
      ctx, requestCode, launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  fun post(ctx: Context, r: Reminder, day: String, kind: Kind) {
    val nm = NotificationManagerCompat.from(ctx)
    if (!nm.areNotificationsEnabled()) return

    val body = when (kind) {
      Kind.DUE -> r.body
      Kind.AGAIN -> "Still waiting: ${r.body}"
      Kind.MISSED -> "Missed while the phone was off: ${r.body}"
    }
    val content = contentIntent(ctx, AlarmScheduler.REQ_CONTENT + r.slotIndex, r.slotIndex, day)
    val notification = NotificationCompat.Builder(ctx, ReminderStore.channel(ctx))
      .setSmallIcon(icon(ctx))
      .setContentTitle(r.title)
      .setContentText(body)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOnlyAlertOnce(false)
      .setAutoCancel(true)
      .addExtras(Bundle().apply { putString(EXTRA_POSTED_DAY, day) })
      .apply { if (content != null) setContentIntent(content) }
      .build()
    try {
      nm.notify(tag(r.slotIndex), 0, notification)
    } catch (_: SecurityException) {
      // POST_NOTIFICATIONS revoked between the check and the post.
    }
  }

  fun postTest(ctx: Context, channelId: String, title: String, body: String) {
    val nm = NotificationManagerCompat.from(ctx)
    if (!nm.areNotificationsEnabled()) return
    val content = contentIntent(ctx, AlarmScheduler.REQ_CONTENT_TEST, -1, null)
    val notification = NotificationCompat.Builder(ctx, channelId)
      .setSmallIcon(icon(ctx))
      .setContentTitle(title)
      .setContentText(body)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .apply { if (content != null) setContentIntent(content) }
      .build()
    try {
      nm.notify(TEST_TAG, 0, notification)
    } catch (_: SecurityException) {
    }
  }

  /** Removes the posted reminder of a slot (answered, moved or removed). */
  fun cancel(ctx: Context, slot: Int) {
    val nm = NotificationManagerCompat.from(ctx)
    nm.cancel(tag(slot), 0)
    // Builds before the fixed per-slot tag used the reminder id as tag.
    ReminderStore.load(ctx).find { it.slotIndex == slot }?.let { nm.cancel(it.id, 0) }
  }

  /**
   * Removes the slot's posted reminder only if it is for the dose of `day`:
   * answering yesterday's evening dose must not clear tonight's reminder.
   * Without a recorded day (posted by an older build) it can only be the
   * slot's latest dose.
   */
  fun cancelFor(ctx: Context, slot: Int, day: String, now: Long) {
    var postedDay: String? = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      val active = try {
        ctx.getSystemService(NotificationManager::class.java)?.activeNotifications
      } catch (_: Exception) {
        null
      }
      if (active != null) {
        val posted = active.firstOrNull { it.tag == tag(slot) && it.id == 0 } ?: return
        postedDay = posted.notification.extras?.getString(EXTRA_POSTED_DAY)
      }
    }
    val shown = postedDay ?: AlarmScheduler.currentOccurrenceDay(ctx, slot, now)
    if (shown == null || shown == day) cancel(ctx, slot)
  }
}

/** A notification tap that opened (or re-opened) the app. */
data class ReminderTap(val slot: Int, val day: String)

object ReminderTaps {
  /** Tap delivered through onNewIntent, waiting for JS to read it. */
  @Volatile
  var pending: ReminderTap? = null

  /** Reads the tap extras from an intent once (they are removed). */
  fun take(intent: Intent?): ReminderTap? {
    if (intent == null || !intent.hasExtra(ReminderNotifier.EXTRA_TAP_SLOT)) return null
    val slot = intent.getIntExtra(ReminderNotifier.EXTRA_TAP_SLOT, -1)
    val day = intent.getStringExtra(ReminderNotifier.EXTRA_TAP_DAY) ?: ""
    intent.removeExtra(ReminderNotifier.EXTRA_TAP_SLOT)
    intent.removeExtra(ReminderNotifier.EXTRA_TAP_DAY)
    // Re-opened from Recents: Android replays the original launch intent.
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null
    return if (slot >= 0) ReminderTap(slot, day) else null
  }
}

/**
 * Alarms are wiped on reboot and skewed by clock changes: arm them again, and
 * post a dose missed while the phone was off (once). Also registered for
 * LOCKED_BOOT_COMPLETED (directBootAware) so reminders work before first unlock.
 */
class RearmReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val now = System.currentTimeMillis()
    AlarmScheduler.rearmAll(ctx, now)
    when (intent.action) {
      Intent.ACTION_LOCKED_BOOT_COMPLETED,
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED -> AlarmScheduler.catchUp(ctx, now)
      // MY_PACKAGE_REPLACED / exact-alarm permission change: re-arm only.
      // Alarms armed by the previous build have no "last fired" record, so a
      // catch-up there could repeat a reminder that already rang.
      else -> {}
    }
  }
}
