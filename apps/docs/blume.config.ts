import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const DOCS_ROOT = NodePath.resolve(import.meta.dirname, "../../docs/user");

// The sidebar follows the "Documentation index" section of README.md.
function sidebarFromReadme() {
  const readme = NodeFS.readFileSync(NodePath.join(DOCS_ROOT, "README.md"), "utf8");
  const groups: { label: string; items: string[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Documentation index$/i.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
  }
  return ["/", ...groups];
}

export default defineConfig({
  title: "Par3 Docs",
  description: "How to install, use, and run Par3, the control plane for coding agents.",
  logo: { image: "/logo.svg", href: "https://par3.paritylabs.co.za" },
  github: { owner: "Pho3niX90", repo: "par3", dir: "apps/docs" },
  theme: { mode: "dark", toggle: false },
  content: { root: DOCS_ROOT },
  navigation: {
    sidebar: sidebarFromReadme(),
    actions: [{ href: "https://par3.paritylabs.co.za/download", label: "Download" }],
    // The footer lists GitHub as a text link, like the marketing site.
    repo: false,
  },
  // Mirrors the marketing site footer in apps/marketing/src/layouts/Layout.astro.
  footer: {
    copyright: `© ${new Date().getFullYear()} Parity Labs (Pty) Ltd · MIT licensed · Based on T3 Code`,
    links: [
      { label: "GitHub", href: "https://github.com/Pho3niX90/par3" },
      { label: "Download", href: "https://par3.paritylabs.co.za/download" },
      { label: "Terms", href: "https://paritylabs.co.za/terms" },
      { label: "Privacy", href: "https://paritylabs.co.za/privacy" },
    ],
  },
  ai: { openInChat: false },
  feedback: false,
  // apps/marketing serves the site-wide robots.txt.
  seo: { robots: false },
  // Served from apps/marketing's output at par3.paritylabs.co.za/docs.
  deployment: { site: "https://par3.paritylabs.co.za", base: "/docs" },
});
