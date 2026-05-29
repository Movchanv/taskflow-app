# REPORT PARTIE 4B

## Partie B - Stack d'observabilité

### Étape 1 — Via chart officiel

Commande exécutée pour inspecter le chart :

```bash
helm show chart prometheus-community/kube-prometheus-stack
```

## Réflexion théorique — Dépendances et composition

### 1) Helm peut-il garantir que si l'installation de Grafana échoue, Prometheus est également annulé ?

Par défaut, **non**, Helm ne garantit pas automatiquement un rollback global en cas d'échec partiel.  
Sans option spécifique, une installation peut laisser le release dans un état partiellement appliqué.

Pour garantir un comportement transactionnel côté release, il faut utiliser l'option :

- `--atomic` : en cas d'échec, Helm effectue un rollback (ou uninstall sur install initial) pour éviter de laisser un état intermédiaire.

`--atomic` est souvent utilisé avec :

- `--wait` : Helm attend que les ressources soient prêtes avant de considérer l'opération réussie ;
- `--timeout` : fixe la durée maximale d'attente.


### 2) Comment adapter les commandes `helm upgrade --install` et `helm install` pour garantir ce comportement ?

Il faut systématiquement ajouter les options de sûreté :

```bash
helm upgrade --install observability prometheus-community/kube-prometheus-stack \
  -n observability --create-namespace \
  --atomic --wait --timeout 10m
```

Et pour une installation simple :

```bash
helm install observability prometheus-community/kube-prometheus-stack \
  -n observability --create-namespace \
  --atomic --wait --timeout 10m
```

### 3) Question — Combien de fichiers écrits pour installer cette stack complète ?

**0 fichier YAML écrit** pour l'installation de la stack complète.

- en partie 1, il fallait écrire et maintenir de nombreux manifests Kubernetes à la main (Deployments, Services, ConfigMaps, Secrets, etc.) ;
- ici, une seule commande Helm installe un ensemble complet de composants via chart officiel et dépendances.


### 4) Combien de fichiers écrits pour installer cette stack complète ? Comparaison partie 1

Réponse : **0 fichier YAML écrit** pour l'installation initiale de la stack d'observabilité avec le chart officiel (hors fichiers optionnels de personnalisation).  
En partie 1, on avait dû écrire plusieurs manifests manuellement ; ici Helm orchestre les composants via dépendances en une commande.

### 5) Quel mécanisme permet à TaskFlow d'être accessible sur le port 80 sans port-forward ?

Le mécanisme est l'**Ingress NGINX** + le mapping de ports du cluster Kind :

- dans `k8s/kind-config.yaml`, le control-plane mappe `hostPort: 80` vers `containerPort: 80` ;
- dans `k8s/base/ingress.yaml`, un objet `Ingress` (classe `nginx`) route `/` vers `frontend` et `/api` vers `api-gateway`.

Donc le trafic entrant sur `http://localhost:80` est pris en charge par l'Ingress controller puis routé vers les services TaskFlow.

### 6) Pourquoi ce mécanisme ne fonctionne pas pour Grafana dans le namespace `monitoring` ?

Parce qu'aucune règle `Ingress` n'a été créée pour le service Grafana du namespace `monitoring`.  
Le chart installe bien un `Service` (`monitoring-grafana`), mais sans Ingress exposé sur l'entrypoint NGINX, il n'existe pas de route HTTP publique sur `localhost:80` vers Grafana.

### 7) Quelle modification faire (sans toucher au code de kube-prometheus-stack) pour exposer Grafana via `http://localhost/grafana` ?

Créer un **Ingress dédié** (dans `monitoring`) qui route le chemin `/grafana` vers le service `monitoring-grafana`, avec réécriture de chemin pour que Grafana reçoive `/`.

## Réflexion théorique — Surcharger les valeurs d'un chart tiers

