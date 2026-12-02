import { DEFAULT_PIX_CITY, normalizePixSettings } from '../public/modules/pix.js'
import { scheduleConflict } from '../public/modules/schedule-conflict.js'
import { calculateLessonCharge, selectTariff } from '../public/modules/tariffs.js'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const DURATION_STEP = 30
const DEFAULT_LESSON_DURATION = 90
const AGENDA_TIMEZONE = 'America/Fortaleza'
const DEFAULT_SUBJECTS = ['Matemática', 'Português', 'Ciências', 'História', 'Geografia', 'Inglês', 'Física', 'Química', 'Biologia', 'Redação']
const contactTypesAllowed = new Set(['pai', 'mae', 'avos', 'tios', 'outro'])
const lessonResultStatuses = new Set(['completed', 'cancelled', 'no-show', 'rescheduled'])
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
      pix: null,
    },
    students: [],
    schools: [],
    contacts: [],
    lessons: [],
    blocks: [],
    payments: [],
    billingCharges: [],
    fixedSeries: [],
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

function ownedContact(state, contactId, studentId) {
  const contact = getRecord(state.contacts, contactId, 'Contato')
  if (contact.studentId !== studentId) fail('Escolha um contato desta ficha.', 409)
  return contact
}

function readContactType(value) {
  if (value == null || value === '') return ''
  if (!contactTypesAllowed.has(value)) fail('Escolha um tipo válido para cada contato.')
  return value
}

function prepareStudentContacts(state, data, studentId) {
  const contactIds = []
  const contactTypes = {}
  const changes = []
  let financialContactId = null

  for (const value of arrayField(data, 'os contatos do aluno', 30)) {
    const draft = asObject(value)
    if (draft.id !== undefined && (typeof draft.id !== 'string' || !draft.id)) {
      fail('Confira os contatos do aluno.')
    }
    if (draft.financial !== undefined && typeof draft.financial !== 'boolean') {
      fail('Escolha o responsável financeiro.')
    }
    const current = draft.id === undefined ? null : ownedContact(state, draft.id, studentId)
    const id = current?.id ?? crypto.randomUUID()
    if (contactIds.includes(id)) fail('Inclua cada contato uma vez na ficha.')
    const contact = {
      id,
      studentId,
      name: requiredText(draft.name, 'o nome do contato'),
      phone: optionalText(draft.phone, 'o telefone do contato', 40),
    }
    const type = readContactType(draft.type)
    if (type) contactTypes[id] = type
    if (draft.financial) {
      if (financialContactId) fail('Escolha um único responsável financeiro.')
      financialContactId = id
    }
    contactIds.push(id)
    changes.push({ current, contact })
  }

  return { contactIds, contactTypes, financialContactId, changes }
}

function readStudentContactLinks(state, data, current, studentId) {
  const contactIds = [...new Set(arrayField(data.contactIds ?? current?.contactIds ?? [], 'os contatos do aluno', 30))]
  const financialContactId = data.financialContactId === undefined ? current?.financialContactId ?? null : data.financialContactId || null
  if (financialContactId && !contactIds.includes(financialContactId)) contactIds.push(financialContactId)
  for (const contactId of contactIds) ownedContact(state, contactId, studentId)

  const requestedTypes = data.contactTypes === undefined ? current?.contactTypes : data.contactTypes
  const contactTypes = {}
  for (const [contactId, type] of Object.entries(asObject(requestedTypes ?? {}))) {
    if (!contactIds.includes(contactId)) continue
    const validatedType = readContactType(type)
    if (validatedType) contactTypes[contactId] = validatedType
  }

  return { contactIds, contactTypes, financialContactId, changes: [] }
}

function saveSchool(state, data) {
  const current = data.id ? getRecord(state.schools, data.id, 'Colégio') : null
  const name = requiredText(data.name, 'o nome do colégio')
  if (state.schools.some(school => school !== current
    && school.name.localeCompare(name, 'pt-BR', { sensitivity: 'base' }) === 0)) {
    fail('Já existe um colégio com esse nome.', 409)
  }
  if (current) {
    current.name = name
    return current
  }
  const school = { id: crypto.randomUUID(), name }
  state.schools.push(school)
  return school
}

