import { addDays, brl, connectSubjectField, dateLabel, durationInputRules, e, errors,
  isLessonDuration, lessonEnded, monthRange, searchText, subjectField, validDate, valueCents, weekdayDateTime } from "./ui.js";
import { billingItemStatus, billingReportSummary, prepareBillingPdf } from "./billing-pdf.js";
import { bindBillingWrite, openChargeDetails, openChargePayment, openReceiptDetails, paymentBatches } from "./billing-payments.js";
import { phoneLinks } from "./phone.js";
import { insightSeries } from "./insight-series.js";
import { bindTrendPanel, trendPanel } from "./insight-trend.js";
import { breakdownPanels } from "./insight-breakdowns.js";
import { calculateLessonCharge } from "./tariffs.js";
import { billingMessage } from "./billing-message.js";

const statusLabels = {
  completed: "Realizada",
  cancelled: "Cancelada",
  "no-show": "Falta",
  rescheduled: "Remarcada",
};
const fullDate = { day: "numeric", month: "short", year: "numeric" };
const compactDate = { day: "2-digit", month: "2-digit" };

const moneyInput = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

function inputAmount(cents) {
  return moneyInput.format((cents ?? 0) / 100);
}

function priceFor(lesson, duration) {
  return calculateLessonCharge(lesson.rateCents, duration, lesson.adjustmentPercent ?? 0, lesson.adjustmentCentsPerHour ?? 0);
}

function lessonOrder(a, b) {
  return (a.date + a.time).localeCompare(b.date + b.time);
}

function lookup(records) {
  return new Map(records.map((record) => [record.id, record]));
}

function studentName(students, lesson) {
  return students.get(lesson.studentId)?.name ?? "Aluno";
}

function durationText(minutes) {
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return [hours ? hours + "h" : "", remaining || !hours ? remaining + "min" : ""].filter(Boolean).join(" ");
}

function formError(form, error) {
  errors(form, error);
  form.querySelector("[data-error]")?.focus();
}

function lessonFinanceDependency(ctx, lesson, replacement) {
  const includesLesson = (id) => id === lesson.id || id === replacement?.id;
  const charges = (ctx.state.billingCharges ?? []).filter((item) => !item.cancelledAt && item.items.some(({ id }) => includesLesson(id)));
  const paidCharge = charges.find((item) => ctx.state.payments.some((payment) => payment.chargeId === item.id));
  if (paidCharge) return { route: "receipts", label: "Ver pagamentos", params: { tab: "history", student: paidCharge.studentId, charge: paidCharge.id } };
  const [charge] = charges;
  if (charge) return { route: "billing", label: "Ver cobrança", params: { tab: "history", student: charge.studentId, charge: charge.id } };
  if (ctx.state.payments.some((payment) => includesLesson(payment.lessonId))) {
    return { route: "receipts", label: "Ver pagamentos", params: { tab: "history", student: lesson.studentId } };
  }
}

function confirmUndoReschedule(lesson, ctx, editor, onSaved) {
  const replacement = ctx.state.lessons.find((item) => item.id === lesson.replacementId || item.originalId === lesson.id);
  const finance = lessonFinanceDependency(ctx, lesson, replacement);
  const confirmed = replacement && replacement.status !== "scheduled";
  const dependency = finance ?? (confirmed ? {
    route: "lessons", label: "Ver aula substituta", params: { tab: "history", lessonId: replacement.id },
  } : null);
  const guidance = finance?.route === "billing" ? "Revise a cobrança das aulas envolvidas antes de desfazer a remarcação."
    : finance ? "Desfaça o pagamento das aulas envolvidas antes de desfazer a remarcação."
      : "Desfaça o resultado da aula substituta antes de desfazer esta remarcação.";
  const originalTime = dateLabel(lesson.date, fullDate) + " às " + lesson.time;
  const dialog = ctx.dialog("Desfazer remarcação", `
    <form class="stack">
      ${dependency ? `<p>${e(guidance)}</p>` : `
        <p>A aula volta ao horário original de <strong>${e(originalTime)}</strong>.</p>
        ${replacement ? `<p>A aula substituta de ${e(dateLabel(replacement.date, fullDate))} às ${e(replacement.time)} sai da agenda.</p>` : ""}`}
      <p class="form-error" role="alert" tabindex="-1" data-error hidden></p>
      <div class="actions">
        <button class="btn" type="button" data-back>Voltar</button>
        ${dependency ? `<button class="btn primary" type="button" data-reschedule-dependency>${e(dependency.label)}</button>`
          : '<button class="btn danger" type="submit">Desfazer remarcação</button>'}
      </div>
    </form>`);
  const form = dialog.querySelector("form");
  form.querySelector("[data-back]").onclick = () => dialog.close();
  if (dependency) {
    form.querySelector("[data-reschedule-dependency]").onclick = () => {
      dialog.close();
      editor.close();
      ctx.navigate(dependency.route, dependency.params);
    };
    return;
  }
  const submit = form.querySelector("[type=submit]");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    errors(form);
    submit.disabled = true;
    try {
      await ctx.write("lesson.undoReschedule", { id: lesson.id });
      dialog.close();
      editor.close();
      ctx.toast("Remarcação desfeita.");
      onSaved({ id: lesson.id, status: "scheduled" });
    } catch (error) {
      formError(form, error);
    } finally {
      submit.disabled = false;
    }
  });
}

