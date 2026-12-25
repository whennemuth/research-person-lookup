/**
 * Converts the role guides' Markdown (guides/*.md) to HTML, at build time (scripts/BuildTemplates.ts) and, locally, on
 * each page load (TemplateService). Only the text is converted: a ```mermaid block is passed through as its source in
 * `<pre class="mermaid">`, which Mermaid.js draws in the browser (templates/page.js). The guides are the project's own
 * files, so their HTML is trusted.
 *
 * Copied from pi-status's src/platform/services/Markdown.ts and its TemplateService.convertGuides(); tables take this
 * page's table style.
 */
import * as fs from 'fs';
import { Marked } from 'marked';
import * as path from 'path';

/** A converted guide: its title (the Markdown's first `# ` heading) and its HTML without that heading */
export type ConvertedGuide = { title: string; html: string };

/** guides/<name>.md */
export const GUIDES_DIR = path.join(__dirname, '..', '..', 'guides');

/** Markdown files in the guides folder that aren't guides */
export const NOT_GUIDES = ['CLAUDE.md', 'README.md'];

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const marked = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang }) {
      // Mermaid reads the element's text, so the source is escaped as text, not interpreted as HTML
      if (lang === 'mermaid') {
        return `<pre class="mermaid">${escapeHtml(text)}</pre>\n`;
      }
      // Anything else: marked's own rendering
      return false;
    }
  }
});

export const convertGuide = (markdown: string): ConvertedGuide => {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const heading = normalized.match(/^#\s+(.+)$/m);
  const title = heading ? heading[1].trim() : '';
  const body = heading ? normalized.replace(heading[0], '') : normalized;
  const html = (marked.parse(body) as string)
    // Tables in the page's table style, scrolling sideways on a narrow screen
    .replace(/<table>/g, '<div class="guide-table"><table class="assignments">')
    .replace(/<\/table>/g, '</table></div>');
  return { title, html };
};

/** Every guide in guides/, converted, by file name without its extension */
export const convertGuides = (dir: string = GUIDES_DIR): Record<string, ConvertedGuide> =>
  Object.fromEntries(fs.readdirSync(dir)
    // Every Markdown file is a guide, except the folder's own notes
    .filter(file => file.endsWith('.md') && !NOT_GUIDES.includes(file))
    .sort()
    .map(file => [file.replace(/\.md$/, ''), convertGuide(fs.readFileSync(path.join(dir, file), 'utf8'))]));
