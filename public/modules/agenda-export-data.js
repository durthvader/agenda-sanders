import { localDateTime, validDate, weekdays } from './ui.js';
import { studentHasFixedSchedule } from './fixed-status.js';

const lessonStatuses = {
  scheduled: 'Marcada', completed: 'Realizada', cancelled: 'Cancelada',
  'no-show': 'Falta', rescheduled: 'Remarcada',
};
const contactTypes = { pai: 'Pai', mae: 'Mãe', avos: 'Avô ou avó', tios: 'Tio ou tia', outro: 'Outro' };
const tariffTypes = { holiday: 'Feriado cadastrado', weekend: 'Fim de semana', saturday: 'Sábado', sunday: 'Domingo', time: 'Faixa de horário' };
const cancellationTypes = { student: 'Aluno ou responsável', teacher: 'Mel', other: 'Outro' };
const locations = { online: 'Online', presencial: 'Presencial' };

function labelFor(labels, value) {
  return Object.hasOwn(labels, value) ? labels[value] : value;
}

function sheet(name, columns, rows) {
  return {
    name,
    columns: columns.map(([label, width, format]) => ({
      label, width, ...(format ? { [format]: true } : {}),
    })),
    rows: rows.map(row => row.map(value => value === '' || value == null ? null : value)),
  };
}

function excelDate(date) {
  if (!validDate(date)) return null;
  const [year, month, day] = date.split('-');
  if (Number(year) < 1900) return day + '/' + month + '/' + year;
  const milliseconds = Date.parse(date + 'T00:00:00Z');
  const epoch = milliseconds < Date.UTC(1900, 2, 1) ? 25_568 : 25_569;
  return milliseconds / 86_400_000 + epoch;
}

function timestampDate(timestamp, timezone) {
  const value = new Date(timestamp ?? '');
  if (!Number.isFinite(value.getTime())) return null;
  return excelDate(localDateTime(timezone, value).date);
}

function amount(cents) {
  return Number.isFinite(cents) ? cents / 100 : null;
}

function indexById(records) {
  return new Map(records.map(record => [record.id, record]));
}

function alphabetically(records) {
  return [...records].sort((first, second) => (first.name ?? '').localeCompare(second.name ?? '', 'pt-BR'));
}

function scheduleOrder(first, second) {
  return (first.date ?? '').localeCompare(second.date ?? '') ||
    (first.time ?? first.start ?? '').localeCompare(second.time ?? second.start ?? '');
}

function endLabel(time) {
  return time === '24:00' ? '00:00 do dia seguinte' : time;
}

function settingsRows(settings) {
  return [
    ['Agenda', 'Fuso horário', settings.timezone],
    ...(settings.availability ?? []).map(slot => [
      'Horário de atendimento', weekdays[slot.day], null, null, slot.start, endLabel(slot.end),
    ]),
    ...(settings.subjects ?? []).map(subject => ['Matéria', subject]),
    ...(settings.holidays ?? []).map(holiday => [
      'Feriado', holiday.name, null, excelDate(holiday.date),
    ]),
    ...(settings.tariffs ?? []).map(tariff => [
      'Ajuste de preço', tariff.name, labelFor(tariffTypes, tariff.kind), null,
      tariff.start, endLabel(tariff.end), tariff.percent, tariff.id, amount(tariff.amountCents),
    ]),
  ];
}