function saveStudent(state, data, now) {
  const current = data.id ? getRecord(state.students, data.id, 'Aluno') : null
  if (data.updateUnbilledLessons !== undefined && typeof data.updateUnbilledLessons !== 'boolean') {
    fail('Confira a opção de atualizar as aulas.')
  }
  if (data.updateUnbilledLessons && !current) fail('Salve o aluno antes de atualizar as aulas.')
  const id = current?.id ?? crypto.randomUUID()
  const schoolId = data.schoolId === undefined ? current?.schoolId : data.schoolId
  if (schoolId != null && schoolId !== '') getRecord(state.schools, schoolId, 'Colégio')
  const { contactIds, contactTypes, financialContactId, changes } = data.contacts === undefined
    ? readStudentContactLinks(state, data, current, id)
    : prepareStudentContacts(state, data.contacts, id)

  const active = data.active ?? current?.active ?? true
  if (typeof active !== 'boolean') fail('Escolha a situação do aluno.')
  const isFixed = data.isFixed ?? current?.isFixed ?? false
  if (typeof isFixed !== 'boolean') fail('Confira a marcação de aluno fixo.')
  const today = localParts(now.getTime(), state.settings.timezone).date
  if (!isFixed && current?.isFixed && state.fixedSeries.some(series => {
    const firstActive = today > series.startDate ? today : series.startDate
    return series.studentId === id && series.endDate >= firstActive && (!series.endedOn || series.endedOn > firstActive)
  })) {
    fail('Encerre os horários fixos ativos na escala antes de desmarcar o aluno fixo.', 409)
  }
  const student = {
    id,
    createdAt: current?.createdAt ?? now.toISOString(),
    name: requiredText(data.name, 'o nome do aluno'),
    schoolId: schoolId || null,
    phone: optionalText(data.phone, 'o telefone do aluno', 40),
    address: optionalText(data.address, 'o endereço do aluno', 400),
    active,
    isFixed,
    contactIds,
    contactTypes,
    financialContactId,
    duration: lessonDuration(data.duration ?? current?.duration ?? DEFAULT_LESSON_DURATION, 'a duração padrão', current?.duration),
    rateCents: boundedInteger(data.rateCents ?? 0, 'o valor por hora', 0, 10_000_000),
    location: optionalText(data.location ?? current?.location ?? 'presencial', 'o local da aula'),
  }
  for (const change of changes) {
    if (change.current) Object.assign(change.current, change.contact)
    else state.contacts.push(change.contact)
  }
  if (current) Object.assign(current, student)
  else state.students.push(student)
  if (data.updateUnbilledLessons) {
    const charged = activeChargeIds(state)
    const paid = new Set(state.payments.map(payment => payment.lessonId))
    for (const lesson of state.lessons) {
      if (lesson.studentId === id && !charged.has(lesson.id) && !paid.has(lesson.id)) {
        lesson.payerContactId = financialContactId
      }
    }
  }
  return student
}

function deleteStudent(state, data) {
  const student = getRecord(state.students, data.id, 'Aluno')
  if (state.lessons.some(lesson => lesson.studentId === student.id)) {
    fail('Remova todas as aulas deste aluno antes de excluir o cadastro.', 409)
  }
  if (state.billingCharges.some(charge => charge.studentId === student.id && !charge.cancelledAt) ||
      state.payments.some(payment => payment.studentId === student.id)) {
    fail('Desfaça os pagamentos e cobranças deste aluno antes de excluir o cadastro.', 409)
  }
  state.contacts = state.contacts.filter(contact => contact.studentId !== student.id)
  state.fixedSeries = state.fixedSeries.filter(series => series.studentId !== student.id)
  state.students.splice(state.students.indexOf(student), 1)
  return student
}

function endMinute(value, field) {
  return value === '24:00' ? 1440 : readTime(value, field)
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
  const start = Date.parse(block.startsAt)
  const end = Date.parse(block.endsAt)
  return start < end ? { start, end } : blockTime(block, timezone)
}

function savedLessonTime(lesson, timezone) {
  const start = Date.parse(lesson.startsAt)
  const end = Date.parse(lesson.endsAt)
  if (start < end) return { start, end }
  const times = lessonTime(lesson.date, lesson.time, lesson.duration, timezone)
  return { start: Date.parse(times.startsAt), end: Date.parse(times.endsAt) }
}

function conflictDescription(interval, timezone, details) {
  const start = localParts(interval.start, timezone)
  const end = localParts(interval.end, timezone)
  return scheduleConflict({ ...details, date: start.date, start: start.time, end: end.time, endDate: end.date })
}

