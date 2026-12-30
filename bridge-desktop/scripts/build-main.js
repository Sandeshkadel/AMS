const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');

esbuild.build({
  entryPoints: [path.join(root, 'src', 'main.js')],
  outfile: path.join(root, 'dist', 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  nodePaths: [path.join(root, 'node_modules')],
  sourcemap: false,
  minify: false,
  logLevel: 'info',
}).catch(() => process.exit(1));
