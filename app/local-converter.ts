import {
  buildMarkdownFromPdfPages,
  DEFAULT_CONVERSION_OPTIONS,
  formatYamlFrontmatter,
  isSafeLinkUrl,
  PdfExtractionError,
  type ConversionOptions,
  type PdfDocumentMetadata,
  type PdfErrorCode,
  type PdfPageData,
} from "./lib/pdf-layout";
import type { PdfWorkerRequest, PdfWorkerResponse } from "./workers/pdf.worker";

export {
  buildMarkdownFromPdfPages,
  DEFAULT_CONVERSION_OPTIONS,
  PdfExtractionError,
  type ConversionOptions,
  type PdfDocumentMetadata,
  type PdfErrorCode,
  type PdfPageData,
};

export const LOCAL_FORMATS = new Set(["pdf", "docx", "xlsx", "csv", "epub"]);

export interface ConversionProgress {
  progress: number;
  pageNumber?: number;
  totalPages?: number;
}

export interface ConversionResult {
  markdown: string;
  blob: Blob;
  pageCount?: number;
  metadata?: PdfDocumentMetadata;
  cachedPages?: PdfPageData[];
}

export interface ConvertFileParams {
  file: File;
  options?: ConversionOptions;
  onProgress?: (update: ConversionProgress) => void;
}

const clean = (value: string) =>
  value
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const escapeCell = (value: unknown) =>
  String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, "<br>")
    .trim();

function tableToMarkdown(rows: unknown[][], preserveTables = true): string {
  if (!rows.length) return "";
  if (!preserveTables) {
    return rows
      .map((row) => row.map((cell) => String(cell ?? "").trim()).filter(Boolean).join(" — "))
      .filter(Boolean)
      .join("\n\n");
  }
  const width = Math.max(...rows.map((row) => row.length), 1);
  const normalized = rows.map((row) =>
    Array.from({ length: width }, (_, index) => escapeCell(row[index])),
  );
  const header = normalized[0];
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...normalized.slice(1).map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

function htmlTableToMarkdown(table: HTMLTableElement, preserveTables: boolean): string {
  const rows: string[][] = [];
  table.querySelectorAll("tr").forEach((tr) => {
    const cells: string[] = [];
    tr.querySelectorAll("th, td").forEach((cell) => {
      cells.push((cell.textContent ?? "").replace(/\s+/g, " ").trim());
    });
    if (cells.some(Boolean)) rows.push(cells);
  });
  return rows.length ? `\n\n${tableToMarkdown(rows, preserveTables)}\n\n` : "";
}

function htmlToMarkdown(html: string, preserveTables = true): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,noscript,iframe,object,embed").forEach((node) => node.remove());

  doc.querySelectorAll("table").forEach((table) => {
    table.replaceWith(htmlTableToMarkdown(table, preserveTables));
  });

  doc.querySelectorAll("a").forEach((node) => {
    const text = (node.textContent ?? "").trim();
    const href = (node.getAttribute("href") ?? "").trim();
    if (text && href && isSafeLinkUrl(href)) {
      node.replaceWith(`[${text}](${href})`);
    } else {
      node.replaceWith(text);
    }
  });

  doc.querySelectorAll("strong,b").forEach((node) => {
    const text = (node.textContent ?? "").trim();
    node.replaceWith(text ? `**${text}**` : "");
  });

  doc.querySelectorAll("em,i").forEach((node) => {
    const text = (node.textContent ?? "").trim();
    node.replaceWith(text ? `*${text}*` : "");
  });

  doc.querySelectorAll("code").forEach((node) => {
    const text = node.textContent ?? "";
    if (!node.closest("pre")) {
      node.replaceWith(text ? `\`${text}\`` : "");
    }
  });

  doc.querySelectorAll("pre").forEach((node) => {
    const text = (node.textContent ?? "").trim();
    node.replaceWith(text ? `\n\n\`\`\`\n${text}\n\`\`\`\n\n` : "");
  });

  doc.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach((node) => {
    const level = Number(node.tagName.slice(1));
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    node.replaceWith(text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "");
  });

  doc.querySelectorAll("ol").forEach((list) => {
    let idx = 1;
    list.querySelectorAll(":scope > li").forEach((li) => {
      const text = (li.textContent ?? "").replace(/\s+/g, " ").trim();
      li.replaceWith(text ? `${idx++}. ${text}\n` : "");
    });
    list.append("\n");
  });

  doc.querySelectorAll("ul").forEach((list) => {
    list.querySelectorAll(":scope > li").forEach((li) => {
      const text = (li.textContent ?? "").replace(/\s+/g, " ").trim();
      li.replaceWith(text ? `- ${text}\n` : "");
    });
    list.append("\n");
  });

  doc.querySelectorAll("blockquote").forEach((node) => {
    const text = (node.textContent ?? "").trim();
    const quoted = text
      .split(/\r?\n/)
      .map((line) => `> ${line.trim()}`)
      .join("\n");
    node.replaceWith(text ? `\n\n${quoted}\n\n` : "");
  });

  doc.querySelectorAll("p").forEach((node) => node.append("\n\n"));
  doc.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  return clean(doc.body.textContent ?? "");
}

function detectCsvDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? "";
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  let quoted = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === ",") commas++;
      else if (ch === ";") semicolons++;
      else if (ch === "\t") tabs++;
    }
  }
  if (tabs > commas && tabs > semicolons) return "\t";
  if (semicolons > commas) return ";";
  return ",";
}

export function parseCsv(text: string): string[][] {
  const delimiter = detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((cell) => cell.length)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.length)) rows.push(row);
  return rows;
}

// Reusable dedicated Web Worker instance for PDF parsing
let sharedPdfWorker: Worker | null = null;
let workerJobCounter = 0;

function getPdfWorker(): Worker {
  if (!sharedPdfWorker) {
    sharedPdfWorker = new Worker(new URL("./workers/pdf.worker.ts", import.meta.url));
  }
  return sharedPdfWorker;
}

export function terminatePdfWorker(): void {
  if (sharedPdfWorker) {
    sharedPdfWorker.terminate();
    sharedPdfWorker = null;
  }
}

async function pdfToMarkdownInWorker(
  file: File,
  options: ConversionOptions,
  onProgress?: (update: ConversionProgress) => void,
): Promise<ConversionResult> {
  const buffer = await file.arrayBuffer();
  onProgress?.({ progress: 5 });

  return new Promise<ConversionResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = getPdfWorker();
    } catch (error) {
      reject(
        new PdfExtractionError(
          "PARSE_ERROR",
          error instanceof Error ? error.message : "Não foi possível iniciar o Web Worker de PDF.",
        ),
      );
      return;
    }

    const jobId = `pdf-${++workerJobCounter}-${Date.now()}`;

    const cleanupListeners = () => {
      worker.removeEventListener("message", handleMessage);
      worker.removeEventListener("error", handleError);
    };

    const handleMessage = (event: MessageEvent<PdfWorkerResponse>) => {
      const data = event.data;
      if (!data || data.id !== jobId) return;

      if (data.type === "progress") {
        onProgress?.({
          progress: data.progress,
          pageNumber: data.pageNumber,
          totalPages: data.totalPages,
        });
        return;
      }

      cleanupListeners();

      if (data.type === "error") {
        reject(new PdfExtractionError(data.code, data.message, data.pageCount));
        return;
      }

      const finalMarkdown = `${clean(data.markdown)}\n`;
      const blob = new Blob([finalMarkdown], { type: "text/markdown;charset=utf-8" });
      onProgress?.({ progress: 100, pageNumber: data.pageCount, totalPages: data.pageCount });
      resolve({
        markdown: finalMarkdown,
        blob,
        pageCount: data.pageCount,
        metadata: data.metadata,
        cachedPages: data.cachedPages,
      });
    };

    const handleError = (event: ErrorEvent) => {
      cleanupListeners();
      terminatePdfWorker();
      reject(
        new PdfExtractionError(
          "PARSE_ERROR",
          event.message || "Erro inesperado ao processar PDF em segundo plano.",
        ),
      );
    };

    worker.addEventListener("message", handleMessage);
    worker.addEventListener("error", handleError);

    const request: PdfWorkerRequest = {
      id: jobId,
      buffer,
      fileName: file.name,
      options,
    };

    // Transfer ArrayBuffer ownership to the Web Worker (zero-copy memory transfer)
    worker.postMessage(request, [buffer]);
  });
}

