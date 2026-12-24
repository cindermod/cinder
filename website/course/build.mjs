// Bundles Cinder's own JavaScript (runtime/js) with the made-up Discord of engine.mjs into one script for the course's worker.
//   node course/build.mjs OUTFILE      prints a short hash of the script. Needs "npm ci --prefix runtime/tools".
import { createHash } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export async function buildEngine() {
  // The native functions and the modules Cinder starts with are read from its C++ source, as the plugin tests do.
  const { R, BOOT_IMPORTS, NATIVE_NAMES } = await import('../../runtime/tools/core_facts.mjs');
  let esbuild;
  try {
    esbuild = createRequire(join(R, 'tools/package.json'))('esbuild');
  } catch {
    throw Error('esbuild is missing. Run "npm ci --prefix runtime/tools" in the repository first.');
  }
  const js = join(R, 'js');
  const modules = readdirSync(js, { recursive: true })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.startsWith('@') && file.endsWith('.js'))
    .map((file) => file.slice(0, -3))
    .sort();
  const source = [
    'import "./engine.mjs";',
    `import ${JSON.stringify(join(js, 'cinder.js'))};`,
    ...BOOT_IMPORTS.map((name) => `import ${JSON.stringify(name)};`),
    ...modules.map((name, i) => `import * as m${i} from ${JSON.stringify(name)};`),
    `globalThis.__course.ready({${modules.map((name, i) => `${JSON.stringify(name)}: m${i}`)}});`,
  ].join('\n');
  const made = await esbuild.build({
    stdin: { contents: source, resolveDir: HERE },
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    minify: true,
    keepNames: true,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'error',
    define: { 'globalThis.NATIVE_NAMES': JSON.stringify([...NATIVE_NAMES]) },
    plugins: [
      {
        name: 'cinder-modules',
        setup(build) {
          build.onResolve({ filter: /^(@|cinder\/)/ }, ({ path }) =>
            path === 'cinder/version' ? { path, namespace: 'made-up' } : { path: join(js, `${path}.js`) },
          );
          build.onLoad({ filter: /.*/, namespace: 'made-up' }, () => ({
            contents: 'export const version = "0.0.0-course"; export const gitHash = "course";',
          }));
        },
      },
    ],
  });
  return made.outputFiles[0].text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = await buildEngine();
  writeFileSync(process.argv[2], text);
  console.log(createHash('sha256').update(text).digest('hex').slice(0, 12));
}
