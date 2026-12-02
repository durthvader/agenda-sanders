import { buildPixPayload } from "./pix.js";
import { createPixQr } from "./pix-qr.js";

const moneyFormat = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });
const page = { left: 17, right: 193, bottom: 270 };
const width = page.right - page.left;
const color = {
  ink: "#2F2439",
  muted: "#62596C",
  accent: "#6B537F",
  accentDark: "#514062",
  gold: "#B38754",
  border: "#E2D9EA",
  paper: "#F3EDF8",
  stripe: "#FAF7FC",
  white: "#FFFFFF",
};
const statusLabels = {
  completed: "Realizada",
  cancelled: "Cancelada",
  "no-show": "Falta",
  rescheduled: "Remarcada",
};
const columns = { charge: 132, paid: 161, balance: 190 };

let libraryPromise;

export function billingItemStatus(item) {
  if (item.status === "rescheduled" && item.chargeCents > 0) return "Taxa de remarcação";
  return statusLabels[item.status];
}

export function loadBillingPdf() {
  if (globalThis.jspdf?.jsPDF) return Promise.resolve(globalThis.jspdf.jsPDF);

  if (!libraryPromise) {
    libraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("../vendor/jspdf.umd.min.js", import.meta.url).href;
      script.onload = () => {
        const jsPDF = globalThis.jspdf?.jsPDF;
        if (jsPDF) resolve(jsPDF);
        else reject(new Error("O gerador de PDF não abriu. Tente novamente."));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("O gerador de PDF não carregou. Tente novamente."));
      };
      document.head.append(script);
    }).catch((error) => {
      libraryPromise = undefined;
      throw error;
    });
  }

  return libraryPromise;
}

export async function prepareBillingPdf(dialog, { payer, issuedOn, items, pix, balanceCents, shareText }) {
  const status = dialog.querySelector("[data-pdf-status]");
  try {
    const code = buildPixPayload(pix, balanceCents);
    const [JsPDF, qr] = await Promise.all([
      loadBillingPdf(), code ? createPixQr(code).catch(() => null) : null,
    ]);
    if (!dialog.open) return false;
    const pdf = createBillingPdf(JsPDF, { payer, issuedOn, items, pix: pix && { ...pix, qr } });
    const filename = "agenda-sanders-relatorio-de-aulas-" + issuedOn + ".pdf";
    const file = new File([pdf.output("blob")], filename, { type: "application/pdf" });
    const url = URL.createObjectURL(file);
    dialog.addEventListener("close", () => URL.revokeObjectURL(url), { once: true });
    dialog.querySelector("[data-download]").download = filename;
    for (const link of dialog.querySelectorAll("[data-download], [data-view-pdf]")) {
      link.href = url;
      link.hidden = false;
    }

    const share = dialog.querySelector("[data-share]");
    const sharing = { files: [file], title: "Relatório de aulas", ...(shareText ? { text: shareText } : {}) };
    if (typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
      share.hidden = false;
      const hint = dialog.querySelector("[data-share-hint]");
      if (hint) hint.hidden = false;
      share.addEventListener("click", async () => {
        try {
          await navigator.share(sharing);
        } catch (error) {
          if (error.name !== "AbortError") status.textContent = "Baixe o PDF para compartilhá-lo.";
        }
      });
    }
    status.textContent = "";
    return true;
  } catch (error) {
    status.textContent = error.message;
    return false;
  }
}

