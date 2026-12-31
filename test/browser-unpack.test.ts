// SPDX-License-Identifier: MPL-2.0

import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {expect, test} from 'vitest';

import {Sb3SourceError, unpackSb3, validateSourceFiles} from '../src/browser';
import {extensionLocksEntry, lockPublishedExtension} from '../src/extension-artifact-lock';
import {importSb3} from '../src/import';
import {createDeterministicSb3} from '../src/source';
import type {PublishedExtension} from '../src/web-distribution';

function asset(name: string, dataFormat: string, bytes: Uint8Array) {
  const assetId = createHash('md5').update(bytes).digest('hex');
  return {name, assetId, dataFormat, md5ext: `${assetId}.${dataFormat}`};
}

const costume = strToU8('<svg/>');
const sound = new Uint8Array([0, 1, 2, 3]);
const font = new Uint8Array([4, 5, 6, 7]);
const costumeAsset = asset('backdrop', 'svg', costume);
const soundAsset = asset('clip', 'wav', sound);
const fontAsset = asset('font', 'woff2', font);
const project = {
  targets: [{isStage: true, name: 'Stage', costumes: [costumeAsset], sounds: [soundAsset]}],
  customFonts: [{family: 'Project font', system: false, md5ext: fontAsset.md5ext}],
  extensionURLs: {
    embedded:
      'data:text/javascript;charset=utf-8;base64,' +
      Buffer.from('/* extension */').toString('base64'),
    remote: 'https://example.invalid/extension.js',
  },
  extensionStorage: {documents: {intro: {text: '見出し: 内容'}}},
};
const entries = {
  'project.json': strToU8(JSON.stringify(project)),
  [costumeAsset.md5ext]: costume,
  [soundAsset.md5ext]: sound,
  [fontAsset.md5ext]: font,
};

test('browser and CLI emit matching bytes and keep the project data on SB3 rebuild', async () => {
  const input = zipSync(entries);
  const original = input.slice();
  const {files, warnings} = unpackSb3(input);
  expect(warnings).toEqual([]);
  expect(input).toEqual(original);
  expect(files.has('extensions/embedded.js')).toBe(true);
  expect(files.has(`assets/${fontAsset.md5ext}`)).toBe(true);

  const root = await mkdtemp(path.join(os.tmpdir(), 'sb3-browser-unpack-test-'));
  try {
    const inputPath = path.join(root, 'input.sb3');
    const outputDirectory = path.join(root, 'project');
    await writeFile(inputPath, input);
    await importSb3({inputPath, outputDirectory});
    const diskFiles = (await readdir(outputDirectory, {recursive: true, withFileTypes: true}))
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(outputDirectory, path.join(entry.parentPath, entry.name)));
    expect([...files.keys()].sort()).toEqual(diskFiles.sort());
    for (const [filename, bytes] of files) {
      expect(await readFile(path.join(outputDirectory, filename))).toEqual(Buffer.from(bytes));
    }
    const rebuilt = unzipSync((await createDeterministicSb3(outputDirectory)).archive);
    expect(JSON.parse(strFromU8(rebuilt['project.json']))).toEqual(project);
    expect(rebuilt[fontAsset.md5ext]).toEqual(font);
    expect(rebuilt[soundAsset.md5ext]).toEqual(sound);
  } finally {
    await rm(root, {force: true, recursive: true});
  }
});

test('reports unreferenced assets and refuses unknown attachments or Plus manifests', () => {
  const unused = strToU8('unused');
  const unusedFilename = asset('unused', 'svg', unused).md5ext;
  const {files, warnings} = unpackSb3(zipSync({...entries, [unusedFilename]: unused}));
  expect(warnings).toEqual([{code: 'unreferenced-asset', path: unusedFilename}]);
  expect(files.has(`assets/${unusedFilename}`)).toBe(false);
  expect(() => unpackSb3(zipSync({...entries, 'document.yaml': unused}))).toThrow(
    expect.objectContaining({code: 'unsupported-project'}),
  );
  const plus = {...project, turboWarpPlus: {extensions: []}};
  expect(() =>
    unpackSb3(zipSync({...entries, 'project.json': strToU8(JSON.stringify(plus))})),
  ).toThrow(expect.objectContaining({code: 'unsupported-project'}));
});

test('rejects corrupt ZIPs, unsafe paths, missing assets and modified source bytes', () => {
  expect(() => unpackSb3(new Uint8Array([1]))).toThrow(Sb3SourceError);
  for (const name of ['../escape', '/absolute', 'assets\\escape']) {
    expect(() => unpackSb3(zipSync({...entries, [name]: costume}))).toThrow(
      expect.objectContaining({code: 'unsafe-path'}),
    );
  }
  const missing = {...entries};
  delete missing[soundAsset.md5ext];
  expect(() => unpackSb3(zipSync(missing))).toThrow(
    expect.objectContaining({code: 'missing-asset'}),
  );

  const {files} = unpackSb3(zipSync(entries));
  files.set(`assets/${fontAsset.md5ext}`, new Uint8Array([8]));
  expect(() => validateSourceFiles(files)).toThrow(
    expect.objectContaining({code: 'invalid-asset'}),
  );
});

