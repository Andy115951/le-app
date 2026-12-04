const fareForm = document.querySelector("#fare-form");
const morningFare = document.querySelector("#morning-fare");
const eveningFare = document.querySelector("#evening-fare");
const fareInputs = [morningFare, eveningFare];
const separateFares = document.querySelector("#separate-fares");
const morningFareLabel = document.querySelector("#morning-fare-label");
const eveningFareField = document.querySelector("#evening-fare-field");
let eveningFareEdited = false;
const planObjective = document.querySelector("#plan-objective");
const planObjectiveNote = document.querySelector("#plan-objective-note");
const planForm = document.querySelector("#plan-form");
const planStart = document.querySelector("#plan-start");
const previousSpend = document.querySelector("#previous-spend");
const previousTier = document.querySelector("#previous-pass");
const previousFields = document.querySelector("#previous-fields");
const previousPurchase = document.querySelector("#previous-purchase");
const previousActivation = document.querySelector("#previous-activation");
const previousRemaining = document.querySelector("#previous-remaining");
const previousNote = document.querySelector("#previous-note");
const planError = document.querySelector("#plan-error");
const planStatus = document.querySelector("#plan-status");
const knownSpending = document.querySelector("#known-spending");
const focusMonthHeading = document.querySelector("#focus-month");
const focusRides = document.querySelector("#focus-rides");
const focusCost = document.querySelector("#focus-cost");
const focusPlan = document.querySelector("#focus-plan");
const focusExtra = document.querySelector("#focus-extra");
const focusCalendar = document.querySelector("#focus-calendar");
const monthEdit = document.querySelector("#month-edit");
const monthForm = document.querySelector("#month-form");
const ridesInput = document.querySelector("#rides");
const daysInput = document.querySelector("#days");
const ridesField = document.querySelector("#rides-field");
const daysField = document.querySelector("#days-field");
const countLabel = document.querySelector("#count-label");
const modeButton = document.querySelector("#count-mode");
const resetButton = document.querySelector("#month-reset");
const detailRow = document.querySelector("#month-detail");
const monthPanel = document.querySelector(".month-panel");
const monthTitle = document.querySelector("#month-title");
const monthPrices = document.querySelector("#month-prices");
const monthResult = document.querySelector("#month-result");
const monthPaymentLines = document.querySelector("#month-payment-lines");
const monthActions = document.querySelector("#month-actions");
const monthCalculation = document.querySelector("#month-calculation");
const monthRideLines = document.querySelector("#month-ride-lines");
const monthScanSummary = document.querySelector("#month-scan-summary");
const monthCalculationLines = document.querySelector("#month-calculation-lines");
const monthDiscountProgress = document.querySelector("#month-discount-progress");
const scanDetail = document.querySelector("#scan-detail");
const scanTitle = document.querySelector("#scan-title");
const scanDates = document.querySelector("#scan-days");
const monthComparison = document.querySelector("#month-comparison");
const monthBoard = document.querySelector("#month-board");
const editFare = document.querySelector("#edit-fare");
const showBoard = document.querySelector("#show-board");
const showCalendar = document.querySelector("#show-calendar");
const calendarView = document.querySelector("#calendar-view");
const calendarContent = document.querySelector("#calendar-content");
const calendarMonth = document.querySelector("#calendar-month");
const previousMonth = document.querySelector("#previous-month");
const nextMonth = document.querySelector("#next-month");
const calendarDisclosure = document.querySelector("#month-calendar");
const calendarDays = document.querySelector("#calendar-days");
const calendarUnavailable = document.querySelector("#calendar-unavailable");
const calendarKey = document.querySelector("#calendar-key");
const calendarDayDetail = document.querySelector("#calendar-day-detail");
const calendarDate = document.querySelector("#calendar-date");
const calendarCost = document.querySelector("#calendar-cost");
const calendarTrips = document.querySelector("#calendar-trips");
const calendarRideOptions = document.querySelectorAll("#calendar-ride-options button");
const optionsBody = document.querySelector("#options");
const yearDays = document.querySelector("#year-days");
const yearRides = document.querySelector("#year-rides");
const yearCost = document.querySelector("#year-cost");
const yearSaved = document.querySelector("#year-saved");
const yearCalculation = document.querySelector("#year-calculation");
const yearCalculationLines = document.querySelector("#year-calculation-lines");
const yearObjectiveNote = document.querySelector("#year-objective-note");
const monthTemplate = document.querySelector("#month-row");
const monthBody = document.querySelector("#months");
const decimalFormatter = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const integerFormatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const periodNames = ["早上", "晚上"];
const weekdayNames = ["日", "一", "二", "三", "四", "五", "六"];

