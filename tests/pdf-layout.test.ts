import { describe, expect, it } from "vitest";
import {
  buildMarkdownFromPdfPages,
  DEFAULT_CONVERSION_OPTIONS,
  PdfExtractionError,
  type PdfPageData,
  type PdfTextSpan,
} from "../app/lib/pdf-layout";

function span(
  str: string,
  x: number,
  y: number,
  height = 11,
  opts: Partial<PdfTextSpan> = {},
): PdfTextSpan {
  return {
    str,
    x,
    y,
    width: opts.width ?? Math.max(str.length * height * 0.52, 6),
    height,
    fontName: opts.fontName ?? "Helvetica",
    isBold: opts.isBold ?? false,
    isItalic: opts.isItalic ?? false,
  };
}

describe("PDF layout-aware Markdown extraction", () => {
  it("clusters font sizes into #, ##, ### headings and preserves lists, bold/italic, and safe links", () => {
    const page: PdfPageData = {
      pageNumber: 1,
      width: 612,
      height: 792,
      spans: [
        span("Relatório Técnico Anual", 72, 720, 22, { isBold: true }),
        span("1. Introdução", 72, 680, 16, { isBold: true }),
        span("Este documento apresenta resultados detalhados de engenharia e análise.", 72, 656, 11),
        span("1.1 Metodologia", 72, 624, 13.5, { isBold: true }),
        span("Utilizamos ", 72, 600, 11, { width: 55 }),
        span("processamento local", 130, 600, 11, { isBold: true, width: 110 }),
        span(" com ", 243, 600, 11, { width: 26 }),
        span("zero upload", 272, 600, 11, { isItalic: true, width: 65 }),
        span(" conforme o ", 340, 600, 11, { width: 60 }),
        span("guia oficial", 403, 600, 11, { width: 64 }),
        span("• Primeiro item da lista", 72, 570, 11),
        span("• Segundo item da lista", 72, 554, 11),
        span("1. Etapa inicial concluída", 72, 526, 11),
        span("2. Etapa final validada", 72, 510, 11),
        span("Link inseguro ignorado", 72, 480, 11, { width: 120 }),
      ],
      links: [
        { url: "https://example.org/docs", rect: [400, 595, 470, 615] },
        { url: "javascript:alert(1)", rect: [70, 475, 200, 495] },
      ],
    };

    const md = buildMarkdownFromPdfPages(
      [page],
      { title: "Relatório Técnico", author: "Equipe MDfy", creationDate: "D:20261207120000Z", pageCount: 1, fileName: "relatorio.pdf" },
      { ...DEFAULT_CONVERSION_OPTIONS, includeFrontmatter: true },
    );

    expect(md).toContain("---\ntitle: \"Relatório Técnico\"\nauthor: \"Equipe MDfy\"\ndate: \"2026-12-07\"\npages: 1\nsource: \"relatorio.pdf\"\n---");
    expect(md).toContain("# Relatório Técnico Anual");
    expect(md).toContain("## 1. Introdução");
    expect(md).toContain("### 1.1 Metodologia");
    expect(md).toContain("**processamento local**");
    expect(md).toContain("*zero upload*");
    expect(md).toContain("[guia oficial](https://example.org/docs)");
    expect(md).not.toContain("javascript:");
    expect(md).toContain("- Primeiro item da lista\n- Segundo item da lista");
    expect(md).toContain("1. Etapa inicial concluída\n2. Etapa final validada");
  });

  it("orders two-column academic paper layouts in proper column reading order instead of interleaving", () => {
    const page: PdfPageData = {
      pageNumber: 1,
      width: 612,
      height: 792,
      spans: [
        // Full-width paper title banner spanning across center gutter (x=306)
        span("Arquitetura de Processamento Paralelo em Navegadores", 80, 730, 18, { width: 450, isBold: true }),
        // Left column (x ~ 54..280)
        span("Coluna esquerda parágrafo um inicia a análise", 54, 670, 10, { width: 220 }),
        span("completa sobre desempenho de Web Workers.", 54, 656, 10, { width: 220 }),
        span("Coluna esquerda continua explicando os", 54, 632, 10, { width: 220 }),
        span("benefícios de isolamento de memória.", 54, 618, 10, { width: 220 }),
        // Right column (x ~ 326..556) at same Y coordinates
        span("Coluna direita inicia somente depois que", 326, 670, 10, { width: 220 }),
        span("toda a coluna esquerda foi lida primeiro.", 326, 656, 10, { width: 220 }),
        span("Coluna direita finaliza as conclusões", 326, 632, 10, { width: 220 }),
        span("experimentais do artigo científico.", 326, 618, 10, { width: 220 }),
      ],
      links: [],
    };

    const md = buildMarkdownFromPdfPages([page], { pageCount: 1, fileName: "paper.pdf" });

    const titlePos = md.indexOf("# Arquitetura de Processamento Paralelo em Navegadores");
    const leftEndPos = md.indexOf("benefícios de isolamento de memória.");
    const rightStartPos = md.indexOf("Coluna direita inicia somente depois");

    expect(titlePos).toBeGreaterThanOrEqual(0);
    expect(leftEndPos).toBeGreaterThan(titlePos);
    expect(rightStartPos).toBeGreaterThan(leftEndPos);
  });

  it("reconstructs structured Markdown tables from aligned X/Y coordinates", () => {
    const page: PdfPageData = {
      pageNumber: 1,
      width: 612,
      height: 792,
      spans: [
        span("Resumo Financeiro", 60, 720, 18, { isBold: true }),
        // Row 1 (header)
        span("Trimestre", 60, 670, 11, { width: 60, isBold: true }),
        span("Receita", 210, 670, 11, { width: 50, isBold: true }),
        span("Margem", 360, 670, 11, { width: 50, isBold: true }),
        // Row 2
        span("Q1 2026", 60, 650, 11, { width: 55 }),
        span("R$ 120.000", 210, 650, 11, { width: 65 }),
        span("24%", 360, 650, 11, { width: 30 }),
        // Row 3
        span("Q2 2026", 60, 630, 11, { width: 55 }),
        span("R$ 145.000", 210, 630, 11, { width: 65 }),
        span("28%", 360, 630, 11, { width: 30 }),
      ],
      links: [],
    };

    const md = buildMarkdownFromPdfPages([page], { pageCount: 1, fileName: "financas.pdf" });

    expect(md).toContain("| Trimestre | Receita | Margem |");
    expect(md).toContain("| --- | --- | --- |");
    expect(md).toContain("| Q1 2026 | R$ 120.000 | 24% |");
    expect(md).toContain("| Q2 2026 | R$ 145.000 | 28% |");
  });

  it("strips repeating running headers, footers, and standalone page numbers automatically", () => {
    const makePage = (pageNumber: number, bodyText: string): PdfPageData => ({
      pageNumber,
      width: 612,
      height: 792,
      spans: [
        // Running header in top 13% zone (y >= 690)
        span("Manual Corporativo MDfy — Confidencial", 72, 755, 9),
        // Real body content
        span(bodyText, 72, 500, 11),
        // Running footer + standalone page number in bottom 13% zone (y <= 103)
        span("© 2026 MDfy Docs", 72, 42, 9),
        span(`${pageNumber}`, 520, 42, 9),
      ],
      links: [],
    });

    const pages = [
      makePage(1, "Conteúdo principal da primeira página com texto suficiente."),
      makePage(2, "Conteúdo principal da segunda página com mais informações."),
      makePage(3, "Conteúdo principal da terceira página concluindo a seção."),
    ];

    const stripped = buildMarkdownFromPdfPages(pages, { pageCount: 3, fileName: "manual.pdf" });
    expect(stripped).not.toContain("Manual Corporativo MDfy");
    expect(stripped).not.toContain("© 2026 MDfy Docs");
    expect(stripped).toContain("Conteúdo principal da primeira página");
    expect(stripped).toContain("---");

    const withoutSeparators = buildMarkdownFromPdfPages(
      pages,
      { pageCount: 3, fileName: "manual.pdf" },
      { ...DEFAULT_CONVERSION_OPTIONS, pageSeparators: false, stripHeadersFooters: false },
    );
    expect(withoutSeparators).toContain("Manual Corporativo MDfy");
    expect(withoutSeparators).not.toContain("\n---\n");
  });

  it("throws SCANNED_PDF error when text-to-page ratio indicates an image-only scanned PDF", () => {
    const emptyPages: PdfPageData[] = [
      { pageNumber: 1, width: 612, height: 792, spans: [span("1", 520, 40, 9)], links: [] },
      { pageNumber: 2, width: 612, height: 792, spans: [span("2", 520, 40, 9)], links: [] },
    ];

    expect(() =>
      buildMarkdownFromPdfPages(emptyPages, { pageCount: 2, fileName: "scan.pdf" }),
    ).toThrow(PdfExtractionError);

    try {
      buildMarkdownFromPdfPages(emptyPages, { pageCount: 2, fileName: "scan.pdf" });
    } catch (err) {
      expect(err).toBeInstanceOf(PdfExtractionError);
      expect((err as PdfExtractionError).code).toBe("SCANNED_PDF");
    }
  });
});
