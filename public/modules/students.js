import { e, brl, dateLabel, errors, valueCents } from './ui.js'

let filter = 'active'
let search = ''

const shortDate = { day: 'numeric', month: 'short', year: 'numeric' }
const historyStatus = {
  scheduled: 'Marcada',
  completed: 'Realizada',
  cancelled: 'Cancelada',
  'no-show': 'Falta',
  rescheduled: 'Remarcada'
}

function normalized(value) {
  return String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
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
  return (student.contactIds || []).map(id => ctx.state.contacts.find(contact => contact.id === id)).filter(Boolean)
}

function financialContact(student, ctx) {
  return ctx.state.contacts.find(contact => contact.id === student.financialContactId)
}

function studentCard(student, ctx) {
  const payer = financialContact(student, ctx)
  const details = [student.subject, student.duration ? `${student.duration} min` : '', student.rateCents != null ? `${brl(student.rateCents)}/h` : ''].filter(Boolean)
  return `
    <li class="card student-card">
      <div class="student-card-top">
        <div class="student-avatar" aria-hidden="true">${e(student.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] || '').join('').toLocaleUpperCase('pt-BR'))}</div>
        <div class="student-card-name">
          <button type="button" class="agenda-text-btn" data-student="${e(student.id)}">${e(student.name)}</button>
          <div class="muted">${e(details.join(' · ') || student.phone || 'Ficha do aluno')}</div>
        </div>
        <span class="badge agenda-status ${student.active ? 'is-active' : 'is-inactive'}">${student.active ? 'Ativo' : 'Inativo'}</span>
      </div>
      ${payer ? `<p class="student-card-contact"><span>Responsável financeiro</span><strong>${e(payer.name)}</strong></p>` : ''}
      <div class="actions student-card-actions">
        <button type="button" class="btn subtle" data-edit-student="${e(student.id)}">Editar ficha</button>
        ${student.active ? `<button type="button" class="btn primary" data-schedule-student="${e(student.id)}">Agendar aula</button>` : `<button type="button" class="btn subtle" data-student="${e(student.id)}">Ver histórico</button>`}
      </div>
    </li>`
}

