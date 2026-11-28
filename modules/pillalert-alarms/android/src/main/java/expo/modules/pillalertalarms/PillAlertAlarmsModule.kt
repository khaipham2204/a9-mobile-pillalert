package expo.modules.pillalertalarms

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PillAlertAlarmsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PillAlertAlarms")

    Events("onReminder")

    OnCreate { instance = this@PillAlertAlarmsModule }
    OnDestroy { if (instance === this@PillAlertAlarmsModule) instance = null }

    /** Replaces the whole set of daily reminders and arms them. */
    AsyncFunction("setDailyReminders") { channelId: String, reminders: List<Map<String, Any?>> ->
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      ReminderStore.save(ctx, channelId, reminders.map { Reminder.fromMap(it) })
      AlarmScheduler.rearmAll(ctx)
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
        )
      }
    }

    /** False when the user revoked "Alarms & reminders": reminders may then be late. */
    AsyncFunction("canScheduleExactAlarms") {
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AlarmScheduler.canUseAlarmClock(ctx)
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
