"use client";

import { useMemo, useState } from "react";
import {
  classifyMarkdownLines,
  estimateLlmStats,
  renderSafeMarkdownHtml,
} from "../lib/markdown-preview";
import {
  LOCAL_FORMATS,
  type ConversionOptions,
  type PdfDocumentMetadata,
  type PdfErrorCode,
  type PdfPageData,
} from "../local-converter";

export type QueueItemState =
  | "ready"
  | "converting"
  | "done"
  | "ocr"
  | "encrypted"
  | "advanced"
  | "error";

export interface QueueItem {
  id: string;
  file: File;
  state: QueueItemState;
  progress: number;
  pageCount?: number;
  error?: string;
  errorCode?: PdfErrorCode;
  markdown?: string;
  blob?: Blob;
  outputName?: string;
  metadata?: PdfDocumentMetadata;
  cachedPages?: PdfPageData[];
}

interface MarkdownWorkbenchProps {
  items: QueueItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onDownload: (item: QueueItem) => void;
  onCopy: (item: QueueItem) => void;
  onUpdateMarkdown: (id: string, nextMarkdown: string) => void;
  onConvert: () => void;
  onDownloadAllZip: () => void;
  onClearMemory: () => void;
  onAddMore: () => void;
  options: ConversionOptions;
  onToggleOption: (key: keyof ConversionOptions) => void;
  optionsOpen: boolean;
  onToggleOptionsOpen: () => void;
  busy: boolean;
  zipping: boolean;
  colabUrl: string;
}

const getExt = (name: string) => name.toLowerCase().split(".").pop() || "";

const formatBytes = (value: number) =>
  value < 1024
    ? `${value} B`
    : value < 1048576
      ? `${(value / 1024).toFixed(1)} KB`
      : `${(value / 1048576).toFixed(1)} MB`;

function getStatusBadge(item: QueueItem): { label: string; tone: string } {
  switch (item.state) {
    case "ready":
      return LOCAL_FORMATS.has(getExt(item.file.name))
        ? { label: "Na fila", tone: "neutral" }
        : { label: "Colab", tone: "warn" };
    case "converting":
      return { label: `Processando ${item.progress}%`, tone: "active" };
    case "done":
      return { label: "Concluído", tone: "success" };
    case "ocr":
      return { label: "Requer OCR", tone: "warn" };
    case "encrypted":
      return { label: "Protegido", tone: "warn" };
    case "advanced":
      return { label: "Colab", tone: "warn" };
    case "error":
      return { label: "Erro", tone: "danger" };
  }
}