function ensureFree(state, requested, { lessonId, replacementId, blockId, advice = 'Escolha outro horário.' } = {}) {
  for (const block of state.blocks) {
    if (block.id === blockId) continue
    const interval = savedBlockTime(block, state.settings.timezone)
    if (overlaps(requested.start, requested.end, interval.start, interval.end)) {
      const conflict = conflictDescription(interval, state.settings.timezone, { kind: 'block', blockReason: block.reason })
      fail(`${conflict} ${advice}`, 409)
    }
  }
  for (const lesson of state.lessons) {
    if (lesson.id === lessonId || lesson.id === replacementId || lesson.status !== 'scheduled') continue
    const interval = savedLessonTime(lesson, state.settings.timezone)
    if (overlaps(requested.start, requested.end, interval.start, interval.end)) {
      const studentName = state.students.find(student => student.id === lesson.studentId)?.name
      const conflict = conflictDescription(interval, state.settings.timezone, { kind: 'lesson', studentName })
      fail(`${conflict} ${advice}`, 409)
    }
  }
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
  const location = requiredText(data.location ?? 'presencial', 'o local da aula')
  const address = location === 'online' ? '' : optionalText(
    data.address === undefined ? student.address : data.address, 'o endereço da aula', 400,
  )
  const times = lessonTime(date, time, duration, state.settings.timezone)
  const sameSchedule = current && date === current.date && time === current.time
  const tariff = sameSchedule ? null : selectTariff(state.settings, date, time, rateCents)
  const adjustmentPercent = (sameSchedule ? current.adjustmentPercent : tariff?.percent) ?? 0
  const adjustmentCentsPerHour = (sameSchedule ? current.adjustmentCentsPerHour : tariff?.amountCents) ?? 0
  const adjustmentType = (sameSchedule ? current.adjustmentType : tariff?.type) ?? 'percent'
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
    estimateCents: calculateLessonCharge(rateCents, duration, adjustmentPercent, adjustmentCentsPerHour),
    adjustmentPercent,
    adjustmentCentsPerHour,
    adjustmentType,
    tariffName,
    status: 'scheduled',
  }
}

function createLesson(state, data, now) {
  const student = getRecord(state.students, data.studentId, 'Aluno')
  if (!student.active) fail('Escolha um aluno ativo para marcar a aula.', 409)
  const firstDate = readDate(data.date)
  const fixed = data.fixedUntil !== undefined
  let repeatWeeks
  if (fixed) {
    const endDate = readDate(data.fixedUntil)
    const today = localParts(now.getTime(), state.settings.timezone).date
    if (data.date < today) fail('Escolha uma data inicial de hoje em diante para a aula fixa.')
    if (endDate < firstDate) fail('Escolha uma data final igual ou posterior à primeira aula.')
    repeatWeeks = Math.floor((endDate - firstDate) / (7 * DAY_MS)) + 1
    if (repeatWeeks > 104) fail('Escolha um período de até 104 semanas para as aulas fixas.')
  } else repeatWeeks = boundedInteger(data.repeatWeeks ?? 1, 'a quantidade de semanas', 1, 104)
  const seriesId = !fixed && repeatWeeks > 1 ? crypto.randomUUID() : null
  const semesters = new Map()
  const dates = Array.from({ length: repeatWeeks }, (_, index) => dateFromEpoch(firstDate + index * 7 * DAY_MS))
  const exceptions = new Set(arrayField(data.exceptions ?? [], 'as datas de exceção', 104))
  for (const date of exceptions) {
    if (!dates.includes(date)) fail('Escolha datas de exceção dentro da série semanal.')
  }
  const created = dates.filter(date => !exceptions.has(date)).map(date => {
    const lesson = buildLesson(state, { ...data, date }, student)
    if (fixed && savedLessonTime(lesson, state.settings.timezone).start <= now.getTime()) fail('Escolha um horário futuro para a primeira aula fixa.', 409)
    const advice = seriesId || fixed
      ? `Ajuste o horário da série ou pule a ocorrência de ${date.split('-').reverse().join('/')}.`
      : undefined
    ensureFree(state, savedLessonTime(lesson, state.settings.timezone), { advice })
    if (seriesId) lesson.seriesId = seriesId
    if (fixed) {
      const year = date.slice(0, 4)
      const firstHalf = Number(date.slice(5, 7)) <= 6
      const key = `${year}-${firstHalf ? '1' : '2'}`
      if (!semesters.has(key)) {
        const start = `${year}-${firstHalf ? '01-01' : '07-01'}`
        const end = `${year}-${firstHalf ? '06-30' : '12-31'}`
        semesters.set(key, { id: crypto.randomUUID(), startDate: data.date > start ? data.date : start,
          endDate: data.fixedUntil < end ? data.fixedUntil : end, first: lesson })
      }
      lesson.seriesId = semesters.get(key).id
      lesson.fixedSeriesId = semesters.get(key).id
    }
    return lesson
  })
  if (!created.length) fail('Mantenha pelo menos uma data na agenda.')
  rememberSubject(state, created[0].subject)
  state.lessons.push(...created)
  if (fixed) {
    for (const group of semesters.values()) {
      const first = group.first
      state.fixedSeries.push({
        id: group.id, studentId: student.id, startDate: group.startDate, endDate: group.endDate,
        segments: [{ from: group.startDate, weekday: new Date(firstDate).getUTCDay(), time: first.time,
          duration: first.duration, rateCents: first.rateCents, subject: first.subject,
          location: first.location, address: first.address }],
      })
    }
    student.isFixed = true
  }
  return { lessons: created }
}

