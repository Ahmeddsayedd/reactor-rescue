import { randomUUID } from 'node:crypto';
import { processEnv, runProcess } from './eval-process.mjs';

const operationTimeout = 30_000;

export class EvalError extends Error {
  constructor(message, classification = 'infrastructure_error') {
    super(message);
    this.classification = classification;
  }
}

export function requireSuccess(result, phase) {
  if (result.timedOut) throw new EvalError(`${phase} timed out`, 'timeout');
  if (result.cancelled) throw new EvalError(`${phase} interrupted`);
  if (result.code !== 0 || result.error) {
    throw new EvalError(`${phase}: ${result.error ?? (result.stderr.trim() || `exit ${result.code}`)}`);
  }
  return result.stdout;
}

export function containerRuntime(config, configDir, signal, run = runProcess) {
  const prefix = `reactor-eval-${randomUUID()}`;
  const workspace = `${prefix}-work`;
  const baseline = `${prefix}-base`;
  const volumes = [];
  const containers = new Set();
  let sequence = 0;
  let image = config.image;

  function docker(args, { input, timeout = operationTimeout, cleanup } = {}) {
    return run('docker', ['--config', configDir, ...args], {
      input, timeout, env: processEnv(), signal: cleanup ? undefined : signal,
    });
  }

  async function remove(args, missing) {
    // Retry once if the daemon briefly loses its connection to the CLI.
    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = await docker(args, { timeout: 10_000, cleanup: true });
      if (!result.timedOut && !result.error && (result.code === 0 || missing.test(result.stderr))) return;
      if (attempt === 2) requireSuccess(result, `cleanup ${args.at(-1)}`);
    }
  }

  async function removeContainer(name) {
    await remove(['rm', '-f', '-v', name], /no such container/i);
    containers.delete(name);
  }

  async function execute(command, args, { input, timeout, network = 'none', mounts = [] } = {}) {
    const name = `${prefix}-${++sequence}`;
    containers.add(name);
    let result;
    try {
      const create = await docker([
        'create', '--name', name, '--label', 'reactor-rescue.eval=true', '--pull', 'never',
        '--init', '--network', network, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--log-driver', 'none',
        '--pids-limit', '256', '--memory', '2g', '--cpus', '2',
        ...(input === undefined ? [] : ['--interactive']),
        ...mounts.flatMap(([volume, target, readOnly]) => [
          '--mount', `type=volume,source=${volume},target=${target},volume-nocopy${readOnly ? ',readonly' : ''}`,
        ]),
        '--workdir', '/workspace', '--entrypoint', command, image, ...args,
      ]);
      requireSuccess(create, 'create container');
      result = await docker(['start', '--attach', ...(input === undefined ? [] : ['--interactive']), name], {
        input, timeout,
      });
      if (result.timedOut || result.cancelled) return Object.assign(result, { code: null });
      if (result.error) return result;
      try {
        const inspected = await docker(['inspect', '--format', '{{json .State}}', name]);
        const state = JSON.parse(requireSuccess(inspected, 'inspect container'));
        if (state.Status !== 'exited' || state.Error || state.OOMKilled || state.ExitCode !== result.code) {
          return Object.assign(result, {
            code: state.Status === 'exited' ? state.ExitCode : null,
            error: state.OOMKilled ? 'Container exceeded its memory limit' :
              `Container did not finish normally (${state.Status}): ${state.Error || result.stderr}`,
          });
        }
      } catch (error) {
        return Object.assign(result, { code: null, timedOut: error.classification === 'timeout', error: error.message });
      }
      return result;
    } finally {
      try {
        await removeContainer(name);
      } catch (error) {
        // Keep the stage streams even when the daemon fails to remove the container.
        // The attempt stops executing stages and cleanup retries the removal.
        if (result) Object.assign(result, { error: error.message, cleanupFailed: true });
      }
    }
  }

  const workingMount = [workspace, '/workspace'];

  return {
    async resolveImage() {
      const result = await docker(['image', 'inspect', '--format', '{{.Id}}', config.image]);
      const id = requireSuccess(result, 'inspect evaluation image').trim();
      if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new EvalError('Invalid Docker image ID');
      image = id;
      return id;
    },
    async prepare(archiveFd, secondArchiveFd) {
      for (const [volume, input] of [[baseline, archiveFd], [workspace, secondArchiveFd]]) {
        volumes.push(volume);
        requireSuccess(await docker(['volume', 'create', '--label', 'reactor-rescue.eval=true', volume]), 'create volume');
        requireSuccess(await execute('tar', ['--no-same-owner', '-xf', '-'], {
          input, mounts: [[volume, '/workspace']],
        }), 'extract baseline');
      }
      requireSuccess(await execute('sh', ['-ec', [
        'git init -q',
        'git add -f -A',
        'git -c user.name=Evaluation -c user.email=eval@localhost commit -q --allow-empty -m Baseline',
      ].join('\n')], { mounts: [workingMount] }), 'initialize local Git repository');
    },
    version() {
      return execute(config.command, config.versionArgs);
    },
    async agent(prompt) {
      let network = 'none';
      if (config.agentNetwork !== 'none') {
        const info = await docker(['network', 'inspect', config.agentNetwork]);
        const [bridge] = JSON.parse(requireSuccess(info, 'inspect agent network'));
        const gateway = 'com.docker.network.bridge.gateway_mode_';
        if (!bridge?.Internal || bridge.Driver !== 'bridge' || !/^[a-f0-9]{64}$/.test(bridge.Id) ||
            bridge.Options?.[gateway + 'ipv4'] !== 'isolated' ||
            (bridge.EnableIPv6 && bridge.Options?.[gateway + 'ipv6'] !== 'isolated')) {
          throw new EvalError('The agent network must be an internal Docker bridge with isolated gateways');
        }
        network = bridge.Id;
      }
      return execute(config.command, config.args, {
        input: prompt, timeout: config.agentTimeoutMs, network, mounts: [workingMount],
      });
    },
    patch() {
      // The evidence process uses its own Git index and config. The workspace's
      // Git metadata can be changed by the agent and is never used here.
      return execute('sh', ['-ec', [
        'git init -q --bare /tmp/evidence',
        'snapshot() { tree=$1; shift; git -C "$tree" --git-dir=/tmp/evidence --work-tree="$tree" "$@"; }',
        'snapshot /baseline add -f -A',
        'before=$(snapshot /baseline write-tree)',
        'snapshot /workspace add -A',
        'after=$(snapshot /workspace write-tree)',
        'git --git-dir=/tmp/evidence diff --no-ext-diff --no-textconv --no-color "$before" "$after"',
      ].join('\n')], {
        mounts: [[baseline, '/baseline', true], [workspace, '/workspace', true]],
      });
    },
    check(checker) {
      return execute('sh', ['-ec', 'cat >/tmp/check.mjs; exec node /tmp/check.mjs /workspace /baseline'], {
        input: checker, timeout: config.checkerTimeoutMs, mounts: [workingMount, [baseline, '/baseline', true]],
      });
    },
    async cleanup() {
      const errors = [];
      for (const name of containers) {
        try {
          await removeContainer(name);
        } catch (error) {
          errors.push(error.message);
        }
      }
      for (const volume of volumes) {
        try {
          await remove(['volume', 'rm', volume], /no such volume/i);
        } catch (error) {
          errors.push(error.message);
        }
      }
      if (errors.length) throw new EvalError(errors.join('\n'));
    },
  };
}
