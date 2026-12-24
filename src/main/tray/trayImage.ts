// D123: the tray icons are 32x32 PNGs. Windows scales them to its tray size, but macOS draws an image at its size in
// POINTS, so a plain 32 px file filled the whole menu bar height. On macOS the same file is loaded as a @2x image
// (32 px = 16 pt, sharp on Retina). Other systems get the path unchanged.
import { readFileSync } from 'node:fs'
import { nativeImage, type NativeImage } from 'electron'

/** The scale factor the tray file is loaded with on this system; null = pass the path as it is. */
export function trayScaleFactor(platform: NodeJS.Platform): number | null {
  return platform === 'darwin' ? 2 : null
}

/** What Tray and setImage get for an icon file. Falls back to the path when the file cannot be read. */
export function trayImageFor(path: string, platform: NodeJS.Platform = process.platform): NativeImage | string {
  const scaleFactor = trayScaleFactor(platform)
  if (scaleFactor === null) return path
  try {
    const image = nativeImage.createFromBuffer(readFileSync(path), { scaleFactor })
    return image.isEmpty() ? path : image
  } catch {
    return path
  }
}