function deleteLesson(state, data) {
  const lesson = getRecord(state.lessons, data.id, 'Aula')
  if (lesson.originalId || lesson.replacementId || lesson.status === 'rescheduled' ||
      state.lessons.some(other => other.id !== lesson.id && (other.originalId === lesson.id || other.replacementId === lesson.id))) {
    fail('Desfaça toda a sequência de remarcações antes de excluir a aula, começando pela última.', 409)
  }
  ensureLessonResultUnbilled(state, lesson.id)
  if (state.payments.some(payment => payment.lessonId === lesson.id)) {
    fail('Desfaça o pagamento desta aula em Receber → Histórico antes de excluí-la.', 409)
  }
  if (lesson.status !== 'scheduled') {
    fail('Desfaça a confirmação do resultado em Aulas → Histórico antes de excluir a aula.', 409)
  }
  state.lessons.splice(state.lessons.indexOf(lesson), 1)
  return lesson
}

function editLesson(state, data) {
  const current = getRecord(state.lessons, data.id, 'Aula')
  if (current.status !== 'scheduled') fail('Escolha uma aula agendada para editar.', 409)
  const student = getRecord(state.students, data.studentId ?? current.studentId, 'Aluno')
  const sameStudent = current.studentId === student.id
  if (!student.active && !sameStudent) fail('Escolha um aluno ativo para marcar a aula.', 409)
  const address = data.address === undefined && sameStudent && current.location !== 'online' ? current.address : data.address
  const lesson = buildLesson(state, { ...current, ...data, address }, student, { current })
  ensureFree(state, savedLessonTime(lesson, state.settings.timezone), { lessonId: current.id })
  rememberSubject(state, lesson.subject, current.subject)
  Object.assign(current, lesson)
  if (current.fixedSeriesId) current.fixedDetached = true
  return current
}

function fixedEligible(state, series, from, now) {
  const billed = activeChargeIds(state)
  const paid = new Set(state.payments.map(payment => payment.lessonId))
  return state.lessons.filter(lesson => lesson.fixedSeriesId === series.id && lesson.date >= from && lesson.date <= series.endDate &&
    (!series.endedOn || lesson.date < series.endedOn) &&
    lesson.status === 'scheduled' && !lesson.fixedDetached && !lesson.originalId && !lesson.replacementId &&
    !state.lessons.some(other => other.id !== lesson.id && (other.originalId === lesson.id || other.replacementId === lesson.id)) &&
    !billed.has(lesson.id) && !paid.has(lesson.id) && savedLessonTime(lesson, state.settings.timezone).start > now.getTime())
}

function fixedFrom(state, series, value, now) {
  readDate(value)
  const today = localParts(now.getTime(), state.settings.timezone).date
  if (value < today || value < series.startDate || value > series.endDate || (series.endedOn && value >= series.endedOn)) {
    fail('Escolha uma data de hoje em diante dentro do período ativo deste horário fixo.', 409)
  }
  return value
}

function ensureExpectedFixedIds(expected, lessons) {
  const ids = arrayField(expected, 'as aulas da revisão', 104)
  if (ids.some(id => typeof id !== 'string') || ids.length !== lessons.length ||
      new Set(ids).size !== ids.length || lessons.some(lesson => !ids.includes(lesson.id))) {
    fail('As aulas a alterar mudaram. Reabra a escala e revise a operação novamente.', 409)
  }
}

