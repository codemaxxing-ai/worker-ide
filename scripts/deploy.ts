import { execFileSync } from 'node:child_process';

execFileSync('vp', ['run', 'build'], { stdio: 'inherit' });
// Stop before deploying the entry Worker if an RPC dependency fails.
for (const worker of ['biome-worker', 'esbuild-worker', 'vite-host-worker', 'push-worker', 'email-worker']) {
	execFileSync('vp', ['exec', 'cf', 'deploy', '--prebuilt', '--worker', worker], { stdio: 'inherit' });
}
execFileSync('vp', ['run', 'db:migrate:remote'], { stdio: 'inherit' });
execFileSync('vp', ['exec', 'cf', 'deploy', '--prebuilt'], { stdio: 'inherit' });
