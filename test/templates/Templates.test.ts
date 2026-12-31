import * as fs from 'fs';
import { CONSTANTS_PATH, generate } from '../../scripts/BuildTemplates';
import { SEARCH_PARAMETERS } from '../../src/api/v1/PeopleSearchRequest';
import { compact } from '../../src/templates/Compact';
import { TemplateService } from '../../src/templates/TemplateService';

describe('the templates', () => {
  it('are built into TemplateConstants.ts as they are now (run npm run build:templates if not)', () => {
    expect(fs.readFileSync(CONSTANTS_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(generate());
  });

  it('render the same from the files and from the constants', () => {
    const view = { principal: 'bugs', name: 'Bugs Bunny', roles: ['Admin'], rolesText: 'your role: Admin', landscape: 'local', tabs: [], switcher: [] };
    expect(new TemplateService(false).renderPage(view, { admin: true })).toBe(new TemplateService(true).renderPage(view, { admin: true }));
  });

  it('keep a value from closing the page data\'s script element', () => {
    const page = new TemplateService(false).renderPage({ tabs: [], switcher: [] }, { note: '</script><script>alert(1)</script>' });
    expect(page).not.toContain('</script><script>alert(1)');
    expect(page).toContain('\\u003c/script>');
  });

  it('have words for every search parameter on the form whose name isn\'t a word, for the refusals that name it', () => {
    const form = fs.readFileSync('templates/page.mustache', 'utf8').split('<form id="search"')[1].split('</form>')[0];
    const onForm = SEARCH_PARAMETERS.filter(name => form.includes(`name="${name}"`));
    const names = fs.readFileSync('templates/page.js', 'utf8').split('var FIELD_NAMES = {')[1].split('};')[0];
    const worded = [...names.matchAll(/(\w+): '/g)].map(match => match[1]);
    expect(onForm).toContain('includeSubUnits');
    expect(worded.sort()).toEqual(onForm.filter(name => /[A-Z]/.test(name)).sort());
  });

  it('drop only whole-line comments: a // inside a string stays', () => {
    const js = [
      '/* A block comment',
      ' * over lines */',
      'var url = \'https://example.edu/a\'; // not a whole-line comment, so kept',
      '    // a whole-line comment',
      '',
      '  done();'
    ].join('\n');
    expect(compact(js, 'js')).toBe('var url = \'https://example.edu/a\'; // not a whole-line comment, so kept\ndone();');
    expect(compact('/* styles */\nbody { margin: 0; }\n\n', 'css')).toBe('body { margin: 0; }');
    expect(compact('<p>\n  <!-- note -->\n  {{x}}\n</p>', 'mustache')).toBe('<p>\n{{x}}\n</p>');
  });
});
