// Install a pinned, verified local translation runtime + model into CoverViewer's tools folder.
// Existing tools are never overwritten. The installation is portable; no global PATH or Ollama is used.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const llamaRelease = 'b13368' // official binary build linked from llama.cpp v1.2.0
const llamaName = 'llama-' + llamaRelease + '-bin-win-cuda-12.4-x64.zip'
const cudaName = 'cudart-llama-bin-win-cuda-12.4-x64.zip'
const releaseUrl = 'https://github.com/ggml-org/llama.cpp/releases/download/' + llamaRelease + '/'
const modelName = 'Hy-MT2-7B-Q4_K_M.gguf'
const modelUrl = 'https://huggingface.co/tencent/Hy-MT2-7B-GGUF/resolve/707464294cf5b2a5a69982855020858ed58cf1d1/' + modelName
const checksums = {
  [llamaName]: '3295675782a69300436556f588fc56c3bd09200c6c9a259aca1114c0bcd56654',
  [cudaName]: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6',
  [modelName]: '9f96256500f3fc1ab4d64336b58f52a949a95ad7516b0c229476eef782f9f77b',
}

export async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export async function verify(file, expected) {
  if ((await sha256(file)) !== expected) throw new Error('SHA256 mismatch: ' + file)
}

function run(exe, args, cwd) {
  const r = spawnSync(exe, args, { cwd, stdio: 'inherit', windowsHide: true })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(path.basename(exe) + ' failed (exit ' + r.status + ')')
}

async function download(curl, file, url, hash) {
  if (fs.existsSync(file)) {
    await verify(file, hash)
    console.log('Verified existing: ' + path.basename(file))
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const part = file + '.part'
  console.log('Downloading: ' + path.basename(file))
  // Only the explicitly selected upstream HTTPS asset. A failed transfer keeps .part for resuming.
  run(curl, [
    '--disable',
    '--fail',
    '--location',
    '--proto',
    '=https',
    '--proto-redir',
    '=https',
    '--retry',
    '2',
    '--connect-timeout',
    '30',
    '--continue-at',
    '-',
    '--output',
    part,
    '--',
    url,
  ])
  try {
    await verify(part, hash)
  } catch (error) {
    // Do not keep a corrupt completed download under the resumable name.
    const bad = part + '.bad-' + Date.now()
    fs.renameSync(part, bad)
    throw new Error('Checksum failed; file kept for inspection: ' + bad, { cause: error })
  }
  fs.renameSync(part, file)
}

function walk(dir) {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(f))
    else if (entry.isFile()) files.push(f)
  }
  return files
}

function systemTool(name) {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name)
  if (!fs.existsSync(exe)) throw new Error('Windows built-in tool missing: ' + exe)
  return exe
}

function status(tools) {
  const ffmpeg = path.join(tools, 'ffmpeg', 'ffmpeg.exe')
  const server = path.join(tools, 'llama', 'llama-server.exe')
  const model = path.join(tools, 'models', modelName)
  console.log('Tools: ' + tools)
  console.log('FFmpeg      : ' + (fs.existsSync(ffmpeg) ? 'found' : 'not found in local tools'))
  console.log('llama-server: ' + (fs.existsSync(server) ? 'found' : 'not found'))
  console.log('Model       : ' + (fs.existsSync(model) ? 'found' : 'not found'))
  return { ffmpeg, server, model }
}

async function install(tools) {
  const { server, model } = status(tools)
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This installer is for Windows x64 with NVIDIA CUDA support.')
  const curl = systemTool('curl.exe')
  const tar = systemTool('tar.exe')
  const llamaDir = path.dirname(server)
  const cache = path.join(tools, '.setup-cache')
  fs.mkdirSync(cache, { recursive: true })

  if (fs.existsSync(server)) {
    // Do not replace a user's pre-existing runtime.
    run(server, ['--version'], llamaDir)
  } else {
    if (fs.existsSync(llamaDir) && fs.readdirSync(llamaDir).length) throw new Error('Existing llama folder is not empty. It was not modified: ' + llamaDir)
    const binary = path.join(cache, llamaName)
    const runtime = path.join(cache, cudaName)
    await download(curl, binary, releaseUrl + llamaName, checksums[llamaName])
    await download(curl, runtime, releaseUrl + cudaName, checksums[cudaName])
    const stage = fs.mkdtempSync(path.join(tools, '.llama-stage-'))
    try {
      const binDir = path.join(stage, 'bin')
      const cudaDir = path.join(stage, 'cuda')
      const ready = path.join(stage, 'ready')
      fs.mkdirSync(binDir)
      fs.mkdirSync(cudaDir)
      run(tar, ['-xf', binary, '-C', binDir])
      run(tar, ['-xf', runtime, '-C', cudaDir])
      const servers = walk(binDir).filter((file) => path.basename(file).toLowerCase() === 'llama-server.exe')
      if (servers.length !== 1) throw new Error('Official binary archive does not contain exactly one llama-server.exe')
      fs.cpSync(path.dirname(servers[0]), ready, { recursive: true })
      const dlls = walk(cudaDir).filter((file) => /\.dll$/i.test(file))
      if (!dlls.length) throw new Error('CUDA runtime archive did not contain DLLs')
      for (const dll of dlls) {
        const target = path.join(ready, path.basename(dll))
        if (!fs.existsSync(target)) fs.copyFileSync(dll, target)
      }
      run(path.join(ready, 'llama-server.exe'), ['--version'], ready)
      if (fs.existsSync(llamaDir)) fs.rmdirSync(llamaDir) // only an empty directory can be removed
      fs.renameSync(ready, llamaDir)
    } finally {
      fs.rmSync(stage, { recursive: true, force: true })
    }
  }

  await download(curl, model, modelUrl, checksums[modelName])
  status(tools)
  console.log('Setup completed. Enable title translation in CoverViewer after restarting.')
}

async function main() {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const dirs = args.filter((arg) => arg !== '--check')
  if (dirs.length > 1 || dirs.some((arg) => arg.startsWith('--'))) throw new Error('Usage: node scripts/setup-local-tools.mjs [tools directory] [--check]')
  const tools = path.resolve(dirs[0] ?? path.join(root, 'tools'))
  if (check) status(tools)
  else await install(tools)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
