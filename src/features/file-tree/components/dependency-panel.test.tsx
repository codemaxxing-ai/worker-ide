import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

vi.mock('@/lib/api-client', () => ({
	fetchDependencies: vi.fn().mockResolvedValue({ react: '19.0.0', zustand: '5.0.0' }),
	updateDependencies: vi.fn().mockResolvedValue({}),
}));

import { getDependencyErrorCount, resetDependencyErrors, subscribeDependencyErrors } from '@/features/file-tree/dependency-error-store';
import { fetchDependencies } from '@/lib/api-client';

import { DependencyPanel } from './dependency-panel';

function createTestQueryClient() {
	return new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
}

function Wrapper({ children }: { children: React.ReactNode }) {
	const [queryClient] = useState(createTestQueryClient);
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function renderWithQuery(ui: React.ReactElement) {
	return render(ui, { wrapper: Wrapper });
}

afterEach(() => {
	resetDependencyErrors();
});

describe('DependencyPanel accessibility', () => {
	it('shows loading instead of an empty dependency count and blocks premature edits', () => {
		vi.mocked(fetchDependencies).mockImplementationOnce(() => new Promise(() => {}));
		renderWithQuery(<DependencyPanel projectId="test" />);

		expect(screen.getByRole('status')).toHaveTextContent('Loading dependencies');
		expect(screen.getByRole('button', { name: 'Add dependency' })).toBeDisabled();
		expect(screen.queryByRole('button', { name: 'Dependencies 0' })).not.toBeInTheDocument();
	});

	it('reports a failed load and retries without showing an empty panel', async () => {
		vi.mocked(fetchDependencies).mockRejectedValueOnce(new Error('Network unavailable'));
		const user = userEvent.setup();
		renderWithQuery(<DependencyPanel projectId="test" />);

		expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load dependencies');
		expect(screen.getByRole('button', { name: 'Add dependency' })).toBeDisabled();
		await user.click(screen.getByRole('button', { name: 'Retry' }));

		expect(await screen.findByText('react')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Add dependency' })).toBeEnabled();
	});

	it('edit and remove buttons have aria-labels', async () => {
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		expect(screen.getByLabelText('Edit version for react')).toBeInTheDocument();
		expect(screen.getByLabelText('Remove react')).toBeInTheDocument();
		expect(screen.getByLabelText('Edit version for zustand')).toBeInTheDocument();
		expect(screen.getByLabelText('Remove zustand')).toBeInTheDocument();
		expect(screen.getByRole('option', { name: 'react@19.0.0' })).toBeInTheDocument();
	});

	it('action buttons are not in the tab order', async () => {
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		const editButton = screen.getByLabelText('Edit version for react');
		expect(editButton).toHaveAttribute('tabindex', '-1');

		const removeButton = screen.getByLabelText('Remove react');
		expect(removeButton).toHaveAttribute('tabindex', '-1');
	});

	it('dependency rows support ArrowDown/ArrowUp navigation', async () => {
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		const rows = screen.getAllByRole('option');
		rows[0].focus();
		expect(document.activeElement).toBe(rows[0]);

		fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
		expect(document.activeElement).toBe(rows[1]);

		fireEvent.keyDown(rows[1], { key: 'ArrowUp' });
		expect(document.activeElement).toBe(rows[0]);
	});

	it('collapsed header has an accessible label', () => {
		renderWithQuery(<DependencyPanel projectId="test" collapsed onToggle={vi.fn()} />);

		expect(screen.getByLabelText('Show dependencies')).toBeInTheDocument();
	});
});

describe('DependencyPanel validation', () => {
	it('shows error for invalid package name on add', async () => {
		const user = userEvent.setup();
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		await user.click(screen.getByText('Add dependency'));
		const input = screen.getByPlaceholderText('name or name@version');
		await user.type(input, 'INVALID PACKAGE!{Enter}');

		await waitFor(() => {
			expect(screen.getByRole('alert')).toBeInTheDocument();
		});
		expect(screen.getByRole('alert').textContent).toMatch(/invalid package name/i);
	});

	it('shows error for invalid version on add', async () => {
		const user = userEvent.setup();
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		await user.click(screen.getByText('Add dependency'));
		const input = screen.getByPlaceholderText('name or name@version');
		await user.type(input, 'lodash@not a version{Enter}');

		await waitFor(() => {
			expect(screen.getByRole('alert')).toBeInTheDocument();
		});
		expect(screen.getByRole('alert').textContent).toMatch(/invalid version/i);
	});

	it('shows error when adding a duplicate dependency', async () => {
		const user = userEvent.setup();
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		await user.click(screen.getByText('Add dependency'));
		const input = screen.getByPlaceholderText('name or name@version');
		await user.type(input, 'react{Enter}');

		await waitFor(() => {
			expect(screen.getByRole('alert')).toBeInTheDocument();
		});
		expect(screen.getByRole('alert').textContent).toMatch(/already added/i);
	});

	it('clears add error when input changes', async () => {
		const user = userEvent.setup();
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		await user.click(screen.getByText('Add dependency'));
		const input = screen.getByPlaceholderText('name or name@version');
		await user.type(input, 'INVALID!{Enter}');

		await waitFor(() => {
			expect(screen.getByRole('alert')).toBeInTheDocument();
		});

		await user.type(input, 'a');
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('marks dependencies as invalid when server-error with not-found dependencyErrors is dispatched', async () => {
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		const errorEvent = new CustomEvent('server-error', {
			detail: {
				message: 'Build failed',
				dependencyErrors: [{ packageName: 'react', code: 'not-found', message: 'Package not found' }],
			},
		});
		globalThis.dispatchEvent(errorEvent);

		await waitFor(() => {
			const reactRow = screen.getAllByRole('option')[0];
			expect(reactRow).toHaveAttribute('aria-invalid', 'true');
		});
	});

	it('marks dependencies as invalid when server-error with resolve-failed dependencyErrors is dispatched', async () => {
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		const errorEvent = new CustomEvent('server-error', {
			detail: {
				message: 'Build failed',
				dependencyErrors: [{ packageName: 'zustand', code: 'resolve-failed', message: 'CDN error' }],
			},
		});
		globalThis.dispatchEvent(errorEvent);

		await waitFor(() => {
			const zustandRow = screen.getAllByRole('option')[1];
			expect(zustandRow).toHaveAttribute('aria-invalid', 'true');
		});
	});

	it('adds unregistered dependencies to missing set when server-error is dispatched', async () => {
		renderWithQuery(<DependencyPanel projectId="test" />);

		await waitFor(() => {
			expect(screen.getByText('react')).toBeInTheDocument();
		});

		const errorEvent = new CustomEvent('server-error', {
			detail: {
				message: 'Build failed',
				dependencyErrors: [{ packageName: 'lodash', code: 'unregistered', message: 'Unregistered' }],
			},
		});
		globalThis.dispatchEvent(errorEvent);

		await waitFor(() => {
			expect(screen.getByText(/lodash/)).toBeInTheDocument();
		});
	});
});

describe('DependencyPanel auto-expand', () => {
	/**
	 * Small wrapper that replicates the auto-expand pattern used in ide-shell.tsx.
	 * Uses Zustand store subscription (external system) so setState is called
	 * from the subscription callback rather than synchronously inside an effect.
	 */
	function AutoExpandWrapper() {
		const [visible, setVisible] = useState(false);
		const previousCount = useRef(0);

		useEffect(() => {
			return subscribeDependencyErrors(() => {
				const currentCount = getDependencyErrorCount();
				if (currentCount > previousCount.current) {
					setVisible(true);
				}
				previousCount.current = currentCount;
			});
		}, []);

		return visible ? (
			<DependencyPanel projectId="test" onToggle={() => setVisible(false)} />
		) : (
			<DependencyPanel projectId="test" collapsed onToggle={() => setVisible(true)} />
		);
	}

	it('expands automatically when a missing dependency error arrives', async () => {
		renderWithQuery(<AutoExpandWrapper />);

		// Should start collapsed
		expect(screen.getByLabelText('Show dependencies')).toBeInTheDocument();

		// Dispatch a missing dependency error
		act(() => {
			globalThis.dispatchEvent(
				new CustomEvent('server-error', {
					detail: {
						message: 'Build failed',
						dependencyErrors: [{ packageName: 'lodash', code: 'unregistered', message: 'Unregistered' }],
					},
				}),
			);
		});

		// Should now be expanded and show the missing dependency
		await waitFor(() => {
			expect(screen.queryByLabelText('Show dependencies')).not.toBeInTheDocument();
			expect(screen.getByText(/lodash/)).toBeInTheDocument();
		});
	});

	it('expands automatically when an invalid dependency error arrives', async () => {
		renderWithQuery(<AutoExpandWrapper />);

		// Should start collapsed
		expect(screen.getByLabelText('Show dependencies')).toBeInTheDocument();

		// Dispatch an invalid dependency error
		act(() => {
			globalThis.dispatchEvent(
				new CustomEvent('server-error', {
					detail: {
						message: 'Build failed',
						dependencyErrors: [{ packageName: 'react', code: 'not-found', message: 'Not found' }],
					},
				}),
			);
		});

		// Should now be expanded
		await waitFor(() => {
			expect(screen.queryByLabelText('Show dependencies')).not.toBeInTheDocument();
		});
	});

	it('does not re-expand when user collapses while errors exist', async () => {
		const user = userEvent.setup();
		renderWithQuery(<AutoExpandWrapper />);

		// Trigger an error to expand
		act(() => {
			globalThis.dispatchEvent(
				new CustomEvent('server-error', {
					detail: {
						message: 'Build failed',
						dependencyErrors: [{ packageName: 'lodash', code: 'unregistered', message: 'Unregistered' }],
					},
				}),
			);
		});

		// Wait for expanded state
		await waitFor(() => {
			expect(screen.queryByLabelText('Show dependencies')).not.toBeInTheDocument();
		});

		// Find and click the expanded header to collapse
		const header = screen.getByText('Dependencies').closest('button');
		expect(header).toBeTruthy();
		await user.click(header!);

		// Should be collapsed again
		await waitFor(() => {
			expect(screen.getByLabelText('Show dependencies')).toBeInTheDocument();
		});

		// Re-dispatch the same error — count doesn't increase, panel should stay collapsed
		act(() => {
			globalThis.dispatchEvent(
				new CustomEvent('server-error', {
					detail: {
						message: 'Build failed',
						dependencyErrors: [{ packageName: 'lodash', code: 'unregistered', message: 'Unregistered' }],
					},
				}),
			);
		});

		// Should remain collapsed
		await waitFor(() => {
			expect(screen.getByLabelText('Show dependencies')).toBeInTheDocument();
		});
	});
});
