// SPDX-License-Identifier: MPL-2.0
import {validateManifest} from '@kubohiroya/turbowarp-extension-loader';

import {assert} from './assert';
import {artifactSHA256} from './extension-artifact-lock';
import {isObject} from './source-format';
import type {ProjectJson} from './types';

export function hasSourceBuildManifest(project: ProjectJson) {
  return isObject(project.turboWarpPlus) && project.turboWarpPlus.schemaVersion === 2;
}

// Keep the synchronous browser API offline. The Loader validates the receipt and paths.
// The bytes remain opaque assets; importing them never authorizes execution.
export function sourceBuildPaths(
  project: ProjectJson,
  read: (name: string) => Uint8Array | undefined,
) {
  const paths = new Set<string>();
  if (!hasSourceBuildManifest(project)) return paths;
  const manifest = validateManifest(project.turboWarpPlus);
  const ids = new Set(manifest.extensions.map(({id}) => id));
  assert(
    ids.size > 0 &&
      Array.isArray(project.extensions) &&
      project.extensions.length === ids.size &&
      project.extensions.every((id) => typeof id === 'string' && ids.delete(id)),
    'Project and source build IDs must match.',
  );
  assert(
    project.extensionURLs === undefined ||
      (isObject(project.extensionURLs) && Object.keys(project.extensionURLs).length === 0),
    'Cannot mix source builds and extensionURLs.',
  );
  for (const spec of manifest.extensions) {
    assert(
      spec.build && spec.source.type === 'embedded-file' && spec.execution === 'sandboxed',
      'Expected a sandboxed source build.',
    );
    const files = new Map<string, Uint8Array>();
    for (const {file, path, sha256} of spec.build.artifacts) {
      assert(!paths.has(path), 'Duplicate source build path.');
      const bytes = read(path);
      assert(
        bytes &&
          bytes.length > 0 &&
          bytes.length <= 4 * 1024 * 1024 &&
          artifactSHA256(bytes) === sha256,
        'Invalid source build artifact: ' + path,
      );
      paths.add(path);
      files.set(file, bytes);
    }
    const json = (file: string) => {
      const bytes = files.get(file);
      assert(bytes, 'Missing source build file: ' + file);
      const data: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
      assert(isObject(data), 'Invalid source build JSON: ' + file);
      return data;
    };
    const markerFile = 'extension-development.json';
    assert(files.get(markerFile)!.length <= 8192, 'Oversized source build marker.');
    const marker = json(markerFile);
    const bundle = spec.build.artifacts.find((a) => a.file.endsWith('.js'))!.file;
    const apiFile = 'extension-manifest.json',
      mapFile = bundle + '.map';
    for (const [key, file] of Object.entries({bundle, api: apiFile, sourceMap: mapFile})) {
      const ref = marker[key];
      assert(
        isObject(ref) && ref.file === file && ref.sha256 === spec.build.receipt.outputs[file],
        'Source build marker mismatch.',
      );
    }
    const api = json(apiFile),
      map = json(mapFile);
    assert(
      marker.formatVersion === 1 &&
        marker.id === spec.id &&
        api.formatVersion === 1 &&
        api.id === spec.id &&
        Array.isArray(api.blocks) &&
        Array.isArray(api.menus),
      'Invalid source build identity.',
    );
    assert(
      map.version === 3 &&
        Array.isArray(map.sources) &&
        map.sources.length <= 128 &&
        (map.sourceRoot === undefined || map.sourceRoot === '') &&
        map.sources.every(
          (source) =>
            source === '[external]' ||
            (typeof source === 'string' &&
              source.length <= 512 &&
              source.startsWith('src/') &&
              !/[\\:\u0000-\u001f]/u.test(source) &&
              source.split('/').every((part) => part && part !== '.' && part !== '..')),
        ),
      'Invalid source build map.',
    );
  }
  return paths;
}
