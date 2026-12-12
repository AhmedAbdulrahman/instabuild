// Generates src/routeTree.gen.ts (gitignored) with the same options the Vite
// plugin uses, so `tsc --noEmit` can run without a full `vite build`.
import { fileURLToPath, URL } from 'node:url';
import { Generator, getConfig } from '@tanstack/router-generator';

const root = fileURLToPath(new URL('..', import.meta.url));

const config = getConfig(
  {
    target: 'react',
    autoCodeSplitting: true,
    routesDirectory: './src/routes',
    generatedRouteTree: './src/routeTree.gen.ts',
  },
  root
);

await new Generator({ config, root }).run();
console.log('Generated src/routeTree.gen.ts');
