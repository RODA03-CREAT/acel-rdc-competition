# Plateforme ACEL-RDC de compétition

Site indépendant pour le « Concours d’éloquence, slam et poésie — 2e édition Président Jean Mbo », organisé par l’Académie Congolaise d’Excellence et de Leadership (ACEL-RDC). L’application utilise React, TypeScript et Vite pour GitHub Pages, et Supabase pour Auth, PostgreSQL, stockage privé des photos et fonctions serveur.

## État de mise en service

L’interface, les migrations et la fonction de lecture publique sont préparées; ce dépôt ne contient aucun projet Supabase configuré. Sans `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY`, le site affiche cet état clairement et n’invente aucun candidat, résultat ou vote. Les votes M-Pesa restent manuels : le supporter paie lui-même, transmet sa preuve à l’organisation hors plateforme, puis un administrateur vérifie le paiement et crédite le compteur.

Les étapes de demi-finale et de finale ont des compteurs distincts. Aucune valeur n’est transférée automatiquement. L’import/export de preuves de paiement est volontairement absent : aucune preuve ne doit être déposée sur le site.

Le logo officiel ACEL-RDC est inclus dans `public/acel-rdc-logo.jpg` et chargé localement, sans dépendance au dépôt source.

## Développement local

Prérequis : Node.js 22 ou supérieur et npm.

```sh
npm ci
npm run dev
npm test
npm run build
```

Pour un aperçu local connecté à un projet de développement Supabase, copier `.env.example` vers `.env.local` et y définir uniquement l’URL du projet et sa clé `anon`/publishable. Ces deux valeurs sont publiques et l’autorisation repose sur Auth, RLS et les RPC du serveur. Ne jamais utiliser une clé `service_role` dans `VITE_*`, un fichier suivi par Git, le navigateur ou un exemple.

## Créer et raccorder Supabase

1. Créer un projet Supabase dans le compte de l’organisateur. Conserver le mot de passe de base et toutes les clés secrètes dans un gestionnaire privé; ne pas les envoyer dans le chat.
2. Le schéma initial et le bucket privé ont déjà été appliqués au projet ACEL `qvbrnruomyfyrbfluzwz` depuis le SQL Editor Supabase; les versions `20261214010000` et `20261214023000` sont enregistrées dans `supabase_migrations.schema_migrations`. Ne les rejouez pas manuellement.
3. Pour déployer les Edge Functions sans transmettre de mot de passe ou de jeton dans le chat, créer un jeton Supabase à portée minimale `edge_functions_write`, `edge_functions_secrets_write` et `projects_read`, puis l’ajouter dans GitHub > Settings > Secrets and variables > Actions sous `SUPABASE_ACCESS_TOKEN`. Le secret aléatoire `RATE_LIMIT_SALT` est déjà généré et enregistré dans Actions; le workflow le synchronisera vers Supabase, sans l’inclure dans le dépôt. Le runtime Supabase fournit `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY`; ne jamais placer la clé service-role dans GitHub Pages ou dans une variable `VITE_*`.
4. Après avoir enregistré `SUPABASE_ACCESS_TOKEN`, lancer manuellement **Actions > Deploy Supabase Edge Functions > Run workflow** sur la branche par défaut. Le workflow configure `RATE_LIMIT_SALT`, déploie `get-public-competition-data` sans vérification JWT (endpoint public avec contrôle serveur) et déploie `process-candidate-photo` avec vérification JWT obligatoire.
5. Pour appliquer de futures migrations localement : installer le CLI, lier le projet avec `npx supabase link --project-ref qvbrnruomyfyrbfluzwz`, puis exécuter `npx supabase db push`. Le mot de passe de base est demandé localement; ne le transmettez pas dans le chat.
6. Dans Supabase Auth, définir l’URL du site et les URL de redirection correspondant au site Pages et au développement local, puis activer l’envoi de courriels de confirmation selon la politique de l’organisateur.
7. Créer/inviter le compte administrateur **privément** depuis le dashboard Supabase Auth. Copier son UUID Auth, puis dans le SQL Editor exécuter, en remplaçant le marqueur localement :
7. Dans Supabase Auth, définir l’URL du site et les URL de redirection correspondant au site Pages et au développement local, puis activer l’envoi de courriels de confirmation selon la politique de l’organisateur.
8. Créer/inviter le compte administrateur **privément** depuis le dashboard Supabase Auth. Copier son UUID Auth, puis dans le SQL Editor exécuter, en remplaçant le marqueur localement :

   ```sql
   insert into public.user_roles (user_id, role)
   values ('<UUID_AUTH_DE_L_ADMIN>', 'admin');
   ```

   La base n’autorise qu’un seul rôle administrateur. Ne pas mettre le courriel privé de l’administrateur dans le dépôt, les variables, les journaux, les exemples ou les captures.