function updateFixedSeries(state, data, now) {
  const series = getRecord(state.fixedSeries, data.id, 'Horário fixo')
  const from = fixedFrom(state, series, data.from, now)
  const weekday = boundedInteger(data.weekday, 'o dia da semana', 0, 6)
  readTime(data.time, 'o horário da aula')
  const student = getRecord(state.students, series.studentId, 'Aluno')
  const updateLessons = data.updateLessons === undefined ? true : data.updateLessons
  if (typeof updateLessons !== 'boolean') fail('Escolha se deseja atualizar as próximas aulas.')
  const eligible = fixedEligible(state, series, from, now)
  const selected = (updateLessons ? eligible : []).map(lesson => {
    const originalDay = new Date(readDate(lesson.date)).getUTCDay()
    const date = dateFromEpoch(readDate(lesson.date) + (weekday - originalDay) * DAY_MS)
    return { lesson, date }
  }).filter(item => item.date >= from && item.date <= series.endDate && (!series.endedOn || item.date < series.endedOn))
  if (updateLessons) ensureExpectedFixedIds(data.expectedIds, selected.map(item => item.lesson))
  const selectedIds = new Set(selected.map(({ lesson }) => lesson.id))
  const preview = { ...state, lessons: state.lessons.filter(lesson => !selectedIds.has(lesson.id)) }
  const changes = selected.map(({ lesson, date }) => {
    const next = buildLesson(state, { ...lesson, date, time: data.time, duration: data.duration,
      rateCents: data.rateCents, subject: data.subject, location: data.location, address: data.address }, student, { current: lesson })
    if (savedLessonTime(next, state.settings.timezone).start <= now.getTime()) fail('Escolha um horário futuro para as aulas alteradas.', 409)
    ensureFree(preview, savedLessonTime(next, state.settings.timezone), { advice: 'Nenhuma aula foi alterada. Resolva o conflito e tente novamente.' })
    preview.lessons.push(next)
    return { lesson, next }
  })
  // Validate the proposed template even when all existing occurrences are exceptions.
  const probeDate = selected[0]?.date ?? from
  const template = buildLesson(state, { studentId: student.id, date: probeDate, time: data.time,
    duration: data.duration, rateCents: data.rateCents, subject: data.subject, location: data.location, address: data.address }, student)
  for (const { lesson, next } of changes) Object.assign(lesson, next)
  if (updateLessons) for (const lesson of eligible) if (!selectedIds.has(lesson.id)) lesson.fixedDetached = true
  series.segments = [...series.segments.filter(segment => segment.from < from), {
    from, weekday, time: template.time, duration: template.duration, rateCents: template.rateCents,
    subject: template.subject, location: template.location, address: template.address,
  }]
  rememberSubject(state, template.subject)
  return { changed: changes.length, preserved: state.lessons.filter(lesson => lesson.fixedSeriesId === series.id && lesson.date >= from && !selectedIds.has(lesson.id)).length }
}

function stopFixedSeries(state, data, now) {
  const series = getRecord(state.fixedSeries, data.id, 'Horário fixo')
  const from = fixedFrom(state, series, data.from, now)
  if (typeof data.removeFuture !== 'boolean') fail('Escolha o que fazer com as próximas aulas.')
  const eligible = fixedEligible(state, series, from, now)
  if (data.removeFuture) {
    ensureExpectedFixedIds(data.expectedIds, eligible)
    const removed = new Set(eligible.map(lesson => lesson.id))
    state.lessons = state.lessons.filter(lesson => !removed.has(lesson.id))
  }
  series.endedOn = from
  return { removed: data.removeFuture ? eligible.length : 0 }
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
  ensureLessonResultUnbilled(state, current.id)
  if (paidCents > 0) fail('Desfaça o pagamento desta aula em Receber → Histórico antes de voltar para A confirmar.', 409)
  return reopenLesson(state, current)
}

function reopenLesson(state, current, replacement) {
  const times = lessonTime(current.date, current.time, current.duration, state.settings.timezone)
  const advice = current.status === 'rescheduled' ? 'Libere o horário original na Agenda e tente novamente.' : undefined
  ensureFree(state, { start: Date.parse(times.startsAt), end: Date.parse(times.endsAt) }, {
    lessonId: current.id, replacementId: replacement?.id, advice,
  })
  Object.assign(current, times, { status: 'scheduled' })
  for (const field of ['actualDuration', 'chargeCents', 'reason', 'cancelledBy', 'resolutionDate', 'resolvedAt', 'replacementId']) {
    delete current[field]
  }
  if (replacement) state.lessons.splice(state.lessons.indexOf(replacement), 1)
  return current
}

function undoReschedule(state, data) {
  const current = getRecord(state.lessons, data.id, 'Aula')
  if (current.status !== 'rescheduled') fail('Escolha uma aula remarcada para desfazer a remarcação.', 409)
  const replacements = state.lessons.filter(lesson => lesson.id === current.replacementId || lesson.originalId === current.id)
  const [replacement] = replacements
  if (replacements.length > 1 || (replacement && (replacement === current ||
    (replacement.originalId && replacement.originalId !== current.id) ||
    state.lessons.some(lesson => lesson !== current && lesson.replacementId === replacement.id)))) {
    fail('O vínculo entre as aulas está inconsistente. Revise as aulas na Agenda.', 409)
  }
  if (replacement && (replacement.status === 'rescheduled' || replacement.replacementId ||
    state.lessons.some(lesson => lesson.originalId === replacement.id))) {
    fail('Desfaça primeiro a última remarcação da aula substituta.', 409)
  }
  const active = activeChargeIds(state)
  for (const [lesson, label] of [[current, 'original'], [replacement, 'substituta']]) {
    if (!lesson) continue
    const chargeId = active.get(lesson.id)
    if (chargeId && hasChargePayments(state, chargeId)) {
      fail(`Abra Receber → Histórico e desfaça os pagamentos da cobrança da aula ${label} antes de desfazer a remarcação.`, 409)
    }
    if (chargeId) fail(`Abra Cobrar → Histórico e desfaça o envio da cobrança da aula ${label} antes de desfazer a remarcação.`, 409)
    if (state.payments.some(payment => payment.lessonId === lesson.id)) {
      fail(`Abra Receber → Histórico e desfaça o pagamento da aula ${label} antes de desfazer a remarcação.`, 409)
    }
  }
  if (replacement && replacement.status !== 'scheduled') {
    fail('A aula substituta já tem resultado. Desfaça a confirmação dela no Histórico antes de desfazer a remarcação.', 409)
  }
  return reopenLesson(state, current, replacement)
}

