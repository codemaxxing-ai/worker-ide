import { readFileSync } from 'node:fs';
import path from 'node:path';

import { initSync } from '@biomejs/wasm-web';
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test';

// Mock the static WASM import — in Node tests, the WASM is pre-loaded via
// initSync() in beforeAll, so the dynamic import in initBiome() short-circuits.
vi.mock('../../vendor/biome_wasm_bg.wasm', () => ({ default: undefined }));

// Mock cloudflare:workers since it's not available in Node tests
vi.mock('cloudflare:workers', () => ({
	WorkerEntrypoint: class {
		constructor() {}
	},
}));

import { applySingleFix, fixFile, lintFile } from './index';

import type { FixFileFailure, ServerFixResult } from '@shared/biome-types';

beforeAll(() => {
	const wasmPath = path.resolve('node_modules/@biomejs/wasm-web/biome_wasm_bg.wasm');
	const wasmBytes = readFileSync(wasmPath);
	initSync({ module: wasmBytes });
}, 30_000);

const tsWithDoubleEquals = `const value = 42;
if (value == "42") {
  console.log("match");
}
if (value != 0) {
  console.log("nonzero");
}
`;
const tsWithDebugger = `const x = 1;
debugger;
console.log(x);
`;
const tsWithUselessRename = `const { a: a } = { a: 1 };
console.log(a);
`;
const tsWithMixedIssues = `const x = 42;
if (x == "42") {
  console.log(typeof x === "strin");
}
const { a: a } = { a: 1 };
if (x != 0) {
  console.log(a);
}
`;
const tsClean = `const greeting = "hello";
const count = 0;
console.log(greeting, count);
`;
const tsxWithAccessibilityIssue = `export function Banner() {
  return <div><img src="banner.png" /></div>;
}
`;
const tsxClean = `export function App() {
  return <div><p>Hello</p></div>;
}
`;
const jsWithIssues = `const x = 1;
debugger;
if (x == 0) {
  console.log(x);
}
`;
const jsClean = `const x = 1;
console.log(x);
`;

// Formatting-only fixtures (no lint errors, but bad formatting)
const tsBadIndentation = `export function greet(name: string): void {
      const message = \`hello \${name}\`;
          console.log(message);
}
`;
const tsBadSpacing = `export const x=1;
export const y   =   2;
console.log(x,y);
`;
const tsFormattingAndLintIssues = `export function check(value: number): void {
      if (value == 0) {
            console.log("zero");
      }
}
`;
const jsonBadFormatting = `{"name":"test","version":"1.0.0","scripts":{"dev":"vite"}}`;
const cssBadFormatting = `.container {color:red;margin:0;padding:  10px;  display:flex}`;

