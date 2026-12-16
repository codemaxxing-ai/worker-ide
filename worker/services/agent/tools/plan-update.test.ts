import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import { createMemoryFs, createMockContext, createMockSendEvent } from './test-helpers';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const memoryFs = createMemoryFs();

vi.mock('@worker/lib/project-fs', () => memoryFs.asMock());

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

const { execute } = await import('./plan-update');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PROJECT_ROOT = '/project';

function context() {
	return createMockContext({ projectRoot: PROJECT_ROOT, sessionId: 'ses-123' });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('plan_update', () => {
	beforeEach(() => {
		memoryFs.reset();
	});

	// ── Creating a new plan ───────────────────────────────────────────────

	it('creates a new plan file and returns line count', async () => {
		const plan = '# Plan\n\n- [ ] Step 1\n- [ ] Step 2\n';

		const result = await execute({ content: plan }, createMockSendEvent(), context());

		expect(result).toHaveProperty('output');
		expect(result.output).toContain('Plan updated');
		expect(result.metadata).toHaveProperty('planFilePath', '.agent/plans/ses-123.md');
		// File should be written
		expect(memoryFs.store.has(`${PROJECT_ROOT}/.agent/plans/ses-123.md`)).toBe(true);
	});

	// ── Checkbox counting ─────────────────────────────────────────────────

	it('counts completed and pending checkboxes', async () => {
		const plan = '# Plan\n\n- [x] Done 1\n- [x] Done 2\n- [ ] Pending 1\n';

		const result = await execute({ content: plan }, createMockSendEvent(), context());

		expect(result.output).toContain('2/3 tasks completed');
		expect(result.metadata).toHaveProperty('completedTasks', 2);
		expect(result.metadata).toHaveProperty('totalTasks', 3);
	});

	it('handles plan with no checkboxes', async () => {
		const plan = '# Simple plan\n\nJust notes, no tasks.\n';

		const result = await execute({ content: plan }, createMockSendEvent(), context());

		expect(result.output).not.toContain('tasks completed');
		expect(result.metadata).toHaveProperty('completedTasks', 0);
		expect(result.metadata).toHaveProperty('totalTasks', 0);
	});

	// ── Plan updates ──────────────────────────────────────────────────────

	it('detects no-change when updating with identical content', async () => {
		const plan = '# Plan\n\n- [ ] Step 1\n';
		// Create initial plan
		memoryFs.seedFile(`${PROJECT_ROOT}/.agent/plans/ses-123.md`, plan);

		const result = await execute({ content: plan }, createMockSendEvent(), context());

		expect(result.output).toContain('no changes');
	});

	// ── Event emission ────────────────────────────────────────────────────

	it('emits plan_updated event', async () => {
		const sendEvent = createMockSendEvent();

		await execute({ content: '# Plan' }, sendEvent, context());

		const planEvent = sendEvent.calls.find(([type]) => type === 'plan_updated');
		expect(planEvent).toBeDefined();
		expect(planEvent![1]).toHaveProperty('content', '# Plan');
	});

	it('indexes the updated plan into searchable artifacts when available', async () => {
		const indexArtifact = vi.fn(async () => {});

		await execute(
			{ content: '# Plan\n\n- [ ] Step 1' },
			createMockSendEvent(),
			createMockContext({ projectRoot: PROJECT_ROOT, sessionId: 'ses-123', indexArtifact }),
		);

		expect(indexArtifact).toHaveBeenCalledOnce();
		expect(indexArtifact.mock.calls[0]?.[0]).toMatchObject({ key: 'plan:ses-123' });
	});

	// ── Default session ID ────────────────────────────────────────────────

	it('uses "default" when sessionId is not set', async () => {
		const contextWithoutSession = createMockContext({ projectRoot: PROJECT_ROOT, sessionId: undefined });

		await execute({ content: '# Plan' }, createMockSendEvent(), contextWithoutSession);

		expect(memoryFs.store.has(`${PROJECT_ROOT}/.agent/plans/default.md`)).toBe(true);
	});
});
