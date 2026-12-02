const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const DURATION_STEP = 30
const DEFAULT_LESSON_DURATION = 90
const AGENDA_TIMEZONE = 'America/Fortaleza'
const DEFAULT_SUBJECTS = ['Matemática', 'Português', 'Ciências', 'História', 'Geografia', 'Inglês', 'Física', 'Química', 'Biologia', 'Redação']
const contactTypesAllowed = new Set(['pai', 'mae', 'avos', 'tios', 'outro'])
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/
const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/
const zoneFormatters = new Map()

export class DomainError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'DomainError'
    this.status = status
  }
}

function fail(message, status = 400) {
  throw new DomainError(message, status)
}

function requiredText(value, field, maxLength = 120) {
  const result = optionalText(value, field, maxLength)
  if (!result) fail(`Preencha ${field}.`)
  return result
}

function optionalText(value, field, maxLength = 120) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.trim().length > maxLength) {
    fail(`Use até ${maxLength} caracteres em ${field}.`)
  }
  return value.trim()
}

function boundedInteger(value, field, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(`Confira ${field}.`)
  }
  return value
}

function lessonDuration(value, field, previous) {
  const minutes = boundedInteger(value, field, 1, 1440)
  if (minutes !== previous && minutes % DURATION_STEP !== 0) {
    fail('Escolha uma duração em múltiplos de 30 minutos.')
  }
  return minutes
}

function asObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('Confira os dados enviados.')
  }
  return value
}

function readDate(value, field = 'a data') {
  const match = typeof value === 'string' ? datePattern.exec(value) : null
  if (!match || +match[1] < 1900) fail(`Confira ${field}.`)
  const result = Date.UTC(+match[1], +match[2] - 1, +match[3])
  if (dateFromEpoch(result) !== value) fail(`Confira ${field}.`)
  return result
}

function dateFromEpoch(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10)
}

function readTime(value, field = 'o horário') {
  const match = typeof value === 'string' ? timePattern.exec(value) : null
  if (!match) fail(`Confira ${field}.`)
  return +match[1] * 60 + +match[2]
}

function zoneFormatter(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length > 100) fail('Escolha um fuso horário válido.')
  if (!zoneFormatters.has(timeZone)) {
    try {
      if (zoneFormatters.size >= 64) zoneFormatters.clear()
      zoneFormatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }))
    } catch {
      fail('Escolha um fuso horário válido.')
    }
  }
  return zoneFormatters.get(timeZone)
}

function localParts(timestamp, timeZone) {
  const parts = Object.fromEntries(zoneFormatter(timeZone).formatToParts(timestamp).map(({ type, value }) => [type, value]))
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    seconds: Number(parts.second),
  }
}

function localStart(date, time, timeZone) {
  const localClock = readDate(date) + readTime(time) * MINUTE_MS
  const candidateOffsets = new Set([-DAY_MS, 0, DAY_MS].map(delta => {
    const reference = localClock + delta
    const local = localParts(reference, timeZone)
    const [year, month, day] = local.date.split('-').map(Number)
    return Date.UTC(year, month - 1, day) + readTime(local.time) * MINUTE_MS + local.seconds * 1000 - reference
  }))
  const matches = [...candidateOffsets].map(offset => localClock - offset).filter(candidate => {
    const local = localParts(candidate, timeZone)
    return local.date === date && local.time === time && local.seconds === 0
  })
  if (!matches.length) fail('Escolha outro horário para essa data. O relógio muda nesse dia.')
  return Math.min(...matches)
}

function getRecord(items, id, entity) {
  const record = items.find(item => item.id === id)
  if (!record) fail(`${entity} indisponível. Atualize a página e tente novamente.`, 404)
  return record
}

function overlaps(firstStart, firstEnd, secondStart, secondEnd) {
  return firstStart < secondEnd && secondStart < firstEnd
}

export function initialState() {
  return {
    settings: {
      timezone: AGENDA_TIMEZONE,
      availability: [1, 2, 3, 4, 5].map(day => ({ day, start: '08:00', end: '18:00' })),
      tariffs: [],
      holidays: [],
      subjects: [...DEFAULT_SUBJECTS],
    },
    students: [],
    contacts: [],
    lessons: [],
    blocks: [],
    payments: [],
  }
}

function arrayField(value, field, maxLength) {
  if (!Array.isArray(value) || value.length > maxLength) fail(`Confira ${field}.`)
  return value
}

