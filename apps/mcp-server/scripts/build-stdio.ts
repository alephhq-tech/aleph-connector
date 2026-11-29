#!/usr/bin/env bun
/** Build and stage the independently compiled native stdio bridge. */
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..', '..', '..')
const crate = join(root, 'apps', 'mcp-server', 'stdio-native')
const build = Bun.spawnSync({
  cmd: ['cargo', 'build', '--release', '--locked', '--manifest-path', join(crate, 'Cargo.toml'), '--target-dir', join(crate, 'target')],
  cwd: crate,
  stdout: 'inherit',
  stderr: 'inherit'
})
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1)
const outDir = join(root, 'windows', 'connector-app', 'src-tauri', 'binaries')
mkdirSync(outDir, { recursive: true })
copyFileSync(join(crate, 'target', 'release', 'aleph-mcp-stdio.exe'), join(outDir, 'aleph-mcp-stdio.exe'))