export function openLessonResolution(lesson, ctx, { future = false, onSaved = ctx.redraw } = {}) {
  const charge = lesson.estimateCents ?? priceFor(lesson, lesson.duration);
  const editing = lesson.status !== "scheduled";
  const replaced = editing && (lesson.status === "rescheduled" || Boolean(lesson.replacementId));
  const statuses = replaced ? [lesson.status] : future
    ? ["cancelled", "rescheduled"] : ["completed", "cancelled", "no-show", "rescheduled"];
  const initialStatus = editing ? lesson.status : statuses[0];
  const initialDuration = lesson.actualDuration || lesson.duration;
  const initialCharge = editing ? (lesson.chargeCents ?? charge) : future ? 0 : charge;
  const paidCents = ctx.state.payments.filter((payment) => payment.lessonId === lesson.id)
    .reduce((sum, payment) => sum + payment.amountCents, 0);
  const dependency = editing ? lessonFinanceDependency(ctx, lesson) : null;
  const canReopen = editing && !replaced && !dependency;
  const dialog = ctx.dialog(editing ? "Editar resultado" : "Registrar resultado da aula", `
    <p class="muted">${e(dateLabel(lesson.date, compactDate))} às ${e(lesson.time)} · ${e(lesson.subject || "Matéria a definir")}</p>
    <form class="stack resolution-form">
      <label class="field">Resultado
        <select name="status">
          ${statuses.map((status) => `<option value="${e(status)}"${status === initialStatus ? " selected" : ""}>${e(statusLabels[status])}</option>`).join("")}
        </select>
      </label>
      <fieldset data-completed class="form-fields stack">
        ${subjectField(ctx.state.settings.subjects, lesson.subject, { required: true })}
        <label class="field">Duração real em minutos
          <input name="actualDuration" type="number" ${durationInputRules(initialDuration)} value="${e(initialDuration)}" required>
        </label>
      </fieldset>
      <fieldset data-author class="form-fields" hidden disabled>
        <label class="field">Quem cancelou
          <select name="cancelledBy">
            <option value="student">Aluno ou responsável</option>
            <option value="teacher">Mel</option>
            <option value="other">Outro</option>
          </select>
        </label>
      </fieldset>
      <fieldset data-replacement class="form-fields field-grid" hidden disabled>
        <label class="field">Nova data
          <input name="replacementDate" type="date"${future ? ` min="${e(ctx.today)}"` : ""} required>
        </label>
        <label class="field">Novo horário
          <input name="replacementTime" type="time" value="${e(lesson.time)}" required>
        </label>
      </fieldset>
      <fieldset data-reason class="form-fields" hidden disabled>
        <label class="field">Motivo (opcional)
          <textarea name="reason" rows="2" maxlength="400">${e(lesson.reason)}</textarea>
        </label>
      </fieldset>
      <label class="field"><span data-charge-label>Valor a cobrar em reais</span>
        <input name="chargeCents" type="text" inputmode="decimal" value="${e(inputAmount(initialCharge))}" required>
      </label>
      ${paidCents ? `<p class="muted">Já foram recebidos ${e(brl(paidCents))} por esta aula.</p>` : ""}
      ${dependency?.route === "billing" ? '<p class="notice">Desfaça o envio da cobrança antes de alterar o resultado.</p>'
        : dependency?.params.charge ? '<p class="notice">Desfaça os pagamentos e depois o envio da cobrança antes de alterar o resultado.</p>'
        : dependency ? '<p class="notice">Desfaça o pagamento para devolver a aula à confirmação.</p>' : ""}
      <p class="muted" data-replacement-note hidden>A taxa se refere ao horário original. Com taxa zero, esse horário fica no Histórico. A aula no novo horário só entra em Cobrar depois da confirmação.</p>
      <div class="adjustment-actions" data-charge-actions hidden>
        <button class="btn subtle" data-no-charge type="button">Dispensar cobrança</button>
        <button class="btn subtle" data-planned-charge type="button">Cobrar ${e(brl(charge))}</button>
      </div>
      <p class="form-error" role="alert" tabindex="-1" data-error></p>
      <div class="actions">
        ${dependency ? `<button class="btn subtle" type="button" data-lesson-billing>${e(dependency.label)}</button>` : ""}
        ${canReopen ? '<button class="btn subtle" type="button" data-reopen>Desfazer confirmação</button>' : ""}
        ${lesson.status === "rescheduled" ? '<button class="btn subtle" type="button" data-undo-reschedule>Desfazer remarcação</button>' : ""}
        <button class="btn primary" type="submit">Salvar resultado</button>
      </div>
    </form>
  `);

  const form = dialog.querySelector("form");
  const fields = form.elements;
  const selectedSubject = connectSubjectField(form);
  const completedFields = form.querySelector("[data-completed]");
  const authorField = form.querySelector("[data-author]");
  const reasonField = form.querySelector("[data-reason]");
  const replacementField = form.querySelector("[data-replacement]");
  const replacementNote = form.querySelector("[data-replacement-note]");
  const chargeLabel = form.querySelector("[data-charge-label]");
  const chargeActions = form.querySelector("[data-charge-actions]");
  const submit = form.querySelector("button[type=submit]");
  const reopen = form.querySelector("[data-reopen]");
  const selectSubjectMessage = "Selecione a matéria.";
  const customSubjectMessage = "Informe o nome da matéria.";

  function showSubjectError(field, message) {
    errors(form, message);
    field.focus();
  }

  function clearSubjectError() {
    const message = form.querySelector("[data-error]").textContent;
    if (message === selectSubjectMessage || message === customSubjectMessage) errors(form);
  }

  for (const [field, message] of [[fields.subject, selectSubjectMessage], [fields.customSubject, customSubjectMessage]]) {
    field.addEventListener("invalid", (event) => {
      event.preventDefault();
      showSubjectError(field, message);
    });
    field.addEventListener("input", clearSubjectError);
  }
  form.querySelector("[data-lesson-billing]")?.addEventListener("click", () => {
    dialog.close();
    ctx.navigate(dependency.route, dependency.params);
  });
  form.querySelector("[data-undo-reschedule]")?.addEventListener("click", () => confirmUndoReschedule(lesson, ctx, dialog, onSaved));
  if (lesson.cancelledBy) {
    fields.cancelledBy.value = ["student", "teacher", "other"].includes(lesson.cancelledBy) ? lesson.cancelledBy : "other";
  }
  let editedCharge = false;

  function toggle(field, visible) {
    field.hidden = !visible;
    field.disabled = !visible;
  }

  function showStatus() {
    const status = fields.status.value;
    const completed = status === "completed";
    toggle(completedFields, completed);
    toggle(authorField, status === "cancelled");
    toggle(reasonField, !completed);
    const rescheduled = status === "rescheduled";
    toggle(replacementField, rescheduled && !replaced);
    replacementNote.hidden = !rescheduled;
    chargeLabel.textContent = rescheduled ? "Taxa de remarcação em reais" : "Valor a cobrar em reais";
    chargeActions.hidden = completed;
  }

  fields.status.addEventListener("change", () => {
    showStatus();
    clearSubjectError();
    editedCharge = false;
    const amount = fields.status.value === "completed" ? priceFor(lesson, Number(fields.actualDuration.value)) : 0;
    fields.chargeCents.value = inputAmount(Math.max(paidCents, amount));
  });

  fields.actualDuration.addEventListener("input", () => {
    const minutes = Number(fields.actualDuration.value);
    if (!editedCharge && (isLessonDuration(minutes) || minutes === initialDuration)) {
      fields.chargeCents.value = inputAmount(priceFor(lesson, minutes));
    }
  });
  fields.chargeCents.addEventListener("input", () => { editedCharge = true; });
  form.querySelector("[data-no-charge]").addEventListener("click", () => {
    fields.chargeCents.value = inputAmount(0);
  });
  form.querySelector("[data-planned-charge]").addEventListener("click", () => {
    fields.chargeCents.value = inputAmount(charge);
  });
  showStatus();

  async function saveResult(result, message) {
    submit.disabled = true;
    if (reopen) reopen.disabled = true;
    try {
      await ctx.write(editing ? "lesson.revise" : "lesson.resolve", result);
      dialog.close();
      ctx.toast(message);
      onSaved(result);
    } catch (error) {
      formError(form, error);
    } finally {
      submit.disabled = false;
      if (reopen) reopen.disabled = false;
    }
  }

  reopen?.addEventListener("click", () => {
    const message = future ? "Aula voltou à agenda." : "Aula voltou à lista A confirmar.";
    void saveResult({ id: lesson.id, status: "scheduled" }, message);
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const data = new FormData(form);
      const status = data.get("status");
      const chargeCents = valueCents(data.get("chargeCents"));
      if (!Number.isInteger(chargeCents) || chargeCents < 0) {
        throw new Error("Informe um valor igual ou maior que zero.");
      }
      if (chargeCents < paidCents) throw new Error("O valor deve cobrir o total já recebido de " + brl(paidCents) + ".");
      const result = { id: lesson.id, status, chargeCents };
      if (status === "completed") {
        result.actualDuration = Number(data.get("actualDuration"));
        result.subject = selectedSubject();
        if (!result.subject) {
          if (fields.subject.value) showSubjectError(fields.customSubject, customSubjectMessage);
          else showSubjectError(fields.subject, selectSubjectMessage);
          return;
        }
      }
      if (data.has("cancelledBy")) result.cancelledBy = data.get("cancelledBy");
      if (data.has("reason")) result.reason = data.get("reason");
      if (status === "rescheduled" && !replaced) {
        result.replacement = { date: data.get("replacementDate"), time: data.get("replacementTime") };
      }

      await saveResult(result, status === "rescheduled" && !replaced ? "Aula remarcada." : "Resultado salvo.");
    } catch (error) {
      formError(form, error);
    }
  });

  return dialog;
}

