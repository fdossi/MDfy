import type { Metadata } from "next";
import "./globals.css";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.counterapi.dev",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ") + ";";

export const metadata: Metadata = {
  title: "MDfy — Conversor para Markdown",
  description:
    "Converta documentos PDF, DOCX, XLSX, CSV e EPUB para Markdown 100% localmente no navegador, sem enviar seus arquivos para nenhum servidor.",
  other: {
    "codex-preview": "development",
  },
  icons: {
    icon: process.env.GITHUB_PAGES === "true" ? "/MDfy/favicon.svg" : "/favicon.svg",
    shortcut: process.env.GITHUB_PAGES === "true" ? "/MDfy/favicon.svg" : "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <meta httpEquiv="Content-Security-Policy" content={CONTENT_SECURITY_POLICY} />
        <meta name="referrer" content="no-referrer" />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
