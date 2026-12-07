"use client";

import {
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import JSZip from "jszip";
import {
  ConversionOptionsDrawer,
  MarkdownWorkbench,
  type QueueItem,
} from "./components/MarkdownWorkbench";
import { UsageStatsBar } from "./components/UsageStatsBar";
import { defaultCounterService, type CounterSource } from "./lib/counter-service";
import {
  convertFileLocally,
  DEFAULT_CONVERSION_OPTIONS,
  LOCAL_FORMATS,
  PdfExtractionError,
  reformatCachedPdf,
  terminatePdfWorker,
  type ConversionOptions,
} from "./local-converter";

const ACCEPTED_FORMATS = [
  "pdf",
  "docx",
  "doc",
  "xlsx",
  "xls",
  "csv",
  "epub",
  "mobi",
  "png",
  "jpg",
  "jpeg",
  "tif",
  "tiff",
  "djvu",
  "zip",
  "tar",
  "tgz",
];

const COLAB_URL =
  process.env.NEXT_PUBLIC_MDFY_COLAB_URL ||
  "https://colab.research.google.com/github/fdossi/mdfy-runtime/blob/main/colab/MDfy_Colab.ipynb";

const MAX_LOCAL_SIZE = 300 * 1024 * 1024;
const THEME_STORAGE_KEY = "mdfy_theme";

const getExt = (name: string) => name.toLowerCase().split(".").pop() || "";

interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "success" | "warn";
}