function cleanLabel(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function money(cents) {
  return moneyFormat.format(cents / 100).replace(/[\u00a0\u202f]/g, " ");
}

function pdfDate(date) {
  return dateFormat.format(new Date(date + "T12:00:00Z"));
}

function timeLabel(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? hours + " h" + (rest ? " " + rest + " min" : "") : rest + " min";
}

function performedMinutes(item) {
  const minutes = item.actualDuration ?? item.duration;
  return item.status === "completed" && Number.isInteger(minutes) && minutes > 0 ? minutes : 0;
}

function drawPixQr(doc, qr, x, y, width) {
  const quietZone = 4;
  const unit = width / (qr.size + 2 * quietZone);
  doc.setFillColor(255);
  doc.rect(x, y, width, width, "F");
  doc.setFillColor(0);
  // Draw each dark run as one rectangle and keep a four-module white margin.
  for (let row = 0; row < qr.size; row += 1) {
    let start = 0;
    for (let col = 0; col <= qr.size; col += 1) {
      if (col < qr.size && qr.isDark(row, col)) continue;
      if (col > start) doc.rect(x + (start + quietZone) * unit, y + (row + quietZone) * unit, (col - start) * unit, unit, "F");
      start = col + 1;
    }
  }
}

export function billingReportSummary(items) {
  const students = new Map();
  let periodStart;
  let periodEnd;
  let completedCount = 0;
  let minutes = 0;
  let chargeCents = 0;
  let paidCents = 0;
  let balanceCents = 0;

  for (const item of items) {
    const student = cleanLabel(item.student);
    students.set(item.studentId ?? student, student);
    if (!periodStart || item.date < periodStart) periodStart = item.date;
    if (!periodEnd || item.date > periodEnd) periodEnd = item.date;
    if (item.status === "completed") completedCount += 1;
    minutes += performedMinutes(item);
    chargeCents += item.chargeCents;
    paidCents += item.paidCents;
    balanceCents += item.balanceCents;
  }

  return { periodStart, periodEnd, students: [...students.values()], lessonCount: items.length,
    completedCount, minutes, chargeCents, paidCents, balanceCents };
}

export function createBillingPdf(JsPDF, { payer, issuedOn, items, pix }) {
  const doc = new JsPDF({ unit: "mm", format: "a4", compress: true });
  const summary = billingReportSummary(items);
  const multipleStudents = summary.students.length > 1;
  const hasPayments = summary.paidCents > 0;
  const rows = [...items].sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  doc.setProperties({ title: "Relatório de aulas", author: "Melissa Sanders", subject: "Aulas particulares" });

  function typography(size, tone = color.ink, weight = "normal", family = "helvetica") {
    doc.setFont(family, weight);
    doc.setFontSize(size);
    doc.setTextColor(tone);
  }

  function rule(y) {
    doc.setDrawColor(color.border);
    doc.setLineWidth(.22);
    doc.line(page.left, y, page.right, y);
  }

  function masthead() {
    doc.setFillColor(color.accentDark);
    doc.roundedRect(page.left, 15, 12, 12, 2, 2, "F");
    typography(12, color.white, "bold", "times");
    doc.text("MS", 23, 22.8, { align: "center" });

    typography(12, color.ink, "bold");
    doc.text("Melissa Sanders", 33, 19.5);
    typography(9.3, color.muted);
    doc.text("Aulas particulares", 33, 25);
    doc.text("Emissão", page.right, 19.5, { align: "right" });
    typography(10.2, color.ink, "bold");
    doc.text(pdfDate(issuedOn), page.right, 25, { align: "right" });
    rule(33);
    doc.setDrawColor(color.gold);
    doc.setLineWidth(.65);
    doc.line(page.left, 33, page.left + 15, 33);
  }

  function contextBlock(y) {
    const leftX = 22;
    const rightX = 109;
    const student = multipleStudents ? String(summary.students.length) : summary.students[0] || "Sem aluno";
    typography(11, color.ink, "bold");
    const payerLines = doc.splitTextToSize(cleanLabel(payer), 77);
    const studentLines = doc.splitTextToSize(student, 79);
    const height = 12 + Math.max(payerLines.length, studentLines.length) * 4.8;
    doc.setFillColor(color.paper);
    doc.roundedRect(page.left, y, width, height, 1.8, 1.8, "F");
    doc.setDrawColor(color.border);
    doc.setLineWidth(.22);
    doc.line(104, y + 4, 104, y + height - 4);
    typography(9.2, color.muted);
    doc.text("Responsável financeiro", leftX, y + 6.1);
    doc.text(multipleStudents ? "Alunos incluídos" : "Aluno", rightX, y + 6.1);
    typography(11, color.ink, "bold");
    doc.text(payerLines, leftX, y + 11.4, { lineHeightFactor: 1.2 });
    doc.text(studentLines, rightX, y + 11.4, { lineHeightFactor: 1.2 });
    return y + height;
  }

  function paymentSummary(y) {
    const height = hasPayments ? 27 : 22;
    doc.setFillColor(color.paper);
    doc.setDrawColor(color.border);
    doc.setLineWidth(.22);
    doc.roundedRect(page.left, y, width, height, 2, 2, "FD");

    if (!hasPayments) {
      typography(11, color.accent, "bold");
      doc.text("Valor a pagar", 23, y + 12.8);
      typography(23, color.accentDark, "bold");
      doc.text(money(summary.balanceCents), 187, y + 14.4, { align: "right" });
      return y + height;
    }

    doc.line(102, y + 5, 102, y + 22);

    const settled = summary.chargeCents > 0 && summary.balanceCents === 0;
    typography(10, color.accent, "bold");
    doc.text(settled ? "Situação do pagamento" : "Valor a pagar", 23, y + 9);
    const amount = settled ? "Tudo pago" : money(summary.balanceCents);
    typography(23, color.accentDark, "bold");
    const measured = doc.getTextWidth(amount);
    if (measured > 72) doc.setFontSize(23 * 72 / measured);
    doc.text(amount, 23, y + 20);

    typography(10, color.muted);
    doc.text("Valor cobrado", 110, y + 10.8);
    doc.text("Já pago", 110, y + 18.8);
    typography(10.5, color.ink, "bold");
    doc.text(money(summary.chargeCents), 187, y + 10.8, { align: "right" });
    doc.text(money(summary.paidCents), 187, y + 18.8, { align: "right" });

    return y + height;
  }

  function pixPayment(y) {
    const qrSize = 38;
    const textWidth = pix.qr ? width - qrSize - 12 : width - 4;
    typography(14, color.accentDark, "bold", "times");
    doc.text("Pague com Pix", page.left, y + 5);
    let line = y + 11;
    if (pix.qr) {
      typography(9.5, color.muted);
      doc.text("Escaneie o QR Code no app do banco.", page.left, line);
      line += 7;
      drawPixQr(doc, pix.qr, page.right - qrSize, y, qrSize);
    }
    typography(9.5, color.muted);
    doc.text("Chave Pix", page.left, line);
    typography(11, color.ink, "bold");
    const key = doc.splitTextToSize(pix.key, textWidth);
    doc.text(key, page.left, line + 5.1, { lineHeightFactor: 1.16 });
    line += 5 + key.length * 4.6;
    typography(9.5, color.muted);
    const receiver = doc.splitTextToSize("Recebedor · " + pix.name, textWidth);
    doc.text(receiver, page.left, line, { lineHeightFactor: 1.2 });
    return Math.max(pix.qr ? y + qrSize : y, line + (receiver.length - 1) * 4.1 + 2);
  }

  function tableHeader(y) {
    doc.setFillColor(color.paper);
    doc.roundedRect(page.left, y, width, 8.6, 1.45, 1.45, "F");
    typography(9.3, color.accentDark, "bold");
    doc.text("Aula", 21, y + 5.55);
    if (hasPayments) {
      doc.text("Valor", columns.charge, y + 5.55, { align: "right" });
      doc.text("Já pago", columns.paid, y + 5.55, { align: "right" });
    }
    doc.text("A pagar", columns.balance, y + 5.55, { align: "right" });
    return y + 8.6;
  }

  function firstPage() {
    masthead();
    typography(32, color.ink, "bold", "times");
    doc.text("Relatório de aulas", page.left, 50);
    typography(10.5, color.muted);
    if (summary.periodStart) {
      const dates = summary.periodStart === summary.periodEnd
        ? "Aulas de " + pdfDate(summary.periodStart)
        : "Aulas de " + pdfDate(summary.periodStart) + " a " + pdfDate(summary.periodEnd);
      doc.text(dates, page.left, 57.5);
    }

    const contextEnd = contextBlock(63);
    const amountEnd = paymentSummary(contextEnd + 5);
    const paymentEnd = summary.balanceCents > 0 && pix?.key ? pixPayment(amountEnd + 6) : amountEnd;
    typography(14, color.ink, "bold", "times");
    doc.text("Aulas e valores", page.left, paymentEnd + 10);
    typography(9.4, color.muted);
    const activity = summary.completedCount
      ? summary.completedCount + (summary.completedCount === 1 ? " aula realizada" : " aulas realizadas") +
        "  ·  " + timeLabel(summary.minutes)
      : "Nenhuma aula realizada";
    doc.text(activity, page.right, paymentEnd + 10, { align: "right" });
    return tableHeader(paymentEnd + 13);
  }

  function continuation() {
    doc.addPage();
    masthead();
    typography(22, color.ink, "bold", "times");
    doc.text("Relatório de aulas", page.left, 46.5);
    typography(9.6, color.muted);
    doc.text("Aulas e valores", page.left, 53);
    return tableHeader(57);
  }

  function rowLayout(item) {
    typography(10.75, color.ink, "bold");
    const subject = doc.splitTextToSize(cleanLabel(item.subject) || "Matéria sem registro", 80);
    typography(9.25, color.muted);
    const parts = [pdfDate(item.date) + (item.time ? " às " + item.time : ""), billingItemStatus(item)];
    const minutes = performedMinutes(item);
    if (minutes) parts.push(timeLabel(minutes));
    const detail = doc.splitTextToSize(parts.filter(Boolean).join("  ·  "), 80);
    const student = multipleStudents ? doc.splitTextToSize(cleanLabel(item.student), 80) : [];
    const height = 6.2 + subject.length * 4.6 + (detail.length + student.length) * 4.1;
    return { subject, detail, student, height };
  }

  function drawRow(item, row, y, index) {
    if (index % 2 === 1) {
      doc.setFillColor(color.stripe);
      doc.rect(page.left, y, width, row.height, "F");
    }

    const top = y + 5.8;
    typography(10.75, color.ink, "bold");
    doc.text(row.subject, 21, top, { lineHeightFactor: 1.21 });
    typography(9.25, color.muted);
    const detailY = top + row.subject.length * 4.6;
    doc.text(row.detail, 21, detailY, { lineHeightFactor: 1.25 });
    if (row.student.length) doc.text(row.student, 21, detailY + row.detail.length * 4.1, { lineHeightFactor: 1.25 });

    if (hasPayments) {
      typography(10.1, color.ink);
      doc.text(money(item.chargeCents), columns.charge, top, { align: "right" });
      doc.text(money(item.paidCents), columns.paid, top, { align: "right" });
    }
    typography(10.1, color.accentDark, "bold");
    doc.text(money(item.balanceCents), columns.balance, top, { align: "right" });

    rule(y + row.height);
  }

  let cursor = firstPage();
  for (const [index, item] of rows.entries()) {
    const row = rowLayout(item);
    if (cursor + row.height > page.bottom) cursor = continuation();
    drawRow(item, row, cursor, index);
    cursor += row.height;
  }
  if (!rows.length) {
    typography(10, color.muted);
    doc.text("Nenhuma aula selecionada.", 21, cursor + 8);
  }

  const pageCount = doc.getNumberOfPages();
  for (let index = 1; index <= pageCount; index += 1) {
    doc.setPage(index);
    rule(278);
    typography(8.4, color.muted);
    doc.text("Melissa Sanders  ·  Aulas particulares", page.left, 283.6);
    doc.text("Página " + index + " de " + pageCount, page.right, 283.6, { align: "right" });
  }
  return doc;
}
