// SPDX-License-Identifier: MPL-2.0

import {md5} from '@noble/hashes/legacy.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {validateManifest} from '@kubohiroya/turbowarp-extension-loader';
import {NPM_PACKAGE} from '@kubohiroya/turbowarp-extension-manifest/distribution';
import {strFromU8} from 'fflate';
import {valid} from 'semver';

import {actorStateDirectory, resolveActorStates} from './actor-states';
import {validateArchiveEntryName} from './archive';
import {assert, errorMessage} from './assert';
import {hasSourceBuildManifest, sourceBuildPaths} from './source-build-artifacts';
import {resolveBlockPaletteReferences, validateBlockPaletteDocument} from './block-palette';
import type {BlockPaletteWarningCode} from './block-palette';
import {expandArchive, formatSourceFiles, Sb3SourceError} from './expand-archive';
import {extensionLocksEntry, validateExtensionArtifactLock} from './extension-artifact-lock';
import {
  assertSameFileSet,
  collectSourceAssetReferences,
  isObject,
  screenStateEntry,
  screenStateFile,
  validateExtensionLayout,
  validateSourceManifest,
} from './source-format';
import type {ProjectJson} from './types';

export {Sb3SourceError} from './expand-archive';
export type {Sb3SourceErrorCode} from './expand-archive';
export {packageVersion} from './constants';
export {
  actorStateDirectory,
  actorStateExtensionId,
  actorStateReference,
  extractActorStates,
  hasActorStateReference,
  isActorStatePath,
  resolveActorStates,
} from './actor-states';
export {
  applyBlockPaletteComments,
  blockPaletteCommentMarker,
  blockPaletteCommentMaxLength,
  blockPaletteCommentReference,
  blockPaletteFile,
  blockPaletteFormatVersion,
  blockPaletteSpriteCommentHeader,
  blockPaletteStageCommentHeader,
  extractBlockPalette,
  formatBlockPaletteComment,
  hasBlockPaletteSettings,
  resolveBlockPaletteReferences,
  serializeBlockPaletteDocument,
  validateBlockPaletteDocument,
} from './block-palette';
export type {
  BlockPaletteDocument,
  BlockPaletteSet,
  BlockPaletteTargetSetting,
  BlockPaletteWarning,
  BlockPaletteWarningCode,
} from './block-palette';
export {
  blockPaletteSourceFormatVersion,
  sourceFormatVersion,
  supportedSourceFormatVersions,
} from './source-format';

export interface UnpackWarning {
  code: 'directory-entry' | 'unreferenced-asset' | BlockPaletteWarningCode;
  /** The archive entry, or `project.json` for block palette comments. */
  path: string;
  /** Present for block palette warnings. */
  commentId?: string;
  message?: string;
  target?: string;
}

export interface UnpackedSb3 {
  files: Map<string, Uint8Array>;
  warnings: UnpackWarning[];
}

const archiveLimits = {
  maxArchiveBytes: 100 * 1024 * 1024,
  maxEntryBytes: 100 * 1024 * 1024,
  maxExpandedBytes: 512 * 1024 * 1024,
  maxEntries: 20_000,
};