function lessonRowInfo(lesson, students) {
  const pending = lesson.status === "scheduled";
  const duration = lesson.status === "completed" ? (lesson.actualDuration ?? lesson.duration) : lesson.duration;
  const amount = pending ? (lesson.estimateCents ?? priceFor(lesson, lesson.duration)) : (lesson.chargeCents ?? 0);
  return `<div class="lesson-row-info">
    <h2>${e(studentName(students, lesson))}</h2>
    <p class="lesson-row-time"><time datetime="${e(lesson.date + "T" + lesson.time)}">${e(weekdayDateTime(lesson.date, lesson.time))}</time></p>
    <p class="lesson-row-meta">
      <span>${e(durationText(duration))} · <strong>${e(brl(amount))}</strong></span>
      ${pending ? "" : `<span class="badge${lesson.status === "completed" ? "" : " neutral"}">${e(statusLabels[lesson.status])}</span>`}
    </p>
  </div>`;
}

function confirmationRows(lessons, students) {
  if (!lessons.length) return `
    <div class="card empty">
      <h2>Nenhuma aula para confirmar</h2>
      <p class="muted">As aulas aparecem aqui quando o horário termina.</p>
      <button class="btn subtle" type="button" data-agenda>Ver agenda</button>
    </div>`;
  return `
    <ul class="card lesson-list" role="list">${lessons.map((lesson) => `
      <li class="lesson-list-row pending-row" data-lesson-row="${e(lesson.id)}">
        ${lessonRowInfo(lesson, students)}
        <div class="lesson-row-actions">
          ${lesson.subject ? `<button class="btn lesson-row-action" type="button" data-review="${e(lesson.id)}" aria-label="Ajustar aula">Ajustar</button>` : ""}
          <button class="btn subtle lesson-row-action" type="button" data-confirm="${e(lesson.id)}" aria-label="${lesson.subject ? "Confirmar aula" : "Revisar aula"}">${lesson.subject ? "Confirmar" : "Revisar"}</button>
        </div>
        <p class="form-error" role="alert" data-row-error></p>
      </li>`).join("")}</ul>`;
}

function historyRows(filtered, students, limit) {
  if (!filtered.length) return `
    <div class="card empty">
      <h2>Nenhuma aula encontrada</h2>
      <p class="muted">Tente outra parte do nome do aluno.</p>
    </div>`;
  return `
    <ul class="card lesson-list" role="list">
      ${filtered.slice(0, limit).map((lesson) => `
        <li class="lesson-list-row lesson-history-row" data-lesson-row="${e(lesson.id)}">
          ${lessonRowInfo(lesson, students)}
          <button class="btn lesson-row-action" type="button" data-review="${e(lesson.id)}" aria-label="Editar resultado">Editar</button>
        </li>`).join("")}
    </ul>
    ${filtered.length > limit ? '<div class="lesson-history-more"><button class="btn" type="button" data-history-more>Mostrar mais</button></div>' : ""}`;
}

export function renderLessons(root, ctx) {
  const linkedId = ctx.params?.lessonId;
  const linked = ctx.state.lessons.find((lesson) => lesson.id === linkedId);
  const toConfirm = (lesson) => lesson.status === "scheduled" && lessonEnded(lesson, ctx);
  let tab = ctx.params?.tab;
  if (linked && linked.status !== "scheduled") tab = "history";
  else if (linked && toConfirm(linked)) tab = "review";
  else if (tab !== "history" && tab !== "review") tab = "review";

  const pageSize = 30;
  let limit = pageSize;
  let search = "";
  let viewNav;

  function targetAction(scope, focusId) {
    if (!focusId) return;
    const id = CSS.escape(focusId);
    return scope.querySelector(`[data-confirm="${id}"]`) ?? scope.querySelector(`[data-review="${id}"]`);
  }

  function onSaved(lesson, result) {
    if (!root.contains(viewNav)) return;
    if (result.status === "scheduled") {
      if (lessonEnded(lesson, ctx)) ctx.navigate("lessons", { tab: "review", lessonId: lesson.id });
      else ctx.navigate("agenda", { date: lesson.date });
      return;
    }
    const next = paint(lesson.id) ?? root.querySelector("[data-confirm]") ?? viewNav.querySelector("[aria-current]");
    next?.focus();
  }

  function bindActions(scope, items) {
    const lessons = lookup(items);
    const openReview = (lesson) => openLessonResolution(lesson, ctx, { future: !lessonEnded(lesson, ctx), onSaved: (result) => onSaved(lesson, result) });
    for (const row of scope.querySelectorAll('[data-lesson-row]')) {
      const lesson = lessons.get(row.dataset.lessonRow);
      if (!lesson) continue;
      row.addEventListener('click', (event) => {
        if (event.target.closest('button, a, input, select, textarea, label')) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && row.contains(selection.anchorNode)) return;
        openReview(lesson);
      });
    }
    for (const button of scope.querySelectorAll("[data-review], [data-confirm]")) {
      const lesson = lessons.get(button.dataset.review ?? button.dataset.confirm);
      button.addEventListener("click", async () => {
        if (button.dataset.review || !lesson.subject) {
          openReview(lesson);
          return;
        }
        const errorBox = button.closest(".pending-row").querySelector("[data-row-error]");
        button.disabled = true;
        errorBox.textContent = "";
        const result = {
          id: lesson.id,
          status: "completed",
          actualDuration: lesson.duration,
          chargeCents: lesson.estimateCents ?? priceFor(lesson, lesson.duration),
        };
        try {
          await ctx.write("lesson.resolve", result);
          ctx.toast("Aula confirmada.");
          onSaved(lesson, result);
        } catch (error) {
          errorBox.textContent = error.message;
          button.disabled = false;
        }
      });
    }
  }

  function paint(focusId) {
    const students = lookup(ctx.state.students);
    const pending = ctx.state.lessons.filter(toConfirm).sort(lessonOrder);
    const history = tab === "history" ? ctx.state.lessons.filter((lesson) => lesson.status !== "scheduled")
      .sort((a, b) => lessonOrder(b, a)) : [];
    root.innerHTML = `
      <nav class="section-tabs" aria-label="Listas de aulas">
        <a href="#lessons?tab=review" data-lessons-tab="review"${tab === "review" ? ' aria-current="page"' : ""}>
          A confirmar${pending.length ? ` <span class="section-tabs-count">${pending.length}</span>` : ""}
        </a>
        <a href="#lessons?tab=history" data-lessons-tab="history"${tab === "history" ? ' aria-current="page"' : ""}>Histórico</a>
      </nav>
      <section aria-label="${tab === "review" ? "Aulas a confirmar" : "Histórico de aulas"}">
        ${tab === "review" ? confirmationRows(pending, students) : history.length ? `
          <div class="field lesson-history-filter">
            <input type="search" data-history-student aria-label="Buscar aluno" placeholder="Buscar aluno" value="${e(search)}" autocomplete="off">
          </div>
          <div data-history-results></div>` : `
          <div class="card empty">
            <h2>O histórico começa aqui</h2>
            <p class="muted">Os resultados aparecem quando você confirma, cancela ou remarca uma aula.</p>
          </div>`}
      </section>`;

    viewNav = root.querySelector(".section-tabs");
    viewNav.querySelectorAll("[data-lessons-tab]").forEach((link) => {
      link.addEventListener("click", (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (link.dataset.lessonsTab !== tab) ctx.navigate("lessons", { tab: link.dataset.lessonsTab });
      });
    });
    root.querySelector("[data-agenda]")?.addEventListener("click", () => ctx.navigate("agenda"));

    if (tab === "review") {
      bindActions(root, pending);
      return targetAction(root, focusId);
    }
    if (!history.length) return;

    const input = root.querySelector("[data-history-student]");
    const results = root.querySelector("[data-history-results]");
    const names = new Map([...students].map(([id, student]) => [id, searchText(student.name)]));

    function drawHistory(targetId) {
      const query = searchText(search).split(/\s+/u).filter(Boolean);
      const filtered = query.length
        ? history.filter((lesson) => query.every((term) => (names.get(lesson.studentId) ?? "aluno").includes(term))) : history;
      if (targetId) limit = Math.max(limit, filtered.findIndex((lesson) => lesson.id === targetId) + 1);
      results.innerHTML = historyRows(filtered, students, limit);
      bindActions(results, filtered.slice(0, limit));
      results.querySelector("[data-history-more]")?.addEventListener("click", () => {
        const firstNew = filtered[limit].id;
        limit += pageSize;
        drawHistory(firstNew)?.focus();
      });
      return targetAction(results, targetId);
    }

    input.addEventListener("input", () => {
      search = input.value;
      limit = pageSize;
      drawHistory();
    });
    return drawHistory(focusId);
  }

  return paint(linkedId);
}


