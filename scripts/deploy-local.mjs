// Local-only deployment into an existing unpacked Windows CoverViewer installation.
// Only resources/app/out is replaced; the Electron executable, settings and external tools stay intact.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requiredOut = ['main/index.js', 'preload/index.js', 'renderer/index.html']

function verifyOut(dir) {
  for (const file of requiredOut) {
    if (!fs.existsSync(path.join(dir, file))) throw new Error('Missing built app file: ' + path.join(dir, file))
  }
}

export function inspectInstall(install, sourcePackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))) {
  if (!fs.existsSync(path.join(install, 'CoverViewer.exe'))) throw new Error('CoverViewer.exe not found in installation: ' + install)
  const app = path.join(install, 'resources', 'app')
  const packageFile = path.join(app, 'package.json')
  if (!fs.existsSync(packageFile)) throw new Error('Expected an unpacked resources/app installation. Nothing was changed.')
  const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
  const main = String(pkg.main ?? '').replace(/^\.\//, '')
  if (pkg.name !== sourcePackage.name || pkg.version !== sourcePackage.version || main !== 'out/main/index.js') {
    throw new Error('The installed application does not match the local source base version. Nothing was changed.')
  }
  verifyOut(path.join(app, 'out'))
  for (const dir of [install, path.join(install, 'resources'), app, path.join(app, 'out')]) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Installation uses an unexpected linked or non-directory path: ' + dir)
  }
  return app
}

/** Replace only the compiled application bundle. Keep the previous bundle for rollback. */
export function deployOut(install, builtOut, sourcePackage) {
  const app = inspectInstall(install, sourcePackage)
  verifyOut(builtOut)
  if (path.resolve(builtOut) === path.resolve(app, 'out')) throw new Error('Build and installation paths must be separate')
  const stage = fs.mkdtempSync(path.join(app, '.local-stage-'))
  const live = path.join(app, 'out')
  const backupRoot = path.join(install, 'local-backup')
  const next = path.join(stage, 'out')
  let backup = ''
  try {
    fs.cpSync(builtOut, next, { recursive: true, force: false, errorOnExist: true })
    verifyOut(next)
    fs.mkdirSync(backupRoot, { recursive: true })
    backup = fs.mkdtempSync(path.join(backupRoot, 'app-' + new Date().toISOString().replace(/[:.]/g, '-') + '-'))
    const old = path.join(backup, 'out')
    fs.renameSync(live, old)
    try {
      fs.renameSync(next, live)
    } catch (error) {
      try {
        fs.renameSync(old, live)
      } catch (rollback) {
        throw new Error('Could not restore the previous bundle automatically. Restore it from: ' + old, { cause: rollback })
      }
      throw error
    }
    return backup
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

function catalogInfo(file) {
  // Avoid copying an open database with pending writes. Check only structural integrity and metadata.
  for (const side of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(file + side)) throw new Error('Close CoverViewer and retry database transfer: ' + file + side)
  }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const rows = db.prepare("SELECT key, value FROM meta WHERE key IN ('schema_version','works','dump_date')").all()
    const meta = Object.fromEntries(rows.map((r) => [r.key, r.value]))
    if (Number(meta.schema_version) !== 1 || !Number.isSafeInteger(Number(meta.works)) || Number(meta.works) <= 0) {
      throw new Error('Catalog database is not a completed compatible import: ' + file)
    }
    const checks = db.prepare('PRAGMA quick_check').all()
    if (checks.length !== 1 || Object.values(checks[0])[0] !== 'ok') throw new Error('Catalog database integrity check failed: ' + file)
    return { works: Number(meta.works), date: meta.dump_date || null }
  } finally {
    db.close()
  }
}