function saveLessonResult(state, current, data, now, paidCents = 0) {
  const status = data.status
  if (!lessonResultStatuses.has(status)) fail('Escolha o resultado da aula.')
  const nowMs = now.getTime()
  const originalEndsAt = savedLessonTime(current, state.settings.timezone).end
  if ((status === 'completed' || status === 'no-show') && nowMs < originalEndsAt) {
    fail('Confirme o resultado depois que o horário da aula terminar.', 409)
  }

  const sameResult = status === current.status
  const previousActual = sameResult ? current.actualDuration ?? (status === 'completed' ? current.duration : 0) : undefined
  const requestedDuration = data.actualDuration ?? previousActual ?? current.duration
  const previousDuration = requestedDuration === previousActual ? previousActual : current.duration
  const actualDuration = status === 'completed'
    ? lessonDuration(requestedDuration, 'a duração realizada', previousDuration)
    : 0
  const calculatedCharge = status === 'completed'
    ? calculateLessonCharge(current.rateCents, actualDuration, current.adjustmentPercent ?? 0, current.adjustmentCentsPerHour ?? 0)
    : 0
  const defaultCharge = sameResult && actualDuration === previousActual ? current.chargeCents ?? calculatedCharge : calculatedCharge
  const chargeCents = boundedInteger(data.chargeCents ?? defaultCharge, 'o valor a cobrar', 0, 2_000_000_000)
  const subject = status === 'completed'
    ? optionalText(data.subject === undefined ? current.subject : data.subject, 'a matéria da aula')
    : current.subject
  if (status === 'completed' && !subject) fail('Selecione a matéria.')
  if (!sameResult || actualDuration !== previousActual || chargeCents !== current.chargeCents ||
      (subject ?? '') !== (current.subject ?? '')) {
    ensureLessonResultUnbilled(state, current.id)
  }
  if (chargeCents < paidCents) fail('Informe um valor a cobrar igual ou maior que o total recebido para esta aula.', 409)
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
    ensureFree(state, savedLessonTime(replacement, state.settings.timezone), { lessonId: current.id })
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
  ensureFree(state, interval, { blockId: current?.id, advice: 'Ajuste o intervalo do bloqueio.' })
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

function activeChargeIds(state) {
  const ids = new Map()
  for (const charge of state.billingCharges) {
    if (charge.cancelledAt) continue
    for (const item of charge.items) ids.set(item.id, charge.id)
  }
  return ids
}

function hasChargePayments(state, chargeId) {
  return state.payments.some(payment => payment.chargeId === chargeId)
}

function ensureLessonResultUnbilled(state, lessonId) {
  const chargeId = activeChargeIds(state).get(lessonId)
  if (!chargeId) return
  if (hasChargePayments(state, chargeId)) {
    fail('Desfaça os pagamentos desta cobrança em Receber → Histórico. Depois, desfaça o envio em Cobrar → Histórico.', 409)
  }
  fail('Desfaça o envio da cobrança em Cobrar → Histórico antes de alterar o resultado da aula.', 409)
}

function ensureUnbilled(state, lessonIds, message) {
  const active = activeChargeIds(state)
  if (lessonIds.some(id => active.has(id))) fail(message, 409)
}

function paymentDetails(state, data, now) {
  const date = data.date
  readDate(date, 'a data do recebimento')
  if (date > localParts(now.getTime(), state.settings.timezone).date) fail('Informe a data em que você recebeu o pagamento.')
  return { date, note: optionalText(data.note, 'a observação do recebimento', 300) }
}

function addPayment(state, data, now) {
  const lesson = getRecord(state.lessons, data.lessonId, 'Aula')
  if (lesson.status === 'scheduled') fail('Confirme o resultado da aula antes de registrar o recebimento.', 409)
  ensureUnbilled(state, [lesson.id], 'Registre o pagamento na cobrança enviada.')
  const amountCents = boundedInteger(data.amountCents, 'o valor recebido', 1, 2_000_000_000)
  const paidCents = totalPaid(state, lesson.id)
  const remainingCents = lesson.chargeCents - paidCents
  if (amountCents > remainingCents) fail('Digite um valor até o saldo em aberto da aula.', 409)
  const payment = {
    id: crypto.randomUUID(),
    lessonId: lesson.id,
    amountCents,
    ...paymentDetails(state, data, now),
  }
  state.payments.push(payment)
  return payment
}

function lessonBalances(state, studentId, lessonIds) {
  arrayField(lessonIds, 'as aulas selecionadas', 1000)
  const selected = new Set(lessonIds)
  if (!lessonIds.length || selected.size !== lessonIds.length || lessonIds.some(id => typeof id !== 'string' || !id)) {
    fail('Selecione cada aula uma vez.')
  }

  const lessons = state.lessons.filter(lesson => selected.has(lesson.id))
  if (lessons.length !== selected.size) fail('Alguma aula da seleção está indisponível. Atualize a página e tente novamente.', 404)
  const paidByLesson = new Map()
  for (const payment of state.payments) {
    if (selected.has(payment.lessonId)) {
      paidByLesson.set(payment.lessonId, (paidByLesson.get(payment.lessonId) ?? 0) + payment.amountCents)
    }
  }
  lessons.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id))

  return lessons.map(lesson => {
    if (lesson.studentId !== studentId) fail('Selecione as aulas do mesmo aluno.', 409)
    if (!lessonResultStatuses.has(lesson.status)) fail('Confirme o resultado das aulas antes de continuar.', 409)
    const paidCents = paidByLesson.get(lesson.id) ?? 0
    const balanceCents = lesson.chargeCents - paidCents
    if (!Number.isSafeInteger(balanceCents) || balanceCents < 0) fail('Confira o saldo das aulas.', 409)
    return { lesson, paidCents, balanceCents }
  })
}