function ledger(state) {
  const students = lookup(state.students);
  const contacts = lookup(state.contacts);
  const payments = new Map();

  for (const payment of state.payments) {
    if (!payments.has(payment.lessonId)) payments.set(payment.lessonId, []);
    payments.get(payment.lessonId).push(payment);
  }

  return state.lessons
    .filter((lesson) => lesson.status !== "scheduled" && lesson.chargeCents > 0)
    .sort(lessonOrder)
    .map((lesson) => {
      const paid = payments.get(lesson.id) ?? [];
      const paidCents = paid.reduce((sum, payment) => sum + payment.amountCents, 0);
      const student = studentName(students, lesson);
      const payer = contacts.get(lesson.payerContactId);

      return {
        ...lesson,
        student,
        payerId: payer ? "c:" + payer.id : "s:" + lesson.studentId,
        payerName: payer?.name ?? student,
        payments: paid,
        paidCents,
        balanceCents: Math.max(0, lesson.chargeCents - paidCents),
      };
    });
}

function chargeSelectionLabel(items) {
  const count = items.length;
  if (items.some((item) => item.status === "rescheduled")) return count === 1 ? "1 item selecionado" : count + " itens selecionados";
  return count === 1 ? "1 aula selecionada" : count + " aulas selecionadas";
}

function chargeDateOptions(start, end) {
  return start?.slice(0, 4) === end?.slice(0, 4) ? compactDate : { ...compactDate, year: "numeric" };
}

