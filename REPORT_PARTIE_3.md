# REPORT PARTIE 3 — Kubernetes (version synthese)

## Étape 3 — Déployer le user-service

Fichiers completes:

- `k8s/base/user-service/configmap.yaml`: variables d'environnement ajoutees (configuration applicative).
- `k8s/base/user-service/deployment.yaml`: image `taskflow-user-service`, port conteneur, probes, et variables d'environnement reliees au `ConfigMap`/`Secret`.
- `k8s/base/user-service/service.yaml`: ports du service exposes pour router vers le pod.

Commande appliquee:

`kubectl apply -f k8s/base/user-service/`

Observation dans le terminal:

- les pods passent en `1/1 Running`.

Diagnostic en cas de `ImagePullBackOff` / `ErrImagePull`:

- Kubernetes indique dans les `Events` un echec de pull image (image introuvable, nom/tag incorrect, ou acces registre impossible).
- Le manque le plus courant dans la configuration est une reference image invalide (mauvais repository/tag), ou une image non publiee.

Correction appliquee:

- verifier/corriger le nom et le tag de l'image dans le `Deployment`,
- republier l'image si necessaire,
- reappliquer avec `kubectl apply -f k8s/base/user-service/`.

Verification finale:

- pods `user-service` en `Running` avant de passer a l'etape suivante.

## Étape 4 — Déployer PostgreSQL (StatefulSet)

Fichiers completes:

- `k8s/base/postgres/secret.yaml`
- `k8s/base/postgres/service.yaml`
- `k8s/base/postgres/statefulset.yaml`

Commande appliquee:

`kubectl apply -f k8s/base/postgres/`

Observation (Terminal A):

- pods en `Running`: **2**
- `postgres-0` planifie sur `taskflow-worker`
- `user-service-...` planifie sur `taskflow-worker2`

### Deployment vs StatefulSet

**1) Quelle propriete du StatefulSet garantit que chaque Pod conserve toujours le meme volume de stockage ?**  
La combinaison `volumeClaimTemplates` + identite stable des pods (`postgres-0`, `postgres-1`, etc.) garantit un PVC dedie par replica, reattache apres restart ou rescheduling.

**2) Pourquoi un Deployment est-il inadapté pour PostgreSQL, meme avec un volume ?**  
Un Deployment est pense pour des pods interchangeables. PostgreSQL a besoin d'une identite stable et d'une relation durable instance->stockage, ce que StatefulSet gere nativement de facon fiable.

**3) Quel service de la stack meriterait potentiellement un StatefulSet en production ?**  
`Redis`, si utilise avec persistance et replication (AOF/RDB, Sentinel/Cluster).  
`notification-service`, `api-gateway` et `frontend` restent principalement stateless, donc Deployment.

---

## Étape 5 — task-service et notification-service

Fichiers crees pour chaque service (`task-service` et `notification-service`) dans `k8s/base/<service>/`:

- `configmap.yaml` (variables d'environnement utiles au service),
- `deployment.yaml` (image, replicas, ports, probes, env),
- `service.yaml` (exposition interne ClusterIP + ports).

Application:

- `kubectl apply -f k8s/base/task-service/`
- `kubectl apply -f k8s/base/notification-service/`

Verification:

- les pods des deux services passent en `1/1 Running`.

### Questions (subscriber Redis)

**1) Comment ce service consomme-t-il les evenements Redis ?**  
Dans `notification-service/src/subscriber.js`, le service cree un client Redis subscriber, se connecte, s'abonne a `task.created` et `task.status_changed`, puis traite les messages recus via callback.

**2) Que cela implique-t-il pour le nombre de replicas ?**  
Cela implique surtout un choix prudent pour `notification-service`: avec plusieurs replicas, la consommation peut devenir difficile a maitriser (duplication possible selon le pattern) et l'etat en memoire est fragmente.

**3) Justification du choix**  
Choix retenu:

- `notification-service`: `1` replica dans ce TP,
- `task-service`: `2` replicas (service HTTP stateless plus facile a scaler).

Justification: sans stockage partage + sans strategie de consommation robuste (consumer groups/idempotence), scaler `notification-service` horizontalement peut introduire des incoherences; `task-service`, lui, se scale mieux cote API.

---

## Étape 7 — Déployer l'api-gateway et le frontend

Fichiers crees pour chaque service (`api-gateway` et `frontend`) dans `k8s/base/<service>/`:

- `configmap.yaml`
- `deployment.yaml`
- `service.yaml`

