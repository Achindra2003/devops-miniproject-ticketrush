// Pin every kubectl/helm call to the TicketRush cluster, whatever the current kubectl context is:
// another kind cluster on the same machine switches the context silently (a Lab 7 lesson).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CLUSTER = 'ticketrush';

export function pinKubeconfig() {
  const file = path.join(os.tmpdir(), `${CLUSTER}-kubeconfig`);
  fs.writeFileSync(file, execSync(`kind get kubeconfig --name ${CLUSTER}`, { encoding: 'utf8' }));
  process.env.KUBECONFIG = file;
}
