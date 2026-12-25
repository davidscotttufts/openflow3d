// A small XML reader for FMU model descriptions: elements and their
// attributes, nothing else (text, comments, processing instructions and CDATA
// are skipped). A document type declaration is refused, so no entity can
// expand; only the five predefined entities and character references are
// decoded. No dependency, no DOM: it runs the same in Node and a page.

/** One element: its name, attributes and child elements (text is dropped). */
export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
}

/** Sizes the reader is held to. */
export const XML_LIMITS = {
  /** Longest document, in characters. */
  maxLength: 64 * 1024 * 1024,
  /** Deepest nesting of elements. */
  maxDepth: 64,
  /** Most elements in one document. */
  maxElements: 2_000_000,
} as const;

/** Thrown when the text is not XML this reader accepts; `offset` is where it went wrong. */
export class XmlError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(`${message} (at character ${offset})`);
    this.name = 'XmlError';
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const NAME_START = /[A-Za-z_:À-￿]/;
const NAME_CHAR = /[A-Za-z0-9_:.\-·À-￿]/;

function decode(s: string, at: number): string {
  if (!s.includes('&')) return s;
  return s.replace(/&([^;&\s]{1,10});/g, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      if (!Number.isInteger(code) || code < 1 || code > 0x10ffff) throw new XmlError(`bad character reference ${whole}`, at);
      return String.fromCodePoint(code);
    }
    const e = ENTITIES[ref];
    if (e === undefined) throw new XmlError(`unknown entity ${whole} (only &lt; &gt; &amp; &quot; &apos; and character references are read)`, at);
    return e;
  });
}

/** Read an XML document into its root element. Throws `XmlError` on anything malformed. */
export function parseXml(text: string): XmlElement {
  if (typeof text !== 'string') throw new TypeError('parseXml: text must be a string');
  if (text.length > XML_LIMITS.maxLength) throw new XmlError(`the document is ${text.length} characters, more than ${XML_LIMITS.maxLength}`, 0);
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let count = 0;
  const skipTo = (end: string, what: string) => {
    const j = text.indexOf(end, i);
    if (j < 0) throw new XmlError(`${what} is not closed`, i);
    i = j + end.length;
  };
  const readName = (): string => {
    const start = i;
    if (i >= n || !NAME_START.test(text[i]!)) throw new XmlError(`a name was expected, got ${JSON.stringify(text.slice(i, i + 10))}`, i);
    i++;
    while (i < n && NAME_CHAR.test(text[i]!)) i++;
    return text.slice(start, i);
  };
  const skipSpace = () => {
    while (i < n && (text[i] === ' ' || text[i] === '\n' || text[i] === '\r' || text[i] === '\t')) i++;
  };
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      if (text.slice(i).trim() && !stack.length) throw new XmlError('text outside the root element', i);
      break;
    }
    if (!stack.length && text.slice(i, lt).trim()) throw new XmlError('text outside the root element', i);
    i = lt;
    if (text.startsWith('<!--', i)) {
      skipTo('-->', 'a comment');
    } else if (text.startsWith('<?', i)) {
      skipTo('?>', 'a processing instruction');
    } else if (text.startsWith('<![CDATA[', i)) {
      if (!stack.length) throw new XmlError('CDATA outside the root element', i);
      skipTo(']]>', 'a CDATA section');
    } else if (text.startsWith('<!', i)) {
      throw new XmlError('a document type declaration (<!DOCTYPE ...>) is not accepted in a model description', i);
    } else if (text[i + 1] === '/') {
      i += 2;
      const name = readName();
      skipSpace();
      if (text[i] !== '>') throw new XmlError(`">" expected after </${name}`, i);
      i++;
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlError(`</${name}> does not close ${open ? `<${open.name}>` : 'any element'}`, i);
    } else {
      i++;
      const name = readName();
      const el: XmlElement = { name, attrs: Object.create(null) as Record<string, string>, children: [] };
      if (++count > XML_LIMITS.maxElements) throw new XmlError(`more than ${XML_LIMITS.maxElements} elements`, i);
      let selfClosing = false;
      for (;;) {
        const before = i;
        skipSpace();
        if (text[i] === '/' && text[i + 1] === '>') {
          i += 2;
          selfClosing = true;
          break;
        }
        if (text[i] === '>') {
          i++;
          break;
        }
        if (i === before) throw new XmlError(`space, ">" or "/>" expected in <${name}>`, i);
        const attr = readName();
        skipSpace();
        if (text[i] !== '=') throw new XmlError(`"=" expected after attribute ${attr}`, i);
        i++;
        skipSpace();
        const q = text[i];
        if (q !== '"' && q !== "'") throw new XmlError(`a quoted value expected for attribute ${attr}`, i);
        const end = text.indexOf(q, i + 1);
        if (end < 0) throw new XmlError(`the value of attribute ${attr} is not closed`, i);
        const raw = text.slice(i + 1, end);
        if (raw.includes('<')) throw new XmlError(`"<" in the value of attribute ${attr}`, i);
        if (attr in el.attrs) throw new XmlError(`attribute ${attr} given twice in <${name}>`, i);
        el.attrs[attr] = decode(raw, i).replace(/[\t\n\r]/g, ' ');
        i = end + 1;
      }
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(el);
      else if (root) throw new XmlError('a second root element', i);
      else root = el;
      if (!selfClosing) {
        if (stack.length >= XML_LIMITS.maxDepth) throw new XmlError(`elements nested deeper than ${XML_LIMITS.maxDepth}`, i);
        stack.push(el);
      }
    }
  }
  if (stack.length) throw new XmlError(`<${stack[stack.length - 1]!.name}> is not closed`, n);
  if (!root) throw new XmlError('no root element', 0);
  return root;
}
