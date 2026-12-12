import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { findPRTemplates, selectPRTemplate } from '@/lib/pr-template.js';

describe('pr-template.ts', () => {
  let repo: string;

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-template-test-'));
  });

  afterEach(async () => {
    await fs.rm(repo, { recursive: true, force: true });
  });

  async function write(relativePath: string, content = `# ${relativePath}\n`) {
    const filePath = path.join(repo, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
  }

  describe('findPRTemplates', () => {
    it('returns an empty list when the repo has no template', async () => {
      await write('README.md');
      await write('.github/workflows/ci.yml');
      expect(await findPRTemplates(repo)).toEqual([]);
    });

    it('returns an empty list when the directory does not exist', async () => {
      expect(await findPRTemplates(path.join(repo, 'missing'))).toEqual([]);
    });

    it.each([
      '.github/pull_request_template.md',
      '.github/PULL_REQUEST_TEMPLATE.md',
      '.github/Pull_Request_Template.md',
      'pull_request_template.md',
      'PULL_REQUEST_TEMPLATE.md',
      'docs/pull_request_template.md',
      'docs/PULL_REQUEST_TEMPLATE.md',
      '.github/pull_request_template.txt',
    ])('finds a single template at %s', async (location) => {
      await write(location, '## Summary\n\n<!-- what changed -->\n');

      const templates = await findPRTemplates(repo);

      expect(templates).toHaveLength(1);
      expect(templates[0]).toMatchObject({
        id: location,
        name: path.basename(location),
        content: '## Summary\n\n<!-- what changed -->\n',
      });
    });

    it('lists every template in a PULL_REQUEST_TEMPLATE folder, sorted by name', async () => {
      await write('.github/PULL_REQUEST_TEMPLATE/feature.md');
      await write('.github/PULL_REQUEST_TEMPLATE/bugfix.md');
      await write('.github/PULL_REQUEST_TEMPLATE/notes.json', '{}');

      const templates = await findPRTemplates(repo);

      expect(templates.map((t) => t.id)).toEqual([
        '.github/PULL_REQUEST_TEMPLATE/bugfix.md',
        '.github/PULL_REQUEST_TEMPLATE/feature.md',
      ]);
      expect(templates.map((t) => t.name)).toEqual(['bugfix.md', 'feature.md']);
    });

    it('finds a lower-case pull_request_template folder in docs/', async () => {
      await write('docs/pull_request_template/release.md');
      const templates = await findPRTemplates(repo);
      expect(templates.map((t) => t.id)).toEqual(['docs/pull_request_template/release.md']);
    });

    it('orders .github before the root and docs/, single files before folders', async () => {
      await write('docs/pull_request_template.md');
      await write('pull_request_template.md');
      await write('.github/PULL_REQUEST_TEMPLATE/feature.md');
      await write('.github/pull_request_template.md');

      const templates = await findPRTemplates(repo);

      expect(templates.map((t) => t.id)).toEqual([
        '.github/pull_request_template.md',
        '.github/PULL_REQUEST_TEMPLATE/feature.md',
        'pull_request_template.md',
        'docs/pull_request_template.md',
      ]);
    });

    it('skips empty template files', async () => {
      await write('.github/pull_request_template.md', '   \n');
      expect(await findPRTemplates(repo)).toEqual([]);
    });
  });

  describe('selectPRTemplate', () => {
    const templates = [
      { id: '.github/pull_request_template.md', name: 'a', content: 'A' },
      { id: '.github/PULL_REQUEST_TEMPLATE/bugfix.md', name: 'b', content: 'B' },
    ];

    it('returns null when there are no templates', () => {
      expect(selectPRTemplate([])).toBeNull();
    });

    it('defaults to the first template', () => {
      expect(selectPRTemplate(templates)?.content).toBe('A');
    });

    it('returns the template the user picked', () => {
      expect(selectPRTemplate(templates, '.github/PULL_REQUEST_TEMPLATE/bugfix.md')?.content).toBe(
        'B'
      );
    });

    it('falls back to the default when the picked template is unknown', () => {
      expect(selectPRTemplate(templates, 'nope.md')?.content).toBe('A');
    });

    it('returns null when the user chose no template', () => {
      expect(selectPRTemplate(templates, '')).toBeNull();
    });
  });
});
