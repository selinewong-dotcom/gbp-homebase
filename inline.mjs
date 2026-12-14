// bundle local styles and scripts so the desk opens without a web server.
import { readFileSync, writeFileSync } from 'node:fs'
const ios = process.argv[2] === '--ios'
const base = ios ? 'ios/.build/web/' : 'dist/'
const read = (p) => readFileSync(base + p, 'utf8')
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
if (ios) {
  for (const key of ['homebaseData', 'homebaseReceipt', 'homebaseHistory', "connect-src 'none'"]) {
    if (!html.includes(key)) throw Error('Missing iPhone integration: ' + key)
  }
  if (/<script[^>]+src=|<link[^>]+stylesheet|eth_sendTransaction|eth_requestAccounts|window\.ethereum|ws:\/\/localhost/i.test(html)) {
    throw Error('The iPhone dashboard must be self-contained and paper only.')
  }
}
writeFileSync(ios ? 'ios/Homebase/desk.html' : 'dist/index.html', html)