Application:

- `kubectl apply -f k8s/base/api-gateway/`
- `kubectl apply -f k8s/base/frontend/`

### Analyse demandee

**api-gateway**

- role: logique metier de passage (point d'entree unique, proxy + auth/routage),
- etat partage: non, service stateless,
- impact indisponibilite (staging): eleve, car tout le trafic API passe par lui,
- execution par requete: oui (traitement a chaque appel), donc ressources plus hautes que du simple statique.

Choix: `2` replicas, requests/limits plus confortables que le frontend.

**frontend**

- role: servir des fichiers React precompiles via nginx,
- etat partage: non, stateless,
- impact indisponibilite (staging): visible cote utilisateur, mais charge CPU generalement faible,
- execution par requete: faible logique serveur (principalement statique), donc ressources plus legeres.

Choix: `2` replicas, requests/limits plus faibles que l'api-gateway.

Verification:

- apres application des manifests, les pods `api-gateway` et `frontend` passent en `1/1 Running`.

---

## Partie 2 — Exposer avec un Ingress

### 1) Activation de l'Ingress controller (kind)

Commandes executees:

- `kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml`
- `kubectl wait --namespace ingress-nginx --for=condition=ready pod --selector=app.kubernetes.io/component=controller --timeout=90s`

Verification explicite du node:

- `kubectl get pods -n ingress-nginx -o wide`
- point de controle: le controller doit tourner sur `taskflow-control-plane`.

Correctif applique (si pod non place sur control-plane):

- patch du `Deployment` `ingress-nginx-controller` pour ajouter `nodeSelector.ingress-ready=true`,
- puis attente du rollout:
  - `kubectl rollout status deployment/ingress-nginx-controller -n ingress-nginx`
- nouvelle verification avec `kubectl get pods -n ingress-nginx -o wide`.

### 2) Application de l'Ingress et tests

Configuration completee dans `k8s/base/ingress.yaml`, puis:

- `kubectl apply -f k8s/base/ingress.yaml`
- `curl http://localhost/api/health` -> endpoint joignable
- ouverture `http://localhost` -> interface TaskFlow accessible.

### 3) Creation de compte et investigation

Resultat:

- premier essai de creation de compte: echec (`500 Internal server error`),
- apres correction DB: succes.

Chaine de diagnostic suivie:

- Ingress -> api-gateway -> user-service -> PostgreSQL.
- La requete arrive bien jusqu'au `user-service`.
- Cause racine observee cote DB: `relation "users" does not exist`.

Acces PostgreSQL depuis la machine:

- `kubectl exec` dans le pod (`psql`),
- ou `kubectl port-forward` vers `localhost:5432` puis client local.

Correction appliquee:

- initialisation SQL (`scripts/init.sql`) dans PostgreSQL,
- retest creation de compte: OK.

### 4) Comparaison avec docker-compose

`docker-compose.yml` initialisait automatiquement la base via montage de `init.sql` dans `/docker-entrypoint-initdb.d/`.  
Cet equivalent n'etait pas present dans les manifests K8s initiaux, d'ou la DB non initialisee sur cluster neuf.

### 5) Service vs Ingress — Questions de comprehension

**Q1) Pourquoi impossible de se connecter directement a `localhost:5432` sans commande ?**  
Parce que Postgres est dans le reseau interne du cluster (`ClusterIP`). Il faut un pont (`port-forward`) ou `kubectl exec`.

**Q2) Quel composant route reellement l'HTTP de l'Ingress ?**  
L'Ingress Controller (NGINX dans ce contexte). L'objet `Ingress` ne fait que declarer des regles.

**Q3) Qui load-balance entre replicas de `task-service` ?**  
Le `Service` Kubernetes (endpoints + kube-proxy), pas l'Ingress.  
L'Ingress sert surtout d'entree HTTP (L7).

---

## Partie 3 — Scenarios d'observation (live)

### Scenario 1 — Self-healing

Commande: `kubectl delete pod -n staging -l app=task-service`

Observation dans le Terminal A:

- les pods `task-service` en place sont supprimes,
- de nouveaux pods avec de nouveaux suffixes apparaissent,
- ils passent de `0/1` a `1/1 Running` en quelques secondes.

Pourquoi Kubernetes les recree:

- `task-service` est gere par un `Deployment` avec `replicas: 2`,
- la suppression manuelle fait descendre l'etat reel en dessous de l'etat desire,
- le Deployment Controller cree immediatement de nouveaux pods pour retablir les 2 replicas.