8. GitHub Pages est activé avec **GitHub Actions** comme source sur la branche par défaut `roda03-creat-plateforme-vote-acel`; le site est publié à <https://roda03-creat.github.io/acel-rdc-competition/>. Définir les variables de dépôt `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` depuis Supabase. Ce sont des paramètres publics; ne jamais définir la clé service-role dans Actions. Le workflow `.github/workflows/pages.yml` compile, teste et publie sur chaque push à cette branche.

La page statique est en ligne. Le projet Supabase et son schéma sont créés; restent le secret `SUPABASE_ACCESS_TOKEN`, le déploiement des Edge Functions, les variables Pages, la configuration Auth et l’attribution privée du rôle administrateur. Jusque-là, les parcours réels ne sont pas encore prêts; aucun candidat ni vote fictif n’est présenté comme réel.

## Parcours et contrôles

- **Candidats** : inscription par courriel avec confirmation Auth; profil (nom, discipline, biographie, téléphone privé, photo) en attente d’approbation. Le numéro ACEL est attribué de façon unique à la première validation et demeure persistant. Le navigateur précompresse les photos pour le transfert; l’Edge Function revalide les signatures binaires et décode, limite à 40 mégapixels, redimensionne et réencode chaque JPG/PNG/WebP en JPEG avant écriture dans le bucket privé de 5 Mo. L’intégrité des images et le stockage ne peuvent être validés en production qu’après raccordement et déploiement Supabase.
- **Public** : profils approuvés, partage par lien/QR, compteurs, progrès vers 500 voix, points provisoires (/50), rang par discipline et compte à rebours. La note du jury reste masquée jusqu’à la publication explicite d’une version officielle.
- **Votes** : paiement M-Pesa en dehors de la plateforme au 081 516 9891 (titulaire indiqué : Jean Nkitabato), preuve envoyée par WhatsApp au 098 656 6076. Tarifs affichés : 1 voix = 500 FC; 10 = 3 000 FC; 25 = 5 000 FC; 150 = 20 000 FC; 500 = 100 000 FC. Après vérification, seul l’administrateur crédite des voix ou des billets pour un candidat et une étape.
- **Calcul** : voix `min(voix / 500 × 20, 20)`; billets `min(billets / 40 × 30, 30)`; jury collectif de 0 à 50; total officiel sur 100. Les compteurs bruts restent non plafonnés. Le serveur bloque les soldes négatifs et les références M-Pesa optionnelles sont uniques.
- **Évolution** : graphiques cumulatifs horaires sur les 24 dernières heures, calculés à partir du ledger immuable voix/billets. Le solde au début de la période reprend les écritures antérieures; corrections et retraits sont reflétés.
- **Fermeture des votes** : définie par la période de l’étape et l’horaire individuel de prestation; les voix ferment côté base de données 15 minutes après la prestation, au plus tard à la clôture générale. Toute attribution exige un motif; une correction exceptionnelle après fermeture doit être cochée explicitement et laisse une trace avant/après.
- **Publications** : chaque publication crée une version officielle immuable, distincte pour chaque étape. Un départage est une décision admin justifiée, enregistrée et auditée.
- **Données** : aucun justificatif de paiement n’est stocké. Les courriels et téléphones ne sont fournis qu’au propriétaire du profil et à l’administration. Une candidature éliminée n’expose publiquement que son nom et son statut.

## Vérification

`npm test` couvre les calculs de score, leur plafonnement, les compteurs négatifs et les forfaits affichés. `npm run build` valide les types et produit le site statique. La migration SQL et l’Edge Function doivent également être appliquées et testées dans le projet Supabase réel avant la mise en service; aucune base de production n’est incluse dans ce dépôt.
