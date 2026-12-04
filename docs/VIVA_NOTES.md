# TicketRush — Viva Notes

## 1. Thirty-second pitch
TicketRush is an event ticket booking app. Ticket sales have flash-sale traffic spikes, can't afford downtime or bad releases, and must never sell a seat twice. So the project builds DevOps around those needs:
- **GitHub Actions** checks every change;
- **Jenkins** deploys every good change to **Kubernetes** with **Helm**, with a rolling update, a smoke test and automatic rollback;
- **Prometheus, Grafana and Alertmanager** show how sales and the system are doing, and alert when bookings fail.

## 2. Live demo (about 5 minutes)

Have these open:
- the app at http://localhost:8281;
- Grafana at http://localhost:3300 (dashboard "TicketRush");
- Jenkins at http://localhost:8280 (job `ticketrush`);
- Alertmanager at http://localhost:9294.

| # | Do | Show / say |
| :--- | :--- | :--- |
| 1 | Book a seat in the app; open "My bookings" | the user's view; the footer shows the exact build that is running |
| 2 | `npm run flash-sale -- --users 60 --seconds 180` | Grafana: bookings/min jump, CPU rises, **API Pods go 2 → more** (HPA). At the end: **double sales 0** |
| 3 | During the sale: change the banner in `charts/ticketrush/values.yaml`, commit, push | Jenkins picks it up within 2 min: test → build → scan → push → deploy → smoke test. Grafana shows the deploy marker; the sale script shows no failures; the new banner appears |
| 4 | Push a commit that breaks booking (e.g. make `/api/holds` throw) | Jenkins: the smoke test fails → `helm rollback`. `helm history ticketrush -n ticketrush` shows the rollback; the site keeps working |
| 5 | `kubectl -n ticketrush scale statefulset ticketrush-postgres --replicas=0`, and keep trying to book in the app | ~2 min later, `TicketRushDatabaseDown` is active in Alertmanager; the dashboard shows Database DOWN. Tick "Inhibited" in Alertmanager: `TicketRushBookingErrors` is there as suppressed (it needs 2 min of failed holds first). Scale back to 1: DatabaseDown resolves within a minute, the symptom alerts a few minutes later (real run: 21:24 → 21:44) |

Useful commands:

```powershell
kubectl -n ticketrush get pods,svc,hpa,cronjob,pvc
helm history ticketrush -n ticketrush
helm test ticketrush -n ticketrush --logs
kubectl -n ticketrush logs job/<release-holds job>     # what the CronJob did
kubectl top pods -n ticketrush                          # CPU the HPA sees
```

## 3. Likely questions

**General**
1. *What does "end-to-end" mean here?* One `git push` goes through tests, image build, security scan, deployment to Kubernetes and a live smoke test. The running system is then watched by monitoring that alerts on failure. Nothing in between is manual.
2. *Why this app?* Its real needs (spikes, zero downtime, safe releases, no double booking, noticing failures) each map to a DevOps tool. The tools aren't there for their own sake.

**CI/CD**
3. *Why both GitHub Actions and Jenkins?* Actions runs CI on GitHub for every push and pull request. Jenkins runs CD locally, because the Kubernetes cluster is on this laptop and GitHub can't reach it.
4. *How does Jenkins know about a new commit?* It polls GitHub every 2 minutes (`pollSCM`). A webhook can't reach `localhost`.
5. *Why tag images `<commit>-b<build>` and not `latest`?* Tags never change. You always know what runs, and a rollback target can't be overwritten by a later build.
6. *What does Trivy do?* It scans the image for known vulnerabilities. A critical one that has a fix available fails the build.
7. *What is Jenkins Configuration as Code?* The Jenkins setup (users, security, the pipeline job) lives in `jenkins/casc/jenkins.yaml` and is rebuilt on every start. It's reproducible and reviewable, and nothing is set by clicking.
8. *What happens if a bad version is deployed?* There are two nets. If the Pods never become ready, Helm's `--rollback-on-failure` reverts. If they start but booking is broken, `helm test` fails and Jenkins runs `helm rollback`. Either way the old Pods kept serving during the rolling update.

