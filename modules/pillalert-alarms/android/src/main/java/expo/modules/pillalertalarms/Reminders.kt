package expo.modules.pillalertalarms

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.UserManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale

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
      val slot = (m["slotIndex"] as? Number)?.toInt() ?: -1
      require(slot in 0 until AlarmScheduler.MAX_SLOTS) { "Invalid reminder slot $slot" }
      return Reminder(
        id = m["id"] as String,
        hour = hour,
        minute = minute,
        title = m["title"] as? String ?: "",
        body = m["body"] as? String ?: "",
        slotIndex = slot,
      )
    }
  }
}

/**
 * Pure time rules. Mirrored in modules/pillalert-alarms/schedule.ts, which is
 * unit-tested — keep the two in sync.
 */
object ReminderTime {
  const val CATCH_UP_MS = 3L * 60 * 60 * 1000
  const val RENOTIFY_MS = 10L * 60 * 1000
  const val MAX_RENOTIFY = 3
  const val EARLY_MS = 60L * 1000

  fun dayKey(at: Long): String {
    val c = Calendar.getInstance().apply { timeInMillis = at }
    return String.format(
      Locale.US, "%04d-%02d-%02d",
      c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
    )
  }

  fun occurrenceKey(day: String, hour: Int, minute: Int): String =
    String.format(Locale.US, "%s@%02d:%02d", day, hour, minute)

  private fun todayAt(hour: Int, minute: Int, now: Long): Calendar =
    Calendar.getInstance().apply {
      timeInMillis = now
      set(Calendar.HOUR_OF_DAY, hour)
      set(Calendar.MINUTE, minute)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }

  /** Next time strictly after `now`. */
  fun nextTrigger(hour: Int, minute: Int, now: Long): Long {
    val c = todayAt(hour, minute, now)
    if (c.timeInMillis <= now) c.add(Calendar.DAY_OF_YEAR, 1)
    return c.timeInMillis
  }

  /** Latest occurrence at or before `now`: today's or yesterday's. */
  fun lastOccurrenceAt(hour: Int, minute: Int, now: Long): Long {
    val c = todayAt(hour, minute, now)
    if (c.timeInMillis > now) c.add(Calendar.DAY_OF_YEAR, -1)
    return c.timeInMillis
  }

  /** Occurrence a daily alarm going off at `now` belongs to (it may wake a bit early). */
  fun firedOccurrenceAt(hour: Int, minute: Int, now: Long): Long =
    lastOccurrenceAt(hour, minute, now + EARLY_MS)

  /** After reboot / clock change: post a recently missed dose once. */
  fun shouldCatchUp(now: Long, at: Long, lastFired: String?, key: String, resolved: Boolean): Boolean =
    at <= now && now - at <= CATCH_UP_MS && lastFired != key && !resolved

  /** A snooze / re-notify is only valid for the occurrence it was armed for. */
  fun followUpIsCurrent(hour: Int, minute: Int, now: Long, occurrence: String): Boolean =
    occurrenceKey(dayKey(lastOccurrenceAt(hour, minute, now)), hour, minute) == occurrence

  /** Day part of an occurrence key ("yyyy-MM-dd@HH:mm" -> "yyyy-MM-dd"). */
  fun dayOf(occurrence: String): String = occurrence.substringBefore('@')

  /** Answers are kept for this many days (today, yesterday, one spare). */
  const val RESOLVED_DAYS_KEPT = 3
}

/**
 * Reminders survive process death and reboot in SharedPreferences, kept in
 * DEVICE-PROTECTED storage so the LOCKED_BOOT_COMPLETED receiver can re-arm
 * them before the user first unlocks the phone. Every write uses commit():
 * alarms are armed right after, and a receiver may run in a fresh process.
 */
object ReminderStore {
  private const val PREFS = "pillalert_alarms"
  private const val KEY_CHANNEL = "channelId"
  private const val KEY_REMINDERS = "reminders"
  private const val KEY_ARMED = "armedIds"
  private const val KEY_LAST_FIRED = "lastFired"
  // Single-day answers of the previous build (read once, then migrated).
  private const val KEY_RESOLVED_DAY = "resolvedDay"
  private const val KEY_RESOLVED_SLOTS = "resolvedSlots"
  private const val KEY_RESOLVED_BY_DAY = "resolvedByDay"
  private const val KEY_FOLLOW_UP = "followUpOccurrence"

