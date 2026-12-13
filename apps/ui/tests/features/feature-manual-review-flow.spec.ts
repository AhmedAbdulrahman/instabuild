/**
 * Feature Manual Review Flow E2E Test
 *
 * Happy path: a person accepts a Feature in the needs_review column
 *
 * This test verifies that:
 * 1. A Feature in the needs_review column shows the Accept button ("accept-{id}")
 * 2. Accepting marks it accepted and keeps it in Needs Review until its pull request merges;
 *    it never becomes Verified (ADR 0001)
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
  createTempDirPath,
  cleanupTempDir,
  setupRealProject,
  waitForNetworkIdle,
  getKanbanColumn,
  authenticateForTests,
  handleLoginScreenIfPresent,
  API_BASE_URL,
} from '../utils';

const TEST_TEMP_DIR = createTempDirPath('manual-review-test');

// Generate deterministic projectId once at test module load so both
// setupRealProject and the route interceptor use the same ID
const TEST_PROJECT_ID = `project-manual-review-${Date.now()}`;

test.describe('Feature Manual Review Flow', () => {
  let projectPath: string;
  const projectName = `test-project-${Date.now()}`;
  const featureId = 'test-feature-manual-review';

  test.beforeAll(async () => {
    if (!fs.existsSync(TEST_TEMP_DIR)) {
      fs.mkdirSync(TEST_TEMP_DIR, { recursive: true });
    }

    projectPath = path.join(TEST_TEMP_DIR, projectName);
    fs.mkdirSync(projectPath, { recursive: true });

    fs.writeFileSync(
      path.join(projectPath, 'package.json'),
      JSON.stringify({ name: projectName, version: '1.0.0' }, null, 2)
    );

    const instabuildDir = path.join(projectPath, '.instabuild');
    fs.mkdirSync(instabuildDir, { recursive: true });
    fs.mkdirSync(path.join(instabuildDir, 'features'), { recursive: true });
    fs.mkdirSync(path.join(instabuildDir, 'context'), { recursive: true });

    fs.writeFileSync(
      path.join(instabuildDir, 'categories.json'),
      JSON.stringify({ categories: [] }, null, 2)
    );

    fs.writeFileSync(
      path.join(instabuildDir, 'app_spec.txt'),
      `# ${projectName}\n\nA test project for e2e testing.`
    );

    // Create a feature file that is in needs_review status
    const featureDir = path.join(instabuildDir, 'features', featureId);
    fs.mkdirSync(featureDir, { recursive: true });

    // Note: Feature is created via HTTP API in the test itself, not in beforeAll
    // This ensures the feature exists when the board view loads it
  });

  test.afterAll(async () => {
    cleanupTempDir(TEST_TEMP_DIR);
  });

  test('accepting a needs_review feature keeps it waiting for the merge', async ({ page }) => {
    // Set up the project in localStorage with a deterministic projectId
    await setupRealProject(page, projectPath, projectName, {
      setAsCurrent: true,
      projectId: TEST_PROJECT_ID,
    });

    // Intercept settings API to ensure our test project remains current
    // and doesn't get overridden by server settings.
    await page.route('**/api/settings/global', async (route) => {
      const method = route.request().method();
      if (method === 'PUT') {
        // Allow settings sync writes to pass through
        return route.continue();
      }
      const response = await route.fetch();
      const json = await response.json();
      if (json.settings) {
        const existingProjects = json.settings.projects || [];

        // Find existing project by path to preserve any server-generated IDs
        let testProject = existingProjects.find((p: { path: string }) => p.path === projectPath);

        if (!testProject) {
          // Project not in server response yet — use the same deterministic TEST_PROJECT_ID
          // that was seeded in instabuild-settings-cache.currentProjectId via setupRealProject.
          testProject = {
            id: TEST_PROJECT_ID,
            name: projectName,
            path: projectPath,
            lastOpened: new Date().toISOString(),
          };
          json.settings.projects = [testProject, ...existingProjects];
        }

        // Set as current project using the matching project's ID
        json.settings.currentProjectId = testProject.id;
        // Ensure CI runs don't redirect to /setup
        json.settings.setupComplete = true;
        json.settings.isFirstRun = false;
      }
      await route.fulfill({ response, json });
    });

    await authenticateForTests(page);

    // Navigate to board
    await page.goto('/board');
    await page.waitForLoadState('load');
    await handleLoginScreenIfPresent(page);
    await waitForNetworkIdle(page);
    await expect(page.locator('[data-testid="board-view"]')).toBeVisible({ timeout: 10000 });

    // Expand sidebar if collapsed to see project name
    const expandSidebarButton = page.locator('button:has-text("Expand sidebar")');
    if (await expandSidebarButton.isVisible()) {
      await expandSidebarButton.click();
      await page.waitForTimeout(300);
    }

    // Verify we're on the correct project (project dropdown trigger shows project name)
    await expect(
      page.locator('[data-testid="project-dropdown-trigger"]').getByText(projectName)
    ).toBeVisible({
      timeout: 10000,
    });

    // Create the feature via HTTP API (writes to disk)
    const feature = {
      id: featureId,
      description: 'Test feature for manual review flow',
      category: 'test',
      status: 'needs_review',
      skipTests: true,
      model: 'sonnet',
      thinkingLevel: 'none',
      createdAt: new Date().toISOString(),
      // A Feature with an open pull request waits for its merge; one that ran on the current
      // branch (no pull request) becomes Done when accepted. The board shows only the current
      // branch's Features, so this one has no branch of its own, only a pull request.
      branchName: '',
      pullRequest: {
        url: 'https://github.com/example/repo/pull/1',
        number: 1,
        state: 'open',
        at: new Date().toISOString(),
      },
      priority: 2,
    };

    const createResponse = await page.request.post(`${API_BASE_URL}/api/features/create`, {
      data: { projectPath, feature },
      headers: { 'Content-Type': 'application/json' },
    });

    if (!createResponse.ok()) {
      const error = await createResponse.text();
      throw new Error(`Failed to create feature: ${error}`);
    }

    // Reload to pick up the new feature
    await page.reload();
    await page.waitForLoadState('load');
    await handleLoginScreenIfPresent(page);
    await waitForNetworkIdle(page);
    await expect(page.locator('[data-testid="board-view"]')).toBeVisible({ timeout: 10000 });

    // Wait for the feature card to appear (features are loaded asynchronously)
    const featureCard = page.locator(`[data-testid="kanban-card-${featureId}"]`);
    await expect(featureCard).toBeVisible({ timeout: 20000 });

    // Verify the feature appears in the needs_review column
    const waitingApprovalColumn = await getKanbanColumn(page, 'needs_review');
    await expect(waitingApprovalColumn).toBeVisible({ timeout: 5000 });

    // Verify the card is in the needs_review column
    const cardInColumn = waitingApprovalColumn.locator(`[data-testid="kanban-card-${featureId}"]`);
    await expect(cardInColumn).toBeVisible({ timeout: 5000 });

    // A person accepts a Needs Review Feature with the Accept button
    const acceptButton = page.locator(`[data-testid="accept-${featureId}"]`);
    await expect(acceptButton).toBeVisible({ timeout: 5000 });
    await acceptButton.click();

    // Accepting never makes it Verified, and without a merged pull request it is not Done
    // either: it stays in Needs Review, accepted, until its pull request merges (ADR 0001)
    await expect(async () => {
      const res = await page.request.post(`${API_BASE_URL}/api/features/get`, {
        data: { projectPath, featureId },
        headers: { 'Content-Type': 'application/json' },
      });
      const body = await res.json();
      expect(body.feature?.status).toBe('needs_review');
      expect(body.feature?.accepted).toBe(true);
    }).toPass({ timeout: 15000 });

    // The card says it is waiting for the merge
    await expect(page.locator(`[data-testid="accepted-${featureId}"]`)).toBeVisible({
      timeout: 5000,
    });
    await expect(acceptButton).toHaveCount(0);

    // It must not appear in the Verified column
    const verifiedColumn = await getKanbanColumn(page, 'verified');
    expect(await verifiedColumn.locator(`[data-testid="kanban-card-${featureId}"]`).count()).toBe(
      0
    );
  });
});
