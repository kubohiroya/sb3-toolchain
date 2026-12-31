// SPDX-License-Identifier: MPL-2.0

import {validateArchiveEntryName} from './archive';
import {assert} from './assert';
import {blockPaletteFile} from './block-palette';
import {validateExtensionArtifactLock} from './extension-artifact-lock';
import type {
  EmbeddedExtension,
  ProjectAssetReference,
  ProjectJson,
  ReferencedExtension,
  Sb3SourceManifest,
  UnknownRecord,
} from './types';

/** The source format version written for projects without block palette settings. */
export const sourceFormatVersion = 1;
/** The source format version written for projects with `block-palette.json`. */
export const blockPaletteSourceFormatVersion = 2;
/** Every source format version that readers accept. */
export const supportedSourceFormatVersions: readonly number[] = [1, 2];
/** `embedded-extensions.json` keeps its own version, independent of the source format. */
export const embeddedExtensionManifestFormatVersion = 1;
export const lockedExtensionManifestFormatVersion = 2;

/**
 * The screen state TurboWarp Plus Editor saves with a project (its tab layout, block palette settings and so on).
 * An SB3 carries it as this ZIP entry; Scratch and TurboWarp ignore it.
 */
export const screenStateEntry = 'tw-plus/workspace.json';
/** Where a source folder keeps the screen state: the same file the Editor writes in a project folder. */
export const screenStateFile = '.tw-plus/workspace.json';

