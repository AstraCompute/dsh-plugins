/**
 * Minimal XML well-formedness checker with a compact DOM for OOXML inspection.
 * It intentionally does not resolve external entities or DTDs.
 */

const NAMED_ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
const ENTITY_PATTERN = /&(?:#[0-9]+|#x[0-9A-Fa-f]+|[A-Za-z_:][A-Za-z0-9_.:-]*);/y;
const MAX_DEPTH = 512;
const MAX_NODES = 2_000_000;

function lineIndexAt(text, offset, starts) {
  // Binary search for the last line start <= offset.
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 };
}

function makeLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) starts.push(i + 1);
    else if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    }
  }
  return starts;
}

function decodeEntities(raw, onError) {
  let out = '';
  let last = 0;
  for (let i = 0; i < raw.length;) {
    const amp = raw.indexOf('&', i);
    if (amp < 0) {
      out += raw.slice(last);
      break;
    }
    out += raw.slice(last, amp);
    ENTITY_PATTERN.lastIndex = amp;
    const match = ENTITY_PATTERN.exec(raw);
    if (!match) {
      onError('unescaped "&" or malformed character reference', amp);
      out += '&';
      last = amp + 1;
      i = last;
      continue;
    }
    const body = match[0].slice(1, -1);
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
        onError(`invalid character reference &${body};`, amp);
      } else {
        try { out += String.fromCodePoint(code); } catch { onError(`invalid character reference &${body};`, amp); }
      }
    } else if (Object.hasOwn(NAMED_ENTITIES, body)) {
      out += NAMED_ENTITIES[body];
    } else {
      // Unknown named entities require a DTD; keep the literal text but do not
      // reject syntactically valid references.
      out += match[0];
    }
    last = amp + match[0].length;
    i = last;
  }
  return out;
}

function localName(qname) {
  const colon = qname.indexOf(':');
  return colon < 0 ? qname : qname.slice(colon + 1);
}

/**
 * @param {string} raw
 * @returns {{ok: boolean, root: object|null, errors: Array<{message: string, line: number, column: number}>, warnings: string[]}}
 */