async function openStatement(items, ctx, builder, onChanged) {
  const [first] = items;
  if (!first || items.some((item) => item.studentId !== first.studentId || item.payerId !== first.payerId)) return;
  const { studentId, student, payerName: payer, payerContactId } = first;
  const studentRecord = ctx.state.students.find((item) => item.id === studentId);
  const currentPayerId = studentRecord?.financialContactId ?? null;
  const currentPayer = currentPayerId
    ? ctx.state.contacts.find((contact) => contact.id === currentPayerId && contact.studentId === studentId)?.name
    : student;
  const payerChanged = (payerContactId ?? null) !== currentPayerId;
  const recipient = payerContactId
    ? ctx.state.contacts.find((contact) => contact.id === payerContactId && contact.studentId === studentId)
    : ctx.state.students.find((item) => item.id === studentId);
  const sameRecipient = items.every((item) => (item.payerContactId ?? null) === (payerContactId ?? null));
  const whatsapp = sameRecipient ? phoneLinks(recipient?.phone).whatsapp : "";
  const reportItems = items.map(({
    date, time, studentId, student, subject, status, duration, actualDuration,
    chargeCents, paidCents, balanceCents,
  }) => ({
    date, time, studentId, student, subject, status, duration, actualDuration,
    chargeCents, paidCents, balanceCents,
  }));
  const { balanceCents, periodStart, periodEnd } = billingReportSummary(reportItems);
  const message = billingMessage({ recipient: payer, student, periodStart, periodEnd, balanceCents });
  const chatUrl = whatsapp && whatsapp + "?text=" + encodeURIComponent(message);
  const pix = balanceCents > 0 ? ctx.state.settings.pix : null;
  const dates = chargeDateOptions(periodStart, periodEnd);
  const period = dateLabel(periodStart, dates) + (periodStart === periodEnd ? "" : " a " + dateLabel(periodEnd, dates));
  const dialog = ctx.dialog("Cobrança de " + student, `
    <div class="stack">
      <dl class="statement-meta">
        <div><dt>Aluno</dt><dd>${e(student)}</dd></div>
        <div><dt>Destinatário</dt><dd>${e(payer)}</dd></div>
        <div><dt>Período selecionado</dt><dd>${e(period)}</dd></div>
      </dl>
      ${payerChanged ? `<p class="notice">O destinatário desta cobrança é o responsável registrado na aula. O responsável atual na ficha é ${e(currentPayer || "um contato indisponível")}. Para atualizar aulas ainda não cobradas, edite a ficha do aluno.</p>` : ""}
      <details class="statement-detail">
        <summary>${e(chargeSelectionLabel(reportItems))}</summary>
        <ul class="statement-list">
          ${reportItems.map((item) => {
            const minutes = Number.isFinite(item.actualDuration) ? item.actualDuration : item.duration;
            return `
            <li>
              <div>
                <strong>${e(item.subject || "Aula")}</strong>
                <p class="muted">${e(dateLabel(item.date, dates))} às ${e(item.time)} · ${e(billingItemStatus(item))}${item.status === "completed" && minutes > 0 ? " · " + e(durationText(minutes)) : ""}</p>
              </div>
              <div class="statement-balance"><span class="muted">A pagar</span><strong>${e(brl(item.balanceCents))}</strong></div>
            </li>`;
          }).join("")}
        </ul>
      </details>
      <p class="statement-total"><span>Valor a pagar</span><strong>${e(brl(balanceCents))}</strong></p>
      <p class="muted" data-pdf-status role="status">Preparando PDF…</p>
      <div class="actions statement-actions">
        ${chatUrl ? `<a class="btn subtle statement-whatsapp" data-whatsapp-report href="${e(chatUrl)}" target="_blank" rel="noopener noreferrer" hidden>Baixar e abrir WhatsApp</a>` : ""}
        <button class="btn subtle" data-share type="button" hidden>Compartilhar mensagem e PDF</button>
        <a class="btn subtle" data-download hidden>Baixar PDF</a>
      </div>
      <p class="muted" data-share-hint hidden>Ao compartilhar, escolha o WhatsApp e depois ${e(payer)}. Confira se a mensagem acompanhou o PDF.</p>
      <form class="stack billing-mark-sent">
        <p class="muted" data-send-guide role="status">Depois de enviar o PDF, registre o envio aqui.</p>
        <p class="form-error" role="alert" tabindex="-1" data-error hidden></p>
        <div class="actions">
          <button class="btn" type="button" data-back-to-report>Voltar</button>
          <button class="btn primary" type="submit" data-mark-sent disabled>Marcar como enviada</button>
        </div>
      </form>
    </div>
  `);

  dialog.querySelector("[data-back-to-report]").addEventListener("click", () => dialog.close());
  bindBillingWrite(dialog.querySelector("form"), ctx, {
    action: "billingCharge.send",
    data: () => ({ studentId, lessonIds: items.map(item => item.id), amountCents: balanceCents }),
    message: "Envio registrado.",
    dialogs: [dialog, builder],
    onChanged,
  });

  if (!await prepareBillingPdf(dialog, { payer, issuedOn: ctx.today, items: reportItems, pix, balanceCents, shareText: message })) return;
  if (!dialog.open) return;
  const chat = dialog.querySelector("[data-whatsapp-report]");
  if (chat) {
    chat.hidden = false;
    chat.addEventListener("click", () => {
      dialog.querySelector("[data-download]").click();
      dialog.querySelector("[data-send-guide]").textContent = "Anexe o PDF na conversa. Depois de enviar, registre o envio aqui.";
    });
  }
  dialog.querySelector("[data-mark-sent]").disabled = false;
}

function chooseOptions(entries, selected, empty) {
  return '<option value="">' + e(empty) + '</option>' + entries.map(([id, name]) =>
    `<option value="${e(id)}" ${id === selected ? "selected" : ""}>${e(name)}</option>`).join("");
}

function sumItems(items, field) {
  return items.reduce((sum, item) => sum + item[field], 0);
}

function payerChoices(entries) {
  const names = new Map();
  for (const { payerId, payerName } of entries) {
    names.set(payerId, payerId.startsWith("c:") ? payerName : "O próprio aluno");
  }
  return [...names].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
}

