{{/*
Chart name and version.
*/}}
{{- define "nexus.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Common labels applied to every object.
*/}}
{{- define "nexus.labels" -}}
helm.sh/chart: {{ include "nexus.chart" . }}
app.kubernetes.io/part-of: nexus-platform
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/*
Selector labels. Takes a dict with "root" (the root context) and "name" (component name).
*/}}
{{- define "nexus.selectorLabels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end -}}

{{/*
Resolve a container image, optionally prefixed by global.imageRegistry.
Takes a dict with "root" and "image".
*/}}
{{- define "nexus.image" -}}
{{- $registry := .root.Values.global.imageRegistry | default "" -}}
{{- if $registry -}}
{{- printf "%s/%s:%s" (trimSuffix "/" $registry) .image.repository (.image.tag | toString) -}}
{{- else -}}
{{- printf "%s:%s" .image.repository (.image.tag | toString) -}}
{{- end -}}
{{- end -}}

{{/*
Name of the Secret that holds POSTGRES_PASSWORD and REDIS_PASSWORD.
*/}}
{{- define "nexus.credentialsSecretName" -}}
{{- if .Values.credentials.existingSecret -}}
{{- .Values.credentials.existingSecret -}}
{{- else -}}
nexus-data-credentials
{{- end -}}
{{- end -}}

{{/*
Image pull secrets block.
*/}}
{{- define "nexus.imagePullSecrets" -}}
{{- with .Values.global.imagePullSecrets }}
imagePullSecrets:
{{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
Workload selector labels for a named component.
*/}}
{{- define "nexus.podSelector" -}}
{{- printf "app.kubernetes.io/name: %s\napp.kubernetes.io/instance: %s" .name .root.Release.Name -}}
{{- end -}}
