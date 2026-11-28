package expo.modules.pillalertalarms

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/** One daily dose reminder. */
data class Reminder(
  val id: String,
  val hour: Int,
  val minute: Int,
  val title: String,
  val body: String,
  val slotIndex: Int,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("id", id).put("hour", hour).put("minute", minute)
    .put("title", title).put("body", body).put("slotIndex", slotIndex)

  companion object {
    fun fromJson(o: JSONObject) = Reminder(
      id = o.getString("id"),
      hour = o.getInt("hour"),
      minute = o.getInt("minute"),
      title = o.optString("title"),
      body = o.optString("body"),
      slotIndex = o.optInt("slotIndex", -1),
    )

    fun fromMap(m: Map<String, Any?>): Reminder {
      val hour = (m["hour"] as Number).toInt()
      val minute = (m["minute"] as Number).toInt()
      require(hour in 0..23 && minute in 0..59) { "Invalid reminder time $hour:$minute" }
      return Reminder(
        id = m["id"] as String,
        hour = hour,
        minute = minute,
        title = m["title"] as? String ?: "",
        body = m["body"] as? String ?: "",
        slotIndex = (m["slotIndex"] as? Number)?.toInt() ?: -1,
      )
    }
  }
}

/** Reminders survive process death and reboot in SharedPreferences. */
object ReminderStore {
  private const val PREFS = "pillalert_alarms"
  private const val KEY_CHANNEL = "channelId"
  private const val KEY_REMINDERS = "reminders"
  private const val KEY_ARMED = "armedIds"

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun save(ctx: Context, channelId: String, reminders: List<Reminder>) {
    val arr = JSONArray().apply { reminders.forEach { put(it.toJson()) } }
    prefs(ctx).edit().putString(KEY_CHANNEL, channelId).putString(KEY_REMINDERS, arr.toString()).apply()
  }

  fun channel(ctx: Context): String = prefs(ctx).getString(KEY_CHANNEL, null) ?: "dose-alarm-v2"

  fun load(ctx: Context): List<Reminder> {
    val raw = prefs(ctx).getString(KEY_REMINDERS, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      (0 until arr.length()).map { Reminder.fromJson(arr.getJSONObject(it)) }
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun armedIds(ctx: Context): Set<String> = prefs(ctx).getStringSet(KEY_ARMED, emptySet()) ?: emptySet()

  fun setArmedIds(ctx: Context, ids: Set<String>) {
    prefs(ctx).edit().putStringSet(KEY_ARMED, ids).apply()
  }
}

/**
 * Arms reminders with AlarmManager.setAlarmClock. Alarm-clock alarms are the
 * one kind Android and OEM power managers (ColorOS, MIUI, …) never batch or
 * defer; plain exact alarms were observed firing up to ~1 min late.
 */
object AlarmScheduler {
  const val ACTION_FIRE = "expo.modules.pillalertalarms.FIRE"
  const val EXTRA_ID = "reminderId"

  fun nextTrigger(r: Reminder, now: Long = System.currentTimeMillis()): Long {
    val c = Calendar.getInstance().apply {
      timeInMillis = now
      set(Calendar.HOUR_OF_DAY, r.hour)
      set(Calendar.MINUTE, r.minute)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }
    if (c.timeInMillis <= now) c.add(Calendar.DAY_OF_YEAR, 1)
    return c.timeInMillis
  }

  private fun requestCode(id: String) = 0x5A0000 or (id.hashCode() and 0xFFFF)

  private fun fireIntent(ctx: Context, id: String): PendingIntent {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_FIRE).putExtra(EXTRA_ID, id)
    return PendingIntent.getBroadcast(
      ctx, requestCode(id), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /** Opens the app when the user taps the alarm icon / next-alarm info. */
  private fun showIntent(ctx: Context): PendingIntent? {
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    return PendingIntent.getActivity(
      ctx, 0x5A0000, launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  fun canUseAlarmClock(ctx: Context): Boolean {
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return false
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
  }

  fun arm(ctx: Context, r: Reminder, now: Long = System.currentTimeMillis()) {
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return
    val at = nextTrigger(r, now)
    val op = fireIntent(ctx, r.id)
    if (canUseAlarmClock(ctx)) {
      am.setAlarmClock(AlarmManager.AlarmClockInfo(at, showIntent(ctx)), op)
    } else {
      // Exact-alarm access revoked by the user: best effort, may be late.
      am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, op)
    }
  }

  /** Cancels everything armed before, then arms the stored reminders. */
  fun rearmAll(ctx: Context) {
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return
    val reminders = ReminderStore.load(ctx)
    val keep = reminders.map { it.id }.toSet()
    for (id in ReminderStore.armedIds(ctx) + keep) {
      am.cancel(fireIntent(ctx, id))
    }
    reminders.forEach { arm(ctx, it) }
    ReminderStore.setArmedIds(ctx, keep)
  }
}