export function isObject(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function assertSameFileSet(
  actualFiles: string[],
  expectedFiles: string[],
  description: string,
): void {
  const actual = new Set(actualFiles);
  const expected = new Set(expectedFiles);
  const missing = [...expected].filter((filePath) => !actual.has(filePath)).sort();
  const extra = [...actual].filter((filePath) => !expected.has(filePath)).sort();
  assert(
    missing.length === 0 && extra.length === 0,
    `${description} does not match its manifest. Missing: ${missing.join(', ') || '(none)'}. ` +
      `Extra: ${extra.join(', ') || '(none)'}.`,
  );
}

export function validateSourceManifest(manifest: unknown): asserts manifest is Sb3SourceManifest {
  assert(isObject(manifest), 'sb3-source.json must contain an object.');
  assert(
    supportedSourceFormatVersions.includes(manifest.formatVersion as number),
    `Unsupported SB3 source format version: ${manifest.formatVersion}`,
  );
  if (manifest.formatVersion === blockPaletteSourceFormatVersion) {
    assert(
      manifest.blockPalette === blockPaletteFile,
      `SB3 source format 2 requires ${blockPaletteFile}.`,
    );
  } else {
    assert(
      manifest.blockPalette === undefined,
      'sb3-source.json blockPalette requires SB3 source format 2.',
    );
  }
  assert(
    manifest.project === 'project.source.json',
    'SB3 source format 1 requires project.source.json.',
  );
  assert(
    manifest.embeddedExtensions === 'embedded-extensions.json',
    'SB3 source format 1 requires embedded-extensions.json.',
  );
  assert(
    manifest.assetsDirectory === 'assets',
    'SB3 source format 1 requires the assets directory.',
  );
  assert(
    Array.isArray(manifest.archiveEntries) && manifest.archiveEntries.length > 0,
    'sb3-source.json archiveEntries must be a non-empty array.',
  );

  const seenEntries = new Set<string>();
  let projectEntryCount = 0;
  for (const rawEntryName of manifest.archiveEntries as unknown[]) {
    const entryName = validateArchiveEntryName(rawEntryName);
    assert(!seenEntries.has(entryName), `Duplicate archive entry in manifest: ${entryName}`);
    assert(
      !entryName.endsWith('/'),
      `Directory ZIP entries are not supported in SB3 source format 1: ${entryName}`,
    );
    assert(
      !/^(?:0|[1-9][0-9]*)$/u.test(entryName),
      `Integer-like ZIP entry names cannot preserve JavaScript object order: ${entryName}`,
    );
    seenEntries.add(entryName);
    if (entryName === 'project.json') {
      projectEntryCount += 1;
    }
  }
  assert(projectEntryCount === 1, 'archiveEntries must contain project.json exactly once.');
}

/** Check a lock of an extension the project loads from an address against the bytes the project pins. */
export function validateReferencedExtensionLock(
  record: unknown,
  project: ProjectJson,
): asserts record is ReferencedExtension {
  assert(
    isObject(record) && Object.keys(record).length === 2 && typeof record.id === 'string',
    'Invalid referenced extension lock',
  );
  validateExtensionArtifactLock(record.artifactLock, record.id);
  const manifest = project.turboWarpPlus;
  const specs: unknown[] =
    isObject(manifest) && Array.isArray(manifest.extensions) ? manifest.extensions : [];
  const spec = specs.find((item) => isObject(item) && item.id === record.id);
  assert(
    isObject(spec) &&
      isObject(spec.source) &&
      (spec.source.type === 'remote-cacheable' || spec.source.type === 'remote-non-cacheable'),
    `Extension lock has no embedded artifact or pinned reference: ${record.id}`,
  );
  assert(
    spec.sha256 === record.artifactLock.bundleSHA256,
    `Extension lock does not match the pinned reference: ${record.id}`,
  );
}

export function validateExtensionLayout(
  extensionManifest: unknown,
  project: ProjectJson,
  extensionFiles: string[],
  validateManagedSource?: (extension: EmbeddedExtension) => unknown,
): {
  extensionBundles: unknown;
  extensions: EmbeddedExtension[];
  referencedExtensions: ReferencedExtension[];
} {
  assert(isObject(extensionManifest), 'embedded-extensions.json must contain an object.');
  assert(
    [embeddedExtensionManifestFormatVersion, lockedExtensionManifestFormatVersion].includes(
      extensionManifest.formatVersion as number,
    ),
    `Unsupported embedded extension manifest version: ${extensionManifest.formatVersion}`,
  );
  assert(
    Array.isArray(extensionManifest.extensions),
    'embedded-extensions.json extensions must be an array.',
  );

  const extensionUrls: unknown = project.extensionURLs ?? {};
  assert(
    isObject(extensionUrls),
    'project.source.json extensionURLs must be an object when present.',
  );
  const extensionsById = new Map<string, EmbeddedExtension>();
  const expectedFiles: string[] = [];
  const extensions: EmbeddedExtension[] = [];

  for (const entry of extensionManifest.extensions as unknown[]) {
    assert(isObject(entry), 'Each embedded extension manifest entry must be an object.');
    const extension = entry as unknown as EmbeddedExtension;
    if (extension.artifactLock !== undefined) {
      assert(
        extensionManifest.formatVersion === lockedExtensionManifestFormatVersion,
        'Extension artifact locks require embedded manifest format 2',
      );
      validateExtensionArtifactLock(extension.artifactLock, extension.id);
    }
    assert(
      typeof extension.id === 'string' && /^[A-Za-z0-9._-]+$/u.test(extension.id),
      `Invalid embedded extension ID: ${JSON.stringify(extension.id)}`,
    );
    assert(!extensionsById.has(extension.id), `Duplicate embedded extension ID: ${extension.id}`);
    const expectedPath = `extensions/${extension.id}.js`;
    assert(
      extension.path === expectedPath,
      `Embedded extension path must match its ID: expected ${expectedPath}, got ${extension.path}`,
    );
    assert(
      typeof extension.mediaType === 'string' &&
        extension.mediaType.length > 0 &&
        !/[;,\r\n]/u.test(extension.mediaType),
      `Invalid media type for embedded extension ${extension.id}: ${extension.mediaType}`,
    );
    assert(
      Array.isArray(extension.parameters) &&
        extension.parameters.every(
          (parameter) =>
            typeof parameter === 'string' && parameter.length > 0 && !/[;,\r\n]/u.test(parameter),
        ),
      `Invalid data URL parameters for embedded extension ${extension.id}.`,
    );
    assert(
      extension.encoding === 'base64' || extension.encoding === 'percent',
      `Unsupported encoding for embedded extension ${extension.id}: ${extension.encoding}`,
    );
    assert(
      extensionUrls[extension.id] === `embedded-extension:${extension.path}`,
      `project.source.json mapping does not match embedded extension ${extension.id}.`,
    );
    if (extension.source !== undefined) {
      assert(isObject(extension.source), `Invalid source for embedded extension ${extension.id}.`);
      const sidecar = extension.source.apiManifest;
      assert(
        sidecar === undefined ||
          (isObject(sidecar) && sidecar.path === `extensions/${extension.id}.manifest.json`),
        `Invalid API manifest path for embedded extension ${extension.id}.`,
      );
    }
    validateManagedSource?.(extension);
    extensionsById.set(extension.id, extension);
    extensions.push(extension);
    expectedFiles.push(`${extension.id}.js`);
    if (extension.source?.apiManifest) {
      expectedFiles.push(extension.source.apiManifest.path.slice('extensions/'.length));
    }
  }

  for (const [extensionId, extensionUrl] of Object.entries(extensionUrls)) {
    assert(
      typeof extensionUrl !== 'string' || !extensionUrl.startsWith('data:'),
      `project.source.json still contains an embedded data URL: ${extensionId}`,
    );
    if (typeof extensionUrl === 'string' && extensionUrl.startsWith('embedded-extension:')) {
      assert(
        extensionsById.has(extensionId),
        `project.source.json has no metadata for embedded extension ${extensionId}.`,
      );
    }
  }

  assertSameFileSet(extensionFiles, expectedFiles, 'Embedded extension files');
  const referencedExtensions: ReferencedExtension[] = [];
  if (extensionManifest.referencedExtensions !== undefined) {
    assert(
      extensionManifest.formatVersion === lockedExtensionManifestFormatVersion &&
        Array.isArray(extensionManifest.referencedExtensions),
      'Referenced extension locks require embedded manifest format 2',
    );
    const seen = new Set(extensionsById.keys());
    for (const record of extensionManifest.referencedExtensions as unknown[]) {
      validateReferencedExtensionLock(record, project);
      assert(!seen.has(record.id), `Duplicate extension lock: ${record.id}`);
      seen.add(record.id);
      referencedExtensions.push(record);
    }
  }
  return {
    extensionBundles: extensionManifest.extensionBundles,
    extensions,
    referencedExtensions,
  };
}

function collectAssetReferences(
  project: ProjectJson,
): {asset: ProjectAssetReference; description: string}[] {
  assert(Array.isArray(project.targets), 'project.source.json targets must be an array.');
  const references: {asset: ProjectAssetReference; description: string}[] = [];
  for (const [targetIndex, target] of (project.targets as unknown[]).entries()) {
    assert(isObject(target), `Project target ${targetIndex} must be an object.`);
    for (const [collectionName, kind] of [
      ['costumes', 'costume'],
      ['sounds', 'sound'],
    ] as const) {
      const assets: unknown = target[collectionName] ?? [];
      assert(
        Array.isArray(assets),
        `Project target ${targetIndex} ${collectionName} must be an array.`,
      );
      for (const [assetIndex, asset] of (assets as unknown[]).entries()) {
        assert(isObject(asset), `Project ${kind} ${targetIndex}:${assetIndex} must be an object.`);
        references.push({asset, description: `${kind} ${targetIndex}:${assetIndex}`});
      }
    }
  }
  const fonts = project.customFonts ?? [];
  assert(Array.isArray(fonts), 'project.source.json customFonts must be an array.');
  for (const [index, font] of fonts.entries()) {
    if (!isObject(font) || font.system !== false || font.md5ext === undefined) continue;
    const md5ext = font.md5ext;
    const match = typeof md5ext === 'string' && /^([a-f0-9]{32})\.(ttf|otf|woff2?)$/u.exec(md5ext);
    assert(match, `Invalid font asset reference for font ${index}: ${md5ext}`);
    const [, assetId, dataFormat] = match;
    references.push({asset: {assetId, dataFormat, md5ext}, description: `font ${index}`});
  }
  return references;
}

export function collectSourceAssetReferences(
  project: ProjectJson,
): {filename: string; description: string}[] {
  return collectAssetReferences(project).map(({asset, description}) => {
    assert(
      typeof asset.assetId === 'string' && /^[a-f0-9]{32}$/u.test(asset.assetId),
      `Invalid assetId for ${description}: ${asset.assetId}`,
    );
    assert(
      typeof asset.dataFormat === 'string' && /^[A-Za-z0-9]+$/u.test(asset.dataFormat),
      `Invalid dataFormat for ${description}: ${asset.dataFormat}`,
    );
    const expectedFilename = `${asset.assetId}.${asset.dataFormat}`;
    assert(
      asset.md5ext === expectedFilename,
      `Asset filename mismatch for ${description}: expected ${expectedFilename}, got ${asset.md5ext}`,
    );
    return {filename: expectedFilename, description};
  });
}
