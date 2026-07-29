import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'assets', 'app-icon-source.png')
const buildDir = join(root, 'build')

if (!existsSync(source)) {
  console.error('Missing assets/app-icon-source.png')
  process.exit(1)
}

mkdirSync(buildDir, { recursive: true })

const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const pngBuffers = {}

for (const size of sizes) {
  const buf = await sharp(source)
    .resize(size, size, { fit: 'cover' })
    .png()
    .toBuffer()
  pngBuffers[size] = buf
  writeFileSync(join(buildDir, `icon-${size}.png`), buf)
}

// Main linux / generic icon
writeFileSync(join(buildDir, 'icon.png'), pngBuffers[512])
copyFileSync(join(buildDir, 'icon.png'), join(root, 'assets', 'icon.png'))

// Windows multi-resolution ICO
const ico = await pngToIco([
  pngBuffers[16],
  pngBuffers[24],
  pngBuffers[32],
  pngBuffers[48],
  pngBuffers[64],
  pngBuffers[128],
  pngBuffers[256]
])
writeFileSync(join(buildDir, 'icon.ico'), ico)

// Best-effort ICNS for macOS builds (electron-builder also accepts PNG on some versions;
// we write a simple ICNS from 512/1024 PNG via sharp-exported raw pack is hard —
// provide icon.png + note that .icns is generated when building on mac with electron-builder.
writeFileSync(join(buildDir, 'icon-1024.png'), pngBuffers[1024])

console.log('Icons written to build/: icon.ico, icon.png, icon-*.png')
