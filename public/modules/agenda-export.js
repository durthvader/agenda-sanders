import { agendaWorkbook } from "./agenda-export-data.js";
import { localDateTime } from "./ui.js";

let libraryPromise;

function loadWorkbook() {
  if (typeof globalThis.writeXlsxFile === "function") return Promise.resolve(globalThis.writeXlsxFile);
  if (!libraryPromise) {
    libraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("../vendor/write-excel-file.min.js", import.meta.url).href;
      script.onload = () => {
        if (typeof globalThis.writeXlsxFile === "function") resolve(globalThis.writeXlsxFile);
        else reject(new Error("Tente baixar o Excel de novo em instantes."));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("Tente baixar o Excel de novo em instantes."));
      };
      document.head.append(script);
    }).catch((error) => {
      libraryPromise = undefined;
      throw error;
    });
  }
  return libraryPromise;
}

export async function downloadAgendaExcel() {
  const response = await fetch("/api/export");
  if (response.status === 401) throw new Error("Entre na agenda novamente para baixar o Excel.");
  if (!response.ok) throw new Error("Tente baixar o Excel de novo em instantes.");
  const { state, exportedAt } = await response.json();
  const writeWorkbook = await loadWorkbook();
  const sheets = agendaWorkbook(state).map(({ name, columns, rows }) => ({
    sheet: name,
    columns: columns.map(({ width }) => ({ width })),
    stickyRowsCount: 1,
    showGridLines: false,
    data: [
      columns.map(({ label }) => ({
        value: label, fontWeight: "bold", backgroundColor: "#114835", textColor: "#FFFFFF",
      })),
      ...rows.map(row => row.map((value, index) => {
        if (typeof value === "string") return { value, type: String, format: "@" };
        if (typeof value !== "number") return value;
        const { date, currency } = columns[index];
        if (date) return { value, format: "dd/mm/yyyy" };
        if (currency) return { value, format: '"R$" #,##0.00' };
        return value;
      })),
    ],
  }));
  const file = await writeWorkbook(sheets, { fontFamily: "Arial", fontSize: 11 }).toBlob();
  const date = localDateTime(state.settings.timezone, new Date(exportedAt)).date;
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "agenda-sanders-" + date + ".xlsx";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