function subjectKey(value) {
  return typeof value === 'string' ? value.trim().normalize('NFC').toLocaleLowerCase('pt-BR') : ''
}

export function legacySubjectCatalog(lessons) {
  const subjects = new Map(DEFAULT_SUBJECTS.map(label => [subjectKey(label), label]))
  for (const lesson of lessons) {
    const key = subjectKey(lesson.subject)
    if (key && !subjects.has(key)) subjects.set(key, lesson.subject.trim())
  }
  return [...subjects.values()]
}

function readSubjects(value) {
  if (!Array.isArray(value)) fail('Confira a lista de matérias.')
  const keys = new Set()
  return value.map(item => {
    const label = requiredText(item, 'o nome da matéria')
    const key = subjectKey(label)
    if (keys.has(key)) fail(`A matéria “${label}” aparece mais de uma vez na lista.`)
    keys.add(key)
    return label
  })
}

function rememberSubject(state, subject, previousSubject) {
  const key = subjectKey(subject)
  if (!key || key === subjectKey(previousSubject)) return
  const { subjects } = state.settings
  if (subjects.some(label => subjectKey(label) === key)) return
  subjects.push(subject)
}

function saveContact(state, data) {
  const current = data.id ? getRecord(state.contacts, data.id, 'Contato') : null
  const contact = {
    id: current?.id ?? crypto.randomUUID(),
    name: requiredText(data.name, 'o nome do contato'),
    phone: optionalText(data.phone, 'o telefone do contato', 40),
  }
  if (current) Object.assign(current, contact)
  else state.contacts.push(contact)
  return contact
}

function saveStudent(state, data, now) {
  const current = data.id ? getRecord(state.students, data.id, 'Aluno') : null
  const contactIds = [...new Set(arrayField(data.contactIds ?? current?.contactIds ?? [], 'os contatos do aluno', 30))]
  const financialContactId = data.financialContactId === undefined ? current?.financialContactId ?? null : data.financialContactId || null
  if (financialContactId && !contactIds.includes(financialContactId)) contactIds.push(financialContactId)
  for (const contactId of contactIds) getRecord(state.contacts, contactId, 'Contato')

  const requestedTypes = data.contactTypes === undefined ? current?.contactTypes : data.contactTypes
  const contactTypes = {}
  for (const [contactId, type] of Object.entries(asObject(requestedTypes ?? {}))) {
    if (!contactIds.includes(contactId) || type == null || type === '') continue
    if (!contactTypesAllowed.has(type)) fail('Escolha um tipo válido para cada contato.')
    contactTypes[contactId] = type
  }

  const active = data.active ?? current?.active ?? true
  if (typeof active !== 'boolean') fail('Escolha a situação do aluno.')
  const student = {
    id: current?.id ?? crypto.randomUUID(),
    createdAt: current?.createdAt ?? now.toISOString(),
    name: requiredText(data.name, 'o nome do aluno'),
    phone: optionalText(data.phone, 'o telefone do aluno', 40),
    address: optionalText(data.address, 'o endereço do aluno', 400),
    active,
    contactIds,
    contactTypes,
    financialContactId,
    duration: lessonDuration(data.duration ?? current?.duration ?? DEFAULT_LESSON_DURATION, 'a duração padrão', current?.duration),
    rateCents: boundedInteger(data.rateCents ?? 0, 'o valor por hora', 0, 10_000_000),
    location: optionalText(data.location ?? 'presencial', 'o local da aula'),
  }
  if (current) Object.assign(current, student)
  else state.students.push(student)
  return student
}

function endMinute(value, field) {
  return value === '24:00' ? 1440 : readTime(value, field)
}

function tariffAdjustment(settings, date, time) {
  const day = new Date(readDate(date)).getUTCDay()
  const startMinute = readTime(time)
  const isHoliday = settings.holidays.some(holiday => holiday.date === date)
  const applicable = settings.tariffs.filter(tariff => {
    if (tariff.kind === 'holiday') return isHoliday
    if (tariff.kind === 'weekend') return day === 0 || day === 6
    const start = readTime(tariff.start)
    const end = endMinute(tariff.end)
    if (start < end) return start <= startMinute && startMinute < end
    return start <= startMinute || startMinute < end
  })
  return applicable.reduce((best, tariff) => best && best.percent >= tariff.percent ? best : tariff, null)
}