Le fichier `helm/monitoring/values.monitoring.yaml` surcharge des valeurs non sensibles du chart (ex: dashboards sidecar, `grafana.ini.server.root_url`, rétention Prometheus et ressources).  
Le fichier `helm/monitoring/values.monitoring.secret.example.yaml` sert de modèle pour créer un fichier local `values.monitoring.secret.yaml` contenant les secrets (mot de passe admin Grafana, SMTP, etc.).

### 8) Pourquoi séparer les valeurs sensibles dans un fichier à part ? Comment passer les deux fichiers à Helm ?

On sépare pour éviter de commiter des secrets dans Git et pour faciliter la rotation/gestion des accès :

- `values.monitoring.yaml` reste versionné (configuration partagée) ;
- `values.monitoring.secret.yaml` reste local ou injecté via CI/CD secrets (non versionné).

Helm permet de passer plusieurs fichiers `--values`; ils sont fusionnés dans l'ordre (le dernier gagne en cas de collision) :

```bash
helm upgrade --install monitoring prometheus-community/kube-prometheus-stack \
  -n monitoring --create-namespace \
  -f ./helm/monitoring/values.monitoring.yaml \
  -f ./helm/monitoring/values.monitoring.secret.yaml
```

### 9) Différence entre `--values mon-fichier.yaml` et `--set grafana.adminPassword=admin`

- `--values` est préférable pour des configurations structurées, longues, versionnables et relisibles (plusieurs clés imbriquées).
- `--set` est pratique pour une petite surcharge ponctuelle (1-2 clés), souvent en CI.

En pratique :

- préférer `--values` pour la config standard d'environnement ;
- utiliser `--set`/`--set-string` pour override ponctuel ou injection d'un secret depuis variable d'environnement.

### 10) Réinstallation + ConfigMap dashboard 

Commande utilisée pour réinstaller avec les 2 fichiers de valeurs :

```bash
helm upgrade --install monitoring prometheus-community/kube-prometheus-stack \
  --namespace monitoring \
  --create-namespace \
  -f helm/monitoring/values.monitoring.yaml \
  -f helm/monitoring/values.monitoring.secret.yaml
```

Commande utilisée pour appliquer le dashboard ConfigMap :

```bash
kubectl apply -f helm/monitoring/templates/dashboard-configmap.yaml
```

Vérification côté cluster :

```bash
kubectl get configmap -n monitoring -l grafana_dashboard=1
```

Preuve terminal (`taskflow-dashboard` présent) :

![Preuve kubectl ConfigMap](screenshots/logs_kube.png)

