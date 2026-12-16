import { execFileSync } from 'node:child_process';

execFileSync('bun', ['run', 'build'], { stdio: 'inherit' });
// Stop before deploying the entry Worker if an RPC dependency fails.
for (const worker of ['biome-worker', 'esbuild-worker', 'vite-host-worker', 'push-worker', 'email-worker']) {
	execFileSync('bunx', ['cf', 'deploy', '--prebuilt', '--worker', worker], { stdio: 'inherit' });
}
execFileSync('bun', ['run', 'db:migrate:remote'], { stdio: 'inherit' });
execFileSync('bunx', ['cf', 'deploy', '--prebuilt'], { stdio: 'inherit' });
