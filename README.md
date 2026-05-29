# TaskFlow — TP Cloud & DevOps

Architecture multi-services pour apprendre Kubernetes, l'observabilité, Helm et le CI/CD.

## Documentation du TP

| Fichier | Contenu |
|---|---|
| [REPORT.md](REPORT.md) | Partie 1 — traces, logs, Loki, Tempo |
| [REPORT_PARTIE_4A.md](REPORT_PARTIE_4A.md) | Helm, chart Taskflow, staging/production |
| [REPORT_PARTIE_4B.md](REPORT_PARTIE_4B.md) | Monitoring, k6, HPA, haute disponibilité |

## Services

| Service | Port | Rôle |
|---|---|---|
| api-gateway | 3000 | Point d'entrée unique, auth JWT |
| user-service | 3001 | Gestion des utilisateurs |
| task-service | 3002 | CRUD des tâches |
| notification-service | 3003 | Événements via Redis Pub/Sub |
| frontend | 5173 | Interface React |

## Infrastructure

| Outil | Port | Rôle |
|---|---|---|
| PostgreSQL | 5432 | Base de données principale |
| Redis | 6379 | Bus de messages (pub/sub) |

## Prérequis

- Node.js 20+, npm 10+
- Docker Desktop (Docker Compose)
- Git
- **Kubernetes local** : [kind](https://kind.sigs.k8s.io/) ou autre cluster
- [kubectl](https://kubernetes.io/docs/tasks/tools/)
- [Helm](https://helm.sh/docs/intro/install/) 3.x
- [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) (tests de charge)
- Bash pour `npm run install:all` (Git Bash ou WSL sur Windows)

## Démarrage rapide (Docker Compose)

```bash
npm run install:all
docker compose up --build
```

Dans un second terminal (observabilité locale) :

```bash
docker compose -f docker-compose.infra.yml up -d
```

Accès :

| Service | URL |
|---|---|
| Frontend | http://localhost:5173 |
| API Gateway | http://localhost:3000 |
| Grafana (Compose) | http://localhost:3100 — `admin` / `admin` |
| Prometheus (Compose) | http://localhost:9090 |

Utilisateur seed (DB) : `alice@taskflow.dev` / `password123` — voir [scripts/init.sql](scripts/init.sql).

## Variables d'environnement (`.env`)

Exemple à la racine du projet :

```env
REDIS_URL=redis://redis:6379
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
DATABASE_URL=postgresql://taskflow:taskflow@postgres:5432/taskflow
JWT_SECRET=dev-secret

POSTGRES_USER=taskflow
POSTGRES_PASSWORD=taskflow
POSTGRES_DB=taskflow

# k6 (utilisateur seed)
BASE_URL=http://localhost:3000
EMAIL=alice@taskflow.dev
PASSWORD=password123
```

## Déploiement Kubernetes (manifests bruts)

```bash
kubectl create namespace staging
# Copier k8s/base/*/secret.exemple.yaml -> secret.yaml (local, gitignored)
kubectl apply -f k8s/base -n staging
kubectl get all -n staging
```

Ingress Kind (si configuré) : http://localhost (port 80).

## Helm — chart Taskflow (`helm/taskflow`)

Le chart inclut les microservices, Postgres et **Redis** (dépendance Bitnami, `redis-master:6379`).

```bash
helm dependency update ./helm/taskflow
helm lint ./helm/taskflow
```

### Staging (kind) — sans HPA

Le HPA est **désactivé** en staging (`values.staging.yaml`) : sur kind, ajouter des pods augmente la contention sans nœuds élastiques.

```powershell
# PowerShell
$env:JWT_SECRET="dev-secret"
$env:POSTGRES_PASSWORD="taskflow"

helm upgrade --install taskflow ./helm/taskflow `
  -n staging --create-namespace `
  -f ./helm/taskflow/values.staging.yaml `
  --set-string jwtSecret="$env:JWT_SECRET" `
  --set-string postgres.password="$env:POSTGRES_PASSWORD"
```

```bash
# Bash
export JWT_SECRET="dev-secret"
export POSTGRES_PASSWORD="taskflow"

helm upgrade --install taskflow ./helm/taskflow \
  -n staging --create-namespace \
  -f ./helm/taskflow/values.staging.yaml \
  --set-string jwtSecret="$JWT_SECRET" \
  --set-string postgres.password="$POSTGRES_PASSWORD"
```

### Production — avec HPA sur `task-service`

`values.production.yaml` : `taskService.hpa.enabled: true`, `minReplicas: 2`, `maxReplicas: 10`, `targetCPU: 70`.

```bash
helm upgrade --install taskflow ./helm/taskflow \
  -n production --create-namespace \
  -f ./helm/taskflow/values.production.yaml \
  --set-string jwtSecret="$JWT_SECRET" \
  --set-string postgres.password="$POSTGRES_PASSWORD"
```

### Secrets Helm

Ne jamais commiter de secrets réels dans `values*.yaml` (`CHANGEME_SET_VIA_CI` par défaut). Injecter via `--set-string` ou secrets CI/CD.

### Rollback

```bash
helm history taskflow -n staging
helm rollback taskflow 1 -n staging
```

## Helm — monitoring (`helm/monitoring`)

Chart local basé sur **kube-prometheus-stack** : Prometheus, Grafana, Alertmanager, dashboards Taskflow, ServiceMonitors, règles d'alerte (`HighP95Latency`, `ServiceDown`).

```bash
helm dependency update ./helm/monitoring
```

1. Copier le modèle de secrets :

```bash
cp helm/monitoring/values.monitoring.secret.example.yaml helm/monitoring/values.monitoring.secret.yaml
```

2. Renseigner `helm/monitoring/values.monitoring.secret.yaml` (mot de passe Grafana admin, SMTP Brevo pour Alertmanager). Ce fichier ne doit **pas** être commité.

3. Installer :

```bash
helm upgrade --install monitoring ./helm/monitoring \
  -n monitoring --create-namespace \
  -f ./helm/monitoring/values.monitoring.yaml \
  -f ./helm/monitoring/values.monitoring.secret.yaml
```

Dashboards : `helm/monitoring/dashboards/*.json` (chargés via `.Files.Glob` dans le ConfigMap Grafana).

### Metrics Server (requis pour HPA et `kubectl top`)

Sur **kind**, certificats kubelet auto-signés :

```bash
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
```

**PowerShell** (patch via fichier, évite les problèmes de guillemets) :

```powershell
kubectl patch deployment metrics-server -n kube-system `
  --type=json `
  --patch-file helm/taskflow/_debug/metrics-server-patch.json
```

**Bash** :

```bash
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
```

Vérification :

```bash
kubectl top nodes
kubectl top pods -n staging
```

### Port-forwards (cluster Kubernetes)

| Service | Commande | URL locale |
|---|---|---|
| Grafana | `kubectl port-forward -n monitoring svc/monitoring-grafana 3100:80` | http://localhost:3100 |
| Prometheus (K8s) | `kubectl port-forward -n monitoring svc/monitoring-kube-prometheus-prometheus 9091:9090` | http://localhost:9091 |
| Alertmanager | `kubectl port-forward -n monitoring svc/monitoring-kube-prometheus-alertmanager 9093:9093` | http://localhost:9093 |
| API Gateway | `kubectl port-forward -n staging svc/api-gateway 3000:3000` | http://localhost:3000 |

> **Note :** si Docker Compose tourne aussi, Prometheus Compose utilise le port **9090** ; utilisez **9091** pour Prometheus dans le cluster afin d'éviter le conflit.

## Tests de charge (k6)

```bash
# Parcours réaliste (login, tasks, create, notifications) — ~50 VUs max
k6 run scripts/load-test-realistic.js

# Contre le cluster (ingress ou port-forward gateway)
k6 run -e BASE_URL=http://localhost:3000 scripts/load-test-realistic.js

# Charge légère
k6 run scripts/load-test-light.js
```

Identifiants par défaut : `alice@taskflow.dev` / `password123`.

## Haute disponibilité (démo)

Vérifier les replicas :

```bash
kubectl get deployments -n staging
```

Simuler une panne pendant k6 :

```bash
kubectl delete pod -n staging -l app=api-gateway --wait=false
kubectl get pods -n staging -l app=api-gateway -w
```

Observer Grafana (latence ; Error Rate 5xx souvent vide = pas d'erreur, failover OK).

## Scripts npm

```bash
npm run install:all    # scripts/install-all.sh
npm run dev            # docker compose up --build
npm run dev:infra      # docker compose -f docker-compose.infra.yml up -d
npm run lint           # tous les workspaces
npm run test           # tous les workspaces
```

Ciblés : `npm run lint:gateway`, `npm run test:task`, etc.

## Fichiers générés et debug

Rendus Helm et sorties de debug : `helm/taskflow/_debug/`, `helm/monitoring/_debug/` — ne pas commiter de secrets ni de gros YAML rendus inutiles.

## CI/CD et Docker Hub

Les workflows GitHub Actions qui publient des images ont besoin de :

- `DOCKERHUB_USERNAME`
- `DOCKERHUB_TOKEN` (token d'accès, pas le mot de passe)

`Settings → Secrets and variables → Actions`

Sans ces secrets, `docker/login-action` échoue. Les secrets ne sont pas partagés entre forks.

## Structure Helm (résumé)

```
helm/
├── taskflow/                 # Application Taskflow
│   ├── values.yaml           # Défauts + ressources
│   ├── values.staging.yaml   # Staging (HPA off, 2 replicas)
│   ├── values.production.yaml
│   └── templates/            # Deployments, Services, Postgres, HPA conditionnel
└── monitoring/               # kube-prometheus-stack + dashboards + alertes
    ├── values.monitoring.yaml
    ├── values.monitoring.secret.example.yaml
    └── dashboards/
```
