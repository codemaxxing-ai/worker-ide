import { hc } from 'hono/client';

import { localFetch as fetch } from '../local-https';

import type { DevelopmentTestCleanupRoutes } from '../../worker/http/development-test-cleanup';
import type { ApiRoutes } from '../../worker/routes';
import type { DevelopmentTestRoutes } from '../../worker/routes/development-test-routes';
import type { BrowserContext, Page } from 'playwright/test';

const BASE_URL = process.env.TEST_BASE_URL || 'https://localhost:3000';
let sessionCookie: string | undefined;
let testOrganizationId: string | undefined;
const createdProjects = new WeakMap<BrowserContext, Set<string>>();

export async function cleanupProjects(context: BrowserContext): Promise<void> {
	const projectIds = createdProjects.get(context);
	if (!projectIds || !sessionCookie || !testOrganizationId) return;
	const api = hc<DevelopmentTestCleanupRoutes>(BASE_URL, { fetch, headers: { Cookie: sessionCookie } });
	const response = await api.__test.cleanup.$post(
		{ json: { projectIds: [...projectIds] } },
		{ init: { signal: AbortSignal.timeout(30_000) } },
	);
	if (!response.ok) throw new Error(`Failed to release test projects: ${response.status}`);
	createdProjects.delete(context);
}

/**
 * Ensure a test session exists and return the session cookie.
 * Calls the dev-only `/__test/create-session` endpoint on first invocation
 * and caches the result for subsequent calls.
 */
async function ensureTestSession(): Promise<string> {
	if (sessionCookie) return sessionCookie;

	const maxRetries = 5;
	for (let attempt = 1; attempt <= maxRetries; attempt++) {
		const response = await fetch(`${BASE_URL}/__test/create-session`, {
			method: 'POST',
		});

		if (response.ok) {
			const setCookieHeader = response.headers.get('set-cookie');
			if (!setCookieHeader) {
				throw new Error('No session cookie returned from /__test/create-session');
			}
			// Extract just the name=value portion (before any ;)
			sessionCookie = setCookieHeader.split(';')[0];
			const data: { organizationId: string } = await response.json();
			testOrganizationId = data.organizationId;
			return sessionCookie;
		}

		if (attempt < maxRetries) {
			await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
			continue;
		}

		throw new Error(`Failed to create test session after ${maxRetries} attempts: ${response.status} ${response.statusText}`);
	}

	throw new Error('Unreachable');
}
async function createProject(template = 'request-inspector'): Promise<{ projectId: string; url: string }> {
	const cookie = await ensureTestSession();

	const response = await fetch(`${BASE_URL}/api/new-project`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Cookie: cookie,
		},
		body: JSON.stringify({ template, organizationId: testOrganizationId }),
	});

	if (!response.ok) {
		const body = await response.text();
		throw new Error(`Failed to create project: ${response.status} ${response.statusText} — ${body}`);
	}

	const data: { projectId: string; url: string } = await response.json();
	return data;
}

/**
 * Navigate to a freshly created project in the IDE.
 * Creates a real project via the API so the Durable Object is valid.
 * Injects the test session cookie into the browser context so the
 * AuthGate passes, then clears localStorage to reset persisted Zustand
 * state (sidebar/terminal visibility, etc.) before the page loads.
 */
export interface IDEOptions {
	template?: string;
	files?: Record<string, string>;
	warmPreview?: boolean;
	warmContainer?: boolean;
	warmDependencies?: boolean;
	alwaysUseContainer?: boolean;
}