// This is an offline storage check. Never fetch or approve an extension here.
// The loader must still verify its bytes against the original SHA-256 before execution.
function validateRemoteReferences(project: ProjectJson) {
  const raw = project.turboWarpPlus;
  const manifest = validateManifest(raw);
  assert(
    isObject(raw) &&
      Array.isArray(raw.extensions) &&
      manifest.schemaVersion === 1 &&
      manifest.extensions.length > 0,
    'Expected a nonempty schema v1 manifest.',
  );
  // The project may also use built-in extensions, which have no address, and extensions the manifest
  // does not list, which keep their ordinary address or embedded code.
  assert(
    Array.isArray(project.extensions) &&
      new Set(project.extensions).size === project.extensions.length &&
      manifest.extensions.every(({id}) => (project.extensions as unknown[]).includes(id)),
    'The project must use every extension of its manifest exactly once.',
  );
  assert(
    project.extensionURLs === undefined || isObject(project.extensionURLs),
    'Invalid project extensionURLs.',
  );
  const urls = project.extensionURLs ?? {};
  assert(
    manifest.extensions.every(({id}) => !Object.hasOwn(urls, id)),
    'An extension cannot have both a Plus reference and an extensionURLs address.',
  );

  // The loader normalizes URLs and orders dependencies. Check the original spelling,
  // too, so a dot segment or encoded traversal cannot change the package or version.
  for (const spec of raw.extensions) {
    assert(
      isObject(spec) &&
        isObject(spec.source) &&
        spec.source.type === 'remote-cacheable' &&
        typeof spec.source.url === 'string',
      'Expected a remote-cacheable source.',
    );
    const match =
      /^https:\/\/cdn\.jsdelivr\.net\/npm\/((?:@[^/]+\/)?[^/@]+)@([^/]+)\/(.+\.js)$/u.exec(
        spec.source.url,
      );
    assert(
      match &&
        NPM_PACKAGE.test(match[1]) &&
        valid(match[2]) === match[2] &&
        (spec.version === undefined || spec.version === match[2]) &&
        match[3].split('/').every((part) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u.test(part)),
      'Expected a canonical jsDelivr npm script URL pinned to an exact version.',
    );
  }
}

function validateEditorProject(project: ProjectJson) {
  if (project.turboWarpPlus !== undefined && !hasSourceBuildManifest(project)) {
    try {
      validateRemoteReferences(project);
    } catch (cause) {
      throw new Sb3SourceError(
        'unsupported-project',
        `Unsupported Plus manifest: ${errorMessage(cause)}`,
        {cause},
      );
    }
  }
  assert(Array.isArray(project.targets), 'Missing project targets.');
  const targetNames = new Set<string>();
  let stages = 0;
  for (const target of project.targets) {
    assert(
      isObject(target) && typeof target.isStage === 'boolean' && typeof target.name === 'string',
      'Invalid project target.',
    );
    if (target.isStage) {
      stages++;
    } else {
      assert(!targetNames.has(target.name), `Duplicate sprite name: ${target.name}`);
      targetNames.add(target.name);
    }
    assert(target.blocks === undefined || isObject(target.blocks), 'Invalid target blocks.');
    assert(target.comments === undefined || isObject(target.comments), 'Invalid target comments.');
  }
  assert(stages === 1, 'Expected exactly one stage.');
  assert(
    project.extensionURLs === undefined ||
      (isObject(project.extensionURLs) &&
        Object.values(project.extensionURLs).every((url) => typeof url === 'string')),
    'Invalid project extensionURLs.',
  );
}

function validatedAssetReferences(project: ProjectJson) {
  try {
    validateEditorProject(project);
    return collectSourceAssetReferences(project);
  } catch (cause) {
    if (cause instanceof Sb3SourceError) throw cause;
    throw new Sb3SourceError('invalid-project', errorMessage(cause), {cause});
  }
}