async function workbookToMarkdown(
  file: File,
  options: ConversionOptions,
  onProgress?: (update: ConversionProgress) => void,
): Promise<ConversionResult> {
  const { default: JSZip } = await import("jszip");
  onProgress?.({ progress: 20 });
  const zip = await JSZip.loadAsync(await file.arrayBuffer());

  const sharedFile = zip.file("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sharedFile) {
    const doc = new DOMParser().parseFromString(await sharedFile.async("text"), "application/xml");
    doc.querySelectorAll("si").forEach((node) =>
      shared.push(
        Array.from(node.querySelectorAll("t"))
          .map((value) => value.textContent ?? "")
          .join(""),
      ),
    );
  }

  const sheetNames: string[] = [];
  const workbookFile = zip.file("xl/workbook.xml");
  if (workbookFile) {
    const wbDoc = new DOMParser().parseFromString(await workbookFile.async("text"), "application/xml");
    wbDoc.querySelectorAll("sheet").forEach((sheet) => {
      const name = sheet.getAttribute("name");
      if (name) sheetNames.push(name);
    });
  }

  const sections: string[] = [];
  const sheets = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  for (const [index, name] of sheets.entries()) {
    const doc = new DOMParser().parseFromString(await zip.files[name].async("text"), "application/xml");
    const rows: unknown[][] = [];
    doc.querySelectorAll("sheetData row").forEach((row) => {
      const values: string[] = [];
      row.querySelectorAll("c").forEach((cell) => {
        const reference = cell.getAttribute("r") ?? "A1";
        const column =
          reference
            .replace(/\d/g, "")
            .split("")
            .reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0) - 1;
        const raw = cell.querySelector("v")?.textContent ?? cell.querySelector("is t")?.textContent ?? "";
        values[column] = cell.getAttribute("t") === "s" ? (shared[Number(raw)] ?? raw) : raw;
      });
      if (values.some((v) => v && v.trim().length > 0)) {
        rows.push(values);
      }
    });

    if (rows.length) {
      const title = sheetNames[index] || `Planilha ${index + 1}`;
      sections.push(`## ${title}\n\n${tableToMarkdown(rows, options.preserveTables)}`);
    }

    onProgress?.({
      progress: Math.min(90, 25 + Math.round(((index + 1) / Math.max(1, sheets.length)) * 65)),
      pageNumber: index + 1,
      totalPages: sheets.length,
    });
  }

  const separator = options.pageSeparators ? "\n\n---\n\n" : "\n\n";
  const body = sections.join(separator);
  const metadata: PdfDocumentMetadata = {
    title: file.name.replace(/\.[^.]+$/, ""),
    pageCount: sheets.length,
    fileName: file.name,
  };
  const markdown = `${clean(
    options.includeFrontmatter ? `${formatYamlFrontmatter(metadata)}\n\n${body}` : body,
  )}\n`;

  onProgress?.({ progress: 100, pageNumber: sheets.length, totalPages: sheets.length });
  return {
    markdown,
    blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
    pageCount: sheets.length,
    metadata,
  };
}

