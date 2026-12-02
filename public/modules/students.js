import { e, brl, dateLabel, defaultLessonDuration, durationInputRules, confirmRemoval, errors, moneyInput, searchText, valueCents } from './ui.js'
import { phoneActions, phoneField, updatePhoneField } from './phone-actions.js'

let filter = 'active'
let search = ''

export function resetStudentsView() {
  filter = 'active'
  search = ''
}

const shortDate = { day: 'numeric', month: 'short', year: 'numeric' }
const historyDate = { day: '2-digit', month: '2-digit' }
const historyMonth = { month: 'long', year: 'numeric' }
const historyStatus = {
  scheduled: 'Marcada',
  completed: 'Realizada',
  cancelled: 'Cancelada',
  'no-show': 'Falta',
  rescheduled: 'Remarcada'
}
const contactTypes = {
  pai: 'Pai',
  mae: 'Mãe',
  avos: 'Avô ou avó',
  tios: 'Tio ou tia',
  outro: 'Outro'
}

function sorted(items) {
  return [...items].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
}

function savedDate(student, ctx) {
  if (!student.createdAt) return ''
  const date = new Date(student.createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('pt-BR', {
    ...shortDate, timeZone: ctx.state.settings.timezone
  }).format(date)
}

function labels(student, ctx) {
  return (student.contactIds || []).map(id => ctx.state.contacts.find(contact => contact.id === id && contact.studentId === student.id)).filter(Boolean)
}

function financialContact(student, ctx) {
  return ctx.state.contacts.find(contact => contact.id === student.financialContactId && contact.studentId === student.id)
}

function studentRow(student, ctx, showStatus) {
  const payer = financialContact(student, ctx)
  const details = [student.duration ? `${student.duration} min` : '', student.rateCents != null ? `${brl(student.rateCents)} por hora` : ''].filter(Boolean)
  return `
    <li class="student-row">
      <span class="student-avatar" aria-hidden="true">${e(student.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] || '').join('').toLocaleUpperCase('pt-BR'))}</span>
      <div class="student-row-info">
        <div class="student-row-heading">
          <button type="button" class="agenda-text-btn" data-student="${e(student.id)}">${e(student.name)}</button>
          ${student.isFixed ? '<span class="badge">Fixo</span>' : ''}
          ${showStatus ? `<span class="badge agenda-status ${student.active ? 'is-active' : 'is-inactive'}">${student.active ? 'Ativo' : 'Inativo'}</span>` : ''}
        </div>
        <p class="muted student-row-meta">${details.length ? e(details.join(' · ')) : phoneActions(student.phone) || 'Ficha do aluno'}</p>
        ${payer ? `<p class="muted student-row-contact">Responsável · <strong>${e(payer.name)}</strong></p>` : ''}
      </div>
      <div class="student-row-actions">
        <button type="button" class="btn" data-edit-student="${e(student.id)}" aria-label="Editar ficha">Editar</button>
        ${student.active ? `<button type="button" class="btn subtle" data-schedule-student="${e(student.id)}" aria-label="Agendar aula">Agendar</button>` :
          `<button type="button" class="btn subtle" data-student="${e(student.id)}" data-open-history aria-label="Ver histórico">Histórico</button>`}
      </div>
    </li>`
}

export function renderStudents(root, ctx) {
  const enrollment = ctx.state.students.filter(student => student.active).length
  const inactive = ctx.state.students.length - enrollment
  root.innerHTML = `
    <div class="page-actions page-create-actions student-toolbar">
      <div class="field student-search">
        <input type="search" data-find-student aria-label="Buscar aluno" placeholder="Buscar aluno" value="${e(search)}">
      </div>
      <button type="button" class="btn primary page-create" data-add-student>Novo aluno</button>
    </div>
    <div class="section-tabs student-status-tabs" role="group" aria-label="Situação do cadastro">
      <button type="button" data-filter="active" aria-pressed="${filter === 'active'}">Ativos <span class="section-tabs-count">${enrollment}</span></button>
      <button type="button" data-filter="inactive" aria-pressed="${filter === 'inactive'}">Inativos <span class="section-tabs-count">${inactive}</span></button>
      <button type="button" data-filter="all" aria-pressed="${filter === 'all'}">Todos</button>
    </div>
    <div data-student-list aria-live="polite"></div>`

  const list = root.querySelector('[data-student-list]')
  const renderList = () => {
    const query = searchText(search)
    const found = sorted(ctx.state.students).filter(student => {
      if (filter !== 'all' && student.active !== (filter === 'active')) return false
      const linked = [...labels(student, ctx), financialContact(student, ctx)].filter(Boolean)
      return [student.name, student.phone, ...linked.flatMap(contact => [contact.name, contact.phone])]
        .some(field => searchText(field).includes(query))
    })
    list.innerHTML = found.length
      ? `<ul class="card students-list" role="list">${found.map(student => studentRow(student, ctx, filter === 'all')).join('')}</ul>`
      : `<section class="card students-empty"><p class="empty">${query ? 'Nenhum aluno encontrado com essa busca.' : 'Nenhum aluno nesta lista.'}</p></section>`
  }
  const searchInput = root.querySelector('[data-find-student]')
  searchInput.oninput = () => {
    search = searchInput.value
    renderList()
  }
  root.querySelectorAll('[data-filter]').forEach(button => {
    button.onclick = () => {
      filter = button.dataset.filter
      root.querySelectorAll('[data-filter]').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
      renderList()
    }
  })
  root.querySelector('[data-add-student]').onclick = () => openStudent(ctx)

  list.onclick = event => {
    const button = event.target.closest('button')
    if (!button) return
    const id = button.dataset.student || button.dataset.editStudent || button.dataset.scheduleStudent
    if (!id) return
    const student = ctx.state.students.find(item => item.id === id)
    if (button.dataset.scheduleStudent) ctx.navigate('agenda', { studentId: id, date: ctx.today })
    else if (button.dataset.editStudent) openStudent(ctx, student)
    else showStudent(ctx, student, button.hasAttribute('data-open-history'))
  }
  renderList()
}

function showStudent(ctx, student, openHistory) {
  const contacts = labels(student, ctx)
  const payer = financialContact(student, ctx)
  const school = ctx.state.schools.find(item => item.id === student.schoolId)
  const lessons = ctx.state.lessons.filter(lesson => lesson.studentId === student.id)
    .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
  const months = [...new Set(lessons.map(lesson => lesson.date.slice(0, 7)))]
  const monthLabel = month => dateLabel(`${month}-01`, historyMonth)
  const dialog = ctx.dialog(student.name, `
    <div class="agenda-lesson-detail student-detail">
      <div><span>Cadastro</span><p>${e(savedDate(student, ctx))} · ${student.active ? 'Ativo' : 'Inativo'}</p></div>
      ${student.isFixed ? '<div><span>Frequência</span><p>Aluno fixo</p></div>' : ''}
      ${student.phone ? `<div><span>Telefone</span><p>${phoneActions(student.phone)}</p></div>` : ''}
      ${student.address ? `<div><span>Endereço</span><p>${e(student.address)}</p></div>` : ''}
      ${school ? `<div><span>Colégio</span><p>${e(school.name)}</p></div>` : ''}
      ${contacts.length ? `<div><span>Contatos</span><ul>${contacts.map(contact => {
        const type = contactTypes[student.contactTypes?.[contact.id]]
        return `<li>${[e(contact.name), type && e(type), phoneActions(contact.phone)].filter(Boolean).join(' · ')}</li>`
      }).join('')}</ul></div>` : ''}
      <div><span>Responsável financeiro</span><p>${payer ? [e(payer.name), phoneActions(payer.phone)].filter(Boolean).join(' · ') : 'O próprio aluno'}</p></div>
    </div>
    <details class="student-history"${openHistory ? ' open' : ''}>
      <summary>Histórico de aulas <span class="muted">· ${lessons.length} ${lessons.length === 1 ? 'aula' : 'aulas'}</span></summary>
      ${months.length ? `
        ${months.length > 1 ? `<label class="field student-history-month">Mês
          <select data-student-history-month>${months.map(month => `<option value="${e(month)}">${e(monthLabel(month))}</option>`).join('')}</select>
        </label>` : `<p class="muted student-history-month">${e(monthLabel(months[0]))}</p>`}
        <ul class="student-history-list" role="list"></ul>` : '<p class="muted">Ainda não há aulas para este aluno.</p>'}
    </details>
    <div class="actions student-card-actions">
      <button type="button" class="btn subtle" data-edit>Editar ficha</button>
      ${student.isFixed ? '<button type="button" class="btn subtle" data-fixed-schedule>Ver escala fixa</button>' : ''}
      <button type="button" class="btn danger" data-remove-student>Excluir aluno</button>
      ${student.active ? '<button type="button" class="btn primary" data-schedule>Agendar aula</button>' : ''}
    </div>`)
  if (months.length) {
    const list = dialog.querySelector('.student-history-list')
    const picker = dialog.querySelector('[data-student-history-month]')
    const renderMonth = month => {
      list.innerHTML = lessons.filter(lesson => lesson.date.slice(0, 7) === month).map(lesson => `
        <li><div><strong>${e(lesson.subject || 'Matéria a definir')}</strong>
          <span><time datetime="${e(lesson.date + 'T' + lesson.time)}">${e(dateLabel(lesson.date, historyDate))} · ${e(lesson.time)}</time></span></div>
          <div><span>${historyStatus[lesson.status]}</span>${lesson.chargeCents != null ? `<strong>${e(brl(lesson.chargeCents))}</strong>` : ''}</div>
        </li>`).join('')
    }
    renderMonth(months[0])
    picker?.addEventListener('change', () => renderMonth(picker.value))
  }
  dialog.querySelector('[data-remove-student]').onclick = () => confirmRemoval(ctx, dialog, {
    title: 'Excluir aluno', action: 'student.delete', id: student.id,
    description: 'O cadastro e seus contatos serão excluídos permanentemente. Remova todas as aulas do aluno antes de continuar.',
    message: 'Aluno excluído.'
  })
  dialog.querySelector('[data-fixed-schedule]')?.addEventListener('click', () => {
    dialog.close()
    ctx.navigate('fixed')
  })
  dialog.querySelector('[data-edit]').onclick = () => {
    dialog.close()
    openStudent(ctx, student)
  }
  dialog.querySelector('[data-schedule]')?.addEventListener('click', () => {
    dialog.close()
    ctx.navigate('agenda', { studentId: student.id, date: ctx.today })
  })
}

function contactTypeOptions(current = '') {
  return '<option value="">Sem tipo definido</option>' + Object.entries(contactTypes)
    .map(([type, label]) => `<option value="${type}" ${type === current ? 'selected' : ''}>${label}</option>`).join('')
}

function contactFields(contacts, financialId) {
  return `<fieldset class="student-payer-group">
      <legend>Responsável financeiro</legend>
      <p class="muted student-payer-hint">O PDF das próximas aulas sai no nome da pessoa marcada.</p>
      <label class="student-payer-option">
        <input type="radio" name="financialContactId" value="" ${financialId ? '' : 'checked'}> O próprio aluno
      </label>
      ${contacts.size ? `<ul class="student-linked-contacts">${[...contacts].map(([key, contact]) => `
        <li class="student-linked-contact" data-linked-contact="${e(key)}">
          <div class="student-linked-contact-heading">
            <div class="student-linked-contact-name"><strong>${e(contact.name)}</strong>${contact.phone ? `<small>${phoneActions(contact.phone)}</small>` : ''}</div>
            <div class="student-linked-contact-actions">
              <button class="btn subtle" type="button" data-edit-contact="${e(key)}" aria-label="Editar ${e(contact.name)}">Editar</button>
              <button class="btn subtle" type="button" data-unlink-contact="${e(key)}" aria-label="Remover ${e(contact.name)}">Remover</button>
            </div>
          </div>
          <label class="field">Tipo de contato<select data-contact-type="${e(key)}" aria-label="Tipo de contato de ${e(contact.name)}">${contactTypeOptions(contact.type)}</select></label>
          <label class="student-payer-option">
            <input type="radio" name="financialContactId" value="${e(key)}" ${financialId === key ? 'checked' : ''} aria-label="Marcar ${e(contact.name)} como responsável financeiro"> Responsável financeiro
          </label>
        </li>`).join('')}</ul>` : ''}
    </fieldset>`
}

function openStudent(ctx, student = {}) {
  const payer = financialContact(student, ctx)
  const owned = labels(student, ctx)
  if (payer && !owned.some(contact => contact.id === payer.id)) owned.push(payer)
  const contacts = new Map(owned.map(({ id, name, phone }) => [id, { id, name, phone, type: student.contactTypes?.[id] || '' }]))
  let financialId = payer?.id ?? ''
  const dialog = ctx.dialog(student.id ? 'Editar ficha' : 'Novo aluno', `
    <form class="stack student-form">
      <div class="field-grid">
        <label class="field wide">Nome do aluno<input name="name" maxlength="120" value="${e(student.name || '')}" required autocomplete="off"></label>
        ${phoneField('Telefone', 'phone', student.phone)}
        <label class="field">Situação<select name="active">
          <option value="true" ${student.active !== false ? 'selected' : ''}>Ativo</option>
          <option value="false" ${student.active === false ? 'selected' : ''}>Inativo</option>
        </select></label>
        <div class="field wide"><label class="checkbox-label"><input type="checkbox" name="isFixed" ${student.isFixed ? 'checked' : ''}> Aluno fixo</label>
          <small class="muted">O horário aparece na escala depois de criar uma aula fixa na agenda.</small></div>
        <label class="field wide">Endereço<input name="address" maxlength="400" value="${e(student.address || '')}" autocomplete="off"></label>
        <div class="field wide">
          <label for="student-school">Colégio</label>
          <select id="student-school" name="schoolId">
            <option value="">Sem colégio</option>
            ${sorted(ctx.state.schools).map(school => `<option value="${e(school.id)}" ${school.id === student.schoolId ? 'selected' : ''}>${e(school.name)}</option>`).join('')}
          </select>
        </div>
      </div>
      <section class="student-form-section">
        <h3>Padrões das aulas</h3>
        <div class="field-grid">
          <label class="field">Duração em minutos<input type="number" name="duration" ${durationInputRules(student.duration)} value="${e(student.duration ?? defaultLessonDuration)}"></label>
          <label class="field">Valor padrão por hora em R$<input name="rate" inputmode="decimal" value="${e(moneyInput(student.rateCents))}"></label>
        </div>
      </section>
      <section class="student-form-section">
        <h3>Contatos</h3>
        <p class="muted student-payer-hint">Salve o aluno para gravar os contatos desta ficha.</p>
        <div data-contact-fields></div>
        ${student.id ? `<label class="student-payer-option" data-update-lessons-option hidden>
          <input type="checkbox" name="updateUnbilledLessons">
          <span data-update-lessons-label></span>
        </label>` : ''}
        <details class="student-contact-disclosure" data-new-contact>
          <summary>Cadastrar contato</summary>
          <div class="field-grid">
            <label class="field">Nome do contato<input name="newContactName" maxlength="120" autocomplete="off"></label>
            ${phoneField('Telefone do contato', 'newContactPhone')}
            <label class="field wide">Tipo de contato<select name="newContactType">${contactTypeOptions()}</select></label>
          </div>
          <div class="actions"><button type="button" class="btn subtle" data-save-contact>Adicionar à ficha</button></div>
          <p class="form-error" data-contact-error hidden role="alert"></p>
        </details>
      </section>
      <p class="notice agenda-form-warning" data-error hidden role="alert"></p>
      <div class="actions agenda-form-actions">
        <button type="button" class="btn subtle" data-close>Voltar</button>
        <button type="submit" class="btn primary">Salvar aluno</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  const submit = form.querySelector('[type="submit"]')
  const newContact = form.querySelector('[data-new-contact]')
  const contactButton = newContact.querySelector('[data-save-contact]')
  const contactError = newContact.querySelector('[data-contact-error]')
  const contactName = form.elements.namedItem('newContactName')
  const contactPhone = form.elements.namedItem('newContactPhone')
  const contactType = form.elements.namedItem('newContactType')
  const contactArea = form.querySelector('[data-contact-fields]')
  const updateOption = form.querySelector('[data-update-lessons-option]')
  const updateCheckbox = form.elements.namedItem('updateUnbilledLessons')
  const updateLessonChoice = () => {
    if (!updateOption) return
    const charged = new Set(ctx.state.billingCharges.filter(charge => !charge.cancelledAt).flatMap(charge => charge.items.map(item => item.id)))
    const paid = new Set(ctx.state.payments.map(payment => payment.lessonId))
    const selectedId = financialId || null
    const count = ctx.state.lessons.filter(lesson => lesson.studentId === student.id &&
      !charged.has(lesson.id) && !paid.has(lesson.id) && (lesson.payerContactId ?? null) !== selectedId).length
    updateOption.hidden = count === 0
    if (!count) updateCheckbox.checked = false
    updateOption.querySelector('[data-update-lessons-label]').textContent =
      `Aplicar também a ${count} ${count === 1 ? 'aula ainda não cobrada' : 'aulas ainda não cobradas'}. Cobranças enviadas e aulas com pagamento serão preservadas.`
  }
  const drawContacts = () => {
    contactArea.innerHTML = contactFields(contacts, financialId)
    updateLessonChoice()
  }
  const focusType = id => contactArea.querySelector(`[data-contact-type="${CSS.escape(id)}"]`)?.focus()
  contactArea.onchange = event => {
    const field = event.target
    if (field.matches('[data-contact-type]')) contacts.get(field.dataset.contactType).type = field.value
    else if (field.name === 'financialContactId') {
      financialId = field.value
      updateLessonChoice()
    }
  }
  contactArea.onclick = event => {
    const button = event.target.closest('button')
    if (button?.matches('[data-edit-contact]')) {
      const key = button.dataset.editContact
      const contact = contacts.get(key)
      if (!contact) return
      editContact(ctx, contact, fields => {
        if (!dialog.open) return
        Object.assign(contact, fields)
        drawContacts()
        contactArea.querySelector(`[data-edit-contact="${CSS.escape(key)}"]`)?.focus()
      })
    } else if (button?.matches('[data-unlink-contact]')) {
      const { unlinkContact } = button.dataset
      contacts.delete(unlinkContact)
      if (financialId === unlinkContact) financialId = ''
      drawContacts()
      newContact.querySelector('summary').focus()
    }
  }
  drawContacts()
  form.querySelector('[data-close]').onclick = () => dialog.close()
  newContact.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || !event.target.matches('input')) return
    event.preventDefault()
    contactButton.click()
  }
  newContact.oninput = () => { contactError.hidden = true }
  contactButton.onclick = () => {
    const name = contactName.value.trim()
    if (!name) {
      contactError.textContent = 'Informe o nome do contato.'
      contactError.hidden = false
      contactName.focus()
      return
    }
    const key = `draft-${crypto.randomUUID()}`
    contacts.set(key, { name, phone: contactPhone.value.trim(), type: contactType.value })
    drawContacts()
    contactName.value = ''
    contactPhone.value = ''
    updatePhoneField(contactPhone)
    contactType.value = ''
    contactError.hidden = true
    newContact.open = false
    focusType(key)
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (submit.disabled) return
    if (contactName.value.trim() || contactPhone.value.trim() || contactType.value) {
      newContact.open = true
      contactError.textContent = 'Adicione o contato em edição à ficha ou limpe os campos.'
      contactError.hidden = false
      contactButton.focus()
      return
    }
    const data = new FormData(form)
    const record = {
      name: data.get('name'), phone: data.get('phone'), address: data.get('address'),
      schoolId: data.get('schoolId'),
      active: data.get('active') === 'true',
      isFixed: data.has('isFixed'),
      duration: Number(data.get('duration')) || defaultLessonDuration,
      updateUnbilledLessons: !!updateCheckbox?.checked,
      contacts: [...contacts].map(([key, contact]) => ({ ...contact, financial: key === financialId }))
    }
    if (student.id) record.id = student.id
    submit.disabled = true
    contactButton.disabled = true
    try {
      const rate = String(data.get('rate')).trim()
      record.rateCents = rate ? valueCents(rate) : 0
      if (!Number.isFinite(record.rateCents)) throw new Error('Informe o valor por hora, como 95,50.')
      await ctx.write('student.save', record)
      filter = record.active ? 'active' : 'inactive'
      search = ''
      dialog.close()
      ctx.redraw()
      ctx.toast(student.id ? 'Ficha atualizada.' : 'Aluno cadastrado.')
    } catch (error) {
      errors(form, error)
    } finally {
      submit.disabled = false
      contactButton.disabled = false
    }
  }
}

function editContact(ctx, contact, onUpdate) {
  const dialog = ctx.dialog('Editar contato', `
    <form class="stack">
      <p class="muted">Salve o aluno para gravar esta alteração.</p>
      <div class="field-grid">
        <label class="field wide">Nome<input name="name" value="${e(contact.name || '')}" maxlength="120" required autocomplete="off"></label>
        ${phoneField('Telefone', 'phone', contact.phone, true)}
      </div>
      <p class="notice agenda-form-warning" data-error hidden role="alert"></p>
      <div class="actions agenda-form-actions">
        <button type="button" class="btn subtle" data-close>Voltar</button>
        <button type="submit" class="btn primary">Atualizar na ficha</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  form.querySelector('[data-close]').onclick = () => dialog.close()
  form.onsubmit = event => {
    event.preventDefault()
    const name = form.elements.namedItem('name')
    const phone = form.elements.namedItem('phone')
    if (!name.value.trim()) {
      errors(form, 'Informe o nome do contato.')
      name.focus()
      return
    }
    dialog.close()
    onUpdate({ name: name.value.trim(), phone: phone.value.trim() })
  }
}