/** Validate the layout and asset bytes of a project folder in memory. */
export function validateSourceFiles(files: ReadonlyMap<string, Uint8Array>): void {
  const json = (filename: string): unknown => {
    const bytes = files.get(filename);
    assert(bytes, `Missing source file: ${filename}`);
    return JSON.parse(strFromU8(bytes));
  };

  try {
    const manifest = json('sb3-source.json');
    validateSourceManifest(manifest);
    const project = json(manifest.project);
    assert(isObject(project), 'project.source.json must contain an object.');
    const references = validatedAssetReferences(project);

    const assetEntries = manifest.archiveEntries.filter(
      (name) =>
        name !== 'project.json' && name !== screenStateEntry && name !== extensionLocksEntry,
    );
    // The Editor's screen state is optional and opaque here; it only has to be JSON.
    if (files.has(screenStateFile)) {
      try {
        json(screenStateFile);
      } catch (cause) {
        throw new Sb3SourceError(
          'invalid-source',
          `${screenStateFile} is not valid JSON: ${errorMessage(cause)}`,
          {cause},
        );
      }
    }
    assertSameFileSet(
      assetEntries,
      [
        ...references.map(({filename}) => filename),
        ...sourceBuildPaths(project, (name) => files.get('assets/' + name)),
      ],
      'Asset manifest',
    );
    const seen = new Set<string>();
    for (const {filename, description} of references) {
      if (seen.has(filename)) continue;
      seen.add(filename);
      const asset = files.get(`assets/${filename}`);
      if (!asset) {
        throw new Sb3SourceError(
          'missing-asset',
          `Referenced asset is missing for ${description}: ${filename}`,
        );
      }
      if (bytesToHex(md5(asset)) !== filename.slice(0, 32)) {
        throw new Sb3SourceError(
          'invalid-asset',
          `Asset content hash mismatch for ${description}: ${filename}`,
        );
      }
    }

    try {
      const blockPalette =
        manifest.blockPalette === undefined
          ? null
          : validateBlockPaletteDocument(json(manifest.blockPalette));
      resolveBlockPaletteReferences(project, blockPalette);
    } catch (cause) {
      throw new Sb3SourceError('invalid-block-palette', errorMessage(cause), {cause});
    }

    const actorStateFiles = new Map<string, Uint8Array>();
    for (const [name, bytes] of files) {
      if (name.startsWith(`${actorStateDirectory}/`)) actorStateFiles.set(name, bytes);
    }
    try {
      resolveActorStates(structuredClone(project), actorStateFiles);
    } catch (cause) {
      throw new Sb3SourceError('invalid-source', errorMessage(cause), {cause});
    }

    const extensionFiles: string[] = [];
    const expected = new Set([
      'sb3-source.json',
      manifest.project,
      manifest.embeddedExtensions,
      screenStateFile,
      ...(manifest.blockPalette === undefined ? [] : [manifest.blockPalette]),
      ...assetEntries.map((name) => `assets/${name}`),
    ]);
    for (const name of files.keys()) {
      try {
        validateArchiveEntryName(name);
      } catch (cause) {
        throw new Sb3SourceError('unsafe-path', errorMessage(cause), {cause});
      }
      if (actorStateFiles.has(name)) continue;
      if (name.startsWith('extensions/')) {
        extensionFiles.push(name.slice('extensions/'.length));
      } else {
        assert(expected.has(name), `Unexpected source file: ${name}`);
      }
    }
    try {
      const {extensions} = validateExtensionLayout(
        json(manifest.embeddedExtensions),
        project,
        extensionFiles,
      );
      for (const extension of extensions) {
        if (extension.artifactLock !== undefined) {
          validateExtensionArtifactLock(
            extension.artifactLock,
            extension.id,
            files.get(extension.path),
          );
        }
      }
    } catch (cause) {
      throw new Sb3SourceError('invalid-extension', errorMessage(cause), {cause});
    }
  } catch (cause) {
    if (cause instanceof Sb3SourceError) throw cause;
    throw new Sb3SourceError('invalid-source', errorMessage(cause), {cause});
  }
}

/** Expand an SB3 into files suitable for opening as an Editor project folder. */
export function unpackSb3(bytes: Uint8Array): UnpackedSb3 {
  const expanded = expandArchive(bytes, archiveLimits);
  const references = new Set(
    validatedAssetReferences(expanded.project).map(({filename}) => filename),
  );
  for (const name of expanded.buildPaths) references.add(name);
  for (const name of references) {
    if (!expanded.assets.has(name)) {
      throw new Sb3SourceError('missing-asset', `Referenced asset is missing: ${name}`);
    }
  }
  const warnings: UnpackWarning[] = [];
  expanded.archiveEntries = expanded.archiveEntries.filter((name) => {
    if (
      name === 'project.json' ||
      name === screenStateEntry ||
      name === extensionLocksEntry ||
      references.has(name)
    )
      return true;
    if (name.endsWith('/')) {
      warnings.push({code: 'directory-entry', path: name});
    } else if (/^[a-f0-9]{32}\.[A-Za-z0-9]+$/u.test(name)) {
      expanded.assets.delete(name);
      warnings.push({code: 'unreferenced-asset', path: name});
    } else {
      throw new Sb3SourceError('unsupported-project', `Unsupported SB3 attachment: ${name}`);
    }
    return false;
  });
  const files = formatSourceFiles(expanded);
  validateSourceFiles(files);
  return {files, warnings};
}
