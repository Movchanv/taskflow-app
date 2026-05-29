# REPORT PARTIE 4A

## Réflexion théorique

### 1) Comment Helm résout-il le problème de répétition vu dans la dernière partie du TP ? Quel fichier joue le rôle central dans un chart Helm ?

Helm résout le problème de répétition en transformant les manifestes Kubernetes statiques en templates paramétrables.  
Au lieu de copier-coller plusieurs fichiers presque identiques pour chaque service ou environnement, on définit une seule structure de ressources (Deployment, Service, Ingress, etc.) puis on injecte des valeurs différentes (image, ports, ressources, variables d'environnement, nombre de replicas) via des fichiers de configuration.

Le fichier central d'un chart Helm est `values.yaml`, car c'est lui qui porte les paramètres utilisés par les templates.  
Le fichier `Chart.yaml` est également essentiel (métadonnées du chart), mais dans la logique de suppression de la répétition, `values.yaml` est le point clé.

### 2) À partir de quel niveau de complexité Helm devient-il indispensable plutôt que simplement utile ? Justifiez.

Helm devient rapidement indispensable dès qu'on dépasse un projet "simple", par exemple :

- plus de 3 à 5 services déployés ensemble ;
- au moins 2 environnements (staging + production), idéalement 3 (dev/staging/prod) ;
- des configurations qui diffèrent par environnement (images, secrets, ingress, autoscaling, ressources).

Pourquoi ce seuil ?  
Parce qu'à ce niveau, gérer des YAML manuels devient coûteux : duplication, dérive entre environnements, risque d'oubli lors des mises à jour, et difficulté à versionner proprement les déploiements.  

### 3) Pourquoi Redis se prête bien à un chart officiel, alors que PostgreSQL est resté en template maison ?

Un chart officiel est très adapté quand le composant est standard, avec une configuration majoritairement "infrastructure", peu de logique métier spécifique, et des besoins couverts par les options du chart.

Redis correspond bien à ce cas :

- usage classique (cache/pub-sub) sans personnalisation profonde du moteur ;
- paramètres attendus déjà fournis par le chart Bitnami (mode standalone/replication, auth, ressources, persistence) ;
- bénéfice immédiat de maintenance (mises à jour, bonnes pratiques, templates testés par la communauté).

On a conservé un template maison pour PostgreSQL car, la base n'est pas seulement "un conteneur PostgreSQL" : elle embarque une initialisation SQL. Le manifeste actuel inclut un `ConfigMap` `postgres-initdb` avec `init.sql`, directement monté dans `/docker-entrypoint-initdb.d`. Cette logique est fortement liée à notre application.

### 4) Deux éléments de la config PostgreSQL actuelle qui rendent une migration Bitnami coûteuse

1. **Le script d'initialisation SQL applicatif intégré au template**  
   Notre chart maison contient un `init.sql` complet (schéma + seed) dans le template `postgres.yaml`. Migrer vers Bitnami implique de rebrancher proprement cette initialisation via les mécanismes Bitnami (init scripts/extra volumes), de valider le comportement au premier démarrage et d'éviter les régressions.

2. **Le couplage actuel des credentials et de la chaîne de connexion**  
   Les services applicatifs utilisent une URL construite autour du service `postgres` et des clés de secret actuelles (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`). Le chart Bitnami introduit ses propres conventions de noms/secret/service ; il faudrait donc réaligner les références dans les templates applicatifs (env, secrets, potentiellement nom de service), tester tous les consommateurs, et sécuriser la compatibilité entre environnements.

### 5) Comment déployer avec des valeurs sensibles sans les commiter ? Pourquoi est-ce plus sûr qu'un `values.production.yaml` versionné ?

La solution recommandée est de sortir les secrets des fichiers Git et de les injecter au déploiement depuis une source de secrets externe :

- variables d'environnement locales/CI ;
- secrets du pipeline (GitHub Secrets) ;
- ou mieux, un secret manager (Vault, AWS Secrets Manager, Azure Key Vault, GCP Secret Manager).

Exemple simple avec Helm :

- garder dans Git uniquement les valeurs non sensibles ;
- passer les sensibles à l'exécution avec `--set-string` (ou via un fichier temporaire non versionné).

Cette approche est plus sûre que des secrets dans `values.production.yaml`, même en dépôt privé, car :

- un dépôt privé n'empêche pas les fuites (compte compromis, mauvais partage, fork, backup exposé) ;
- l'historique Git conserve les anciennes valeurs même après suppression ;
- la rotation des secrets est plus simple quand ils sont centralisés hors Git ;
- les accès peuvent être audités et limités par rôle (RBAC/IAM).

### 6) Que résout `helm-secrets` que cette solution ne résout pas ? Quand devient-il nécessaire ?

Notre solution "injection au runtime" évite de stocker les secrets en clair dans Git, mais ne couvre pas tous les cas où l'équipe veut versionner un fichier de valeurs complet.

`helm-secrets` résout ce besoin : il permet de commiter un fichier de valeurs chiffré (par GPG/KMS), puis de le déchiffrer uniquement au moment du `helm upgrade`.  
On garde donc le confort du versioning des valeurs d'environnement sans exposer les secrets en clair.

Il devient particulièrement nécessaire quand :

- plusieurs personnes/équipes doivent partager des valeurs sensibles versionnées ;
- on veut tracer les changements de secrets par MR/PR ;
- on opère plusieurs environnements avec des fichiers `values` riches et structurés ;
- on a une politique sécurité imposant chiffrement au repos dans le dépôt.

### 7) GitHub Actions : comment passer `$POSTGRES_PASSWORD` à `helm upgrade` sans l'afficher en clair dans les logs ?

Il faut stocker le mot de passe dans `GitHub Secrets` (ex: `POSTGRES_PASSWORD`) puis l'injecter dans la commande Helm via une variable d'environnement, en évitant tout `echo` de la valeur.

Exemple :

```yaml
- name: Deploy with Helm
  env:
    POSTGRES_PASSWORD: ${{ secrets.POSTGRES_PASSWORD }}
    JWT_SECRET: ${{ secrets.JWT_SECRET }}
  run: |
    helm upgrade --install taskflow ./helm/taskflow \
      --namespace production --create-namespace \
      -f ./helm/taskflow/values.production.yaml \
      --set-string postgres.password="$POSTGRES_PASSWORD" \
      --set-string jwtSecret="$JWT_SECRET"
```

### 8) Que se passe-t-il si une variable référencée dans un template n'a pas de valeur correspondante dans `values.yaml` ?

Par défaut, Helm ne bloque pas toujours le rendu : une valeur manquante est souvent rendue vide, ce qui peut produire un YAML valide mais une configuration incorrecte.

Vérification faite sur `task-service` :

- commande de test : `helm template ... --set jwtSecret=null --show-only templates/task-service.yaml`
- résultat observé : la variable d'environnement `JWT_SECRET` est rendue avec `value:` vide.

Conséquence : le chart peut s'installer, mais l'application peut échouer au runtime (erreur d'auth, crash, comportement non conforme).  
Pour éviter cela, il faut valider explicitement les valeurs critiques (ex: `required` dans les templates, schéma `values.schema.json`, contrôles CI).

### 9) Différences structurelles entre `helm template` (task-service) et `k8s/base/task-service/deployment.yaml` de la partie 1

Différences observées :

- le rendu Helm inclut à la fois le `Deployment` et le `Service` dans le même template, alors que la partie 1 séparait les ressources ;
- le manifeste Helm injecte les valeurs dynamiquement (`replicas`, `image`, `resources`, secrets) via `values.yaml`, alors que le fichier de la partie 1 est statique ;
- dans le YAML de la partie 1, une partie de la config passe par `envFrom` + `Secret` (`valueFrom.secretKeyRef`), tandis que dans le template Helm actuel plusieurs variables sont directement construites dans le `Deployment` ;
- Helm ajoute des éléments liés au release/namespace (`.Release.Namespace`) et standardise le déploiement multi-environnements.

Ces différences existent car les objectifs ne sont pas les mêmes :

- en partie 1 : écrire des manifests Kubernetes explicites, lisibles, "à la main" ;
- avec Helm : industrialiser le déploiement (réutilisation, paramétrage, promotion dev/staging/prod, upgrades reproductibles).

### 10) Étape 4 — Tester une mise à jour (prévisualisation, application, rollback)

Plugin identifié et installé pour prévisualiser un `helm upgrade` : **helm-diff**.

Commandes utilisées :

```bash
helm plugin install https://github.com/databus23/helm-diff --verify=false
helm diff upgrade taskflow ./helm/taskflow \
  --namespace staging \
  --values ./helm/taskflow/values.yaml \
  --set notificationService.replicaCount=2
```

Modification demandée ("rajouter une instance au service de notification") :

- fichier modifié : `helm/taskflow/values.yaml`
- changement : `notificationService.replicaCount: 1` -> `2`

Sortie clé de la prévisualisation (`helm diff upgrade`) :

```text
staging, notification-service, Deployment (apps) has changed:
-   replicas: 1
+   replicas: 2
```

Application et observation :

```bash
helm upgrade taskflow ./helm/taskflow \
  --namespace staging \
  --values ./helm/taskflow/values.yaml
```

Puis observation continue des pods (équivalent de `watch kubectl get pods -n staging -o wide`) : un nouveau pod `notification-service` apparaît en `ContainerCreating` puis passe `Running`, pendant que l'ancien reste disponible, ce qui illustre le rolling update sans coupure brutale.

Rollback testé :

```bash
helm rollback taskflow 1 -n staging
helm history taskflow -n staging
```

Historique observé :

- `REVISION 1`: Install complete
- `REVISION 2`: Upgrade complete
- `REVISION 3`: Rollback to 1 (deployed)

### 11) Dans quel scénario `helm diff` est le plus critique : `replicaCount` ou `image.<service>.tag` ?

L'outil est plus critique sur un changement de `image.<service>.tag`.

Pourquoi :

- un changement de `replicaCount` est en général un scale horizontal prévisible (même image, même config) ;
- un changement de tag d'image remplace le binaire exécuté : risque fonctionnel, régression, incompatibilité, migration manquante, erreurs de démarrage ;
- en rolling update, Kubernetes fait coexister ancien et nouveau pods : si la nouvelle image est mauvaise, le rollout peut se bloquer, dégrader le service, ou nécessiter un rollback rapide.

`helm diff` permet alors de vérifier précisément quelles ressources/champs changent avant l'upgrade, et d'éviter un déploiement risqué "par surprise".

### 12) Réflexion théorique — Historique des déploiements

**Décrivez ce que vous avez vu avec `watch kubectl get pods -n staging -o wide`.**  
Lors de l'upgrade, les pods non concernés restent stables. Pour `notification-service`, un nouveau pod est créé (d'abord `ContainerCreating`), l'ancien pod reste `Running` pendant la transition, puis la convergence se fait vers l'état désiré. C'est le comportement attendu d'un rolling update : progression incrémentale, pas de suppression immédiate de tous les anciens pods.

**Quelle information dans `helm history` est absente de `kubectl rollout history` et pourquoi est-elle critique ?**  
`helm history` donne une vision *release* multi-ressources avec numéro de révision Helm, statut global (`deployed/superseded/failed`) et description (`Install complete`, `Upgrade complete`, `Rollback to X`).  
`kubectl rollout history` est centré sur un Deployment unique. Il ne capture pas l'état transactionnel de l'ensemble du chart (plusieurs Deployments, Services, ConfigMaps, Secrets) ni la notion de release versionnée. En production, cette vue globale est critique pour auditer et restaurer exactement un état applicatif cohérent.

**Différence fondamentale entre `helm rollback taskflow 1` et `kubectl rollout undo deployment/task-service` ?**  
`helm rollback` restaure une **révision complète de release** : toutes les ressources Helm reviennent à l'état de la révision cible (Deployments, Services, ConfigMaps, etc.).  
`kubectl rollout undo` ne revient en arrière que sur **un Deployment**. Si le changement initial touchait plusieurs objets, on risque un état partiellement rollbacké (incohérent), ce qui est dangereux pour une application multi-services.
