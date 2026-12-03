// Start the local Jenkins controller (Docker) and wait until it answers. Safe to re-run.
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { CLUSTER } from './kube.js';

const ENV_FILE = 'jenkins/.env';
if (!fs.existsSync(ENV_FILE)) {
  const grafana = fs.readFileSync('.env', 'utf8').match(/^GRAFANA_ADMIN_PASSWORD=(.*)$/m)[1].trim();
  fs.writeFileSync(ENV_FILE, `JENKINS_ADMIN_PASSWORD=${crypto.randomBytes(18).toString('base64url')}\nGRAFANA_ADMIN_PASSWORD=${grafana}\n`);
  console.log(`generated ${ENV_FILE} (git-ignored)`);
}
// Jenkins runs on the kind Docker network, so it reaches the API server by container name.
fs.mkdirSync('jenkins/.secrets', { recursive: true });
fs.writeFileSync('jenkins/.secrets/kubeconfig', execSync(`kind get kubeconfig --internal --name ${CLUSTER}`, { encoding: 'utf8' }));
execSync('docker compose -f jenkins/docker-compose.yml up -d --build', { stdio: 'inherit' });

const deadline = Date.now() + 240_000;
while (Date.now() < deadline) {
  try {
    if ((await fetch('http://localhost:8280/login')).ok) {
      console.log('Jenkins is up: http://localhost:8280  (user admin, password in jenkins/.env)');
      process.exit(0);
    }
  } catch { /* still starting */ }
  await new Promise((r) => setTimeout(r, 3000));
}
console.error('Jenkins did not answer within 4 minutes: docker logs ticketrush-jenkins');
process.exit(1);
