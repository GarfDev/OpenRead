import { crc32, deflateRawSync } from 'node:zlib'

// Tiny synthetic containers. No fixture contains working code or a third-party book.
export function zip(entries, flags = 0) {
  const local = [],
    central = []
  let offset = 0
  for (const [path, value] of entries) {
    const name = Buffer.from(path),
      raw = Buffer.from(value),
      data = deflateRawSync(raw)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(flags, 6)
    header.writeUInt16LE(8, 8)
    header.writeUInt32LE(crc32(raw), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(raw.length, 22)
    header.writeUInt16LE(name.length, 26)
    const item = Buffer.alloc(46)
    item.writeUInt32LE(0x02014b50)
    header.copy(item, 6, 4)
    item.writeUInt32LE(offset, 42)
    local.push(header, name, data)
    central.push(item, name)
    offset += header.length + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(Buffer.concat(central).length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, ...central, end])
}
export const epub = [
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container/>'],
  ['book.opf', '<package/>'],
  ['one.xhtml', '<p>Example</p>'],
]
export function fixture(ext) {
  switch (ext) {
    case 'EPUB':
      return zip(epub)
    case 'DOCX':
      return zip([
        ['[Content_Types].xml', '<Types/>'],
        ['word/document.xml', '<w:document/>'],
      ])
    case 'CBZ':
      return zip([['page.png', Buffer.from('89504e470d0a1a0a', 'hex')]])
    case 'ODT':
      return zip([
        ['mimetype', 'application/vnd.oasis.opendocument.text'],
        ['content.xml', '<office:document-content/>'],
        ['META-INF/manifest.xml', '<manifest/>'],
      ])
    case 'PDF':
      return Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF')
    case 'RTF':
      return Buffer.from('{\\rtf1 Example}')
    case 'FB2':
      return Buffer.from('<FictionBook><body/></FictionBook>')
    case 'MOBI':
    case 'AZW':
    case 'AZW3': {
      const bytes = Buffer.alloc(120)
      bytes.write(ext)
      bytes.write('BOOKMOBI', 60)
      bytes.writeUInt32BE(86, 78)
      bytes.write('MOBI', 102)
      return bytes
    }
    case 'DJVU':
    case 'DJV':
      return Buffer.from('AT&TFORM....DJVU' + ext)
    default:
      return Buffer.from('Example ' + ext)
  }
}
