package expo.modules.diaryreminder

import java.util.Calendar

internal enum class ReminderFrequency(val id: String) {
  DAILY("daily"), WEEKDAYS("weekdays"), WEEKENDS("weekends");

  fun includes(date: Calendar): Boolean {
    val day = date.get(Calendar.DAY_OF_WEEK)
    val weekend = day == Calendar.SATURDAY || day == Calendar.SUNDAY
    return when (this) {
      DAILY -> true
      WEEKDAYS -> !weekend
      WEEKENDS -> weekend
    }
  }

  companion object {
    fun fromId(id: String?): ReminderFrequency = entries.find { it.id == id } ?: DAILY
  }
}

internal fun reminderDayKey(date: Calendar) = "${date.get(Calendar.YEAR)}-${date.get(Calendar.DAY_OF_YEAR)}"

internal data class ReminderSchedule(val minute: Int, val frequency: ReminderFrequency) {
  fun nextAfter(now: Calendar, lastDeliveredDay: String?): Calendar {
    val day = now.clone() as Calendar
    while (true) {
      val target = (day.clone() as Calendar).apply {
        set(Calendar.HOUR_OF_DAY, minute / 60)
        set(Calendar.MINUTE, minute % 60)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
      }
      if (frequency.includes(target) && target.after(now) && reminderDayKey(target) != lastDeliveredDay) return target
      day.add(Calendar.DAY_OF_YEAR, 1)
    }
  }
}
