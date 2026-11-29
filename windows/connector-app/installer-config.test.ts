import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const config = JSON.parse(readFileSync(new URL('./src-tauri/tauri.conf.json', import.meta.url), 'utf8'))

test('Windows installers download WebView2 only when it is missing', () => {
  expect(config.bundle.windows.webviewInstallMode).toEqual({ type: 'downloadBootstrapper', silent: true })
})

test('Windows package CI tests the staged native stdio proxy', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/test-connector-package.yml', import.meta.url), 'utf8')
  expect(workflow).toContain('python -m unittest discover -s apps/mcp-server/stdio-native/tests -v')
})

test('release build tests the staged native stdio proxy before bundling', () => {
  const release = readFileSync(new URL('../scripts/build-github-release.ps1', import.meta.url), 'utf8')
  const prepare = release.indexOf("'prepare-connector-package.ps1'")
  const testProxy = release.indexOf('python -m unittest discover -s apps/mcp-server/stdio-native/tests -v')
  const bundle = release.indexOf('bun run tauri:build')
  expect(prepare).toBeGreaterThan(-1)
  expect(testProxy).toBeGreaterThan(prepare)
  expect(bundle).toBeGreaterThan(testProxy)
})
