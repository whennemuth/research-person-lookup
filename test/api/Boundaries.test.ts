/**
 * Holds the lines src/api/README.md draws between the API's versions and what they share: which files may import from a
 * version's folder (src/api/v1).
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..');

const slashed = (file: string): string => file.split(path.sep).join('/');

const filesUnder = (directory: string): string[] => fs.readdirSync(path.join(ROOT, directory), { recursive: true })
  .map(file => slashed(path.join(directory, `${file}`)))
  .filter(file => /(?<!\.d)\.ts$/.test(file));

/** The project's own modules a file imports, by path from the project's root: `import`, `export from`, `require()` and `import()` */
const importsOf = (file: string): string[] =>
  [...fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s+|\brequire\(\s*|\bimport\(\s*)['"](\.[^'"]*)['"]/g)]
    .map(match => slashed(path.join(path.dirname(file), match[1])));

/** The version whose folder a path is in, if it is in one */
const versionOf = (file: string): string | undefined => file.match(/^src\/api\/(v\d+)(?:\/|$)/)?.[1];

const imports = ['src', 'lib', 'bin', 'scripts'].filter(directory => fs.existsSync(path.join(ROOT, directory)))
  .flatMap(filesUnder).flatMap(file => importsOf(file).map(imported => ({ file, imported })));
const breaking = (rule: (file: string, imported: string) => boolean): string[] =>
  imports.filter(({ file, imported }) => rule(file, imported)).map(({ file, imported }) => `${file} imports ${imported}`);

describe('the lines between the API\'s versions and what they share', () => {
  it('sees the imports it checks', () => {
    expect(breaking((file, imported) => versionOf(file) === 'v1' && imported === 'src/search/SearchCriteria')).not.toEqual([]);
    expect(breaking((file, imported) => file === 'src/api/Versions.ts' && versionOf(imported) === 'v1')).not.toEqual([]);
  });

  it('no version imports from another', () => {
    expect(breaking((file, imported) =>
      Boolean(versionOf(file) && versionOf(imported) && versionOf(file) !== versionOf(imported)))).toEqual([]);
  });

  it('what the versions share never imports from one', () => {
    expect(breaking((file, imported) =>
      /^src\/(search|audit|lists|authorization)\//.test(file) && Boolean(versionOf(imported)))).toEqual([]);
  });

  it('only the version table and the page\'s handler import from a version', () => {
    expect(breaking((file, imported) =>
      !versionOf(file) && Boolean(versionOf(imported)) && !['src/api/Versions.ts', 'src/handlers/UiHandler.ts'].includes(file))).toEqual([]);
  });
});