export function ConversionOptionsDrawer({
  options,
  onToggleOption,
  open,
  onToggleOpen,
  disabled,
}: {
  options: ConversionOptions;
  onToggleOption: (key: keyof ConversionOptions) => void;
  open: boolean;
  onToggleOpen: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="optionsDrawer">
      <button
        type="button"
        className="optionsToggle"
        onClick={onToggleOpen}
        aria-expanded={open}
        aria-controls="conversion-options-panel"
      >
        <span>
          <strong>Opções de conversão</strong>
          <small>
            {[
              options.pageSeparators ? "Separadores ---" : null,
              options.stripHeadersFooters ? "Sem cabeçalhos/rodapés" : null,
              options.preserveTables ? "Tabelas" : null,
              options.includeFrontmatter ? "YAML" : null,
            ]
              .filter(Boolean)
              .join(" · ") || "Modo mínimo"}
          </small>
        </span>
        <span className="chevron" aria-hidden="true">
          {open ? "▴" : "▾"}
        </span>
      </button>

      {open && (
        <div id="conversion-options-panel" className="optionsGrid">
          <label className="optionSwitch">
            <input
              type="checkbox"
              checked={options.pageSeparators}
              onChange={() => onToggleOption("pageSeparators")}
              disabled={disabled}
            />
            <span>
              <strong>Separadores de página (---)</strong>
              <small>Insere divisores entre páginas e planilhas</small>
            </span>
          </label>

          <label className="optionSwitch">
            <input
              type="checkbox"
              checked={options.stripHeadersFooters}
              onChange={() => onToggleOption("stripHeadersFooters")}
              disabled={disabled}
            />
            <span>
              <strong>Remover cabeçalhos e rodapés</strong>
              <small>Filtra títulos repetidos e números de página</small>
            </span>
          </label>

          <label className="optionSwitch">
            <input
              type="checkbox"
              checked={options.preserveTables}
              onChange={() => onToggleOption("preserveTables")}
              disabled={disabled}
            />
            <span>
              <strong>Preservar tabelas</strong>
              <small>Reconstrói colunas alinhadas em Markdown GFM</small>
            </span>
          </label>

          <label className="optionSwitch">
            <input
              type="checkbox"
              checked={options.includeFrontmatter}
              onChange={() => onToggleOption("includeFrontmatter")}
              disabled={disabled}
            />
            <span>
              <strong>Metadados YAML frontmatter</strong>
              <small>Inclui title, author, date e total de páginas</small>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

export function MarkdownWorkbench({
  items,
  selectedId,
  onSelect,
  onRemove,
  onDownload,
  onCopy,
  onUpdateMarkdown,
  onConvert,
  onDownloadAllZip,
  onClearMemory,
  onAddMore,
  options,
  onToggleOption,
  optionsOpen,
  onToggleOptionsOpen,
  busy,
  zipping,
  colabUrl,
}: MarkdownWorkbenchProps) {
  const [viewMode, setViewMode] = useState<"raw" | "preview">("raw");
  const [editMode, setEditMode] = useState(false);

  const completed = useMemo(() => items.filter((item) => item.state === "done"), [items]);
  const canConvert = useMemo(
    () => items.some((item) => item.state === "ready" || item.state === "error"),
    [items],
  );
  const ocrOrAdvanced = useMemo(
    () =>
      items.filter(
        (item) => item.state === "ocr" || item.state === "encrypted" || item.state === "advanced",
      ),
    [items],
  );

  const selectedItem = useMemo(() => {
    if (selectedId) {
      const found = items.find((item) => item.id === selectedId);
      if (found) return found;
    }
    return completed[0] ?? items[0] ?? null;
  }, [items, selectedId, completed]);

  const activeMarkdown = selectedItem?.markdown ?? "";
  const llmStats = useMemo(() => estimateLlmStats(activeMarkdown), [activeMarkdown]);
  const sanitizedPreviewHtml = useMemo(
    () => (viewMode === "preview" && activeMarkdown ? renderSafeMarkdownHtml(activeMarkdown) : ""),
    [viewMode, activeMarkdown],
  );
  const highlightedLines = useMemo(
    () => (viewMode === "raw" && !editMode && activeMarkdown ? classifyMarkdownLines(activeMarkdown) : []),
    [viewMode, editMode, activeMarkdown],
  );

  return (
    <div className="workbench" data-testid="split-workbench">
      <div className="workbenchTopbar">
        <div className="workbenchSummary">
          <strong>
            {items.length} {items.length === 1 ? "arquivo" : "arquivos"}
          </strong>
          <span>
            {completed.length} {completed.length === 1 ? "convertido" : "convertidos"}
          </span>
        </div>

        <div className="workbenchToolbarActions">
          <button
            type="button"
            className="secondaryBtn"
            onClick={onAddMore}
            disabled={busy || zipping}
          >
            + Adicionar arquivos
          </button>

          {canConvert && (
            <button
              type="button"
              className="convertButton"
              onClick={onConvert}
              disabled={busy}
              data-testid="convert-button"
            >
              {busy ? "Convertendo…" : "Converter para Markdown"}
            </button>
          )}

          {completed.length >= 2 && (
            <button
              type="button"
              className="zipButton"
              onClick={onDownloadAllZip}
              disabled={busy || zipping}
              data-testid="download-zip-button"
            >
              {zipping ? "Criando ZIP…" : `Baixar ZIP (${completed.length})`}
            </button>
          )}

          <button
            type="button"
            className="dangerGhostBtn"
            onClick={onClearMemory}
            disabled={busy || zipping}
            data-testid="clear-memory-button"
            title="Revoga todos os blobs da sessão e limpa os buffers da memória"
          >
            Limpar Sessão e Memória
          </button>
        </div>
      </div>

      <ConversionOptionsDrawer
        options={options}
        onToggleOption={onToggleOption}
        open={optionsOpen}
        onToggleOpen={onToggleOptionsOpen}
        disabled={busy}
      />

      {ocrOrAdvanced.length > 0 && (
        <div className="ocrBanner" role="alert" data-testid="colab-ocr-banner">
          <div>
            <strong>
              {ocrOrAdvanced.some((i) => i.state === "ocr")
                ? "PDF digitalizado detectado — requer OCR"
                : ocrOrAdvanced.some((i) => i.state === "encrypted")
                  ? "PDF protegido por senha detectado"
                  : `${ocrOrAdvanced.length} ${ocrOrAdvanced.length === 1 ? "arquivo requer" : "arquivos requerem"} o ambiente avançado`}
            </strong>
            <p>
              Para PDFs escaneados (imagem sem camada de texto), arquivos criptografados ou documentos acima de 300 MB, abra o fluxo gratuito com OCR no Google Colab.
            </p>
          </div>
          <a href={colabUrl} target="_blank" rel="noopener noreferrer" className="colabCta">
            Abrir OCR no Colab ↗
          </a>
        </div>
      )}

      <div className="splitGrid">
        {/* Left Pane: Batch Queue Sidebar */}
        <aside className="queueSidebar" aria-label="Fila de arquivos">
          <div className="paneHeader">
            <span>FILA EM LOTE</span>
            <small>{items.length} itens</small>
          </div>

          <div className="fileList" role="list">
            {items.map((item) => {
              const badge = getStatusBadge(item);
              const isSelected = selectedItem?.id === item.id;
              const extension = getExt(item.file.name).slice(0, 4).toUpperCase();

              return (
                <article
                  key={item.id}
                  role="listitem"
                  className={`fileRow ${item.state === "done" ? "done" : ""} ${isSelected ? "selected" : ""}`}
                  onClick={() => onSelect(item.id)}
                >
                  <div className="typeBadge">{item.state === "done" ? "MD" : extension}</div>

                  <div className="fileMeta">
                    <div className="fileTitleRow">
                      <strong title={item.outputName || item.file.name}>
                        {item.state === "done" ? item.outputName : item.file.name}
                      </strong>
                      <span className={`statusPill tone-${badge.tone}`}>{badge.label}</span>
                    </div>

                    <span className="fileSubmeta">
                      {formatBytes(item.state === "done" && item.blob ? item.blob.size : item.file.size)}
                      {item.pageCount ? ` · ${item.pageCount} ${item.pageCount === 1 ? "pág." : "págs."}` : ""}
                      {item.error ? ` · ${item.error}` : ""}
                    </span>

                    {item.state === "converting" && (
                      <div
                        className="progress"
                        role="progressbar"
                        aria-valuenow={item.progress}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <i style={{ width: `${item.progress}%` }} />
                      </div>
                    )}
                  </div>

                  <div className="rowActions" onClick={(e) => e.stopPropagation()}>
                    {item.state === "done" && (
                      <>
                        <button
                          type="button"
                          className="miniBtn"
                          onClick={() => onCopy(item)}
                          title="Copiar Markdown"
                          aria-label={`Copiar ${item.outputName}`}
                        >
                          Copiar
                        </button>
                        <button
                          type="button"
                          className="downloadBtn"
                          onClick={() => onDownload(item)}
                          aria-label={`Baixar ${item.outputName}`}
                          data-testid={`download-md-${item.id}`}
                        >
                          Baixar
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="removeBtn"
                      onClick={() => onRemove(item.id)}
                      disabled={busy}
                      aria-label={`Remover ${item.file.name}`}
                    >
                      ×
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </aside>

        {/* Right Pane: Live Markdown Editor & Sanitized Rendered Preview */}
        <section className="previewPane" aria-label="Editor e visualização de Markdown">
          {selectedItem && selectedItem.state === "done" ? (
            <>
              <div className="previewToolbar">
                <div className="tabGroup" role="tablist" aria-label="Modo de visualização">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "raw"}
                    className={`tabBtn ${viewMode === "raw" ? "active" : ""}`}
                    onClick={() => setViewMode("raw")}
                    data-testid="tab-raw"
                  >
                    Markdown Bruto
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "preview"}
                    className={`tabBtn ${viewMode === "preview" ? "active" : ""}`}
                    onClick={() => setViewMode("preview")}
                    data-testid="tab-preview"
                  >
                    Visualização
                  </button>
                </div>

                <div className="llmStats" data-testid="llm-stats" title="Estimativa de tokens para LLMs">
                  <span>{llmStats.words.toLocaleString("pt-BR")} palavras</span>
                  <span>·</span>
                  <span>~{llmStats.estimatedTokens.toLocaleString("pt-BR")} tokens</span>
                </div>

                <div className="previewActions">
                  {viewMode === "raw" && (
                    <button
                      type="button"
                      className="miniBtn"
                      onClick={() => setEditMode((prev) => !prev)}
                      aria-pressed={editMode}
                    >
                      {editMode ? "Destaque" : "Editar"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="miniBtn"
                    onClick={() => onCopy(selectedItem)}
                    data-testid="copy-markdown-button"
                  >
                    Copiar
                  </button>
                  <button
                    type="button"
                    className="downloadBtn"
                    onClick={() => onDownload(selectedItem)}
                    data-testid="preview-download-button"
                  >
                    Baixar .md
                  </button>
                </div>
              </div>

              <div className="previewBody">
                {viewMode === "raw" ? (
                  editMode ? (
                    <textarea
                      className="markdownTextarea"
                      value={activeMarkdown}
                      onChange={(e) => onUpdateMarkdown(selectedItem.id, e.target.value)}
                      spellCheck={false}
                      aria-label="Editor de Markdown bruto"
                    />
                  ) : (
                    <div className="codeView" data-testid="raw-markdown-view">
                      {highlightedLines.map((line) => (
                        <div key={line.lineNumber} className={`codeLine kind-${line.kind}`}>
                          <span className="lineNum" aria-hidden="true">
                            {line.lineNumber}
                          </span>
                          <span className="lineText">{line.text || "\u00A0"}</span>
                        </div>
                      ))}
                    </div>
                  )
                ) : (
                  <div
                    className="renderedPreview"
                    data-testid="rendered-markdown-preview"
                    // Sanitized strictly via DOMPurify in renderSafeMarkdownHtml
                    dangerouslySetInnerHTML={{ __html: sanitizedPreviewHtml }}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="emptyPreviewState">
              <div className="emptyPreviewIcon" aria-hidden="true">
                M↓
              </div>
              {selectedItem?.state === "converting" ? (
                <>
                  <h3>Processando em segundo plano…</h3>
                  <p>
                    Extraindo estrutura, títulos, colunas e tabelas de <strong>{selectedItem.file.name}</strong> ({selectedItem.progress}%).
                  </p>
                </>
              ) : selectedItem?.state === "ocr" || selectedItem?.state === "encrypted" ? (
                <>
                  <h3>{selectedItem.state === "ocr" ? "Este PDF precisa de OCR" : "PDF criptografado"}</h3>
                  <p>{selectedItem.error}</p>
                  <a href={colabUrl} target="_blank" rel="noopener noreferrer" className="colabCta">
                    Continuar no Google Colab ↗
                  </a>
                </>
              ) : (
                <>
                  <h3>Pronto para converter</h3>
                  <p>
                    Clique em <strong>Converter para Markdown</strong> para processar seus arquivos localmente e visualizar o resultado aqui em tempo real.
                  </p>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
