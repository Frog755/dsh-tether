// Keep the plugin copyable without npm install. The app imports the same ESM files.
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
const out = '../../host-plugin/remote/'
const packages = ['@lukeburns/clatterjs', '@noble/curves', '@noble/hashes', '@noble/ciphers', '@scure/base']
await build({
  stdin: {
    contents: "export { NqHandshake, noiseIk, chachaPoly, sha256H, x25519Keygen } from '@lukeburns/clatterjs'; export { base64urlnopad as base64 } from '@scure/base'",
    resolveDir: process.cwd(),
  },
  bundle: true, format: 'esm', minify: true, target: 'es2020',
  banner: { js: '// Generated with npm ci && npm run build in scripts/remote-deps. See NOTICES.txt.' },
  outfile: out + 'vendor.js',
})
writeFileSync(out + 'NOTICES.txt', packages.map(pkg => {
  const dir = 'node_modules/' + pkg
  const { version } = JSON.parse(readFileSync(dir + '/package.json'))
  return pkg + ' ' + version + '\n' + readFileSync(dir + '/LICENSE', 'utf8')
}).join('\n'))
