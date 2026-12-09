// Draws the app and tray icons (a Quick Keys silhouette) as PNGs. Run with `npm run icons`.
import { writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { deflateSync } from 'zlib'

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources')

const BODY = [35, 39, 46]
const KEY = [226, 230, 236]
const RING = [59, 130, 246]
const DIAL = [17, 19, 23]

function roundRect(x, y, x0, y0, x1, y1, r) {
	const cx = Math.max(x0 + r, Math.min(x, x1 - r))
	const cy = Math.max(y0 + r, Math.min(y, y1 - r))
	return Math.hypot(x - cx, y - cy) <= r
}

// Returns [r,g,b,a] for a point in the unit square
function shade(x, y) {
	const dx = x - 0.785
	const dy = y - 0.5
	const d = Math.hypot(dx, dy)
	if (d <= 0.12) return [...DIAL, 255]
	if (d <= 0.16) return [...RING, 255]
	for (let row = 0; row < 2; row++) {
		for (let col = 0; col < 4; col++) {
			const x0 = 0.1 + col * 0.135
			const y0 = row === 0 ? 0.3 : 0.53
			if (roundRect(x, y, x0, y0, x0 + 0.11, y0 + 0.17, 0.025)) return [...KEY, 255]
		}
	}
	if (roundRect(x, y, 0.03, 0.2, 0.97, 0.8, 0.12)) return [...BODY, 255]
	return [0, 0, 0, 0]
}

function render(size) {
	const ss = 4 // supersampling for smooth edges
	const px = Buffer.alloc(size * size * 4)
	for (let py = 0; py < size; py++) {
		for (let pxi = 0; pxi < size; pxi++) {
			let r = 0, g = 0, b = 0, a = 0
			for (let sy = 0; sy < ss; sy++) {
				for (let sx = 0; sx < ss; sx++) {
					const c = shade((pxi + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size)
					r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]
				}
			}
			const i = (py * size + pxi) * 4
			px[i] = a ? Math.round(r / a) : 0
			px[i + 1] = a ? Math.round(g / a) : 0
			px[i + 2] = a ? Math.round(b / a) : 0
			px[i + 3] = Math.round(a / (ss * ss))
		}
	}
	return png(size, px)
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	return c >>> 0
})
function crc32(buf) {
	let c = 0xffffffff
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
	const len = Buffer.alloc(4)
	len.writeUInt32BE(data.length)
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
	const crc = Buffer.alloc(4)
	crc.writeUInt32BE(crc32(body))
	return Buffer.concat([len, body, crc])
}
function png(size, rgba) {
	const ihdr = Buffer.alloc(13)
	ihdr.writeUInt32BE(size, 0)
	ihdr.writeUInt32BE(size, 4)
	ihdr[8] = 8 // bit depth
	ihdr[9] = 6 // RGBA
	const raw = Buffer.alloc(size * (size * 4 + 1))
	for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw)),
		chunk('IEND', Buffer.alloc(0)),
	])
}

writeFileSync(join(out, 'icon.png'), render(512))
writeFileSync(join(out, 'tray.png'), render(16))
writeFileSync(join(out, 'tray@2x.png'), render(32))
console.log('Icons written to', out)
