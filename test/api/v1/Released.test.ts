/**
 * Holds version 1's specification to the last one released (ReleasedOpenApi.json): when it differs, DOCUMENT_VERSION
 * must have been raised. Several changes may share one bump. Which part to raise (patch, minor or major) is for the
 * author to say: this only sees that something changed.
 *
 * At a release, and only then, save the specification released:
 *
 *   RECORD_RELEASE=true npx jest test/api/v1/Released.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { openApiDocument } from '../../../src/api/v1/OpenApi';

const RELEASED = path.join(__dirname, 'ReleasedOpenApi.json');

type Document = { info: { version: string } };

/** Below 0, 0 or above 0, as version a is lower than, the same as or higher than b */
const compareVersions = (a: string, b: string): number => {
  const [left, right] = [a, b].map(version => version.split('.').map(Number));
  return left.map((part, i) => part - right[i]).find(difference => difference !== 0) ?? 0;
};

/** What is wrong with a specification's version, given the one released; undefined when nothing is */
const versionProblem = (current: Document, released: Document): string | undefined => {
  if (!/^\d+\.\d+\.\d+$/.test(current.info.version)) {
    return `${current.info.version} is not a version: major.minor.patch`;
  }
  if (JSON.stringify(current) === JSON.stringify(released) || compareVersions(current.info.version, released.info.version) > 0) {
    return undefined;
  }
  return `The specification differs from the one released as ${released.info.version}, and says ${current.info.version}: raise DOCUMENT_VERSION`;
};

describe('version 1\'s specification', () => {
  it('has a higher version than the one released, if it differs from it', () => {
    const current = openApiDocument('https://api.example.edu') as unknown as Document;
    if (process.env.RECORD_RELEASE === 'true') {
      fs.writeFileSync(RELEASED, `${JSON.stringify(current, null, 2)}\n`);
    }
    expect(versionProblem(current, JSON.parse(fs.readFileSync(RELEASED, 'utf8')))).toBeUndefined();
    expect(current.info.version).toMatch(/^1\./);
  });

  it('is told apart from the one released by any change, in a version that is not higher', () => {
    const document = (version: string, title = 'API') => ({ info: { version, title } });
    const released = document('1.2.10');
    expect(versionProblem(document('1.2.10'), released)).toBeUndefined();
    expect(versionProblem(document('1.2.10', 'The API'), released)).toMatch(/released as 1\.2\.10.*raise DOCUMENT_VERSION/);
    expect(versionProblem(document('1.2.9', 'The API'), released)).toMatch(/raise DOCUMENT_VERSION/);
    expect(['1.2.11', '1.3.0', '2.0.0'].map(version => versionProblem(document(version, 'The API'), released))).toEqual([undefined, undefined, undefined]);
    expect(versionProblem(document('1.3'), released)).toMatch(/not a version/);
  });
});