**Kubernetes and Helm**
9. *Why Helm instead of plain YAML?* It gives one package with settings (`values.yaml`), release history, `helm rollback`, hooks for the migration, and `helm test` for the smoke test.
10. *How is there zero downtime during a deploy?* The rolling update uses `maxSurge: 1, maxUnavailable: 0`. A new Pod must pass its readiness probe before an old one is removed. `preStop` and graceful shutdown finish in-flight requests.
11. *Readiness vs liveness?* Readiness asks "should I get traffic?". Liveness asks "am I stuck, should I be restarted?".
12. *Why doesn't readiness check the database?* A DB outage would make all Pods unready at once. Users would get "connection refused" instead of a clear error, and our error metrics would go blind. Instead a specific `TicketRushDatabaseDown` alert fires.
13. *How does the HPA work?* metrics-server reports Pod CPU. The HPA keeps average CPU near 60 % of the request by changing the replica count between 2 and 6. It scales up fast and down slowly.
14. *What is the PodDisruptionBudget for?* During voluntary disruptions like node maintenance, at least 1 API Pod always stays up.
15. *Why a StatefulSet for Postgres?* It gives a stable identity plus a PersistentVolumeClaim, so the data survives Pod restarts.
16. *ConfigMap vs Secret?* Non-secret settings go in the ConfigMap; the DB password goes in the Secret. Helm generates the password once and keeps it via `lookup`, so it never appears in git or values.
17. *Why is the migration a Helm hook?* `pre-upgrade` updates the schema before new code rolls out. `post-install` runs on the first install, once Postgres exists. If it fails, the release fails.
18. *What does the CronJob do, and what if it fails?* Every minute it releases expired holds. `concurrencyPolicy: Forbid` prevents overlap. If it stops succeeding, `TicketRushHoldReleaseFailing` fires. Even then, expired seats already count as available in the booking query, so a broken CronJob never blocks a sale.

**Correctness**
19. *How do you prevent double booking?* One conditional `UPDATE … WHERE seat is available` inside a transaction. The DB serialises updates to a row, so only one buyer changes it. The test fires 50 parallel holds at one seat and expects exactly 1 success and 49 × 409.

**Monitoring**
20. *What does Prometheus collect?* RED metrics (Rate, Errors, Duration) from `/metrics`, business metrics (bookings, holds, seats left), and Kubernetes state from kube-state-metrics.
21. *Why p95 and not the average?* The average hides the slow tail. p95 says what 1 in 20 users experiences.
22. *Why the `for:` in alert rules?* It avoids alerting on a 10-second blip: the condition must hold for 1–5 minutes.
23. *What is inhibition?* While a root-cause alert (DB down) fires, its symptoms (booking errors) are suppressed. One problem, one alert.
24. *How does the dashboard get into Grafana?* It is a ConfigMap labelled `grafana_dashboard: "1"`, inside the Helm chart. Grafana's sidecar loads it, so it's versioned with the app.
25. *How would this go to production for real?* A managed cluster (EKS/GKE/AKS), a managed database with backups, an Ingress with TLS, alerts to Slack/PagerDuty, Prometheus with long-term storage, and Jenkins agents instead of building on the controller.

**What the real runs showed (be ready to talk about these)**
26. *What went wrong while building it?* Trivy failed the first CI run on 2 CRITICAL CVEs inside npm in the base image, so the runtime image dropped npm. Starting this project's Jenkins recreated Lab 7's container (same Compose project name); fixed with `name: ticketrush`. The dashboard's "Alerts firing" panel showed 0 during the outage, because `max()`/`sum()` in the rules drop the `namespace` label; it now counts by `service="ticketrush"`.
27. *Why did BookingErrors not fire on the first outage try?* The simulated buyers failed already at `GET /api/events` and never reached the hold endpoint, which is all that alert watches. With buyers retrying holds, it went pending and arrived suppressed.
28. *Why did the symptom alerts show up after the DB came back?* Inhibition only lasts while the cause fires. BookingErrors and SlowBookings use 2- and 5-minute windows that still contained the outage, so they showed for a few minutes. A short silence after a root-cause incident would hide this.
29. *Weakness of your rollback?* `helm test` runs after the rollout, so the broken build #3 was live for about 26 s. A canary release would limit that to a slice of traffic.

