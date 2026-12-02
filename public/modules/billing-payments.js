import { brl, dateLabel, e, errors, moneyInput, valueCents } from "./ui.js";
import { billingItemStatus, prepareBillingPdf } from "./billing-pdf.js";

const fullDate = { day: "numeric", month: "short", year: "numeric" };

function lessonCount(count) {
  return count === 1 ? "1 aula" : count + " aulas";
}

function lessonLinks(label, items, lessonIndex) {
  if (!items.length) return "";
  return `<details class="statement-detail billing-lesson-details" data-receive-lessons>
    <summary>${e(label)}</summary>
    <ul class="statement-list">${items.map((item) => {
      const subject = item.subject || "Aula";
      const date = dateLabel(item.date, fullDate);
      const schedule = date && (item.time ? date + " às " + item.time : date);
      const fee = item.status === "rescheduled" && item.chargeCents > 0 ? billingItemStatus(item) : "";
      const detail = [schedule, fee].filter(Boolean).join(" · ");
      const params = new URLSearchParams({ tab: "history", lessonId: item.id });
      return `<li>
        <div><strong>${e(subject)}</strong>${detail ? `<p class="muted">${e(detail)}</p>` : ""}</div>
        ${lessonIndex.has(item.id)
          ? `<a class="btn" href="#lessons?${e(params.toString())}" data-receive-lesson="${e(item.id)}" aria-label="${e("Ver aula de " + subject + (schedule ? " em " + schedule : ""))}">Ver aula</a>`
          : '<span class="muted billing-lesson-unavailable">Aula indisponível</span>'}
      </li>`;
    }).join("")}</ul>
  </details>`;
}

function bindLessonLinks(dialog, ctx) {
  for (const link of dialog.querySelectorAll("[data-receive-lesson]")) {
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const lessonId = link.dataset.receiveLesson;
      if (!ctx.state.lessons.some((lesson) => lesson.id === lessonId)) return;
      dialog.close();
      ctx.navigate("lessons", { tab: "history", lessonId });
    });
  }
}

export function bindBillingWrite(form, ctx, { action, data, message, dialogs, onChanged }) {
  const submit = form.querySelector("button[type=submit]");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    errors(form);
    submit.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      await ctx.write(action, data(new FormData(form)));
    } catch (error) {
      const stale = error.code === "OUTDATED";
      if (stale) onChanged();
      errors(form, stale ? "Os dados mudaram. Feche esta janela e abra a cobrança de novo para conferir o saldo." : error);
      form.querySelector("[data-error]").focus();
      submit.disabled = stale;
      return;
    } finally {
      form.removeAttribute("aria-busy");
    }
    dialogs.forEach((dialog) => dialog.close());
    ctx.toast(message);
    onChanged();
  });
}

function confirmUndo(dialog, ctx, onChanged, { title, description, action, id, message }) {
  const confirmation = ctx.dialog(title, `
    <form class="stack">
      <p>${e(description)}</p>
      <p class="form-error" role="alert" tabindex="-1" data-error hidden></p>
      <div class="actions">
        <button class="btn" type="button" data-keep>Voltar</button>
        <button class="btn danger" type="submit">${e(title)}</button>
      </div>
    </form>`);
  confirmation.querySelector("[data-keep]").onclick = () => confirmation.close();
  bindBillingWrite(confirmation.querySelector("form"), ctx, {
    action, data: () => ({ id }), message, dialogs: [confirmation, dialog], onChanged,
  });
}

