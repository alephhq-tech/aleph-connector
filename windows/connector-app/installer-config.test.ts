import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'

const config = JSON.parse(readFileSync(new URL('./src-tauri/tauri.conf.json', import.meta.url), 'utf8'))

test('Windows installers download WebView2 only when it is missing', () => {
  expect(config.bundle.windows.webviewInstallMode).toEqual({ type: 'downloadBootstrapper', silent: true })
})

test('Windows NSIS installer graphics and icons are configured and present', () => {
  const nsis = config.bundle.windows.nsis
  expect(nsis).toBeDefined()
  expect(nsis.installerIcon).toBe('icons/icon.ico')
  expect(nsis.headerImage).toBe('icons/installer-header.bmp')
  expect(nsis.sidebarImage).toBe('icons/installer-sidebar.bmp')
  expect(nsis.uninstallerIcon).toBe('icons/icon.ico')
  expect(nsis.uninstallerHeaderImage).toBe('icons/installer-header.bmp')

  expect(existsSync(new URL(`./src-tauri/${nsis.installerIcon}`, import.meta.url))).toBe(true)
  expect(existsSync(new URL(`./src-tauri/${nsis.headerImage}`, import.meta.url))).toBe(true)
  expect(existsSync(new URL(`./src-tauri/${nsis.sidebarImage}`, import.meta.url))).toBe(true)
})

test('Windows WiX installer graphics are configured and present', () => {
  const wix = config.bundle.windows.wix
  expect(wix).toBeDefined()
  expect(wix.bannerPath).toBe('icons/installer-wix-banner.bmp')
  expect(wix.dialogImagePath).toBe('icons/installer-wix-dialog.bmp')

  expect(existsSync(new URL(`./src-tauri/${wix.bannerPath}`, import.meta.url))).toBe(true)
  expect(existsSync(new URL(`./src-tauri/${wix.dialogImagePath}`, import.meta.url))).toBe(true)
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