  @Volatile
  private var migrated = false

  private fun prefs(ctx: Context): SharedPreferences {
    val app = ctx.applicationContext ?: ctx
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
      return app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }
    val dp = app.createDeviceProtectedStorageContext()
    if (!migrated) {
      synchronized(this) {
        if (!migrated) {
          // Older builds kept the list in credential-encrypted storage. It can
          // only be read (and moved) once the user has unlocked.
          val um = app.getSystemService(UserManager::class.java)
          if (um == null || um.isUserUnlocked) {
            try {
              dp.moveSharedPreferencesFrom(app, PREFS)
            } catch (_: Exception) {
            }
            migrated = true
          }
        }
      }
    }
    return dp.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  }

  fun save(ctx: Context, channelId: String, reminders: List<Reminder>) {
    val arr = JSONArray().apply { reminders.forEach { put(it.toJson()) } }
    prefs(ctx).edit()
      .putString(KEY_CHANNEL, channelId)
      .putString(KEY_REMINDERS, arr.toString())
      .commit()
  }

  fun channel(ctx: Context): String = prefs(ctx).getString(KEY_CHANNEL, null) ?: "dose-alarm-v2"

  fun load(ctx: Context): List<Reminder> {
    val raw = prefs(ctx).getString(KEY_REMINDERS, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      (0 until arr.length()).map { Reminder.fromJson(arr.getJSONObject(it)) }
        .filter { it.slotIndex in 0 until AlarmScheduler.MAX_SLOTS }
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun armedIds(ctx: Context): Set<String> = prefs(ctx).getStringSet(KEY_ARMED, emptySet()) ?: emptySet()

  fun setArmedIds(ctx: Context, ids: Set<String>) {
    prefs(ctx).edit().putStringSet(KEY_ARMED, HashSet(ids)).commit()
  }

  private fun lastFiredJson(ctx: Context): JSONObject = try {
    JSONObject(prefs(ctx).getString(KEY_LAST_FIRED, null) ?: "{}")
  } catch (_: Exception) {
    JSONObject()
  }

  /** Occurrence key ("yyyy-MM-dd@HH:mm") a slot last fired for. */
  fun lastFired(ctx: Context, slot: Int): String? =
    lastFiredJson(ctx).optString(slot.toString(), "").ifEmpty { null }

  fun setLastFired(ctx: Context, slot: Int, key: String) {
    val o = lastFiredJson(ctx).put(slot.toString(), key)
    prefs(ctx).edit().putString(KEY_LAST_FIRED, o.toString()).commit()
  }

  /**
   * day -> answered slots. Kept per day: an evening dose answered after
   * midnight is yesterday's answer, and pushing today's (empty) sheet must not
   * wipe it - its pending re-notify checks it a few minutes later.
   */
  private fun resolvedByDay(p: SharedPreferences): JSONObject {
    val raw = p.getString(KEY_RESOLVED_BY_DAY, null)
    if (raw != null) {
      try {
        return JSONObject(raw)
      } catch (_: Exception) {
      }
    }
    val o = JSONObject()
    val legacyDay = p.getString(KEY_RESOLVED_DAY, null) ?: return o
    val arr = JSONArray()
    (p.getString(KEY_RESOLVED_SLOTS, "") ?: "").split(",")
      .mapNotNull { it.trim().toIntOrNull() }
      .forEach { arr.put(it) }
    return o.put(legacyDay, arr)
  }

  /** The answered slots of `day` as pushed by the app; other days are kept. */
  fun setResolved(ctx: Context, day: String, slots: Set<Int>) {
    val p = prefs(ctx)
    val all = resolvedByDay(p).put(day, JSONArray().apply { slots.sorted().forEach { put(it) } })
    // yyyy-MM-dd sorts as text: keep the newest few days.
    val days = all.keys().asSequence().toList().sortedDescending()
    days.drop(ReminderTime.RESOLVED_DAYS_KEPT).forEach { all.remove(it) }
    p.edit()
      .putString(KEY_RESOLVED_BY_DAY, all.toString())
      .remove(KEY_RESOLVED_DAY)
      .remove(KEY_RESOLVED_SLOTS)
      .commit()
  }

  fun isResolved(ctx: Context, slot: Int, day: String): Boolean {
    val arr = resolvedByDay(prefs(ctx)).optJSONArray(day) ?: return false
    return (0 until arr.length()).any { arr.optInt(it, -1) == slot }
  }

  private fun followUpJson(ctx: Context): JSONObject = try {
    JSONObject(prefs(ctx).getString(KEY_FOLLOW_UP, null) ?: "{}")
  } catch (_: Exception) {
    JSONObject()
  }

  /** Occurrence the slot's pending snooze / re-notify was armed for. */
  fun followUpOccurrence(ctx: Context, slot: Int): String? =
    followUpJson(ctx).optString(slot.toString(), "").ifEmpty { null }

  fun setFollowUpOccurrence(ctx: Context, slot: Int, occurrence: String?) {
    val o = followUpJson(ctx)
    if (occurrence == null && !o.has(slot.toString())) return
    if (occurrence == null) o.remove(slot.toString()) else o.put(slot.toString(), occurrence)
    prefs(ctx).edit().putString(KEY_FOLLOW_UP, o.toString()).commit()
  }
}

/**
 * Arms reminders with AlarmManager.setAlarmClock. Alarm-clock alarms are the
 * one kind Android and OEM power managers (ColorOS, MIUI, …) never batch or
 * defer; plain exact alarms were observed firing up to ~1 min late.
 *
 * Request codes are fixed per slot (no hashCode), one per alarm kind.
 */
object AlarmScheduler {
  /** Legacy action (hash-based request codes) — still accepted, cancelled on re-arm. */
  const val ACTION_FIRE = "expo.modules.pillalertalarms.FIRE"
  const val ACTION_DAILY = "expo.modules.pillalertalarms.DAILY"
  const val ACTION_FOLLOW_UP = "expo.modules.pillalertalarms.FOLLOW_UP"
  const val ACTION_TEST = "expo.modules.pillalertalarms.TEST"
  const val EXTRA_ID = "reminderId"
  const val EXTRA_SLOT = "slotIndex"
  const val EXTRA_ATTEMPT = "attempt"
  const val EXTRA_OCCURRENCE = "occurrence"
  const val EXTRA_TITLE = "title"
  const val EXTRA_BODY = "body"
  const val EXTRA_CHANNEL = "channelId"

  const val MAX_SLOTS = 8

  private const val REQ_SHOW = 0x5A0000
  private const val REQ_DAILY = 0x5A1000
  private const val REQ_FOLLOW_UP = 0x5A2000
  private const val REQ_TEST = 0x5A3000
  const val REQ_CONTENT = 0x5A4000
  const val REQ_CONTENT_TEST = 0x5A4FFF

  /** Serialises JS calls (module thread) with receivers (main thread). */
  val LOCK = Any()

  fun nextTrigger(r: Reminder, now: Long = System.currentTimeMillis()): Long =
    ReminderTime.nextTrigger(r.hour, r.minute, now)

  private fun legacyRequestCode(id: String) = 0x5A0000 or (id.hashCode() and 0xFFFF)

  private fun dailyIntent(ctx: Context, slot: Int): PendingIntent? {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_DAILY).putExtra(EXTRA_SLOT, slot)
    return PendingIntent.getBroadcast(
      ctx, REQ_DAILY + slot, intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun existingDaily(ctx: Context, slot: Int): PendingIntent? {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_DAILY)
    return PendingIntent.getBroadcast(
      ctx, REQ_DAILY + slot, intent,
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun followUpIntent(ctx: Context, slot: Int, attempt: Int, occurrence: String): PendingIntent? {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_FOLLOW_UP)
      .putExtra(EXTRA_SLOT, slot)
      .putExtra(EXTRA_ATTEMPT, attempt)
      .putExtra(EXTRA_OCCURRENCE, occurrence)
    return PendingIntent.getBroadcast(
      ctx, REQ_FOLLOW_UP + slot, intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun existingFollowUp(ctx: Context, slot: Int): PendingIntent? {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_FOLLOW_UP)
    return PendingIntent.getBroadcast(
      ctx, REQ_FOLLOW_UP + slot, intent,
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /** Opens the app when the user taps the alarm icon / next-alarm info. */
  private fun showIntent(ctx: Context): PendingIntent? {
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    return PendingIntent.getActivity(
      ctx, REQ_SHOW, launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  fun canUseAlarmClock(ctx: Context): Boolean {
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return false
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
  }

  private fun setAt(ctx: Context, at: Long, op: PendingIntent?) {
    if (op == null) return
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return
    if (canUseAlarmClock(ctx)) {
      try {
        am.setAlarmClock(AlarmManager.AlarmClockInfo(at, showIntent(ctx)), op)
        return
      } catch (_: SecurityException) {
        // Access revoked between the check and the call: fall through.
      }
    }
    // Exact-alarm access revoked by the user: best effort, may be late.
    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, op)
  }

  private fun cancelPending(ctx: Context, op: PendingIntent?) {
    if (op == null) return
    ctx.getSystemService(AlarmManager::class.java)?.cancel(op)
    // Also drop the token itself, so FLAG_NO_CREATE no longer finds it.
    op.cancel()
  }

  /** Arms the daily alarm of a reminder for its next occurrence after `now`. */
  fun arm(ctx: Context, r: Reminder, now: Long = System.currentTimeMillis()) {
    setAt(ctx, nextTrigger(r, now), dailyIntent(ctx, r.slotIndex))
  }

  /** The daily alarm's PendingIntent exists (best available "is it armed" check). */
  fun isArmed(ctx: Context, slot: Int): Boolean = existingDaily(ctx, slot) != null

  fun armFollowUp(ctx: Context, slot: Int, at: Long, attempt: Int, occurrence: String) {
    ReminderStore.setFollowUpOccurrence(ctx, slot, occurrence)
    setAt(ctx, at, followUpIntent(ctx, slot, attempt, occurrence))
  }

  fun cancelFollowUp(ctx: Context, slot: Int) {
    cancelPending(ctx, existingFollowUp(ctx, slot))
    ReminderStore.setFollowUpOccurrence(ctx, slot, null)
  }

  /** Day of the slot's latest dose at `now` (null: no such reminder). */
  fun currentOccurrenceDay(ctx: Context, slot: Int, now: Long): String? {
    val r = ReminderStore.load(ctx).find { it.slotIndex == slot } ?: return null
    return ReminderTime.dayKey(ReminderTime.lastOccurrenceAt(r.hour, r.minute, now))
  }

  /**
   * Cancels the slot's snooze / re-notify only if it belongs to the dose of
   * `day` - answering yesterday's evening dose must not cancel tonight's.
   * A follow-up armed by an older build has no record: it can only be for
   * the slot's latest dose (anything else is dropped as stale when it fires).
   */
  fun cancelFollowUpFor(ctx: Context, slot: Int, day: String, now: Long) {
    val occurrence = ReminderStore.followUpOccurrence(ctx, slot)
    val followUpDay = occurrence?.let { ReminderTime.dayOf(it) } ?: currentOccurrenceDay(ctx, slot, now)
    if (followUpDay == null || followUpDay == day) cancelFollowUp(ctx, slot)
  }

  /**
   * The app's answers for `day`: remembered (so no reminder for that day's
   * dose posts again) and that day's posted notification + follow-up removed.
   */
  fun resolve(ctx: Context, day: String, slots: Set<Int>, now: Long = System.currentTimeMillis()): Unit =
    synchronized(LOCK) {
      ReminderStore.setResolved(ctx, day, slots)
      for (slot in slots) {
        cancelFollowUpFor(ctx, slot, day, now)
        ReminderNotifier.cancelFor(ctx, slot, day, now)
      }
    }

  private fun cancelLegacy(ctx: Context, id: String) {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_FIRE)
    cancelPending(
      ctx,
      PendingIntent.getBroadcast(
        ctx, legacyRequestCode(id), intent,
        PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
      ),
    )
  }

  /**
   * Replaces the reminder list. Slots that disappeared or moved to another
   * time lose their pending snooze / re-notify and their posted notification
   * (the old occurrence is no longer the plan). Unchanged slots keep them, so
   * an identical re-sync (app resume) changes nothing.
   */
  fun replaceAll(ctx: Context, channelId: String, reminders: List<Reminder>): Unit = synchronized(LOCK) {
    val before = ReminderStore.load(ctx).associateBy { it.slotIndex }
    val after = reminders.associateBy { it.slotIndex }
    ReminderStore.save(ctx, channelId, reminders)
    for ((slot, old) in before) {
      val next = after[slot]
      if (next == null || next.hour != old.hour || next.minute != old.minute) {
        cancelFollowUp(ctx, slot)
        ReminderNotifier.cancel(ctx, slot)
      }
    }
    rearmAll(ctx)
  }

  /** Cancels everything armed before, then arms the stored reminders. */
  fun rearmAll(ctx: Context, now: Long = System.currentTimeMillis()): Unit = synchronized(LOCK) {
    val reminders = ReminderStore.load(ctx)
    val slots = reminders.map { it.slotIndex }.toSet()
    // Migration from hash-based request codes: those alarms would otherwise
    // keep firing alongside the new ones.
    for (id in ReminderStore.armedIds(ctx) + reminders.map { it.id }) cancelLegacy(ctx, id)
    for (slot in 0 until MAX_SLOTS) {
      if (slot !in slots) {
        cancelPending(ctx, existingDaily(ctx, slot))
        cancelFollowUp(ctx, slot)
      }
    }
    reminders.forEach { arm(ctx, it, now) }
    ReminderStore.setArmedIds(ctx, reminders.map { it.id }.toSet())
  }

  /**
   * After reboot / clock change: post each dose missed within the catch-up
   * window — once per occurrence, never an answered one.
   */
  fun catchUp(ctx: Context, now: Long = System.currentTimeMillis()): Unit = synchronized(LOCK) {
    for (r in ReminderStore.load(ctx)) {
      val at = ReminderTime.lastOccurrenceAt(r.hour, r.minute, now)
      val day = ReminderTime.dayKey(at)
      val key = ReminderTime.occurrenceKey(day, r.hour, r.minute)
      val resolved = ReminderStore.isResolved(ctx, r.slotIndex, day)
      if (!ReminderTime.shouldCatchUp(now, at, ReminderStore.lastFired(ctx, r.slotIndex), key, resolved)) continue
      ReminderStore.setLastFired(ctx, r.slotIndex, key)
      ReminderNotifier.post(ctx, r, day, ReminderNotifier.Kind.MISSED)
      armFollowUp(ctx, r.slotIndex, now + ReminderTime.RENOTIFY_MS, 1, key)
    }
  }

  /**
   * "Remind me later": one-shot alarm for the dose of `day` (the app's alert
   * date; null = the slot's latest dose). A snooze of yesterday's evening dose
   * stays yesterday's: answering it later cancels it, not tonight's reminder.
   */
  fun snooze(ctx: Context, slot: Int, at: Long, day: String?, now: Long = System.currentTimeMillis()): Boolean = synchronized(LOCK) {
    val r = ReminderStore.load(ctx).find { it.slotIndex == slot } ?: return@synchronized false
    val occurrenceDay = day ?: ReminderTime.dayKey(ReminderTime.lastOccurrenceAt(r.hour, r.minute, now))
    val key = ReminderTime.occurrenceKey(occurrenceDay, r.hour, r.minute)
    // attempt 0: the snooze itself; up to MAX_RENOTIFY re-notifications follow.
    armFollowUp(ctx, slot, maxOf(at, now + 1_000), 0, key)
    true
  }

  /** Test reminder through the same alarm → receiver → channel path. */
  fun scheduleTest(ctx: Context, channelId: String, at: Long, title: String, body: String) {
    val intent = Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_TEST)
      .putExtra(EXTRA_TITLE, title)
      .putExtra(EXTRA_BODY, body)
      .putExtra(EXTRA_CHANNEL, channelId)
    val op = PendingIntent.getBroadcast(
      ctx, REQ_TEST, intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    setAt(ctx, at, op)
  }
}