export function parseXml(raw) {
  let text = raw;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/^\s+/, (ws) => ws); // keep offsets stable below
  const lineStarts = makeLineStarts(text);
  const errors = [];
  const warnings = [];
  let nodeCount = 0;
  let root = null;
  let stack = [];
  let pos = 0;
  const len = text.length;

  const fail = (message, offset = pos) => {
    const { line, column } = lineIndexAt(text, Math.min(offset, len), lineStarts);
    if (errors.length < 100) errors.push({ message, line, column });
  };

  while (pos < len) {
    const lt = text.indexOf('<', pos);
    if (lt < 0) {
      const trailing = text.slice(pos);
      if (stack.length > 0) fail('unexpected end of file: unclosed element(s)', pos);
      else if (trailing.trim().length > 0) fail('text is not allowed outside the root element', pos);
      break;
    }
    if (lt > pos) {
      const rawText = text.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1].text += decodeEntities(rawText, (message, rel) => fail(message, pos + rel));
      } else if (rawText.trim().length > 0) {
        fail('text is not allowed outside the root element', pos);
      }
    }
    pos = lt;
    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('-->', pos + 4);
      if (end < 0) { fail('unterminated XML comment', pos); break; }
      pos = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', pos)) {
      const end = text.indexOf(']]>', pos + 9);
      if (end < 0) { fail('unterminated CDATA section', pos); break; }
      if (stack.length === 0) fail('CDATA is not allowed outside the root element', pos);
      else stack[stack.length - 1].text += text.slice(pos + 9, end);
      pos = end + 3;
      continue;
    }
    if (text.startsWith('<?', pos)) {
      const end = text.indexOf('?>', pos + 2);
      if (end < 0) { fail('unterminated processing instruction', pos); break; }
      pos = end + 2;
      continue;
    }
    if (text.startsWith('<!', pos)) {
      // DOCTYPE or similar declaration: skip to the matching '>' outside quotes/brackets.
      let i = pos + 2;
      let depth = 0;
      let quote = '';
      for (; i < len; i++) {
        const ch = text[i];
        if (quote) { if (ch === quote) quote = ''; continue; }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '[') depth++;
        else if (ch === ']') depth = Math.max(0, depth - 1);
        else if (ch === '>' && depth === 0) break;
      }
      if (i >= len) { fail('unterminated XML declaration', pos); break; }
      pos = i + 1;
      continue;
    }
    if (text.startsWith('</', pos)) {
      const closeStart = pos;
      const end = text.indexOf('>', pos + 2);
      if (end < 0) { fail('unterminated closing tag', pos); break; }
      const name = text.slice(pos + 2, end).trim();
      if (stack.length === 0) {
        fail(`unexpected closing tag </${name}>`, closeStart);
      } else {
        const open = stack[stack.length - 1];
        if (open.name !== name) fail(`mismatched closing tag </${name}> for <${open.name}>`, closeStart);
        stack.pop();
      }
      pos = end + 1;
      continue;
    }

    // Opening tag.
    const tagStart = pos;
    pos++; // '<'
    const nameStart = pos;
    while (pos < len && !/[\s/>]/.test(text[pos])) pos++;
    const name = text.slice(nameStart, pos);
    if (name.length === 0) { fail('empty element name', tagStart); pos++; continue; }
    const element = { name, local: localName(name), attrs: {}, children: [], text: '', line: lineIndexAt(text, tagStart, lineStarts).line };
    nodeCount++;
    if (nodeCount > MAX_NODES) { fail('XML document is too large to analyze', tagStart); return { ok: false, root: null, errors, warnings }; }
    let selfClosing = false;
    let closed = false;
    while (pos < len) {
      const wsStart = pos;
      while (pos < len && /\s/.test(text[pos])) pos++;
      if (pos >= len) { fail(`unterminated start tag <${name}>`, tagStart); closed = true; break; }
      if (text[pos] === '>') { pos++; closed = true; break; }
      if (text.startsWith('/>', pos)) { pos += 2; selfClosing = true; closed = true; break; }
      if (pos === wsStart) fail(`missing whitespace before attribute in <${name}>`, pos);
      const attrStart = pos;
      while (pos < len && !/[\s=/>]/.test(text[pos])) pos++;
      const attrName = text.slice(attrStart, pos);
      if (attrName.length === 0) { fail(`invalid attribute in <${name}>`, attrStart); pos++; continue; }
      while (pos < len && /\s/.test(text[pos])) pos++;
      if (text[pos] !== '=') { fail(`attribute "${attrName}" is missing "="`, attrStart); break; }
      pos++;
      while (pos < len && /\s/.test(text[pos])) pos++;
      const quote = text[pos];
      if (quote !== '"' && quote !== "'") { fail(`attribute "${attrName}" value must be quoted`, pos); break; }
      pos++;
      const valueStart = pos;
      const valueEnd = text.indexOf(quote, pos);
      if (valueEnd < 0) { fail(`unterminated attribute value for "${attrName}"`, valueStart); pos = len; break; }
      const rawValue = text.slice(valueStart, valueEnd);
      if (rawValue.includes('<')) fail(`attribute "${attrName}" value contains "<"`, valueStart);
      const value = decodeEntities(rawValue, (message, rel) => fail(message, valueStart + rel)).replace(/[\t\r\n]/g, ' ');
      if (Object.hasOwn(element.attrs, attrName)) fail(`duplicate attribute "${attrName}" on <${name}>`, attrStart);
      else element.attrs[attrName] = value;
      pos = valueEnd + 1;
      nextCharCheck: {
        if (pos >= len) break nextCharCheck;
        const ch = text[pos];
        if (!/[\s/>]/.test(ch)) fail(`missing whitespace after attribute "${attrName}" in <${name}>`, pos);
      }
    }
    if (!closed) { pos = len; }
    if (!root) {
      root = element;
    } else if (stack.length === 0) {
      fail('multiple root elements', tagStart);
    }
    if (stack.length >= MAX_DEPTH) { fail('XML nesting is too deep to analyze', tagStart); return { ok: false, root: null, errors, warnings }; }
    if (stack.length > 0) stack[stack.length - 1].children.push(element);
    if (!selfClosing) stack.push(element);
    else if (!root) root = element;
    if (stack.length === 0 && root === element) {
      // root assigned above
    }
  }

  if (stack.length > 0) {
    const open = stack[stack.length - 1];
    fail(`unclosed element <${open.name}>`, pos);
  }
  if (root === null && errors.length === 0) fail('XML document has no root element', 0);
  return { ok: errors.length === 0, root, errors, warnings };
}

export function children(node, local) {
  if (!node) return [];
  return local === undefined ? node.children : node.children.filter((child) => child.local === local);
}

export function firstChild(node, local) {
  if (!node) return undefined;
  return node.children.find((child) => child.local === local);
}

export function descendants(node, local) {
  const out = [];
  if (!node) return out;
  const stack = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current.local === local) out.push(current);
    for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i]);
  }
  return out;
}

export function textContent(node) {
  if (!node) return '';
  const parts = [];
  const stack = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current.text === 'string' && current.text.length > 0) parts.push(current.text);
    for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i]);
  }
  return parts.join('');
}

export function attr(node, name) {
  return node?.attrs?.[name];
}