function money(cents) {
  const formatter = cents % 100 === 0 ? integerFormatter : decimalFormatter;
  return "¥" + formatter.format(cents / 100);
}

function passNames(passes) {
  const quantities = new Map();
  for (const pass of passes) {
    quantities.set(pass.rides, (quantities.get(pass.rides) ?? 0) + 1);
  }
  return [...quantities].map(([rides, count]) => {
    return (count > 1 ? count + " 张 " : "") + rides + " 次票";
  }).join(" + ");
}

function optionName(option) {
  if (option.type === "single") return "普通单程票";
  if (option.type === "scan") return "刷卡 / 扫码";
  return passNames(option.passes);
}

function optionDetail(option, rides) {
  if (option.type === "single") return rides + " 次原价";
  if (option.type === "scan") {
    const original = option.fullPriceRides + " 次原价";
    return option.discountedRides ? original + " · " + option.discountedRides + " 次九折" : original;
  }
  const detail = option.extraRides
    ? "另付 " + option.extraRides + " 次，共 " + money(option.extraCost)
    : "用 " + option.usedRides + " 次，余 " + option.unusedRides + " 次";
  return "计次票 " + money(option.passPrice) + " · " + detail;
}

function optionRow(option, bestPrice, rides) {
  const row = document.createElement("tr");
  const label = document.createElement("th");
  const name = document.createElement("span");
  const detail = document.createElement("span");
  const price = document.createElement("td");

  label.scope = "row";
  name.className = "option-name";
  name.textContent = optionName(option);
  detail.className = "option-detail";
  detail.textContent = optionDetail(option, rides);
  price.className = "option-price";
  price.textContent = money(option.total);

  label.append(name);
  if (option.total === bestPrice) {
    const marker = document.createElement("span");
    marker.className = "best-label";
    marker.textContent = "最低";
    row.className = "best-row";
    label.append(marker);
  }
  label.append(detail);
  row.append(label, price);
  return row;
}

function showError(input, reveal) {
  let message = "";
  if (reveal && !input.validity.valid) {
    if (fareInputs.includes(input)) message = "请输入 0.01 到 999 元，最多两位小数。";
    if (input === ridesInput) message = "请输入 0 到 1000 之间的整数。";
    if (input === daysInput) message = "请输入 0 到 " + input.max + " 之间的整数。";
  }
  const error = document.querySelector("#" + input.id + "-error");
  error.textContent = message;
  error.hidden = !message;
  input.setAttribute("aria-invalid", String(Boolean(message)));
}

const months = monthlySchedule.map((schedule) => {
  const row = monthTemplate.content.firstElementChild.cloneNode(true);
  const button = row.querySelector(".month-button");
  const label = schedule.year + " 年 " + schedule.month + " 月";
  button.textContent = schedule.year + "." + String(schedule.month).padStart(2, "0");
  button.setAttribute("aria-label", label + "通勤详情");
  const month = {
    ...schedule, label, row, button,
    workdayCount: row.querySelector(".workday-count"),
    rideCount: row.querySelector(".ride-count"),
    plan: row.querySelector(".month-plan"),
    extra: row.querySelector(".month-extra"),
    cost: row.querySelector(".month-cost"),
    rideEdits: new Map(),
  };
  row.addEventListener("click", (event) => {
    if (!event.target.closest("button") && window.getSelection()?.type === "Range") return;
    button.focus({ preventScroll: true });
    toggleMonth(month);
  });
  return month;
});
let selectedMonth = null;
let focusMonth = months[0];
let selectedDate = null;
const dateButtons = new Map();
let planTimer;
let activeWorker;
monthBody.prepend(...months.map((month) => month.row));
calendarMonth.append(...months.map((month, index) => new Option(month.label, index)));

function splitRideCount(count) {
  return [Math.ceil(count / 2), Math.floor(count / 2)];
}

function dayRides(month, date) {
  return month.rideEdits.get(date.day) ?? splitRideCount(date.defaultRides);
}

function setDayRides(month, date, counts) {
  const defaultCount = date.defaultRides / 2;
  if (counts.every((count) => count === defaultCount)) month.rideEdits.delete(date.day);
  else month.rideEdits.set(date.day, counts);
}