function calculateCharge(rateCents, duration, adjustmentPercent) {
  return Math.round(rateCents * duration * (100 + adjustmentPercent) / 6000)
}

function lessonTime(date, time, duration, timezone) {
  const start = localStart(date, time, timezone)
  const end = start + duration * MINUTE_MS
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() }
}

function blockTime(block, timezone) {
  const start = localStart(block.date, block.start, timezone)
  const end = block.end === '24:00'
    ? localStart(dateFromEpoch(readDate(block.date) + DAY_MS), '00:00', timezone)
    : localStart(block.date, block.end, timezone)
  if (start >= end) fail('Escolha um horário de fim posterior ao início do bloqueio.')
  return { start, end }
}

function savedBlockTime(block, timezone) {
  if (!block.startsAt || !block.endsAt) return blockTime(block, timezone)
  return { start: Date.parse(block.startsAt), end: Date.parse(block.endsAt) }
}

function ensureFree(state, lesson, excludedId) {
  const start = Date.parse(lesson.startsAt)
  const end = Date.parse(lesson.endsAt)
  const localDate = lesson.date.split('-').reverse().join('/')
  const blocked = state.blocks.some(block => {
    const interval = savedBlockTime(block, state.settings.timezone)
    return overlaps(start, end, interval.start, interval.end)
  })
  if (blocked) fail(`Este horário tem um bloqueio (${localDate}, ${lesson.time}).`, 409)
  const conflict = state.lessons.some(other =>
    other.id !== excludedId && other.status === 'scheduled' &&
    overlaps(start, end, Date.parse(other.startsAt), Date.parse(other.endsAt))
  )
  if (conflict) fail(`Já existe uma aula neste horário (${localDate}, ${lesson.time}).`, 409)
}

function buildLesson(state, data, student, { current, previousDuration = current?.duration } = {}) {
  const date = data.date
  const time = data.time
  const defaultDuration = student.duration > 0 && student.duration % DURATION_STEP === 0
    ? student.duration
    : DEFAULT_LESSON_DURATION
  const duration = lessonDuration(data.duration ?? defaultDuration, 'a duração da aula', previousDuration)
  const rateCents = boundedInteger(data.rateCents ?? student.rateCents, 'o valor por hora', 0, 10_000_000)
  const subject = optionalText(data.subject, 'a matéria da aula')
  const location = requiredText(data.location ?? student.location, 'o local da aula')
  const address = optionalText(data.address ?? (location === 'online' ? '' : student.address), 'o endereço da aula', 400)
  const times = lessonTime(date, time, duration, state.settings.timezone)
  const sameSchedule = current && date === current.date && time === current.time
  const tariff = sameSchedule ? null : tariffAdjustment(state.settings, date, time)
  const adjustmentPercent = (sameSchedule ? current.adjustmentPercent : tariff?.percent) ?? 0
  const tariffName = (sameSchedule ? current.tariffName : tariff?.name) ?? ''
  const payerContactId = current?.studentId === student.id ? current.payerContactId : student.financialContactId
  return {
    id: current?.id ?? crypto.randomUUID(),
    studentId: student.id,
    payerContactId,
    date,
    time,
    ...times,
    duration,
    subject,
    rateCents,
    location,
    address,
    estimateCents: calculateCharge(rateCents, duration, adjustmentPercent),
    adjustmentPercent,
    tariffName,
    status: 'scheduled',
  }
}

function createLesson(state, data) {
  const student = getRecord(state.students, data.studentId, 'Aluno')
  if (!student.active) fail('Escolha um aluno ativo para marcar a aula.', 409)
  const firstDate = readDate(data.date)
  const repeatWeeks = boundedInteger(data.repeatWeeks ?? 1, 'a quantidade de semanas', 1, 104)
  const seriesId = repeatWeeks > 1 ? crypto.randomUUID() : null
  const dates = Array.from({ length: repeatWeeks }, (_, index) => dateFromEpoch(firstDate + index * 7 * DAY_MS))
  const exceptions = new Set(arrayField(data.exceptions ?? [], 'as datas de exceção', 104))
  for (const date of exceptions) {
    if (!dates.includes(date)) fail('Escolha datas de exceção dentro da série semanal.')
  }
  const created = dates.filter(date => !exceptions.has(date)).map(date => {
    const lesson = buildLesson(state, { ...data, date }, student)
    ensureFree(state, lesson)
    if (seriesId) lesson.seriesId = seriesId
    return lesson
  })
  if (!created.length) fail('Mantenha pelo menos uma data na agenda.')
  rememberSubject(state, created[0].subject)
  state.lessons.push(...created)
  return { lessons: created }
}

