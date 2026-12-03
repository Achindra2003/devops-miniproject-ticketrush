// TicketRush continuous deployment (Jenkins, configured as code in jenkins/casc/jenkins.yaml).
// Every push to main: test → build → security scan → push → Helm deploy → smoke test.
// A release that fails to become ready, or fails the smoke test, is rolled back automatically.
pipeline {
  agent any
  options {
    timestamps()
    disableConcurrentBuilds()          // never two deploys at once
    timeout(time: 30, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20'))
  }
  environment {
    REGISTRY  = 'localhost:5002'
    IMAGE     = "${REGISTRY}/ticketrush"
    // Immutable tag: commit + build number, so a rebuild never overwrites what a rollback points to.
    TAG       = "${env.GIT_COMMIT.take(12)}-b${env.BUILD_NUMBER}"
    NAMESPACE = 'ticketrush'
    TEST_DB   = "ticketrush-ci-pg-${env.BUILD_NUMBER}"
    GRAFANA   = 'http://ticketrush-control-plane:30300'
  }

  stages {
    stage('Test') {
      steps {
        sh 'npm ci --no-audit --no-fund'
        // Unit tests + the booking rules against a real, throwaway PostgreSQL (incl. 50 buyers racing for one seat).
        sh '''
          docker run -d --rm --name "$TEST_DB" --network kind -e POSTGRES_PASSWORD=ci -e POSTGRES_DB=ticketrush postgres:17-alpine
          for i in $(seq 1 30); do docker exec "$TEST_DB" pg_isready -U postgres -q && break; sleep 1; done
          PGHOST="$TEST_DB" PGUSER=postgres PGPASSWORD=ci PGDATABASE=ticketrush npm test
        '''
      }
    }

    stage('Build image') {
      steps {
        sh 'docker build -t "$IMAGE:$TAG" --build-arg GIT_SHA="$GIT_COMMIT" --build-arg BUILD_NUMBER="$BUILD_NUMBER" --build-arg BUILT_BY=jenkins .'
      }
    }

    stage('Security scan') {
      steps {
        // Trivy: fail the build on any CRITICAL vulnerability that has a fix available.
        sh '''
          docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v ticketrush-trivy-cache:/root/.cache \
            aquasec/trivy:0.58.1 image --scanners vuln --severity CRITICAL --ignore-unfixed --exit-code 1 --no-progress "$IMAGE:$TAG"
        '''
      }
    }

    stage('Push') {
      steps { sh 'docker push "$IMAGE:$TAG"' }
    }

    stage('Deploy (Helm)') {
      steps {
        // Rolling update with zero downtime. If the new Pods never become ready within 5 minutes,
        // Helm rolls the release back by itself (--rollback-on-failure).
        sh 'helm upgrade --install ticketrush charts/ticketrush -n "$NAMESPACE" --create-namespace --set image.tag="$TAG" --rollback-on-failure --wait --timeout 5m'
      }
    }

    stage('Smoke test') {
      steps {
        script {
          // helm test runs a real booking path (events → seats → hold) inside the cluster against the new version.
          if (sh(script: 'helm test ticketrush -n "$NAMESPACE" --logs --timeout 2m', returnStatus: true) != 0) {
            sh 'helm rollback ticketrush -n "$NAMESPACE" --wait --timeout 5m'
            annotate("Rolled back ${env.TAG}: smoke test failed", 'rollback')
            error('Smoke test failed: production was rolled back to the previous release.')
          }
        }
      }
    }
  }

  post {
    success {
      sh 'helm history ticketrush -n "$NAMESPACE" --max 5'
      annotate("Deployed ${env.TAG} (Jenkins #${env.BUILD_NUMBER})", 'success')
    }
    always {
      sh 'docker rm -f "$TEST_DB" >/dev/null 2>&1 || true'
    }
  }
}

// A marker on the Grafana dashboard at the moment of each deploy or rollback.
def annotate(String text, String result) {
  withEnv(["ANNOTATION_TEXT=${text}", "ANNOTATION_RESULT=${result}"]) {
    sh '''
      set +x   # keep the Grafana password out of the build log
      body=$(printf '{"tags":["deploy","%s"],"text":"%s"}' "$ANNOTATION_RESULT" "$ANNOTATION_TEXT")
      curl -fsS -u "admin:$GRAFANA_ADMIN_PASSWORD" -H 'Content-Type: application/json' -d "$body" "$GRAFANA/api/annotations" >/dev/null \
        && echo "Grafana annotation: $ANNOTATION_TEXT" || echo "Grafana annotation failed (deploy result unaffected)"
    '''
  }
}
