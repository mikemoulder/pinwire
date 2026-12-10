// Builds public/docs/*.html from the fragments in docs-src/.
// Each fragment starts with <!--meta {"title": "...", "lead": "...", "section": "..."} -->
// followed by the article body. h2 headings get ids and feed the "On this page" list.
// Usage: node scripts/build-docs.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "docs-src");
const out = join(here, "..", "public", "docs");

// Sidebar order. The first entry of each group is its label.
const NAV = [
  ["Start", ["index", "Overview"], ["quickstart", "Quick start"]],
  ["Reference", ["sdk", "SDK"], ["contracts", "Contracts"], ["deployments", "Deployments"]],
  ["Guides", ["title-companies", "For title companies"], ["buyers", "For buyers"], ["trust-model", "Trust model"]],
];
const ORDER = NAV.flatMap(([, ...pages]) => pages);

const slugify = (s) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function page(slug, label) {
  const raw = readFileSync(join(src, `${slug}.html`), "utf8");
  const m = raw.match(/^<!--meta (\{[\s\S]*?\}) -->\n/);
  if (!m) throw new Error(`${slug}.html: missing meta header`);
  const meta = JSON.parse(m[1]);
  const toc = [];
  const body = raw.slice(m[0].length).replace(/<h2>([\s\S]*?)<\/h2>/g, (_, h) => {
    const id = slugify(h);
    toc.push([id, h.replace(/<[^>]+>/g, "")]);
    return `<h2 id="${id}">${h}</h2>`;
  });
  if (/—/.test(body)) throw new Error(`${slug}.html: em dash found`);

  const i = ORDER.findIndex(([s]) => s === slug);
  const prev = ORDER[i - 1], next = ORDER[i + 1];
  const side = NAV.map(([group, ...pages]) =>
    `<p>${group}</p>` + pages.map(([s, l]) => `<a href="/docs/${s === "index" ? "" : s + ".html"}"${s === slug ? ' aria-current="page"' : ""}>${l}</a>`).join("")
  ).join("\n      ");
  const href = (s) => `/docs/${s === "index" ? "" : s + ".html"}`;

  return `<!doctype html>
<html lang="en" data-type="software" data-radius="sharp" data-ground="sage" data-buttons="solid">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(meta.title)} · Pinwire docs</title>
<meta name="description" content="${esc(meta.lead.replace(/<[^>]+>/g, ""))}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta name="theme-color" content="#f8f8f8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wdth,wght@85..100,400..700&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/system.css">
<style>
:root {
  --p-bg: #f8f8f8; --p-surface: #eeeeee; --p-ink: #0a0a0a; --p-muted: #5c5c5c;
  --p-accent: #1f6b3a; --p-accent-ink: #ffffff; --p-action: #1f6b3a; --p-action-ink: #ffffff;
  --p-inv-bg: #0a0a0a; --p-inv-surface: #171717; --p-inv-ink: #f8f8f8; --p-inv-muted: #939393;
  --p-inv-accent: #1f6b3a; --p-inv-accent-ink: #ffffff; --p-inv-action: #1f6b3a; --p-inv-action-ink: #ffffff;
  --font-display: "IBM Plex Sans", system-ui, sans-serif;
  --font-text: "IBM Plex Sans", system-ui, sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --display-weight: 500; --display-tracking: -0.025em; --display-tracking-xl: -0.035em;
}
</style>
<link rel="stylesheet" href="/docs.css">
</head>
<body>
<header class="nav">
  <div class="wrap nav__bar">
    <a class="skip-link" href="#doc">Skip to content</a>
    <a class="nav__logo" href="/"><span class="mark" data-mark="dots" aria-hidden="true"></span>Pinwire</a>
    <nav class="nav__links" aria-label="Main">
      <div class="nav__item"><a class="nav__link" href="/#how">Product</a></div>
      <div class="nav__item"><a class="nav__link" href="/#attacks">Security</a></div>
      <div class="nav__item"><a class="nav__link" href="/docs/" aria-current="page">Docs</a></div>
    </nav>
    <div class="nav__actions">
      <a class="btn btn--primary" href="/verify/">Open Verify</a>
    </div>
    <button class="nav__toggle" type="button" aria-expanded="false" aria-label="Menu">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 5h14M2 13h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
    </button>
  </div>
</header>
<main class="wrap docs">
  <nav class="docs__side" aria-label="Docs">
      ${side}
  </nav>
  <article class="doc" id="doc">
    <p class="doc__crumb">${esc(meta.section)}</p>
    <h1>${meta.title}</h1>
    <p class="doc__lead">${meta.lead}</p>
${body.trim()}
    <nav class="doc__next" aria-label="Pages">
      ${prev ? `<a href="${href(prev[0])}"><span>Previous</span>${prev[1]}</a>` : "<span></span>"}
      ${next ? `<a href="${href(next[0])}" style="text-align:right"><span>Next</span>${next[1]}</a>` : ""}
    </nav>
  </article>
  <aside class="docs__toc" aria-label="On this page">
    ${toc.length ? `<p>On this page</p>${toc.map(([id, t]) => `<a href="#${id}">${t}</a>`).join("")}` : ""}
  </aside>
</main>
<footer class="footer">
  <div class="wrap footer__legal">
    <span>&copy; 2026 Pinwire</span>
    <span class="t-small muted">Built for the Arc + Walrus Challenge. Testnet deployment.</span>
  </div>
</footer>
<script type="module" src="/assets/system.js"></script>
</body>
</html>
`;
}

mkdirSync(out, { recursive: true });
for (const [slug, label] of ORDER) {
  writeFileSync(join(out, `${slug}.html`), page(slug, label));
  console.log(`docs/${slug}.html`);
}
