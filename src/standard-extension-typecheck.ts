// SPDX-License-Identifier: MPL-2.0

import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type * as TypeScript from 'typescript';

const sourceRoot = '/__turbowarp_extension_source__';
const libraryRoot = '/__turbowarp_extension_typescript__';
const libraries = ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'];
const libraryFile = /^lib\.[a-z0-9.]+\.d\.ts$/u;

async function loadLibraries(ts: typeof TypeScript, signal?: AbortSignal) {
  const directory = path.dirname(ts.getDefaultLibFilePath({}));
  const sources = new Map<string, string>();
  const pending = [...libraries];
  for (const name of pending) {
    signal?.throwIfAborted();
    if (!libraryFile.test(name)) throw new Error('Invalid host TypeScript library reference');
    const file = `${libraryRoot}/${name}`;
    if (sources.has(file)) continue;
    const text = await readFile(path.join(directory, name), 'utf8');
    sources.set(file, text);
    for (const reference of ts.preProcessFile(text).libReferenceDirectives) {
      pending.push(`lib.${reference.fileName}.d.ts`);
    }
  }
  return sources;
}

type TypeDiagnostic = {
  code: 'TYPE_ERROR';
  loc: {file: string; line: number; column: number};
};

/** Check the entry's source graph and snapshot declarations without consulting the project filesystem. */
export async function checkStandardExtensionTypes(
  snapshot: ReadonlyMap<string, {text: string}>,
  entry: string,
  resolveImport: (importer: string, request: string) => string | undefined,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const {default: ts} = await import('typescript');
  if (ts.version !== '5.9.3') throw new Error('Unsupported host TypeScript version');
  const librarySources = await loadLibraries(ts, signal);
  const relativeFile = (file: string) =>
    file.startsWith(`${sourceRoot}/`) ? file.slice(sourceRoot.length + 1) : undefined;
  const read = (file: string) => {
    const relative = relativeFile(file);
    return relative === undefined ? librarySources.get(file) : snapshot.get(relative)?.text;
  };
  const extensionOf = (file: string): TypeScript.Extension => {
    if (file.endsWith('.d.ts')) return ts.Extension.Dts;
    if (file.endsWith('.ts')) return ts.Extension.Ts;
    return file.endsWith('.json') ? ts.Extension.Json : ts.Extension.Js;
  };
  const options: TypeScript.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: libraries,
    libReplacement: false,
    types: [],
    typeRoots: [],
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    isolatedModules: true,
    resolveJsonModule: true,
    allowJs: true,
    skipLibCheck: true,
    noEmit: true,
  };
  const host: TypeScript.CompilerHost = {
    getSourceFile(file, languageVersion) {
      signal?.throwIfAborted();
      const text = read(file);
      return text === undefined
        ? undefined
        : ts.createSourceFile(file, text, languageVersion, true);
    },
    getDefaultLibFileName: () => `${libraryRoot}/lib.d.ts`,
    getDefaultLibLocation: () => libraryRoot,
    writeFile() {
      throw new Error('The standard TypeScript check does not emit files');
    },
    getCurrentDirectory: () => sourceRoot,
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (file) => read(file) !== undefined,
    readFile: read,
    resolveModuleNames(requests, file) {
      const importer = relativeFile(file);
      return requests.map((request) => {
        const target = importer === undefined ? undefined : resolveImport(importer, request);
        return target === undefined
          ? undefined
          : {resolvedFileName: `${sourceRoot}/${target}`, extension: extensionOf(target)};
      });
    },
  };
  const rootNames = [
    ...libraries.map((file) => `${libraryRoot}/${file}`),
    `${sourceRoot}/${entry}`,
    ...[...snapshot.keys()]
      .filter((file) => file.startsWith('src/') && file.endsWith('.d.ts'))
      .sort()
      .map((file) => `${sourceRoot}/${file}`),
  ];
  const program = ts.createProgram(rootNames, options, host);
  const cancellation = {
    isCancellationRequested: () => signal?.aborted ?? false,
    throwIfCancellationRequested: () => signal?.throwIfAborted(),
  };
  const failures = ts
    .getPreEmitDiagnostics(program, undefined, cancellation)
    .filter(({category}) => category === ts.DiagnosticCategory.Error);
  if (!failures.length) return;
  const diagnostics = failures.flatMap(({file, start}): TypeDiagnostic[] => {
    if (!file || start === undefined) return [];
    const relative = relativeFile(file.fileName);
    if (!relative || !snapshot.has(relative)) return [];
    const {line, character} = file.getLineAndCharacterOfPosition(start);
    return [{code: 'TYPE_ERROR', loc: {file: relative, line: line + 1, column: character}}];
  });
  throw Object.assign(new Error('Standard extension TypeScript check failed'), {
    code: 'TYPE_ERROR',
    errors: diagnostics.slice(0, 16),
  });
}