function editLesson(state, data) {
  const current = getRecord(state.lessons, data.id, 'Aula')
  if (current.status !== 'scheduled') fail('Escolha uma aula agendada para editar.', 409)
  const student = getRecord(state.students, data.studentId ?? current.studentId, 'Aluno')
  if (!student.active && current.studentId !== student.id) fail('Escolha um aluno ativo para marcar a aula.', 409)
  const lesson = buildLesson(state, { ...current, ...data }, student, { current })
  ensureFree(state, lesson, current.id)
  rememberSubject(state, lesson.subject, current.subject)
  Object.assign(current, lesson)
  return current
}

function resolveLesson(state, data, now) {
  const current = getRecord(state.lessons, data.id, 'Aula')
  if (current.status !== 'scheduled') fail('Esta aula já foi confirmada. Atualize a página para ver o resultado.', 409)
  return saveLessonResult(state, current, data, now)
}

function reviseLesson(state, data, now) {
  const current = getRecord(state.lessons, data.id, 'Aula')
  if (current.status === 'scheduled') fail('Confirme a aula antes de corrigir o resultado.', 409)
  const hasReplacement = current.status === 'rescheduled' || current.replacementId
  if (hasReplacement && (data.status !== 'rescheduled' || data.replacement != null)) {
    fail('Corrija o motivo ou o valor da aula remarcada. Edite o horário na aula substituta.', 409)
  }

  const paidCents = totalPaid(state, current.id)
  if (data.status !== 'scheduled') return saveLessonResult(state, current, data, now, paidCents)
  if (paidCents > 0) fail('Esta aula já tem recebimento registrado. Ajuste o resultado mantendo o valor recebido.', 409)
  const times = lessonTime(current.date, current.time, current.duration, state.settings.timezone)
  ensureFree(state, { ...current, ...times }, current.id)
  Object.assign(current, times, { status: 'scheduled' })
  for (const field of ['actualDuration', 'chargeCents', 'reason', 'cancelledBy', 'resolutionDate', 'resolvedAt']) {
    delete current[field]
  }
  return current
}

function saveLessonResult(state, current, data, now, paidCents = 0) {
  const status = data.status
  if (!['completed', 'cancelled', 'no-show', 'rescheduled'].includes(status)) fail('Escolha o resultado da aula.')
  const nowMs = now.getTime()
  const originalEndsAt = Date.parse(current.endsAt)
  if ((status === 'completed' || status === 'no-show') && nowMs < originalEndsAt) {
    fail('Confirme o resultado depois que o horário da aula terminar.', 409)
  }

  const sameResult = status === current.status
  const previousActual = sameResult ? current.actualDuration : undefined
  const requestedDuration = data.actualDuration ?? previousActual ?? current.duration
  const previousDuration = requestedDuration === previousActual ? previousActual : current.duration
  const actualDuration = status === 'completed'
    ? lessonDuration(requestedDuration, 'a duração realizada', previousDuration)
    : 0
  const calculatedCharge = status === 'completed'
    ? calculateCharge(current.rateCents, actualDuration, current.adjustmentPercent ?? 0)
    : 0
  const defaultCharge = sameResult && actualDuration === previousActual ? current.chargeCents ?? calculatedCharge : calculatedCharge
  const chargeCents = boundedInteger(data.chargeCents ?? defaultCharge, 'o valor a cobrar', 0, 2_000_000_000)
  if (chargeCents < paidCents) fail('Informe um valor a cobrar igual ou maior que o total recebido para esta aula.', 409)
  const subject = status === 'completed' && data.subject !== undefined
    ? optionalText(data.subject, 'a matéria da aula')
    : current.subject
  const defaultReason = sameResult ? current.reason : undefined
  const reason = optionalText(data.reason === undefined ? defaultReason : data.reason, 'o motivo', 400)
  const defaultAuthor = sameResult ? current.cancelledBy : status === 'no-show' ? 'student' : ''
  const author = sameResult && status === 'rescheduled' ? defaultAuthor : data.cancelledBy ?? defaultAuthor
  const cancelledBy = status === 'completed' ? '' : optionalText(author, 'quem cancelou', 60)
  let replacement
  if (status === 'rescheduled' && current.status !== 'rescheduled' && !current.replacementId) {
    const student = getRecord(state.students, current.studentId, 'Aluno')
    if (!student.active) fail('Ative o aluno para remarcar a aula.', 409)
    const { date, time } = asObject(data.replacement)
    if (date === current.date && time === current.time) fail('Escolha uma nova data ou horário para remarcar a aula.')
    replacement = buildLesson(state, { ...current, date, time }, student, { previousDuration: current.duration })
    if (nowMs < originalEndsAt && Date.parse(replacement.startsAt) < nowMs) fail('Escolha um horário futuro para remarcar a aula.')
    ensureFree(state, replacement, current.id)
    replacement.originalId = current.id
    replacement.payerContactId = current.payerContactId
    if (current.seriesId) replacement.seriesId = current.seriesId
  }

  const result = {
    status,
    subject,
    actualDuration,
    chargeCents,
    reason,
    cancelledBy,
    resolutionDate: current.resolutionDate ?? localParts(now.getTime(), state.settings.timezone).date,
    resolvedAt: current.resolvedAt ?? now.toISOString(),
  }
  if (status === 'completed') rememberSubject(state, subject, current.subject)
  Object.assign(current, result)
  if (replacement) {
    current.replacementId = replacement.id
    state.lessons.push(replacement)
  }
  return current
}

