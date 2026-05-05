# REPORT PARTIE 3 — Kubernetes (version synthese)

## Étape 3 — Déployer le user-service

Fichiers qui ont été ajoutés:

- `k8s/base/user-service/configmap.yaml`: variables d'environnement ajoutees (configuration applicative).
- `k8s/base/user-service/deployment.yaml`: image `taskflow-user-service`, port conteneur, probes, et variables d'environnement reliees au `ConfigMap`/`Secret`.
- `k8s/base/user-service/service.yaml`: ports du service exposes pour router vers le pod.

Commande à faire:

`kubectl apply -f k8s/base/user-service/`

Que vous dit Kubernetes ?

- les pods passent en `1/1 Running`.

Diagnostic en cas de `ImagePullBackOff` / `ErrImagePull`:

- Dans ce cass Kubernetes va indiquer dans les `Events` un echec de pull image (image introuvable, nom/tag incorrect, ou acces registre impossible).
- Ceci est généralement lié à l’erreur la plus courante dans la configuration : une référence d’image invalide (mauvais repository ou tag), ou une image non publiée.

Correction:

- corriger le nom et le tag de l'image dans le `Deployment`,
- republier l'image si cas ded besion,
- reappliquer avec `kubectl apply -f k8s/base/user-service/`.

## Étape 4 — Déployer PostgreSQL (StatefulSet)

Fichiers qui ont été ajoutés:

- `k8s/base/postgres/secret.yaml`
- `k8s/base/postgres/service.yaml`
- `k8s/base/postgres/statefulset.yaml`

Commande à faire:

`kubectl apply -f k8s/base/postgres/`

Observation (Terminal A):

- pods en `Running`: **2**
- `postgres-0` planifie sur `taskflow-worker`
- `user-service-...` planifie sur `taskflow-worker2`

### Deployment vs StatefulSet

**1) Quelle propriete du StatefulSet garantit que chaque Pod conserve toujours le meme volume de stockage ?**  
La combinaison `volumeClaimTemplates` + identite stable des pods (`postgres-0`, `postgres-1`, etc.) garantit un PersistentVolumeClaim dedie par replica, reattache apres restart ou rescheduling.

**2) Pourquoi un Deployment est-il inadapté pour PostgreSQL, meme avec un volume ?**  
Un Deployment est pense pour des pods interchangeables. PostgreSQL a besoin d'une identite stable et d'une relation durable instance->stockage, ce que StatefulSet gere nativement de facon fiable.

**3) Quel service de la stack meriterait potentiellement un StatefulSet en production ?**  
`Redis`, si utilise avec persistance et replication (AOF/RDB, Sentinel/Cluster).  
`notification-service`, `api-gateway` et `frontend` restent principalement stateless, donc Deployment.

---

## Étape 5 — task-service et notification-service

Fichiers qui ont été ajoutés pour chaque serivce:  (`task-service` et `notification-service`) dans `k8s/base/<service>/`:

- `configmap.yaml` (variables d'environnement utiles au service),
- `deployment.yaml` (image, replicas, ports, probes, env),
- `service.yaml` (exposition interne ClusterIP + ports).

Commande à faire:

- `kubectl apply -f k8s/base/task-service/`
- `kubectl apply -f k8s/base/notification-service/`


### Questions (subscriber Redis)

**1) Comment ce service consomme-t-il les evenements Redis ?**  
Dans `notification-service/src/subscriber.js`, le service cree un client Redis subscriber, se connecte, s'abonne a `task.created` et `task.status_changed`, puis traite les messages recus via callback.

**2) Que cela implique-t-il pour le nombre de replicas ?**  
Cela implique surtout un choix pour `notification-service`: avec plusieurs replicas, la consommation peut devenir difficile a maitriser (duplication possible selon le pattern) et l'etat en memoire est fragmente.

**3) Justification du choix**  
Choix retenu:

- `notification-service`: `1` replica,
- `task-service`: `2` replicas (service HTTP stateless plus facile a scaler).