### Scenario 2 — Readiness probe cassee puis corrigee

Manipulation:

- readiness de `task-service` cassee dans `k8s/base/task-service/deployment.yaml`:
  - `path: /does-not-exist`
  - `port: 3002`
- cluster recree completement puis stack reappliquee:
  - `kind delete cluster --name taskflow`
  - `kind create cluster --name taskflow --config k8s/kind-config.yaml`
  - `kubectl create namespace staging`
  - `kubectl apply -f k8s/base/ --recursive`

Observation:

- colonne `READY`: pods `task-service` en `0/1 Running`
- service `task-service` sans endpoints
- connexion/login: OK (services `frontend`, `api-gateway`, `user-service` repondent)
- creation de tache: KO (`504`) car `task-service` n'est pas `Ready`

Correction:

- retour readiness sur `/health`
- reappliquer le deployment
- pods `task-service` reviennent en `1/1 Running`
- retest creation de tache: OK (`201`)

### Readiness probe vs Liveness probe

**Readiness probe**: indique si le pod peut recevoir du trafic. En echec, le pod reste vivant mais est retire du Service.  
**Liveness probe**: indique si le conteneur doit etre redemarre. En echec, Kubernetes redemarre le conteneur.

Si la liveness etait cassee a la place: pods instables (restarts/CrashLoopBackOff), pas seulement non routables.

### Scenario 3 — Rolling update / rollback

**1) Preparation d'une v1.0.1 identifiable**

- modification visuelle appliquee au frontend (texte visible dans l'interface),
- image construite et publiee:
  - `docker build -t vladyslavynov/taskflow-frontend:v1.0.1 ./frontend`
  - `docker push vladyslavynov/taskflow-frontend:v1.0.1`

**2) Declenchement du rolling update**

- tag image mis a jour dans `k8s/base/frontend/deployment.yaml` vers `v1.0.1`,
- application: `kubectl apply -f k8s/base/frontend/deployment.yaml`.

Observation Terminal A:

- cohabitation temporaire entre anciens et nouveaux pods frontend pendant le rollout,
- puis bascule complete sur les nouveaux pods une fois `Ready`.

Verification fonctionnelle:

- `http://localhost` affiche la nouvelle version.

**3) Historique et annotations**

- `kubectl rollout history -n staging deployment/frontend`
- colonne `CHANGE-CAUSE`: `<none>` tant qu'aucune annotation n'est definie (peu lisible).

Annotation appliquee:

- `kubectl annotate deployment/frontend -n staging kubernetes.io/change-cause="passage à v1.0.1 - nouvelle interface"`

Apres annotation, l'historique devient plus explicite et utile.

**4) Rollback**

- commande: `kubectl rollout undo deployment/frontend -n staging`,
- verification navigateur: ancienne version restauree,
- historique reconsulte: nouvelle revision de rollback visible.

**Questions d'analyse**

**Pendant le rolling update, le nombre de pods disponibles a-t-il diminue ? Pourquoi ?**  
Pas de chute majeure observee: remplacement progressif, readiness probe et strategie de rollout evitent de tomber a zero pod disponible.

**Que se passe-t-il si le nouveau pod ne passe jamais `1/1` ?**  
Rollout bloque, anciens pods conserves autant que possible, puis echec de progression (`ProgressDeadlineExceeded`).

**Pourquoi annoter les revisions est important en equipe ?**  
`change-cause` rend l'historique lisible (raison du changement), utile pour debug, audit et communication.

**`kubectl rollout undo` suffit-il en production ?**  
Non, utile mais limite: ne gere pas seul migrations DB, effets externes, validation metier post-rollback.  
A completer avec canary/blue-green, tests auto, observabilite et runbooks.

---

## Reflexion theorique — repetition des valeurs YAML

Valeurs repetées frequentes:

1. `namespace: staging`
2. tags/images Docker (`taskflow-frontend`, `task-service`, etc.)
3. noms/URLs de services internes (`postgres`, `redis`, `api-gateway`, ...)
4. ports (`80`, `3000`, `3001`, `3002`, `5432`, `6379`)

Si une valeur change pour la prod sans outillage (Kustomize/Helm), il faut modifier de nombreux fichiers a la main:

- risque d'oubli
- incoherences entre manifests
- temps de maintenance plus long
- incidents plus difficiles a diagnostiquer

Conclusion: factoriser les valeurs communes est essentiel pour fiabiliser le passage `staging` -> `production`.