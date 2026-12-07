export interface PdfTextSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
  isBold: boolean;
  isItalic: boolean;
  hasEOL?: boolean;
}

export interface PdfLinkAnnotation {
  url: string;
  rect: [number, number, number, number];
}

export interface PdfPageData {
  pageNumber: number;
  width: number;
  height: number;
  spans: PdfTextSpan[];
  links: PdfLinkAnnotation[];
}

export interface PdfDocumentMetadata {
  title?: string;
  author?: string;
  creationDate?: string;
  pageCount: number;
  fileName: string;
}

export interface ConversionOptions {
  pageSeparators: boolean;
  stripHeadersFooters: boolean;
  preserveTables: boolean;
  includeFrontmatter: boolean;
}

export const DEFAULT_CONVERSION_OPTIONS: ConversionOptions = {
  pageSeparators: true,
  stripHeadersFooters: true,
  preserveTables: true,
  includeFrontmatter: false,
};

export type PdfErrorCode = "SCANNED_PDF" | "ENCRYPTED_PDF" | "PARSE_ERROR";

export class PdfExtractionError extends Error {
  readonly code: PdfErrorCode;
  readonly pageCount?: number;

  constructor(code: PdfErrorCode, message: string, pageCount?: number) {
    super(message);
    this.name = "PdfExtractionError";
    this.code = code;
    this.pageCount = pageCount;
  }
}

interface VisualLine {
  y: number;
  minX: number;
  maxX: number;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  spans: PdfTextSpan[];
  rawText: string;
  formattedText: string;
}

const STANDALONE_PAGE_NUMBER_RE =
  /^(?:[-–—]\s*)?(?:(?:p(?:ág\.?|agina|age)?\.?\s*)?\d+(?:\s*(?:\/|de|of)\s*\d+)?|[ivxlcdm]{1,6})(?:\s*[-–—])?$/i;

const BULLET_PREFIX_RE = /^([•●◦▪▫‣‣∙·\-–—*])\s+(.*)$/;
const ORDERED_PREFIX_RE = /^(\d{1,3})([.)])\s+(.*)$/;

export function detectFontStyle(fontName: string, fontFamily = ""): {
  isBold: boolean;
  isItalic: boolean;
} {
  const combined = `${fontName} ${fontFamily}`.toLowerCase();
  const isBold = /(bold|black|heavy|semibold|demibold|extrabold|medium|bd\b|[-_]b\b)/.test(combined);
  const isItalic = /(italic|oblique|slanted|it\b|[-_]i\b)/.test(combined);
  return { isBold, isItalic };
}

export function isSafeLinkUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

export function formatYamlFrontmatter(meta: PdfDocumentMetadata): string {
  const escapeYaml = (value: string) =>
    `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ").trim()}"`;

  const lines = ["---"];
  const title = meta.title?.trim() || meta.fileName.replace(/\.[^.]+$/, "");
  lines.push(`title: ${escapeYaml(title)}`);
  if (meta.author?.trim()) {
    lines.push(`author: ${escapeYaml(meta.author)}`);
  }
  const normalizedDate = normalizePdfDate(meta.creationDate) || new Date().toISOString().slice(0, 10);
  lines.push(`date: ${escapeYaml(normalizedDate)}`);
  if (meta.pageCount > 0) {
    lines.push(`pages: ${meta.pageCount}`);
  }
  lines.push(`source: ${escapeYaml(meta.fileName)}`);
  lines.push("---");
  return lines.join("\n");
}

function normalizePdfDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim();
  const pdfMatch = cleaned.match(/D:(\d{4})(\d{2})?(\d{2})?/);
  if (pdfMatch) {
    const year = pdfMatch[1];
    const month = pdfMatch[2] || "01";
    const day = pdfMatch[3] || "01";
    return `${year}-${month}-${day}`;
  }
  const isoMatch = cleaned.match(/\d{4}-\d{2}-\d{2}/);
  if (isoMatch) return isoMatch[0];
  return undefined;
}

