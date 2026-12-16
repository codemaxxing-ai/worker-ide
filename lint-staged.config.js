export default {
	'*.{ts,tsx}': () => ['bun run typecheck'],
	'*.{js,mjs,cjs,jsx,ts,tsx}': ['vp fmt --check', 'bun run lint:staged'],
	'*.{json,jsonc,css,html,md}': 'vp fmt --check',
	'landing/**/*.{astro,ts,tsx,js,json,css}': () => ['bun run --cwd landing format', 'bun run --cwd landing lint'],
};