function planningSettings() {
  const tier = ridePasses.find(({ rides }) => rides === Number(previousTier.value));
  const start = dayNumber(planStart.value);
  const alreadyPaid = Math.round(previousSpend.valueAsNumber * 100);
  if (!planStart.validity.valid || !previousSpend.validity.valid) {
    return { error: "请填写规划起点和已累计的普通票款。" };
  }

  let previousPass = null;
  if (tier) {
    if (!previousPurchase.validity.valid || !previousRemaining.validity.valid || !previousActivation.validity.valid) {
      return { error: "请补全已购次卡的日期和剩余次数。" };
    }
    const purchase = dayNumber(previousPurchase.value);
    const activation = previousActivation.value
      ? dayNumber(previousActivation.value)
      : Math.max(purchase, dayNumber(firstPlanDate));
    if (activation < purchase || activation > purchase + passActivationDaysAfterPurchase) {
      return { error: "激活日期需在购票当天或之后 7 个自然日内。" };
    }
    if (activation > start) {
      return { error: "请把规划起点设在激活当天或之后，再带入已有次卡余次。" };
    }
    previousPass = { purchase, activation, expires: activation + passValidityDaysAfterActivation,
      remaining: previousRemaining.valueAsNumber, rides: tier.rides, price: tier.price };
  }
  return { start, alreadyPaid, previousPass };
}

function emptyMonthActivity() {
  return { purchases: [], purchaseCost: 0, carried: new Map(), days: new Map(), scanCost: 0,
    scanCount: 0, periodScans: [0, 0], periodCosts: [0, 0], total: 0 };
}

function collectMonthlyActivity(steps, previousPass) {
  const activity = months.map(emptyMonthActivity);
  const initialCard = previousPass ? { ...previousPass } : null;
  let card = initialCard;
  for (const step of steps) {
    const month = activity[step.month];
    const day = month.days.get(step.day) ?? [];
    day.push(step);
    month.days.set(step.day, day);
    month.total += step.amount;
    if (step.action === scanRide) {
      month.scanCost += step.amount;
      month.scanCount += 1;
      month.periodScans[step.period] += 1;
      month.periodCosts[step.period] += step.amount;
      continue;
    }

    if (step.action >= 0) {
      const pass = ridePasses[step.action];
      card = { purchase: step.day, expires: step.day + passValidityDaysAfterActivation,
        rides: pass.rides, price: pass.price };
      month.purchases.push({ ...card, ride: step.ride, period: step.period });
      month.purchaseCost += step.amount;
    }
    if (card === null) throw new Error("Expected an active ride pass");
    if (card === initialCard || card.purchase < months[step.month].days[0].day) {
      month.carried.set(card, (month.carried.get(card) ?? 0) + 1);
    }
  }
  return activity;
}

function cancelCalculation() {
  clearTimeout(planTimer);
  activeWorker?.terminate();
  activeWorker = null;
}

function renderBoard() {
  cancelCalculation();
  const settings = planningSettings();
  planError.textContent = settings.error ?? "";
  planError.hidden = !settings.error;
  const start = planStart.validity.valid ? dayNumber(planStart.value) : dayNumber(firstPlanDate);
  const fares = fareForm.checkValidity()
    ? [morningFare, separateFares.checked ? eveningFare : morningFare].map((input) => Math.round(input.valueAsNumber * 100))
    : null;
  const trips = [];
  let workdays = 0;
  months.forEach((month, index) => {
    month.available = month.days.filter(({ day }) => day >= start);
    month.trips = [];
    month.periodRides = [0, 0];
    month.quote = null;
    const workdayCount = month.available.filter(({ defaultRides }) => defaultRides > 0).length;
    for (const date of month.available) {
      let ride = 0;
      dayRides(month, date).forEach((count, period) => {
        month.periodRides[period] += count;
        for (let trip = 0; trip < count; trip += 1) {
          ride += 1;
          month.trips.push({ day: date.day, month: index, ride, period, fare: fares?.[period] });
        }
      });
    }
    month.rides = month.trips.length;
    trips.push(...month.trips);
    workdays += workdayCount;
    month.workdayCount.textContent = workdayCount + " 个工作日";
    month.rideCount.textContent = month.rides + " 次";
  });
  yearDays.textContent = workdays + " 天";
  yearRides.textContent = trips.length + " 次";

  const { previousPass } = settings;
  const startMonth = months.findIndex((month) => month.days.at(-1).day >= start);
  const objective = planObjective.value;
  planObjectiveNote.textContent = objective === "monthly"
    ? "优先省当月，同价再比较下个月。"
    : "统筹购卡日期，降低全年总支出。";
  previousNote.hidden = !previousPass;
  if (previousPass) {
    previousNote.textContent = "上次 " + shortDate(previousPass.purchase) + " 买了 " + previousPass.rides
      + " 次票，" + shortDate(previousPass.expires) + " 运营结束后到期。"
      + (previousPass.expires < start ? "规划起点时已过期。" : "带入剩余 " + previousPass.remaining + " 次。");
  }

  if (settings.error || fares === null) {
    renderCosts(null, settings, startMonth);
    return;
  }

  const context = { ...settings, startMonth, objective };
  const renderLocally = () => renderCosts(planCommute(trips, context), context, startMonth);
  if (!trips.length || typeof Worker !== "function" || !["http:", "https:"].includes(location.protocol)) {
    renderLocally();
    return;
  }

  try {
    const worker = new Worker("plan-worker.js");
    activeWorker = worker;
    planStatus.hidden = false;
    renderMonthDetail();
    worker.onmessage = ({ data }) => {
      if (worker !== activeWorker) return;
      cancelCalculation();
      renderCosts(data, context, startMonth);
    };
    worker.onerror = () => {
      if (worker !== activeWorker) return;
      cancelCalculation();
      renderLocally();
    };
    worker.postMessage({ trips, settings: context });
  } catch {
    cancelCalculation();
    renderLocally();
  }
}

