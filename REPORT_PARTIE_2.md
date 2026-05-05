# REPORT PARTIE 2 — Résultats du test k6 (load-test-light)

## Question 1
**Quelle est la latence p95 affichée par k6 pendant ce test léger ? Est-elle dans les seuils acceptables (< 200ms) ?**

- La latence **p95** mesurée par k6 est de **23.24 ms** (`http_req_duration p(95)=23.24ms`).
- Oui, elle est **dans les seuils acceptables** car **23.24 ms < 200 ms**.

## Question 2
**Le taux `http_req_failed` est-il à 0 % ? Si non, quel code d'erreur observez-vous ?**

- Le taux `http_req_failed` est de **0.00%** (`0 out of 150`).
- Donc **aucune erreur HTTP n'a été observée** pendant ce test (pas de code d'erreur à reporter).

## Extrait de synthèse k6

- `checks_succeeded`: **100.00%** (300/300)
- `tasks status 200`: **OK**
- `tasks response < 200ms`: **OK**

## Question 3
**Dans le résumé k6, observez les lignes `checks_failed` et `http_req_duration`. À partir de quel stade (combien de VUs) le check `tasks response < 500ms` commence-t-il à échouer massivement ? Quelle est la p95 finale ?**

- Scénario réaliste par défaut (pic à **50 VUs**) :
  - `checks_failed`: **0.00%**
  - `http_req_duration p95`: **114.05 ms**
  - Le check `tasks response < 500ms` passe entièrement.
- Tests complémentaires en augmentant la charge :
  - **60 VUs**: échec massif du check `tasks response < 500ms` (seulement ~13% OK), `p95` = **2.33 s**
  - **75 VUs**: échec massif confirmé (~14% OK), `p95` = **2.55 s**
  - **100 VUs**: dégradation plus forte (~12% OK), `p95` = **2.85 s**
- Conclusion : le check `tasks response < 500ms` commence à échouer massivement **à partir d'environ 60 VUs** (seuil entre 50 et 60 VUs). La **p95 finale sous forte charge** monte à environ **2.85 s**.

### Résumé terminal k6 (Question 3)

