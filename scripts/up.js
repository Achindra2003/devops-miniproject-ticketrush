// One command from nothing to a running, monitored TicketRush. Safe to re-run.
//   1. local image registry (localhost:5002) + kind cluster "ticketrush" (3 nodes) wired to it
//   2. metrics-server (CPU numbers for the HPA)
//   3. kube-prometheus-stack 94.4.0: Prometheus, Alertmanager, Grafana
//   4. first build of the app image, pushed to the registry
//   5. helm upgrade --install ticketrush (app + Postgres + CronJob + its monitoring)
// After this, deploys are done by the Jenkins pipeline.
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { CLUSTER, pinKubeconfig } from './kube.js';

const REGISTRY = 'ticketrush-registry';
const KPS = 'oci://ghcr.io/prometheus-community/charts/kube-prometheus-stack';
const KPS_VERSION = '94.4.0';
const METRICS_SERVER = 'https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.7.2/components.yaml';

const sh = (cmd, opts = {}) => execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const tryRun = (cmd) => { try { return sh(cmd); } catch { return null; } };
const step = (msg) => console.log(`\n==> ${msg}`);

// ---------- 1. registry + cluster ----------
step('registry localhost:5002');
if (tryRun(`docker inspect -f "{{.State.Running}}" ${REGISTRY}`) !== 'true') {
  if (tryRun(`docker inspect ${REGISTRY}`)) run(`docker start ${REGISTRY}`);
  else run(`docker run -d --restart=always -p 127.0.0.1:5002:5000 --name ${REGISTRY} registry:2`);
} else console.log('already running');

step(`kind cluster "${CLUSTER}"`);
if (!sh('kind get clusters').split(/\r?\n/).includes(CLUSTER)) run('kind create cluster --config k8s/kind-cluster.yaml');
else console.log('already exists');
// Nodes resolve localhost:5002 to the registry container on the kind network.
for (const node of sh(`kind get nodes --name ${CLUSTER}`).split(/\r?\n/).filter(Boolean)) {
  sh(`docker exec ${node} mkdir -p /etc/containerd/certs.d/localhost:5002`);
  execSync(`docker exec -i ${node} cp /dev/stdin /etc/containerd/certs.d/localhost:5002/hosts.toml`,
    { input: `[host."http://${REGISTRY}:5000"]\n` });
}
tryRun(`docker network connect kind ${REGISTRY}`);
pinKubeconfig();

// ---------- 2. metrics-server ----------
step('metrics-server (for the HPA)');
run(`kubectl apply -f ${METRICS_SERVER}`);
if (!sh('kubectl -n kube-system get deploy metrics-server -o jsonpath={.spec.template.spec.containers[0].args}').includes('--kubelet-insecure-tls')) {
  // kind's kubelets use self-signed certificates
  sh(`kubectl -n kube-system patch deployment metrics-server --type=json -p "[{\\"op\\":\\"add\\",\\"path\\":\\"/spec/template/spec/containers/0/args/-\\",\\"value\\":\\"--kubelet-insecure-tls\\"}]"`);
}

// ---------- 3. monitoring stack ----------
if (!fs.existsSync('.env')) {
  fs.writeFileSync('.env', `GRAFANA_ADMIN_PASSWORD=${crypto.randomBytes(12).toString('base64url')}\n`);
  console.log('generated .env (Grafana admin password; git-ignored)');
}
const grafanaPassword = fs.readFileSync('.env', 'utf8').match(/^GRAFANA_ADMIN_PASSWORD=(.*)$/m)[1].trim();
step(`kube-prometheus-stack ${KPS_VERSION} (first install pulls ~10 images: a few minutes)`);
sh('kubectl apply -f -', { input: sh('kubectl create namespace monitoring --dry-run=client -o yaml') });
sh('kubectl apply -f -', { input: sh(`kubectl -n monitoring create secret generic grafana-admin --from-literal=admin-user=admin --from-literal=admin-password=${grafanaPassword} --dry-run=client -o yaml`) });
run(`helm upgrade --install kps ${KPS} --version ${KPS_VERSION} -n monitoring -f monitoring/values.yaml --wait --timeout 15m`);

// ---------- 4 + 5. first build and install (Jenkins does every later deploy) ----------
const sha = tryRun('git rev-parse HEAD') || 'unknown';
const tag = `${sha.slice(0, 12)}-local`;
step(`build + push localhost:5002/ticketrush:${tag}`);
run(`docker build -q -t localhost:5002/ticketrush:${tag} --build-arg GIT_SHA=${sha} --build-arg BUILT_BY=local .`);
run(`docker push -q localhost:5002/ticketrush:${tag}`);
step('helm upgrade --install ticketrush');
run(`helm upgrade --install ticketrush charts/ticketrush -n ticketrush --create-namespace --set image.tag=${tag} --wait --timeout 5m`);

console.log(`
TicketRush is up:
  app            http://localhost:8281
  Grafana        http://localhost:3300   (admin / password in .env; anonymous viewers are read-only)
  Prometheus     http://localhost:9290
  Alertmanager   http://localhost:9294`);
