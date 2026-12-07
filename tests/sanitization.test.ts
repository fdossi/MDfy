import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import createDOMPurify from "dompurify";
import { estimateLlmStats, renderSafeMarkdownHtml } from "../app/lib/markdown-preview";

const { window } = new JSDOM("");
const domPurify = createDOMPurify(window as unknown as Window & typeof globalThis);

describe("Markdown XSS sanitization and LLM stats", () => {
  it("strips script tags, event handlers, iframes, and javascript: links", () => {
    const maliciousMarkdown = [
      "# Documento Seguro",
      "",
      "<script>window.__xss = true; alert('xss')</script>",
      "<img src='x' onerror='alert(1)' />",
      "<iframe src='https://evil.example'></iframe>",
      "<svg onload='alert(2)'></svg>",
      "",
      "[Clique malicioso](javascript:alert(3))",
      "[Link seguro](https://github.com/fdossi/MDfy)",
      "",
      "| Coluna A | Coluna B |",
      "| --- | --- |",
      "| **Valor** | *Normal* |",
    ].join("\n");

    const html = renderSafeMarkdownHtml(maliciousMarkdown, domPurify);

    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("onload");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<h1>Documento Seguro</h1>");
    expect(html).toContain('href="https://github.com/fdossi/MDfy"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("<table>");
  });

  it("estimates word, line, and token counts accurately for LLMs", () => {
    const stats = estimateLlmStats("# Título\n\nUm parágrafo simples com oito palavras no total.");
    expect(stats.words).toBe(9);
    expect(stats.lines).toBe(3);
    expect(stats.estimatedTokens).toBeGreaterThan(8);
    expect(stats.estimatedTokens).toBeLessThan(30);
  });
});
