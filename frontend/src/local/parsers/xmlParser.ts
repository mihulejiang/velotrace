/**
 * Lightweight, zero-dependency XML tree parser safe for Web Workers, browsers, and Node.
 *
 * Designed for GPX and TCX activity files (which use XML namespaces, nested extensions,
 * attributes, comments, and occasional CDATA sections). Rejects malformed unclosed markup.
 */

export interface XmlNode {
  /** Raw tag name including optional namespace prefix. */
  tag: string
  /** Lowercased local name with namespace prefix stripped. */
  localName: string
  /** Attribute map (keys preserved as authored, plus lookup helper). */
  attrs: Record<string, string>
  /** Direct child element nodes in document order. */
  children: XmlNode[]
  /** Concatenated text content of direct text/CDATA children. */
  text: string
}

function unescapeEntities(input: string): string {
  if (!input.includes('&')) return input
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default: {
        const code =
          entity.startsWith('#x') || entity.startsWith('#X')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10)
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match
      }
    }
  })
}

function extractLocalName(rawTag: string): string {
  const colon = rawTag.lastIndexOf(':')
  return (colon >= 0 ? rawTag.slice(colon + 1) : rawTag).toLowerCase()
}

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = re.exec(attrSource)) !== null) {
    const key = match[1]!
    const value = match[2] ?? match[3] ?? ''
    attrs[key] = unescapeEntities(value)
  }
  return attrs
}

/** Parses an XML document string and returns its root element node. */
export function parseXml(source: string): XmlNode {
  const input = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  const len = input.length
  let pos = 0
  const stack: XmlNode[] = []
  let root: XmlNode | null = null

  while (pos < len) {
    const lt = input.indexOf('<', pos)
    if (lt < 0) {
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += unescapeEntities(input.slice(pos))
      }
      break
    }

    if (lt > pos && stack.length > 0) {
      stack[stack.length - 1]!.text += unescapeEntities(input.slice(pos, lt))
    }

    // Comment
    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4)
      if (end < 0) throw new Error('Malformed XML: unterminated comment')
      pos = end + 3
      continue
    }

    // CDATA
    if (input.startsWith('<![CDATA[', lt)) {
      const end = input.indexOf(']]>', lt + 9)
      if (end < 0) throw new Error('Malformed XML: unterminated CDATA')
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += input.slice(lt + 9, end)
      }
      pos = end + 3
      continue
    }

    // Processing instruction or DOCTYPE
    if (input.startsWith('<?', lt)) {
      const end = input.indexOf('?>', lt + 2)
      if (end < 0) throw new Error('Malformed XML: unterminated processing instruction')
      pos = end + 2
      continue
    }
    if (input.startsWith('<!', lt)) {
      const end = input.indexOf('>', lt + 2)
      if (end < 0) throw new Error('Malformed XML: unterminated declaration')
      pos = end + 1
      continue
    }

    // Find closing '>' outside quoted attributes
    let gt = lt + 1
    let quote: string | null = null
    while (gt < len) {
      const ch = input[gt]!
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      gt += 1
    }
    if (gt >= len) throw new Error('Malformed XML: unterminated tag')

    const inside = input.slice(lt + 1, gt).trim()
    pos = gt + 1
    if (!inside) throw new Error('Malformed XML: empty tag')

    // Closing tag
    if (inside.startsWith('/')) {
      const closeName = inside.slice(1).trim()
      const top = stack.pop()
      if (!top || top.tag !== closeName) {
        throw new Error(`Malformed XML: mismatched closing tag </${closeName}>`)
      }
      continue
    }

    const selfClosing = inside.endsWith('/')
    const body = selfClosing ? inside.slice(0, -1).trim() : inside
    const spaceIdx = body.search(/\s/)
    const tagName = spaceIdx >= 0 ? body.slice(0, spaceIdx) : body
    const attrPart = spaceIdx >= 0 ? body.slice(spaceIdx + 1) : ''

    const node: XmlNode = {
      tag: tagName,
      localName: extractLocalName(tagName),
      attrs: attrPart ? parseAttributes(attrPart) : {},
      children: [],
      text: '',
    }

    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node)
    } else if (!root) {
      root = node
    }

    if (!selfClosing) {
      stack.push(node)
    }
  }

  if (stack.length > 0) {
    throw new Error(`Malformed XML: unclosed tag <${stack[stack.length - 1]!.tag}>`)
  }
  if (!root) {
    throw new Error('Malformed XML: empty document')
  }
  return root
}

/** Returns all direct child elements whose lowercased local name matches `localName`. */
export function xmlChildren(node: XmlNode, localName: string): XmlNode[] {
  const target = localName.toLowerCase()
  return node.children.filter((c) => c.localName === target)
}

/** Returns the first direct child element whose lowercased local name matches `localName`. */
export function xmlChild(node: XmlNode, localName: string): XmlNode | null {
  const target = localName.toLowerCase()
  return node.children.find((c) => c.localName === target) ?? null
}

/** Iterates all descendant nodes (including `node` itself) in pre-order. */
export function* xmlWalk(node: XmlNode): Generator<XmlNode> {
  yield node
  for (const child of node.children) {
    yield* xmlWalk(child)
  }
}

/** Reads an attribute case-insensitively by local name. */
export function xmlAttr(node: XmlNode, name: string): string | null {
  if (name in node.attrs) return node.attrs[name]!
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(node.attrs)) {
    if (extractLocalName(k) === target) return v
  }
  return null
}
