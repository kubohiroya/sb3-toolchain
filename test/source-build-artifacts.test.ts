// SPDX-License-Identifier: MPL-2.0
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {SourceBuildReceipt} from '@kubohiroya/turbowarp-extension-loader';
import {prepareExtensionAddition} from '@kubohiroya/turbowarp-extension-loader/project-authoring';
import {createProjectIO} from '@kubohiroya/turbowarp-extension-loader/project-codec';
import Zip from '@turbowarp/jszip';
import {unzipSync, zipSync, strFromU8} from 'fflate';
import {expect, test} from 'vitest';
import {unpackSb3, validateSourceFiles} from '../src/browser';
import {importSb3} from '../src/import';
import {createDeterministicSb3} from '../src/source';
const encode = (value: unknown) =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const source = {
  type: 'embedded-file' as const,
  url: 'https://github.com/owner/repository/tree/' + 'a'.repeat(40),
};
const original = JSON.stringify({
  targets: [{name: 'Stage', isStage: true, costumes: [], sounds: []}],
  extensions: [],
  unknown: {preserve: true},
  meta: {semver: '3.0.0'},
});
function fixture() {
  const bytes = encode('globalThis.__sourceReceiptExecuted = true;');
  const api = encode({formatVersion: 1, id: 'receiptfixture', blocks: [], menus: []});
  const map = encode({
    version: 3,
    sources: ['[external]', 'src/index.ts'],
    names: [],
    mappings: '',
  });
  const marker = encode({
    formatVersion: 1,
    id: 'receiptfixture',
    bundle: {file: 'fixture.js', sha256: sha(bytes)},
    api: {file: 'extension-manifest.json', sha256: sha(api)},
    sourceMap: {file: 'fixture.js.map', sha256: sha(map)},
  });
  const files: [string, Uint8Array][] = [
    ['fixture.js', bytes],
    ['fixture.js.map', map],
    ['extension-manifest.json', api],
    ['extension-development.json', marker],
  ];
  const receipt: SourceBuildReceipt = {
    formatVersion: 1,
    profile: 'turbowarp-typescript-v1',
    execution: 'sandboxed',
    compiler: {name: 'rolldown', version: '1.3.4', integrity: 'sha512-' + 'A'.repeat(86) + '=='},
    snapshotSHA256: 'b'.repeat(64),
    lockfileSHA256: 'c'.repeat(64),
    source: {kind: 'github', repository: 'owner/repository', commit: 'a'.repeat(40)},
    outputs: Object.fromEntries(files.map(([name, value]) => [name, sha(value)])),
  };
  return {
    receipt,
    request: {
      id: 'receiptfixture',
      execution: 'sandboxed' as const,
      source,
      bytes,
      build: {receipt, files},
    },
  };
}

async function example() {
  const {request} = fixture();
  const {projectBytes} = await prepareExtensionAddition(
    original,
    request,
    {
      trustProvider: {
        authorize: async (code) => ({allowed: true, scope: 'digest', sha256: code.sha256}),
      },
    },
    {zip: Zip},
  );
  return projectBytes;
}
test('round-trips Loader source builds offline without authorizing or running them', async () => {
  const bytes = await example();
  const entries = unzipSync(bytes);
  const {files, warnings} = unpackSb3(bytes);
  expect(warnings).toEqual([]);
  const root = await mkdtemp(path.join(os.tmpdir(), 'loader-source-'));
  try {
    const inputPath = path.join(root, 'before.sb3'),
      outputDirectory = path.join(root, 'source');
    await writeFile(inputPath, bytes);
    await importSb3({inputPath, outputDirectory});
    const {archive} = await createDeterministicSb3(outputDirectory);
    const rebuilt = unzipSync(archive);
    const project = JSON.parse(strFromU8(entries['project.json']));
    expect(JSON.parse(strFromU8(rebuilt['project.json'])).turboWarpPlus).toEqual(
      project.turboWarpPlus,
    );
    const opened = await createProjectIO({zip: Zip}).prepare(archive);
    const spec = opened.manifest!.extensions[0]!;
    expect(spec.execution).toBe('sandboxed');
    expect(spec.build!.receipt).toEqual(fixture().receipt);
    expect(spec.build!.artifacts).toHaveLength(4);
    for (const artifact of spec.build!.artifacts) {
      const name = 'assets/' + artifact.path;
      expect(files.get(name)).toEqual(entries[artifact.path]);
      expect(rebuilt[artifact.path]).toEqual(entries[artifact.path]);
      const invalid = encode('changed');
      const edited = new Map(files);
      edited.set(name, invalid);
      expect(() => validateSourceFiles(edited)).toThrow();
      const disk = path.join(outputDirectory, name);
      await writeFile(disk, invalid);
      await expect(createDeterministicSb3(outputDirectory)).rejects.toThrow();
      await writeFile(disk, entries[artifact.path]);
    }
    expect(Reflect.has(globalThis, '__sourceReceiptExecuted')).toBe(false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
test('rejects missing, changed, foreign and ambiguous source build attachments', async () => {
  const entries = unzipSync(await example());
  for (const file of Object.keys(entries).filter(
    (name) => name.startsWith('extensions/') && !name.endsWith('/'),
  )) {
    const missing = {...entries};
    delete missing[file];
    expect(() => unpackSb3(zipSync(missing))).toThrow();
    expect(() => unpackSb3(zipSync({...entries, [file]: encode('changed')}))).toThrow();
  }
  const project = JSON.parse(strFromU8(entries['project.json']));
  const spec = project.turboWarpPlus.extensions[0];
  for (const update of [
    {extensions: ['other']},
    {extensionURLs: {receiptfixture: 'https://example.invalid'}},
    ...[
      {execution: 'unsandboxed'},
      {source: {...spec.source, url: 'https://github.com/other/repository/tree/' + 'a'.repeat(40)}},
      {build: undefined},
    ].map((change) => ({turboWarpPlus: {schemaVersion: 2, extensions: [{...spec, ...change}]}})),
  ]) {
    expect(() =>
      unpackSb3(zipSync({...entries, 'project.json': encode({...project, ...update})})),
    ).toThrow();
  }
  expect(() =>
    unpackSb3(zipSync({...entries, 'extensions/other.js': encode('foreign')})),
  ).toThrow();
});

test('rejects a relocked development marker whose identity disagrees with the receipt', async () => {
  const entries = unzipSync(await example());
  const project = JSON.parse(strFromU8(entries['project.json']));
  const build = project.turboWarpPlus.extensions[0].build;
  const marker = build.artifacts.find(
    (artifact: {file: string}) => artifact.file === 'extension-development.json',
  );
  const bytes = encode({...JSON.parse(strFromU8(entries[marker.path])), id: 'other'});
  marker.sha256 = sha(bytes);
  build.receipt.outputs[marker.file] = marker.sha256;
  const invalid = zipSync({...entries, 'project.json': encode(project), [marker.path]: bytes});
  expect(() => unpackSb3(invalid)).toThrow(/source build identity/i);
  const root = await mkdtemp(path.join(os.tmpdir(), 'bad-build-'));
  try {
    const inputPath = path.join(root, 'before.sb3');
    await writeFile(inputPath, invalid);
    await expect(
      importSb3({inputPath, outputDirectory: path.join(root, 'source')}),
    ).rejects.toThrow(/source build identity/i);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
