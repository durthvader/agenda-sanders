// `endedOn` is exclusive; `endDate` is inclusive. A future series counts as
// fixed only if it still has at least one active day when it starts.
export function activeOrFutureFixedSeries(state, studentId, today) {
  return (state.fixedSeries || []).filter(series => {
    const firstActive = series.startDate > today ? series.startDate : today
    return series.studentId === studentId && series.endDate >= firstActive &&
      (!series.endedOn || series.endedOn > firstActive)
  }).sort((left, right) => {
    const leftDate = left.startDate > today ? left.startDate : today
    const rightDate = right.startDate > today ? right.startDate : today
    return leftDate.localeCompare(rightDate) || left.startDate.localeCompare(right.startDate)
  })
}

export function studentHasFixedSchedule(state, studentId, today) {
  return activeOrFutureFixedSeries(state, studentId, today).length > 0
}