function renderCosts(result, settings, startMonth) {
  planStatus.hidden = true;
  const { previousPass } = settings;
  const activity = result ? collectMonthlyActivity(result.steps, previousPass) : null;
  let scanTotal = 0;
  let scanFullPriceRides = 0;
  let scanDiscountedRides = 0;
  let purchaseTotal = 0;

  months.forEach((month, index) => {
    month.activity = activity?.[index] ?? null;
    month.alreadyPaid = index === startMonth ? settings.alreadyPaid : 0;
    month.extra.textContent = "";
    if (!month.available.length || !month.activity) {
      month.plan.textContent = month.available.length ? "—" : "规划起点前";
      month.cost.textContent = "—";
      return;
    }
    const scanQuote = priceScannedTrips(month.trips, month.alreadyPaid);
    scanTotal += scanQuote.total;
    scanFullPriceRides += scanQuote.fullPriceRides;
    scanDiscountedRides += scanQuote.discountedRides;
    purchaseTotal += month.activity.purchaseCost;
    const { purchases, carried, scanCount, total } = month.activity;
    const carriedCount = Array.from(carried.values()).reduce((sum, rides) => sum + rides, 0);
    month.plan.textContent = purchases.length
      ? purchases.map((pass) => shortDate(pass.purchase) + " 买 " + pass.rides + " 次票").join("；")
      : scanCount ? "刷卡 / 扫码" : carriedCount ? "续用次卡 " + carriedCount + " 次" : "无需购票";
    const extra = [];
    if (carriedCount && (purchases.length || scanCount)) extra.push("续用 " + carriedCount + " 次");
    if (scanCount && purchases.length) extra.push("刷卡 / 扫码 " + scanCount + " 次");
    month.extra.textContent = extra.join(" · ");
    month.cost.textContent = money(total);
  });
  yearCost.textContent = result ? money(result.total) : "—";
  yearSaved.textContent = result ? money(scanTotal - result.total) : "—";
  yearCalculation.hidden = !result;
  if (result) {
    yearObjectiveNote.textContent = settings.objective === "monthly"
      ? "先选当月最低支出。同价方案带着有效余次继续比下月。"
      : "按日期比较扣次、扫码和购卡，选整个规划期支出最低的安排。";
    renderCalculation(yearCalculationLines, [
      ["购卡", money(purchaseTotal)],
      ["刷卡 / 扫码", money(result.total - purchaseTotal)],
      ["计划期合计", money(result.total)],
      ["全程刷卡 / 扫码", money(scanTotal), scanFullPriceRides + " 次原价 · " + scanDiscountedRides + " 次九折"],
      ["预计节省", money(scanTotal - result.total), money(scanTotal) + " − " + money(result.total)],
    ]);
  }
  const recorded = (previousPass?.price ?? 0) + (settings.alreadyPaid ?? 0);
  knownSpending.hidden = !result || !recorded;
  if (result && recorded) {
    knownSpending.textContent = "计入已填写的付款 " + money(recorded)
      + "，已知支出合计 " + money(result.total + recorded) + "。";
  }
  renderMonthDetail();
}

function queuePlan() {
  cancelCalculation();
  planStatus.hidden = false;
  planTimer = setTimeout(renderBoard, 100);
  renderMonthDetail();
}

function countInput() {
  return daysInput.disabled ? ridesInput : daysInput;
}

