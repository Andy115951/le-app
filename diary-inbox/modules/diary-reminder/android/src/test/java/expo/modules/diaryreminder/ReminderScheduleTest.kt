package expo.modules.diaryreminder

import java.util.Calendar
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Test

class ReminderScheduleTest {
  @Test fun weekdaysAndWeekendsSkipUnselectedDays() {
    val fridayAfterReminder = date(2026, Calendar.NOVEMBER, 13, 22)
    val sundayAfterReminder = date(2026, Calendar.NOVEMBER, 15, 22)
    assertEquals(date(2026, Calendar.NOVEMBER, 16, 21),
      ReminderSchedule(21 * 60, ReminderFrequency.WEEKDAYS).nextAfter(fridayAfterReminder, null))
    assertEquals(date(2026, Calendar.NOVEMBER, 21, 21),
      ReminderSchedule(21 * 60, ReminderFrequency.WEEKENDS).nextAfter(sundayAfterReminder, null))
  }

  @Test fun calendarTimeFollowsTheActiveZoneAcrossSpringClockChange() {
    val zone = "America/Los_Angeles"
    val saturday = date(2026, Calendar.MARCH, 7, 22, zone)
    assertEquals(date(2026, Calendar.MARCH, 8, 21, zone),
      ReminderSchedule(21 * 60, ReminderFrequency.WEEKENDS).nextAfter(saturday, null))
  }

  @Test fun olderSettingsStayDailyAndAnAlreadyDeliveredDateIsSkipped() {
    val friday = date(2026, Calendar.NOVEMBER, 13, 15)
    val schedule = ReminderSchedule(21 * 60, ReminderFrequency.fromId(null))
    assertEquals(date(2026, Calendar.NOVEMBER, 13, 21), schedule.nextAfter(friday, null))
    assertEquals(date(2026, Calendar.NOVEMBER, 14, 21), schedule.nextAfter(friday, reminderDayKey(friday)))
  }

  private fun date(year: Int, month: Int, day: Int, hour: Int, zone: String = "Asia/Shanghai") =
    Calendar.getInstance(TimeZone.getTimeZone(zone)).apply {
      clear()
      set(year, month, day, hour, 0)
    }
}
