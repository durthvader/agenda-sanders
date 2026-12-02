function minute(time) {
  if (!/^\d\d:\d\d$/.test(time || '')) return NaN
  const [hour, minutes] = time.split(':').map(Number)
  return hour * 60 + minutes
}

export function tariffIncrease(tariff, rateCents) {
  return tariff?.type === 'fixed' ? tariff.amountCents : rateCents * (tariff?.percent ?? 0) / 100
}

export function selectTariff(settings, date, time, rateCents) {
  if (!date || !time) return undefined
  const day = new Date(date + 'T00:00:00Z').getUTCDay()
  const at = minute(time)
  const applicable = settings.tariffs.filter(tariff => {
    if (tariff.kind === 'holiday') return settings.holidays.some(holiday => holiday.date === date)
    if (tariff.kind === 'weekend') return day === 0 || day === 6
    if (tariff.kind === 'saturday') return day === 6
    if (tariff.kind === 'sunday') return day === 0
    if (tariff.kind !== 'time') return false
    const start = minute(tariff.start)
    const end = minute(tariff.end)
    return start < end ? start <= at && at < end : start <= at || at < end
  })
  return applicable.reduce((best, tariff) => !best || tariffIncrease(tariff, rateCents) > tariffIncrease(best, rateCents) ? tariff : best, undefined)
}

export function calculateLessonCharge(rateCents, duration, percent = 0, amountCents = 0) {
  return Math.round((rateCents * (100 + percent) / 100 + amountCents) * duration / 60)
}