test('opens a Git checkout with no asset or extension directories', async () => {
  const input = zipSync({
    'project.json': strToU8(
      JSON.stringify({
        targets: [{isStage: true, name: 'Stage', costumes: [], sounds: []}],
      }),
    ),
  });
  const {files} = unpackSb3(input);
  expect(files.size).toBe(3);
  const root = await mkdtemp(path.join(os.tmpdir(), 'sb3-browser-checkout-test-'));
  try {
    for (const [name, bytes] of files) await writeFile(path.join(root, name), bytes);
    expect(unzipSync((await createDeterministicSb3(root)).archive)).toHaveProperty('project.json');
  } finally {
    await rm(root, {force: true, recursive: true});
  }
});

const pinned = {
  id: 'exampleextension',
  execution: 'unsandboxed',
  source: {
    type: 'remote-cacheable',
    url: 'https://cdn.jsdelivr.net/npm/@example/tool@1.2.3/dist/runtime.js',
  },
  sha256: 'ab'.repeat(32),
};
const remoteProject = {
  ...project,
  extensions: [pinned.id],
  extensionURLs: {},
  turboWarpPlus: {schemaVersion: 1, extensions: [pinned]},
};
const remoteArchive = (data: unknown) =>
  zipSync({...entries, 'project.json': strToU8(JSON.stringify(data))});

test('preserves a pinned remote reference and checks it again in the project folder', () => {
  const {files, warnings} = unpackSb3(remoteArchive(remoteProject));
  expect(warnings).toEqual([]);
  expect(JSON.parse(strFromU8(files.get('project.source.json')!))).toEqual(remoteProject);
  expect([...files.keys()].some((name) => name.startsWith('extensions/'))).toBe(false);
  validateSourceFiles(files);
  files.set(
    'project.source.json',
    strToU8(JSON.stringify({...remoteProject, extensions: ['other']})),
  );
  expect(() => validateSourceFiles(files)).toThrow(
    expect.objectContaining({code: 'unsupported-project'}),
  );
});

test('rejects unsupported Plus carriers, inconsistent pins and alternate script URLs', () => {
  const manifest = (extensions: unknown[]) => ({
    ...remoteProject,
    turboWarpPlus: {schemaVersion: 1, extensions},
  });
  const withUrl = (url: string) => manifest([{...pinned, source: {...pinned.source, url}}]);
  for (const bad of [
    manifest([]),
    manifest([pinned, pinned]),
    manifest([{...pinned, sha256: ''}]),
    manifest([{...pinned, sha256: 'ZZ'.repeat(32)}]),
    manifest([{...pinned, source: {type: 'embedded-data'}}]),
    manifest([{...pinned, source: {type: 'embedded-file', path: 'extensions/test.js'}}]),
    manifest([{...pinned, source: {...pinned.source, type: 'remote-non-cacheable'}}]),
    manifest([{...pinned, version: '1.2.4'}]),
    manifest([{...pinned, dependencies: ['missing']}]),
    {...remoteProject, extensionURLs: {[pinned.id]: pinned.source.url}},
    {...remoteProject, turboWarpPlus: {...remoteProject.turboWarpPlus, schemaVersion: 2}},
    {...remoteProject, extensions: []},
    {...remoteProject, extensions: [pinned.id, pinned.id]},
    ...['latest', '^1.2.3', '1.2', 'v1.2.3'].map((v) =>
      withUrl(pinned.source.url.replace('1.2.3', v)),
    ),
    ...['?version=1', '#a', '/../../test.js', '/%2e%2e/other.js'].map((s) =>
      withUrl(pinned.source.url + s),
    ),
    withUrl(pinned.source.url.replace('cdn.jsdelivr.net', 'cdn.jsdelivr.net.invalid')),
    withUrl(pinned.source.url.replace('https:', 'http:')),
  ]) {
    expect(() => unpackSb3(remoteArchive(bad))).toThrow(
      expect.objectContaining({code: 'unsupported-project'}),
    );
  }
});