describe('lintFile', () => {
	it('detects noDoubleEquals in a .ts file', async () => {
		const diagnostics = await lintFile('/equality.ts', tsWithDoubleEquals);

		expect(diagnostics.length).toBeGreaterThanOrEqual(2);

		const doubleEqualsDiagnostics = diagnostics.filter((d) => d.rule.includes('noDoubleEquals'));
		expect(doubleEqualsDiagnostics.length).toBe(2);

		for (const diagnostic of doubleEqualsDiagnostics) {
			expect(diagnostic.fixable).toBe(true);
			expect(diagnostic.severity).toBe('error');
			expect(diagnostic.message).toContain('unsafe');
		}
	});

	it('detects noDebugger in a .ts file', async () => {
		const diagnostics = await lintFile('/debug.ts', tsWithDebugger);

		const debuggerDiagnostics = diagnostics.filter((d) => d.rule.includes('noDebugger'));
		expect(debuggerDiagnostics.length).toBe(1);
		expect(debuggerDiagnostics[0].line).toBe(2);
	});

	it('returns empty array for a clean .ts file', async () => {
		const diagnostics = await lintFile('/clean.ts', tsClean);
		expect(diagnostics).toEqual([]);
	});

	it('detects useAltText in a .tsx file', async () => {
		const diagnostics = await lintFile('/banner.tsx', tsxWithAccessibilityIssue);

		const altTextDiagnostics = diagnostics.filter((d) => d.rule.includes('useAltText'));
		expect(altTextDiagnostics.length).toBe(1);
		expect(altTextDiagnostics[0].fixable).toBe(false);
		expect(altTextDiagnostics[0].severity).toBe('error');
	});

	it('returns empty array for a clean .tsx file', async () => {
		const diagnostics = await lintFile('/clean.tsx', tsxClean);
		expect(diagnostics).toEqual([]);
	});

	it('detects multiple issue types in a .js file', async () => {
		const diagnostics = await lintFile('/script.js', jsWithIssues);

		expect(diagnostics.length).toBeGreaterThanOrEqual(2);

		const ruleNames = diagnostics.map((d) => d.rule);
		expect(ruleNames.some((rule) => rule.includes('noDebugger'))).toBe(true);
		expect(ruleNames.some((rule) => rule.includes('noDoubleEquals'))).toBe(true);
	});

	it('returns empty array for a clean .js file', async () => {
		const diagnostics = await lintFile('/clean.js', jsClean);
		expect(diagnostics).toEqual([]);
	});

	it('returns empty array for unsupported file extensions', async () => {
		expect(await lintFile('/readme.md', '# Hello')).toEqual([]);
		expect(await lintFile('/script.py', 'print("hello")')).toEqual([]);
		expect(await lintFile('/data.yaml', 'key: value')).toEqual([]);
	});

	it('returns correct 1-based line numbers', async () => {
		const diagnostics = await lintFile('/debug.ts', tsWithDebugger);
		const debuggerDiagnostic = diagnostics.find((d) => d.rule.includes('noDebugger'));

		expect(debuggerDiagnostic).toBeDefined();
		// `debugger;` is on line 2 (1-based)
		expect(debuggerDiagnostic!.line).toBe(2);
	});

	it('populates all diagnostic fields correctly', async () => {
		const diagnostics = await lintFile('/equality.ts', tsWithDoubleEquals);
		expect(diagnostics.length).toBeGreaterThan(0);

		for (const diagnostic of diagnostics) {
			expect(typeof diagnostic.line).toBe('number');
			expect(diagnostic.line).toBeGreaterThanOrEqual(1);
			expect(typeof diagnostic.column).toBe('number');
			expect(diagnostic.column).toBeGreaterThanOrEqual(1);
			expect(typeof diagnostic.rule).toBe('string');
			expect(diagnostic.rule.length).toBeGreaterThan(0);
			expect(typeof diagnostic.message).toBe('string');
			expect(diagnostic.message.length).toBeGreaterThan(0);
			expect(['error', 'warning']).toContain(diagnostic.severity);
			expect(typeof diagnostic.fixable).toBe('boolean');
		}
	});

	it('distinguishes fixable from unfixable diagnostics', async () => {
		const diagnostics = await lintFile('/mixed.ts', tsWithMixedIssues);

		const fixable = diagnostics.filter((d) => d.fixable);
		const unfixable = diagnostics.filter((d) => !d.fixable);

		// noDoubleEquals (== and !=) and noUselessRename are fixable
		expect(fixable.length).toBeGreaterThanOrEqual(1);
		// useValidTypeof ("strin") is unfixable
		expect(unfixable.length).toBeGreaterThanOrEqual(1);
	});
});

