package expo.modules.diaryreminder

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Calendar

class DiaryReminderModule : Module() {
  private fun context() = checkNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("DiaryReminder")

    AsyncFunction("status") { DiaryReminders.status(context()) }.runOnQueue(Queues.MAIN)
    AsyncFunction("configure") { minute: Int?, frequency: String ->
      require(minute == null || minute in 0 until 24 * 60)
      DiaryReminders.configure(context(), minute, ReminderFrequency.fromId(frequency))
    }.runOnQueue(Queues.MAIN)
  }
}

class DiaryReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val schedule = DiaryReminders.savedSchedule(context) ?: return
    when (intent.action) {
      DiaryReminders.ALARM -> DiaryReminders.deliver(context, schedule, intent.getLongExtra("trigger", -1L))
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED -> DiaryReminders.schedule(context, schedule)
    }
  }
}

private object DiaryReminders {
  const val ALARM = "app.local.diaryinbox.WRITING_REMINDER"
  private const val CHANNEL = "diary-writing-reminders"
  private const val NOTIFICATION = 1
  private fun prefs(context: Context) = context.getSharedPreferences("diary-reminders", Context.MODE_PRIVATE)
  private fun notifications(context: Context) = context.getSystemService(NotificationManager::class.java)

  fun savedSchedule(context: Context): ReminderSchedule? {
    val prefs = prefs(context)
    val minute = prefs.getInt("minute", -1)
    if (minute !in 0 until 24 * 60) return null
    return ReminderSchedule(minute, ReminderFrequency.fromId(prefs.getString("frequency", null)))
  }

  private fun canNotify(context: Context): Boolean {
    val manager = notifications(context)
    return manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
      manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
  }

  fun status(context: Context): Map<String, Any?> {
    val schedule = savedSchedule(context)
    return mapOf("minute" to schedule?.minute, "frequency" to (schedule?.frequency ?: ReminderFrequency.DAILY).id,
      "allowed" to canNotify(context))
  }

  private fun alarmIntent(context: Context) = Intent(context, DiaryReminderReceiver::class.java).setAction(ALARM)

  fun configure(context: Context, minute: Int?, frequency: ReminderFrequency): Map<String, Any?> {
    val manager = notifications(context)
    if (minute == null) {
      prefs(context).edit().remove("minute").remove("frequency").remove("trigger").apply()
      PendingIntent.getBroadcast(context, 0, alarmIntent(context), PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)?.let {
        context.getSystemService(AlarmManager::class.java).cancel(it)
        it.cancel()
      }
      manager.cancel(NOTIFICATION)
    } else {
      if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "写日记提醒", NotificationManager.IMPORTANCE_DEFAULT))
      }
      if (canNotify(context)) schedule(context, ReminderSchedule(minute, frequency))
    }
    return status(context)
  }

  fun schedule(context: Context, schedule: ReminderSchedule) {
    val now = Calendar.getInstance()
    val lastDay = prefs(context).getString("lastDeliveredDay", null)
    val trigger = schedule.nextAfter(now, lastDay).timeInMillis
    val operation = PendingIntent.getBroadcast(context, 0, alarmIntent(context).putExtra("trigger", trigger),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, operation)
    prefs(context).edit().putInt("minute", schedule.minute).putString("frequency", schedule.frequency.id)
      .putLong("trigger", trigger).apply()
  }

  fun deliver(context: Context, schedule: ReminderSchedule, trigger: Long) {
    val prefs = prefs(context)
    if (trigger < 0 || trigger != prefs.getLong("trigger", -1L)) return
    val now = Calendar.getInstance()
    val day = reminderDayKey(now)
    val scheduled = Calendar.getInstance().apply { timeInMillis = trigger }
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
    if (trigger <= now.timeInMillis && day == reminderDayKey(scheduled) && schedule.frequency.includes(now) &&
      day != prefs.getString("lastDeliveredDay", null) &&
      launch != null && canNotify(context)) {
      val open = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      @Suppress("DEPRECATION")
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL) else Notification.Builder(context)
      notifications(context).notify(NOTIFICATION, builder
        .setSmallIcon(R.drawable.diary_reminder_icon)
        .setContentTitle("留一句")
        .setContentText("有空的话，写下一句今天想记住的话。")
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setContentIntent(open)
        .setAutoCancel(true)
        .build())
      prefs.edit().putString("lastDeliveredDay", day).apply()
    }
    schedule(context, schedule)
  }
}