export default function Home() {
  const inputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const toastIdRef = useRef(0);

  const [items, setItems] = useState<QueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [notice, setNotice] = useState("");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const [options, setOptions] = useState<ConversionOptions>(DEFAULT_CONVERSION_OPTIONS);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [privacyInfoOpen, setPrivacyInfoOpen] = useState(false);

  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [visitors, setVisitors] = useState<number | null>(null);
  const [filesConverted, setFilesConverted] = useState<number | null>(null);
  const [counterSource, setCounterSource] = useState<CounterSource>("global");
  const [bumpKey, setBumpKey] = useState(0);

  const pushToast = useCallback((text: string, tone: ToastMessage["tone"] = "info") => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
    setLiveAnnouncement(text);
    setTimeout(() => {
      setToasts((prev) => prev.filter((toast) => toast.id !== id));
    }, 3400);
  }, []);

  const revokeAllObjectUrls = useCallback(() => {
    objectUrlsRef.current.forEach((url) => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked URLs
      }
    });
    objectUrlsRef.current.clear();
  }, []);

  // Initialize theme preference & anonymous counters on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "dark" || saved === "light") {
        setTheme(saved);
        document.documentElement.dataset.theme = saved;
      } else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
        setTheme("dark");
        document.documentElement.dataset.theme = "dark";
      }
    } catch {
      // Ignore storage access errors
    }

    let active = true;
    void defaultCounterService.initMetrics().then((snapshot) => {
      if (!active) return;
      setVisitors(snapshot.visitors);
      setFilesConverted(snapshot.filesConverted);
      setCounterSource(snapshot.source);
    });

    return () => {
      active = false;
      revokeAllObjectUrls();
      terminatePdfWorker();
    };
  }, [revokeAllObjectUrls]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "light" ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const addFiles = useCallback(
    (files: File[]) => {
      const valid: QueueItem[] = [];
      const rejected: string[] = [];

      files.forEach((file) => {
        const extension = getExt(file.name);
        if (!ACCEPTED_FORMATS.includes(extension)) {
          rejected.push(file.name);
          return;
        }
        const exceedsLimit = file.size > MAX_LOCAL_SIZE;
        const isLocal = LOCAL_FORMATS.has(extension);
        valid.push({
          id: `${file.name}-${file.size}-${file.lastModified}`,
          file,
          state: exceedsLimit || !isLocal ? "advanced" : "ready",
          progress: 0,
          error: exceedsLimit
            ? "Arquivo acima de 300 MB: use o Google Colab."
            : !isLocal
              ? "Formato compatível via Google Colab."
              : undefined,
        });
      });

      if (valid.length) {
        setItems((previous) => {
          const uniqueNew = valid.filter(
            (candidate) => !previous.some((existing) => existing.id === candidate.id),
          );
          if (uniqueNew.length && !selectedId) {
            setSelectedId(uniqueNew[0].id);
          }
          return [...previous, ...uniqueNew];
        });
        setLiveAnnouncement(
          `${valid.length} ${valid.length === 1 ? "arquivo adicionado" : "arquivos adicionados"} à fila.`,
        );
      }

      setNotice(rejected.length ? `Formato não compatível: ${rejected.join(", ")}.` : "");
    },
    [selectedId],
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(event.target.files || []));
    event.target.value = "";
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDrag(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  const handleDropZoneKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      inputRef.current?.click();
    }
  };

  const triggerBlobDownload = useCallback((blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    objectUrlsRef.current.add(url);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => {
      if (objectUrlsRef.current.has(url)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(url);
      }
    }, 1500);
  }, []);

  const convertQueue = useCallback(async () => {
    const targets = items.filter((item) => item.state === "ready" || item.state === "error");
    if (!targets.length) return;

    setBusy(true);
    setNotice("");
    setLiveAnnouncement("Iniciando conversão local dos arquivos.");

    let convertedNow = 0;

    for (const item of targets) {
      if (!LOCAL_FORMATS.has(getExt(item.file.name))) {
        setItems((all) =>
          all.map((curr) =>
            curr.id === item.id
              ? { ...curr, state: "advanced", progress: 0, error: "Formato compatível via Google Colab." }
              : curr,
          ),
        );
        continue;
      }

      setItems((all) =>
        all.map((curr) =>
          curr.id === item.id
            ? { ...curr, state: "converting", progress: 8, error: undefined, errorCode: undefined }
            : curr,
        ),
      );

      try {
        const result = await convertFileLocally({
          file: item.file,
          options,
          onProgress: ({ progress, totalPages }) => {
            setItems((all) =>
              all.map((curr) =>
                curr.id === item.id
                  ? {
                      ...curr,
                      progress,
                      pageCount: totalPages ?? curr.pageCount,
                    }
                  : curr,
              ),
            );
          },
        });

        const outputName = `${item.file.name.replace(/\.[^.]+$/, "")}.md`;
        setItems((all) =>
          all.map((curr) =>
            curr.id === item.id
              ? {
                  ...curr,
                  state: "done",
                  progress: 100,
                  markdown: result.markdown,
                  blob: result.blob,
                  outputName,
                  pageCount: result.pageCount,
                  metadata: result.metadata,
                  cachedPages: result.cachedPages,
                  error: undefined,
                }
              : curr,
          ),
        );
        setSelectedId(item.id);
        convertedNow += 1;

        // Increment anonymous counter strictly by +1 (zero document metadata sent)
        void defaultCounterService.incrementConvertedFiles().then((updated) => {
          setFilesConverted(updated.count);
          setCounterSource(updated.source);
          setBumpKey((k) => k + 1);
        });
      } catch (error) {
        if (error instanceof PdfExtractionError) {
          const nextState =
            error.code === "SCANNED_PDF"
              ? "ocr"
              : error.code === "ENCRYPTED_PDF"
                ? "encrypted"
                : "advanced";
          setItems((all) =>
            all.map((curr) =>
              curr.id === item.id
                ? {
                    ...curr,
                    state: nextState,
                    progress: 0,
                    pageCount: error.pageCount ?? curr.pageCount,
                    error: error.message,
                    errorCode: error.code,
                  }
                : curr,
            ),
          );
          setSelectedId(item.id);
        } else {
          setItems((all) =>
            all.map((curr) =>
              curr.id === item.id
                ? {
                    ...curr,
                    state: "advanced",
                    progress: 0,
                    error:
                      error instanceof Error
                        ? error.message
                        : "Este arquivo requer o conversor avançado.",
                  }
                : curr,
            ),
          );
        }
      }
    }

    setBusy(false);
    if (convertedNow > 0) {
      pushToast(
        `${convertedNow} ${convertedNow === 1 ? "arquivo convertido" : "arquivos convertidos"} localmente.`,
        "success",
      );
    }
  }, [items, options, pushToast]);

  const handleToggleOption = useCallback(
    (key: keyof ConversionOptions) => {
      const nextOptions: ConversionOptions = {
        ...options,
        [key]: !options[key],
      };
      setOptions(nextOptions);

      // Live re-apply options to already-converted files without incrementing global counter
      const doneItems = items.filter((item) => item.state === "done");
      if (!doneItems.length) return;

      void Promise.all(
        doneItems.map(async (item) => {
          try {
            if (item.cachedPages && item.metadata) {
              const reformatted = reformatCachedPdf(item.cachedPages, item.metadata, nextOptions);
              return { id: item.id, markdown: reformatted.markdown, blob: reformatted.blob };
            }
            const reconverted = await convertFileLocally({
              file: item.file,
              options: nextOptions,
            });
            return { id: item.id, markdown: reconverted.markdown, blob: reconverted.blob };
          } catch {
            return null;
          }
        }),
      ).then((updates) => {
        const byId = new Map(
          updates
            .filter((entry): entry is { id: string; markdown: string; blob: Blob } => Boolean(entry))
            .map((entry) => [entry.id, entry]),
        );
        if (!byId.size) return;
        setItems((all) =>
          all.map((curr) => {
            const updated = byId.get(curr.id);
            return updated ? { ...curr, markdown: updated.markdown, blob: updated.blob } : curr;
          }),
        );
      });
    },
    [items, options],
  );

  const handleUpdateMarkdown = useCallback((id: string, nextMarkdown: string) => {
    const blob = new Blob([nextMarkdown], { type: "text/markdown;charset=utf-8" });
    setItems((all) =>
      all.map((curr) => (curr.id === id ? { ...curr, markdown: nextMarkdown, blob } : curr)),
    );
  }, []);

  const handleDownloadSingle = useCallback(
    (item: QueueItem) => {
      if (!item.blob) return;
      const name = item.outputName || "arquivo.md";
      triggerBlobDownload(item.blob, name);
      pushToast(`Download iniciado: ${name}`, "success");
    },
    [pushToast, triggerBlobDownload],
  );

  const handleCopyMarkdown = useCallback(
    async (item: QueueItem) => {
      if (!item.markdown) return;
      try {
        await navigator.clipboard.writeText(item.markdown);
        pushToast(`Markdown de ${item.outputName || item.file.name} copiado!`, "success");
      } catch {
        pushToast("Não foi possível acessar a área de transferência.", "warn");
      }
    },
    [pushToast],
  );

  const handleDownloadAllZip = useCallback(async () => {
    const converted = items.filter(
      (item): item is QueueItem & { blob: Blob } => item.state === "done" && Boolean(item.blob),
    );
    if (!converted.length) return;

    setZipping(true);
    setNotice("");
    try {
      const zip = new JSZip();
      const usedNames = new Set<string>();

      const uniqueName = (raw: string) => {
        const safe = raw.replace(/^[/\\]+/, "").replace(/[<>:"|?*]/g, "-") || "arquivo.md";
        if (!usedNames.has(safe)) {
          usedNames.add(safe);
          return safe;
        }
        const dot = safe.lastIndexOf(".");
        const stem = dot > 0 ? safe.slice(0, dot) : safe;
        const suffix = dot > 0 ? safe.slice(dot) : "";
        let index = 2;
        while (usedNames.has(`${stem}-${index}${suffix}`)) index++;
        const finalName = `${stem}-${index}${suffix}`;
        usedNames.add(finalName);
        return finalName;
      };

      for (const item of converted) {
        zip.file(
          uniqueName(item.outputName || `${item.file.name.replace(/\.[^.]+$/, "")}.md`),
          item.blob,
        );
      }

      const zipBlob = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });
      const zipFileName = `mdfy-markdown-${new Date().toISOString().slice(0, 10)}.zip`;
      triggerBlobDownload(zipBlob, zipFileName);
      pushToast(`ZIP exportado com ${converted.length} arquivos.`, "success");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `Não foi possível criar o ZIP: ${error.message}`
          : "Não foi possível criar o ZIP.",
      );
    } finally {
      setZipping(false);
    }
  }, [items, pushToast, triggerBlobDownload]);

  const handleRemoveItem = useCallback(
    (id: string) => {
      setItems((all) => {
        const next = all.filter((item) => item.id !== id);
        if (selectedId === id) {
          setSelectedId(next[0]?.id ?? null);
        }
        return next;
      });
    },
    [selectedId],
  );

  const handleClearMemory = useCallback(() => {
    revokeAllObjectUrls();
    terminatePdfWorker();
    setItems([]);
    setSelectedId(null);
    setNotice("");
    pushToast("Sessão encerrada, blobs revogados e memória liberada.", "info");
  }, [pushToast, revokeAllObjectUrls]);

  const hasWorkspace = items.length > 0;
  const acceptedString = useMemo(
    () => ACCEPTED_FORMATS.map((ext) => `.${ext}`).join(","),
    [],
  );

  return (
    <main>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveAnnouncement}
      </div>

      <header className="topbar">
        <a className="brand" href="#inicio">
          <span className="brandMark" aria-hidden="true">
            M↓
          </span>
          <span>MDfy</span>
        </a>

        <nav aria-label="Navegação principal">
          <a href="#formatos">Formatos</a>
          <a href="#recursos">Recursos</a>
          <a href="#privacidade">Privacidade</a>
        </nav>

        <div className="topbarRight">
          <button
            type="button"
            className="themeToggle"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Ativar tema escuro" : "Ativar tema claro"}
            title={theme === "light" ? "Tema escuro" : "Tema claro"}
            data-testid="theme-toggle"
          >
            <span aria-hidden="true">{theme === "light" ? "☾" : "☀"}</span>
          </button>

          <a
            className="githubLink"
            href={COLAB_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Abrir no Colab ↗
          </a>
        </div>
      </header>

      <section
        className={`hero ${hasWorkspace ? "heroExpanded" : ""}`}
        id="inicio"
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDrag(false);
        }}
        onDrop={handleDrop}
      >
        <div className="heroMetaStrip">
          <span className="eyebrow">CONVERSOR GRATUITO E OPEN SOURCE</span>
          <button
            type="button"
            className="privacyBadge"
            onClick={() => setPrivacyInfoOpen((prev) => !prev)}
            aria-expanded={privacyInfoOpen}
            data-testid="privacy-badge"
          >
            <span className="liveDot" aria-hidden="true" />
            Processamento 100% Local • Zero Upload
          </button>
        </div>

        {privacyInfoOpen && (
          <div className="privacyPopover" role="note">
            <strong>Garantia de zero upload:</strong> seus PDFs, planilhas e documentos permanecem
            estritamente na memória RAM do navegador via Web Worker. A única requisição externa
            opcional é o incremento numérico anônimo em <code>api.counterapi.dev</code> — sem nomes
            de arquivo, tamanhos, tipos ou identificadores pessoais.
          </div>
        )}

        <h1>Converta arquivos para Markdown</h1>
        <p className="heroLead">
          Transforme PDFs, planilhas, documentos e e-books em arquivos <code>.md</code> limpos,
          estruturados com títulos, colunas e tabelas, prontos para GitHub e LLMs.
        </p>

        <UsageStatsBar
          visitors={visitors}
          filesConverted={filesConverted}
          source={counterSource}
          bumpKey={bumpKey}
        />

        <input
          ref={inputRef}
          type="file"
          multiple
          accept={acceptedString}
          onChange={handleFileInputChange}
          hidden
          data-testid="file-input"
        />

        <div className={`converterCard ${hasWorkspace ? "converterCardWide" : ""} ${drag ? "cardDragging" : ""}`}>
          {!hasWorkspace ? (
            <>
              <div
                className={`dropZone ${drag ? "dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={handleDrop}
                onClick={() => inputRef.current?.click()}
                role="button"
                tabIndex={0}
                aria-label="Selecionar ou arrastar arquivos para converter em Markdown"
                onKeyDown={handleDropZoneKeyDown}
                data-testid="dropzone"
              >
                <div className="fileIcon" aria-hidden="true">
                  ≡
                </div>
                <h2>Envie seus arquivos</h2>
                <p>Arraste e solte aqui ou selecione no seu dispositivo</p>
                <button
                  className="chooseButton"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    inputRef.current?.click();
                  }}
                >
                  Selecionar arquivos
                </button>
                <small>Até 300 MB localmente em Web Worker · arquivos maiores ou OCR via Google Colab</small>
              </div>

              <div className="preUploadOptions">
                <ConversionOptionsDrawer
                  options={options}
                  onToggleOption={handleToggleOption}
                  open={optionsOpen}
                  onToggleOpen={() => setOptionsOpen((prev) => !prev)}
                />
              </div>
            </>
          ) : (
            <MarkdownWorkbench
              items={items}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onRemove={handleRemoveItem}
              onDownload={handleDownloadSingle}
              onCopy={(item) => void handleCopyMarkdown(item)}
              onUpdateMarkdown={handleUpdateMarkdown}
              onConvert={() => void convertQueue()}
              onDownloadAllZip={() => void handleDownloadAllZip()}
              onClearMemory={handleClearMemory}
              onAddMore={() => inputRef.current?.click()}
              options={options}
              onToggleOption={handleToggleOption}
              optionsOpen={optionsOpen}
              onToggleOptionsOpen={() => setOptionsOpen((prev) => !prev)}
              busy={busy}
              zipping={zipping}
              colabUrl={COLAB_URL}
            />
          )}

          {notice && (
            <div className="notice" role="alert">
              {notice}
            </div>
          )}
        </div>
      </section>

      <section className="features" id="recursos">
        <article>
          <span aria-hidden="true">◎</span>
          <h3>Motor PDF em Web Worker</h3>
          <p>
            Processamento paralelo fora da thread principal com limpeza de memória por página para
            arquivos de até 300 MB sem travar o navegador.
          </p>
        </article>
        <article>
          <span aria-hidden="true">▦</span>
          <h3>Leitura sensível ao layout</h3>
          <p>
            Detecta hierarquia de títulos, múltiplas colunas acadêmicas, tabelas alinhadas, listas,
            negrito/itálico e links, removendo cabeçalhos repetidos.
          </p>
        </article>
        <article>
          <span aria-hidden="true">↻</span>
          <h3>Editor, prévia e lote ZIP</h3>
          <p>
            Revise o Markdown bruto com estimativa de tokens para LLMs, visualize o resultado
            sanitizado com DOMPurify ou baixe tudo em um único ZIP.
          </p>
        </article>
      </section>

      <section className="formats" id="formatos">
        <div>
          <span>FORMATOS COMPATÍVEIS</span>
          <h2>Um fluxo simples para diversos arquivos</h2>
          <p>
            Conversão direta no navegador para PDF, DOCX, XLSX, CSV e EPUB, com encaminhamento
            automático para o fluxo OCR no Google Colab quando o PDF é digitalizado ou protegido.
          </p>
        </div>
        <div className="formatTags">
          {ACCEPTED_FORMATS.map((format) => (
            <b key={format} className={LOCAL_FORMATS.has(format) ? "localTag" : ""}>
              {format.toUpperCase()}
            </b>
          ))}
        </div>
      </section>

      <footer id="privacidade">
        <div>
          <a className="brand" href="#inicio">
            <span className="brandMark" aria-hidden="true">
              M↓
            </span>
            <span>MDfy</span>
          </a>
          <p>Conversor aberto e privado de arquivos para Markdown.</p>
        </div>
        <div>
          <strong>Privacidade por padrão • Zero Upload</strong>
          <p>
            Todos os bytes dos seus documentos ficam exclusivamente na RAM local e são descartados
            ao clicar em Limpar Sessão e Memória. Apenas contadores numéricos anônimos consultam{" "}
            <code>api.counterapi.dev</code>.
          </p>
        </div>
        <div className="footerRight">
          <UsageStatsBar
            visitors={visitors}
            filesConverted={filesConverted}
            source={counterSource}
            bumpKey={bumpKey}
            compact
          />
          <a
            href="https://github.com/fdossi/MDfy"
            target="_blank"
            rel="noopener noreferrer"
          >
            Ver código no GitHub ↗
          </a>
        </div>
      </footer>

      {toasts.length > 0 && (
        <div className="toastStack" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className={`toast toast-${toast.tone}`} role="status">
              {toast.text}
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
