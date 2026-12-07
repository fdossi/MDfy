import DOMPurify, { type DOMPurify as DOMPurifyType } from "dompurify";
import { marked } from "marked";

export interface LlmStats {
  words: number;
  chars: number;
  lines: number;
  estimatedTokens: number;
}

const ALLOWED_TAGS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "a",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "span",
  "input",
];

const ALLOWED_ATTR = ["href", "title", "target", "rel", "class", "type", "checked", "disabled"];

function configurePurifier(purifier: DOMPurifyType) {
  purifier.removeAllHooks();
  purifier.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      const href = node.getAttribute("href") ?? "";
      if (!/^(https?:|mailto:|#)/i.test(href.trim())) {
        node.removeAttribute("href");
      } else {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
    if (node.tagName === "INPUT") {
      if (node.getAttribute("type") !== "checkbox") {
        node.remove();
      } else {
        node.setAttribute("disabled", "");
      }
    }
  });
}

export function sanitizeHtml(rawHtml: string, customPurifier?: DOMPurifyType): string {
  const purifier = customPurifier ?? DOMPurify;
  if (typeof purifier?.sanitize === "function") {
    configurePurifier(purifier);
    return purifier.sanitize(rawHtml, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "svg", "math"],
      FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "style"],
    });
  }

  // Defense-in-depth fallback if ever invoked without a DOM window
  return rawHtml
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, (tag) => tag.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}

export function renderSafeMarkdownHtml(markdown: string, customPurifier?: DOMPurifyType): string {
  // Strip YAML frontmatter block for visual preview while keeping it in raw Markdown
  const withoutFrontmatter = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const rendered = marked.parse(withoutFrontmatter, {
    gfm: true,
    breaks: false,
    async: false,
  });
  const html = typeof rendered === "string" ? rendered : "";
  return sanitizeHtml(html, customPurifier);
}

export function estimateLlmStats(markdown: string): LlmStats {
  const trimmed = markdown.trim();
  if (!trimmed) {
    return { words: 0, chars: 0, lines: 0, estimatedTokens: 0 };
  }
  const chars = markdown.length;
  const lines = markdown.split(/\r?\n/).length;
  const words = trimmed
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
  // Blend word-based (~1.33 tokens/word) and character-based (~4 chars/token) estimates
  const estimatedTokens = Math.max(1, Math.round((words * 1.33 + chars / 4) / 2));
  return { words, chars, lines, estimatedTokens };
}

export interface HighlightedLine {
  lineNumber: number;
  kind: "frontmatter" | "heading" | "table" | "list" | "blockquote" | "hr" | "code" | "text";
  text: string;
}

export function classifyMarkdownLines(markdown: string): HighlightedLine[] {
  const rawLines = markdown.split(/\r?\n/);
  let inCodeFence = false;
  let inFrontmatter = rawLines[0]?.trim() === "---";

  return rawLines.map((text, index) => {
    const trimmed = text.trim();

    if (inFrontmatter) {
      if (index > 0 && trimmed === "---") {
        inFrontmatter = false;
      }
      return { lineNumber: index + 1, kind: "frontmatter", text };
    }

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      return { lineNumber: index + 1, kind: "code", text };
    }
    if (inCodeFence) {
      return { lineNumber: index + 1, kind: "code", text };
    }
    if (/^#{1,6}\s/.test(trimmed)) {
      return { lineNumber: index + 1, kind: "heading", text };
    }
    if (/^\|.*\|$/.test(trimmed)) {
      return { lineNumber: index + 1, kind: "table", text };
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      return { lineNumber: index + 1, kind: "hr", text };
    }
    if (/^>/.test(trimmed)) {
      return { lineNumber: index + 1, kind: "blockquote", text };
    }
    if (/^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(text)) {
      return { lineNumber: index + 1, kind: "list", text };
    }
    return { lineNumber: index + 1, kind: "text", text };
  });
}
