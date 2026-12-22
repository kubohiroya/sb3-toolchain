// SPDX-License-Identifier: MPL-2.0

import {EventEmitter} from 'node:events';
import vm from 'node:vm';
import {expect, test} from 'vitest';
import {
  buildExtensionBundles,
  validateExtensionBundleConfigurations,
} from '../src/extension-bundle';

const header = (id: string) =>
  `// Name: ${id}\n// ID: ${id}\n// Description: A test member.\n// By: Test\n// License: MIT\n// Unsandboxed: required\n`;
const extensionOf = (id: string, methods = '') => `Scratch.extensions.register({
    getInfo: () => ({id: '${id}', name: '${id}', blocks: [{opcode: 'say', blockType: 'command', text: 'say'}]}),
    say() {},
    ${methods}
  });`;

/** Has no dispose(): releases its editor with the runtime and restores it with the next project. */
const restoring = `${header('restoring')}(function (Scratch) {
  const {runtime} = Scratch.vm;
  const register = () => Scratch.gui.blockEditors.registerSourceEditor(
    {extensionId: 'restoring', editorId: 'editor', opcodes: ['restoring_say']});
  let remove = register();
  runtime.on('RUNTIME_DISPOSED', () => { remove(); remove = null; Scratch.vm.log.push('released'); });
  runtime.on('PROJECT_LOADED', () => {
    Scratch.vm.log.push('loaded');
    if (!remove) remove = register();
  });
  Scratch.vm.on('LOCALE_CHANGED', () => Scratch.vm.log.push('locale'));
  const removed = () => Scratch.vm.log.push('removed listener heard');
  runtime.on('PROJECT_LOADED', removed);
  runtime.off('PROJECT_LOADED', removed);
  ${extensionOf('restoring')}
})(Scratch);
`;
/** Never releases anything. */
const leaking = `${header('leaking')}(function (Scratch) {
  Scratch.gui.blockEditors.registerSourceEditor(
    {extensionId: 'leaking', editorId: 'editor', opcodes: ['leaking_say']});
  Scratch.vm.runtime.once('PROJECT_LOADED', () => Scratch.vm.log.push('leaking loaded'));
  ${extensionOf('leaking')}
})(Scratch);
`;
const failing = `${header('failing')}(function (Scratch) {
  ${extensionOf('failing', "dispose() { Scratch.vm.log.push('disposed'); throw new Error('cleanup failed'); },")}
})(Scratch);
`;
const throwing = `${header('throwing')}(function (Scratch) {
  ${extensionOf('throwing')}
  throw new Error('cannot start');
})(Scratch);
`;

function bundleSource(sources: Record<string, string>, options: Record<string, unknown>) {
  const members = Object.keys(sources);
  const built = buildExtensionBundles({
    extensionBundles: [{id: 'bundle', name: 'Bundle', members, ...options}],
    extensionContents: new Map(
      Object.entries(sources).map(([id, source]) => [id, Buffer.from(source)]),
    ),
    extensions: members.map((id) => ({
      id,
      path: `extensions/${id}.js`,
      mediaType: 'text/javascript',
      parameters: [],
      encoding: 'base64' as const,
    })),
    project: {
      targets: [],
      extensions: members,
      extensionURLs: Object.fromEntries(
        members.map((id) => [id, `embedded-extension:extensions/${id}.js`]),
      ),
    },
  });
  return Buffer.from(built.extensionContents.get('bundle')!).toString();
}

/** A host that, like the Editor, refuses an editor that is still registered. */
function createHost() {
  const runtime = new EventEmitter();
  const hostVm = Object.assign(new EventEmitter(), {runtime, log: [] as string[]});
  const editors = new Set<string>();
  const errors: unknown[][] = [];
  const load = (source: string) => {
    let extension: any;
    vm.runInNewContext(source, {
      Scratch: {
        vm: hostVm,
        BlockType: {
          COMMAND: 'command',
          LABEL: 'label',
          BUTTON: 'button',
          EVENT: 'event',
          XML: 'xml',
        },
        extensions: {unsandboxed: true, register: (value: unknown) => (extension = value)},
        gui: Object.freeze({
          blockEditors: Object.freeze({
            apiVersion: 1,
            registerSourceEditor({extensionId, editorId}: Record<string, string>) {
              const key = `${extensionId}/${editorId}`;
              if (editors.has(key)) throw new Error('already registered');
              editors.add(key);
              return () => editors.delete(key);
            },
          }),
        }),
      },
      console: {error: (...args: unknown[]) => errors.push(args)},
    });
    extension.getInfo();
    return extension;
  };
  return {runtime, vm: hostVm, editors, errors, load};
}

