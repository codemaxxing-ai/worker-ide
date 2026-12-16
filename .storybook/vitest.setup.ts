import { vi } from 'vite-plus/test';

vi.mock('virtual:pwa-register/react', () => ({
	useRegisterSW: () => ({
		needRefresh: [false, () => {}],
		offlineReady: [false, () => {}],
		updateServiceWorker: () => {},
	}),
}));