async function epubToMarkdown(
  file: File,
  options: ConversionOptions,
  onProgress?: (update: ConversionProgress) => void,
): Promise<ConversionResult> {
  const { default: JSZip } = await import("jszip");
  onProgress?.({ progress: 15 });
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const names = Object.keys(zip.files)
    .filter((name) => /\.(xhtml|html|htm)$/i.test(name) && !zip.files[name].dir)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const sections: string[] = [];
  for (const [index, name] of names.entries()) {
    const html = await zip.files[name].async("text");
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style,nav").forEach((node) => node.remove());
    const text = htmlToMarkdown(doc.body.innerHTML, options.preserveTables);
    if (text) sections.push(text);
    onProgress?.({
      progress: Math.min(92, 20 + Math.round(((index + 1) / Math.max(1, names.length)) * 72)),
      pageNumber: index + 1,
      totalPages: names.length,
    });
  }

  if (!sections.length) {
    throw new Error("Não foi possível localizar o conteúdo textual deste EPUB.");
  }

  const separator = options.pageSeparators ? "\n\n---\n\n" : "\n\n";
  const body = sections.join(separator);
  const metadata: PdfDocumentMetadata = {
    title: file.name.replace(/\.[^.]+$/, ""),
    pageCount: sections.length,
    fileName: file.name,
  };
  const markdown = `${clean(
    options.includeFrontmatter ? `${formatYamlFrontmatter(metadata)}\n\n${body}` : body,
  )}\n`;

  onProgress?.({ progress: 100, pageNumber: sections.length, totalPages: sections.length });
  return {
    markdown,
    blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
    pageCount: sections.length,
    metadata,
  };
}

export function reformatCachedPdf(
  cachedPages: PdfPageData[],
  metadata: PdfDocumentMetadata,
  options: ConversionOptions,
): { markdown: string; blob: Blob } {
  const markdown = `${clean(buildMarkdownFromPdfPages(cachedPages, metadata, options))}\n`;
  return {
    markdown,
    blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  };
}

export async function convertFileLocally({
  file,
  options = DEFAULT_CONVERSION_OPTIONS,
  onProgress,
}: ConvertFileParams): Promise<ConversionResult> {
  const extension = file.name.toLowerCase().split(".").pop() ?? "";

  if (extension === "pdf") {
    return pdfToMarkdownInWorker(file, options, onProgress);
  }

  if (extension === "docx") {
    onProgress?.({ progress: 25 });
    const mammoth = await import("mammoth");
    const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    onProgress?.({ progress: 75 });
    const body = htmlToMarkdown(result.value, options.preserveTables);
    const metadata: PdfDocumentMetadata = {
      title: file.name.replace(/\.[^.]+$/, ""),
      pageCount: 1,
      fileName: file.name,
    };
    const markdown = `${clean(
      options.includeFrontmatter ? `${formatYamlFrontmatter(metadata)}\n\n${body}` : body,
    )}\n`;
    onProgress?.({ progress: 100, pageNumber: 1, totalPages: 1 });
    return {
      markdown,
      blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      pageCount: 1,
      metadata,
    };
  }

  if (extension === "xlsx") {
    return workbookToMarkdown(file, options, onProgress);
  }

  if (extension === "csv") {
    onProgress?.({ progress: 35 });
    const text = await file.text();
    const rows = parseCsv(text);
    const body = tableToMarkdown(rows, options.preserveTables);
    const metadata: PdfDocumentMetadata = {
      title: file.name.replace(/\.[^.]+$/, ""),
      pageCount: 1,
      fileName: file.name,
    };
    const markdown = `${clean(
      options.includeFrontmatter ? `${formatYamlFrontmatter(metadata)}\n\n${body}` : body,
    )}\n`;
    onProgress?.({ progress: 100, pageNumber: 1, totalPages: 1 });
    return {
      markdown,
      blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      pageCount: 1,
      metadata,
    };
  }

  if (extension === "epub") {
    return epubToMarkdown(file, options, onProgress);
  }

  throw new Error("Este formato requer o conversor avançado.");
}

// Backwards-compatible wrapper
export async function convertLocally(file: File, options?: ConversionOptions): Promise<Blob> {
  const result = await convertFileLocally({ file, options });
  return result.blob;
}
