// Reports the result of a CI run to the AIDevOps monitoring server.
//
// A failed pipeline is sent as CRITICAL (the push cannot be deployed), with
// the commit, branch, author, the failed step and the end of its output,
// so the problem is traced back to the exact push that caused it.
// A passing pipeline is sent as INFO, giving a record of every deployable push.
//
// Never fails the job itself: if AIDevOps is unreachable it only warns.
const fs = require('fs');
const path = require('path');

const url = (process.env.AIDEVOPS_URL || '').replace(/\/+$/, '');
const apiKey = process.env.AIDEVOPS_API_KEY;
const logDir = process.env.CI_LOG_DIR || 'ci-logs';

// Step id → readable name and how serious its failure is.
const STEPS = {
  install: { name: 'Install dependencies', severity: 'CRITICAL' },
  server_tests: { name: 'Server tests', severity: 'CRITICAL' },
  client_lint: { name: 'Client lint', severity: 'ERROR' },
  client_tests: { name: 'Client tests', severity: 'CRITICAL' },
  client_build: { name: 'Client build', severity: 'CRITICAL' },
  docker_build: { name: 'Docker build', severity: 'CRITICAL' },
  secret_scan: { name: 'Security: secret scan', severity: 'CRITICAL' },
  dependency_audit: { name: 'Security: vulnerable dependencies', severity: 'CRITICAL' },
};

// Removes terminal colour codes (e.g. "\x1b[31m") that tools add to their output.
function stripColours(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function readLog(file) {
  try {
    return stripColours(fs.readFileSync(file, 'utf8')).trimEnd();
  } catch {
    return '';
  }
}

function tail(text, lines = 80) {
  return text.split('\n').slice(-lines).join('\n');
}

// The most useful single line of a failed step's output, most specific first:
// a failed test title, a found secret, a vulnerability, then any error line.
function firstErrorLine(output) {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  const patterns = [/^● .+ › /, /^SECRET FOUND/, /(critical|high) severity/i, /^Tests:.*failed/, /error/i];
  for (const pattern of patterns) {
    const line = lines.find((l) => pattern.test(l));
    if (line) return line.replace(/^● /, 'test failed: ').slice(0, 300);
  }
  return '';
}

async function main() {
  if (!url || !apiKey) {
    console.log('AIDEVOPS_URL or AIDEVOPS_API_KEY not set; skipping report.');
    return;
  }

  const steps = JSON.parse(process.env.STEPS_JSON || '{}');
  const failed = Object.entries(steps)
    .filter(([, s]) => s.outcome === 'failure')
    .map(([id]) => ({ id, ...(STEPS[id] || { name: id, severity: 'CRITICAL' }) }));

  const env = process.env;
  const sha = env.COMMIT_SHA || env.GITHUB_SHA || '';
  const short = sha.slice(0, 7);
  const branch = env.BRANCH || env.GITHUB_REF_NAME || '';
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  const attributes = {
    'ci.pipeline': env.GITHUB_WORKFLOW || 'CI',
    'ci.run.id': env.GITHUB_RUN_ID || '',
    'ci.run.url': runUrl,
    'vcs.repository': env.GITHUB_REPOSITORY || '',
    'vcs.branch': branch,
    'vcs.commit.sha': sha,
    'vcs.commit.author': env.GITHUB_ACTOR || '',
    'vcs.commit.message': (env.COMMIT_MESSAGE || '').split('\n')[0].slice(0, 200),
    'ci.trigger': env.GITHUB_EVENT_NAME || '',
  };
  if (env.PR_NUMBER) attributes['vcs.pull_request'] = env.PR_NUMBER;

  const logs = failed.length
    ? failed.map((step) => {
        const full = readLog(path.join(logDir, `${step.id}.log`));
        const detail = firstErrorLine(full);
        const output = tail(full);
        return {
          service_name: 'freelanceflow-ci',
          severity: step.severity,
          message: `Pipeline failed at "${step.name}" for commit ${short} on ${branch}${detail ? `: ${detail}` : ''}`,
          stack_trace: output,
          attributes: { ...attributes, 'ci.failed_step': step.name },
        };
      })
    : [
        {
          service_name: 'freelanceflow-ci',
          severity: 'INFO',
          message: `Pipeline passed for commit ${short} on ${branch}; ready to deploy`,
          attributes,
        },
      ];

  try {
    const res = await fetch(`${url}/api/v1/telemetry/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify(logs),
      signal: AbortSignal.timeout(5000),
    });
    console.log(`Reported ${logs.length} result(s) to AIDevOps: HTTP ${res.status}`);
  } catch (err) {
    console.warn(`::warning::Could not report to AIDevOps: ${err.message}`);
  }
}

main();
