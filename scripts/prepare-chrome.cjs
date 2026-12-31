// Pinned Chrome for Testing build for this project's macOS arm64 target.
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { join } = require('node:path')

const version = '159.0.8154.59'
const sha256 = 'ecc6d4de24a3b0319fd1c6b7c284d05c6798ce4649c4b74a7d657fd6ad1b4c3b'
const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/mac-arm64/chrome-headless-shell-mac-arm64.zip`

function prepareChrome() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return
  const cache = join(__dirname, '..', 'node_modules', '.cache')
  const dir = join(cache, 'ca-chrome')
  const marker = join(dir, 'sha256')
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === sha256 &&
      fs.existsSync(join(dir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'))) return

  fs.mkdirSync(cache, { recursive: true })
  const temp = fs.mkdtempSync(join(cache, 'ca-chrome-'))
  try {
    const archive = process.env.CA_CHROME_ARCHIVE || join(temp, 'chrome.zip')
    if (!process.env.CA_CHROME_ARCHIVE) {
      execFileSync('curl', ['-fsSL', '--retry', '3', '--max-time', '900', '-o', archive, url], { stdio: 'inherit' })
    }
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== sha256) {
      throw new Error('Invalid Chrome Headless Shell archive checksum')
    }
    const unpacked = join(temp, 'unpacked')
    fs.mkdirSync(unpacked)
    execFileSync('unzip', ['-q', archive, '-d', unpacked])
    fs.writeFileSync(join(unpacked, 'sha256'), sha256)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.renameSync(unpacked, dir)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

module.exports = prepareChrome
if (require.main === module) prepareChrome()
