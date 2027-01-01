import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { getWinCCOAInstallationPathByVersion } from '@winccoa-tools-pack/npm-winccoa-core';
import { UIComponent } from '@winccoa-tools-pack/npm-winccoa-core/types/components/implementations/UIComponent';
import { ProjEnvProject } from '@winccoa-tools-pack/npm-winccoa-core/types/project/ProjEnvProject';
import {
    getRegisteredProjects,
    stopWatchingProjectRegistries,
} from '@winccoa-tools-pack/npm-winccoa-core/types/project/ProjEnvProjectRegistry';
import { buildSyntaxCheckArgs } from './syntax-checker';
import { SyntaxCheckMode, SyntaxCheckOptions, SyntaxCheckResult } from './types';
import { containsStderrErrors } from './utils';

interface ProjectSyntaxCheckOptions extends Omit<SyntaxCheckOptions, 'configPath'> {
    projectPath: string;
    subProjectPaths?: string[];
}

/**
 * Compare resolved paths using case-insensitive comparison on Windows.
 * @param left First path to compare.
 * @param right Second path to compare.
 * @returns Whether the resolved paths are equal.
 */
function samePath(left: string, right: string): boolean {
    /**
     * Resolve a path and normalize its case on Windows.
     * @param value Path to normalize.
     * @returns Normalized absolute path.
     */
    const normalize = (value: string): string => {
        const resolved = path.resolve(value);
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return normalize(left) === normalize(right);
}

/**
 * Format a path for a quoted WinCC OA config entry.
 * @param value Path to format.
 * @returns The path with forward slashes.
 * @throws If the path contains characters that cannot be represented safely.
 */
function configPathValue(value: string): string {
    if (/["\r\n\0]/.test(value)) {
        throw new Error(`Path cannot be represented in a WinCC OA config: ${value}`);
    }
    return value.replace(/\\/g, '/');
}

/**
 * Refresh and read the registered projects, stopping existing registry watchers first.
 * @returns The currently registered projects.
 */
function readRegistry() {
    stopWatchingProjectRegistries();
    return getRegisteredProjects();
}

/**
 * Validate an optional scripts or panels start path within the project.
 * @param projectPath Root directory of the project.
 * @param directory Project directory containing the start path.
 * @param startPath Relative path to check, or undefined to check the whole directory.
 * @throws If the path is empty, absolute, outside the directory, or does not exist.
 */
function validateStartPath(
    projectPath: string,
    directory: string,
    startPath: string | undefined,
): void {
    if (startPath === undefined) return;
    if (!startPath || path.isAbsolute(startPath)) {
        throw new Error(`${directory} start path must be a non-empty relative path.`);
    }
    const root = path.join(projectPath, directory);
    const target = path.resolve(root, startPath);
    const relative = path.relative(root, target);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error(`${directory} start path must stay inside the project directory.`);
    }
    if (!fs.existsSync(target)) {
        throw new Error(`${directory} start path does not exist: ${target}`);
    }
}

/**
 * Run the UI manager with automatic project registration for the temporary config.
 * @param options Syntax check options including the temporary config path.
 * @returns The completed check result, including nonzero syntax-check exit codes.
 * @throws If the UI manager cannot be found or the process cannot complete normally.
 */
function runTemporaryCheck(options: SyntaxCheckOptions): Promise<SyntaxCheckResult> {
    const ui = new UIComponent();
    ui.setVersion(options.version);
    const executable = ui.getPath();
    if (!executable) throw new Error(`WinCC OA ${options.version} UI manager not found.`);
    return new Promise((resolve, reject) => {
        execFile(
            executable,
            [...buildSyntaxCheckArgs(options), '-autofreg'],
            { timeout: options.timeout ?? 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
            (error, stdout, stderr) => {
                let exitCode = 0;
                if (error) {
                    if (typeof error.code !== 'number' || error.killed || error.signal) {
                        reject(error);
                        return;
                    }
                    exitCode = error.code;
                }
                const hasStderrErrors = containsStderrErrors(stderr);
                resolve({
                    success: exitCode === 0 && !hasStderrErrors,
                    exitCode,
                    stdout,
                    stderr,
                    mode: options.mode ?? SyntaxCheckMode.ALL,
                    integrity: options.integrity ?? false,
                    hasStderrErrors,
                });
            },
        );
    });
}

/**
 * Check an unregistered project using a temporary config and registration.
 * Existing configurations and registrations are never replaced. After the check,
 * the temporary registration and unchanged config are removed; cleanup failures
 * are reported and a changed config is preserved.
 * @param options Project path, WinCC OA version, optional sub-project paths and check options.
 * @returns The syntax check result.
 * @throws If validation, execution, or cleanup fails.
 */
export async function checkUnregisteredProject(
    options: ProjectSyntaxCheckOptions,
): Promise<SyntaxCheckResult> {
    if (!/^\d+\.\d+(?:\.\d+)?$/.test(options.version)) {
        throw new Error('A valid WinCC OA version is required.');
    }
    const projectPath = fs.realpathSync(options.projectPath);
    if (!fs.statSync(projectPath).isDirectory()) {
        throw new Error(`Project path is not a directory: ${projectPath}`);
    }
    validateStartPath(projectPath, 'scripts', options.scriptsPath);
    validateStartPath(projectPath, 'panels', options.panelsPath);
    const installation = getWinCCOAInstallationPathByVersion(options.version);
    if (!installation) throw new Error(`WinCC OA ${options.version} installation not found.`);
    const subProjects = (options.subProjectPaths ?? []).map((subProject) => {
        const resolved = fs.realpathSync(subProject);
        if (!fs.statSync(resolved).isDirectory()) {
            throw new Error(`Sub-project path is not a directory: ${resolved}`);
        }
        return resolved;
    });
    const projectId = path.basename(projectPath);
    const configDir = path.join(projectPath, 'config');
    const configFile = path.join(configDir, 'config');
    const lines = [
        '[general]',
        `pvss_path = "${configPathValue(path.resolve(installation))}"`,
        ...subProjects.map((subProject) => `proj_path = "${configPathValue(subProject)}"`),
        `proj_path = "${configPathValue(projectPath)}"`,
        `proj_version = "${options.version}"`,
        'langs = "en_US.utf8"',
        '',
    ];
    const config = lines.join('\n');
    let createdDirectory = false;
    let createdConfig = false;
    let originalError: unknown;
    let result: SyntaxCheckResult | undefined;

    try {
        const conflict = readRegistry().find((entry) => {
            const sameId =
                process.platform === 'win32'
                    ? entry.id.toLowerCase() === projectId.toLowerCase()
                    : entry.id === projectId;
            return sameId || samePath(path.join(entry.installationDir, entry.id), projectPath);
        });
        if (conflict) {
            throw new Error(
                `Project '${projectId}' conflicts with registered project '${conflict.id}'.`,
            );
        }
        try {
            fs.mkdirSync(configDir);
            createdDirectory = true;
        } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST'))
                throw error;
            if (fs.lstatSync(configDir).isSymbolicLink() || !fs.statSync(configDir).isDirectory()) {
                throw new Error(`Project config path is not a regular directory: ${configDir}`);
            }
        }
        const descriptor = fs.openSync(configFile, 'wx', 0o600);
        createdConfig = true;
        try {
            fs.writeFileSync(descriptor, config, 'utf8');
        } finally {
            fs.closeSync(descriptor);
        }
        result = await runTemporaryCheck({ ...options, configPath: configFile });

        const progsPath = path.join(configDir, 'progs');
        if (!fs.existsSync(progsPath)) {
            const filtered = result.stderr
                .split(/\r?\n/)
                .filter(
                    (line) =>
                        !(
                            line.includes('PmonTable: did not find the progs-file') &&
                            line.includes(progsPath)
                        ),
                )
                .join('\n');
            result.hasStderrErrors = containsStderrErrors(filtered);
            result.success = result.exitCode === 0 && !result.hasStderrErrors;
        }
    } catch (error) {
        originalError = error;
    }

    try {
        if (createdConfig) {
            const entry = readRegistry().find((candidate) =>
                process.platform === 'win32'
                    ? candidate.id.toLowerCase() === projectId.toLowerCase()
                    : candidate.id === projectId,
            );
            if (entry) {
                const registered = new ProjEnvProject();
                registered.initFromRegister(entry);
                if (!samePath(registered.getDir(), projectPath) || entry.notRunnable) {
                    throw new Error(
                        `Registration '${entry.id}' changed; refusing to unregister it.`,
                    );
                }
                registered.setVersion(options.version);
                const exitCode = await registered.unregisterProj();
                if (
                    exitCode !== 0 ||
                    readRegistry().some((candidate) => candidate.id === entry.id)
                ) {
                    throw new Error(
                        `Could not unregister temporary project '${entry.id}' (exit ${exitCode}).`,
                    );
                }
            }
            if (fs.readFileSync(configFile, 'utf8').replace(/\r\n/g, '\n') !== config) {
                throw new Error(`Temporary config was changed; refusing to delete ${configFile}.`);
            }
            fs.unlinkSync(configFile);
        }
        if (createdDirectory) {
            try {
                fs.rmdirSync(configDir);
            } catch (error) {
                if (!(error instanceof Error && 'code' in error && error.code === 'ENOTEMPTY'))
                    throw error;
            }
        }
    } catch (cleanupError) {
        if (originalError) {
            throw new Error(
                `Syntax check failed: ${String(originalError)}; cleanup failed: ${String(cleanupError)}`,
            );
        }
        throw cleanupError;
    } finally {
        stopWatchingProjectRegistries();
    }
    if (originalError) throw originalError;
    if (!result) throw new Error('Syntax check did not produce a result.');
    return result;
}
