import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { photoThumbnail, sanitizeImage } from './image-validation'

const gps = { IFD0: { Copyright: 'SECRET-OWNER-NAME', Make: 'SECRET-CAMERA' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '36/1 45/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '3/1 3/1 0/1' } }
const base = () => sharp({ create: { width: 800, height: 400, channels: 3, background: { r: 180, g: 140, b: 60 } } }).composite([{ input: { create: { width: 400, height: 400, channels: 3, background: { r: 20, g: 40, b: 200 } } }, left: 0, top: 0 }])

describe.each([
  ['jpeg', (image: ReturnType<typeof sharp>) => image.jpeg({ quality: 95 })],
  ['png', (image: ReturnType<typeof sharp>) => image.png()],
  ['webp', (image: ReturnType<typeof sharp>) => image.webp({ quality: 95 })],
])('%s', (format, encode) => {
  it('loses location and camera details, and stays the same format', async () => {
    const input = await encode(base().withExif(gps)).toBuffer()
    expect(input.includes('SECRET-CAMERA')).toBe(true)
    const output = await sanitizeImage(input)
    const info = await sharp(output).metadata()
    expect(info.format).toBe(format)
    expect(info.exif).toBeUndefined()
    expect(info.xmp).toBeUndefined()
    expect(info.iptc).toBeUndefined()
    expect(output.includes('SECRET-CAMERA')).toBe(false)
    expect(output.includes('SECRET-OWNER-NAME')).toBe(false)
    expect(output.includes('GPS')).toBe(false)
  })

  it('stays close to the original', async () => {
    const input = await encode(base()).toBuffer()
    const output = await sanitizeImage(input)
    const [a, b] = await Promise.all([input, output].map((data) => sharp(data).removeAlpha().raw().toBuffer()))
    expect(b.length).toBe(a.length)
    let total = 0
    for (let index = 0; index < a.length; index += 1) total += Math.abs(a[index] - b[index])
    expect(total / a.length).toBeLessThan(2)
  })
})

describe('orientation', () => {
  it('applies a phone photo\'s rotation to the pixels, and drops the tag', async () => {
    // Stored sideways with orientation 6, it reads upright as 400 wide and 800 tall, with the blue half on top.
    const input = await base().withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer()
    const output = await sanitizeImage(input)
    const info = await sharp(output).metadata()
    expect(info.orientation).toBeUndefined()
    expect([info.width, info.height]).toEqual([400, 800])
    // `stats()` reads the whole input, so each region is cut out first.
    const blueAt = async (top: number) => (await sharp(await sharp(output).extract({ left: 150, top, width: 100, height: 100 }).png().toBuffer()).stats()).channels[2].mean
    expect(await blueAt(100)).toBeGreaterThan(150)
    expect(await blueAt(600)).toBeLessThan(100)
  })
})

describe('colour', () => {
  it('keeps a wide-gamut colour profile', async () => {
    const input = await base().withIccProfile('p3').jpeg({ quality: 95 }).toBuffer()
    expect((await sharp(input).metadata()).icc).toBeDefined()
    expect((await sharp(await sanitizeImage(input)).metadata()).icc).toBeDefined()
  })
})

describe('thumbnail', () => {
  it('is small, keeps proportions, and never enlarges', async () => {
    const input = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: { r: 200, g: 170, b: 90 } } }).jpeg().toBuffer()
    const output = await photoThumbnail(input)
    const info = await sharp(output).metadata()
    expect(info.format).toBe('webp')
    expect([info.width, info.height]).toEqual([480, 240])
    expect(output.length).toBeLessThan(input.length)
    const small = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer()
    expect((await sharp(await photoThumbnail(small)).metadata()).width).toBe(400)
  })
})
