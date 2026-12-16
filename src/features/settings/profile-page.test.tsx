import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

import ProfilePage from './profile-page';

const mocks = vi.hoisted(() => ({
	listAccounts: vi.fn(),
	unlinkAccount: vi.fn(),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

vi.mock('@/lib/auth-client', () => ({
	authClient: {
		useSession: () => ({ refetch: vi.fn() }),
		listAccounts: mocks.listAccounts,
		unlinkAccount: mocks.unlinkAccount,
	},
}));

vi.mock('@/components/ui/toast-store', () => ({
	toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

describe('ProfilePage linked accounts', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listAccounts.mockResolvedValue({
			data: [
				{ id: 'github-record', providerId: 'github', accountId: 'github-user' },
				{ id: 'google-record', providerId: 'google', accountId: 'google-user' },
			],
		});
		mocks.unlinkAccount.mockResolvedValue({ error: undefined });
	});

	it('unlinks with the stored account record ID', async () => {
		const user = userEvent.setup();
		render(<ProfilePage user={{ name: 'Taylor', email: 'taylor@example.com' }} />);
		const buttons = await screen.findAllByRole('button', { name: /unlink/i });
		await user.click(buttons[0]);
		await waitFor(() => expect(mocks.unlinkAccount).toHaveBeenCalledWith({ accountId: 'github-record' }));
		expect(mocks.toastSuccess).toHaveBeenCalledWith('GitHub account unlinked');
	});

	it('explains when the server prevents unlinking the last account', async () => {
		mocks.unlinkAccount.mockResolvedValue({ error: { code: 'FAILED_TO_UNLINK_LAST_ACCOUNT' } });
		const user = userEvent.setup();
		render(<ProfilePage user={{ name: 'Taylor', email: 'taylor@example.com' }} />);
		const buttons = await screen.findAllByRole('button', { name: /unlink/i });
		await user.click(buttons[0]);
		await waitFor(() =>
			expect(mocks.toastError).toHaveBeenCalledWith(
				'Cannot unlink GitHub because it is your only sign-in method. Link another account first.',
			),
		);
	});
});