Preuve Grafana (dashboards visibles dans l'interface) :

![Dashboards Grafana TaskFlow](screenshots/grafana_dashboards.png)

### 11) Pourquoi éviter de coller un gros JSON dashboard directement dans `data: |` d'un ConfigMap ?

Ce n'est pas scalable pour plusieurs dashboards :

- fichier template YAML très long et difficile à relire ;
- maintenance compliquée (diff Git bruyants, erreurs d'indentation, échappements) ;
- chaque nouveau dashboard oblige à modifier le template lui-même.

### 12) Fonction Helm utilisée pour charger automatiquement tous les `*.json`

La fonction clé est **`.Files.Glob`** (doc Helm), combinée ici avec **`.AsConfig`** pour remplir automatiquement la section `data` du ConfigMap.

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: taskflow-dashboard
  namespace: monitoring
  labels:
    grafana_dashboard: "1"
data:
{{ (.Files.Glob "dashboards/*.json").AsConfig | nindent 2 }}
```

### 13) UID datasource Prometheus : vérification et adaptation

Commande utilisée (API Grafana) :

```bash
curl http://admin:admin@localhost:3100/api/datasources | python3 -m json.tool
```

Vérification complémentaire effectuée depuis le cluster :

```bash
kubectl -n monitoring run curltmp --rm -i --restart=Never --image=curlimages/curl --command -- sh -c "curl -s -u admin:<password> http://monitoring-grafana/api/datasources"
```

### 14) Vérification du rendu template et réinstallation

Commande de vérification du template :

```bash
helm template monitoring ./helm/monitoring \
  -f helm/monitoring/values.monitoring.yaml \
  -f helm/monitoring/values.monitoring.secret.yaml \
  --show-only templates/dashboard-configmap.yaml
```

Réinstallation :

```bash
helm upgrade --install monitoring ./helm/monitoring \
  --namespace monitoring \
  -f helm/monitoring/values.monitoring.yaml \
  -f helm/monitoring/values.monitoring.secret.yaml
```

### 15) Vérifiez dans Prometheus que les cibles apparaissent : `http://localhost:9090/targets`

![Preuve Prometheus cibles](screenshots/targets.png)

### 16) Vérifiez que la règle est bien chargée sur `http://localhost:9091/rules` — elle doit apparaître en état OK.

![Preuve regle ](screenshots/rules.png)

### 17) Test de charge k6 et vérification Alertmanager

### Commande exécutée

```bash
k6 run scripts/load-test-realistic.js
```

Identifiants utilisés pour la connexion :
- `alice@taskflow.dev`
- `password123`

### Résultats k6 (terminal)

Checks validés :
- ✓ login 200
- ✓ tasks 200
- ✓ tasks response < 500ms
- ✓ create task 201
- ✓ notifs 200
- ✓ notifs response < 500ms

![Resultat dans terminal](screenshots/test_k6.png)

Le test de charge est **réussi fonctionnellement** : l'application supporte 50 VUs avec un parcours utilisateur complet sans erreur.

Point important pour l'alerte `HighP95Latency` :
- la règle Prometheus surveille le P95 de `task-service` avec seuil **> 500 ms** pendant **30 s** ;
- le test k6 montre un p(95) global ~104 ms ;
- donc l'alerte peut rester en état **OK/Pending**, ce qui est cohérent.

Pour déclencher volontairement l'alerte, il faudrait une charge plus agressive (104ms < 500ms).

### Vérification Alertmanager

```bash
kubectl port-forward -n monitoring svc/monitoring-kube-prometheus-alertmanager 9093:9093
```

Interface : `http://localhost:9093`

Attendu :
- si latence < seuil : pas d'alerte active `HighP95Latency` (normal) ;
- si latence > seuil : alerte visible en `Active/Firing`.

### Debug envoi email (Brevo)

Activation logs debug :

```bash
kubectl patch alertmanager monitoring-kube-prometheus-alertmanager \
  -n monitoring \
  --type='merge' \
  -p='{"spec":{"logLevel":"debug"}}'

kubectl logs -n monitoring -l app.kubernetes.io/name=alertmanager -f
```

Logs à rechercher :
- `msg="Notify success"` → email envoyé
- `msg="Error on notify"` → problème SMTP/config

Retour config normale:

```bash
kubectl patch alertmanager monitoring-kube-prometheus-alertmanager \
  -n monitoring \
  --type='json' \
  -p='[{"op": "remove", "path": "/spec/logLevel"}]'
```

---

## Réflexion théorique — Observer et comprendre le scaling

### 18) Dashboards Grafana pendant le test k6

**Question :** Regardez vos dashboards Grafana pendant le test. Quels services montrent une augmentation de latence ou d'erreurs sous charge ? Est-ce cohérent avec l'architecture de TaskFlow ?

**Réponse :**

Pendant `k6 run scripts/load-test-realistic.js`, le dashboard **TaskFlow - Services Overview** montre :

| Observation | Services concernés | Cohérence architecture |
|---|---|---|
| **Request Rate** en hausse | `api-gateway`, `user-service`, `task-service`, `notification-service` | **Oui** — chaque itération : login → tasks (×2) → notifications, tout passe par la gateway |
| **Latence p95/p99** | **`task-service`** et **`api-gateway`** les plus élevés ; `user-service` / `notification-service` plus modérés | **Oui** — charge métier dominante sur `task-service` (lecture + écriture + DB + Redis) |
| **Error Rate (5xx)** | Proche de **0** | **Oui** — aligné avec k6 (`http_req_failed: 0%`) |

Postgres et Redis ne sont pas des jobs Prometheus dans ce dashboard ; leur charge se voit via la latence `task-service` et les traces Tempo (SQL, `publish.task.created`).

![Résultat Grafana Latency](screenshots/grafana_latency.png)

---

### 19) Quels services scaler horizontalement ?

**Question :** TaskFlow est composé de api-gateway, task-service, user-service, notification-service, postgres, redis. Lesquels ont du sens à scaler horizontalement, et lesquels non ? Justifiez en vous appuyant sur vos observations.

**Réponse :**

| Service | Scaler horizontalement ? | Justification |
|---|---|---|
| **api-gateway** | **Oui** | Stateless ; premier point de contact — débit et latence gateway montent sous charge. |
| **task-service** | **Oui** (HPA en **production**) | Stateless HTTP ; le plus sollicité par k6 ; HPA désactivé en staging kind. |
| **user-service** | **Oui, priorité moindre** | 1 login/itération + pauses → pic plus faible que `task-service`. |
| **notification-service** | **Oui, avec nuance** | 1 GET/itération ; scale si volume de notifications augmente. |
| **postgres** | **Non** (pas comme un Deployment dupliqué) | Primary unique ; HA = réplicas lecture / failover managé, pas N pods identiques. |
| **redis** | **Limité** | Standalone dans le chart ; cluster/sentinel si besoin réel de scale Redis. |

---

### 20) Le HPA a-t-il amélioré les résultats ?

**Question :** Le HPA a-t-il amélioré les résultats par rapport à un déploiement sans HPA ? Comparez latence p95 et taux d'erreurs. Si le résultat vous surprend, expliquez pourquoi.

**Réponse :**

Tests sur kind ; HPA testé temporairement en staging puis **désactivé** (étape cloisonnement production).

| Métrique | Sans HPA (2 replicas fixes) | Avec HPA (2–5 pods, CPU 70 %) |
|---|---|---|
| p95 latence | ~100 ms | ~104 ms |
| Taux d'erreurs | 0 % | 0 % |
| Pods `task-service` | 2 | Souvent **resté à 2** (CPU ~6 %, sous seuil) |

**Pourquoi peu de différence :** le HPA n'ajoute des pods que si la **CPU moyenne** dépasse 70 %. La charge k6 n'a pas saturé le CPU → pas de scale-out → pas de gain mesurable. Ce n'est pas un bug : le HPA est un **régulateur**, pas un accélérateur permanent.

---

### 21) Nœud saturé — HPA, Cluster Autoscaler, Karpenter, kind

**Question :** Le HPA scale les pods — mais si le nœud n'a plus de ressources, que se passe-t-il ? Quel mécanisme (Cluster Autoscaler, Karpenter) scale les nœuds ? Pourrait-il résoudre le problème sur kind ?

**Réponse :**

1. Nouveaux pods **Pending** (`Insufficient cpu` / `memory`).
2. Le HPA veut plus de replicas mais ils ne démarrent pas → **pas de scaling effectif**.
3. Latence peut augmenter sur les pods existants.

| Mécanisme | Rôle | Sur **kind** ? |
|---|---|---|
| **Cluster Autoscaler** | Ajoute des nœuds cloud quand pods Pending | **Non** — pas d'ASG |
| **Karpenter** | Provisionne des nœuds à la demande (AWS…) | **Non** — pas de cloud |

Sur kind : capacité du nœud = **plafond dur**. En production cloud : **HPA** (pods) + **CA/Karpenter** (nœuds).

---

## Étape 6 — Cloisonner le HPA à la production

- **Staging** : `taskService.hpa.enabled: false`, `replicaCount: 2`
- **Production** : `hpa.enabled: true`, `minReplicas: 2`, `maxReplicas: 10`, `targetCPU: 70`

Le HPA (élasticité) et Alertmanager (notification) sont **complémentaires** : l'un agit sur le cluster, l'autre alerte l'équipe.

---

## Réflexion théorique — Choisir la bonne métrique de scaling

### 22) Le CPU pour un service HTTP ?

**Question :** Nous avons configuré le HPA sur le CPU. Est-ce la métrique la plus pertinente pour un service HTTP ? Donnez un exemple où le CPU est bas mais les utilisateurs subissent une dégradation.

**Réponse :**

**Non, pas à lui seul.** Le CPU est un proxy simple mais **décorrélé** de l'expérience utilisateur sur un service **I/O-bound**.

**Exemple :** Postgres saturé (locks, pool plein) → pods `task-service` en **attente SQL** → **latence élevée**, **CPU basse** (~6 % observée) → HPA ne scale pas, mais Grafana **Latency p95** peut dépasser **500 ms** (alerte `HighP95Latency`) et les utilisateurs sont impactés.

---

### 23) Combiner plusieurs métriques (autoscaling/v2)

**Question :** Le HPA v2 scale dès qu'**une** métrique dépasse son seuil. Avec quelles métriques Prometheus combineriez-vous le HPA et quels seuils (justifiez avec vos dashboards Grafana) ?

**Réponse :**

| Métrique | Type HPA | Seuil | Justification (Grafana) |
|---|---|---|---|
| CPU | `Resource` 70 % | **70 %** | HPA production actuel |
| P95 latence `http_request_duration_ms_bucket` | Custom (`Pods`) | **500 ms**/pod | Panneau Latency p95 + alerte ; ~100 ms en nominal |
| Débit `http_requests_total` | Custom (`Pods`) | **~20 req/s**/pod | Request Rate : ~40 req/s global / 2 pods au pic k6 |
| Ratio 5xx | Custom | **> 1 %** | Error Rate ; ~0 % en nominal |

Le HPA déclenche au **premier** seuil dépassé (logique **OR**).

---

### 24) Composant manquant sur le cluster

**Question :** Cette configuration multi-métriques ne fonctionnerait pas directement sur votre cluster. Quel composant manque-t-il, et pourquoi ?

**Réponse :**

**Composant manquant : [Prometheus Adapter](https://github.com/kubernetes-sigs/prometheus-adapter).**

- **Metrics Server** → CPU/RAM uniquement (`metrics.k8s.io`) — **présent**
- **Prometheus** → scrape `/metrics` — **présent**
- **Prometheus Adapter** → expose PromQL en **`custom.metrics.k8s.io`** pour le HPA — **absent**

Sans adapter, le HPA ne peut pas lire `http_request_duration_ms_*` ni `http_requests_total` : métriques visibles dans **Grafana/Alertmanager** seulement, pas dans le contrôleur HPA.

```bash
kubectl get --raw "/apis/custom.metrics.k8s.io/v1beta1"
# → erreur : API non disponible
```

---

## Étape 8 — Haute disponibilité et résilience

Le HPA gère l'**élasticité** ; la **HA** repose sur **`replicaCount ≥ 2`** + Service + probes + Deployment controller.

### Vérification staging

```bash
kubectl get deployments -n staging
```

| Deployment | REPLICAS | READY |
|---|---|---|
| api-gateway | 2 | 2/2 |
| user-service | 2 | 2/2 |
| task-service | 2 | 2/2 |
| notification-service | 2 | 2/2 |
| frontend | 2 | 2/2 |

### Simulation de panne sous charge

```bash
# Terminal 1
kubectl port-forward -n monitoring svc/monitoring-grafana 3100:80

# Terminal 2
k6 run -e BASE_URL=http://localhost:3000 scripts/load-test-realistic.js

# Terminal 3 (pendant le pic 50 VUs)
kubectl delete pod -n staging -l app=api-gateway --wait=false
kubectl get pods -n staging -l app=api-gateway -w
```

**Observation réelle :** panneau **Error Rate (5xx)** en **No data** (aucun 5xx) — le 2ᵉ pod a absorbé le trafic ; possible **pic de latence** sur `api-gateway`.

![Grafana latency pendant failover](screenshots/grafana_latency.png)

---

## Réflexion théorique — Élasticité vs haute disponibilité

### 25) Différence élasticité / HA — le HPA contribue-t-il aux deux ?

**Question :** Quelle différence faites-vous entre élasticité (scaling automatique selon la charge) et haute disponibilité (tolérance aux pannes) ? Le HPA contribue-t-il aux deux ?

**Réponse :**

| | **Élasticité** | **Haute disponibilité (HA)** |
|---|---|---|
| Objectif | Adapter la **capacité** à la charge | Rester **disponible** si un composant tombe |
| Exemple TaskFlow | HPA prod sur `task-service` (2–10 pods, CPU 70 %) | `replicaCount: 2` sur `api-gateway` |

- **HPA → élasticité : oui** (rôle principal).
- **HPA → HA : partiellement** — `minReplicas: 2` aide, mais scale à 1 détruit la HA ; le HPA ne **recrée pas** un pod mort (c'est le **Deployment controller**).

---

### 26) `replicaCount: 2` vs `1` sur api-gateway

**Question :** Avec `replicaCount: 2` sur api-gateway, que se passe-t-il si un pod crashe ? Comparez avec `replicaCount: 1`.

**Réponse :**

**Avec 2 replicas :** le Service route vers le pod restant `Ready` ; le Deployment recrée le pod manquant ; observation : souvent **pas de 5xx** (No data sur Error Rate), parfois pic de **latence**.

**Avec 1 replica :** plus aucun endpoint `Ready` pendant le redémarrage → **coupure API** (connexion refusée / 502) jusqu'au nouveau pod.

| | `replicaCount: 1` | `replicaCount: 2` |
|---|---|---|
| Panne d'un pod | Indisponibilité probable | Service maintenu (~50 % capacité gateway) |

---

### 27) Quel composant maintient le nombre de replicas ?

**Question :** Kubernetes garantit que le nombre de replicas souhaité est toujours maintenu. Quel composant est responsable de cette réconciliation ?

**Réponse :**

Le **Deployment controller** (dans `kube-controller-manager`) :

- `Deployment` → `ReplicaSet` → `Pods`
- Si pod supprimé ou crash : `readyReplicas < spec.replicas` → **nouveau pod créé**
- Le **HPA** modifie `spec.replicas` ; le Deployment controller **applique** ce nombre

Compléments : **kube-scheduler** (placement), **kubelet** (probes `Ready`), **Service/Endpoints** (routage vers pods sains).

---

### 28) Le staging garantit-il la HA ? Conditions production ?

**Question :** Votre déploiement actuel en staging garantit-il la haute disponibilité ? Quelles conditions pour la garantir en production ?

**Réponse :**

**Staging — HA partielle, pas complète :**

| Critère | Staging | Limite |
|---|---|---|
| 2 replicas services HTTP | Oui | Panne d'**un** pod OK |
| Service + Ingress + probes | Oui | — |
| Postgres / Redis | 1 instance | **SPOF** données |
| Multi-AZ / anti-affinité | Faible sur kind | Panne **nœud** = risque global |
| HPA | Désactivé | Élasticité = prod uniquement |

**Production — conditions pour une vraie HA :**

1. `replicaCount` ou `minReplicas` **≥ 2** sur services stateless critiques
2. **Anti-affinité** / **multi-AZ**
3. Postgres managé + failover ; Redis HA si critique
4. **HPA** + **Cluster Autoscaler** ou **Karpenter**
5. Load balancer redondé, alerting (latence, 5xx, `up==0`), tests chaos (`delete pod`)
6. Le pod survivant doit encaisser la charge seul (capacity planning)
