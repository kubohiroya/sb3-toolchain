// SPDX-License-Identifier: MPL-2.0

import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {expect, test} from 'vitest';

import {
  actorStateReference,
  extractActorStates,
  isActorStatePath,
  resolveActorStates,
} from '../src/actor-states';
import {Sb3SourceError, unpackSb3, validateSourceFiles} from '../src/browser';
import {importSb3} from '../src/import';
import {createDeterministicSb3} from '../src/source';
import type {ProjectJson} from '../src/types';

const costume = strToU8('<svg/>');
const assetId = createHash('md5').update(costume).digest('hex');
const start = 'kind: actor-state\nversion: 1\nx: 70\n"y": 80\ncostume: b\n';
const pose = 'kind: actor-state\nversion: 1\nname: 浦島\n';
const project = () => ({
  targets: [
    {
      isStage: true,
      name: 'Stage',
      costumes: [{name: 'backdrop', assetId, dataFormat: 'svg', md5ext: `${assetId}.svg`}],
      sounds: [],
    },
  ],
  extensionURLs: {},
  extensions: ['twplusactorstate'],
  extensionStorage: {
    twplusactorstate: {
      files: {'actor-states/start.yml': start, 'actor-states/浦島 pose.yml': pose},
    },
  },
});
const sb3 = (value: object) =>
  zipSync({'project.json': strToU8(JSON.stringify(value)), [`${assetId}.svg`]: costume});

test('only file names the extension accepts are actor state files', () => {
  expect(isActorStatePath('actor-states/start.yml')).toBe(true);
  expect(isActorStatePath('actor-states/浦島 pose.yml')).toBe(true);
  for (const path of [
    'actor-states/.hidden.yml',
    'actor-states/ start.yml',
    'actor-states/start .yml',
    'actor-states/a/b.yml',
    'actor-states/start.yaml',
    'actor-states/.yml',
    'start.yml',
  ]) {
    expect({path, accepted: isActorStatePath(path)}).toEqual({path, accepted: false});
  }
});

test('unpack writes each document as a file and build puts the same bytes back', async () => {
  const input = sb3(project());
  const {files} = unpackSb3(input);
  expect(strFromU8(files.get('actor-states/start.yml')!)).toBe(start);
  expect(strFromU8(files.get('actor-states/浦島 pose.yml')!)).toBe(pose);
  const source = JSON.parse(strFromU8(files.get('project.source.json')!)) as ProjectJson;
  expect(source.extensionStorage).toEqual({twplusactorstate: {files: actorStateReference}});

  const root = await mkdtemp(path.join(os.tmpdir(), 'sb3-actor-states-test-'));
  try {
    const inputPath = path.join(root, 'input.sb3');
    const folder = path.join(root, 'project');
    await writeFile(inputPath, input);
    await importSb3({inputPath, outputDirectory: folder});
    expect(await readFile(path.join(folder, 'actor-states/start.yml'), 'utf8')).toBe(start);
    const rebuilt = unzipSync((await createDeterministicSb3(folder)).archive);
    expect(JSON.parse(strFromU8(rebuilt['project.json']))).toEqual(project());

    // A file added to the folder is a document, and the documents are written in path order.
    await writeFile(path.join(folder, 'actor-states/added.yml'), 'kind: actor-state\nversion: 1\n');
    const added = JSON.parse(
      strFromU8(unzipSync((await createDeterministicSb3(folder)).archive)['project.json']),
    );
    expect(Object.keys(added.extensionStorage.twplusactorstate.files)).toEqual([
      'actor-states/added.yml',
      'actor-states/start.yml',
      'actor-states/浦島 pose.yml',
    ]);

    // A nested directory, or a file that is not UTF-8, stops the build.
    await mkdir(path.join(folder, 'actor-states/nested'));
    await writeFile(path.join(folder, 'actor-states/nested/a.yml'), 'x: 1\n');
    await expect(createDeterministicSb3(folder)).rejects.toThrow('Not an actor state file');
    await rm(path.join(folder, 'actor-states/nested'), {recursive: true});
    await writeFile(path.join(folder, 'actor-states/broken.yml'), new Uint8Array([0xff, 0xfe]));
    await expect(createDeterministicSb3(folder)).rejects.toThrow('not UTF-8');
  } finally {
    await rm(root, {force: true, recursive: true});
  }
});

test('the browser checks the files against the reference', () => {
  const {files} = unpackSb3(sb3(project()));
  expect(() => validateSourceFiles(files)).not.toThrow();

  const added = new Map(files);
  added.set('actor-states/new.yml', strToU8('kind: actor-state\nversion: 1\n'));
  expect(() => validateSourceFiles(added)).not.toThrow();

  const badName = new Map(files);
  badName.set('actor-states/.hidden.yml', strToU8(''));
  expect(() => validateSourceFiles(badName)).toThrow(Sb3SourceError);

  // A project without the reference has no actor-states files.
  const plain = unpackSb3(sb3({...project(), extensionStorage: undefined})).files;
  expect([...plain.keys()].some((name) => name.startsWith('actor-states/'))).toBe(false);
  const stray = new Map(plain);
  stray.set('actor-states/start.yml', strToU8(start));
  expect(() => validateSourceFiles(stray)).toThrow('does not refer to it');
});

test('storage that is not a set of documents stays in the project', () => {
  const odd = {
    targets: [],
    extensionStorage: {twplusactorstate: {files: {'elsewhere/start.yml': start}}},
  } as unknown as ProjectJson;
  expect(extractActorStates(odd).size).toBe(0);
  expect(odd.extensionStorage).toEqual({
    twplusactorstate: {files: {'elsewhere/start.yml': start}},
  });
  const empty = {
    targets: [],
    extensionStorage: {twplusactorstate: {files: actorStateReference}},
  } as unknown as ProjectJson;
  resolveActorStates(empty, new Map());
  expect(empty.extensionStorage).toEqual({twplusactorstate: {files: {}}});
});
