import { addDays, brl, connectSubjectField, dateLabel, durationInputRules, e, errors,
  isLessonDuration, subjectField, valueCents } from "./ui.js";
import { billingReportSummary, createBillingPdf, loadBillingPdf } from "./billing-pdf.js";

const statusLabels = {
  completed: "Realizada",
  cancelled: "Cancelada",
  "no-show": "Falta",
  rescheduled: "Remarcada",
};
const fullDate = { day: "numeric", month: "short", year: "numeric" };

const moneyInput = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

function inputAmount(cents) {
  return moneyInput.format((cents ?? 0) / 100);
}

function priceFor(lesson, duration) {
  return Math.round(lesson.rateCents * duration * (100 + (lesson.adjustmentPercent ?? 0)) / 6000);
}

function lessonEnded(lesson, ctx) {
  if (lesson.endsAt) return new Date(lesson.endsAt).getTime() <= Date.now();
  const [hours, minutes] = lesson.time.split(":").map(Number);
  const total = hours * 60 + minutes + lesson.duration;
  const endDate = addDays(lesson.date, Math.floor(total / 1440));
  const endTime = String(Math.floor(total % 1440 / 60)).padStart(2, "0") + ":" +
    String(total % 60).padStart(2, "0");
  return endDate < ctx.today ||
    endDate === ctx.today && endTime <= ctx.localTime;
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
  const canReopen = editing && !replaced && !paidCents;
  const dialog = ctx.dialog(editing ? "Editar resultado" : "Registrar resultado da aula", `
    <p class="muted">${e(dateLabel(lesson.date))} às ${e(lesson.time)} · ${e(lesson.subject || "Matéria a definir")}</p>
    <form class="stack resolution-form">
      <label class="field">Resultado
        <select name="status">
          ${statuses.map((status) => `<option value="${e(status)}"${status === initialStatus ? " selected" : ""}>${e(statusLabels[status])}</option>`).join("")}
        </select>
      </label>
      <fieldset data-completed class="form-fields stack">
        ${subjectField(ctx.state.settings.subjects, lesson.subject)}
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
      <label class="field">Valor a cobrar em reais
        <input name="chargeCents" type="text" inputmode="decimal" value="${e(inputAmount(initialCharge))}" required>
      </label>
      ${paidCents ? `<p class="muted">Já foram recebidos ${e(brl(paidCents))} por esta aula.</p>` : ""}
      <p class="muted" data-replacement-note hidden>O valor acima é da aula original. A nova aula terá seu próprio valor.${future ? "" : " Se o novo horário já terminou, confirme a aula em Pendências."}</p>
      <div class="adjustment-actions" data-charge-actions hidden>
        <button class="btn subtle" data-no-charge type="button">Dispensar cobrança</button>
        <button class="btn subtle" data-planned-charge type="button">Cobrar ${e(brl(charge))}</button>
      </div>
      <p class="form-error" role="alert" tabindex="-1" data-error></p>
      <div class="actions">
        ${canReopen ? '<button class="btn subtle" type="button" data-reopen>Desfazer confirmação</button>' : ""}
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
  const chargeActions = form.querySelector("[data-charge-actions]");
  const submit = form.querySelector("button[type=submit]");
  const reopen = form.querySelector("[data-reopen]");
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
    const needsReplacement = status === "rescheduled" && !replaced;
    toggle(replacementField, needsReplacement);
    replacementNote.hidden = !needsReplacement;
    chargeActions.hidden = completed;
  }

  fields.status.addEventListener("change", () => {
    showStatus();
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
      onSaved();
    } catch (error) {
      formError(form, error);
    } finally {
      submit.disabled = false;
      if (reopen) reopen.disabled = false;
    }
  }

  reopen?.addEventListener("click", () => {
    const message = future ? "Aula voltou à agenda." : "Aula voltou às pendências.";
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

export function renderPending(root, ctx) {
  const students = lookup(ctx.state.students);
  const pending = ctx.state.lessons
    .filter((lesson) => lesson.status === "scheduled" && lessonEnded(lesson, ctx))
    .sort(lessonOrder);
  const history = ctx.state.lessons.filter((lesson) => lesson.status !== "scheduled")
    .sort((a, b) => lessonOrder(b, a)).slice(0, 30);

  root.innerHTML = `
    <header class="page-head">
      <div><h1>Aulas pendentes</h1><p class="muted">Confirme as aulas que já passaram.</p></div>
      <span class="badge">${pending.length} ${pending.length === 1 ? "pendente" : "pendentes"}</span>
    </header>
    <section class="stack" aria-label="Aulas para confirmar">
      ${pending.length ? pending.map((lesson) => `
        <article class="card operation-row">
          <div class="operation-main">
            <p class="operation-time">${e(dateLabel(lesson.date, fullDate))} às ${e(lesson.time)}</p>
            <h2>${e(studentName(students, lesson))}</h2>
            <p class="muted">${e(lesson.subject || "Matéria a definir")} · ${e(durationText(lesson.duration))} · ${e(brl(lesson.estimateCents ?? priceFor(lesson, lesson.duration)))}</p>
            <p class="form-error" role="alert" data-row-error></p>
          </div>
          <div class="actions">
            <button class="btn primary" type="button" data-confirm="${e(lesson.id)}">Confirmar aula</button>
            <button class="btn subtle" type="button" data-review="${e(lesson.id)}">Editar resultado</button>
          </div>
        </article>`).join("") : `
        <div class="card empty">
          <h2>Nenhuma aula pendente</h2>
          <p class="muted">As aulas aparecem aqui quando o horário termina.</p>
          <button class="btn subtle" type="button" data-agenda>Ver agenda</button>
        </div>`}
    </section>
    ${history.length ? `
      <details class="card operation-history">
        <summary>Últimas aulas validadas</summary>
        <ul class="operation-list">
          ${history.map((lesson) => `
            <li class="list-row operation-row">
              <div>
                <strong>${e(studentName(students, lesson))}</strong>
                <p class="muted">${e(dateLabel(lesson.date, fullDate))} às ${e(lesson.time)} · ${e(lesson.subject || "Matéria a definir")}</p>
              </div>
              <div class="validated-actions">
                <div class="operation-side"><span class="badge">${e(statusLabels[lesson.status])}</span>
                  <strong>${e(brl(lesson.chargeCents ?? 0))}</strong>
                </div>
                <button class="btn subtle" type="button" data-review="${e(lesson.id)}">Editar resultado</button>
              </div>
            </li>`).join("")}
        </ul>
      </details>` : ""}
  `;

  const lessons = lookup([...pending, ...history]);
  root.querySelector("[data-agenda]")?.addEventListener("click", () => ctx.navigate("agenda"));

  for (const button of root.querySelectorAll("[data-review]")) {
    button.addEventListener("click", () => {
      const lesson = lessons.get(button.dataset.review);
      const inHistory = lesson.status !== "scheduled";
      openLessonResolution(lesson, ctx, {
        future: !lessonEnded(lesson, ctx),
        onSaved: () => {
          ctx.redraw();
          const historyPanel = root.querySelector(".operation-history");
          if (inHistory && historyPanel) historyPanel.open = true;
        },
      });
    });
    if (button.dataset.review === ctx.params?.lessonId) button.focus();
  }

  for (const button of root.querySelectorAll("[data-confirm]")) {
    button.addEventListener("click", async () => {
      const lesson = lessons.get(button.dataset.confirm);
      if (!lesson.subject) {
        openLessonResolution(lesson, ctx);
        return;
      }
      const errorBox = button.closest("article").querySelector("[data-row-error]");
      button.disabled = true;
      errorBox.textContent = "";
      try {
        await ctx.write("lesson.resolve", {
          id: lesson.id,
          status: "completed",
          actualDuration: lesson.duration,
          chargeCents: lesson.estimateCents ?? priceFor(lesson, lesson.duration),
        });
        ctx.toast("Aula confirmada.");
        ctx.redraw();
      } catch (error) {
        errorBox.textContent = error.message;
        button.disabled = false;
      }
    });
  }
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

function openPayment(item, ctx, onSaved) {
  const dialog = ctx.dialog("Registrar recebimento", `
    <p><strong>${e(item.student)}</strong>${item.subject ? " · " + e(item.subject) : ""}<br>
    <span class="muted">${e(dateLabel(item.date))} · Saldo de ${e(brl(item.balanceCents))}</span></p>
    <form class="stack">
      <div class="field-grid">
        <label class="field">Valor recebido em reais
          <input name="amount" type="text" inputmode="decimal" required value="${e(inputAmount(item.balanceCents))}">
        </label>
        <label class="field">Data do recebimento
          <input name="date" type="date" required value="${e(ctx.today)}" max="${e(ctx.today)}">
        </label>
      </div>
      <label class="field">Observação (opcional)
        <input name="note" maxlength="300">
      </label>
      ${item.payments.length ? `
        <details class="payment-history"><summary>Recebimentos registrados</summary>
          <ul class="operation-list">
            ${[...item.payments].sort((a, b) => b.date.localeCompare(a.date)).map((payment) => `
              <li class="list-row"><span>${e(dateLabel(payment.date))}${payment.note ? " · " + e(payment.note) : ""}</span>
              <strong>${e(brl(payment.amountCents))}</strong></li>`).join("")}
          </ul>
        </details>` : ""}
      <p class="form-error" role="alert" tabindex="-1" data-error></p>
      <div class="actions"><button class="btn primary" type="submit">Salvar recebimento</button></div>
    </form>
  `);

  const form = dialog.querySelector("form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const data = new FormData(form);
      const amountCents = valueCents(data.get("amount"));
      if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > item.balanceCents) {
        throw new Error("Informe um valor entre R$ 0,01 e " + brl(item.balanceCents) + ".");
      }

      await ctx.write("payment.add", {
        lessonId: item.id,
        amountCents,
        date: data.get("date"),
        note: data.get("note"),
      });
      dialog.close();
      ctx.toast("Recebimento registrado.");
      onSaved();
    } catch (error) {
      formError(form, error);
    } finally {
      button.disabled = false;
    }
  });
}

function billingPayerLabel(payerId, payerName) {
  return payerId.startsWith("s:") ? "O próprio aluno" : payerName;
}

function billingTable(items, currentPayerId, selectable, checked) {
  return `
    <div class="table-wrap">
      <table class="billing-table">
        <thead><tr>
          <th scope="col">Aula</th>
          <th scope="col">Cobrado</th>
          <th scope="col">Recebido</th>
          <th scope="col">Em aberto</th>
          <th scope="col"><span class="sr-only">Ações</span></th>
        </tr></thead>
        <tbody>${items.map((item) => `
          <tr>
            <th scope="row">
              <div class="billing-lesson">
                ${selectable && item.balanceCents > 0 ? `
                  <input type="checkbox" data-item="${e(item.id)}" aria-label="Incluir aula de ${e(item.student)} de ${e(dateLabel(item.date))} às ${e(item.time)} no relatório" ${checked.has(item.id) ? "checked" : ""}>` : ""}
                <div>
                  <strong>${e(item.subject || "Aula")}</strong>
                  <span class="muted">${e(dateLabel(item.date, fullDate))} às ${e(item.time)}${item.status !== "completed" ? " · " + e(statusLabels[item.status]) : ""}</span>
                  ${item.payerId === currentPayerId ? "" : `<span class="muted">Responsável na cobrança · ${e(billingPayerLabel(item.payerId, item.payerName))}</span>`}
                </div>
              </div>
            </th>
            <td data-title="Cobrado">${e(brl(item.chargeCents))}</td>
            <td data-title="Recebido">${e(brl(item.paidCents))}</td>
            <td data-title="Em aberto"><strong>${e(brl(item.balanceCents))}</strong></td>
            <td class="billing-action">
              ${item.balanceCents > 0 ? `<button class="btn subtle" type="button" data-payment="${e(item.id)}">Registrar recebimento</button>` :
                '<span class="badge">Pago</span>'}
            </td>
          </tr>`).join("")}
        </tbody>
      </table>
    </div>
  `;
}

async function openStatement(items, ctx) {
  if (!items.length || items.some((item) => item.payerId !== items[0].payerId)) return;
  const reportItems = items.map(({
    date, time, studentId, student, subject, status, duration, actualDuration,
    chargeCents, paidCents, balanceCents,
  }) => ({
    date, time, studentId, student, subject, status, duration, actualDuration,
    chargeCents, paidCents, balanceCents,
  }));
  const { balanceCents, lessonCount, periodStart, periodEnd } = billingReportSummary(reportItems);
  const payer = items[0].payerName;
  const filename = "agenda-sanders-relatorio-de-aulas-" + ctx.today + ".pdf";
  const period = dateLabel(periodStart, fullDate) + (periodStart === periodEnd ? "" : " a " + dateLabel(periodEnd, fullDate));
  const countLabel = lessonCount === 1 ? "1 aula selecionada" : lessonCount + " aulas selecionadas";
  const dialog = ctx.dialog("Revisar relatório de aulas", `
    <div class="stack">
      <dl class="statement-meta">
        <div><dt>Destinatário</dt><dd>${e(payer)}</dd></div>
        <div><dt>Período selecionado</dt><dd>${e(period)}</dd></div>
      </dl>
      <details class="statement-detail" ${lessonCount <= 4 ? "open" : ""}>
        <summary>${e(countLabel)}</summary>
        <ul class="statement-list">
          ${reportItems.map((item) => {
            const minutes = Number.isFinite(item.actualDuration) ? item.actualDuration : item.duration;
            return `
            <li>
              <div>
                <strong>${e(item.subject || "Aula")}</strong>
                <p>${e(item.student)}</p>
                <p class="muted">${e(dateLabel(item.date, fullDate))} às ${e(item.time)} · ${e(statusLabels[item.status])}${item.status === "completed" && minutes > 0 ? " · " + e(durationText(minutes)) : ""}</p>
              </div>
              <div class="statement-balance"><span class="muted">A pagar</span><strong>${e(brl(item.balanceCents))}</strong></div>
            </li>`;
          }).join("")}
        </ul>
      </details>
      <p class="statement-total"><span>Valor a pagar</span><strong>${e(brl(balanceCents))}</strong></p>
      <p class="muted" data-pdf-status role="status">Preparando relatório…</p>
      <details class="pdf-preview" data-preview hidden>
        <summary>Visualizar PDF</summary>
        <iframe title="Prévia do relatório de aulas" data-pdf-frame loading="lazy"></iframe>
      </details>
      <div class="actions statement-actions">
        <button class="btn primary" data-share type="button" hidden>Compartilhar PDF</button>
        <a class="btn subtle" data-download hidden>Baixar PDF</a>
      </div>
    </div>
  `);

  const status = dialog.querySelector("[data-pdf-status]");
  const download = dialog.querySelector("[data-download]");
  const share = dialog.querySelector("[data-share]");

  try {
    const JsPDF = await loadBillingPdf();
    if (!dialog.open) return;
    const pdf = createBillingPdf(JsPDF, { payer, issuedOn: ctx.today, items: reportItems });
    const blob = pdf.output("blob");
    const url = URL.createObjectURL(blob);
    dialog.addEventListener("close", () => URL.revokeObjectURL(url), { once: true });
    const file = new File([blob], filename, { type: "application/pdf" });
    download.href = url;
    download.download = filename;
    download.hidden = false;
    const preview = dialog.querySelector("[data-preview]");
    preview.addEventListener("toggle", () => {
      const frame = preview.querySelector("[data-pdf-frame]");
      if (preview.open && !frame.hasAttribute("src")) frame.src = url;
    });
    preview.hidden = false;
    const sharing = { files: [file], title: "Relatório de aulas" };
    const canShare = typeof navigator.share === "function" && navigator.canShare?.({ files: [file] });
    share.hidden = !canShare;
    status.textContent = canShare ? "" : "Baixe o PDF para enviá-lo pelo aplicativo que preferir.";
    share.addEventListener("click", async () => {
      try {
        await navigator.share(sharing);
      } catch (error) {
        if (error.name !== "AbortError") status.textContent = "Baixe o PDF para compartilhá-lo.";
      }
    });
  } catch (error) {
    status.textContent = error.message;
  }
}

function chooseOptions(entries, selected, empty) {
  return '<option value="">' + e(empty) + '</option>' + entries.map(([id, name]) =>
    `<option value="${e(id)}" ${id === selected ? "selected" : ""}>${e(name)}</option>`).join("");
}

function sumItems(items, field) {
  return items.reduce((sum, item) => sum + item[field], 0);
}

export function renderBilling(root, ctx) {
  let payerId = ctx.params?.payer ?? "";
  let studentId = ctx.params?.student ?? "";
  let status = "";
  let selected = new Set();
  let selectionChanged = false;

  function paint() {
    const entries = ledger(ctx.state);
    const itemLookup = lookup(entries);
    const studentRecords = lookup(ctx.state.students);
    const contacts = lookup(ctx.state.contacts);
    const students = [...new Map(entries.map((entry) => [entry.studentId, entry.student]))]
      .sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
    const payers = [...new Map(entries.map((entry) => [entry.payerId, entry.payerName]))]
      .sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
    const filtered = entries.filter((item) => (!payerId || item.payerId === payerId) &&
      (!studentId || item.studentId === studentId));
    const monthStart = ctx.today.slice(0, 8) + "01";
    const monthlyPayments = filtered.flatMap(({ payments }) =>
      payments.filter(({ date }) => date >= monthStart && date <= ctx.today));
    const visible = filtered.filter((item) => status === "paid" ? item.balanceCents === 0 :
      status === "all" || item.balanceCents > 0);
    const groups = new Map();
    for (const item of visible) {
      if (!groups.has(item.studentId)) groups.set(item.studentId, []);
      groups.get(item.studentId).push(item);
    }
    const openItems = visible.filter((item) => item.balanceCents > 0);
    const openPayerCount = new Set(openItems.map((item) => item.payerId)).size;
    const selectable = openPayerCount === 1;
    const selectableItems = selectable ? openItems : [];
    const allowed = new Set(selectableItems.map((item) => item.id));
    selected = selectionChanged ? new Set([...selected].filter((id) => allowed.has(id))) : new Set(allowed);

    function renderGroup([id, items]) {
      const payer = contacts.get(studentRecords.get(id)?.financialContactId);
      const currentPayerId = payer ? "c:" + payer.id : "s:" + id;
      const reportPayers = openPayerCount > 1 ? [...new Map(items
        .filter((item) => item.balanceCents > 0)
        .map((item) => [item.payerId, billingPayerLabel(item.payerId, item.payerName)]))] : [];

      return `
        <section class="card billing-group">
          <div class="card-head operation-row">
            <div>
              <h2>${e(items[0].student)}</h2>
              <p class="muted">Responsável financeiro · ${e(billingPayerLabel(currentPayerId, payer?.name))}</p>
            </div>
            <div class="operation-side">
              <p class="muted">${e(brl(sumItems(items, "balanceCents")))} em aberto</p>
              ${reportPayers.length === 1 ? `
                <button class="btn subtle" data-payer-group="${e(reportPayers[0][0])}" type="button">Selecionar para relatório</button>` : ""}
            </div>
          </div>
          ${reportPayers.length > 1 ? `
            <div class="actions">${reportPayers.map(([id, name]) => `
              <button class="btn subtle" data-payer-group="${e(id)}" type="button">Relatório · ${e(name)}</button>`).join("")}</div>` : ""}
          ${billingTable(items, currentPayerId, selectable, selected)}
        </section>`;
    }

    root.innerHTML = `
      <header class="page-head"><div><h1>Cobranças</h1><p class="muted">Confira os saldos e registre os recebimentos.</p></div></header>
      <div class="billing-metrics">
        <div class="card metric"><span class="muted">Em aberto</span><strong>${e(brl(sumItems(filtered, "balanceCents")))}</strong></div>
        <div class="card metric"><span class="muted">Recebido neste mês</span><strong>${e(brl(sumItems(monthlyPayments, "amountCents")))}</strong></div>
      </div>
      <section class="card billing-controls" aria-label="Filtros de cobrança">
        <div class="field-grid billing-filters">
          <label class="field">Responsável financeiro<select data-payer>${chooseOptions(payers, payerId, "Todos")}</select></label>
          <label class="field">Aluno<select data-student>${chooseOptions(students, studentId, "Todos")}</select></label>
          <label class="field">Situação<select data-status>
            <option value="">Em aberto</option>
            <option value="paid" ${status === "paid" ? "selected" : ""}>Pagas</option>
            <option value="all" ${status === "all" ? "selected" : ""}>Todas</option>
          </select></label>
        </div>
        ${selectable ? `
          <div class="statement-controls">
            <label class="checkbox-label"><input type="checkbox" data-select-all> Selecionar aulas em aberto</label>
            <button class="btn primary" data-statement type="button">Revisar relatório</button>
          </div>` : ""}
      </section>
      <div class="stack">
        ${groups.size ? [...groups].map(renderGroup).join("") : `
          <section class="card empty"><h2>Nenhuma cobrança neste filtro</h2>
            <p class="muted">As cobranças aparecem após registrar o resultado das aulas.</p>
          </section>`}
      </div>
    `;

    const selectAll = root.querySelector("[data-select-all]");
    const statement = root.querySelector("[data-statement]");
    const lineChecks = [...root.querySelectorAll("[data-item]")];

    function updateSelection() {
      if (selectAll) {
        selectAll.checked = selected.size === selectableItems.length;
        selectAll.indeterminate = selected.size > 0 && selected.size < selectableItems.length;
      }
      if (statement) {
        statement.disabled = selected.size === 0;
        statement.textContent = selected.size ? "Revisar relatório (" + selected.size + ")" : "Revisar relatório";
      }
    }

    function changeFilter(control) {
      selectionChanged = false;
      paint();
      root.querySelector(control)?.focus({ preventScroll: true });
    }

    root.querySelector("[data-payer]").addEventListener("change", (event) => {
      payerId = event.target.value;
      changeFilter("[data-payer]");
    });
    root.querySelector("[data-student]").addEventListener("change", (event) => {
      studentId = event.target.value;
      changeFilter("[data-student]");
    });
    root.querySelector("[data-status]").addEventListener("change", (event) => {
      status = event.target.value;
      changeFilter("[data-status]");
    });
    root.querySelectorAll("[data-payer-group]").forEach((button) => {
      button.addEventListener("click", () => {
        payerId = button.dataset.payerGroup;
        changeFilter("[data-payer]");
      });
    });
    root.querySelectorAll("[data-payment]").forEach((button) => {
      button.addEventListener("click", () => { openPayment(itemLookup.get(button.dataset.payment), ctx, paint); });
    });
    lineChecks.forEach((input) => {
      input.addEventListener("change", () => {
        selectionChanged = true;
        if (input.checked) selected.add(input.dataset.item);
        else selected.delete(input.dataset.item);
        updateSelection();
      });
    });
    selectAll?.addEventListener("change", () => {
      selectionChanged = true;
      selected = selectAll.checked ? new Set(allowed) : new Set();
      lineChecks.forEach((input) => { input.checked = selected.has(input.dataset.item); });
      updateSelection();
    });
    statement?.addEventListener("click", () => {
      void openStatement(selectableItems.filter((item) => selected.has(item.id)), ctx);
    });
    updateSelection();
  }

  paint();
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

function rankCard(title, ranks, empty = "Nenhuma aula realizada no período.") {
  return `
    <section class="card rank-card">
      <h2>${e(title)}</h2>
      ${ranks.length ? `<ol class="ranking">
        ${ranks.map(([label, value]) => `
          <li><div><span>${e(label)}</span><strong>${value}</strong></div>
          <progress max="${ranks[0][1]}" value="${value}" aria-label="${e(label)}"></progress></li>`).join("")}
      </ol>` : `<p class="muted">${e(empty)}</p>`}
    </section>`;
}

export function renderInsights(root, ctx) {
  let start = ctx.params?.start ?? ctx.today.slice(0, 8) + "01";
  let end = ctx.params?.end ?? ctx.today;
  const state = ctx.state;
  const students = lookup(state.students);
  const entries = ledger(state);

  root.innerHTML = `
    <header class="page-head"><div><h1>Indicadores</h1><p class="muted">Acompanhe a rotina das aulas e os recebimentos.</p></div></header>
    <form class="card insight-period">
      <div class="field-grid">
        <label class="field">De<input name="start" type="date" required value="${e(start)}"></label>
        <label class="field">Até<input name="end" type="date" required value="${e(end)}"></label>
      </div>
      <button class="btn subtle" type="submit">Aplicar período</button>
      <p class="form-error" role="alert" tabindex="-1" data-error></p>
    </form>
    <div data-metrics></div>
  `;

  const metrics = root.querySelector("[data-metrics]");

  function paint() {
    const inPeriod = (date) => date >= start && date <= end;
    const lessons = state.lessons.filter((lesson) => inPeriod(lesson.date) && lesson.status !== "scheduled");
    const completed = lessons.filter((lesson) => lesson.status === "completed");
    const cancelled = lessons.filter((lesson) => lesson.status === "cancelled").length;
    const minutes = completed.reduce((sum, lesson) => sum + (lesson.actualDuration ?? lesson.duration), 0);
    const open = sumItems(entries.filter((item) => inPeriod(item.date)), "balanceCents");
    const received = sumItems(state.payments.filter((payment) => inPeriod(payment.date)), "amountCents");
    const completedCents = completed.reduce((sum, lesson) => sum + (lesson.chargeCents ?? 0), 0);
    const cancellation = lessons.length ? (cancelled / lessons.length).toLocaleString("pt-BR", {
      style: "percent",
      maximumFractionDigits: 1,
    }) : "—";
    const cards = [
      ["Aulas realizadas", completed.length],
      ["Horas dadas", durationText(minutes)],
      ["Cancelamentos", cancelled, cancellation === "—" ? "Sem aulas validadas" : cancellation + " das aulas validadas"],
      ["Em aberto", brl(open), "Saldo atual das aulas do período"],
      ["Recebido", brl(received), "Pela data do recebimento"],
      ["Ticket médio", completed.length ? brl(Math.round(completedCents / completed.length)) : "—", "Valor cobrado por aula realizada"],
    ];

    metrics.innerHTML = `
      <div class="insight-metrics">${cards.map(([label, value, note]) => `
        <div class="card metric"><span class="muted">${e(label)}</span>
          <strong>${e(value)}</strong>${note ? '<span class="muted metric-note">' + e(note) + "</span>" : ""}</div>`).join("")}
      </div>
      <div class="insight-ranks">
        ${rankCard("Matérias mais dadas", topRanks(completed, (lesson) => lesson.subject, (_, label) => label.toLocaleLowerCase("pt-BR")), "Nenhuma matéria registrada no período.")}
        ${rankCard("Alunos com mais aulas", topRanks(completed, (lesson) => studentName(students, lesson), (lesson) => lesson.studentId))}
        ${rankCard("Horários mais usados", topRanks(completed, (lesson) => lesson.time.slice(0, 2) + "h"))}
      </div>
      <details class="card operation-history">
        <summary>Como os indicadores são calculados</summary>
        <ul>
          <li>A data agendada define quais aulas entram no período. As horas somam as durações confirmadas.</li>
          <li>A taxa divide as aulas canceladas pelo total de aulas com resultado registrado.</li>
          <li>O saldo desconta os pagamentos já registrados para as aulas do período. Recebido soma os pagamentos pela data em que o dinheiro entrou.</li>
          <li>O ticket médio divide o valor cobrado pelas aulas realizadas pelo total dessas aulas. Os rankings contam aulas realizadas, agrupando o início por hora.</li>
        </ul>
      </details>
    `;
  }

  const form = root.querySelector("form");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    if (data.get("start") > data.get("end")) {
      formError(form, new Error("A data final precisa ser igual ou posterior à inicial."));
      return;
    }
    errors(form);
    start = data.get("start");
    end = data.get("end");
    paint();
  });

  paint();
}