function groupBy(entries, key) {
  const groups = new Map();
  for (const item of entries) {
    const id = key(item);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
}

function lessonMonth(item) {
  return item.date.slice(0, 7);
}

function billingMonthLabel(month) {
  return dateLabel(month + "-01", { month: "long", year: "numeric" });
}

function openReportBuilder({ entries, month: initialMonth }, ctx, onChanged) {
  const payers = payerChoices(entries);
  const single = payers.length === 1 ? payers[0] : null;
  const months = [...new Set(entries.map(lessonMonth))].sort();
  const dialog = ctx.dialog("Preparar cobrança", `
    <form class="stack report-builder">
      <p><strong>${e(entries[0].student)}</strong></p>
      ${single
        ? `<div class="field billing-payer-relation"><span>Responsável financeiro</span><strong data-report-payer-name>${e(single[1])}</strong></div>`
        : `<label class="field">Responsável financeiro<select name="payer" required>${chooseOptions(payers, "", "Escolha o responsável")}</select></label>`}
      <label class="field"${months.length < 2 ? " hidden" : ""}>Mês das aulas
        <select name="month">
          ${months.map((value) => `<option value="${e(value)}"${value === initialMonth ? " selected" : ""}>${e(billingMonthLabel(value))}</option>`).join("")}
          ${months.length > 1 ? '<option value="all">Todos os meses</option>' : ""}
        </select>
      </label>
      <fieldset class="form-fields report-lessons" aria-label="Aulas em aberto" hidden disabled>
        <legend>Aulas da cobrança</legend>
        <label class="checkbox-label report-select-all"><input type="checkbox" data-report-all> Selecionar todas</label>
        <ul class="report-lesson-list"></ul>
      </fieldset>
      <div class="report-builder-footer">
        <p class="muted report-selection-summary" aria-live="polite"></p>
        <button class="btn primary" type="submit" disabled>Revisar cobrança</button>
      </div>
    </form>
  `);

  const form = dialog.querySelector("form");
  const payer = form.elements.payer;
  const month = form.elements.month;
  const lessons = form.querySelector(".report-lessons");
  const list = form.querySelector(".report-lesson-list");
  const selectAll = form.querySelector("[data-report-all]");
  const summary = form.querySelector(".report-selection-summary");
  const review = form.querySelector("button[type=submit]");
  let candidates = [];

  function selectedLessons() {
    const ids = new Set(new FormData(form).getAll("lesson"));
    return candidates.filter(({ id }) => ids.has(id));
  }

  function updateSelection() {
    const selected = selectedLessons();
    const count = selected.length;
    selectAll.checked = count > 0 && count === candidates.length;
    selectAll.indeterminate = count > 0 && count < candidates.length;
    review.disabled = count === 0;
    summary.textContent = candidates.length ? chargeSelectionLabel(selected) + " · " + brl(sumItems(selected, "balanceCents"))
      : (single || payer.value) ? "Nenhuma aula em aberto neste mês para esse responsável." : "";
  }

  function renderLessons() {
    const payerId = single?.[0] ?? payer.value;
    candidates = entries.filter((item) => item.payerId === payerId && (month.value === "all" || lessonMonth(item) === month.value));
    const dates = chargeDateOptions(candidates[0]?.date, candidates.at(-1)?.date);
    lessons.hidden = candidates.length === 0;
    lessons.disabled = lessons.hidden;
    selectAll.closest("label").hidden = candidates.length < 2;
    list.innerHTML = candidates.map((item) => `
      <li><label class="report-lesson">
        <input type="checkbox" name="lesson" value="${e(item.id)}" data-report-lesson checked>
        <span><strong>${e(item.subject || "Aula")}</strong><small>${e(dateLabel(item.date, dates))} às ${e(item.time)}${item.status !== "completed" ? " · " + e(billingItemStatus(item)) : ""}</small></span>
        <strong class="report-lesson-amount">${e(brl(item.balanceCents))}</strong>
      </label></li>`).join("");
    list.scrollTop = 0;
    updateSelection();
  }

  payer?.addEventListener("change", renderLessons);
  month.addEventListener("change", renderLessons);
  list.addEventListener("change", updateSelection);
  selectAll.addEventListener("change", () => {
    list.querySelectorAll("[data-report-lesson]").forEach((input) => { input.checked = selectAll.checked; });
    updateSelection();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void openStatement(selectedLessons(), ctx, dialog, onChanged);
  });
  renderLessons();
}

const billingMonth = { month: "short", year: "numeric" };

function billingPeriod(items) {
  const first = items[0].date;
  const last = items.at(-1).date;
  const end = dateLabel(last, billingMonth);
  if (first.slice(0, 7) === last.slice(0, 7)) return end;
  const start = dateLabel(first, first.slice(0, 4) === last.slice(0, 4) ? { month: "short" } : billingMonth);
  return start + " a " + end;
}

function countLessons(count) {
  return count === 1 ? "1 aula" : count + " aulas";
}

function unsentLessons(state, entries) {
  const sentLessons = new Set((state.billingCharges ?? [])
    .filter((charge) => !charge.cancelledAt).flatMap((charge) => charge.items.map(({ id }) => id)));
  return entries.filter((item) => item.balanceCents > 0 && !sentLessons.has(item.id));
}

function chargesToSend(state) {
  const unsent = unsentLessons(state, ledger(state));
  return [...groupBy(unsent, (item) => item.studentId)].flatMap(([studentId, entries]) =>
    [...groupBy(entries, lessonMonth)].map(([month, items]) => ({
      id: studentId + "/" + month, month, studentId, name: items[0].student,
      description: countLessons(items.length),
      amountCents: sumItems(items, "balanceCents"), record: { entries, month },
    }))
  ).sort((a, b) => a.month.localeCompare(b.month) || a.name.localeCompare(b.name, "pt-BR"));
}

function sentCharges(state) {
  const students = lookup(state.students);
  return (state.billingCharges ?? [])
    .filter((charge) => !charge.cancelledAt)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
    .map((charge) => ({
      id: charge.id, studentId: charge.studentId, name: students.get(charge.studentId)?.name ?? charge.studentName,
      description: "Enviada em " + dateLabel(charge.sentDate, fullDate),
      amountCents: charge.amountCents, record: charge,
    }));
}

function openChargeBalances(state, entries) {
  const byLesson = lookup(entries);
  return (state.billingCharges ?? []).filter((charge) => !charge.cancelledAt).flatMap((charge) => {
    const items = charge.items.map(({ id }) => byLesson.get(id)).filter(Boolean);
    const balanceCents = sumItems(items, "balanceCents");
    return balanceCents > 0 ? [{ charge, items, balanceCents }] : [];
  });
}

function chargesToReceive(state) {
  return openChargeBalances(state, ledger(state)).map(({ charge, items, balanceCents }) => ({
    id: charge.id, studentId: charge.studentId, name: items[0].student,
    description: billingPeriod(charge.items) + " · " + countLessons(charge.items.length),
    amountCents: balanceCents, record: { charge, items, balanceCents },
  })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.record.charge.sentAt.localeCompare(b.record.charge.sentAt));
}

export function financeNavCounts(state, today) {
  const previousMonth = addDays(today.slice(0, 8) + "01", -1).slice(0, 7);
  const entries = ledger(state);
  const studentsToBill = new Set(unsentLessons(state, entries)
    .filter((item) => lessonMonth(item) === previousMonth).map((item) => item.studentId));
  return { billing: studentsToBill.size, receipts: openChargeBalances(state, entries).length };
}

function registeredPayments(state) {
  const charges = lookup(state.billingCharges ?? []);
  const lessons = lookup(state.lessons);
  const students = lookup(state.students);
  return paymentBatches(state.payments).map((batch) => {
    const charge = charges.get(batch.chargeId);
    const studentId = charge?.studentId ?? lessons.get(batch.lessonId)?.studentId;
    const student = students.get(studentId)?.name ?? charge?.studentName ?? "Aluno";
    return {
      id: batch.id, studentId, name: student,
      description: dateLabel(batch.date, fullDate) + " · " + countLessons(batch.lessons),
      amountCents: batch.amountCents, record: { batch, student, charge },
    };
  });
}

const financeViews = {
  billing: {
    title: "Cobranças", queueLabel: "A cobrar",
    queue: { rows: chargesToSend, action: "charge-student", label: "Cobrar", open: openReportBuilder,
      empty: "Nenhuma aula a cobrar", hint: "As aulas entram nesta fila após o registro do resultado." },
    history: { rows: sentCharges, action: "charge-details", label: "Ver", accessibleLabel: "Ver cobrança", open: openChargeDetails,
      empty: "Nenhuma cobrança enviada" },
  },
  receipts: {
    title: "Recebimentos", queueLabel: "A receber",
    queue: { rows: chargesToReceive, action: "charge-pay", label: "Registrar", accessibleLabel: "Registrar pagamento", open: openChargePayment,
      empty: "Nenhuma cobrança a receber", hint: "O saldo aparece aqui quando você marca um envio em Cobrar." },
    history: { rows: registeredPayments, action: "payment-history", label: "Ver", accessibleLabel: "Ver pagamento", open: openReceiptDetails,
      empty: "Nenhum pagamento registrado" },
  },
};

function financeRow(item, view, history) {
  const heading = item.month ? "h3" : "h2";
  return `<li class="billing-group" data-billing-student="${e(item.studentId)}">
    <div class="billing-student">
      <${heading}>${e(item.name)}</${heading}>
      <p class="muted">${e(item.description)}</p>
    </div>
    <div class="billing-balance"><strong>${e(brl(item.amountCents))}</strong></div>
    <button class="btn ${history ? "" : "subtle "}billing-row-action" type="button" data-${view.action}="${e(item.id)}"
      ${view.accessibleLabel ? `aria-label="${e(view.accessibleLabel)}"` : ""}>${e(view.label)}</button>
  </li>`;
}

function financeList(items, view, history, label) {
  return `<ul class="card billing-list" role="list" aria-label="${e(label)}">
    ${items.map((item) => financeRow(item, view, history)).join("")}
  </ul>`;
}

function billingMonths(items, view) {
  return `<div class="billing-months">${[...groupBy(items, (item) => item.month)].map(([month, rows]) => {
    const label = billingMonthLabel(month).replace(/^./, (letter) => letter.toUpperCase());
    const headingId = "billing-month-" + month;
    return `<section class="billing-month" data-billing-month="${e(month)}" aria-labelledby="${e(headingId)}">
      <h2 class="billing-month-title" id="${e(headingId)}">${e(label)}</h2>
      ${financeList(rows, view, false, "A cobrar em " + label)}
    </section>`;
  }).join("")}</div>`;
}

function renderFinance(root, ctx, route) {
  const page = financeViews[route];
  const tab = ctx.params?.tab === "history" ? "history" : "queue";
  const history = tab === "history";
  const monthlyQueue = route === "billing" && !history;
  const view = page[tab];
  const pageSize = 30;
  const chargeId = history ? ctx.params?.charge : null;
  let limit = pageSize;
  let studentId = ctx.state.students.find(({ id }) => id === ctx.params?.student)?.id;
  let records = view.rows(ctx.state);

  root.innerHTML = `
    <nav class="section-tabs finance-tabs" aria-label="${e(page.title)}">
      <a href="#${route}" data-finance-tab="queue"${history ? "" : ' aria-current="page"'}>${e(page.queueLabel)}</a>
      <a href="#${route}?tab=history" data-finance-tab="history"${history ? ' aria-current="page"' : ""}>Histórico</a>
    </nav>
    <div class="finance-controls">
      <div class="field">
        <input type="search" data-finance-search aria-label="Buscar aluno" placeholder="Buscar aluno" autocomplete="off"
          value="${e(ctx.state.students.find(({ id }) => id === studentId)?.name)}">
      </div>
      ${history ? "" : '<p class="finance-total"><span class="muted">Total da fila</span><strong data-finance-total></strong></p>'}
    </div>
    ${chargeId ? '<div class="page-actions"><button class="btn" type="button" data-finance-clear-charge>Ver todo o histórico</button></div>' : ""}
    <div data-finance-list></div>`;
  const navigation = root.querySelector(".finance-tabs");
  const search = root.querySelector("[data-finance-search]");
  const list = root.querySelector("[data-finance-list]");
  const total = root.querySelector("[data-finance-total]");
  const actionAttribute = "data-" + view.action;

  for (const link of navigation.querySelectorAll("[data-finance-tab]")) {
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const target = link.dataset.financeTab;
      if (target !== tab || chargeId) ctx.navigate(route, target === "history" ? { tab: target } : {});
    });
  }

  function paint(focusId) {
    const query = searchText(search.value).split(/\s+/u).filter(Boolean);
    const filtered = records.filter((item) => (!studentId || item.studentId === studentId) &&
      (!chargeId || (route === "billing" ? item.id : item.record.batch.chargeId) === chargeId) &&
      query.every((part) => searchText(item.name).includes(part)));
    if (total) total.textContent = brl(sumItems(filtered, "amountCents"));
    const shown = history ? filtered.slice(0, limit) : filtered;
    list.innerHTML = shown.length ? `
      ${monthlyQueue ? billingMonths(shown, view) : financeList(shown, view, history, history ? "Histórico de " + page.title.toLowerCase() : page.queueLabel)}
      ${shown.length < filtered.length ? '<div class="finance-more"><button class="btn" type="button" data-finance-more>Mostrar mais</button></div>' : ""}` :
      `<section class="card empty">
        <h2>${e(query.length ? "Nenhum registro para esse aluno" : view.empty)}</h2>
        ${!query.length && view.hint ? `<p class="muted">${e(view.hint)}</p>` : ""}
      </section>`;

    const byId = lookup(shown);
    list.querySelectorAll("[" + actionAttribute + "]").forEach((button) => {
      const item = byId.get(button.getAttribute(actionAttribute));
      button.addEventListener("click", () => view.open(item.record, ctx, () => {
        if (!root.contains(list)) return;
        records = view.rows(ctx.state);
        paint(item.id);
      }));
    });
    list.querySelector("[data-finance-more]")?.addEventListener("click", () => {
      const firstNew = filtered[limit].id;
      limit += pageSize;
      paint(firstNew);
    });

    if (focusId && !document.querySelector("dialog[open]")) {
      const target = list.querySelector(`[${actionAttribute}="${CSS.escape(focusId)}"]`);
      if (target) target.focus();
      else navigation.querySelector("[aria-current]").focus({ preventScroll: true });
    }
  }

  root.querySelector("[data-finance-clear-charge]")?.addEventListener("click", () => ctx.navigate(route, { tab: "history" }));
  search.addEventListener("input", () => {
    studentId = undefined;
    limit = pageSize;
    paint();
  });
  paint();
}

