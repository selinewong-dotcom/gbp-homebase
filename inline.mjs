// Inline the frontend so the paper preview can run directly from disk.
import { readFileSync, writeFileSync } from 'node:fs'
const read = (p) => readFileSync('dist/' + p, 'utf8')
const html = read('index.html')
  .replace(
    /<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g,
    (_, path) => '<style>' + read(path) + '</style>',
  )
  .replace(
    /<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g,
    (_, path) =>
      '<script type="module">' + read(path).replace(/<\/script/gi, '<\\/script') + '</script>',
  )
writeFileSync('dist/index.html', html)