export function paymentBatches(payments) {
  const batches = new Map();
  for (const payment of payments) {
    const id = payment.batchId || payment.id;
    if (!batches.has(id)) {
      batches.set(id, {
        id, date: payment.date, note: payment.note, lessonId: payment.lessonId,
        chargeId: payment.chargeId, amountCents: 0, lessons: 0, lessonIds: [],
      });
    }
    const entry = batches.get(id);
    entry.amountCents += payment.amountCents;
    if (!entry.lessonIds.includes(payment.lessonId)) {
      entry.lessonIds.push(payment.lessonId);
      entry.lessons += 1;
    }
  }
  return [...batches.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export function openReceiptDetails({ batch, student, charge }, ctx, onChanged) {
  const lessonIndex = new Map(ctx.state.lessons.map((lesson) => [lesson.id, lesson]));
  const chargedLessons = new Map((charge?.items ?? []).map((item) => [item.id, item]));
  const allocatedIds = batch.lessonIds?.length ? batch.lessonIds : [batch.lessonId];
  const allocatedLessons = allocatedIds.filter(Boolean)
    .map((id) => chargedLessons.get(id) ?? lessonIndex.get(id) ?? { id });
  const lessonDates = allocatedLessons.map((item) => item.date).filter(Boolean).sort();
  const firstDate = lessonDates[0];
  const lastDate = lessonDates.at(-1);
  const period = firstDate
    ? dateLabel(firstDate, fullDate) + (firstDate === lastDate ? "" : " a " + dateLabel(lastDate, fullDate))
    : "";
  const dialog = ctx.dialog("Pagamento de " + student, `
    <div class="stack">
      <div class="muted">
        <p>Recebido em <time datetime="${e(batch.date)}">${e(dateLabel(batch.date, fullDate))}</time> · ${lessonCount(batch.lessons)}</p>
        ${period ? `<p>${batch.lessons === 1 ? "Aula de" : "Aulas de"} ${e(period)}</p>` : ""}
        ${charge?.cancelledAt ? "<p>Envio da cobrança desfeito.</p>" : ""}
      </div>
      <p class="statement-total"><span>Valor recebido</span><strong>${e(brl(batch.amountCents))}</strong></p>
      ${lessonLinks("Aulas deste pagamento", allocatedLessons, lessonIndex)}
      ${batch.note ? `<p class="billing-receive-note">${e(batch.note)}</p>` : ""}
      <div class="actions">
        <button class="btn" type="button" data-payment-undo="${e(batch.id)}">Desfazer pagamento</button>
      </div>
    </div>`);
  bindLessonLinks(dialog, ctx);
  dialog.querySelector("[data-payment-undo]").onclick = () => confirmUndo(dialog, ctx, onChanged, {
    title: "Desfazer pagamento", action: "payment.undo", id: batch.id,
    description: "O registro de " + brl(batch.amountCents) + " será removido e o saldo das aulas será atualizado.",
    message: "Pagamento desfeito.",
  });
}

export function openChargeDetails(charge, ctx, onChanged) {
  const hasPayments = ctx.state.payments.some((payment) => payment.chargeId === charge.id);
  const dialog = ctx.dialog("Cobrança de " + charge.studentName, `
    <div class="stack">
      <dl class="statement-meta">
        <div><dt>Destinatário</dt><dd>${e(charge.payerName)}</dd></div>
        <div><dt>Enviada em</dt><dd>${e(dateLabel(charge.sentDate, fullDate))}</dd></div>
      </dl>
      <p class="statement-total"><span>Valor da cobrança</span><strong>${e(brl(charge.amountCents))}</strong></p>
      <details class="statement-detail">
        <summary>${lessonCount(charge.items.length)} na cobrança</summary>
        <ul class="statement-list">${charge.items.map((item) => `
          <li>
            <div><strong>${e(item.subject || "Aula")}</strong><p class="muted">${e(dateLabel(item.date, fullDate))}</p></div>
            <strong>${e(brl(item.balanceCents))}</strong>
          </li>`).join("")}</ul>
      </details>
      <p class="muted" data-pdf-status role="status">Preparando PDF…</p>
      <div class="actions billing-charge-pdf">
        <a class="btn primary" data-view-pdf target="_blank" rel="noopener noreferrer" hidden>Ver PDF</a>
        <a class="btn" data-download hidden>Baixar PDF</a>
        <button class="btn" type="button" data-share hidden>Compartilhar PDF</button>
      </div>
      ${hasPayments ? '<p class="notice">Desfaça os pagamentos desta cobrança antes de desfazer o envio.</p>' : ""}
      <div class="actions">
        ${hasPayments ? '<button class="btn" type="button" data-charge-payments>Ver pagamentos</button>'
          : '<button class="btn" type="button" data-charge-undo>Desfazer envio</button>'}
      </div>
    </div>`);
  dialog.querySelector("[data-charge-payments]")?.addEventListener("click", () => {
    dialog.close();
    ctx.navigate("receipts", { tab: "history", student: charge.studentId, charge: charge.id });
  });
  dialog.querySelector("[data-charge-undo]")?.addEventListener("click", () => confirmUndo(dialog, ctx, onChanged, {
    title: "Desfazer envio", action: "billingCharge.undo", id: charge.id,
    description: "A cobrança sai do Histórico. As aulas com saldo voltam para A cobrar.",
    message: "Envio da cobrança desfeito.",
  }));
  prepareBillingPdf(dialog, {
    payer: charge.payerName,
    issuedOn: charge.sentDate,
    items: charge.items.map((item) => ({ ...item, student: charge.studentName, studentId: charge.studentId })),
    pix: charge.pix,
    balanceCents: charge.amountCents,
  });
}


export function openChargePayment({ charge, items, balanceCents }, ctx, onChanged) {
  const openCount = items.filter((item) => item.balanceCents > 0).length;
  const lessonIndex = new Map(ctx.state.lessons.map((lesson) => [lesson.id, lesson]));
  const dialog = ctx.dialog("Registrar pagamento", `
    <form class="stack billing-receive-form">
      <div class="billing-receive-student">
        <p><strong>${e(items[0].student)}</strong></p>
        <p class="muted">Cobrado em ${e(dateLabel(charge.sentDate, fullDate))}</p>
      </div>
      <p class="billing-receive-summary" data-batch-summary>${lessonCount(openCount)} · <strong>${e(brl(balanceCents))}</strong> em aberto</p>
      ${lessonLinks("Aulas da cobrança", charge.items, lessonIndex)}
      <div class="field-grid">
        <label class="field">Valor pago (R$)
          <input name="amount" type="text" inputmode="decimal" value="${e(moneyInput(balanceCents))}" required>
        </label>
        <label class="field">Data do pagamento
          <input name="date" type="date" value="${e(ctx.today)}" max="${e(ctx.today)}" required>
        </label>
      </div>
      <details class="payment-history billing-receive-details">
        <summary>Adicionar observação</summary>
        <label class="field">Observação <input name="note" maxlength="300"></label>
      </details>
      <p class="form-error" role="alert" tabindex="-1" data-error hidden></p>
      <div class="actions"><button class="btn primary" type="submit">Confirmar pagamento</button></div>
    </form>`);
  bindLessonLinks(dialog, ctx);
  bindBillingWrite(dialog.querySelector("form"), ctx, {
    action: "billingCharge.pay",
    data: (form) => {
      const amountCents = valueCents(form.get("amount"));
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > balanceCents) {
        throw new Error("Informe um valor entre R$ 0,01 e " + brl(balanceCents) + ".");
      }
      return { id: charge.id, amountCents, date: form.get("date"), note: form.get("note") };
    },
    message: "Pagamento registrado.",
    dialogs: [dialog],
    onChanged,
  });
}
