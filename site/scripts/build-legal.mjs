// Publishes the legal documents as static pages on the site.
//
// LICENSE, PRIVACY.md and TERMS.md live in the source repository, which is
// private, so linking visitors at blob URLs 404s for everyone. This script
// renders them to `site/public/{license,privacy,terms}.html` and Vite copies
// those into the build. The documents stay the single source of truth: edit the
// Markdown at the repo root and rerun the build.
//
// Markdown is rendered by `marked` (GFM) rather than a hand-rolled parser, and
// the result is checked for leftover Markdown syntax so an edit to the legal
// text fails the build instead of publishing a mangled page.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const outDir = join(here, "..", "public");

const escapeHtml = (value) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// In-repo document names become their published pages.
const linkTargets = {
  "./LICENSE": "/license.html",
  LICENSE: "/license.html",
  "./PRIVACY.md": "/privacy.html",
  "PRIVACY.md": "/privacy.html",
  "./TERMS.md": "/terms.html",
  "TERMS.md": "/terms.html",
};

function rewriteDocLinks(html) {
  return html.replace(/href="([^"]+)"/g, (match, href) =>
    Object.hasOwn(linkTargets, href) ? `href="${linkTargets[href]}"` : match,
  );
}

const markdown = new Marked({ gfm: true, breaks: false });

function renderMarkdown(source) {
  return rewriteDocLinks(markdown.parse(source)).trim();
}

/**
 * Fails the build on Markdown that did not turn into HTML: an unsupported
 * construct or a broken document must never reach the published legal text.
 */
function assertRendered(name, html) {
  const leftovers = [
    ["an unconverted link", /\]\(/],
    ["unconverted bold text", /\*\*/],
    ["a raw heading marker", /(^|\n)\s*#{1,6}\s/],
    ["a raw table row", /(^|\n)\s*\|/],
    ["a raw list item", /(^|\n)\s*[-*]\s+\S/],
  ];
  for (const [label, pattern] of leftovers) {
    if (pattern.test(html)) {
      throw new Error(`build-legal: ${name} still contains ${label}; fix the document or the renderer`);
    }
  }
  if (html.replace(/<[^>]+>/g, "").trim().length < 500) {
    throw new Error(`build-legal: ${name} rendered almost no text; refusing to publish it`);
  }
}

const styles = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#400d01;color:#e4e1ee;font:15px/1.7 "Geist","Inter",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:760px;margin:0 auto;padding:48px 24px 72px}
header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:12px;border-bottom:1px solid rgba(228,225,238,.16);padding-bottom:18px;margin-bottom:36px}
.brand{font-size:17px;font-weight:600;color:#e4e1ee;text-decoration:none}
.back{font:13px/1.5 ui-monospace,"SF Mono",Menlo,monospace;color:rgba(228,225,238,.74);text-decoration:none}
.back:hover{color:#e19d82}
h1{font-size:clamp(2rem,4vw,2.6rem);line-height:1.05;letter-spacing:-.03em;margin:0 0 28px}
h2{font-size:1.25rem;line-height:1.25;margin:36px 0 12px}
h3{font-size:1.05rem;line-height:1.3;margin:28px 0 10px}
p,li{color:rgba(228,225,238,.86)}
a{color:#e19d82}
code{font:13px/1.5 ui-monospace,"SF Mono",Menlo,monospace;background:rgba(228,225,238,.08);padding:1px 5px;border-radius:5px}
ul{padding-left:22px}
table{width:100%;border-collapse:collapse;margin:18px 0;font-size:14px}
th,td{text-align:left;padding:9px 12px;border:1px solid rgba(228,225,238,.16);vertical-align:top;overflow-wrap:anywhere}
th{background:rgba(228,225,238,.06);font-weight:600}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.65 ui-monospace,"SF Mono",Menlo,monospace;background:rgba(228,225,238,.05);border:1px solid rgba(228,225,238,.16);border-radius:14px;padding:20px}
footer{margin-top:48px;padding-top:20px;border-top:1px solid rgba(228,225,238,.16);font:13px/1.5 ui-monospace,"SF Mono",Menlo,monospace;color:rgba(228,225,238,.6)}
footer a{color:inherit}
footer a:hover{color:#e19d82}
`.trim();

function page({ title, description, body }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} · Neritium</title>
    <meta name="description" content="${description}" />
    <style>${styles}</style>
  </head>
  <body>
    <div class="wrap">
      <header>
        <a class="brand" href="/">Neritium</a>
        <a class="back" href="/">← back to the site</a>
      </header>
      <main>
${body}
      </main>
      <footer>
        <p>
          neritium · <a href="/license.html">license</a> ·
          <a href="/privacy.html">privacy</a> · <a href="/terms.html">terms</a>
        </p>
      </footer>
    </div>
  </body>
</html>
`;
}

const read = (name) => readFileSync(join(repoRoot, name), "utf8");

const licenseText = read("LICENSE").replace(/\r\n/g, "\n").trimEnd();
const privacyBody = renderMarkdown(read("PRIVACY.md"));
const termsBody = renderMarkdown(read("TERMS.md"));

assertRendered("PRIVACY.md", privacyBody);
assertRendered("TERMS.md", termsBody);

const documents = [
  {
    file: "license.html",
    title: "License",
    description:
      "The Neritium Proprietary & Non-Commercial License: what personal use allows and what it does not.",
    body: `<h1>License</h1>
<p>Neritium is proprietary software, distributed as compiled binaries only, signed where the platform requires it. The full license text follows.</p>
<pre>${escapeHtml(licenseText)}</pre>`,
  },
  {
    file: "privacy.html",
    title: "Privacy Policy",
    description: "How Neritium handles your data: what stays on your device and what leaves it.",
    body: privacyBody,
  },
  {
    file: "terms.html",
    title: "Terms of Service",
    description: "The terms that govern your use of Neritium and its optional services.",
    body: termsBody,
  },
];

mkdirSync(outDir, { recursive: true });
for (const document of documents) {
  writeFileSync(join(outDir, document.file), page(document), "utf8");
  console.log(`legal: wrote public/${document.file}`);
}