export function agendaWorkbook(state, now = new Date()) {
  const students = alphabetically(state.students ?? []);
  const contacts = alphabetically(state.contacts ?? []);
  const schools = alphabetically(state.schools ?? []);
  const lessons = [...(state.lessons ?? [])].sort(scheduleOrder);
  const blocks = [...(state.blocks ?? [])].sort(scheduleOrder);
  const payments = [...(state.payments ?? [])].sort(scheduleOrder);
  const charges = [...(state.billingCharges ?? [])].sort((first, second) =>
    (first.sentAt ?? first.sentDate ?? '').localeCompare(second.sentAt ?? second.sentDate ?? ''));
  const settings = state.settings ?? {};
  const timezone = settings.timezone ?? 'America/Fortaleza';
  const today = localDateTime(timezone, now).date;

  const studentById = indexById(students);
  const contactById = indexById(contacts);
  const schoolById = indexById(schools);
  const lessonById = indexById(lessons);
  const chargeById = indexById(charges);
  const legacyContactOwners = new Map();
  for (const student of students) {
    for (const id of [...(student.contactIds ?? []), student.financialContactId]) {
      if (id && !legacyContactOwners.has(id)) legacyContactOwners.set(id, student);
    }
  }
  const receivedByLesson = new Map();
  const receivedByCharge = new Map();
  for (const payment of payments) {
    receivedByLesson.set(payment.lessonId, (receivedByLesson.get(payment.lessonId) ?? 0) + payment.amountCents);
    if (payment.chargeId) {
      receivedByCharge.set(payment.chargeId, (receivedByCharge.get(payment.chargeId) ?? 0) + payment.amountCents);
    }
  }
  const payerName = (contactId, studentId) => contactId
    ? contactById.get(contactId)?.name
    : studentById.get(studentId)?.name;

  return [
    sheet('Alunos', [
      ['Aluno', 28], ['Situação', 12], ['Colégio', 25], ['Telefone', 19], ['Endereço', 43],
      ['Responsável financeiro', 27], ['Duração padrão (min)', 23], ['Valor por hora (R$)', 21, 'currency'],
      ['Local padrão', 16], ['Data do cadastro', 19, 'date'], ['ID do aluno', 38], ['ID do colégio', 38],
      ['ID do responsável', 38],
      ['Aluno fixo', 15],
    ], students.map(student => [
      student.name, student.active ? 'Ativo' : 'Inativo', schoolById.get(student.schoolId)?.name,
      student.phone, student.address, payerName(student.financialContactId, student.id),
      student.duration, amount(student.rateCents), labelFor(locations, student.location),
      timestampDate(student.createdAt, timezone), student.id, student.schoolId, student.financialContactId, studentHasFixedSchedule(state, student.id, today) ? 'Sim' : 'Não',
    ])),
    sheet('Contatos', [
      ['Contato', 28], ['Aluno', 28], ['Parentesco', 17], ['Telefone', 19],
      ['Responsável financeiro', 27], ['Vínculo na ficha', 20], ['ID do contato', 38], ['ID do aluno', 38],
    ], contacts.map(contact => {
      const student = studentById.get(contact.studentId) ?? legacyContactOwners.get(contact.id);
      const financial = student?.financialContactId === contact.id;
      const linked = financial || student?.contactIds?.includes(contact.id);
      return [
        contact.name, student?.name, labelFor(contactTypes, student?.contactTypes?.[contact.id]), contact.phone,
        student ? (financial ? 'Sim' : 'Não') : null,
        student ? (linked ? 'Atual' : 'Histórico') : null,
        contact.id, student?.id ?? contact.studentId,
      ];
    })),
    sheet('Colégios', [
      ['Colégio', 35], ['ID do colégio', 38],
    ], schools.map(school => [school.name, school.id])),
    sheet('Aulas', [
      ['Data', 14, 'date'], ['Horário', 12], ['Aluno', 28], ['Matéria', 22], ['Situação', 16],
      ['Duração prevista (min)', 24], ['Duração real (min)', 22], ['Valor por hora (R$)', 21, 'currency'],
      ['Valor previsto (R$)', 21, 'currency'], ['Valor a cobrar (R$)', 21, 'currency'],
      ['Valor recebido (R$)', 21, 'currency'], ['Saldo (R$)', 16, 'currency'], ['Local', 16], ['Endereço', 43],
      ['Responsável financeiro', 27], ['Ajuste de preço', 22], ['Ajuste (%)', 14],
      ['Data do resultado', 20, 'date'], ['Quem cancelou', 25], ['Motivo', 39],
      ['ID da aula', 38], ['ID do aluno', 38], ['ID do responsável', 38], ['ID da série', 38],
      ['ID da aula original', 38], ['ID da aula substituta', 38],
      ['Acréscimo por hora (R$)', 25, 'currency'],
      ['ID do horário fixo', 38], ['Alterada individualmente', 24],
    ], lessons.map(lesson => {
      const received = receivedByLesson.get(lesson.id) ?? 0;
      const charged = lesson.chargeCents;
      return [
        excelDate(lesson.date), lesson.time, studentById.get(lesson.studentId)?.name,
        lesson.subject, labelFor(lessonStatuses, lesson.status), lesson.duration, lesson.actualDuration,
        amount(lesson.rateCents), amount(lesson.estimateCents), amount(charged), amount(received),
        Number.isFinite(charged) ? amount(Math.max(0, charged - received)) : null,
        labelFor(locations, lesson.location), lesson.address, payerName(lesson.payerContactId, lesson.studentId),
        lesson.tariffName, lesson.adjustmentType === 'fixed' ? null : lesson.adjustmentPercent, excelDate(lesson.resolutionDate) ?? timestampDate(lesson.resolvedAt, timezone),
        labelFor(cancellationTypes, lesson.cancelledBy), lesson.reason,
        lesson.id, lesson.studentId, lesson.payerContactId, lesson.seriesId, lesson.originalId, lesson.replacementId,
        lesson.adjustmentType === 'fixed' ? amount(lesson.adjustmentCentsPerHour) : null,
        lesson.fixedSeriesId, lesson.fixedSeriesId ? (lesson.fixedDetached ? 'Sim' : 'Não') : null,
      ];
    })),
    sheet('Horários fixos', [
      ['Aluno', 28], ['Início do período', 20, 'date'], ['Fim do período', 20, 'date'],
      ['Encerrado a partir de', 23, 'date'], ['Horário válido desde', 23, 'date'], ['Dia da semana', 19],
      ['Horário', 12], ['Duração (min)', 19], ['Matéria', 22], ['Valor por hora (R$)', 22, 'currency'],
      ['Local', 16], ['Endereço', 43], ['ID do horário fixo', 38], ['ID do aluno', 38],
    ], (state.fixedSeries ?? []).flatMap(series => series.segments.map(segment => [
      studentById.get(series.studentId)?.name, excelDate(series.startDate), excelDate(series.endDate),
      excelDate(series.endedOn), excelDate(segment.from), weekdays[segment.weekday], segment.time, segment.duration,
      segment.subject, amount(segment.rateCents), labelFor(locations, segment.location), segment.address, series.id, series.studentId,
    ]))),
    sheet('Bloqueios', [
      ['Data', 14, 'date'], ['Tipo', 15], ['Início', 12], ['Fim', 23], ['Motivo', 43], ['ID do bloqueio', 38],
    ], blocks.map(block => {
      const allDay = block.start === '00:00' && block.end === '24:00';
      return [
        excelDate(block.date), allDay ? 'Dia todo' : 'Por horário',
        allDay ? null : block.start, allDay ? null : endLabel(block.end), block.reason, block.id,
      ];
    })),
    sheet('Cobranças', [
      ['Data do envio', 17, 'date'], ['Aluno', 28], ['Responsável financeiro', 27], ['Situação', 17],
      ['Aulas', 10], ['Valor enviado (R$)', 20, 'currency'], ['Valor recebido (R$)', 20, 'currency'],
      ['Saldo (R$)', 16, 'currency'], ['Data em que desfez', 21, 'date'],
      ['ID da cobrança', 38], ['ID do aluno', 38], ['ID do responsável', 38],
    ], charges.map(charge => {
      const received = receivedByCharge.get(charge.id) ?? 0;
      const sent = charge.amountCents;
      const remaining = Number.isFinite(sent) ? Math.max(0, sent - received) : null;
      const status = charge.cancelledAt ? 'Envio desfeito' : remaining === 0 ? 'Paga' : received > 0 ? 'Parcial' : 'A receber';
      const sentDate = excelDate(charge.sentDate) ?? timestampDate(charge.sentAt, timezone);
      return [
        sentDate, charge.studentName ?? studentById.get(charge.studentId)?.name,
        charge.payerName ?? payerName(charge.payerContactId, charge.studentId), status,
        charge.items?.length, amount(sent), amount(received), charge.cancelledAt ? null : amount(remaining),
        timestampDate(charge.cancelledAt, timezone), charge.id, charge.studentId, charge.payerContactId,
      ];
    })),
    sheet('Itens da cobrança', [
      ['Aluno', 28], ['Data da aula', 15, 'date'], ['Horário', 12], ['Matéria', 22], ['Situação da aula', 19],
      ['Duração prevista (min)', 24], ['Duração real (min)', 22],
      ['Valor da aula (R$)', 20, 'currency'], ['Já recebido no envio (R$)', 26, 'currency'],
      ['Valor enviado (R$)', 20, 'currency'], ['ID da cobrança', 38], ['ID da aula', 38],
    ], charges.flatMap(charge => (charge.items ?? []).map(item => [
      charge.studentName ?? studentById.get(charge.studentId)?.name, excelDate(item.date), item.time,
      item.subject, labelFor(lessonStatuses, item.status), item.duration, item.actualDuration,
      amount(item.chargeCents), amount(item.paidCents), amount(item.balanceCents), charge.id, item.id,
    ]))),
    sheet('Recebimentos', [
      ['Data do recebimento', 23, 'date'], ['Aluno', 28], ['Responsável financeiro', 27], ['Matéria', 22],
      ['Data da aula', 15, 'date'], ['Horário da aula', 18], ['Valor aplicado na aula (R$)', 30, 'currency'],
      ['Observação', 39], ['ID do recebimento', 38], ['ID do lote', 38], ['ID da aula', 38],
      ['ID da cobrança', 38], ['ID do aluno', 38],
    ], payments.map(payment => {
      const lesson = lessonById.get(payment.lessonId);
      const charge = chargeById.get(payment.chargeId);
      const studentId = charge?.studentId ?? lesson?.studentId;
      return [
        excelDate(payment.date), charge?.studentName ?? studentById.get(studentId)?.name,
        charge?.payerName ?? payerName(lesson?.payerContactId, studentId), lesson?.subject,
        excelDate(lesson?.date), lesson?.time, amount(payment.amountCents), payment.note,
        payment.id, payment.batchId, payment.lessonId, payment.chargeId, studentId,
      ];
    })),
    sheet('Ajustes', [
      ['Categoria', 26], ['Item', 30], ['Tipo ou valor', 25], ['Data', 14, 'date'],
      ['Início', 12], ['Fim', 23], ['Ajuste (%)', 14], ['ID do ajuste', 38], ['Acréscimo por hora (R$)', 25, 'currency'],
    ], settingsRows(settings).map(row => Array.from({ length: 9 }, (_, index) => row[index]))),
  ];
}
