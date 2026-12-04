// 国办发明电〔2025〕7号、〔2026〕10号。月份从新票价首月开始。
const holidayRanges = [
  ["2027-01-01", "2027-01-03"],
  ["2027-02-05", "2027-02-13"],
  ["2027-04-03", "2027-04-05"],
  ["2027-05-01", "2027-05-05"],
  ["2027-06-09", "2027-06-09"],
  ["2027-09-15", "2027-09-15"],
  ["2027-10-01", "2027-10-07"],
];
const makeUpDays = new Set(["2027-01-31", "2027-02-14", "2027-05-08", "2027-09-26", "2027-10-09"]);

const millisecondsPerDay = 86_400_000;
const firstPlanDate = "2026-12-01";
const lastPlanDate = "2027-11-30";

function dayNumber(date) {
  return Date.parse(date + "T00:00:00Z") / millisecondsPerDay;
}

function shortDate(day) {
  const date = new Date(day * millisecondsPerDay);
  return (date.getUTCMonth() + 1) + " 月 " + date.getUTCDate() + " 日";
}

const monthlySchedule = Array.from({ length: 12 }, (_, offset) => {
  const year = offset === 0 ? 2026 : 2027;
  const month = offset === 0 ? 12 : offset;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = Array.from({ length: daysInMonth }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, index + 1));
    const key = date.toISOString().slice(0, 10);
    const weekday = date.getUTCDay();
    const holiday = holidayRanges.some(([start, end]) => start <= key && key <= end);
    const isWorkday = makeUpDays.has(key) || (!holiday && weekday >= 1 && weekday <= 5);
    return { day: dayNumber(key), weekday, defaultRides: isWorkday ? 2 : 0 };
  });
  const workdays = days.filter(({ defaultRides }) => defaultRides > 0).length;
  return { year, month, days, workdays };
});
