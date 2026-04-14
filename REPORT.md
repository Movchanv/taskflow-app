# REPORT — TaskFlow (Partie 1)

Fait par Movchan Vladyslav

## Traces

### 1) Scénario POST `/api/tasks`

**Question:** Faire une requête POST `/api/tasks` depuis le frontend, retrouver la trace dans Grafana > Explore > Tempo, identifier la chaîne de spans (`api-gateway -> task-service -> postgres`) et commenter les attributs (`http.method`, `http.route`, `db.statement`, etc).

**Réponse:**

Chaîne de spans observée:
- `api-gateway` (`POST /api/tasks`)
- `task-service` (`POST /tasks`)
- `postgres` (spans SQL via instrumentation `pg`)

Attributs importants observés:
- `http.method`: méthode HTTP (`POST`, `GET`, etc.)
- `http.route`: route logique de l'endpoint (`/api/tasks`, `/tasks`)
- `http.status_code`: code de retour (`201`, `400`, `500`)
- `db.system`: moteur de base (`postgresql`)
- `db.name`: nom de la base
- `db.statement`: requête SQL exécutée (utile pour diagnostiquer les erreurs et lenteurs)

Commentaire: la vue distribuée permet de voir rapidement où se trouve la latence ou l'erreur (gateway, service métier, ou base de données).

![Trace Tempo - POST /api/tasks](screenshots/tempto.png)

---

### 2) Span custom Redis

**Question:** Retrouver le span custom `publish.task.created` dans la vue distribuée d'une trace dans Grafana.

**Réponse:**

Le span custom `publish.task.created` est bien visible dans la trace du `POST /tasks` dans Tempo.
Il apparait dans le service `task-service`, autour de la publication Redis, avec des attributs metier tels que:
- `messaging.system = redis`
- `messaging.destination = task.created`
- `task.id = ...`

Commentaire: ce span complete l'auto-instrumentation en couvrant la partie pub/sub qui n'est pas toujours instrumentee automatiquement.

![publish.task.created](screenshots/task_created.png)
![publish.task.created](screenshots/task_created_detail.png)


---

## Logs (Loki)

### 3) Filtrer les logs du `task-service`

**Question:** Dans Grafana > Explore, sélectionner Loki et filtrer uniquement les logs du `task-service`.

- Quelle syntaxe LogQL est utilisée ?
- Quelle différence y a-t-il avec une requête Prometheus ?

**Réponse:**

Pour filtrer les logs du `task-service` dans Loki, on peut utiliser:

```logql
{service="task-service"}
```

ou, selon labels disponibles:

```logql
{container=~".*task-service.*"}
```

Difference avec Prometheus:
- Prometheus (PromQL) interroge des metriques numeriques time-series.
- Loki (LogQL) interroge des logs (texte/JSON), puis peut les transformer en metriques.
- PromQL est plus adapte au monitoring/alerting, LogQL au diagnostic detaille.


---

### 4) Erreur volontaire

**Question:** Déclencher une erreur volontairement (ex: créer une tâche sans `title`) et retrouver le log d'erreur correspondant dans Loki.

- Quelle requête utiliser pour filtrer ?

**Réponse:**

Requete LogQL utilisee pour retrouver le log correspondant:

```logql
{service="task-service"} |= "request failed"
```

Version plus precise:

```logql
{service="task-service"} | json | req.method="POST" | req.url="/tasks" | res.statusCode=400
```

Note: le message `"title is required"` est dans la reponse HTTP, alors que le log Pino contient surtout `msg="request failed"` avec les champs `req`/`res`.

![erreur](screenshots/erreur.png)
![erreur](screenshots/erreur2.png)


---

### 5) Requêtes LogQL avancées

**Question:** Écrire une requête LogQL qui affiche uniquement les logs de niveau `error` sur tous les services à la fois.  
Écrire une requête qui extrait et filtre sur le champ `statusCode` pour ne voir que les requêtes ayant retourné un `500`.

Comparer :
- Dans Prometheus : `http_requests_total{status="500"}`
- Dans Loki : comment obtenir l'équivalent en passant par les logs ?
- Entre ces deux approches, laquelle est la plus adaptée et pourquoi ?

**Réponse:**

Logs `error` tous services:

```logql
{job="containers", level="error"}
```

Filtrer les `500` via parsing JSON:

```logql
{job="containers"} | json | res.statusCode=500
```

Equivalent metrique (approximation) de `http_requests_total{status="500"}` dans Loki:

```logql
sum by (service) (
  count_over_time(
    {job="containers"} | json | res.statusCode=500 [5m]
  )
)
```

Comparaison:
- Prometheus: `http_requests_total{status="500"}` est natif, fiable et efficace pour alerting/SLO.
- Loki: permet aussi de compter les 500 a partir des logs, mais c'est plus couteux et moins robuste qu'une metrique dediee.

Conclusion:
- Pour mesurer et alerter, preferer Prometheus.
- Pour comprendre la cause detaillee d'une erreur, utiliser Loki.

---

### 6) Corrélation traces/logs

**Question:** Effectuer une requête POST `/api/tasks`. Dans Tempo, retrouver la trace correspondante et noter son `traceId`.

- Peut-on retrouver ce `traceId` dans les logs Loki ?
- Que faudrait-il configurer pour que ce soit automatique ?

**Réponse:**

Après un `POST /api/tasks`, la trace a été retrouvée dans Tempo.  
Exemple de `traceId` observe: `fe641fd35543aca4677ebb989d90275f`.

Oui, on peut retrouver ce `traceId` dans Loki, car les logs Pino contiennent `trace_id`:

```logql
{service="api-gateway"} | json | trace_id="fe641fd35543aca4677ebb989d90275f"
```

Pour rendre la correlation automatique (logs <-> traces) dans Grafana:
- garder `trace_id`/`span_id` dans les logs applicatifs (deja fait)
- parser ces champs dans Promtail
- configurer la datasource Loki avec `derivedFields` vers la datasource Tempo (lien "View trace" automatique).

![trace_id](screenshots/trace_id.png)


---

## Investigation incident

### 7) Pic d'erreurs

**Question:** Mettons que l'on observe un pic d'erreurs dans le dashboard Prometheus.

- Décrire la démarche pour investiguer : par où commencer, comment utiliser métriques, logs et traces ?

**Réponse:**

1. **Commencer par les metriques (Prometheus/Grafana)**
   - confirmer le pic (`5xx`, latence, debit)
   - identifier le service et la route impactes

2. **Passer aux logs (Loki)**
   - filtrer par service + fenetre temporelle + `level="error"`
   - identifier les messages dominants et codes de retour (`400/500`)

3. **Analyser les traces (Tempo)**
   - ouvrir des traces en echec sur la route concernee
   - localiser le maillon fautif dans la chaine de spans (gateway, service, DB, Redis)
   - inspecter attributs (`http.*`, `db.*`, status)

4. **Conclure et valider**
   - formuler hypothese cause racine
   - appliquer correctif
   - verifier retour a la normale sur metriques + baisse des logs erreur + traces saines

En resume:
- metriques = detection/quantification
- logs = contexte/cause
- traces = localisation precise dans le flux distribue