function setCountMode(toDays) {
  ridesInput.disabled = toDays;
  ridesField.hidden = toDays;
  daysInput.disabled = !toDays;
  daysField.hidden = !toDays;
  countLabel.htmlFor = countInput().id;
  countLabel.textContent = toDays ? "往返通勤天数" : "预计乘车次数";
  modeButton.textContent = toDays ? "按乘车次数填" : "按往返天数填";
  showError(ridesInput, false);
  showError(daysInput, false);
}

function setMonthInputs(month, toDays) {
  let rides = 0;
  let roundTripDays = 0;
  for (const date of month.available) {
    const [morning, evening] = dayRides(month, date);
    rides += morning + evening;
    if (morning === 1 && evening === 1) roundTripDays += 1;
  }
  daysInput.max = month.available.length;
  ridesInput.value = rides;
  daysInput.value = roundTripDays * 2 === rides ? roundTripDays : "";
  setCountMode(toDays);
}

function appendLine(list, text) {
  const line = document.createElement("li");
  line.textContent = text;
  list.append(line);
}

function appendMonthAction(title, detail) {
  const item = document.createElement("li");
  const heading = document.createElement("strong");
  const note = document.createElement("span");
  heading.textContent = title;
  note.textContent = detail;
  item.append(heading, note);
  monthActions.append(item);
}

function scanAmount({ amount, fare }) {
  return money(amount) + (amount < fare ? "（九折）" : "");
}

function renderCalculation(list, lines) {
  list.replaceChildren(...lines.map(([label, amount, detail]) => {
    const row = document.createElement("div");
    const name = document.createElement("dt");
    const value = document.createElement("dd");
    name.textContent = label;
    value.textContent = amount;
    if (detail) {
      const note = document.createElement("span");
      note.className = "calculation-note";
      note.textContent = detail;
      name.append(note);
    }
    row.append(name, value);
    return row;
  }));
}

function renderMonthCalculation(month) {
  const { activity, periodRides, rides, alreadyPaid } = month;
  const { carried, scanCount } = activity;
  const carriedRides = Array.from(carried.values()).reduce((sum, count) => sum + count, 0);
  const passRides = rides - scanCount;
  const rideLines = periodNames.map((label, period) => [label, periodRides[period] + " 次"]);
  if (passRides) {
    rideLines.push(["次卡扣次", passRides + " 次", "续用 " + carriedRides + " 次 · 新购 " + (passRides - carriedRides) + " 次"]);
  }
  renderCalculation(monthRideLines, rideLines);

  monthScanSummary.hidden = !scanCount && !alreadyPaid;
  scanDetail.hidden = !scanCount;
  if (monthScanSummary.hidden) return;

  let spent = alreadyPaid;
  let reachedThreshold = "";
  const payments = new Map();
  scanTitle.textContent = "逐笔刷卡 / 扫码（" + scanCount + " 次）";
  scanDates.replaceChildren();
  for (const [day, steps] of activity.days) {
    const scans = steps.filter(({ action }) => action === scanRide);
    if (!scans.length) continue;
    appendLine(scanDates, shortDate(day) + " · " + scans.map(({ period, fare, amount }) => (
      periodNames[period] + " " + scanAmount({ fare, amount })
    )).join("；"));
    for (const { period, ride, amount } of scans) {
      const discounted = spent >= discountThreshold;
      const key = period * 2 + Number(discounted);
      const group = payments.get(key) ?? { count: 0, amount };
      group.count += 1;
      payments.set(key, group);
      spent += amount;
      if (!discounted && spent >= discountThreshold) {
        reachedThreshold = shortDate(day) + "当天第 " + ride + " 趟后累计 " + money(spent)
          + "，下一趟刷卡 / 扫码起享九折。";
      }
    }
  }
  const paymentLines = scanCount ? periodNames.map((label, period) => {
    const details = ["原价", "九折"].flatMap((rate, index) => {
      const group = payments.get(period * 2 + index);
      return group ? [rate + " " + group.count + " 次 × " + money(group.amount)] : [];
    });
    return [label + " · " + activity.periodScans[period] + " 次", money(activity.periodCosts[period]), details.join("\n")];
  }) : [];
  renderCalculation(monthCalculationLines, paymentLines);

  const opening = alreadyPaid ? "规划前已累计 " + money(alreadyPaid) + "。" : "";
  const progress = alreadyPaid >= discountThreshold
    ? "本月后续刷卡 / 扫码享九折。"
    : reachedThreshold || "预计累计 " + money(spent) + "，距 " + money(discountThreshold)
      + " 九折门槛还差 " + money(discountThreshold - spent) + "。";
  monthDiscountProgress.textContent = opening + progress;
}

