# Plateforme ACEL-RDC de compétition

Site indépendant pour le « Concours d’éloquence, slam et poésie — 2e édition Président Jean Mbo », organisé par l’Académie Congolaise d’Excellence et de Leadership (ACEL-RDC). L’application utilise React, TypeScript et Vite pour GitHub Pages, et Supabase pour Auth, PostgreSQL, stockage privé des photos et fonctions serveur.

## État de mise en service

Le projet Supabase ACEL, son schéma et ses deux Edge Functions sont déployés. Les paramètres publics du site sont configurés dans GitHub; la prochaine publication Pages est déclenchée par un push sur la branche par défaut. La base ne contient pas de candidats ou de votes fictifs. Les votes M-Pesa restent manuels : le supporter paie lui-même, transmet sa preuve à l’organisation hors plateforme, puis un administrateur vérifie le paiement et crédite le compteur.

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
2. Le schéma initial, le bucket privé et les fonctions serveur précédentes sont déjà déployés au projet ACEL `qvbrnruomyfyrbfluzwz`; les versions `20261214010000` et `20261214023000` sont enregistrées dans `supabase_migrations.schema_migrations`. Ne les rejouez pas manuellement.
3. La migration `20261214112000_candidate_self_service.sql` (édition autonome du profil et attribution auditée des numéros) est appliquée au projet ACEL et enregistrée comme version `20261214112000`. Ne la rejouez pas manuellement.

La migration `supabase/migrations/20261214132000_global_round_schedule.sql` est appliquée au projet ACEL et enregistrée comme version `20261214132000`. Elle rend la période de votes commune à tous les candidats d’une étape et exige que le courriel soit confirmé avant l’inscription d’un profil. Elle conserve les anciennes lignes de prestations individuelles sans les utiliser pour fermer les votes; ne la rejouez pas manuellement.

4. Pour déployer les Edge Functions sans transmettre de mot de passe ou de jeton dans le chat, créer un jeton Supabase à portée minimale `edge_functions_write`, `edge_functions_secrets_write` et `projects_read`, puis l’ajouter dans GitHub > Settings > Secrets and variables > Actions sous `SUPABASE_ACCESS_TOKEN`. Le secret aléatoire `RATE_LIMIT_SALT` est déjà généré et enregistré dans Actions; le workflow le synchronisera vers Supabase, sans l’inclure dans le dépôt. Le runtime Supabase fournit `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY`; ne jamais placer la clé service-role dans GitHub Pages ou dans une variable `VITE_*`.
5. Après avoir enregistré `SUPABASE_ACCESS_TOKEN`, lancer manuellement **Actions > Deploy Supabase Edge Functions > Run workflow** sur la branche par défaut. Le workflow configure `RATE_LIMIT_SALT`, déploie `get-public-competition-data` sans vérification JWT (endpoint public avec contrôle serveur) et déploie `process-candidate-photo` avec vérification JWT obligatoire.
6. Pour appliquer de futures migrations localement : installer le CLI, lier le projet avec `npx supabase link --project-ref qvbrnruomyfyrbfluzwz`, puis exécuter `npx supabase db push`. Le mot de passe de base est demandé localement; ne le transmettez pas dans le chat.
7. Dans Supabase Auth, définir l’URL du site (`https://roda03-creat.github.io/acel-rdc-competition/`) et les URL de redirection correspondant au site Pages et au développement local, puis activer l’envoi de courriels de confirmation selon la politique de l’organisateur.
8. Créer/inviter le compte administrateur **privément** depuis le dashboard Supabase Auth. Copier son UUID Auth, puis dans le SQL Editor exécuter, en remplaçant le marqueur localement :

   ```sql
   insert into public.user_roles (user_id, role)
   values ('<UUID_AUTH_DE_L_ADMIN>', 'admin');
   ```

   La base n’autorise qu’un seul rôle administrateur. Ne pas mettre le courriel privé de l’administrateur dans le dépôt, les variables, les journaux, les exemples ou les captures.
