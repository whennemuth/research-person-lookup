/**
 * How the page's files are compacted, the same for a local run (read from templates/ on each render) and the
 * generated constants (scripts/BuildTemplates.ts), so what runs locally is what deploys.
 *
 * A gentle minifier, unlike the fargate dashboard's, which drops everything after a `//`, inside strings too: only
 * whole-line comments go (a line starting `//`, `/* ... *\/` blocks starting a line, and HTML comments filling their
 * lines), each line is trimmed, and blank lines are dropped.
 */
export type TemplateKind = 'mustache' | 'css' | 'js';

export const kindOf = (file: string): TemplateKind | undefined =>
  file.endsWith('.mustache') ? 'mustache' : file.endsWith('.css') ? 'css' : file.endsWith('.js') ? 'js' : undefined;

export const compact = (content: string, kind: TemplateKind): string => {
  let text = content.replace(/\r\n/g, '\n');
  if (kind === 'css' || kind === 'js') {
    text = text.replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '');
  }
  if (kind === 'js') {
    text = text.replace(/^[ \t]*\/\/.*$/gm, '');
  }
  if (kind === 'mustache') {
    text = text.replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*$/gm, '');
  }
  return text.split('\n').map(line => line.trim()).filter(Boolean).join('\n');
};
