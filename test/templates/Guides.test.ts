import * as fs from 'fs';
import { ROLES } from '../../src/authorization/Roles';
import { OVERVIEW_GUIDE, ROLE_GUIDES, coveredRoles, guidesFor } from '../../src/templates/Guides';
import { GUIDES_DIR, convertGuide, convertGuides } from '../../src/templates/Markdown';

describe('the role guides', () => {
  const guides = convertGuides();

  it('have a guide for every role, and the overview, each titled', () => {
    expect(Object.keys(ROLE_GUIDES).sort()).toEqual(ROLES.map(role => role.name).sort());
    for (const [role, name] of Object.entries(ROLE_GUIDES)) {
      expect(guides[name]?.title).toBe(`Your role: ${role}`);
    }
    expect(guides[OVERVIEW_GUIDE]?.title).toBeTruthy();
  });

  it('leave the folder\'s own notes out', () => {
    expect(fs.readdirSync(GUIDES_DIR)).toContain('CLAUDE.md');
    expect(Object.keys(guides)).not.toContain('CLAUDE');
  });

  it('cover the roles a person\'s roles include, most capable first', () => {
    expect(coveredRoles(['Admin'])).toEqual(['Admin', 'ApiUser', 'Searcher']);
    expect(coveredRoles(['ApiUser'])).toEqual(['ApiUser', 'Searcher']);
    expect(coveredRoles(['Searcher'])).toEqual(['Searcher']);
    expect(coveredRoles([])).toEqual([]);
    expect(coveredRoles(['Unknown'])).toEqual([]);
  });

  it('show the covered roles\' guides, then the overview, the first one first, skipping a missing guide', () => {
    expect(guidesFor(['ApiUser'], guides).map(tab => [tab.id, tab.label, tab.first])).toEqual([
      ['api-user', 'ApiUser', true], ['searcher', 'Searcher', false], ['overview', guides.overview.title, false]
    ]);
    const { searcher, ...withoutSearcher } = guides;
    expect(guidesFor(['ApiUser'], withoutSearcher).map(tab => tab.id)).toEqual(['api-user', 'overview']);
  });

  it('convert Markdown, passing a Mermaid block through as escaped source for the browser', () => {
    const converted = convertGuide('# Your role: Tester\r\n\r\nSome **text**.\r\n\r\n```mermaid\nflowchart LR\n  a["A<br/>b"] --> c\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n');
    expect(converted.title).toBe('Your role: Tester');
    expect(converted.html).not.toContain('<h1');
    expect(converted.html).toContain('<strong>text</strong>');
    expect(converted.html).toContain('<pre class="mermaid">flowchart LR\n  a["A&lt;br/&gt;b"] --&gt; c</pre>');
    expect(converted.html).toContain('<div class="guide-table"><table class="assignments">');
  });
});