export function renderBilling(root, ctx) {
  renderFinance(root, ctx, "billing");
}

export function renderReceipts(root, ctx) {
  renderFinance(root, ctx, "receipts");
}


function topRanks(lessons, selectLabel, selectKey = (_, label) => label) {
  const counts = new Map();
  for (const lesson of lessons) {
    const label = selectLabel(lesson);
    if (!label) continue;
    const key = selectKey(lesson, label);
    if (!counts.has(key)) counts.set(key, [label, 0]);
    counts.get(key)[1] += 1;
  }
  return [...counts.values()].sort(([a, n], [b, m]) => m - n || a.localeCompare(b, "pt-BR")).slice(0, 5);
}

export function renderInsights(root, ctx) {
  const month = ctx.today.slice(0, 7);
  const monthly = monthRange(month);
  let start = validDate(ctx.params?.start) ? ctx.params.start : monthly.start;
  let end = validDate(ctx.params?.end) ? ctx.params.end : monthly.end;
  const custom = start <= end && (start !== monthly.start || end !== monthly.end);
  if (!custom) ({ start, end } = monthly);
  let activeMonth = custom ? null : month;
  let year = Math.max(1900, Number(start.slice(0, 4)));
  let trendMode = "lessons";
  const state = ctx.state;
  const students = lookup(state.students);
  const entries = ledger(state);

  root.innerHTML = `
    <div class="page-actions insight-head">
      <details class="card insight-period">
      <summary><span>Período</span><strong data-insight-period-label></strong></summary>
      <div class="insight-period-panel">
        <div data-insight-month-panel ${custom ? "hidden" : ""}>
          <div class="insight-year">
            <button class="icon-btn" type="button" data-insight-year="-1" aria-label="Ano anterior"></button>
            <strong data-insight-year-label aria-live="polite"></strong>
            <button class="icon-btn" type="button" data-insight-year="1" aria-label="Próximo ano"></button>
          </div>
          <div class="insight-months" data-insight-months></div>
          <button class="btn" type="button" data-insight-custom>Personalizar intervalo</button>
        </div>
        <div data-insight-custom-panel ${custom ? "" : "hidden"}>
          <div class="field-grid">
            <label class="field">De<input name="start" type="date" required value="${e(start)}"></label>
            <label class="field">Até<input name="end" type="date" required value="${e(end)}"></label>
          </div>
          <p class="form-error" role="alert" data-error hidden></p>
          <button class="btn" type="button" data-insight-month-mode>Escolher mês</button>
        </div>
      </div>
      </details>
    </div>
    <p class="insight-period-status" role="status" data-insight-range></p>
    <div class="insight-dashboard" data-metrics></div>
  `;

  const metrics = root.querySelector("[data-metrics]");
  const appliedRange = root.querySelector("[data-insight-range]");
  const periodLabel = root.querySelector("[data-insight-period-label]");
  const periodDate = { day: "2-digit", month: "2-digit", year: "numeric" };
  const monthAndYear = { month: "long", year: "numeric" };

  function paintTrend(host, buckets, options) {
    host.innerHTML = trendPanel(buckets, trendMode, options);
    bindTrendPanel(host, (mode) => {
      trendMode = mode;
      paintTrend(host, buckets, options);
      host.querySelector('[data-insight-trend-mode="' + mode + '"]').focus({ preventScroll: true });
    });
  }

  function paint() {
    const rangeLabel = dateLabel(start, periodDate) + (start === end ? "" : " a " + dateLabel(end, periodDate));
    appliedRange.textContent = rangeLabel;
    periodLabel.textContent = activeMonth
      ? dateLabel(start, monthAndYear).replace(/^./, letter => letter.toUpperCase()) : rangeLabel;
    const inPeriod = (date) => date >= start && date <= end;
    const lessons = state.lessons.filter((lesson) => inPeriod(lesson.date) && lesson.status !== "scheduled");
    const completed = lessons.filter((lesson) => lesson.status === "completed");
    const cancelled = lessons.filter((lesson) => lesson.status === "cancelled").length;
    const rescheduled = lessons.filter((lesson) => lesson.status === "rescheduled").length;
    const minutes = completed.reduce((sum, lesson) => sum + (lesson.actualDuration ?? lesson.duration), 0);
    const periodEntries = entries.filter((item) => inPeriod(item.date));
    const total = sumItems(periodEntries, "chargeCents");
    const open = sumItems(periodEntries, "balanceCents");
    const received = sumItems(periodEntries, "paidCents");
    const completedCents = completed.reduce((sum, lesson) => sum + (lesson.chargeCents ?? 0), 0);
    const rate = (count) => lessons.length ? (count / lessons.length).toLocaleString("pt-BR", {
      style: "percent",
      maximumFractionDigits: 1,
    }) : "";
    const cards = [
      ["Total do período", brl(total)],
      ["Recebido", brl(received)],
      ["Em aberto", brl(open)],
      ["Ticket médio", completed.length ? brl(Math.round(completedCents / completed.length)) : "—"],
      ["Aulas realizadas", completed.length],
      ["Horas dadas", durationText(minutes)],
      ["Cancelamentos", cancelled, rate(cancelled)],
      ["Remarcações", rescheduled, rate(rescheduled)],
    ];
    const breakdowns = {
      subjects: topRanks(completed, (lesson) => lesson.subject, (_, label) => label.toLocaleLowerCase("pt-BR")),
      students: topRanks(completed, (lesson) => studentName(students, lesson), (lesson) => lesson.studentId),
      hours: topRanks(completed, (lesson) => lesson.time.slice(0, 2) + "h"),
    };

    metrics.innerHTML = `
      <dl class="insight-metrics" aria-label="Resumo do período">${cards.map(([label, value, percent]) => `
        <div class="metric"><dt>${e(label)}</dt>
          <dd><strong>${e(value)}</strong>${percent ? '<span class="metric-rate">' + e(percent) + "</span>" : ""}</dd></div>`).join("")}
      </dl>
      <div data-trend-host></div>
      ${breakdownPanels(breakdowns)}
      <details class="insight-method">
        <summary>Como os indicadores são calculados</summary>
        <ul>
          <li>A data da aula define o período. O total inclui os valores das aulas e as taxas. Recebido soma os pagamentos dessas aulas, mesmo quando feitos em outro mês. Em aberto mostra o saldo atual.</li>
          <li>Os percentuais de cancelamento e remarcação usam o total de aulas com resultado registrado.</li>
          <li>As horas somam as durações confirmadas. O ticket médio usa o valor médio cobrado por aula realizada.</li>
        </ul>
      </details>
    `;
    const lastPaidLesson = periodEntries.findLast((item) => item.paidCents > 0);
    const trendLimit = lastPaidLesson && lastPaidLesson.date > ctx.today ? lastPaidLesson.date : ctx.today;
    const trendEnd = end < trendLimit ? end : trendLimit;
    paintTrend(metrics.querySelector("[data-trend-host]"), insightSeries(start, trendEnd, completed, periodEntries), {
      future: start > ctx.today,
      throughToday: trendEnd === ctx.today,
    });
  }

  const picker = root.querySelector(".insight-period");
  const summary = picker.querySelector("summary");
  const monthPanel = picker.querySelector("[data-insight-month-panel]");
  const customPanel = picker.querySelector("[data-insight-custom-panel]");
  const months = monthPanel.querySelector("[data-insight-months]");
  const yearLabel = monthPanel.querySelector("[data-insight-year-label]");
  const previousYear = monthPanel.querySelector('[data-insight-year="-1"]');
  const nextYear = monthPanel.querySelector('[data-insight-year="1"]');
  const startField = customPanel.querySelector('[name="start"]');
  const endField = customPanel.querySelector('[name="end"]');

  function drawMonths() {
    yearLabel.textContent = year;
    previousYear.disabled = year === 1900;
    nextYear.disabled = year === 9999;
    months.innerHTML = Array.from({ length: 12 }, (_, index) => {
      const value = year + "-" + String(index + 1).padStart(2, "0");
      const date = value + "-01";
      const abbreviated = dateLabel(date, { month: "short" }).replace(".", "");
      return `<button type="button" data-insight-month="${value}" aria-pressed="${value === activeMonth}"
        aria-label="${e(dateLabel(date, monthAndYear))}">${e(abbreviated)}</button>`;
    }).join("");
  }

  previousYear.addEventListener("click", () => { year -= 1; drawMonths(); });
  nextYear.addEventListener("click", () => { year += 1; drawMonths(); });
  months.addEventListener("click", (event) => {
    const button = event.target.closest("[data-insight-month]");
    if (!button) return;
    activeMonth = button.dataset.insightMonth;
    ({ start, end } = monthRange(activeMonth));
    picker.open = false;
    summary.focus({ preventScroll: true });
    drawMonths();
    paint();
  });
  monthPanel.querySelector("[data-insight-custom]").addEventListener("click", () => {
    startField.value = start;
    endField.value = end;
    errors(customPanel);
    monthPanel.hidden = true;
    customPanel.hidden = false;
    startField.focus({ preventScroll: true });
  });
  customPanel.querySelector("[data-insight-month-mode]").addEventListener("click", () => {
    year = Math.max(1900, Number(start.slice(0, 4)));
    drawMonths();
    customPanel.hidden = true;
    monthPanel.hidden = false;
    (months.querySelector('[aria-pressed="true"]') ?? months.firstElementChild).focus({ preventScroll: true });
  });
  customPanel.addEventListener("change", () => {
    const from = startField.value;
    const until = endField.value;
    if (!validDate(from) || !validDate(until)) {
      errors(customPanel, "Escolha as duas datas.");
      return;
    }
    if (from > until) {
      errors(customPanel, "A data final precisa ser igual ou posterior à inicial.");
      return;
    }
    errors(customPanel);
    activeMonth = null;
    start = from;
    end = until;
    paint();
  });

  drawMonths();
  paint();
}