function ensureOpenBalances(balances) {
  if (balances.some(({ balanceCents }) => balanceCents === 0)) fail('Selecione aulas com saldo em aberto.', 409)
}

function recordPaymentBatch(state, balances, data, now, chargeId) {
  const totalBalance = balances.reduce((sum, balance) => sum + balance.balanceCents, 0)
  const amountCents = boundedInteger(data.amountCents, 'o valor recebido', 1, Number.MAX_SAFE_INTEGER)
  if (amountCents > totalBalance) fail('Digite um valor até o saldo em aberto das aulas selecionadas.', 409)
  const details = paymentDetails(state, data, now)

  const batchId = crypto.randomUUID()
  const payments = []
  let remainingCents = amountCents
  for (const { lesson, balanceCents } of balances) {
    if (!remainingCents) break
    const allocation = Math.min(balanceCents, remainingCents)
    payments.push({
      id: crypto.randomUUID(), lessonId: lesson.id, amountCents: allocation, batchId, ...details,
      ...(chargeId ? { chargeId } : {}),
    })
    remainingCents -= allocation
  }
  state.payments.push(...payments)
  return { batchId, amountCents, payments }
}

function addPaymentBatch(state, data, now) {
  const student = getRecord(state.students, data.studentId, 'Aluno')
  const balances = lessonBalances(state, student.id, data.lessonIds)
  ensureOpenBalances(balances)
  ensureUnbilled(state, data.lessonIds, 'Registre o pagamento na cobrança enviada.')
  return recordPaymentBatch(state, balances, data, now)
}

function sendBillingCharge(state, data, now) {
  const student = getRecord(state.students, data.studentId, 'Aluno')
  const balances = lessonBalances(state, student.id, data.lessonIds)
  ensureOpenBalances(balances)
  ensureUnbilled(state, data.lessonIds, 'Há aulas da seleção em outra cobrança. Revise as aulas e tente novamente.')

  const contacts = new Map(state.contacts.map(contact => [contact.id, contact]))
  const payer = contacts.get(balances[0].lesson.payerContactId)
  if (balances.some(({ lesson }) => contacts.get(lesson.payerContactId) !== payer)) {
    fail('Selecione as aulas de um mesmo responsável financeiro.', 409)
  }
  const amountCents = balances.reduce((sum, item) => sum + item.balanceCents, 0)
  if (data.amountCents !== amountCents) fail('O saldo da cobrança mudou. Confira o valor e gere o PDF novamente.', 409)

  const charge = {
    id: crypto.randomUUID(),
    studentId: student.id,
    studentName: student.name,
    payerContactId: payer?.id ?? null,
    payerName: payer?.name ?? student.name,
    sentDate: localParts(now.getTime(), state.settings.timezone).date,
    sentAt: now.toISOString(),
    amountCents,
    items: balances.map(({ lesson, paidCents, balanceCents }) => {
      const { id, date, time, duration, actualDuration, subject, status, chargeCents } = lesson
      return { id, date, time, duration, actualDuration, subject, status, chargeCents, paidCents, balanceCents }
    }),
    pix: state.settings.pix ? { ...state.settings.pix } : null,
  }
  state.billingCharges.push(charge)
  return charge
}

