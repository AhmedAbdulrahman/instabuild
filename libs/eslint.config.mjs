import { defineConfig, globalIgnores } from 'eslint/config';
import serverConfig from '../apps/server/eslint.config.mjs';

// The shared libs are plain Node/TypeScript, so they use the server's rules.
export default defineConfig([
  ...serverConfig,
  {
    files: ['**/*.ts'],
    rules: {
      // tsc already reports undefined identifiers; no-undef only false-positives
      // on Node/DOM types such as BufferEncoding.
      'no-undef': 'off',
      // Function overloads are flagged as redeclarations; tsc checks them properly.
      'no-redeclare': 'off',
    },
  },
  globalIgnores(['*/dist/**', '*/node_modules/**', '*/coverage/**']),
]);