export function renderStudents(root, ctx) {
  const enrollment = ctx.state.students.filter(student => student.active).length
  const inactive = ctx.state.students.length - enrollment
  root.innerHTML = `
    <header class="page-head">
      <div><h1>Alunos</h1><p class="muted">Gerencie fichas, responsáveis e padrões de aula.</p></div>
      <div class="actions agenda-head-actions">
        <button type="button" class="btn subtle" data-contacts>Contatos</button>
        <button type="button" class="btn primary" data-add-student>Novo aluno</button>
      </div>
    </header>
    <section class="card students-filter" aria-label="Filtrar alunos">
      <label class="field"><span>Buscar aluno</span><input type="search" data-find-student placeholder="Nome, telefone ou responsável" value="${e(search)}"></label>
      <div class="agenda-segment" aria-label="Situação do cadastro">
        <button type="button" data-filter="active" aria-pressed="${filter === 'active'}">Ativos <span>${enrollment}</span></button>
        <button type="button" data-filter="inactive" aria-pressed="${filter === 'inactive'}">Inativos <span>${inactive}</span></button>
        <button type="button" data-filter="all" aria-pressed="${filter === 'all'}">Todos</button>
      </div>
    </section>
    <div data-student-list aria-live="polite"></div>`

  const list = root.querySelector('[data-student-list]')
  const renderList = () => {
    const query = normalized(search)
    const found = sorted(ctx.state.students).filter(student => {
      if (filter !== 'all' && student.active !== (filter === 'active')) return false
      const linked = [...labels(student, ctx), financialContact(student, ctx)].filter(Boolean)
      return [student.name, student.phone, ...linked.flatMap(contact => [contact.name, contact.phone])]
        .some(field => normalized(field).includes(query))
    })
    list.innerHTML = found.length
      ? `<ul class="students-list">${found.map(student => studentCard(student, ctx)).join('')}</ul>`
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
  root.querySelector('[data-contacts]').onclick = () => openContacts(ctx)

  list.onclick = event => {
    const button = event.target.closest('button')
    if (!button) return
    const id = button.dataset.student || button.dataset.editStudent || button.dataset.scheduleStudent
    if (!id) return
    const student = ctx.state.students.find(item => item.id === id)
    if (button.dataset.scheduleStudent) ctx.navigate('agenda', { studentId: id, date: ctx.today })
    else if (button.dataset.editStudent) openStudent(ctx, student)
    else showStudent(ctx, student)
  }
  renderList()
}

function showStudent(ctx, student) {
  const parents = labels(student, ctx)
  const payer = financialContact(student, ctx)
  const lessons = ctx.state.lessons.filter(lesson => lesson.studentId === student.id)
    .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
  const dialog = ctx.dialog(student.name, `
    <div class="agenda-lesson-detail student-detail">
      <div><span>Cadastro</span><p>${e(savedDate(student, ctx))} · ${student.active ? 'Ativo' : 'Inativo'}</p></div>
      ${student.phone ? `<div><span>Telefone</span><p>${e(student.phone)}</p></div>` : ''}
      ${student.address ? `<div><span>Endereço</span><p>${e(student.address)}</p></div>` : ''}
      ${parents.length ? `<div><span>Pais e responsáveis</span><ul>${parents.map(contact => `<li>${e(contact.name)}${contact.phone ? ` · ${e(contact.phone)}` : ''}</li>`).join('')}</ul></div>` : ''}
      <div><span>Responsável financeiro</span><p>${payer ? e(payer.name) + (payer.phone ? ' · ' + e(payer.phone) : '') : 'O próprio aluno'}</p></div>
    </div>
    <section class="student-history">
      <h3>Histórico de aulas</h3>
      ${lessons.length ? `<ul class="student-history-list">${lessons.map(lesson => `
        <li><div><strong>${e(lesson.subject)}</strong><span>${e(dateLabel(lesson.date, shortDate))} · ${e(lesson.time)}</span></div>
          <div><span>${historyStatus[lesson.status]}</span>${lesson.chargeCents != null ? `<strong>${e(brl(lesson.chargeCents))}</strong>` : ''}</div>
        </li>`).join('')}</ul>` : '<p class="empty">Ainda não há aulas para este aluno.</p>'}
    </section>
    <div class="actions student-card-actions">
      <button type="button" class="btn subtle" data-edit>Editar ficha</button>
      ${student.active ? '<button type="button" class="btn primary" data-schedule>Agendar aula</button>' : ''}
    </div>`)
  dialog.querySelector('[data-edit]').onclick = () => {
    dialog.close()
    openStudent(ctx, student)
  }
  dialog.querySelector('[data-schedule]')?.addEventListener('click', () => {
    dialog.close()
    ctx.navigate('agenda', { studentId: student.id, date: ctx.today })
  })
}

function moneyInput(cents) {
  return cents == null ? '' : (cents / 100).toFixed(2).replace('.', ',')
}

function contactFields(contacts, contactIds, financialId) {
  return `<fieldset class="field wide student-contact-picker">
      <legend>Pais e responsáveis</legend>
      ${contacts.length ? `<div class="student-contact-list">${contacts.map(contact => `<label><input type="checkbox" name="contactIds" value="${e(contact.id)}" ${contactIds.includes(contact.id) ? 'checked' : ''}> <span>${e(contact.name)}${contact.phone ? `<small>${e(contact.phone)}</small>` : ''}</span></label>`).join('')}</div>` : '<p class="muted">Cadastre um contato para vinculá-lo ao aluno.</p>'}
    </fieldset>
    <label class="field wide">Responsável financeiro<select name="financialContactId">
      <option value="">O próprio aluno</option>
      ${contacts.map(contact => `<option value="${e(contact.id)}" ${contact.id === financialId ? 'selected' : ''}>${e(contact.name)}${contact.phone ? ` · ${e(contact.phone)}` : ''}</option>`).join('')}
    </select></label>`
}

function openStudent(ctx, student = {}) {
  const dialog = ctx.dialog(student.id ? 'Editar ficha' : 'Novo aluno', `
    <form class="stack student-form">
      <div class="field-grid">
        <label class="field wide">Nome do aluno<input name="name" maxlength="120" value="${e(student.name || '')}" required autocomplete="off"></label>
        <label class="field">Telefone<input type="tel" name="phone" maxlength="30" value="${e(student.phone || '')}" autocomplete="off"></label>
        <label class="field">Situação<select name="active">
          <option value="true" ${student.active !== false ? 'selected' : ''}>Ativo</option>
          <option value="false" ${student.active === false ? 'selected' : ''}>Inativo</option>
        </select></label>
        <label class="field wide">Endereço<input name="address" maxlength="300" value="${e(student.address || '')}" autocomplete="off"></label>
      </div>
      <section class="student-form-section">
        <h3>Padrões das aulas</h3>
        <div class="field-grid">
          <label class="field">Matéria<input name="subject" maxlength="120" value="${e(student.subject || '')}"></label>
          <label class="field">Duração em minutos<input type="number" name="duration" min="1" max="1440" value="${e(student.duration || 60)}"></label>
          <label class="field">Valor por hora em R$<input name="rate" inputmode="decimal" value="${e(moneyInput(student.rateCents))}"></label>
          <label class="field">Local<select name="location">
            <option value="presencial" ${student.location === 'online' ? '' : 'selected'}>Presencial</option>
            <option value="online" ${student.location === 'online' ? 'selected' : ''}>Online</option>
          </select></label>
        </div>
      </section>
      <section class="student-form-section">
        <h3>Contatos</h3>
        <div class="field-grid" data-contact-fields>${contactFields(sorted(ctx.state.contacts), student.contactIds || [], student.financialContactId)}</div>
        <details class="student-new-contact">
          <summary>Cadastrar contato</summary>
          <div class="field-grid">
            <label class="field">Nome do contato<input name="newContactName" maxlength="120" autocomplete="off"></label>
            <label class="field">Telefone do contato<input type="tel" name="newContactPhone" maxlength="30" autocomplete="off"></label>
          </div>
          <div class="actions"><button type="button" class="btn subtle" data-save-contact>Salvar contato</button></div>
          <p class="notice agenda-form-warning" data-contact-error hidden role="alert"></p>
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
  const contactButton = form.querySelector('[data-save-contact]')
  form.querySelector('[data-close]').onclick = () => dialog.close()
  contactButton.onclick = async () => {
    const name = form.elements.namedItem('newContactName')
    const phone = form.elements.namedItem('newContactPhone')
    const alert = form.querySelector('[data-contact-error]')
    const data = new FormData(form)
    contactButton.disabled = true
    submit.disabled = true
    alert.hidden = true
    try {
      const contactName = name.value.trim()
      if (!contactName) throw new Error('Informe o nome do contato.')
      const contact = await ctx.write('contact.save', { name: contactName, phone: phone.value.trim() })
      const selected = data.getAll('contactIds')
      if (contact) selected.push(contact.id)
      form.querySelector('[data-contact-fields]').innerHTML = contactFields(
        sorted(ctx.state.contacts), selected, data.get('financialContactId')
      )
      name.value = ''
      phone.value = ''
      form.querySelector('.student-new-contact').open = false
      ctx.toast('Contato salvo.')
    } catch (error) {
      alert.textContent = error.message || 'Falha ao salvar contato.'
      alert.hidden = false
    } finally {
      contactButton.disabled = false
      submit.disabled = false
    }
  }
  form.onsubmit = async event => {
    event.preventDefault()
    const data = new FormData(form)
    const record = {
      name: data.get('name'), phone: data.get('phone'), address: data.get('address'),
      active: data.get('active') === 'true', subject: data.get('subject'), location: data.get('location'),
      duration: Number(data.get('duration')) || 60, contactIds: data.getAll('contactIds'),
      financialContactId: data.get('financialContactId') || null
    }
    if (student.id) record.id = student.id
    submit.disabled = true
    contactButton.disabled = true
    try {
      const rate = String(data.get('rate')).trim()
      record.rateCents = rate ? valueCents(rate) : 0
      if (!Number.isFinite(record.rateCents)) throw new Error('Informe o valor da hora, como 95,50.')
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

function openContacts(ctx) {
  const contacts = sorted(ctx.state.contacts)
  const dialog = ctx.dialog('Contatos', `
    <div class="student-manage-contacts">
      ${contacts.length ? `<ul class="student-history-list">${contacts.map(contact => `<li>
        <div><strong>${e(contact.name)}</strong>${contact.phone ? `<span>${e(contact.phone)}</span>` : ''}</div>
        <button type="button" class="btn subtle" data-edit-contact="${e(contact.id)}">Editar</button>
      </li>`).join('')}</ul>` : '<p class="empty">Nenhum contato cadastrado.</p>'}
    </div>
    <div class="actions agenda-form-actions"><button type="button" class="btn primary" data-new-contact>Novo contato</button></div>`)
  const openForm = contact => {
    dialog.close()
    openContact(ctx, contact)
  }
  dialog.querySelector('[data-new-contact]').onclick = () => openForm()
  dialog.querySelectorAll('[data-edit-contact]').forEach(button => {
    button.onclick = () => openForm(contacts.find(contact => contact.id === button.dataset.editContact))
  })
}

function openContact(ctx, contact = {}) {
  const dialog = ctx.dialog(contact.id ? 'Editar contato' : 'Novo contato', `
    <form class="stack">
      <div class="field-grid">
        <label class="field wide">Nome<input name="name" value="${e(contact.name || '')}" maxlength="120" required autocomplete="off"></label>
        <label class="field wide">Telefone<input type="tel" name="phone" value="${e(contact.phone || '')}" maxlength="30" autocomplete="off"></label>
      </div>
      <p class="notice agenda-form-warning" data-error hidden role="alert"></p>
      <div class="actions agenda-form-actions">
        <button type="button" class="btn subtle" data-close>Voltar</button>
        <button type="submit" class="btn primary">Salvar contato</button>
      </div>
    </form>`)
  const form = dialog.querySelector('form')
  form.querySelector('[data-close]').onclick = () => {
    dialog.close()
    openContacts(ctx)
  }
  form.onsubmit = async event => {
    event.preventDefault()
    const record = Object.fromEntries(new FormData(form))
    if (contact.id) record.id = contact.id
    const submit = form.querySelector('[type="submit"]')
    submit.disabled = true
    try {
      await ctx.write('contact.save', record)
      dialog.close()
      ctx.redraw()
      ctx.toast('Contato salvo.')
      openContacts(ctx)
    } catch (error) {
      errors(form, error)
    } finally {
      submit.disabled = false
    }
  }
}
