import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkUnregisteredProject } from '../../src/project-syntax-check';
import { SyntaxCheckMode } from '../../src/types';

const version = process.env.WINCCOA_SYNTAX_TEST_VERSION;

test('checks an unregistered project and cleans up its config and registration', { skip: !version }, async () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-check-test-'));
    const config = path.join(project, 'config', 'config');
    try {
        const scripts = path.join(project, 'scripts', 'libs');
        fs.mkdirSync(scripts, { recursive: true });
        const fixtures = path.resolve('test', 'fixtures', 'projects', 'runnable', 'scripts', 'libs');
        fs.copyFileSync(path.join(fixtures, 'valid.ctl'), path.join(scripts, 'valid.ctl'));
        fs.copyFileSync(path.join(fixtures, 'broken.ctl'), path.join(scripts, 'broken.ctl'));

        const common = {
            version: version!,
            projectPath: project,
            mode: SyntaxCheckMode.SCRIPTS,
            timeout: 120_000,
        };
        const valid = await checkUnregisteredProject({ ...common, scriptsPath: 'libs/valid.ctl' });
        assert.equal(valid.success, true, valid.stderr);
        assert.equal(fs.existsSync(config), false);

        const broken = await checkUnregisteredProject({ ...common, scriptsPath: 'libs/broken.ctl' });
        assert.equal(broken.success, false);
        assert.match(broken.stderr, /Multiple definition/);
        assert.equal(fs.existsSync(config), false);

        const subProject = path.join(project, 'test-subproject');
        fs.mkdirSync(path.join(subProject, 'scripts', 'libs'), { recursive: true });
        fs.writeFileSync(
            path.join(subProject, 'scripts', 'libs', 'syntaxTestHelper.ctl'),
            'int syntaxTestHelper() { return 42; }\n',
        );
        fs.writeFileSync(
            path.join(scripts, 'uses-subproject.ctl'),
            '#uses "syntaxTestHelper"\nmain() { DebugN(syntaxTestHelper()); }\n',
        );
        const withSubProject = await checkUnregisteredProject({
            ...common,
            scriptsPath: 'libs/uses-subproject.ctl',
            subProjectPaths: [subProject],
        });
        assert.equal(withSubProject.success, true, withSubProject.stderr);
        assert.equal(fs.existsSync(config), false);

        const panels = path.join(project, 'panels');
        fs.mkdirSync(panels);
        const panelFixtures = path.resolve('test', 'fixtures', 'projects', 'runnable', 'panels');
        fs.copyFileSync(path.join(panelFixtures, 'valid.pnl'), path.join(panels, 'valid.pnl'));
        fs.copyFileSync(path.join(panelFixtures, 'broken.pnl'), path.join(panels, 'broken.pnl'));
        const validPanel = await checkUnregisteredProject({
            ...common,
            mode: SyntaxCheckMode.PANELS,
            panelsPath: 'valid.pnl',
        });
        assert.equal(validPanel.success, true, validPanel.stderr);
        const brokenPanel = await checkUnregisteredProject({
            ...common,
            mode: SyntaxCheckMode.PANELS,
            panelsPath: 'broken.pnl',
        });
        assert.equal(brokenPanel.success, false);
        assert.ok(brokenPanel.stderr.length > 0);

        await assert.rejects(checkUnregisteredProject({ ...common, timeout: 1 }));
        assert.equal(fs.existsSync(config), false);

        fs.mkdirSync(path.dirname(config), { recursive: true });
        fs.writeFileSync(config, 'existing config');
        await assert.rejects(checkUnregisteredProject(common), /EEXIST/);
        assert.equal(fs.readFileSync(config, 'utf8'), 'existing config');
        fs.unlinkSync(config);
    } finally {
        if (!fs.existsSync(config)) fs.rmSync(project, { recursive: true, force: true });
    }
});