Justification: sans stockage partage + sans strategie de consommation (consumer groups/idempotence), scaler `notification-service` horizontalement peut introduire des incoherences; `task-service`, lui, se scale mieux cote API.

---

## Étape 7 — Déployer l'api-gateway et le frontend

Fichiers qui ont été ajoutés pour chaque serivce: (`api-gateway` et `frontend`) dans `k8s/base/<service>/`:

- `configmap.yaml`
- `deployment.yaml`
- `service.yaml`

Commande à faire:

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

### Choix globaux retenus (staging)

- `api-gateway`: 2 replicas
- `frontend`: 2 replicas
- `user-service`: 2 replicas
- `task-service`: 2 replicas
- `notification-service`: 1 replica
- `redis`: 1 replica
- `postgres`: 1 replica (StatefulSet + volume persistant)


---

## Partie 2 — Exposer avec un Ingress

### 1) Creation de compte et investigation

Resultat:

- premier essai de creation de compte: echec (`500 Internal server error`),

Chaine de diagnostic suivie:

- Ingress -> api-gateway -> user-service -> PostgreSQL.
- La requete arrive bien jusqu'au `user-service`.
- Cause racine observee cote DB: `relation "users" does not exist`.

Acces PostgreSQL depuis la machine:

- `kubectl exec` dans le pod (`psql`),
- ou `kubectl port-forward` vers `localhost:5432` puis client local.

Correction appliquee:

- execution du script SQL (`scripts/init.sql`)

### 2) Comparaison avec docker-compose

`docker-compose.yml` initialisait automatiquement la base via montage de `init.sql` dans `/docker-entrypoint-initdb.d/`.  
Cet equivalent n'etait pas present dans les manifests K8s initiaux, d'ou la DB non initialisee sur cluster neuf.

### 3) Service vs Ingress — Questions de comprehension

**Q1) Vous avez utilisé une commande pour vous connecter à PostgreSQL depuis votre machine. Pourquoi n'avez-vous pas pu vous connecter directement sur `localhost:5432` sans celle-ci ?**  
Parce que Postgres est dans le reseau interne du cluster (`ClusterIP`). Il faut un pont (`port-forward`) ou `kubectl exec`.

**Q2) Quel composant du cluster fait réellement le routage HTTP que vous avez décrit dans votre Ingress ? Comment est-il apparu dans le cluster ?**  
L'Ingress Controller. L'objet `Ingress` ne fait que declarer des regles.

**Q3) Dans votre cluster, qui joue le rôle de load balancer entre les replicas de `task-service` ? Est-ce l'Ingress, le Service, ou autre chose ? Qu'est-ce que cela implique sur le rôle réel de l'Ingress dans cette architecture ?**  
Le `Service` Kubernetes (endpoints + kube-proxy), pas l'Ingress.  
L'Ingress sert surtout d'entree HTTP (L7).

---

## Partie 3 — Scenarios d'observation (live)

### Scenario 1 — Self-healing

Commande à faire:

`kubectl delete pod -n staging -l app=task-service`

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

- cluster est recree completement, puis la stack est reappliquee:
  - `kind delete cluster --name taskflow`
  - `kind create cluster --name taskflow --config k8s/kind-config.yaml`
  - `kubectl create namespace staging`
  - `kubectl apply -f k8s/base/ --recursive`

Observation:

- colonne `READY`: pods `task-service` en `0/1 Running`
- service `task-service` sans endpoints
- connexion/login: OK (services `frontend`, `api-gateway`, `user-service` repondent)
- creation de tache: KO (`504`) car `task-service` n'est pas `Ready`

### Readiness probe vs Liveness probe

**Readiness probe**: indique si le pod peut recevoir du trafic. En echec, le pod reste vivant mais est retire du Service.  
**Liveness probe**: indique si le conteneur doit etre redemarre. En echec, Kubernetes redemarre le conteneur.

Si la liveness etait cassee a la place: pods instables (restarts/CrashLoopBackOff), pas seulement non routables.

### Scenario 3 — Rolling update / rollback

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