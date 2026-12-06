import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { stripVTControlCharacters } from 'node:util';

const outputLimit = 1024 * 1024;
const systemKeys = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']);

export function processEnv() {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => systemKeys.has(key.toUpperCase())));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  return env;
}

export function redact(value) {
  let clean = stripVTControlCharacters(String(value));
  const secrets = Object.entries(process.env)
    .filter(([key, secret]) => secret?.length >= 4 &&
      /token|secret|password|credential|private|(?:^|_)key(?:_|$)/i.test(key))
    .map(([, secret]) => secret)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) clean = clean.replaceAll(secret, '[REDACTED]');
  for (const directory of [process.env.USERPROFILE, process.env.HOME, process.env.TEMP, process.env.TMP]) {
    if (directory?.length >= 4) clean = clean.replaceAll(directory, '[LOCAL PATH]');
  }
  return clean
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g, '[REDACTED PRIVATE KEY]')
    .replace(/\b(?:gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|sk-[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, '[REDACTED]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/(\b(?:Bearer|Basic)\s+)[\w./+=-]+/gi, '$1[REDACTED]')
    .replace(/((?:token|password|secret|api[_-]?key)\s*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"',;]+)/gi,
      '$1[REDACTED]');
}

function capture(stream) {
  const chunks = [];
  let size = 0;
  let truncated = false;
  stream.on('data', (chunk) => {
    const remaining = outputLimit - size;
    if (chunk.length > remaining) truncated = true;
    if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
    size += Math.min(chunk.length, remaining);
  });
  return () => {
    const value = Buffer.concat(chunks).toString('utf8');
    return truncated ? value.slice(0, value.lastIndexOf('\n') + 1) + '\n[output truncated]\n' : value;
  };
}

export function runProcess(command, args, { cwd, env = processEnv(), input, output, timeout, signal } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd, env, windowsHide: true,
      stdio: [typeof input === 'number' ? input : 'pipe', output ?? 'pipe', 'pipe'],
    });
    const stdout = child.stdout ? capture(child.stdout) : () => '';
    const stderr = capture(child.stderr);
    let error;
    let timedOut = false;
    let hardStop;
    function stop() {
      if (hardStop) return;
      child.kill('SIGKILL');
      hardStop = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr.destroy();
        finish(null);
      }, 1000);
    }
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout);
    function finish(code) {
      clearTimeout(timer);
      clearTimeout(hardStop);
      signal?.removeEventListener('abort', stop);
      resolve({ code, stdout: stdout(), stderr: stderr(), timedOut, cancelled: signal?.aborted ?? false, error });
    }
    child.on('error', (failure) => { error = failure.message; });
    child.on('close', finish);
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
}
