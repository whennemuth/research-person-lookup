/**
 * Renders the page from templates/: the Mustache template with its styles and script inlined, so the page makes no
 * requests of its own for them, and the role guides from guides/. A local run reads (and compacts or converts) the
 * files on every render (an edit needs only a reload); otherwise they come from TemplateConstants.ts, which
 * `npm run build` writes (scripts/BuildTemplates.ts).
 */
import * as fs from 'fs';
import Mustache from 'mustache';
import * as path from 'path';
import { compact, kindOf } from './Compact';
import type { ConvertedGuide } from './Markdown';
import { GUIDES, TEMPLATE_FILES } from './TemplateConstants';

const TEMPLATES_DIR = path.join(__dirname, '..', '..', 'templates');

export class TemplateService {
  /** fromFiles: read templates/ on each render (a local run), else the generated constants */
  constructor(private readonly fromFiles: boolean) {}

  private file(name: string): string {
    if (this.fromFiles) {
      return compact(fs.readFileSync(path.join(TEMPLATES_DIR, name), 'utf8'), kindOf(name)!);
    }
    const content = TEMPLATE_FILES[name];
    if (content === undefined) {
      throw new Error(`No template ${name}: run npm run build:templates`);
    }
    return content;
  }

  /**
   * The role guides (guides/*.md) as HTML, by name: converted from the files on each call locally (an edit shows on
   * reload), else built into the constants
   */
  guides(): Record<string, ConvertedGuide> {
    if (this.fromFiles) {
      // Required here, not imported: marked is needed only where the guides are converted
      const { convertGuides } = require('./Markdown') as typeof import('./Markdown');
      return convertGuides();
    }
    return GUIDES;
  }

  /**
   * The page, rendered with the view. `pageData` goes into a JSON script element for the page's script, with `<`
   * escaped so no value can close the element.
   */
  renderPage(view: Record<string, unknown>, pageData: unknown): string {
    return Mustache.render(this.file('page.mustache'), {
      ...view,
      css: this.file('page.css'),
      js: this.file('page.js'),
      pageData: JSON.stringify(pageData).replace(/</g, '\\u003c')
    });
  }
}
