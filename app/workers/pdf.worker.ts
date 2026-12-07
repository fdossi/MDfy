/// <reference lib="webworker" />

import {
  buildMarkdownFromPdfPages,
  detectFontStyle,
  isSafeLinkUrl,
  PdfExtractionError,
  type ConversionOptions,
  type PdfDocumentMetadata,
  type PdfLinkAnnotation,
  type PdfPageData,
  type PdfTextSpan,
} from "../lib/pdf-layout";

export interface PdfWorkerRequest {
  id: string;
  buffer: ArrayBuffer;
  fileName: string;
  options: ConversionOptions;
}

export type PdfWorkerResponse =
  | {
      id: string;
      type: "progress";
      progress: number;
      pageNumber: number;
      totalPages: number;
    }
  | {
      id: string;
      type: "done";
      markdown: string;
      pageCount: number;
      metadata: PdfDocumentMetadata;
      cachedPages?: PdfPageData[];
    }
  | {
      id: string;
      type: "error";
      code: "SCANNED_PDF" | "ENCRYPTED_PDF" | "PARSE_ERROR";
      message: string;
      pageCount?: number;
    };

interface PdfJsTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

interface PdfJsTextStyle {
  fontFamily?: string;
}

interface PdfJsAnnotation {
  subtype?: string;
  url?: string;
  unsafeUrl?: string;
  rect?: number[];
}

interface PdfJsMetadataInfo {
  Title?: string;
  Author?: string;
  CreationDate?: string;
}

let pdfjsReady: Promise<typeof import("pdfjs-dist")> | null = null;

async function loadPdfJsInWorker() {
  if (!pdfjsReady) {
    pdfjsReady = (async () => {
      // Load PDF.js worker handler directly inside this dedicated Web Worker
      // so PDF parsing runs 100% off the main UI thread without nested worker path issues.
      const workerModule = await import("pdfjs-dist/build/pdf.worker.min.mjs");
      (globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = workerModule;
      return import("pdfjs-dist");
    })();
  }
  return pdfjsReady;
}

async function processPdfRequest(request: PdfWorkerRequest) {
  const { id, buffer, fileName, options } = request;
  let loadingTask: ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null = null;
  let pdfDoc: Awaited<ReturnType<typeof import("pdfjs-dist")["getDocument"]>["promise"]> | null = null;

  try {
    const pdfjs = await loadPdfJsInWorker();
    const data = new Uint8Array(buffer);

    loadingTask = pdfjs.getDocument({
      data,
      useSystemFonts: true,
      disableFontFace: true,
    });

    pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    let metaInfo: PdfJsMetadataInfo = {};
    try {
      const meta = await pdfDoc.getMetadata();
      if (meta?.info && typeof meta.info === "object") {
        metaInfo = meta.info as PdfJsMetadataInfo;
      }
    } catch {
      // Metadata is optional
    }

    const pages: PdfPageData[] = [];
    let totalSpans = 0;

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      const page = await pdfDoc.getPage(pageNumber);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        const styles = (textContent.styles ?? {}) as Record<string, PdfJsTextStyle>;

        const spans: PdfTextSpan[] = [];
        for (const rawItem of textContent.items) {
          const item = rawItem as PdfJsTextItem;
          if (typeof item.str !== "string" || item.str.length === 0) continue;
          const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
          const fontHeight =
            typeof item.height === "number" && item.height > 0
              ? item.height
              : Math.hypot(transform[2], transform[3]) || Math.hypot(transform[0], transform[1]) || 11;
          const x = transform[4] ?? 0;
          const y = transform[5] ?? 0;
          const width = typeof item.width === "number" ? Math.abs(item.width) : item.str.length * fontHeight * 0.5;
          const fontName = item.fontName ?? "";
          const fontFamily = styles[fontName]?.fontFamily ?? "";
          const { isBold, isItalic } = detectFontStyle(fontName, fontFamily);

          spans.push({
            str: item.str,
            x,
            y,
            width,
            height: fontHeight,
            fontName,
            isBold,
            isItalic,
            hasEOL: item.hasEOL,
          });
        }

        const links: PdfLinkAnnotation[] = [];
        try {
          const annotations = (await page.getAnnotations({ intent: "display" })) as PdfJsAnnotation[];
          for (const ann of annotations) {
            if (ann.subtype !== "Link") continue;
            const candidateUrl = ann.url ?? ann.unsafeUrl ?? "";
            if (!candidateUrl || !isSafeLinkUrl(candidateUrl)) continue;
            if (Array.isArray(ann.rect) && ann.rect.length === 4) {
              links.push({
                url: candidateUrl,
                rect: [ann.rect[0], ann.rect[1], ann.rect[2], ann.rect[3]],
              });
            }
          }
        } catch {
          // Ignore malformed annotation dictionaries on individual pages
        }

        totalSpans += spans.length;
        pages.push({
          pageNumber,
          width: viewport.width,
          height: viewport.height,
          spans,
          links,
        });
      } finally {
        // Explicitly release page resources/caches after extracting structured data
        page.cleanup(true);
      }

      const progress = Math.min(92, Math.max(5, Math.round((pageNumber / Math.max(1, totalPages)) * 90)));
      const progressMessage: PdfWorkerResponse = {
        id,
        type: "progress",
        progress,
        pageNumber,
        totalPages,
      };
      self.postMessage(progressMessage);
    }

    const metadata: PdfDocumentMetadata = {
      title: typeof metaInfo.Title === "string" ? metaInfo.Title : undefined,
      author: typeof metaInfo.Author === "string" ? metaInfo.Author : undefined,
      creationDate: typeof metaInfo.CreationDate === "string" ? metaInfo.CreationDate : undefined,
      pageCount: totalPages,
      fileName,
    };

    const markdown = buildMarkdownFromPdfPages(pages, metadata, options);

    const doneMessage: PdfWorkerResponse = {
      id,
      type: "done",
      markdown,
      pageCount: totalPages,
      metadata,
      // Cache compact page structure for instant option re-rendering on normal-sized documents
      cachedPages: totalSpans <= 25000 ? pages : undefined,
    };
    self.postMessage(doneMessage);
  } catch (error) {
    if (error instanceof PdfExtractionError) {
      const errMessage: PdfWorkerResponse = {
        id,
        type: "error",
        code: error.code,
        message: error.message,
        pageCount: error.pageCount,
      };
      self.postMessage(errMessage);
      return;
    }

    const errorName = error instanceof Error ? error.name : "";
    const errorText = error instanceof Error ? error.message : String(error);
    const isPasswordError =
      errorName === "PasswordException" ||
      /password|encrypted|senha|criptograf/i.test(errorText);

    const errMessage: PdfWorkerResponse = {
      id,
      type: "error",
      code: isPasswordError ? "ENCRYPTED_PDF" : "PARSE_ERROR",
      message: isPasswordError
        ? "Este PDF está protegido por senha ou criptografado. Remova a proteção ou use o Google Colab."
        : errorText || "Não foi possível converter este PDF localmente. Tente o ambiente avançado no Google Colab.",
    };
    self.postMessage(errMessage);
  } finally {
    if (pdfDoc) {
      try {
        await pdfDoc.cleanup(false);
      } catch {
        // Ignore cleanup errors
      }
    }
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

self.addEventListener("message", (event: MessageEvent<PdfWorkerRequest>) => {
  void processPdfRequest(event.data);
});
