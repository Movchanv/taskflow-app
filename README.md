# TaskFlow — TP Cloud & DevOps

Architecture multi-services pour apprendre Kubernetes, l'observabilité et le CI/CD.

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
| Redis | 6379 | Bus de messages entre services |

## Démarrage rapide

```bash
# Installation des dépendances et génération des lockfiles
npm run install:all

# Lancer l'app
npm run dev

# Lancer l'infra d'observabilité
docker compose -f docker-compose.infra.yml up -d
```

## Initialiser le projet sur un nouvel ordinateur

### 1) Prérequis

- Node.js 20+
- npm 10+
- Docker Desktop (avec Docker Compose)
- Git

### 2) Récupérer le projet

```bash
git clone <url-du-repo>
cd taskflow-app
```

### 3) Configurer l'environnement

Le projet utilise un fichier `.env` à la racine.  
Si vous partez de zéro, créez-le avec les variables suivantes :

```env
REDIS_URL=redis://redis:6379
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
DATABASE_URL=postgresql://taskflow:taskflow@postgres:5432/taskflow
JWT_SECRET=dev-secret

POSTGRES_USER=taskflow
POSTGRES_PASSWORD=taskflow
POSTGRES_DB=taskflow

USER_SERVICE_PORT=3001
USER_SERVICE_URL=http://user-service:3001
USER_SERVICE_OTEL_SERVICE_NAME=user-service

TASK_SERVICE_PORT=3002
TASK_SERVICE_URL=http://task-service:3002
TASK_SERVICE_OTEL_SERVICE_NAME=task-service

NOTIFICATION_SERVICE_PORT=3003
NOTIFICATION_SERVICE_URL=http://notification-service:3003
NOTIFICATION_SERVICE_OTEL_SERVICE_NAME=notification-service

API_GATEWAY_PORT=3000
API_GATEWAY_URL=http://api-gateway:3000
API_GATEWAY_OTEL_SERVICE_NAME=api-gateway
```

### 4) Installer les dépendances

```bash
npm run install:all
```

### 5) Lancer l'application

```bash
docker compose up --build
```

### 6) Lancer l'observabilité (dans un second terminal)

```bash
docker compose -f docker-compose.infra.yml up -d
```

### 7) Vérifier les accès

- Frontend: http://localhost:5173
- API Gateway: http://localhost:3000
- Grafana: http://localhost:3100 (admin / admin)
- Prometheus: http://localhost:9090
- Tempo: http://localhost:3200
- Loki API: http://localhost:3101

### 8) Secrets Kubernetes

Les manifests Kubernetes de secrets sont fournis comme exemples et doivent etre renommes localement:

- `k8s/base/*/secret.exemple.yaml` -> `k8s/base/*/secret.yaml`

Cela permet de garder des fichiers de secrets locaux hors versionnement (`.gitignore`).

## CI/CD et Docker Hub (important)

Les workflows GitHub Actions qui publient des images Docker ont besoin de secrets Docker Hub.

Sans ces secrets, les jobs de type `Build & Push` échouent avec une erreur du style:
`docker/login-action: Username and password required`.

Secrets a configurer dans le repo GitHub:

- `DOCKERHUB_USERNAME`
- `DOCKERHUB_TOKEN` (Access Token Docker Hub, pas le mot de passe)

Chemin GitHub:
`Settings -> Secrets and variables -> Actions -> New repository secret`

Note:
- Ces secrets ne sont pas partages automatiquement entre forks.
- Chaque personne qui veut push des images depuis son propre repo doit configurer ses propres secrets.
