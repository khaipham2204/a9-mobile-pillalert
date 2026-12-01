package expo.modules.pillalertalarms

import android.app.NotificationManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PillAlertAlarmsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PillAlertAlarms")

    Events("onReminder", "onReminderTap")

    OnCreate { instance = this@PillAlertAlarmsModule }
    OnDestroy { if (instance === this@PillAlertAlarmsModule) instance = null }

    // App already running and a reminder notification was tapped.
    OnNewIntent { intent ->
      val tap = ReminderTaps.take(intent)
      if (tap != null) {
        ReminderTaps.pending = tap
        try {
          sendEvent("onReminderTap", mapOf("slotIndex" to tap.slot, "day" to tap.day))
        } catch (_: Exception) {
          // JS not ready: it reads ReminderTaps.pending via consumeTappedReminder.
        }
      }
    }

    /** Replaces the whole set of daily reminders and arms them. */
    AsyncFunction("setDailyReminders") { channelId: String, reminders: List<Map<String, Any?>> ->
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AlarmScheduler.replaceAll(ctx, channelId, reminders.map { Reminder.fromMap(it) })
    }

    /** What is armed, with the next fire time (ms since epoch). */
    AsyncFunction("getDailyReminders") {
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      ReminderStore.load(ctx).map {
        mapOf(
          "id" to it.id,
          "hour" to it.hour,
          "minute" to it.minute,
          "slotIndex" to it.slotIndex,
          "nextTriggerAt" to AlarmScheduler.nextTrigger(it).toDouble(),
          "armed" to AlarmScheduler.isArmed(ctx, it.slotIndex),
          "lastFired" to (ReminderStore.lastFired(ctx, it.slotIndex) ?: ""),
        )
      }
    }

    /** False when the user revoked "Alarms & reminders": reminders may then be late. */
    AsyncFunction("canScheduleExactAlarms") {
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AlarmScheduler.canUseAlarmClock(ctx)
    }

    /** Everything that decides whether a reminder can ring on time. */
    AsyncFunction("getStatus") { channelId: String ->
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val nm = ctx.getSystemService(NotificationManager::class.java)
      val importance = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        nm?.getNotificationChannel(channelId)?.importance ?: -1
      } else {
        NotificationManager.IMPORTANCE_HIGH
      }
      mapOf(
        "notificationsEnabled" to NotificationManagerCompat.from(ctx).areNotificationsEnabled(),
        "channelImportance" to importance,
        "canScheduleExactAlarms" to AlarmScheduler.canUseAlarmClock(ctx),
        "dndAccess" to (nm?.isNotificationPolicyAccessGranted ?: false),
        "sdkInt" to Build.VERSION.SDK_INT,
      )
    }

    /** One-shot "remind me later" alarm for the slot's current occurrence. */
    AsyncFunction("snooze") { slotIndex: Int, atMillis: Double ->
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AlarmScheduler.snooze(ctx, slotIndex, atMillis.toLong())
    }

    /** Today's answered slots: clear their notification + follow-ups, don't notify again. */
    AsyncFunction("setResolvedSlots") { day: String, slots: List<Int> ->
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      synchronized(AlarmScheduler.LOCK) {
        ReminderStore.setResolved(ctx, day, slots.toSet())
        if (day == ReminderTime.dayKey(System.currentTimeMillis())) {
          for (slot in slots) {
            AlarmScheduler.cancelFollowUp(ctx, slot)
            ReminderNotifier.cancel(ctx, slot)
          }
        }
      }
    }

    /** Slot of the reminder notification that opened the app; null if none. Read once. */
    AsyncFunction("consumeTappedReminder") {
      val fromLaunch = ReminderTaps.take(appContext.currentActivity?.intent)
      val tap = ReminderTaps.pending ?: fromLaunch
      ReminderTaps.pending = null
      if (tap == null) null else mapOf("slotIndex" to tap.slot, "day" to tap.day)
    }

    /** Test reminder through the real alarm → receiver → channel path. Returns its time. */
    AsyncFunction("scheduleTest") { channelId: String, delayMs: Double, title: String, body: String ->
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val at = System.currentTimeMillis() + delayMs.toLong().coerceAtLeast(1_000L)
      AlarmScheduler.scheduleTest(ctx, channelId, at, title, body)
      at.toDouble()
    }
  }

  fun emitReminder(r: Reminder) {
    try {
      sendEvent("onReminder", mapOf("id" to r.id, "slotIndex" to r.slotIndex))
    } catch (_: Exception) {
      // JS runtime not ready; the app catches up from its own clock on resume.
    }
  }

  companion object {
    @Volatile
    var instance: PillAlertAlarmsModule? = null
  }
}