function renderFocusMonth() {
  if (!selectedMonth && !focusMonth.available.length) {
    focusMonth = months.find((month) => month.available.length) ?? focusMonth;
  }
  const { month, available, rides, activity, plan, extra } = focusMonth;
  const calculating = !planStatus.hidden;
  focusMonthHeading.textContent = month + " 月购票安排";
  focusRides.textContent = available.length ? rides + " 趟通勤" : "规划起点前";
  focusCalendar.disabled = !available.length;
  focusCalendar.firstElementChild.textContent = "查看 " + month + " 月日历";
  focusCost.textContent = activity && available.length && !calculating ? money(activity.total) : "—";
  focusPlan.textContent = !available.length ? "本月在规划起点之前"
    : calculating ? "正在更新购票安排…" : activity ? plan.textContent : "请检查票价和规划设置";
  focusExtra.textContent = activity && !calculating ? extra.textContent : "";
}

function renderMonthDetail() {
  renderFocusMonth();
  if (!selectedMonth) return;
  monthEdit.hidden = !selectedMonth.available.length;
  resetButton.hidden = selectedMonth.rideEdits.size === 0 && countInput().validity.valid;
  const { activity, rides } = selectedMonth;
  monthPrices.hidden = !planStatus.hidden || !activity
    || !countInput().validity.valid || !selectedMonth.available.length;
  renderMonthCalendar(monthPrices.hidden ? null : activity);
  if (monthPrices.hidden) return;

  monthResult.textContent = money(activity.total);
  renderCalculation(monthPaymentLines, [
    ["购卡", money(activity.purchaseCost)],
    ["刷卡 / 扫码", money(activity.scanCost)],
  ]);
  if (monthCalculation.open) renderMonthCalculation(selectedMonth);
  monthActions.replaceChildren();
  for (const [pass, used] of activity.carried) {
    appendMonthAction("续用 " + pass.rides + " 次票 · 本月用 " + used + " 次",
      shortDate(pass.purchase) + " 购入 · 有效至 " + shortDate(pass.expires));
  }
  for (const pass of activity.purchases) {
    appendMonthAction(shortDate(pass.purchase) + " " + periodNames[pass.period] + "买 " + pass.rides + " 次票",
      "第 " + pass.ride + " 趟前激活 · " + money(pass.price) + " · 有效至 " + shortDate(pass.expires));
  }
  monthComparison.hidden = rides === 0;
  renderMonthComparison();
}

function renderMonthComparison() {
  if (!selectedMonth || monthPrices.hidden || monthComparison.hidden || !monthComparison.open) return;
  const month = selectedMonth;
  month.quote ??= compareScheduledFares(month.trips, month.alreadyPaid);
  optionsBody.replaceChildren(...month.quote.options.map((option) => optionRow(option, month.quote.best.total, month.rides)));
}

function buildCalendar(month) {
  calendarDays.replaceChildren();
  dateButtons.clear();
  const leadingDays = (month.days[0].weekday + 6) % 7;
  const weeks = Math.ceil((leadingDays + month.days.length) / 7);
  for (let week = 0; week < weeks; week += 1) {
    const row = calendarDays.insertRow();
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const cell = row.insertCell();
      const dateIndex = week * 7 + weekday - leadingDays;
      const date = month.days[dateIndex];
      if (!date) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-controls", calendarDayDetail.id);
      button.setAttribute("aria-haspopup", "dialog");
      button.addEventListener("click", () => {
        selectedDate = date;
        renderMonthCalendar(monthPrices.hidden ? null : month.activity);
        calendarDayDetail.showModal();
      });
      dateButtons.set(date, button);
      cell.append(button);
    }
  }
}

