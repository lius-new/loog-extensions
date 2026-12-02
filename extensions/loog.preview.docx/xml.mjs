// A small XML reader for the parts of a Word document. It reads elements, attributes and text.
// A document type declaration is refused, and only the five predefined entities and numeric
// character references are expanded, so a file cannot make the reader fetch or multiply anything.

// Producers choose their own prefixes, so the names are rewritten to the ones Word uses.
const namespaces = new Map([
  ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w'],
  ['http://purl.oclc.org/ooxml/wordprocessingml/main', 'w'],
  ['http://schemas.openxmlformats.org/drawingml/2006/main', 'a'],
  ['http://purl.oclc.org/ooxml/drawingml/main', 'a'],
  ['http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'wp'],
  ['http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing', 'wp'],
  ['http://schemas.openxmlformats.org/drawingml/2006/picture', 'pic'],
  ['http://purl.oclc.org/ooxml/drawingml/picture', 'pic'],
  ['http://schemas.openxmlformats.org/drawingml/2006/chart', 'c'],
  ['http://purl.oclc.org/ooxml/drawingml/chart', 'c'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'r'],
  ['http://purl.oclc.org/ooxml/officeDocument/relationships', 'r'],
  ['http://schemas.openxmlformats.org/package/2006/relationships', ''],
  ['http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc'],
  ['http://schemas.microsoft.com/office/word/2010/wordprocessingShape', 'wps'],
]);

const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
const decode = value => (value.includes('&')
  ? value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code) : '';
    }
    return entities[name] ?? whole;
  })
  : value);

const attributePattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Parses XML text into `{name, attrs, kids, text}`: `kids` are the child elements and `text` the
 * text directly inside the element. Throws for a document type declaration or malformed nesting.
 */
export function parseXml(source, {maxDepth = 128, maxNodes = 4_000_000} = {}) {
  const xml = typeof source === 'string' ? source : source.toString('utf8');
  let position = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const root = {name: '#root', attrs: {}, kids: [], text: ''};
  const stack = [{node: root, scope: new Map()}];
  let nodes = 0;
  const rename = (name, scope) => {
    const colon = name.indexOf(':');
    const prefix = colon < 0 ? '' : name.slice(0, colon);
    const local = colon < 0 ? name : name.slice(colon + 1);
    const uri = scope.get(prefix);
    const known = uri === undefined ? undefined : namespaces.get(uri);
    if (known === undefined) return name;
    return known ? known + ':' + local : local;
  };
  while (position < xml.length) {
    const open = xml.indexOf('<', position);
    const top = stack[stack.length - 1];
    if (open < 0) {
      top.node.text += decode(xml.slice(position));
      break;
    }
    if (open > position) top.node.text += decode(xml.slice(position, open));
    if (xml.startsWith('<!--', open)) {
      const end = xml.indexOf('-->', open + 4);
      if (end < 0) throw new Error('Malformed XML comment.');
      position = end + 3;
    } else if (xml.startsWith('<![CDATA[', open)) {
      const end = xml.indexOf(']]>', open + 9);
      if (end < 0) throw new Error('Malformed XML CDATA section.');
      top.node.text += xml.slice(open + 9, end);
      position = end + 3;
    } else if (xml.startsWith('<?', open)) {
      const end = xml.indexOf('?>', open + 2);
      if (end < 0) throw new Error('Malformed XML declaration.');
      position = end + 2;
    } else if (xml.startsWith('<!', open)) {
      throw new Error('XML document type declarations are not allowed.');
    } else if (xml[open + 1] === '/') {
      const end = xml.indexOf('>', open + 2);
      if (end < 0 || stack.length === 1) throw new Error('Malformed XML closing tag.');
      stack.pop();
      position = end + 1;
    } else {
      // The end of the tag: a `>` outside quotes.
      let end = open + 1;
      let quote = '';
      for (; end < xml.length; end++) {
        const character = xml[end];
        if (quote) {
          if (character === quote) quote = '';
        } else if (character === '"' || character === "'") quote = character;
        else if (character === '>') break;
      }
      if (end >= xml.length) throw new Error('Malformed XML tag.');
      const empty = xml[end - 1] === '/';
      const body = xml.slice(open + 1, empty ? end - 1 : end);
      const space = body.search(/\s/);
      const rawName = space < 0 ? body : body.slice(0, space);
      const raw = [];
      const scope = new Map(top.scope);
      if (space >= 0) {
        for (const [, name, double, single] of body.slice(space).matchAll(attributePattern)) {
          const value = decode(double ?? single ?? '');
          if (name === 'xmlns') scope.set('', value);
          else if (name.startsWith('xmlns:')) scope.set(name.slice(6), value);
          else raw.push([name, value]);
        }
      }
      if (++nodes > maxNodes) throw new Error('The document is too large to preview.');
      const attrs = {};
      for (const [name, value] of raw) {
        // An attribute without a prefix has no namespace; the others are renamed like elements.
        attrs[name.includes(':') ? rename(name, scope) : name] = value;
      }
      const node = {name: rename(rawName, scope), attrs, kids: [], text: ''};
      top.node.kids.push(node);
      if (!empty) {
        if (stack.length > maxDepth) throw new Error('The document is nested too deeply to preview.');
        stack.push({node, scope});
      }
      position = end + 1;
    }
  }
  if (stack.length !== 1) throw new Error('Malformed XML: an element is not closed.');
  return root.kids[0] ?? root;
}

/** The first child element with the name, or undefined. */
export function child(node, name) {
  return node?.kids.find(kid => kid.name === name);
}

export function children(node, name) {
  return node ? node.kids.filter(kid => kid.name === name) : [];
}