test.each([
  [true, ['bundle/restoring__editor', 'bundle/leaking__editor']],
  [false, ['restoring/editor', 'leaking/editor']],
])(
  'ends every member before the next project (blockEditorRegistrations: %s)',
  async (blockEditorRegistrations, registered) => {
    const source = bundleSource(
      {restoring, leaking, failing},
      {blockEditorRegistrations, memberCleanup: true},
    );
    const host = createHost();
    const first = host.load(source);
    expect([...host.editors]).toEqual(registered);

    // The order of an extension loader: dispose, end the runtime, load again, announce the project.
    await first.dispose();
    expect(host.vm.log.sort()).toEqual(['disposed', 'released']);
    expect(host.editors.size).toBe(0);
    expect([...host.runtime.eventNames(), ...host.vm.eventNames()]).toEqual([]);
    // A member that cannot end is reported and does not stop the load.
    expect(host.errors).toHaveLength(1);

    host.vm.log.length = 0;
    host.runtime.emit('RUNTIME_DISPOSED');
    host.load(source);
    host.runtime.emit('PROJECT_LOADED');
    host.vm.emit('LOCALE_CHANGED');
    expect(host.vm.log).toEqual(['loaded', 'leaking loaded', 'locale']);

    // Disposing the old one again must not take the new registrations away.
    await first.dispose();
    expect([...host.editors]).toEqual(registered);
  },
);

test('members in use still release and restore their editors around a project', () => {
  const host = createHost();
  host.load(bundleSource({restoring, failing}, {memberCleanup: true}));
  host.runtime.emit('RUNTIME_DISPOSED');
  expect(host.editors.size).toBe(0);
  host.runtime.emit('PROJECT_LOADED');
  expect(host.editors.size).toBe(1);
});

test('a member that cannot start leaves nothing of the members before it', () => {
  const host = createHost();
  expect(() => host.load(bundleSource({leaking, throwing}, {memberCleanup: true}))).toThrow(
    'cannot start',
  );
  expect(host.editors.size).toBe(0);
  expect(host.runtime.eventNames()).toEqual([]);
});

test('runs without a GUI or a VM', async () => {
  let extension: any;
  const plain = (id: string) =>
    `${header(id).replace('// Unsandboxed: required\n', '')}(function (Scratch) {\n  ${extensionOf(id)}\n})(Scratch);\n`;
  vm.runInNewContext(
    bundleSource({alpha: plain('alpha'), beta: plain('beta')}, {memberCleanup: true}),
    {
      Scratch: {
        BlockType: {LABEL: 'label'},
        extensions: {unsandboxed: true, register: (value: unknown) => (extension = value)},
      },
    },
  );
  expect(extension.getInfo().id).toBe('bundle');
  await expect(extension.dispose()).resolves.toBeUndefined();
});

test('is off unless configured, and validates the option', () => {
  const members = {restoring, leaking};
  for (const blockEditorRegistrations of [true, false]) {
    const source = bundleSource(members, {blockEditorRegistrations});
    expect(bundleSource(members, {blockEditorRegistrations, memberCleanup: false})).toBe(source);
    expect(source).not.toContain('memberCleanup');
  }
  const configuration = {id: 'bundle', name: 'Bundle', members: ['alpha', 'beta']};
  const extensions = ['alpha', 'beta'].map((id) => ({
    id,
    path: `extensions/${id}.js`,
    mediaType: 'text/javascript',
    parameters: [],
    encoding: 'base64' as const,
  }));
  expect(
    validateExtensionBundleConfigurations([{...configuration, memberCleanup: true}], extensions)[0]
      .memberCleanup,
  ).toBe(true);
  expect(validateExtensionBundleConfigurations([configuration], extensions)[0]).not.toHaveProperty(
    'memberCleanup',
  );
  expect(() =>
    validateExtensionBundleConfigurations([{...configuration, memberCleanup: 'yes'}], extensions),
  ).toThrow('memberCleanup must be a boolean');
});