function renderMonthCalendar(activity) {
  const month = selectedMonth;
  const firstDate = month.available[0];
  if (!month.available.includes(selectedDate)) selectedDate = firstDate ?? null;
  calendarKey.hidden = !firstDate;
  calendarUnavailable.hidden = Boolean(firstDate);

  let dateNumber = 0;
  for (const [date, button] of dateButtons) {
    dateNumber += 1;
    const available = Boolean(firstDate && date.day >= firstDate.day);
    const [morning, evening] = available ? dayRides(month, date) : [0, 0];
    const rides = morning + evening;
    const status = !available ? "规划前" : rides > 2 ? rides + " 次"
      : morning && evening ? "往返" : morning ? "早上" : evening ? "晚上" : "休息";
    const tags = [];
    const accessibleTags = [];
    const steps = activity?.days.get(date.day);
    if (steps) {
      const purchases = steps.filter(({ action }) => action >= 0);
      const uses = steps.filter(({ action }) => action !== scanRide).length;
      const scanCost = steps.reduce((sum, { action, amount }) => sum + (action === scanRide ? amount : 0), 0);
      if (purchases.length) {
        const description = purchases.length === 1 ? ridePasses[purchases[0].action].rides + " 次" : purchases.length + " 张";
        tags.push(["buy", "买" + description.replace(" ", "")]);
        accessibleTags.push("买 " + description + "票");
      }
      if (uses) {
        tags.push(["pass", "扣" + uses + "次"]);
        accessibleTags.push("次卡扣 " + uses + " 次");
      }
      if (uses < steps.length) {
        tags.push(["scan", money(scanCost)]);
        accessibleTags.push("刷卡或扫码 " + money(scanCost));
      }
    }
    button.disabled = !available;
    button.setAttribute("aria-pressed", String(date === selectedDate));
    button.setAttribute("aria-label", [shortDate(date.day), status, ...accessibleTags].join("，"));
    button.classList.toggle("has-rides", Boolean(rides));
    button.replaceChildren();
    for (const [kind, text] of [["number", String(dateNumber)], ["status", status]]) {
      const label = document.createElement("span");
      label.className = "calendar-" + kind;
      label.textContent = text;
      button.append(label);
    }
    if (tags.length) {
      const group = document.createElement("span");
      group.className = "calendar-tags";
      for (const [kind, text] of tags) {
        const label = document.createElement("span");
        const detail = document.createElement("span");
        label.className = "calendar-" + kind;
        detail.className = "calendar-tag-detail";
        detail.textContent = text.slice(1);
        label.append(text[0], detail);
        group.append(label);
      }
      button.append(group);
    }
  }
  if (!selectedDate) return;

  const counts = dayRides(month, selectedDate);
  calendarDate.textContent = shortDate(selectedDate.day) + " · 星期" + weekdayNames[selectedDate.weekday];
  for (const button of calendarRideOptions) {
    button.setAttribute("aria-pressed", String(button.dataset.rides === counts.join(",")));
  }
  calendarTrips.replaceChildren();
  if (!counts.some(Boolean)) {
    calendarCost.textContent = "当天休息";
    return;
  }
  if (!activity) {
    calendarCost.textContent = planStatus.hidden ? "待计算费用" : "计算中…";
    return;
  }
  const steps = activity.days.get(selectedDate.day) ?? [];
  calendarCost.textContent = "预计支付 " + money(steps.reduce((sum, { amount }) => sum + amount, 0));
  for (const step of steps) {
    const { action, period, amount } = step;
    const option = action === scanRide ? "刷卡 / 扫码 " + scanAmount(step)
      : action >= 0 ? "买 " + ridePasses[action].rides + " 次票 " + money(amount) + "，扣 1 次"
      : "次卡扣 1 次";
    appendLine(calendarTrips, periodNames[period] + " · " + option);
  }
}

function toggleMonth(month) {
  if (selectedMonth === month) {
    selectMonth(null);
    return;
  }
  selectMonth(month);
}

function selectMonth(month) {
  const changed = selectedMonth !== month;
  if (selectedMonth) selectedMonth.button.setAttribute("aria-expanded", "false");
  selectedMonth = month;
  detailRow.hidden = !month || !calendarView.hidden;
  if (!month) return;
  focusMonth = month;

  month.button.setAttribute("aria-expanded", String(calendarView.hidden));
  if (changed) {
    monthTitle.textContent = month.label + "通勤明细";
    calendarDisclosure.open = !calendarView.hidden;
    monthEdit.open = monthCalculation.open = scanDetail.open = monthComparison.open = false;
    setMonthInputs(month, false);
    buildCalendar(month);
    month.row.after(detailRow);
  }
  const index = months.indexOf(month);
  calendarMonth.value = index;
  previousMonth.disabled = index === 0;
  nextMonth.disabled = index === months.length - 1;
  renderMonthDetail();
}

function setBoardView(calendar) {
  monthBoard.hidden = calendar;
  calendarView.hidden = !calendar;
  monthTitle.hidden = calendar;
  calendarDisclosure.open = calendar;
  calendarDisclosure.firstElementChild.hidden = calendar;
  showBoard.setAttribute("aria-pressed", String(!calendar));
  showCalendar.setAttribute("aria-pressed", String(calendar));
  if (calendar) {
    monthTitle.after(calendarDisclosure);
    calendarContent.append(monthPanel);
  } else {
    monthTitle.after(monthPrices);
    detailRow.firstElementChild.append(monthPanel);
  }
  selectMonth(selectedMonth ?? focusMonth);
}

