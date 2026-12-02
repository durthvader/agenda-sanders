const moneyFormat = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });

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

function money(cents) {
  return moneyFormat.format(cents / 100).replace(/[\u00a0\u202f]/g, " ");
}

function pdfDate(date) {
  return dateFormat.format(new Date(date + "T12:00:00Z"));
}

function cleanLabel(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function createBillingPdf(JsPDF, { payer, issuedOn, items }) {
  const doc = new JsPDF({ unit: "mm", format: "a4", compress: true });
  const page = { left: 15, right: 195, top: 19, bottom: 271 };
  const price = { charge: 134, paid: 163, open: 193 };
  const colors = { ink: "#172c28", muted: "#506660", accent: "#17634e", rule: "#dce8e2" };
  const openTotal = items.reduce((sum, item) => sum + item.balanceCents, 0);

  doc.setProperties({ title: "Resumo de cobrança", author: "Agenda Sanders" });

  function header() {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(colors.accent);
    doc.text("AGENDA SANDERS", page.left, page.top);

    doc.setFontSize(23);
    doc.setTextColor(colors.ink);
    doc.text("Resumo de cobrança", page.left, page.top + 11);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(colors.muted);
    const payerLines = doc.splitTextToSize("Para " + cleanLabel(payer), 180);
    doc.text(payerLines, page.left, page.top + 19, { lineHeightFactor: 1.25 });
    const dateY = page.top + 20 + 4.5 * payerLines.length;
    doc.text("Emitido em " + pdfDate(issuedOn), page.left, dateY);

    const tableY = dateY + 11;
    doc.setFillColor("#edf5f1");
    doc.roundedRect(page.left, tableY - 5, 180, 8, 1.5, 1.5, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(colors.ink);
    doc.text("Aula", page.left + 2, tableY);
    doc.text("Cobrado", price.charge, tableY, { align: "right" });
    doc.text("Recebido", price.paid, tableY, { align: "right" });
    doc.text("Em aberto", price.open, tableY, { align: "right" });
    return tableY + 10;
  }

  let rowY = header();

  for (const [index, item] of items.entries()) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const subject = cleanLabel(item.subject);
    const schedule = pdfDate(item.date) + (item.time ? " " + item.time : "");
    const title = schedule + (subject ? "  |  " + subject : "");
    const statuses = { cancelled: "Cancelada", "no-show": "Falta", rescheduled: "Remarcada" };
    const label = statuses[item.status];
    const titleLines = doc.splitTextToSize(title, 84);
    const student = cleanLabel(item.student) + (label ? "  |  " + label : "");
    const studentLines = doc.splitTextToSize(student, 84);
    const rowHeight = 5 + 4 * (titleLines.length + studentLines.length);

    const summaryHeight = index === items.length - 1 ? 17 : 0;
    if (rowY + rowHeight + summaryHeight > page.bottom) {
      doc.addPage();
      rowY = header();
    }

    doc.setFont("helvetica", "bold");
    doc.setTextColor(colors.ink);
    doc.text(titleLines, page.left + 2, rowY, { lineHeightFactor: 1.25 });
    doc.text(money(item.balanceCents), price.open, rowY, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setTextColor(colors.muted);
    doc.text(studentLines, page.left + 2, rowY + 4 * titleLines.length, { lineHeightFactor: 1.25 });
    doc.text(money(item.chargeCents), price.charge, rowY, { align: "right" });
    doc.text(money(item.paidCents), price.paid, rowY, { align: "right" });

    doc.setDrawColor(colors.rule);
    doc.line(page.left, rowY + rowHeight - 5, page.right, rowY + rowHeight - 5);
    rowY += rowHeight;
  }

  if (rowY + 17 > page.bottom) {
    doc.addPage();
    rowY = header();
  }

  doc.setFillColor("#e0f0e8");
  doc.roundedRect(page.left, rowY - 2, 180, 13, 2, 2, "F");
  doc.setTextColor(colors.accent);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text("Total em aberto", page.left + 4, rowY + 6);
  doc.text(money(openTotal), price.open, rowY + 6, { align: "right" });

  const pages = doc.getNumberOfPages();
  for (let index = 1; index <= pages; index += 1) {
    doc.setPage(index);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(colors.muted);
    doc.text(index + " / " + pages, page.right, 284, { align: "right" });
  }

  return doc;
}