- **Run réaliste par défaut (jusqu'à 50 VUs)**  
  - `checks_failed`: **0.00%** (`0/12210`)  
  - `tasks response < 500ms`: **100% OK**  
  - `http_req_duration p95`: **114.05ms**

- **Run 60 VUs / 60s**  
  - `checks_failed`: **14.47%** (`601/4152`)  
  - `tasks response < 500ms`: **13% OK** (`91 OK / 601 KO`)  
  - `http_req_duration p95`: **2.33s**

- **Run 75 VUs / 60s**  
  - `checks_failed`: **14.33%** (`706/4926`)  
  - `tasks response < 500ms`: **14% OK** (`115 OK / 706 KO`)  
  - `http_req_duration p95`: **2.55s**

- **Run 100 VUs / 60s**  
  - `checks_failed`: **14.65%** (`926/6318`)  
  - `tasks response < 500ms`: **12% OK** (`127 OK / 926 KO`)  
  - `http_req_duration p95`: **2.85s**

## Question 4
**Dans Grafana, pourquoi l'`api-gateway` reçoit environ 2x plus de trafic que le `task-service` et 4x plus que le `user-service` ? Combien de requêtes par service sont émises à chaque itération ?**

![Request Rate per Service (req by second view)](./screenshots/req%20by%20second%20view.png)
![Global view](./screenshots/global%20view.png)

À chaque itération du script `load-test-realistic.js`, on envoie :

- **1 requête** vers `user-service` via `POST /api/users/login`
- **2 requêtes** vers `task-service` via `GET /api/tasks` et `POST /api/tasks`
- **1 requête** vers `notification-service` via `GET /api/notifications`
- Toutes passent par l'`api-gateway`, donc **4 requêtes au total côté gateway** par itération.

Ratios attendus :

- `api-gateway` vs `task-service` = **4 / 2 = 2x**
- `api-gateway` vs `user-service` = **4 / 1 = 4x**



## Question 5
**Pourquoi le `task-service` est-il plus impacté que le `user-service` ou le `notification-service` sous forte charge ?**

- Le `task-service` reçoit **plus de volume** (2 requêtes par itération, contre 1 pour les deux autres).
- Il combine **lecture + écriture** (`GET /tasks` + `POST /tasks`), ce qui sollicite davantage la base (I/O, index, contention).
- La création de tâche peut déclencher des traitements supplémentaires (publication d'événements), ce qui augmente la charge globale.
- `user-service` (login) et `notification-service` (lecture) ont un profil plus léger que le mix read/write du `task-service`.

## Question 6
**Que se passe-t-il quand on tente `docker compose up --scale task-service=3` ? Quelle erreur obtient-on, pourquoi, et quelle ligne du `docker-compose.yml` est responsable ?**

- Le comportement observé est celui attendu : Docker Compose tente de créer `task-service-2` et `task-service-3`, puis échoue au démarrage.
- Erreur obtenue :
  - `Bind for 0.0.0.0:3002 failed: port is already allocated`
- Cause :
  - chaque replica de `task-service` essaie de publier le même port hôte `3002`, ce qui crée un conflit de bind (un seul conteneur peut exposer `3002:3002` sur l'hôte).
- Ligne responsable dans `docker-compose.yml` :
  - service `task-service`, section `ports`, ligne `- "3002:3002"`.

### Résumé terminal (Question 6)

- Commande exécutée : `docker compose up --scale task-service=3`
- Extrait terminal :
  - `Container taskflow-app-task-service-2 Starting`
  - `Error response from daemon: failed to set up container networking`
  - `Bind for 0.0.0.0:3002 failed: port is already allocated`

## Question 7
**Le scaling a-t-il amélioré les métriques ? Les 3 replicas reçoivent-ils du trafic ? Combien de targets `task-service` voit-on dans Prometheus malgré 3 replicas ? Pourquoi Prometheus ne surveille pas les 3 instances individuellement ?**

- Après contournement (suppression du port host et `expose: "3002"`), le scale à 3 replicas fonctionne.
- Comparaison k6 (run 100 VUs / 60s) :
  - **Avant scale (1 replica)** : `http_req_duration p95` ≈ **2.85s**, `checks_failed` ≈ **14.65%**
  - **Après scale (3 replicas)** : `http_req_duration p95` ≈ **2.59s**, `checks_failed` ≈ **15.45%**
- Conclusion métriques :
  - légère amélioration sur la latence p95,
  - mais pas d'amélioration globale nette (les checks restent fortement en échec sous forte charge).

### Trafic sur les 3 replicas

- Oui, les 3 replicas reçoivent du trafic (vérifié via logs `task-service-1`, `task-service-2`, `task-service-3` pendant le run k6 : présence de `GET /tasks` et `POST /tasks` sur chaque conteneur).

### Prometheus /targets

- Cible visible pour `task-service` : **1 target** (`http://task-service:3002/metrics`) malgré 3 replicas.
- Explication :
  - la config Prometheus est en `static_configs` avec un seul endpoint (`task-service:3002`),
  - Prometheus scrape donc **un nom DNS de service**, pas chaque conteneur individuellement.
  - sans service discovery par instance (ou labels d'instance distincts), Prometheus ne peut pas exposer 3 targets séparées.

### Résumé terminal k6 + Prometheus (Question 7)

- `docker compose up -d --scale task-service=3` : scale réussi, `task-service-1/2/3` démarrés.
- k6 (100 VUs, 60s) après scale :
  - `http_req_duration p95`: **2.59s**
  - `checks_failed`: **15.45%**
  - `tasks response < 500ms`: **7% OK** (`83 OK / 976 KO`)
- Prometheus API :
  - `task-service active targets: 1`
  - `http://task-service:3002/metrics`

## Question 8
**Pourquoi `docker scale` ne suffit pas pour un scaling propre en production ? Qu'apporte un orchestrateur comme Kubernetes ?**

- `docker scale` seul a des limites structurelles :
  - conflits de ports host si les services publient des ports fixes,
  - pas de load balancing L7 avancé (routing/traffic shaping limité),
  - service discovery et observabilité par instance limitées (comme vu avec Prometheus),
  - pas d'auto-scaling natif selon CPU/RAM/RPS,
  - gestion restreinte des pannes, du rolling update/rollback et du rescheduling.
- Kubernetes apporte :
  - **Service** (VIP + load balancing) propre entre pods/réplicas,
  - **Deployment** (rolling update, rollback, self-healing),
  - **HPA** (auto-scaling horizontal),
  - **readiness/liveness probes** pour retirer les instances non prêtes,
  - intégration plus robuste avec la collecte de métriques par pod (Prometheus Operator / ServiceMonitor).
- En résumé : `docker scale` est utile pour des tests locaux, mais insuffisant pour de la production fiable, observable et auto-résiliente.

## Question 9
**Le panel `Error Rate 5xx` affiche `No data` alors que k6 signale des erreurs. Le serveur retourne-t-il des erreurs HTTP ? Peut-on utiliser ce panel pour détecter une dégradation de performance ?**

- Le panel Grafana `Error Rate (5xx)` utilise la requête :
  - `sum by (job) (rate(http_requests_total{status=~"5.."}[5m])) / ...`
- Donc ce panel ne montre **que les réponses HTTP 5xx**.
- Or, dans nos runs k6, la dégradation principale vient surtout de :
  - des checks de performance qui échouent (`tasks response < 500ms`),  
  - et éventuellement quelques erreurs non-5xx (ou réseau) côté client k6.
- Conclusion :
  - `No data` ne veut pas dire "pas de problème",
  - cela veut seulement dire "pas (ou très peu) de 5xx visibles dans cette métrique".
- On ne peut pas utiliser ce panel seul pour détecter une dégradation de performance : il détecte surtout les **pannes applicatives 5xx**, pas les **ralentissements**.

## Question 10
**Le panel `Latency p50/p95/p99` reste flat alors que k6 mesure une p95 différente. D'où vient l'écart ? Que mesure ce panel, que ne mesure-t-il pas, et que faire pour corriger ?**

- Le panel Grafana mesure :
  - `histogram_quantile(... rate(http_request_duration_ms_bucket[5m]))`
  - donc une latence **serveur-side**, calculée par Prometheus, **agrégée par service (`job`)** sur une fenêtre glissante de **5 minutes**.
- Ce panel ne mesure pas :
  - la latence **end-to-end** vue par l'utilisateur k6 (login + appels multiples + sleeps + réseau client),
  - les checks k6 (`tasks response < 500ms`) ni les échecs de scénario,
  - la distribution par instance quand Prometheus scrape un seul endpoint `task-service:3002`.
- D'où l'écart avec k6 :
  - k6 mesure côté client (expérience réelle de bout en bout),
  - Grafana/Prometheus mesure côté service, lissée sur 5 minutes, donc plus "plate" et moins réactive sur des tests courts.

### Ce qu'il faut corriger

- Réduire la fenêtre des requêtes du dashboard (ex. `rate(...[1m])` voire `[30s]`) pour mieux voir les pics.
- Ajouter des panels de latence par route critique (ex. `route="/tasks"`), pas seulement agrégés par `job`.
- Ajouter des panels d'erreurs 4xx/5xx et éventuellement de timeouts pour compléter le diagnostic.
- Pour un vrai suivi multi-réplicas, mettre en place une discovery par instance (ou labels d'instance distincts), afin de visualiser chaque replica séparément.
