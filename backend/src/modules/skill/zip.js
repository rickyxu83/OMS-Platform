// 标准 ZIP（Deflate 压缩 + 合法 DOS 时间戳 + UTF-8 标志，零第三方依赖）
// 严格遵循 PKWARE APPNOTE 偏移规范，确保 Info-ZIP unzip、macOS Archive Utility、Windows 资源管理器、Python zipfile 均无报错通过。
const zlib = require('zlib')

const ZIP_LOCAL_HEADER_SIG = 0x04034b50
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50
const ZIP_EOCD_SIG = 0x06054b50
const ZIP_VERSION_NEEDED = 20 // 2.0（支持 Deflate）
const ZIP_VERSION_MADE_BY = (3 << 8) | 20 // Unix + 2.0
const ZIP_FLAG_UTF8 = 0x0800
const ZIP_METHOD_DEFLATE = 8

// crc32 兜底（兼容无 zlib.crc32 的旧版 Node）
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

// 转成合法 DOS 日期与时间（年 1980-2107，月 1-12，日 1-31，绝不产生 1980-00-00 非法日期）
function toDosDateTime(input) {
  let date = input instanceof Date ? input : (input ? new Date(input) : new Date())
  if (Number.isNaN(date.getTime())) date = new Date()

  let year = date.getUTCFullYear()
  let month = date.getUTCMonth() + 1
  let day = date.getUTCDate()
  let hours = date.getUTCHours()
  let minutes = date.getUTCMinutes()
  let seconds = date.getUTCSeconds()

  if (year < 1980) {
    year = 1980
    month = 1
    day = 1
    hours = 0
    minutes = 0
    seconds = 0
  } else if (year > 2107) {
    year = 2107
    month = 12
    day = 31
    hours = 23
    minutes = 59
    seconds = 58
  }

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (Math.floor(seconds / 2) & 0x1f)
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  return { dosTime, dosDate }
}

/**
 * 打包多个条目为标准 Deflate ZIP Buffer
 * @param {Array<{ name: string, data: Buffer|string, mtime?: Date|number|string, mode?: number }>} entries
 * @returns {Buffer}
 */
function buildZip(entries) {
  const chunks = []
  const centralEntries = []
  let offset = 0

  for (const entry of entries) {
    const cleanName = String(entry.name || '').replace(/\\/g, '/').replace(/^\/+/, '')
    const nameBuf = Buffer.from(cleanName, 'utf8')
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8')
    const compressed = zlib.deflateRawSync(rawData)
    const crc = crc32(rawData)
    const { dosTime, dosDate } = toDosDateTime(entry.mtime)
    const unixMode = (entry.mode && (entry.mode & 0o170000)) ? entry.mode : (0o100000 | ((entry.mode || 0o644) & 0o777))
    const externalAttrs = ((unixMode & 0xffff) << 16) >>> 0

    // Local File Header（严格 30 字节）
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(ZIP_LOCAL_HEADER_SIG, 0) // signature (4)
    localHeader.writeUInt16LE(ZIP_VERSION_NEEDED, 4) // version needed (2)
    localHeader.writeUInt16LE(ZIP_FLAG_UTF8, 6) // general purpose bit flag (2)
    localHeader.writeUInt16LE(ZIP_METHOD_DEFLATE, 8) // compression method: deflate (2)
    localHeader.writeUInt16LE(dosTime, 10) // last mod file time (2)
    localHeader.writeUInt16LE(dosDate, 12) // last mod file date (2)
    localHeader.writeUInt32LE(crc, 14) // crc-32 (4)
    localHeader.writeUInt32LE(compressed.length, 18) // compressed size (4)
    localHeader.writeUInt32LE(rawData.length, 22) // uncompressed size (4)
    localHeader.writeUInt16LE(nameBuf.length, 26) // file name length (2)
    localHeader.writeUInt16LE(0, 28) // extra field length (2)

    chunks.push(localHeader, nameBuf, compressed)
    centralEntries.push({
      nameBuf,
      offset,
      crc,
      compressedSize: compressed.length,
      uncompressedSize: rawData.length,
      dosTime,
      dosDate,
      externalAttrs,
    })
    offset += 30 + nameBuf.length + compressed.length
  }

  const centralStart = offset
  const centralChunks = []
  for (const entry of centralEntries) {
    // Central Directory File Header（严格 46 字节）
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(ZIP_CENTRAL_HEADER_SIG, 0) // signature (4)
    centralHeader.writeUInt16LE(ZIP_VERSION_MADE_BY, 4) // version made by (2)
    centralHeader.writeUInt16LE(ZIP_VERSION_NEEDED, 6) // version needed (2)
    centralHeader.writeUInt16LE(ZIP_FLAG_UTF8, 8) // general purpose bit flag (2)
    centralHeader.writeUInt16LE(ZIP_METHOD_DEFLATE, 10) // compression method: deflate (2)
    centralHeader.writeUInt16LE(entry.dosTime, 12) // last mod file time (2)
    centralHeader.writeUInt16LE(entry.dosDate, 14) // last mod file date (2)
    centralHeader.writeUInt32LE(entry.crc, 16) // crc-32 (4)
    centralHeader.writeUInt32LE(entry.compressedSize, 20) // compressed size (4)
    centralHeader.writeUInt32LE(entry.uncompressedSize, 24) // uncompressed size (4)
    centralHeader.writeUInt16LE(entry.nameBuf.length, 28) // file name length (2)
    centralHeader.writeUInt16LE(0, 30) // extra field length (2)
    centralHeader.writeUInt16LE(0, 32) // file comment length (2)
    centralHeader.writeUInt16LE(0, 34) // disk number start (2)
    centralHeader.writeUInt16LE(0, 36) // internal file attributes (2)
    centralHeader.writeUInt32LE(entry.externalAttrs, 38) // external file attributes (4)
    centralHeader.writeUInt32LE(entry.offset, 42) // relative offset of local header (4)

    centralChunks.push(centralHeader, entry.nameBuf)
    offset += 46 + entry.nameBuf.length
  }

  // End of Central Directory Record（严格 22 字节）
  const endRecord = Buffer.alloc(22)
  endRecord.writeUInt32LE(ZIP_EOCD_SIG, 0) // signature (4)
  endRecord.writeUInt16LE(0, 4) // disk number (2)
  endRecord.writeUInt16LE(0, 6) // disk where central dir starts (2)
  endRecord.writeUInt16LE(centralEntries.length, 8) // entries on this disk (2)
  endRecord.writeUInt16LE(centralEntries.length, 10) // total entries (2)
  endRecord.writeUInt32LE(offset - centralStart, 12) // size of central dir (4)
  endRecord.writeUInt32LE(centralStart, 16) // offset of central dir (4)
  endRecord.writeUInt16LE(0, 20) // comment length (2)

  return Buffer.concat([...chunks, ...centralChunks, endRecord])
}

module.exports = {
  buildZip,
  crc32,
  toDosDateTime,
}