export async function gotoIDE(page: Page, options: IDEOptions = {}): Promise<string> {
	const cookie = await ensureTestSession();
	const { url, projectId } = await createProject(options.template);
	const context = page.context();
	const projectIds = createdProjects.get(context) ?? new Set<string>();
	projectIds.add(projectId);
	createdProjects.set(context, projectIds);

	// Inject the session cookie into the browser context
	const separatorIndex = cookie.indexOf('=');
	const cookieName = cookie.slice(0, separatorIndex);
	const cookieValue = cookie.slice(separatorIndex + 1);
	const parsedUrl = new URL(BASE_URL);
	await page.context().addCookies([
		{
			name: cookieName,
			value: cookieValue,
			url: parsedUrl.origin,
			secure: true,
			httpOnly: true,
			sameSite: 'Lax',
		},
	]);

	if (options.alwaysUseContainer) {
		const api = hc<ApiRoutes>(`${BASE_URL}/p/${projectId}/api`, { fetch, headers: { Cookie: cookie } });
		const response = await api.project.meta.$put({ json: { alwaysUseContainer: true } });
		if (!response.ok) throw new Error(`Failed to select container runtime: ${response.status}`);
	}

	if (options.files) {
		const api = hc<ApiRoutes>(`${BASE_URL}/p/${projectId}/api`, { fetch, headers: { Cookie: cookie } });
		for (const [path, content] of Object.entries(options.files)) {
			const response = await api.file.$put({ json: { path, content } });
			if (!response.ok) throw new Error(`Failed to populate ${path}: ${response.status}`);
		}
	}

	if (options.warmContainer || options.warmDependencies) {
		// Prepare rootless Docker networking before navigating Chromium. Vite
		// still starts during promotion, after the preview has loaded on Worker.
		const api = hc<DevelopmentTestRoutes>(`${BASE_URL}/p/${projectId}/api`, { fetch, headers: { Cookie: cookie } });
		const response = await api.__test['computer-exec'].$post({
			json: {
				command: options.warmDependencies ? 'pnpm install --no-lockfile' : 'true',
				backend: 'container',
				sessionId: 'native-preview',
			},
		});
		if (!response.ok) throw new Error(`Failed to prepare container networking: ${response.status}`);
		const { result } = await response.json();
		if (result.exitCode !== 0 || result.syncStatus !== 'complete') throw new Error(`Native container setup failed: ${result.stderr}`);
	}

	if (options.warmPreview) {
		// Rootless Docker changes Linux network interfaces on container startup.
		// Complete that startup outside Chromium's first iframe navigation, which
		// otherwise fails with ERR_NETWORK_CHANGED in the shared CI namespace.
		const api = hc<ApiRoutes>(`${BASE_URL}/p/${projectId}/api`, { fetch, headers: { Cookie: cookie } });
		const previewUrlResponse = await api['preview-url'].$get({});
		if (!previewUrlResponse.ok) throw new Error(`Failed to get preview URL: ${previewUrlResponse.status}`);
		const { url: previewUrl } = await previewUrlResponse.json();
		const previewResponse = await fetch(previewUrl);
		if (!previewResponse.ok) throw new Error(`Failed to start preview: ${previewResponse.status}`);
		await previewResponse.arrayBuffer();
	}

	// Clear localStorage before the app boots to reset persisted UI state
	await page.addInitScript({ content: `if (location.origin === ${JSON.stringify(parsedUrl.origin)}) localStorage.clear();` });

	await page.goto(url);

	// Wait for the IDE shell to render. The project header is available even while
	// the file tree itself is still showing its loading skeleton.
	await page.getByRole('button', { name: 'Rename project' }).waitFor({ timeout: 25_000 });

	// Give the project WebSocket a short grace period to connect so follow-up
	// file-tree and mutation assertions don't race the initial socket setup.
	await Promise.race([
		page
			.getByText('Connected', { exact: true })
			.waitFor({ timeout: 5000 })
			.catch(() => {}),
		page.waitForTimeout(5000),
	]);

	return projectId;
}

/**
 * Wait for the file tree to load by checking for the Explorer label
 * and at least one file entry.
 */
export async function waitForFileTree(page: Page, entryName = 'index.html'): Promise<void> {
	await page.getByRole('tree').waitFor({ timeout: 10_000 });
	// Wait for a known root entry so follow-up assertions don't race the load.
	await page.getByRole('treeitem', { name: entryName }).waitFor({ timeout: 15_000 });
}