function normalizeRunningText(text: string): string {
  return text
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function findMatchingLink(span: PdfTextSpan, links: PdfLinkAnnotation[]): string | undefined {
  if (!links.length) return undefined;
  const cx = span.x + span.width / 2;
  const cy = span.y + span.height / 2;
  for (const link of links) {
    if (!isSafeLinkUrl(link.url)) continue;
    const [x1, y1, x2, y2] = link.rect;
    const minX = Math.min(x1, x2) - 2;
    const maxX = Math.max(x1, x2) + 2;
    const minY = Math.min(y1, y2) - 2;
    const maxY = Math.max(y1, y2) + 2;
    if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) {
      return link.url;
    }
  }
  return undefined;
}

function formatLineSpans(spans: PdfTextSpan[], links: PdfLinkAnnotation[]): {
  rawText: string;
  formattedText: string;
} {
  if (!spans.length) return { rawText: "", formattedText: "" };
  const ordered = [...spans].sort((a, b) => a.x - b.x);

  interface StyledChunk {
    text: string;
    isBold: boolean;
    isItalic: boolean;
    url?: string;
  }

  const chunks: StyledChunk[] = [];
  let prevEnd = ordered[0].x;
  let prevFontSize = Math.max(ordered[0].height, 8);

  for (let i = 0; i < ordered.length; i++) {
    const span = ordered[i];
    const text = span.str;
    if (!text) continue;

    const gap = i === 0 ? 0 : span.x - prevEnd;
    const needsSpace = i > 0 && gap > Math.max(prevFontSize * 0.22, 1.5);
    const url = findMatchingLink(span, links);

    const last = chunks[chunks.length - 1];
    if (
      last &&
      last.isBold === span.isBold &&
      last.isItalic === span.isItalic &&
      last.url === url
    ) {
      if (needsSpace && !last.text.endsWith(" ") && !text.startsWith(" ")) {
        last.text += " ";
      }
      last.text += text;
    } else {
      if (needsSpace && last && !last.text.endsWith(" ") && !text.startsWith(" ")) {
        last.text += " ";
      }
      chunks.push({
        text,
        isBold: span.isBold,
        isItalic: span.isItalic,
        url,
      });
    }

    prevEnd = Math.max(prevEnd, span.x + span.width);
    if (span.height > 0) prevFontSize = span.height;
  }

  const rawText = chunks
    .map((c) => c.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();

  const formattedParts = chunks.map((chunk) => {
    const leading = chunk.text.match(/^\s*/)?.[0] ?? "";
    const trailing = chunk.text.match(/\s*$/)?.[0] ?? "";
    const core = chunk.text.trim();
    if (!core) return chunk.text;

    let rendered = core;
    if (chunk.url) {
      rendered = `[${core}](${chunk.url})`;
    }
    if (chunk.isBold && chunk.isItalic) {
      rendered = `***${rendered}***`;
    } else if (chunk.isBold) {
      rendered = `**${rendered}**`;
    } else if (chunk.isItalic) {
      rendered = `*${rendered}*`;
    }
    return `${leading}${rendered}${trailing}`;
  });

  const formattedText = formattedParts
    .join("")
    .replace(/\*\*\s+\*\*/g, " ")
    .replace(/\*\s+\*/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { rawText, formattedText };
}

function groupSpansIntoLines(spans: PdfTextSpan[], links: PdfLinkAnnotation[]): VisualLine[] {
  const nonEmpty = spans.filter((s) => s.str.trim().length > 0);
  if (!nonEmpty.length) return [];

  // PDF coordinates have Y increasing upwards -> sort descending by Y
  const sorted = [...nonEmpty].sort((a, b) => {
    const dy = b.y - a.y;
    if (Math.abs(dy) > 2.5) return dy;
    return a.x - b.x;
  });

  const groups: PdfTextSpan[][] = [];
  for (const span of sorted) {
    const tolerance = Math.max(span.height * 0.42, 3);
    let placed = false;
    for (let i = groups.length - 1; i >= Math.max(0, groups.length - 4); i--) {
      const group = groups[i];
      const refY = group[0].y;
      if (Math.abs(span.y - refY) <= tolerance) {
        group.push(span);
        placed = true;
        break;
      }
    }
    if (!placed) {
      groups.push([span]);
    }
  }

  return groups
    .map((group) => {
      group.sort((a, b) => a.x - b.x);
      const totalChars = group.reduce((sum, s) => sum + s.str.trim().length, 0) || 1;
      const weightedSize =
        group.reduce((sum, s) => sum + Math.max(s.height, 6) * s.str.trim().length, 0) / totalChars;
      const boldChars = group.reduce((sum, s) => sum + (s.isBold ? s.str.trim().length : 0), 0);
      const italicChars = group.reduce((sum, s) => sum + (s.isItalic ? s.str.trim().length : 0), 0);
      const minX = Math.min(...group.map((s) => s.x));
      const maxX = Math.max(...group.map((s) => s.x + s.width));
      const avgY = group.reduce((sum, s) => sum + s.y, 0) / group.length;
      const { rawText, formattedText } = formatLineSpans(group, links);

      return {
        y: avgY,
        minX,
        maxX,
        fontSize: Math.round(weightedSize * 2) / 2,
        isBold: boldChars / totalChars >= 0.75,
        isItalic: italicChars / totalChars >= 0.75,
        spans: group,
        rawText,
        formattedText,
      };
    })
    .filter((line) => line.rawText.length > 0)
    .sort((a, b) => b.y - a.y);
}

export function detectRepeatingHeaderFooters(pages: PdfPageData[]): Set<string> {
  const repeated = new Set<string>();
  if (pages.length < 2) return repeated;

  const topCounts = new Map<string, number>();
  const bottomCounts = new Map<string, number>();

  for (const page of pages) {
    const lines = groupSpansIntoLines(page.spans, []);
    const pageTopKeys = new Set<string>();
    const pageBottomKeys = new Set<string>();
    const topThreshold = page.height * 0.87;
    const bottomThreshold = page.height * 0.13;

    for (const line of lines) {
      if (line.rawText.length > 140) continue;
      const key = normalizeRunningText(line.rawText);
      if (!key) continue;
      if (line.y >= topThreshold) pageTopKeys.add(key);
      if (line.y <= bottomThreshold) pageBottomKeys.add(key);
    }

    for (const key of pageTopKeys) topCounts.set(key, (topCounts.get(key) ?? 0) + 1);
    for (const key of pageBottomKeys) bottomCounts.set(key, (bottomCounts.get(key) ?? 0) + 1);
  }

  const minPages = Math.max(2, Math.ceil(pages.length * 0.45));
  for (const [key, count] of topCounts) {
    if (count >= minPages) repeated.add(`top:${key}`);
  }
  for (const [key, count] of bottomCounts) {
    if (count >= minPages) repeated.add(`bottom:${key}`);
  }
  return repeated;
}

function filterPageHeaderFooters(
  lines: VisualLine[],
  pageHeight: number,
  repeatedKeys: Set<string>,
): VisualLine[] {
  const topThreshold = pageHeight * 0.87;
  const bottomThreshold = pageHeight * 0.13;

  return lines.filter((line) => {
    const isTop = line.y >= topThreshold;
    const isBottom = line.y <= bottomThreshold;
    if (!isTop && !isBottom) return true;

    const trimmed = line.rawText.trim();
    if (STANDALONE_PAGE_NUMBER_RE.test(trimmed)) return false;

    const normalized = normalizeRunningText(trimmed);
    if (isTop && repeatedKeys.has(`top:${normalized}`)) return false;
    if (isBottom && repeatedKeys.has(`bottom:${normalized}`)) return false;
    return true;
  });
}

function findColumnSplitX(spans: PdfTextSpan[], pageWidth: number): number | null {
  if (spans.length < 6 || pageWidth < 250) return null;

  const leftSearch = pageWidth * 0.28;
  const rightSearch = pageWidth * 0.72;
  const step = Math.max(4, pageWidth * 0.01);
  const candidates: Array<{ x: number; crossings: number; leftCount: number; rightCount: number }> = [];

  for (let x = leftSearch; x <= rightSearch; x += step) {
    let crossings = 0;
    let leftCount = 0;
    let rightCount = 0;

    for (const span of spans) {
      const start = span.x;
      const end = span.x + Math.max(span.width, 1);
      if (start < x - 2 && end > x + 2) {
        crossings++;
      } else if (end <= x + 2) {
        leftCount++;
      } else {
        rightCount++;
      }
    }

    if (leftCount >= 3 && rightCount >= 3) {
      candidates.push({ x, crossings, leftCount, rightCount });
    }
  }

  if (!candidates.length) return null;

  const minCrossings = Math.min(...candidates.map((c) => c.crossings));
  const maxAllowedCrossings = Math.max(0, Math.floor(spans.length * 0.06));
  if (minCrossings > maxAllowedCrossings) return null;

  // Find widest contiguous band of minimal crossings
  const bestBand = candidates.filter((c) => c.crossings === minCrossings);
  const gutterWidth =
    bestBand.length > 1 ? bestBand[bestBand.length - 1].x - bestBand[0].x + step : step;

  if (gutterWidth < Math.max(10, pageWidth * 0.018)) return null;

  // Pick center of the minimal-crossing gutter closest to page midpoint
  const mid = pageWidth / 2;
  bestBand.sort((a, b) => Math.abs(a.x - mid) - Math.abs(b.x - mid));
  const splitX = bestBand[0].x;

  // Verify the two sides have actual multi-line prose column structure (not a table)
  const leftSpans = spans.filter((s) => s.x + s.width / 2 < splitX);
  const rightSpans = spans.filter((s) => s.x + s.width / 2 >= splitX);
  const leftLines = groupSpansIntoLines(leftSpans, []);
  const rightLines = groupSpansIntoLines(rightSpans, []);
  if (leftLines.length < 2 || rightLines.length < 2) return null;

  // Reject multi-column tables (e.g., 3+ column tables where one side already has wide tabular gaps
  // or where either side consists only of narrow short cell values)
  const leftAvgWidth =
    leftLines.reduce((sum, l) => sum + (l.maxX - l.minX), 0) / leftLines.length;
  const rightAvgWidth =
    rightLines.reduce((sum, l) => sum + (l.maxX - l.minX), 0) / rightLines.length;
  const leftMaxLen = Math.max(...leftLines.map((l) => l.rawText.length));
  const rightMaxLen = Math.max(...rightLines.map((l) => l.rawText.length));

  if (
    leftAvgWidth < pageWidth * 0.2 ||
    rightAvgWidth < pageWidth * 0.2 ||
    leftMaxLen < 24 ||
    rightMaxLen < 24
  ) {
    return null;
  }

  const leftMultiCellRows = leftLines.filter((l) => splitLineIntoCells(l).length >= 2).length;
  const rightMultiCellRows = rightLines.filter((l) => splitLineIntoCells(l).length >= 2).length;
  if (
    leftMultiCellRows / leftLines.length >= 0.5 ||
    rightMultiCellRows / rightLines.length >= 0.5
  ) {
    return null;
  }

  return splitX;
}

export function orderPageLinesByColumns(
  lines: VisualLine[],
  pageWidth: number,
  links: PdfLinkAnnotation[],
): VisualLine[] {
  if (lines.length < 4) return lines;

  // Exclude full-width banner spans (such as centered titles or abstracts) when searching for a column gutter
  const allSpans = lines.flatMap((l) => l.spans);
  const columnCandidateSpans = allSpans.filter((s) => s.width < pageWidth * 0.55);

  const splitX = findColumnSplitX(
    columnCandidateSpans.length >= 6 ? columnCandidateSpans : allSpans,
    pageWidth,
  );
  if (splitX === null) return lines;

  // Partition into vertical segments separated by full-width spanning lines
  const result: VisualLine[] = [];
  let columnBuffer: VisualLine[] = [];

  const flushColumns = () => {
    if (!columnBuffer.length) return;
    const bufferSpans = columnBuffer.flatMap((l) => l.spans);
    const leftSpans = bufferSpans.filter((s) => s.x + s.width / 2 < splitX);
    const rightSpans = bufferSpans.filter((s) => s.x + s.width / 2 >= splitX);
    const leftLines = groupSpansIntoLines(leftSpans, links);
    const rightLines = groupSpansIntoLines(rightSpans, links);
    result.push(...leftLines, ...rightLines);
    columnBuffer = [];
  };

  for (const line of lines) {
    const spansAcrossGutter = line.spans.some(
      (s) => s.x < splitX - 4 && s.x + s.width > splitX + 4,
    );
    if (spansAcrossGutter) {
      flushColumns();
      result.push(line);
    } else {
      columnBuffer.push(line);
    }
  }
  flushColumns();

  return result;
}

interface HeadingThresholds {
  bodySize: number;
  h1Min: number;
  h2Min: number;
  h3Min: number;
}

export function computeHeadingThresholds(allLines: VisualLine[]): HeadingThresholds {
  const sizeHistogram = new Map<number, number>();
  for (const line of allLines) {
    const rounded = Math.round(line.fontSize * 2) / 2;
    sizeHistogram.set(rounded, (sizeHistogram.get(rounded) ?? 0) + line.rawText.length);
  }

  let bodySize = 11;
  let maxWeight = -1;
  for (const [size, weight] of sizeHistogram) {
    if (weight > maxWeight) {
      maxWeight = weight;
      bodySize = size;
    }
  }

  // Distinct heading candidate sizes strictly larger than bodySize
  const largerSizes = Array.from(sizeHistogram.keys())
    .filter((size) => size >= bodySize * 1.15)
    .sort((a, b) => b - a);

  // Cluster close sizes (within 1.5pt) together
  const clusters: number[] = [];
  for (const size of largerSizes) {
    if (!clusters.length || clusters[clusters.length - 1] - size >= 1.5) {
      clusters.push(size);
    }
  }

  return {
    bodySize,
    h1Min: clusters[0] ? Math.max(clusters[0] - 0.5, bodySize * 1.55) : bodySize * 1.65,
    h2Min: clusters[1] ? Math.max(clusters[1] - 0.5, bodySize * 1.3) : bodySize * 1.35,
    h3Min: clusters[2] ? Math.max(clusters[2] - 0.5, bodySize * 1.15) : bodySize * 1.15,
  };
}

function classifyHeadingLevel(
  line: VisualLine,
  thresholds: HeadingThresholds,
  prevGap: number | null,
): 0 | 1 | 2 | 3 {
  const text = line.rawText.trim();
  if (!text || text.length > 150) return 0;
  if (BULLET_PREFIX_RE.test(text)) return 0;
  if (/[,;:]$/.test(text)) return 0;
  if (text.endsWith(".") && text.split(/\s+/).length > 12) return 0;

  if (line.fontSize >= thresholds.h1Min) return 1;
  if (line.fontSize >= thresholds.h2Min) return 2;
  if (line.fontSize >= thresholds.h3Min) return 3;

  // At body size, do not promote ordered list items to headings
  if (ORDERED_PREFIX_RE.test(text)) return 0;

  // Bold short standalone line with clear whitespace above it
  if (
    line.isBold &&
    line.fontSize >= thresholds.bodySize * 1.04 &&
    text.length <= 90 &&
    !text.endsWith(".") &&
    (prevGap === null || prevGap >= thresholds.bodySize * 1.45)
  ) {
    return 3;
  }

  return 0;
}

interface TableCellSegment {
  x: number;
  endX: number;
  text: string;
}

function splitLineIntoCells(line: VisualLine): TableCellSegment[] {
  const spans = [...line.spans].sort((a, b) => a.x - b.x);
  if (spans.length < 2) return [];

  const gapThreshold = Math.max(line.fontSize * 1.45, 14);
  const cells: TableCellSegment[] = [];

  let currentStart = spans[0].x;
  let currentEnd = spans[0].x + spans[0].width;
  let currentText = spans[0].str;

  for (let i = 1; i < spans.length; i++) {
    const span = spans[i];
    const gap = span.x - currentEnd;
    if (gap >= gapThreshold) {
      const cleaned = currentText.replace(/\s+/g, " ").trim();
      if (cleaned) {
        cells.push({ x: currentStart, endX: currentEnd, text: cleaned });
      }
      currentStart = span.x;
      currentEnd = span.x + span.width;
      currentText = span.str;
    } else {
      const needsSpace = gap > Math.max(line.fontSize * 0.22, 1.5);
      if (needsSpace && !currentText.endsWith(" ") && !span.str.startsWith(" ")) {
        currentText += " ";
      }
      currentText += span.str;
      currentEnd = Math.max(currentEnd, span.x + span.width);
    }
  }

  const cleaned = currentText.replace(/\s+/g, " ").trim();
  if (cleaned) {
    cells.push({ x: currentStart, endX: currentEnd, text: cleaned });
  }
  return cells;
}

function buildMarkdownTable(rows: TableCellSegment[][]): string {
  // Cluster column X positions across all rows
  const allXs = rows.flatMap((r) => r.map((c) => c.x)).sort((a, b) => a - b);
  const colAnchors: number[] = [];
  const clusterTol = 20;

  for (const x of allXs) {
    const existing = colAnchors.find((anchor) => Math.abs(anchor - x) <= clusterTol);
    if (existing === undefined) {
      colAnchors.push(x);
    }
  }
  colAnchors.sort((a, b) => a - b);

  const numCols = Math.max(colAnchors.length, 2);
  const matrix: string[][] = rows.map((row) => {
    const lineCells = Array.from({ length: numCols }, () => "");
    for (const cell of row) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let c = 0; c < colAnchors.length; c++) {
        const dist = Math.abs(cell.x - colAnchors[c]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = c;
        }
      }
      lineCells[bestIdx] = lineCells[bestIdx]
        ? `${lineCells[bestIdx]} ${escapeTableCell(cell.text)}`
        : escapeTableCell(cell.text);
    }
    return lineCells;
  });

  // Drop columns that are completely empty
  const nonEmptyCols = Array.from({ length: numCols }, (_, c) => c).filter((c) =>
    matrix.some((row) => row[c].length > 0),
  );
  if (nonEmptyCols.length < 2) return "";

  const compact = matrix.map((row) => nonEmptyCols.map((c) => row[c]));
  const header = compact[0];
  const divider = header.map(() => "---");
  const body = compact.slice(1);

  return [
    `| ${header.join(" | ")} |`,
    `| ${divider.join(" | ")} |`,
    ...body.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");
}

function isTableCompatible(rowA: TableCellSegment[], rowB: TableCellSegment[]): boolean {
  if (rowA.length < 2 || rowB.length < 2) return false;
  let aligned = 0;
  for (const cellA of rowA) {
    if (rowB.some((cellB) => Math.abs(cellA.x - cellB.x) <= 22)) {
      aligned++;
    }
  }
  return aligned >= 2;
}

function renderLinesToMarkdown(
  lines: VisualLine[],
  thresholds: HeadingThresholds,
  preserveTables: boolean,
): string {
  const blocks: string[] = [];
  let paragraphLines: string[] = [];
  let prevLine: VisualLine | null = null;

  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    let joined = paragraphLines[0];
    for (let i = 1; i < paragraphLines.length; i++) {
      const next = paragraphLines[i];
      if (joined.endsWith("-") && /^[a-zà-öø-ÿ]/.test(next)) {
        joined = `${joined.slice(0, -1)}${next}`;
      } else {
        joined = `${joined} ${next}`;
      }
    }
    blocks.push(joined.trim());
    paragraphLines = [];
  };

  let i = 0;
  while (i < lines.length) {
    // Check for multi-row table block
    if (preserveTables) {
      const firstCells = splitLineIntoCells(lines[i]);
      if (firstCells.length >= 2) {
        const tableRows: TableCellSegment[][] = [firstCells];
        let j = i + 1;
        while (j < lines.length) {
          const verticalGap = Math.abs(lines[j - 1].y - lines[j].y);
          const nextCells = splitLineIntoCells(lines[j]);
          if (
            verticalGap <= Math.max(lines[j - 1].fontSize * 2.4, 28) &&
            isTableCompatible(tableRows[tableRows.length - 1], nextCells)
          ) {
            tableRows.push(nextCells);
            j++;
          } else {
            break;
          }
        }
        if (tableRows.length >= 2) {
          flushParagraph();
          const mdTable = buildMarkdownTable(tableRows);
          if (mdTable) {
            blocks.push(mdTable);
            prevLine = lines[j - 1];
            i = j;
            continue;
          }
        }
      }
    }

    const line = lines[i];
    const prevGap = prevLine ? prevLine.y - line.y : null;
    const headingLevel = classifyHeadingLevel(line, thresholds, prevGap);

    if (headingLevel > 0) {
      flushParagraph();
      const headingText = line.rawText.trim();
      blocks.push(`${"#".repeat(headingLevel)} ${headingText}`);
      prevLine = line;
      i++;
      continue;
    }

    const bulletMatch = line.rawText.match(BULLET_PREFIX_RE);
    if (bulletMatch) {
      flushParagraph();
      const indentLevel = prevLine && line.minX - prevLine.minX > 14 ? "  " : "";
      const itemBody = line.formattedText.replace(
        /^(\*{1,3})?[•●◦▪▫‣∙·\-–—*]\s+/,
        (_m, stars?: string) => (stars ? stars : ""),
      );
      blocks.push(`${indentLevel}- ${itemBody.trim()}`);
      prevLine = line;
      i++;
      continue;
    }

    const orderedMatch = line.rawText.match(ORDERED_PREFIX_RE);
    if (orderedMatch) {
      flushParagraph();
      const itemNum = orderedMatch[1];
      const itemBody = line.formattedText.replace(
        /^(\*{1,3})?\d{1,3}[.)]\s+/,
        (_m, stars?: string) => (stars ? stars : ""),
      );
      blocks.push(`${itemNum}. ${itemBody.trim()}`);
      prevLine = line;
      i++;
      continue;
    }

    // Decide whether to continue current paragraph or start a new one
    const expectedLineStep = Math.max((prevLine?.fontSize ?? line.fontSize) * 1.55, 16);
    const isColumnJump = prevGap !== null && prevGap < -10;
    const isParagraphBreak = prevGap !== null && prevGap > expectedLineStep;

    if (paragraphLines.length > 0 && (isColumnJump || isParagraphBreak)) {
      flushParagraph();
    }

    paragraphLines.push(line.formattedText);
    prevLine = line;
    i++;
  }

  flushParagraph();

  // Keep consecutive list items tight (single newline) and separate other blocks with blank lines
  const outputParts: string[] = [];
  for (let b = 0; b < blocks.length; b++) {
    const curr = blocks[b];
    const prev = b > 0 ? blocks[b - 1] : null;
    const isList = (s: string) => /^(\s*-\s+|\d+\.\s+)/.test(s);
    if (prev && isList(prev) && isList(curr)) {
      outputParts[outputParts.length - 1] = `${outputParts[outputParts.length - 1]}\n${curr}`;
    } else {
      outputParts.push(curr);
    }
  }

  return outputParts.join("\n\n").trim();
}

