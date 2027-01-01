import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { parseArgs } from '../../src/cli';
import { SyntaxCheckMode } from '../../src/types';

test('parseArgs: returns null for --help', () => {
    const parsed = parseArgs(['node', 'cli.ts', '--help']);
    assert.equal(parsed, null);
});

test('parseArgs: parses valid syntax check options', () => {
    const parsed = parseArgs([
        'node',
        'cli.ts',
        '--version',
        '3.20',
        '--config',
        'config/config',
        '--mode',
        'panels',
        '--integrity',
        '--panels',
        'myDir/',
        '--timeout',
        '120000',
    ]);

    assert.ok(parsed);
    assert.equal(parsed.version, '3.20');
    assert.equal(parsed.configPath, 'config/config');
    assert.equal(parsed.mode, SyntaxCheckMode.PANELS);
    assert.equal(parsed.integrity, true);
    assert.equal(parsed.panelsPath, 'myDir/');
    assert.equal(parsed.timeout, 120000);
});

test('parseArgs: uses default mode ALL', () => {
    const parsed = parseArgs([
        'node',
        'cli.ts',
        '-v',
        '3.20',
        '-c',
        'config/config',
    ]);

    assert.ok(parsed);
    assert.equal(parsed.mode, SyntaxCheckMode.ALL);
    assert.equal(parsed.integrity, false);
});

test('parseArgs: rejects missing config path', () => {
    const originalWrite = process.stderr.write.bind(process.stderr);
    let stderr = '';
    (process.stderr.write as unknown as (chunk: string) => boolean) = (chunk: string) => {
        stderr += chunk;
        return true;
    };

    try {
        const parsed = parseArgs([
            'node',
            'cli.ts',
            '-v',
            '3.20',
        ]);

        assert.equal(parsed, null);
        assert.match(stderr, /exactly one of --config or --project-path/i);
    } finally {
        process.stderr.write = originalWrite;
    }
});

test('parseArgs: supports an unregistered project and repeated sub-project paths', () => {
    const parsed = parseArgs([
        'node', 'cli.ts', '-v', '3.20', '--project-path', 'project',
        '--sub-project-path', 'sub1', '--sub-project-path', 'sub2',
    ]);

    assert.ok(parsed);
    assert.equal(parsed.projectPath, 'project');
    assert.deepEqual(parsed.subProjectPaths, ['sub1', 'sub2']);
});

test('parseArgs: rejects conflicting project and config options', () => {
    assert.equal(parseArgs([
        'node', 'cli.ts', '-v', '3.20', '--project-path', 'project', '--config', 'config/config',
    ]), null);
});

test('parseArgs: rejects the ambiguous --project option', () => {
    assert.equal(parseArgs(['node', 'cli.ts', '-v', '3.20', '--project', 'project']), null);
});

test('parseArgs: rejects sub-projects without a temporary project', () => {
    assert.equal(parseArgs([
        'node', 'cli.ts', '-v', '3.20', '--config', 'config/config', '--sub-project-path', 'sub',
    ]), null);
});

test('CLI reports execution errors separately from syntax results', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-report-test-'));
    try {
        const report = path.join(dir, 'report.json');
        const run = spawnSync(process.execPath, [
            '--import', 'tsx', 'src/cli.ts', '-v', '3.20',
            '--project-path', path.join(dir, 'missing'), '--report-file', report,
        ], { encoding: 'utf8' });
        assert.equal(run.status, 2, run.stderr);
        const parsed = JSON.parse(fs.readFileSync(report, 'utf8'));
        assert.equal(parsed.status, 'error');
        assert.match(parsed.message, /ENOENT/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('parseArgs: rejects invalid timeout values', () => {
    const originalWrite = process.stderr.write.bind(process.stderr);
    let stderr = '';
    (process.stderr.write as unknown as (chunk: string) => boolean) = (chunk: string) => {
        stderr += chunk;
        return true;
    };

    try {
        const parsed = parseArgs([
            'node',
            'cli.ts',
            '-v',
            '3.20',
            '-c',
            'config/config',
            '--timeout',
            'not-a-number',
        ]);

        assert.equal(parsed, null);
        assert.match(stderr, /Invalid timeout value/);
    } finally {
        process.stderr.write = originalWrite;
    }
});

test('parseArgs: rejects invalid mode', () => {
    const originalWrite = process.stderr.write.bind(process.stderr);
    let stderr = '';
    (process.stderr.write as unknown as (chunk: string) => boolean) = (chunk: string) => {
        stderr += chunk;
        return true;
    };

    try {
        const parsed = parseArgs([
            'node',
            'cli.ts',
            '-v',
            '3.20',
            '-c',
            'config/config',
            '-m',
            'invalid-mode',
        ]);

        assert.equal(parsed, null);
        assert.match(stderr, /Invalid mode/);
    } finally {
        process.stderr.write = originalWrite;
    }
});
