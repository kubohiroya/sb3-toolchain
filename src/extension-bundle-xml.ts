/** Whether a member's code names the XML block type, as `BlockType.XML` or as its value. */
export function mentionsXmlBlocks(source: string): boolean {
  return /\bXML\b|(["'`])xml\1/u.test(source);
}

/**
 * Runtime source that renames the blocks inside a member's own palette XML.
 *
 * The XML names blocks as the VM registers them for a separate extension (`alpha_run`). In a bundle
 * they are registered under the bundle (`bundle_alpha__run`), so the names are mapped the same way as
 * the opcodes of ordinary blocks. Everything else in the XML is passed through unchanged. Tags are
 * tokenized rather than parsed with DOMParser, which is absent outside of a browser page.
 */
export function memberXmlSource(): string {
  return String.raw`  const xmlUnescape = (value) => value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/giu,
    (_match, decimal, hexadecimal, name) => name
      ? {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"}[name.toLowerCase()]
      : String.fromCodePoint(decimal ? Number(decimal) : parseInt(hexadecimal, 16)),
  );

  const rewriteMemberXml = (componentId, info, xml) => {
    if (typeof xml !== 'string') throw new Error('Invalid XML block in static bundle member ' + componentId + '.');
    const namespace = componentId + '__';
    const menuPrefix = componentId + '_menu_';
    const own = (object, name) => Object.prototype.hasOwnProperty.call(object || {}, name);
    const menuOf = (type) => {
      const name = type.startsWith(menuPrefix) ? type.slice(menuPrefix.length) : null;
      return name !== null && own(info.menus, name) ? name : null;
    };
    const rewriteAttribute = (tag, attributeName, rewrite) => tag.replace(
      /([^\s=<>"'/]+)(\s*=\s*)("[^"]*"|'[^']*')/gu,
      (attribute, name, equals, quoted) => name === attributeName
        ? name + equals + '"' + xmlEscape(rewrite(xmlUnescape(quoted.slice(1, -1)))) + '"'
        : attribute,
    );
    const rewriteBlockInfo = (json) => {
      let blockInfo;
      try {
        blockInfo = JSON.parse(json);
      } catch (_error) {
        return json;
      }
      if (!blockInfo || typeof blockInfo !== 'object' || typeof blockInfo.opcode !== 'string') return json;
      blockInfo.opcode = namespace + blockInfo.opcode;
      for (const argument of Object.values(blockInfo.arguments || {})) {
        if (!argument || typeof argument !== 'object') continue;
        if (typeof argument.menu === 'string') argument.menu = namespace + argument.menu;
        if (typeof argument.type === 'string' && own(info.customFieldTypes, argument.type)) {
          argument.type = namespace + argument.type;
        }
      }
      return JSON.stringify(blockInfo);
    };
    // The block being read: which menu it is, and whether its saved block information is the member's.
    let menuName = null;
    let ownBlock = false;
    return xml.replace(
      /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<([A-Za-z][\w:.-]*)(?:[^<>"']|"[^"]*"|'[^']*')*>/gu,
      (tag, tagName) => {
        if (tagName === 'block' || tagName === 'shadow') {
          menuName = null;
          ownBlock = false;
          return rewriteAttribute(tag, 'type', (type) => {
            ownBlock = type.startsWith(componentId + '_');
            menuName = menuOf(type);
            return menuName === null
              ? rewriteBundleOpcode(type)
              : BUNDLE_ID + '_menu_' + namespace + menuName;
          });
        }
        if (tagName === 'mutation' && ownBlock) return rewriteAttribute(tag, 'blockInfo', rewriteBlockInfo);
        if (tagName === 'field' && menuName !== null) {
          return rewriteAttribute(tag, 'name', (name) => (name === menuName ? namespace + name : name));
        }
        return tag;
      },
    );
  };

`;
}
