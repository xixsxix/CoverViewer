import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { sha256, verify } from '../../scripts/setup-local-tools.mjs'

const script = fileURLToPath(new URL('../../scripts/setup-local-tools.mjs', import.meta.url))

test('SHA256 verification accepts exact bytes and rejects corruption', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-tools-'))
  try {
    const file = path.join(dir, 'asset.zip')
    const bytes = 'test asset'
    fs.writeFileSync(file, bytes)
    const expected = createHash('sha256').update(bytes).digest('hex')
    assert.equal(await sha256(file), expected)
    await verify(file, expected)
    fs.appendFileSync(file, 'corruption')
    await assert.rejects(verify(file, expected), /SHA256 mismatch/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('check mode detects portable tools without changing files or downloading', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-tools-'))
  try {
    const files = ['ffmpeg/ffmpeg.exe', 'llama/llama-server.exe', 'models/Hy-MT2-7B-Q4_K_M.gguf']
    for (const file of files) {
      const dest = path.join(dir, file)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, 'fixture')
    }
    const r = spawnSync(process.execPath, [script, dir, '--check'], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /FFmpeg\s+: found/)
    assert.match(r.stdout, /llama-server: found/)
    assert.match(r.stdout, /Model\s+: found/)
    for (const file of files) assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), 'fixture')
    assert.equal(fs.existsSync(path.join(dir, '.setup-cache')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