function saveBlock(state, data) {
  const current = data.id ? getRecord(state.blocks, data.id, 'Bloqueio') : null
  const block = {
    id: current?.id ?? crypto.randomUUID(),
    date: data.date,
    start: data.start,
    end: data.end,
    reason: optionalText(data.reason, 'o motivo do bloqueio', 200),
  }
  const interval = blockTime(block, state.settings.timezone)
  const conflictingLesson = state.lessons.some(lesson => lesson.status === 'scheduled' &&
    overlaps(interval.start, interval.end, Date.parse(lesson.startsAt), Date.parse(lesson.endsAt)))
  if (conflictingLesson) fail('Já existe uma aula nesse horário. Edite o horário da aula ou do bloqueio.', 409)
  const conflictingBlock = state.blocks.some(other => {
    if (other.id === current?.id) return false
    const times = savedBlockTime(other, state.settings.timezone)
    return overlaps(interval.start, interval.end, times.start, times.end)
  })
  if (conflictingBlock) fail('Já existe um bloqueio nesse horário. Ajuste o intervalo.', 409)
  block.startsAt = new Date(interval.start).toISOString()
  block.endsAt = new Date(interval.end).toISOString()
  if (current) Object.assign(current, block)
  else state.blocks.push(block)
  return block
}

function deleteBlock(state, data) {
  const block = getRecord(state.blocks, data.id, 'Bloqueio')
  state.blocks.splice(state.blocks.indexOf(block), 1)
  return { id: block.id }
}

function totalPaid(state, lessonId) {
  return state.payments.reduce((sum, payment) => payment.lessonId === lessonId ? sum + payment.amountCents : sum, 0)
}

function addPayment(state, data, now) {
  const lesson = getRecord(state.lessons, data.lessonId, 'Aula')
  if (lesson.status === 'scheduled') fail('Confirme o resultado da aula antes de registrar o recebimento.', 409)
  const amountCents = boundedInteger(data.amountCents, 'o valor recebido', 1, 2_000_000_000)
  const paidCents = totalPaid(state, lesson.id)
  const remainingCents = lesson.chargeCents - paidCents
  if (amountCents > remainingCents) fail('Digite um valor até o saldo em aberto da aula.', 409)
  readDate(data.date, 'a data do recebimento')
  if (data.date > localParts(now.getTime(), state.settings.timezone).date) fail('Informe a data em que você recebeu o pagamento.')
  const payment = {
    id: crypto.randomUUID(),
    lessonId: lesson.id,
    amountCents,
    date: data.date,
    note: optionalText(data.note, 'a observação do recebimento', 300),
  }
  state.payments.push(payment)
  return payment
}