describe('fixFile', () => {
	it('fixes == to === in a .ts file', async () => {
		const result = await fixFile('/equality.ts', tsWithDoubleEquals);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		expect(fixResult.fixCount).toBeGreaterThanOrEqual(2);
		expect(fixResult.fixedContent).toContain('===');
		expect(fixResult.fixedContent).toContain('!==');
		expect(fixResult.fixedContent).not.toContain(' == ');
		expect(fixResult.fixedContent).not.toContain(' != ');
	});

	it('removes debugger statement in a .ts file', async () => {
		const result = await fixFile('/debug.ts', tsWithDebugger);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		expect(fixResult.fixCount).toBeGreaterThanOrEqual(1);
		expect(fixResult.fixedContent).not.toContain('debugger');
		// Should preserve the surrounding code
		expect(fixResult.fixedContent).toContain('const x = 1;');
		expect(fixResult.fixedContent).toContain('console.log(x);');
	});

	it('fixes useless rename in a .ts file', async () => {
		const result = await fixFile('/rename.ts', tsWithUselessRename);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		expect(fixResult.fixCount).toBeGreaterThanOrEqual(1);
		// { a: a } should become { a }
		expect(fixResult.fixedContent).toContain('{ a }');
		expect(fixResult.fixedContent).not.toContain('{ a: a }');
	});

	it('returns fixCount 0 for a clean .ts file', async () => {
		const result = await fixFile('/clean.ts', tsClean);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		expect(fixResult.fixCount).toBe(0);
		expect(fixResult.fixedContent).toBe(tsClean);
		expect(fixResult.remainingDiagnostics).toEqual([]);
	});

	it('fixes multiple issue types in a .js file', async () => {
		const result = await fixFile('/script.js', jsWithIssues);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		expect(fixResult.fixCount).toBeGreaterThanOrEqual(2);
		expect(fixResult.fixedContent).not.toContain('debugger');
		expect(fixResult.fixedContent).toContain('===');
	});

	it('fixes fixable issues and reports remaining unfixable ones', async () => {
		const result = await fixFile('/mixed.ts', tsWithMixedIssues);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// Should fix == → ===, != → !==, {a: a} → {a}
		expect(fixResult.fixCount).toBeGreaterThanOrEqual(1);
		expect(fixResult.fixedContent).toContain('===');
		expect(fixResult.fixedContent).toContain('!==');
		expect(fixResult.fixedContent).toContain('{ a }');

		// useValidTypeof ("strin") should remain as unfixable
		expect(fixResult.remainingDiagnostics.length).toBeGreaterThanOrEqual(1);
		const unfixableRule = fixResult.remainingDiagnostics.find((d) => d.rule.includes('useValidTypeof'));
		expect(unfixableRule).toBeDefined();
		expect(unfixableRule!.fixable).toBe(false);
	});

	it('returns FixFileFailure for unsupported file types', async () => {
		const result = await fixFile('/readme.md', '# Hello');

		expect('failed' in result).toBe(true);
		const failure = result as FixFileFailure;
		expect(failure.failed).toBe(true);
		expect(failure.reason).toContain('not supported');
	});

	it('produces valid content that can be re-linted without crashing', async () => {
		const result = await fixFile('/equality.ts', tsWithDoubleEquals);
		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// Re-lint the fixed content — should not crash
		const reLintDiagnostics = await lintFile('/equality.ts', fixResult.fixedContent);

		// After full fix, remaining diagnostics should match fixFile's report
		expect(reLintDiagnostics.length).toBe(fixResult.remainingDiagnostics.length);
	});

	it('handles TSX files with only unfixable issues', async () => {
		const result = await fixFile('/banner.tsx', tsxWithAccessibilityIssue);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// useAltText is unfixable, so the content should be unchanged or
		// only other fixable issues are resolved
		expect(fixResult.remainingDiagnostics.length).toBeGreaterThanOrEqual(1);
		expect(fixResult.remainingDiagnostics.some((d) => d.rule.includes('useAltText'))).toBe(true);
	});

	it('does not crash on empty content', async () => {
		const result = await fixFile('/empty.ts', '');
		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;
		expect(fixResult.fixCount).toBe(0);
	});

	it('handles content with syntax errors gracefully', async () => {
		const result = await fixFile('/broken.ts', 'const x = {{{;');
		// Should either return a valid result or a failure — not throw
		expect(result).toBeDefined();
	});

	it('formats badly indented code even when there are no lint issues', async () => {
		const result = await fixFile('/indent.ts', tsBadIndentation);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// Content should change due to formatting
		expect(fixResult.fixedContent).not.toBe(tsBadIndentation);
		// Irregular indentation should be fixed
		expect(fixResult.fixedContent).not.toContain('      const');
		expect(fixResult.fixedContent).not.toContain('          console');
		// No lint issues were fixed — fixCount tracks lint fixes only
		expect(fixResult.fixCount).toBe(0);
		expect(fixResult.remainingDiagnostics).toEqual([]);
	});

	it('formats bad spacing even when there are no lint issues', async () => {
		const result = await fixFile('/spacing.ts', tsBadSpacing);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		expect(fixResult.fixedContent).not.toBe(tsBadSpacing);
		// Extra spaces around assignments should be cleaned up
		expect(fixResult.fixedContent).not.toContain('   =   ');
		expect(fixResult.fixCount).toBe(0);
	});

	it('applies both formatting and lint fixes together', async () => {
		const result = await fixFile('/both.ts', tsFormattingAndLintIssues);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// Should fix formatting (bad indentation)
		expect(fixResult.fixedContent).not.toContain('      if');
		expect(fixResult.fixedContent).not.toContain('            console');
		// Should fix lint (== → ===)
		expect(fixResult.fixedContent).toContain('===');
		expect(fixResult.fixedContent).not.toContain(' == ');
		// At least one lint fix was applied
		expect(fixResult.fixCount).toBeGreaterThanOrEqual(1);
	});

	it('formats JSON files', async () => {
		const result = await fixFile('/package.json', jsonBadFormatting);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// Minified JSON should be expanded with indentation
		expect(fixResult.fixedContent).not.toBe(jsonBadFormatting);
		expect(fixResult.fixedContent).toContain('\n');
	});

	it('formats CSS files', async () => {
		const result = await fixFile('/styles.css', cssBadFormatting);

		expect('failed' in result).toBe(false);
		const fixResult = result as ServerFixResult;

		// Single-line CSS should be expanded
		expect(fixResult.fixedContent).not.toBe(cssBadFormatting);
		expect(fixResult.fixedContent).toContain('\n');
	});
});

describe('applySingleFix', () => {
	it('applies a targeted quick fix for a specific diagnostic span', async () => {
		const diagnostics = await lintFile('/equality.ts', tsWithDoubleEquals);
		const targetDiagnostic = diagnostics.find((diagnostic) => diagnostic.rule.includes('noDoubleEquals'));

		expect(targetDiagnostic).toBeDefined();
		const fixedContent = await applySingleFix('/equality.ts', tsWithDoubleEquals, targetDiagnostic!.from, targetDiagnostic!.to);

		expect(fixedContent).toBeDefined();
		expect(fixedContent).toContain('===');
	});
});
