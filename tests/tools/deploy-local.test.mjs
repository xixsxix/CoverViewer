import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { deployOut, inspectInstall, seedCatalog } from '../../scripts/deploy-local.mjs'

const pkg = { name: 'coverviewer', version: '0.1.0', main: './out/main/index.js' }

function writeOut(dir, content) {
  for (const file of ['main/index.js', 'preload/index.js', 'renderer/index.html']) {
    const full = path.join(dir, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
}
function fixture(dir) {
  const install = path.join(dir, 'install')
  const app = path.join(install, 'resources', 'app')
  const build = path.join(dir, 'built-out')
  fs.mkdirSync(app, { recursive: true })
  fs.writeFileSync(path.join(install, 'CoverViewer.exe'), 'launcher')
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(pkg))
  writeOut(path.join(app, 'out'), 'old')
  writeOut(build, 'new')
  fs.mkdirSync(path.join(install, 'data'), { recursive: true })
  fs.mkdirSync(path.join(install, 'tools'), { recursive: true })
  fs.writeFileSync(path.join(install, 'data', 'settings.json'), 'preserve')
  fs.writeFileSync(path.join(install, 'tools', 'tool.txt'), 'preserve')
  return { install, app, build }
}

function createCatalog(dir, works) {
  const file = path.join(dir, 'catalog', 'catalog.db')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
  const set = db.prepare('INSERT INTO meta VALUES (?, ?)')
  set.run('schema_version', '1')
  set.run('works', String(works))
  set.run('dump_date', '2026-10-13')
  db.close()
  return file
}

test('deploy only the compiled bundle; retain original data, tools, launcher and a backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-deploy-'))
  try {
    const { install, app, build } = fixture(dir)
    assert.equal(inspectInstall(install, pkg), app)
    const backup = deployOut(install, build, pkg)
    assert.equal(fs.readFileSync(path.join(app, 'out/main/index.js'), 'utf8'), 'new')
    assert.equal(fs.readFileSync(path.join(backup, 'out/main/index.js'), 'utf8'), 'old')
    assert.equal(fs.readFileSync(path.join(install, 'data/settings.json'), 'utf8'), 'preserve')
    assert.equal(fs.readFileSync(path.join(install, 'tools/tool.txt'), 'utf8'), 'preserve')
    assert.equal(fs.readFileSync(path.join(install, 'CoverViewer.exe'), 'utf8'), 'launcher')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')), pkg)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('mismatched install or incomplete build refuses deployment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-deploy-'))
  try {
    const { install, app, build } = fixture(dir)
    assert.throws(() => deployOut(install, build, { ...pkg, version: '0.2.0' }), /does not match/)
    fs.rmSync(path.join(build, 'main/index.js'))
    assert.throws(() => deployOut(install, build, pkg), /Missing built app file/)
    assert.equal(fs.readFileSync(path.join(app, 'out/main/index.js'), 'utf8'), 'old')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('copy a complete catalog only when no existing or recovery catalog exists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-catalog-copy-'))
  try {
    const dev = path.join(dir, 'dev')
    const live = path.join(dir, 'live')
    createCatalog(dev, 42)
    const copied = seedCatalog(dev, live)
    assert.deepEqual(copied, { status: 'copied', works: 42, date: '2026-10-13' })
    assert.deepEqual(seedCatalog(dev, live), { status: 'existing' })
    const db = new DatabaseSync(path.join(live, 'catalog', 'catalog.db'), { readOnly: true })
    try {
      assert.equal(db.prepare("SELECT value FROM meta WHERE key='works'").get().value, '42')
    } finally {
      db.close()
    }
    const recovery = path.join(dir, 'recovery', 'catalog')
    fs.mkdirSync(recovery, { recursive: true })
    fs.writeFileSync(path.join(recovery, 'catalog.old.db'), 'untouched')
    assert.deepEqual(seedCatalog(dev, path.dirname(recovery)), { status: 'existing' })
    assert.equal(fs.readFileSync(path.join(recovery, 'catalog.old.db'), 'utf8'), 'untouched')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('refuse an incomplete development catalog', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-catalog-copy-'))
  try {
    const dev = path.join(dir, 'dev')
    const live = path.join(dir, 'live')
    createCatalog(dev, 0)
    assert.throws(() => seedCatalog(dev, live), /not a completed compatible import/)
    assert.equal(fs.existsSync(path.join(live, 'catalog/catalog.db')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