// What `project-extensions` leaves in a project upgraded to a pinned address.
function publishedLock() {
  const bytes = strToU8('/* referenced */\n');
  const apiBytes = strToU8(
    JSON.stringify({formatVersion: 1, id: pinned.id, blocks: [], menus: []}),
  );
  const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  return lockPublishedExtension({
    distribution: {
      formatVersion: 3,
      id: pinned.id,
      package: '@example/tool',
      version: '1.2.3',
      name: 'Example',
      description: 'Example extension',
      license: 'MIT',
      execution: 'optional',
      resources: {schemaVersion: 1, resources: []},
      bundle: {file: 'runtime.js', size: bytes.length, sha256: hash(bytes)},
      api: {file: 'extension-manifest.json', size: apiBytes.length, sha256: hash(apiBytes)},
    },
    source: {
      provider: 'npm',
      package: '@example/tool',
      version: '1.2.3',
      integrity: `sha512-${'A'.repeat(86)}==`,
    },
    bytes,
    apiBytes,
    measurements: {downloadBytes: 0, expandedBytes: 0, cacheBytes: 0, temporaryDiskBytes: 0},
  } as unknown as PublishedExtension);
}
const artifactLock = publishedLock();
const upgradedProject = {
  ...remoteProject,
  turboWarpPlus: {
    schemaVersion: 1,
    extensions: [{...pinned, sha256: artifactLock.bundleSHA256}],
  },
};
const upgradedArchive = (data: unknown, extensions: unknown[] = [{id: pinned.id, artifactLock}]) =>
  zipSync({
    ...entries,
    'project.json': strToU8(JSON.stringify(data)),
    [extensionLocksEntry]: strToU8(JSON.stringify({formatVersion: 1, extensions})),
  });
const embeddedManifest = (files: ReadonlyMap<string, Uint8Array>) =>
  JSON.parse(strFromU8(files.get('embedded-extensions.json')!)) as Record<string, unknown>;

test('keeps the recorded origin of a referenced extension through a folder and back', async () => {
  const input = upgradedArchive(upgradedProject);
  const {files, warnings} = unpackSb3(input);
  expect(warnings).toEqual([]);
  expect(embeddedManifest(files)).toEqual({
    formatVersion: 2,
    extensions: [],
    referencedExtensions: [{id: pinned.id, artifactLock}],
  });
  validateSourceFiles(files);

  const root = await mkdtemp(path.join(os.tmpdir(), 'sb3-browser-referenced-test-'));
  try {
    const inputPath = path.join(root, 'input.sb3');
    const outputDirectory = path.join(root, 'project');
    await writeFile(inputPath, input);
    await importSb3({inputPath, outputDirectory});
    expect(await readFile(path.join(outputDirectory, 'embedded-extensions.json'))).toEqual(
      Buffer.from(files.get('embedded-extensions.json')!),
    );
    const {archive} = await createDeterministicSb3(outputDirectory);
    const rebuilt = unzipSync(archive);
    expect(JSON.parse(strFromU8(rebuilt['project.json']))).toEqual(upgradedProject);
    expect(JSON.parse(strFromU8(rebuilt[extensionLocksEntry]))).toEqual({
      formatVersion: 1,
      extensions: [{id: pinned.id, artifactLock}],
    });
    expect(unpackSb3(archive).files.get('embedded-extensions.json')).toEqual(
      files.get('embedded-extensions.json'),
    );
  } finally {
    await rm(root, {force: true, recursive: true});
  }
});

test('unpacks a project where only some of the extensions were upgraded to a reference', () => {
  const mixed = {
    ...upgradedProject,
    extensions: ['pen', pinned.id, 'embedded', 'remote'],
    extensionURLs: project.extensionURLs,
  };
  const {files} = unpackSb3(upgradedArchive(mixed));
  expect(embeddedManifest(files)).toMatchObject({
    extensions: [{id: 'embedded'}],
    referencedExtensions: [{id: pinned.id}],
  });
  validateSourceFiles(files);
});

test('refuses a record that does not match the reference and drops one the project no longer uses', () => {
  const mismatch = expect.objectContaining({code: 'invalid-extension'}) as unknown;
  // The pin differs from the recorded bundle.
  expect(() => unpackSb3(upgradedArchive(remoteProject))).toThrow(mismatch);
  // The project uses the extension, but neither embeds nor pins it.
  expect(() =>
    unpackSb3(upgradedArchive({...project, extensions: [pinned.id], extensionURLs: {}})),
  ).toThrow(mismatch);
  expect(() =>
    unpackSb3(
      upgradedArchive(upgradedProject, [
        {id: pinned.id, artifactLock},
        {id: pinned.id, artifactLock},
      ]),
    ),
  ).toThrow(mismatch);

  const unused = unpackSb3(upgradedArchive({...project, extensions: ['embedded', 'remote']}));
  expect(embeddedManifest(unused.files)).toMatchObject({formatVersion: 1});
  expect(embeddedManifest(unused.files)).not.toHaveProperty('referencedExtensions');
  expect(strFromU8(unused.files.get('sb3-source.json')!)).not.toContain(extensionLocksEntry);
  validateSourceFiles(unused.files);

  const {files} = unpackSb3(upgradedArchive(upgradedProject));
  const manifest = embeddedManifest(files);
  for (const bad of [
    {...manifest, formatVersion: 1},
    {...manifest, referencedExtensions: {}},
    {...manifest, referencedExtensions: [{id: 'other', artifactLock}]},
    {...manifest, referencedExtensions: [{id: pinned.id, artifactLock, extra: true}]},
  ]) {
    files.set('embedded-extensions.json', strToU8(JSON.stringify(bad)));
    expect(() => validateSourceFiles(files)).toThrow(mismatch);
  }
});
