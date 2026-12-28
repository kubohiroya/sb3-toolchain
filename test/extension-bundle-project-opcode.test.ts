// SPDX-License-Identifier: MPL-2.0

import vm from 'node:vm';
import {expect, test} from 'vitest';
import {buildExtensionBundles} from '../src/extension-bundle';

const member = (id: string, blocks: string, body = '') => `// Name: ${id}
// ID: ${id}
// Description: A test member.
// By: Test
// License: MIT
${body}
Scratch.extensions.register({
  getInfo: () => ({id: '${id}', name: '${id}', blocks: ${blocks}}),
  call: (args) => args.mutation,
  other() {},
});
`;
const plain = `[{opcode: 'call', blockType: 'command', text: 'call'}]`;
const finder = `const {runtime} = Scratch.vm;
Scratch.results.push([
  Scratch.extensions.projectOpcode('finder_call'),
  Scratch.extensions.projectOpcode('plain_call'),
  Scratch.extensions.projectOpcode('motion_movesteps'),
]);
runtime.extensionManager.refreshBlocks('finder');
Scratch.vm.extensionManager.refreshBlocks('text');
Scratch.results.push(runtime.extensionManager.isLoaded());`;

function load(sources: Record<string, string>) {
  const members = Object.keys(sources);
  const built = buildExtensionBundles({
    extensionBundles: [{id: 'packed', name: 'Packed', members}],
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
  let extension: any;
  const refreshed: string[] = [];
  const results: unknown[] = [];
  const extensionManager = {
    loaded: true,
    isLoaded() {
      return this.loaded;
    },
    refreshBlocks: (id: string) => refreshed.push(id),
  };
  const source = Buffer.from(built.extensionContents.get('packed')!).toString();
  vm.runInNewContext(source, {
    Scratch: {
      BlockType: {BUTTON: 'button', COMMAND: 'command', EVENT: 'event', LABEL: 'label', XML: 'xml'},
      extensions: {register: (value: unknown) => (extension = value)},
      results,
      vm: {extensionManager, runtime: {extensionManager, targets: []}},
    },
  });
  return {extension, refreshed, results, source};
}

test('tells a member the opcodes of its blocks in the project and refreshes the bundle for it', () => {
  const {refreshed, results} = load({
    finder: member('finder', plain, finder),
    plain: member('plain', plain),
  });
  expect(JSON.parse(JSON.stringify(results))).toEqual([
    ['packed_finder__call', 'plain_call', 'motion_movesteps'],
    true,
  ]);
  expect(refreshed).toEqual(['packed', 'text']);
});

test('keeps every shape of a dynamic block of such a member', () => {
  const shapes = `[
    {opcode: 'call', blockType: 'command', isDynamic: true, hideFromPalette: true, text: 'call'},
    {opcode: 'call', blockType: 'command', isDynamic: true, text: 'call add'},
  ]`;
  const {extension} = load({
    finder: member('finder', shapes, finder),
    plain: member('plain', plain),
  });
  const shown = () =>
    extension
      .getInfo()
      .blocks.filter((block: any) => block?.opcode === 'finder__call')
      .map(({text, func}: any) => [text, func]);
  expect(shown()).toEqual([
    ['call', 'finder__call'],
    ['call add', 'finder__call'],
  ]);
  expect(shown()).toHaveLength(2);
  expect(extension.finder__call({mutation: 'shape'})).toBe('shape');
});

test.each([
  ['static', `[...${plain}, ...${plain}]`],
  [
    'differently handled',
    `[{opcode: 'call', isDynamic: true, text: 'a'}, {opcode: 'call', func: 'other', isDynamic: true, text: 'b'}]`,
  ],
])('still rejects a %s block with a repeated opcode', (_name, blocks) => {
  const {extension} = load({
    finder: member('finder', blocks, finder),
    plain: member('plain', plain),
  });
  expect(() => extension.getInfo()).toThrow('Duplicate static bundle opcode: finder__call');
});

test('adds nothing to a bundle whose members do not ask', () => {
  const {source} = load({first: member('first', plain), plain: member('plain', plain)});
  expect(source).not.toMatch(/projectOpcode|bundleExtensionManager/u);
});
