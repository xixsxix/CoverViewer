// Build and launch the development app using an explicit portable tools directory.
// Development data stays in data-dev; the installed program's data is not opened.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tools = path.resolve(process.argv[2] ?? path.join(root, 'tools'))
if (!fs.existsSync(tools)) {
  console.error('Tools directory missing: ' + tools)
  process.exitCode = 1
} else {
  const env = { ...process.env, COVER_USERDATA: path.join(root, 'data-dev'), COVER_TOOLS: tools, COVER_EDITION: 'public' }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  // The fixed npm arguments are not built from user input; paths are passed through environment variables.
  function run(args) {
    const r = spawnSync(npm, args, { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' })
    if (r.error) console.error(r.error.message)
    return r.status ?? 1
  }
  process.exitCode = run(['run', 'build']) || run(['run', 'start'])
}