function distributeRides(month, rides) {
  const sorted = [...month.available].sort((a, b) => b.defaultRides - a.defaultRides);
  const extraLayer = Math.max(0, Math.floor((rides - 1) / (sorted.length * 2))) * 2;
  const firstLayer = rides - extraLayer * sorted.length;
  month.rideEdits.clear();
  sorted.forEach((date, index) => {
    const count = extraLayer + Math.max(0, Math.min(2, firstLayer - index * 2));
    setDayRides(month, date, splitRideCount(count));
  });
}

function validateOnExit(form) {
  form.addEventListener("focusout", ({ target }) => {
    if (target instanceof HTMLInputElement && target.type === "number" && !target.disabled) showError(target, true);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const invalid = form.querySelector("input:invalid");
    if (invalid) {
      showError(invalid, true);
      invalid.focus();
    }
  });
}

function updateFareFields() {
  morningFareLabel.textContent = separateFares.checked ? "早上单程票价" : "单程票价";
  eveningFareField.hidden = eveningFare.disabled = !separateFares.checked;
}

validateOnExit(fareForm);
validateOnExit(monthForm);
planObjective.addEventListener("change", renderBoard);
separateFares.addEventListener("change", () => {
  if (separateFares.checked && !eveningFareEdited) eveningFare.value = morningFare.value;
  updateFareFields();
  showError(eveningFare, false);
  queuePlan();
});
fareForm.addEventListener("input", ({ target }) => {
  if (!fareInputs.includes(target)) return;
  if (target === eveningFare) eveningFareEdited = true;
  showError(target, false);
  queuePlan();
});
planForm.addEventListener("submit", (event) => event.preventDefault());
planForm.addEventListener("input", ({ target }) => {
  if (target === previousTier) {
    const enabled = Boolean(previousTier.value);
    previousFields.hidden = previousFields.disabled = !enabled;
    if (enabled) {
      previousRemaining.max = previousTier.value;
      previousRemaining.value = previousTier.value;
    }
  }
  renderBoard();
  if (selectedMonth && target === planStart) {
    setMonthInputs(selectedMonth, !daysInput.disabled);
    renderMonthDetail();
  }
});
monthForm.addEventListener("input", ({ target }) => {
  showError(target, false);
  if (target.validity.valid) {
    distributeRides(selectedMonth, target.valueAsNumber * (target === daysInput ? 2 : 1));
    queuePlan();
  } else {
    renderMonthDetail();
  }
});
modeButton.addEventListener("click", () => {
  setMonthInputs(selectedMonth, daysInput.disabled);
  countInput().focus();
  renderMonthDetail();
});
resetButton.addEventListener("click", () => {
  selectedMonth.rideEdits.clear();
  setMonthInputs(selectedMonth, !daysInput.disabled);
  countInput().focus();
  queuePlan();
});
monthComparison.addEventListener("toggle", renderMonthComparison);
monthCalculation.addEventListener("toggle", () => {
  if (monthCalculation.open && !monthPrices.hidden) renderMonthCalculation(selectedMonth);
});
editFare.addEventListener("click", () => {
  morningFare.focus({ preventScroll: true });
  morningFare.scrollIntoView({ block: "center" });
});
showBoard.addEventListener("click", () => { if (monthBoard.hidden) setBoardView(false); });
showCalendar.addEventListener("click", () => { if (calendarView.hidden) setBoardView(true); });
focusCalendar.addEventListener("click", () => {
  if (calendarView.hidden) setBoardView(true);
  calendarMonth.focus();
});
calendarDayDetail.addEventListener("close", () => dateButtons.get(selectedDate)?.focus({ preventScroll: true }));
calendarMonth.addEventListener("change", () => selectMonth(months[Number(calendarMonth.value)]));
previousMonth.addEventListener("click", () => selectMonth(months[Number(calendarMonth.value) - 1]));
nextMonth.addEventListener("click", () => selectMonth(months[Number(calendarMonth.value) + 1]));
for (const button of calendarRideOptions) {
  button.addEventListener("click", () => {
    if (button.getAttribute("aria-pressed") === "true") return;
    setDayRides(selectedMonth, selectedDate, button.dataset.rides.split(",").map(Number));
    setMonthInputs(selectedMonth, false);
    queuePlan();
  });
}

document.querySelector("#board").hidden = false;
updateFareFields();
renderBoard();