export function buildMarkdownFromPdfPages(
  pages: PdfPageData[],
  metadata: PdfDocumentMetadata,
  options: ConversionOptions = DEFAULT_CONVERSION_OPTIONS,
): string {
  const repeatedKeys = options.stripHeadersFooters
    ? detectRepeatingHeaderFooters(pages)
    : new Set<string>();

  const preparedPages: VisualLine[][] = pages.map((page) => {
    const rawLines = groupSpansIntoLines(page.spans, page.links);
    const filtered = options.stripHeadersFooters
      ? filterPageHeaderFooters(rawLines, page.height, repeatedKeys)
      : rawLines;
    return orderPageLinesByColumns(filtered, page.width, page.links);
  });

  const allLines = preparedPages.flat();
  const meaningfulChars = allLines
    .map((l) => l.rawText)
    .join("")
    .replace(/[^\p{L}\p{N}]/gu, "").length;
  const pageCount = Math.max(pages.length, metadata.pageCount, 1);
  const charsPerPage = meaningfulChars / pageCount;

  if (meaningfulChars < 20 || (pageCount >= 2 && charsPerPage < 18)) {
    throw new PdfExtractionError(
      "SCANNED_PDF",
      "Este PDF parece digitalizado ou composto apenas por imagens e requer OCR no Google Colab.",
      pageCount,
    );
  }

  const thresholds = computeHeadingThresholds(allLines);
  const pageMarkdowns = preparedPages
    .map((lines) => renderLinesToMarkdown(lines, thresholds, options.preserveTables))
    .filter((content) => content.length > 0);

  const separator = options.pageSeparators ? "\n\n---\n\n" : "\n\n";
  const body = pageMarkdowns.join(separator).replace(/\n{3,}/g, "\n\n").trim();

  if (options.includeFrontmatter) {
    return `${formatYamlFrontmatter(metadata)}\n\n${body}`;
  }
  return body;
}
