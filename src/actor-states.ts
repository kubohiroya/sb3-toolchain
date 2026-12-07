// SPDX-License-Identifier: MPL-2.0

/**
 * Actor state documents of TurboWarp Plus Editor (`@kubohiroya/turbowarp-plus-editor-actor-state`).
 *
 * In an SB3, the documents are YAML texts in the project's extension storage,
 * `extensionStorage.twplusactorstate.files`, keyed by their folder path `actor-states/<name>.yml`.
 * In a source folder, each document is that file, and the storage holds {@link actorStateReference}
 * in place of the texts. The folder's `actor-states/` directory is the list of documents: a file
 * added there is a document too. This module is shared by the Node and browser builds, so it must
 * not import Node built-ins.
 */

import {assert} from './assert';
import type {ProjectJson, UnknownRecord} from './types';

export const actorStateExtensionId = 'twplusactorstate';
export const actorStateDirectory = 'actor-states';
export const actorStateReference = `directory:${actorStateDirectory}`;

// The names the extension accepts: no separators or control characters, no leading dot or space,
// no trailing space, at most 100 characters.
const namePattern = /^(?![.\s])[^/\\:*?"<>|\u0000-\u001f]{1,100}(?<!\s)\.yml$/u;

const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Whether a folder path is a file that can hold an actor state document. */
export function isActorStatePath(path: string): boolean {
  return (
    path.startsWith(`${actorStateDirectory}/`) &&
    namePattern.test(path.slice(actorStateDirectory.length + 1))
  );
}

function storageOf(project: ProjectJson): UnknownRecord | null {
  const storage = (project as UnknownRecord).extensionStorage;
  if (!isRecord(storage)) return null;
  const own = storage[actorStateExtensionId];
  return isRecord(own) ? own : null;
}

/** Whether the project's storage refers to the folder's `actor-states/` directory. */
export function hasActorStateReference(project: ProjectJson): boolean {
  return storageOf(project)?.files === actorStateReference;
}

/**
 * Moves the documents out of the project, leaving the reference, and returns them by folder path.
 * A project whose storage is not a set of documents with valid paths is left as it is, so that
 * nothing is lost; its folder has no `actor-states/` files.
 */
export function extractActorStates(project: ProjectJson): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const storage = storageOf(project);
  if (!storage || !isRecord(storage.files)) return files;
  const entries = Object.entries(storage.files);
  if (!entries.every(([path, text]) => isActorStatePath(path) && typeof text === 'string')) {
    return files;
  }
  const encoder = new TextEncoder();
  for (const [path, text] of entries) files.set(path, encoder.encode(text as string));
  storage.files = actorStateReference;
  return files;
}

/**
 * Puts the documents back into the project in place of the reference, sorted by path, as the
 * extension writes them. `files` holds the folder's files under `actor-states/`, by folder path.
 * Files without a reference, a reference without the extension's storage, a nested directory and
 * text that is not UTF-8 are errors.
 */
export function resolveActorStates(
  project: ProjectJson,
  files: ReadonlyMap<string, Uint8Array>,
): void {
  for (const path of files.keys()) {
    assert(isActorStatePath(path), `Not an actor state file: ${path}`);
  }
  const storage = storageOf(project);
  if (storage?.files !== actorStateReference) {
    assert(
      files.size === 0,
      `${actorStateDirectory}/ holds files, but project.source.json does not refer to it`,
    );
    return;
  }
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const resolved: Record<string, string> = {};
  for (const path of [...files.keys()].sort()) {
    try {
      resolved[path] = decoder.decode(files.get(path));
    } catch {
      throw new Error(`Actor state file is not UTF-8 text: ${path}`);
    }
  }
  storage.files = resolved;
}
