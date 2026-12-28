// SPDX-License-Identifier: MPL-2.0

import vm from 'node:vm';
import {expect, test} from 'vitest';
import {buildExtensionBundles} from '../src/extension-bundle';

const member = (id: string, blocks: unknown[]): string => `// Name: ${id}
// ID: ${id}
// Description: A test member.
// By: Test
// License: MIT
Scratch.extensions.register({
  getInfo: () => ({
    id: '${id}',
    name: '${id}',
    blocks: ${JSON.stringify(blocks)},
    menus: {choice: ['a', 'b']},
    customFieldTypes: {picker: {}},
  }),
  say() {},
});
`;
const say = {blockType: 'command', opcode: 'say', text: 'say'};

function paletteBlock(xml: unknown, options: Record<string, unknown> = {}): any {
  const sources = {
    alpha: member('alpha', [say, {blockType: 'xml', extra: 1, xml}]),
    beta: member('beta', [say]),
  };
  const members = Object.keys(sources);
  const built = buildExtensionBundles({
    extensionBundles: [{id: 'packed', name: 'Packed', members, ...options}],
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
  vm.runInNewContext(Buffer.from(built.extensionContents.get('packed')!).toString(), {
    Scratch: {
      BlockType: {BUTTON: 'button', COMMAND: 'command', EVENT: 'event', LABEL: 'label', XML: 'xml'},
      extensions: {register: (value: unknown) => (extension = value)},
      vm: {},
    },
  });
  return extension.getInfo().blocks.find((block: any) => block?.blockType === 'xml');
}
const rewritten = (xml: string): string => paletteBlock(xml).xml;

test('renames member blocks and leaves other content of the XML unchanged', () => {
  expect(
    rewritten(
      `<block id="alpha_say" type="alpha_say"><value name="alpha_say"><shadow type='beta_say'/></value></block>` +
        '<block type="motion_movesteps"><value name="STEPS"><shadow type="math_number"><field name="NUM">alpha_say</field></shadow></value></block>' +
        '<button text="a > b" callbackKey="alpha_say"></button><!-- <block type="alpha_say"> -->',
    ),
  ).toBe(
    `<block id="alpha_say" type="packed_alpha__say"><value name="alpha_say"><shadow type="packed_beta__say"/></value></block>` +
      '<block type="motion_movesteps"><value name="STEPS"><shadow type="math_number"><field name="NUM">alpha_say</field></shadow></value></block>' +
      '<button text="a > b" callbackKey="alpha_say"></button><!-- <block type="alpha_say"> -->',
  );
});

test('renames a menu block and its field as the VM names the menus of the bundle', () => {
  expect(
    rewritten(
      '<block type="alpha_say"><field name="choice">a</field><value name="V"><shadow type="alpha_menu_choice"><field name="choice">b</field></shadow></value></block>',
    ),
  ).toBe(
    '<block type="packed_alpha__say"><field name="choice">a</field><value name="V"><shadow type="packed_menu_alpha__choice"><field name="alpha__choice">b</field></shadow></value></block>',
  );
});

test('renames the block information of a dynamic block', () => {
  const info = {
    opcode: 'say',
    isDynamic: true,
    text: `alpha_say <"'&> type="alpha_say" [A] [B] [C]`,
    arguments: {
      A: {type: 'string', menu: 'choice'},
      B: {type: 'picker'},
      C: {type: 'number'},
    },
  };
  const attribute = (value: unknown) =>
    JSON.stringify(value).replace(/[<>&'"]/gu, (character) => `&#${character.charCodeAt(0)};`);
  const result = rewritten(
    `<block type="alpha_say"><mutation blockInfo="${attribute(info)}"></mutation></block>`,
  );
  const saved =
    /^<block type="packed_alpha__say"><mutation blockInfo="([^"<>]*)"><\/mutation><\/block>$/u
      .exec(result)![1]
      .replace(
        /&(amp|lt|gt|quot|apos);/gu,
        (_match, name) => ({amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"})[name as string]!,
      );
  expect(JSON.parse(saved)).toEqual({
    ...info,
    opcode: 'alpha__say',
    arguments: {
      A: {type: 'string', menu: 'alpha__choice'},
      B: {type: 'alpha__picker'},
      C: {type: 'number'},
    },
  });
});

test('keeps the other properties of an XML entry and puts it in the palette group of its member', () => {
  expect(paletteBlock('<label text="x"/>', {paletteGroups: 'members'})).toMatchObject({
    extra: 1,
    paletteGroup: 'alpha',
    xml: '<label text="x"/>',
  });
});

test('rejects an XML entry without XML text', () => {
  expect(() => paletteBlock(1)).toThrow('Invalid XML block in static bundle member alpha.');
});
