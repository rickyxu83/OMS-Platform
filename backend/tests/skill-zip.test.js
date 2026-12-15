const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildZip, toDosDateTime } = require('../src/modules/skill/zip')

// 1. DOS 时间戳边界校验：绝不允许 1980-00-00
{
  const early = toDosDateTime(new Date('1970-01-01T00:00:00Z'))
  assert.equal((early.dosDate >> 5) & 0x0f, 1, 'month must be >= 1')
  assert.equal(early.dosDate & 0x1f, 1, 'day must be >= 1')

  const valid = toDosDateTime(new Date('2026-12-15T14:30:22Z'))
  assert.equal(((valid.dosDate >> 9) & 0x7f) + 1980, 2026)
  assert.equal((valid.dosDate >> 5) & 0x0f, 12)
  assert.equal(valid.dosDate & 0x1f, 15)
  assert.equal((valid.dosTime >> 11) & 0x1f, 14)
  assert.equal((valid.dosTime >> 5) & 0x3f, 30)
  assert.equal((valid.dosTime & 0x1f) * 2, 22)
}

// 2. 用真实技能包目录构建 zip，校验本地头偏移、Deflate 压缩与 Info-ZIP unzip -t / 实解压
{
  const pkgDir = path.resolve(__dirname, '../../docs-api/oms-service-order-skill')
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'manifest.json'), 'utf8'))
  const entries = [
    {
      name: 'manifest.json',
      data: fs.readFileSync(path.join(pkgDir, 'manifest.json')),
      mtime: fs.statSync(path.join(pkgDir, 'manifest.json')).mtime,
    },
    {
      name: 'manifest.sig',
      data: fs.readFileSync(path.join(pkgDir, 'manifest.sig')),
      mtime: fs.statSync(path.join(pkgDir, 'manifest.sig')).mtime,
    },
  ]
  for (const file of manifest.files) {
    const filePath = path.join(pkgDir, file.path)
    entries.push({
      name: file.path,
      data: fs.readFileSync(filePath),
      mtime: fs.statSync(filePath).mtime,
    })
  }

  const zipBuf = buildZip(entries)
  // 确认本地头采用 Deflate (method=8) 且时间戳非 0
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50)
  assert.equal(zipBuf.readUInt16LE(8), 8, 'compression method must be deflate (8)')
  assert.notEqual(zipBuf.readUInt16LE(12), 0, 'dosDate must not be 0')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oms-skill-zip-test-'))
  try {
    const zipPath = path.join(tmpDir, 'skill.zip')
    const outDir = path.join(tmpDir, 'extracted')
    fs.writeFileSync(zipPath, zipBuf)

    // Info-ZIP unzip -t 校验（本机装有 unzip 时强制验证）
    try {
      const testOut = execFileSync('unzip', ['-t', zipPath], { encoding: 'utf8' })
      assert.match(testOut, /No errors detected/)
      execFileSync('unzip', ['-q', zipPath, '-d', outDir])
      for (const entry of entries) {
        const extracted = fs.readFileSync(path.join(outDir, entry.name))
        assert.ok(extracted.equals(entry.data), `extracted content mismatch for ${entry.name}`)
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

console.log('skill-zip.test.js passed')