function getActiveCharge(state, id) {
  const charge = getRecord(state.billingCharges, id, 'Cobrança')
  if (charge.cancelledAt) fail('O envio desta cobrança já foi desfeito.', 409)
  return charge
}

function payBillingCharge(state, data, now) {
  const charge = getActiveCharge(state, data.id)
  const balances = lessonBalances(state, charge.studentId, charge.items.map(item => item.id))
    .filter(({ balanceCents }) => balanceCents > 0)
  if (!balances.length) fail('Todos os pagamentos desta cobrança já foram registrados.', 409)
  return recordPaymentBatch(state, balances, data, now, charge.id)
}

function undoBillingCharge(state, data, now) {
  const charge = getActiveCharge(state, data.id)
  if (hasChargePayments(state, charge.id)) {
    fail('Abra Receber → Histórico e desfaça os pagamentos desta cobrança antes de desfazer o envio.', 409)
  }
  charge.cancelledAt = now.toISOString()
  return charge
}

function undoPayment(state, data) {
  const payments = state.payments.filter(payment => (payment.batchId ?? payment.id) === data.id)
  if (!payments.length) fail('Pagamento indisponível. Atualize a página e tente novamente.', 404)
  const active = activeChargeIds(state)
  if (payments.some(payment => active.has(payment.lessonId) && active.get(payment.lessonId) !== payment.chargeId)) {
    fail('Desfaça o envio da cobrança atual antes de desfazer esse pagamento.', 409)
  }
  const removed = new Set(payments)
  state.payments = state.payments.filter(payment => !removed.has(payment))
  return { id: data.id }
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
    if (!['holiday', 'weekend', 'saturday', 'sunday', 'time'].includes(kind)) fail('Escolha o tipo do ajuste de preço.')
    if (data.type !== undefined && !['percent', 'fixed'].includes(data.type)) fail('Escolha a unidade do ajuste de preço.')
    const fixed = data.type === 'fixed'
    if (!fixed && (typeof percent !== 'number' || !Number.isFinite(percent) || percent < -100 || percent > 500)) {
      fail('Informe um ajuste entre -100% e 500%.')
    }
    const tariff = {
      id: data.id ? requiredText(data.id, 'o identificador do ajuste') : crypto.randomUUID(),
      name: requiredText(data.name, 'o nome do ajuste'),
      kind,
      ...(fixed ? { type: 'fixed', amountCents: boundedInteger(data.amountCents, 'o acréscimo por hora', 0, 10_000_000) } : { percent }),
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

function readPix(value) {
  if (value === null) return null
  const config = asObject(value)
  const key = optionalText(config.key, 'a chave Pix')
  if (!key) return null
  const name = optionalText(config.name, 'o nome do titular do Pix').normalize('NFC').replace(/\s+/gu, ' ')
  const city = optionalText(config.city, 'a cidade do Pix').normalize('NFC').replace(/\s+/gu, ' ') || DEFAULT_PIX_CITY
  try {
    const normalized = normalizePixSettings({ key, name, city })
    return { key: normalized.key, name, city }
  } catch (error) {
    fail(error.message)
  }
}

function saveSettings(state, data) {
  const timezone = AGENDA_TIMEZONE
  const settings = {
    timezone,
    availability: readAvailability(data.availability),
    tariffs: readTariffs(data.tariffs),
    holidays: readHolidays(data.holidays),
    subjects: data.subjects === undefined ? state.settings.subjects : readSubjects(data.subjects),
    pix: data.pix === undefined ? state.settings.pix ?? null : readPix(data.pix),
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
    case 'student.delete': return deleteStudent(state, data)
    case 'school.save': return saveSchool(state, data)
    case 'lesson.create': return createLesson(state, data, now)
    case 'lesson.delete': return deleteLesson(state, data)
    case 'lesson.edit': return editLesson(state, data)
    case 'lesson.resolve': return resolveLesson(state, data, now)
    case 'lesson.revise': return reviseLesson(state, data, now)
    case 'lesson.undoReschedule': return undoReschedule(state, data)
    case 'fixed.update': return updateFixedSeries(state, data, now)
    case 'fixed.stop': return stopFixedSeries(state, data, now)
    case 'block.save': return saveBlock(state, data)
    case 'block.delete': return deleteBlock(state, data)
    case 'payment.add': return addPayment(state, data, now)
    case 'payment.addBatch': return addPaymentBatch(state, data, now)
    case 'payment.undo': return undoPayment(state, data)
    case 'billingCharge.send': return sendBillingCharge(state, data, now)
    case 'billingCharge.pay': return payBillingCharge(state, data, now)
    case 'billingCharge.undo': return undoBillingCharge(state, data, now)
    case 'settings.save': return saveSettings(state, data)
    default: fail('Ação indisponível.', 404)
  }
}