9. GitHub Pages est activé avec **GitHub Actions** comme source sur la branche par défaut `roda03-creat-plateforme-vote-acel`; le site est publié à <https://roda03-creat.github.io/acel-rdc-competition/>. Les variables publiques `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` sont configurées dans les paramètres du dépôt. Le workflow `.github/workflows/pages.yml` compile, teste et publie sur chaque push à cette branche.

Le site statique, les fonctions serveur et les migrations précédentes sont publiés. La migration `20261214132000_global_round_schedule.sql` est appliquée au projet Supabase et enregistrée dans `supabase_migrations.schema_migrations`. Aucun candidat ni vote fictif n’est présenté comme réel.

## Parcours et contrôles

- **Candidats** : inscription par courriel avec confirmation Auth et retour explicite vers le site; le serveur refuse également une candidature si l’adresse n’est pas confirmée. Le profil (nom, discipline, biographie, téléphone privé, photo) reste en attente d’approbation. Le candidat peut ensuite modifier son nom, sa biographie, son téléphone privé et sa photo. Il peut proposer un numéro à l’inscription; seul l’admin le vérifie et l’attribue comme numéro officiel unique, avec motif et audit. Le navigateur précompresse les photos pour le transfert; l’Edge Function revalide les signatures binaires et décode, limite à 40 mégapixels, redimensionne et réencode chaque JPG/PNG/WebP en JPEG avant écriture dans le bucket privé de 5 Mo.
- **Public** : profils approuvés, partage par lien/QR, points provisoires de voix (/20), billets (/30) et progression générale (/50), rang par discipline et compte à rebours. Le profil ne montre pas les nombres bruts de voix ni de billets. Le bouton **Voter** affiche les forfaits, les instructions M-Pesa manuel et prépare le message WhatsApp. La note du jury reste masquée jusqu’à la publication explicite d’une version officielle.
- **Votes** : paiement M-Pesa en dehors de la plateforme au 081 516 9891 (titulaire indiqué : Jean Nkitabato), preuve envoyée par WhatsApp au 098 656 6076. Tarifs affichés : 1 voix = 500 FC; 10 = 3 000 FC; 25 = 5 000 FC; 150 = 20 000 FC; 500 = 100 000 FC. Après vérification, seul l’administrateur crédite des voix ou des billets pour un candidat et une étape.
- **Calcul** : voix `min(voix / 500 × 20, 20)`; billets `min(billets / 40 × 30, 30)`; jury collectif de 0 à 50; total officiel sur 100. Les compteurs bruts restent non plafonnés. Le serveur bloque les soldes négatifs et les références M-Pesa optionnelles sont uniques.
- **Évolution** : graphiques cumulatifs horaires sur les 24 dernières heures, calculés à partir du ledger immuable voix/billets. Le solde au début de la période reprend les écritures antérieures; corrections et retraits sont reflétés.
- **Fermeture des votes** : une seule période d’ouverture et de clôture est définie par étape, et s’applique à tous les candidats de cette étape. Aucun horaire individuel n’est nécessaire. La base de données bloque les voix hors période; une correction exceptionnelle après clôture doit être cochée explicitement et laisse une trace avant/après. Les billets restent indépendants de la période de vote.
- **Publications** : chaque publication crée une version officielle immuable, distincte pour chaque étape. Un départage est une décision admin justifiée, enregistrée et auditée.
- **Données** : aucun justificatif de paiement n’est stocké. Les courriels et téléphones ne sont fournis qu’au propriétaire du profil et à l’administration. Une candidature éliminée n’expose publiquement que son nom et son statut.

## Vérification

`npm test` couvre les calculs de score, leur plafonnement, les compteurs négatifs et les forfaits affichés. `npm run build` valide les types et produit le site statique. Le schéma et les Edge Functions sont déployés sur le projet Supabase configuré; les parcours candidats et administrateur nécessitent encore la configuration Auth et l’attribution privée du rôle admin.
