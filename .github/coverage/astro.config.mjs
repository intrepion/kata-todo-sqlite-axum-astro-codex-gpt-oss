import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInstrumenter } from 'istanbul-lib-instrument';
import config from '../../web/web/astro.config.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const runtime = new Set(['web/web/src/components/TaskList.tsx', 'web/web/src/lib/api.ts']);
const authoredCoverage = {
  name: 'kata-authored-coverage',
  hooks: {
    'astro:config:setup': ({ updateConfig }) => updateConfig({
      vite: {
        plugins: [{
          name: 'kata-istanbul-before-solid',
          enforce: 'pre',
          transform(code, id, options) {
            const path = relative(repo, id.split('?')[0]).replaceAll('\\', '/');
            if (options?.ssr || !runtime.has(path)) return;
            if (code !== readFileSync(id.split('?')[0], 'utf8')) {
              throw new Error('Expected untouched authored browser source: ' + path);
            }
            const instrumenter = createInstrumenter({
              esModules: true, parserPlugins: ['jsx', 'typescript'], produceSourceMap: true,
            });
            return { code: instrumenter.instrumentSync(code, path), map: instrumenter.lastSourceMap() };
          },
        }],
      },
    }),
  },
};
export default { ...config, integrations: [authoredCoverage, ...config.integrations] };
