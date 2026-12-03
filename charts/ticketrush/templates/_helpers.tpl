{{- define "ticketrush.labels" -}}
app.kubernetes.io/name: ticketrush
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{- define "ticketrush.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag }}
{{- end }}

{{/* Environment shared by the API, the migration Job, the CronJob and the smoke test. */}}
{{- define "ticketrush.env" -}}
envFrom:
  - configMapRef: { name: {{ .Release.Name }}-config }
env:
  - name: PGPASSWORD
    valueFrom: { secretKeyRef: { name: {{ .Release.Name }}-db, key: password } }
{{- end }}

{{- define "ticketrush.securityContext" -}}
runAsNonRoot: true
runAsUser: 1000
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end }}
