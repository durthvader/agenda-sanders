function localDate(iso) {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

export function scheduleConflict({ kind, date, start, end, endDate = date, studentName, blockReason }) {
  const interval = `das ${start} às ${end}${endDate !== date ? ` de ${localDate(endDate)}` : ''}`;
  const when = `Em ${localDate(date)},`;
  if (kind === 'block') {
    const reason = blockReason ? ` (${blockReason})` : '';
    if (start === '00:00' && end === '00:00' && endDate !== date) return `${when} há um bloqueio de dia inteiro${reason}.`;
    return `${when} há um bloqueio ${interval}${reason}.`;
  }
  return studentName ? `${when} ${studentName} tem aula ${interval}.` : `${when} já existe uma aula ${interval}.`;
}
