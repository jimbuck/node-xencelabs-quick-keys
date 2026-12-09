// Copy non-TypeScript renderer files into dist/renderer
import { cpSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
mkdirSync(join(root, 'dist/renderer'), { recursive: true })
for (const file of ['index.html', 'style.css']) {
	cpSync(join(root, 'src/renderer', file), join(root, 'dist/renderer', file))
}
