const moneyFormat = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });
const page = { left: 17, right: 193, bottom: 270 };
const width = page.right - page.left;
const color = {
  ink: "#172C25",
  muted: "#475C53",
  green: "#164436",
  greenDark: "#103D31",
  gold: "#B38754",
  border: "#D9E2DA",
  paper: "#F3F6F3",
  stripe: "#F8FAF8",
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

export function createBillingPdf(JsPDF, { payer, issuedOn, items }) {
  const doc = new JsPDF({ unit: "mm", format: "a4", compress: true });
  const summary = billingReportSummary(items);
  const multipleStudents = summary.students.length > 1;
  const rows = [...items].sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  doc.setProperties({ title: "Relatório de aulas", author: "Mel Sanders", subject: "Aulas particulares" });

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
    doc.setFillColor(color.greenDark);
    doc.roundedRect(page.left, 15, 12, 12, 2, 2, "F");
    typography(12, color.white, "bold", "times");
    doc.text("MS", 23, 22.8, { align: "center" });

    typography(12, color.ink, "bold");
    doc.text("Mel Sanders", 33, 19.5);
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

  function activityBlock(y) {
    typography(9.7, color.muted);
    doc.text("Aulas realizadas", page.left, y + 4);
    doc.text("Tempo de aula", 104, y + 4);
    typography(20, color.green, "bold", "times");
    doc.text(String(summary.completedCount), page.left, y + 13);
    doc.text(timeLabel(summary.minutes), 104, y + 13);
    rule(y + 19);
    return y + 19;
  }

  function tableHeader(y) {
    doc.setFillColor(color.greenDark);
    doc.roundedRect(page.left, y, width, 8.6, 1.45, 1.45, "F");
    typography(9.3, color.white, "bold");
    doc.text("Aula", 21, y + 5.55);
    doc.text("Cobrado", columns.charge, y + 5.55, { align: "right" });
    doc.text("Recebido", columns.paid, y + 5.55, { align: "right" });
    doc.text("Em aberto", columns.balance, y + 5.55, { align: "right" });
    return y + 8.6;
  }

  function firstPage() {
    masthead();
    typography(32, color.ink, "bold", "times");
    doc.text("Relatório de aulas", page.left, 50);
    typography(10.5, color.muted);
    if (summary.periodStart) {
      const dates = summary.periodStart === summary.periodEnd
        ? "Aulas incluídas em " + pdfDate(summary.periodStart)
        : "Aulas incluídas de " + pdfDate(summary.periodStart) + " a " + pdfDate(summary.periodEnd);
      doc.text(dates, page.left, 57.5);
    }

    const contextEnd = contextBlock(63);
    const activityEnd = activityBlock(contextEnd + 5);
    typography(14, color.ink, "bold", "times");
    doc.text("Detalhamento das aulas", page.left, activityEnd + 10);
    typography(9.4, color.muted);
    const entryCount = summary.lessonCount + (summary.lessonCount === 1 ? " lançamento" : " lançamentos");
    doc.text(entryCount, page.right, activityEnd + 10, { align: "right" });
    return tableHeader(activityEnd + 13);
  }

  function continuation() {
    doc.addPage();
    masthead();
    typography(22, color.ink, "bold", "times");
    doc.text("Relatório de aulas", page.left, 46.5);
    typography(9.6, color.muted);
    doc.text("Detalhamento das aulas", page.left, 53);
    return tableHeader(57);
  }

  function rowLayout(item) {
    typography(10.75, color.ink, "bold");
    const subject = doc.splitTextToSize(cleanLabel(item.subject) || "Matéria sem registro", 80);
    typography(9.25, color.muted);
    const parts = [pdfDate(item.date) + (item.time ? " às " + item.time : ""), statusLabels[item.status]];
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

    typography(10.1, color.ink);
    doc.text(money(item.chargeCents), columns.charge, top, { align: "right" });
    doc.text(money(item.paidCents), columns.paid, top, { align: "right" });
    typography(10.1, color.greenDark, "bold");
    doc.text(money(item.balanceCents), columns.balance, top, { align: "right" });

    rule(y + row.height);
  }

  function totalAmount(amount, x, y, maxWidth, tone) {
    const label = money(amount);
    typography(16.5, tone, "bold", "times");
    const measured = doc.getTextWidth(label);
    if (measured > maxWidth) doc.setFontSize(16.5 * maxWidth / measured);
    doc.text(label, x, y);
  }

  function financialSummary(y) {
    typography(14, color.ink, "bold", "times");
    doc.text("Resumo financeiro", page.left, y + 10);
    const panelY = y + 14;
    doc.setFillColor(color.paper);
    doc.roundedRect(page.left, panelY, width, 24, 1.8, 1.8, "F");
    doc.setFillColor(color.greenDark);
    doc.roundedRect(130, panelY, 63, 24, 1.8, 1.8, "F");
    doc.setDrawColor(color.border);
    doc.setLineWidth(.22);
    doc.line(72, panelY + 5, 72, panelY + 19);

    typography(9.2, color.muted);
    doc.text("Total cobrado", 23, panelY + 7.4);
    doc.text("Total recebido", 78, panelY + 7.4);
    typography(9.2, color.white);
    doc.text("Saldo em aberto", 136, panelY + 7.4);
    totalAmount(summary.chargeCents, 23, panelY + 17.2, 44, color.ink);
    totalAmount(summary.paidCents, 78, panelY + 17.2, 46, color.ink);
    totalAmount(summary.balanceCents, 136, panelY + 17.2, 52, color.white);
  }

  let cursor = firstPage();
  for (const [index, item] of rows.entries()) {
    const row = rowLayout(item);
    const reserve = index === rows.length - 1 ? 39 : 0;
    if (cursor + row.height + reserve > page.bottom) cursor = continuation();
    drawRow(item, row, cursor, index);
    cursor += row.height;
  }
  if (!rows.length) {
    typography(10, color.muted);
    doc.text("Nenhuma aula selecionada.", 21, cursor + 8);
    cursor += 12;
  }
  financialSummary(cursor);

  const pageCount = doc.getNumberOfPages();
  for (let index = 1; index <= pageCount; index += 1) {
    doc.setPage(index);
    rule(278);
    typography(8.4, color.muted);
    doc.text("Mel Sanders  ·  Aulas particulares", page.left, 283.6);
    doc.text("Página " + index + " de " + pageCount, page.right, 283.6, { align: "right" });
  }
  return doc;
}
