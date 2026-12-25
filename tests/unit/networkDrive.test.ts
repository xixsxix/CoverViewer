import { describe, expect, it, vi } from 'vitest'
import { networkDriveChecker } from '../../src/main/videos/drives'

describe('Windows network drive detection', () => {
  it('checks drive type, not a fixed drive letter, and caches within a batch', async () => {
    const lookup = vi.fn(async (letter: string) => (letter === 'R' ? 'Network' : 'Fixed'))
    const check = networkDriveChecker('win32', lookup)
    expect(await check(String.raw`R:\incoming\file.mp4`)).toBe(true)
    expect(await check(String.raw`r:\actor\file.mp4`)).toBe(true)
    expect(await check(String.raw`C:\Videos\file.mp4`)).toBe(false)
    expect(lookup.mock.calls).toEqual([['R'], ['C']])
  })

  it('recognizes UNC paths but not local device paths', async () => {
    const lookup = vi.fn(async () => 'Fixed')
    const check = networkDriveChecker('win32', lookup)
    expect(await check(String.raw`\\nas\Axi\file.mp4`)).toBe(true)
    expect(await check(String.raw`\\?\UNC\nas\Axi\file.mp4`)).toBe(true)
    expect(await check(String.raw`\\?\C:\Videos\file.mp4`)).toBe(false)
    expect(await check(String.raw`\\.\pipe\name`)).toBe(false)
  })

  it('does not authorize direct deletion when detection fails or on non-Windows', async () => {
    const lookup = vi.fn(async () => {
      throw new Error('lookup failed')
    })
    expect(await networkDriveChecker('win32', lookup)(String.raw`R:\file.mp4`)).toBe(false)
    expect(await networkDriveChecker('linux', lookup)('/mnt/nas/file.mp4')).toBe(false)
  })
})