function readAvailability(value) {
  const slots = arrayField(value, 'os horários de disponibilidade', 70).map(item => {
    const slot = asObject(item)
    const day = boundedInteger(slot.day, 'o dia da semana', 0, 6)
    const start = readTime(slot.start, 'o início da disponibilidade')
    const end = endMinute(slot.end, 'o fim da disponibilidade')
    if (start >= end) fail('Escolha um fim posterior ao início da disponibilidade.')
    return { day, start: slot.start, end: slot.end }
  }).sort((first, second) => first.day - second.day || first.start.localeCompare(second.start))
  for (let index = 1; index < slots.length; index += 1) {
    const previous = slots[index - 1]
    const current = slots[index]
    if (previous.day === current.day && previous.end > current.start) fail('Ajuste as faixas de disponibilidade que se sobrepõem.')
  }
  return slots
}

function readTariffs(value) {
  const ids = new Set()
  return arrayField(value, 'os ajustes de preço', 50).map(item => {
    const data = asObject(item)
    const { kind, percent } = data
    if (!['holiday', 'weekend', 'time'].includes(kind)) fail('Escolha o tipo do ajuste de preço.')
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < -100 || percent > 500) {
      fail('Informe um ajuste entre -100% e 500%.')
    }
    const tariff = {
      id: data.id ? requiredText(data.id, 'o identificador do ajuste') : crypto.randomUUID(),
      name: requiredText(data.name, 'o nome do ajuste'),
      kind,
      percent,
    }
    if (ids.has(tariff.id)) fail('Confira os ajustes de preço repetidos.')
    ids.add(tariff.id)
    if (kind === 'time') {
      const start = readTime(data.start, 'o início da faixa do ajuste')
      const end = endMinute(data.end, 'o fim da faixa do ajuste')
      if (start === end) fail('Escolha horários diferentes para o início e o fim da faixa.')
      tariff.start = data.start
      tariff.end = data.end
    }
    return tariff
  })
}

function readHolidays(value) {
  const dates = new Set()
  return arrayField(value, 'os feriados', 400).map(item => {
    const data = asObject(item)
    readDate(data.date, 'a data do feriado')
    if (dates.has(data.date)) fail('Cadastre um feriado por data.')
    dates.add(data.date)
    return { date: data.date, name: requiredText(data.name, 'o nome do feriado') }
  }).sort((first, second) => first.date.localeCompare(second.date))
}

function saveSettings(state, data) {
  const timezone = AGENDA_TIMEZONE
  const settings = {
    timezone,
    availability: readAvailability(data.availability),
    tariffs: readTariffs(data.tariffs),
    holidays: readHolidays(data.holidays),
    subjects: data.subjects === undefined ? state.settings.subjects : readSubjects(data.subjects),
  }
  if (timezone !== state.settings.timezone) {
    const lessons = state.lessons.map(lesson => lesson.status === 'scheduled' ? {
      ...lesson,
      ...lessonTime(lesson.date, lesson.time, lesson.duration, timezone),
    } : lesson)
    const blocks = state.blocks.map(block => {
      const interval = blockTime(block, timezone)
      return { ...block, startsAt: new Date(interval.start).toISOString(), endsAt: new Date(interval.end).toISOString() }
    })
    const intervals = [...lessons.filter(lesson => lesson.status === 'scheduled'), ...blocks]
      .sort((first, second) => first.startsAt.localeCompare(second.startsAt))
    for (let index = 1; index < intervals.length; index += 1) {
      if (intervals[index].startsAt < intervals[index - 1].endsAt) {
        fail('O novo fuso cria uma sobreposição. Ajuste os horários da agenda antes de salvar.', 409)
      }
    }
    state.lessons = lessons
    state.blocks = blocks
  }
  state.settings = settings
  return settings
}

export function applyAction(state, action, value, now = new Date()) {
  const data = asObject(value)
  switch (action) {
    case 'student.save': return saveStudent(state, data, now)
    case 'contact.save': return saveContact(state, data)
    case 'lesson.create': return createLesson(state, data)
    case 'lesson.edit': return editLesson(state, data)
    case 'lesson.resolve': return resolveLesson(state, data, now)
    case 'lesson.revise': return reviseLesson(state, data, now)
    case 'block.save': return saveBlock(state, data)
    case 'block.delete': return deleteBlock(state, data)
    case 'payment.add': return addPayment(state, data, now)
    case 'settings.save': return saveSettings(state, data)
    default: fail('Ação indisponível.', 404)
  }
}