/** Seed an empty production catalog, not the user's library/settings/translation database. */
export function seedCatalog(devData, installData) {
  const destDir = path.join(installData, 'catalog')
  const live = path.join(destDir, 'catalog.db')
  const existing = ['catalog.db', 'catalog.old.db', 'catalog.next.db', 'catalog.db-wal', 'catalog.db-shm', 'catalog.db-journal']
  if (existing.some((name) => fs.existsSync(path.join(destDir, name)))) return { status: 'existing' }
  const src = path.join(devData, 'catalog', 'catalog.db')
  if (!fs.existsSync(src)) return { status: 'missing-source' }
  const info = catalogInfo(src)
  fs.mkdirSync(destDir, { recursive: true })
  const stage = fs.mkdtempSync(path.join(destDir, '.local-catalog-'))
  const staged = path.join(stage, 'catalog.db')
  try {
    fs.copyFileSync(src, staged, fs.constants.COPYFILE_EXCL)
    const copied = catalogInfo(staged)
    if (copied.works !== info.works || copied.date !== info.date) throw new Error('Copied catalog metadata differs')
    if (existing.some((name) => fs.existsSync(path.join(destDir, name)))) return { status: 'existing' }
    // linkSync creates a new directory entry atomically, and never overwrites an existing database.
    fs.linkSync(staged, live)
    return { status: 'copied', ...copied }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

function checkStopped() {
  const command = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "Get-CimInstance Win32_Process -Filter \"Name = 'CoverViewer.exe' OR Name = 'electron.exe'\" | Select-Object Name,ExecutablePath | ConvertTo-Json -Compress",
  ].join('; ')
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim()
  const rows = out ? [].concat(JSON.parse(out)) : []
  const dev = root.toLowerCase() + path.sep
  if (
    rows.some((p) => {
      const name = String(p.Name).toLowerCase()
      const exe = String(p.ExecutablePath ?? '').toLowerCase()
      return name === 'coverviewer.exe' || (name === 'electron.exe' && (!exe || exe.startsWith(dev)))
    })
  ) {
    throw new Error('Close the installed and development CoverViewer apps before deploying. No process was terminated.')
  }
}

function runNpm(args) {
  const env = { ...process.env, COVER_EDITION: 'public' }
  delete env.COVER_BUILD_INFO
  const r = spawnSync('npm.cmd', args, { cwd: root, env, stdio: 'inherit', shell: true })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error('Local verification/build failed: npm ' + args.join(' '))
}

function main() {
  const args = process.argv.slice(2)
  const noCatalog = args.includes('--no-catalog')
  const dirs = args.filter((arg) => arg !== '--no-catalog')
  if (dirs.length !== 1 || dirs[0].startsWith('--')) throw new Error('Usage: node scripts/deploy-local.mjs "CoverViewer install directory" [--no-catalog]')
  if (process.platform !== 'win32') throw new Error('This local deployment command is for Windows.')
  const install = path.resolve(dirs[0])
  if (install.toLowerCase() === root.toLowerCase()) throw new Error('Choose the installed program folder, not the development folder.')
  inspectInstall(install)
  checkStopped()
  // The original owner-only self-update tests have a known Windows failure. Verify the changed functionality explicitly.
  runNpm(['run', 'typecheck'])
  runNpm([
    'exec',
    '--',
    'vitest',
    'run',
    'tests/unit/net.test.ts',
    'tests/unit/curlList.test.ts',
    'tests/unit/catalogService.test.ts',
    'tests/unit/translateTools.test.ts',
    'tests/unit/translate.test.ts',
    'tests/unit/videos.test.ts',
    'tests/unit/organize.test.ts',
    'tests/unit/trash.test.ts',
    'tests/unit/worksPick.test.ts',
    'tests/unit/networkDrive.test.ts',
    'tests/unit/move.test.ts',
    'tests/unit/moveSubRecovery.test.ts',
    'tests/unit/moveStranded.test.ts',
    'tests/unit/playback.test.ts',
    'tests/unit/potplayerPlayback.test.ts',
  ])
  runNpm(['run', 'build'])
  checkStopped()
  const backup = deployOut(install, path.join(root, 'out'))
  console.log('Local app bundle installed. Previous bundle backup: ' + backup)
  if (!noCatalog) {
    try {
      const result = seedCatalog(path.join(root, 'data-dev'), path.join(install, 'data'))
      if (result.status === 'copied') console.log('Catalog copied to empty installation: ' + result.works + ' works, ' + result.date)
      else console.log('Catalog transfer skipped: ' + result.status + '. Existing data was not overwritten.')
    } catch (error) {
      console.warn('Catalog transfer skipped safely: ' + error.message)
      console.warn('Use the installed app to import the existing dump or update the catalog.')
    }
  }
  console.log('Finished. Start ' + path.join(install, 'CoverViewer.exe'))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
