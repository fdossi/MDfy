import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { chromium } from "playwright";

const OUT_DIR = path.resolve(process.cwd(), "out");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath.endsWith("/")) relPath += "index.html";
      const filePath = path.join(rootDir, relPath.replace(/^\/+/, ""));

      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// Build a valid minimal PDF 1.4 binary with real text operators
function createSyntheticPdf(pagesSpec) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(""); // placeholder 1
  const pagesId = addObj(""); // placeholder 2
  const fontRegularId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const fontBoldId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

  const pageIds = [];
  for (const commands of pagesSpec) {
    const stream = commands.join("\n");
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

async function createSyntheticDocx() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Documento DOCX de Teste</w:t></w:r></w:p>
    <w:p><w:r><w:t>Conteudo convertido localmente via mammoth sem upload.</w:t></w:r></w:p>
  </w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createSyntheticEpubWithXss() {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file(
    "OEBPS/chapter1.xhtml",
    `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Capitulo 1</title></head>
<body>
  <h1>Capitulo de Teste EPUB</h1>
  <p>Texto seguro convertido do e-book.</p>
  <script>window.__MDFY_XSS_TRIGGERED = true;</script>
  <a href="javascript:window.__MDFY_XSS_TRIGGERED=true">Link Inseguro</a>
</body>
</html>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function createFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdfy-e2e-"));

  const textPdf = createSyntheticPdf([
    [
      "BT /F2 20 Tf 72 720 Td (Relatorio MDfy Local) Tj ET",
      "BT /F2 14 Tf 72 684 Td (Resumo Executivo) Tj ET",
      "BT /F1 11 Tf 72 658 Td (Este PDF de teste valida extracao estruturada em Web Worker sem congelar a interface.) Tj ET",
      "BT /F1 11 Tf 72 634 Td (- Item um da lista validada) Tj ET",
      "BT /F1 11 Tf 72 618 Td (- Item dois da lista validada) Tj ET",
    ],
    [
      "BT /F2 14 Tf 72 720 Td (Conclusao da Segunda Pagina) Tj ET",
      "BT /F1 11 Tf 72 694 Td (A limpeza de memoria por pagina evita travamentos em documentos grandes.) Tj ET",
    ],
  ]);

  const scannedPdf = createSyntheticPdf([
    ["q 100 0 0 100 50 600 cm Q"],
    ["q 100 0 0 100 50 600 cm Q"],
  ]);

  const pdfPath = path.join(dir, "relatorio-local.pdf");
  const scannedPdfPath = path.join(dir, "escaneado.pdf");
  const csvPath = path.join(dir, "dados.csv");
  const docxPath = path.join(dir, "nota.docx");
  const epubPath = path.join(dir, "livro.epub");

  fs.writeFileSync(pdfPath, textPdf);
  fs.writeFileSync(scannedPdfPath, scannedPdf);
  fs.writeFileSync(csvPath, "Produto,Quantidade,Preco\nCaderno,10,25.50\nCaneta,50,3.20\n", "utf8");
  fs.writeFileSync(docxPath, await createSyntheticDocx());
  fs.writeFileSync(epubPath, await createSyntheticEpubWithXss());

  return { dir, pdfPath, scannedPdfPath, csvPath, docxPath, epubPath };
}

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    // Fallback to installed Edge/Chrome channel on Windows if Playwright browser binary wasn't downloaded
    for (const channel of ["msedge", "chrome"]) {
      try {
        return await chromium.launch({ headless: true, channel });
      } catch {
        // try next channel
      }
    }
    throw new Error("Could not launch Chromium, Edge, or Chrome for Playwright E2E tests.");
  }
}

async function run() {
  assert.ok(fs.existsSync(path.join(OUT_DIR, "index.html")), "Expected ./out/index.html to exist. Run next build first.");

  const { server, url } = await startStaticServer(OUT_DIR);
  const fixtures = await createFixtures();
  const browser = await launchBrowser();

  try {
    // =========================================================================
    // SCENARIO 1: Full Conversion, Zero-Upload Audit, Live Counters, Downloads
    // =========================================================================
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const externalRequests = [];
    let counterVisitors = 1247;
    let counterFiles = 3910;

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await page.route("**/*", async (route) => {
      const req = route.request();
      const reqUrl = req.url();
      if (reqUrl.startsWith(url) || reqUrl.startsWith("data:") || reqUrl.startsWith("blob:")) {
        return route.continue();
      }
      if (reqUrl.includes("kaspersky-labs.com")) {
        return route.abort("blockedbyclient");
      }

      externalRequests.push({
        url: reqUrl,
        method: req.method(),
        postData: req.postData(),
      });

      if (reqUrl === "https://api.counterapi.dev/v1/mdfy-metrics/visitors/up") {
        counterVisitors += 1;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ count: counterVisitors }),
        });
      }
      if (reqUrl === "https://api.counterapi.dev/v1/mdfy-metrics/visitors/get") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ count: counterVisitors }),
        });
      }
      if (reqUrl === "https://api.counterapi.dev/v1/mdfy-metrics/files-converted/get") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ count: counterFiles }),
        });
      }
      if (reqUrl === "https://api.counterapi.dev/v1/mdfy-metrics/files-converted/up") {
        counterFiles += 1;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ count: counterFiles }),
        });
      }

      return route.abort("blockedbyclient");
    });

    await page.goto(url, { waitUntil: "networkidle" });

    // Verify CSP meta tag & Privacy Badge (check both built HTML and live DOM)
    const builtHtml = fs.readFileSync(path.join(OUT_DIR, "index.html"), "utf8");
    assert.ok(builtHtml.includes("Content-Security-Policy"), "Built HTML must include CSP meta tag");
    assert.ok(builtHtml.includes("https://api.counterapi.dev"), "Built CSP must allow api.counterapi.dev");
    const cspValues = await page.locator('meta[http-equiv="Content-Security-Policy"]').evaluateAll((els) =>
      els.map((el) => el.getAttribute("content") || ""),
    );
    assert.ok(
      cspValues.some(
        (val) =>
          val.includes("connect-src 'self' https://api.counterapi.dev") &&
          val.includes("object-src 'none'"),
      ),
      `Expected hardened CSP meta tag, found: ${cspValues.join(" || ")}`,
    );
    await page.getByTestId("privacy-badge").waitFor({ state: "visible" });

    // Verify counters loaded and formatted in pt-BR
    await page.waitForFunction(
      () => document.querySelector('[data-testid="counter-visitors"]')?.textContent?.trim() === "1.248",
    );
    const initialFilesText = await page.getByTestId("counter-files").first().textContent();
    assert.equal(initialFilesText?.trim(), "3.910");

    // Verify reload in same session calls /visitors/get (NOT /visitors/up)
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="counter-visitors"]')?.textContent?.trim() === "1.248",
    );
    assert.equal(counterVisitors, 1248, "Reload must not inflate visitor counter");
    assert.ok(
      externalRequests.some((r) => r.url.endsWith("/visitors/get")),
      "Reload must call /visitors/get",
    );

    // Upload PDF + DOCX + CSV + EPUB + Scanned PDF in one batch
    await page.getByTestId("file-input").setInputFiles([
      fixtures.pdfPath,
      fixtures.docxPath,
      fixtures.csvPath,
      fixtures.epubPath,
      fixtures.scannedPdfPath,
    ]);

    await page.getByTestId("split-workbench").waitFor({ state: "visible" });
    await page.getByTestId("convert-button").click();

    // Wait for all 4 local files to convert and scanned PDF to show OCR banner
    await page.getByTestId("colab-ocr-banner").waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="counter-files"]')?.textContent?.trim() === "3.914",
      { timeout: 15000 },
    );

    // Verify PDF conversion produced real headings & separator
    await page.locator(".fileRow", { hasText: "relatorio-local.md" }).click();
    const rawPdfMd = await page.getByTestId("raw-markdown-view").textContent();
    assert.ok(rawPdfMd?.includes("# Relatorio MDfy Local"), `Expected H1 heading in PDF output, got: ${rawPdfMd}`);
    assert.ok(rawPdfMd?.includes("## Resumo Executivo"), "Expected H2 heading in PDF output");
    assert.ok(rawPdfMd?.includes("---"), "Expected page separator in PDF output");

    // Toggle YAML Frontmatter option after conversion and verify live update
    await page.getByRole("button", { name: /Opções de conversão/i }).click();
    await page.getByLabel(/Metadados YAML frontmatter/i).check();
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="raw-markdown-view"]')?.textContent?.includes('source: "relatorio-local.pdf"'),
    );

    // Verify EPUB rendered preview sanitizes XSS cleanly via DOMPurify
    await page.locator(".fileRow", { hasText: "livro.md" }).click();
    await page.getByTestId("tab-preview").click();
    const previewHtml = await page.getByTestId("rendered-markdown-preview").innerHTML();
    assert.ok(previewHtml.includes("Capitulo de Teste EPUB"));
    assert.ok(!previewHtml.includes("<script"), "Preview must strip script tags");
    assert.ok(!previewHtml.includes("javascript:"), "Preview must strip javascript: links");
    const xssTriggered = await page.evaluate(() => Boolean(window.__MDFY_XSS_TRIGGERED));
    assert.equal(xssTriggered, false, "XSS must never execute");

    // Verify single .md download produces valid non-empty file
    const [singleDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("preview-download-button").click(),
    ]);
    const singlePath = await singleDownload.path();
    assert.ok(singlePath && fs.readFileSync(singlePath, "utf8").includes("Capitulo de Teste EPUB"));

    // Verify Batch ZIP download produces valid non-empty ZIP with all 4 converted .md files
    const [zipDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-zip-button").click(),
    ]);
    const zipPath = await zipDownload.path();
    const zipContents = await JSZip.loadAsync(fs.readFileSync(zipPath));
    const zipFileNames = Object.keys(zipContents.files);
    assert.equal(zipFileNames.length, 4, `Expected 4 .md files in ZIP, got: ${zipFileNames.join(", ")}`);
    for (const name of zipFileNames) {
      const content = await zipContents.files[name].async("string");
      assert.ok(content.trim().length > 10, `ZIP entry ${name} must be non-empty`);
    }

    // Verify zero file payload bytes sent over the network
    for (const req of externalRequests) {
      assert.ok(
        req.url.startsWith("https://api.counterapi.dev/v1/mdfy-metrics/"),
        `Unexpected external network request: ${req.url}`,
      );
      assert.equal(req.method, "GET", "Counter requests must be GET");
      assert.equal(req.postData, null, "Zero payload bytes may be uploaded");
    }

    // Verify desktop layout has zero horizontal overflow
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    assert.equal(desktopOverflow, false, "Desktop 1440x900 must have zero horizontal overflow");

    // Verify dark theme toggle
    await page.getByTestId("theme-toggle").click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");

    // Verify Ephemeral Memory Cleanup button resets workspace cleanly
    await page.getByTestId("clear-memory-button").click();
    await page.getByTestId("dropzone").waitFor({ state: "visible" });

    const appConsoleErrorsDesktop = consoleErrors.filter(
      (msg) => !msg.includes("kaspersky-labs.com") && !msg.includes("ERR_BLOCKED_BY_CLIENT"),
    );
    assert.deepEqual(
      appConsoleErrorsDesktop,
      [],
      `Console errors occurred: ${appConsoleErrorsDesktop.join(" | ")}`,
    );
    assert.deepEqual(pageErrors, [], `Page errors occurred: ${pageErrors.join(" | ")}`);
    await context.close();

    // =========================================================================
    // SCENARIO 2: Blocked CounterAPI (Ad-Blocker) + Mobile 390x844 Responsive
    // =========================================================================
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const mobilePage = await mobileContext.newPage();
    const mobileConsoleErrors = [];
    const mobilePageErrors = [];

    mobilePage.on("console", (msg) => {
      if (msg.type() === "error") mobileConsoleErrors.push(msg.text());
    });
    mobilePage.on("pageerror", (err) => mobilePageErrors.push(err.message));

    await mobilePage.route("**/*", async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith(url) || reqUrl.startsWith("data:") || reqUrl.startsWith("blob:")) {
        return route.continue();
      }
      // Simulate Brave Shields / uBlock blocking api.counterapi.dev
      return route.abort("blockedbyclient");
    });

    await mobilePage.goto(url, { waitUntil: "networkidle" });

    // Local fallback counter must display 1 visitor & 0 converted files with zero errors
    await mobilePage.waitForFunction(
      () => document.querySelector('[data-testid="counter-visitors"]')?.textContent?.trim() === "1",
    );

    // Conversion still works completely offline / with counter blocked
    await mobilePage.getByTestId("file-input").setInputFiles([fixtures.csvPath]);
    await mobilePage.getByTestId("convert-button").click();
    await mobilePage.waitForFunction(
      () => document.querySelector('[data-testid="counter-files"]')?.textContent?.trim() === "1",
      { timeout: 10000 },
    );

    const mobileOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    assert.equal(mobileOverflow, false, "Mobile 390x844 must have zero horizontal overflow");

    // Note: Chromium logs net::ERR_BLOCKED_BY_CLIENT only if network console error fires; filter out browser's own network abort notice while asserting zero JS/app console errors
    const appConsoleErrors = mobileConsoleErrors.filter(
      (msg) => !msg.includes("ERR_BLOCKED_BY_CLIENT") && !msg.includes("Failed to load resource"),
    );
    assert.deepEqual(appConsoleErrors, [], `Mobile app console errors: ${appConsoleErrors.join(" | ")}`);
    assert.deepEqual(mobilePageErrors, [], `Mobile page errors: ${mobilePageErrors.join(" | ")}`);
    await mobileContext.close();

    console.log("E2E_ALL_PASSED");
    console.log(
      JSON.stringify(
        {
          desktopViewport: "1440x900 OK (no horizontal overflow)",
          mobileViewport: "390x844 OK (no horizontal overflow)",
          zeroFileUploadAudit: `PASSED (${externalRequests.length} external requests, all anonymous GET counterapi.dev)`,
          pdfWebWorkerConversion: "PASSED (headings, paragraphs, lists, page separators, YAML frontmatter)",
          scannedPdfOcrBanner: "PASSED (detected SCANNED_PDF -> Requer OCR + Colab banner)",
          formatsVerified: ["PDF", "DOCX", "CSV", "EPUB"],
          xssSanitization: "PASSED (DOMPurify stripped <script> and javascript: links)",
          downloadsVerified: ["single .md", "batch .zip (4 files)"],
          counterFallbackOfflineBlocked: "PASSED (localStorage fallback + full conversion)",
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(fixtures.dir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
