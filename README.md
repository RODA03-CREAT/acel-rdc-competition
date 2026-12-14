# Plateforme ACEL-RDC de compétition

Site indépendant pour le « Concours d’éloquence, slam et poésie — 2e édition Président Jean Mbo », organisé par l’Académie Congolaise d’Excellence et de Leadership (ACEL-RDC). L’application utilise React, TypeScript et Vite pour GitHub Pages, et Supabase pour Auth, PostgreSQL, stockage privé des photos et fonctions serveur.

## État de mise en service

L’interface, les migrations et la fonction de lecture publique sont préparées; ce dépôt ne contient aucun projet Supabase configuré. Sans `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY`, le site affiche cet état clairement et n’invente aucun candidat, résultat ou vote. Les votes M-Pesa restent manuels : le supporter paie lui-même, transmet sa preuve à l’organisation hors plateforme, puis un administrateur vérifie le paiement et crédite le compteur.

Les étapes de demi-finale et de finale ont des compteurs distincts. Aucune valeur n’est transférée automatiquement. L’import/export de preuves de paiement est volontairement absent : aucune preuve ne doit être déposée sur le site.

Le logo officiel affiché utilise bien le fichier JPG public fourni par l’ancien dépôt, mais il est actuellement chargé depuis son URL source et n’est pas encore copié comme binaire dans ce dépôt.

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
2. Installer le CLI Supabase, puis lier ce dépôt au projet : `npx supabase login`, `npx supabase link --project-ref <référence-du-projet>`.
3. Appliquer le schéma versionné : `npx supabase db push`. La migration crée les profils, les étapes indépendantes, les écritures immuables voix/billets, l’audit, le jury, les publications, les politiques RLS et le bucket privé des photos.
4. Dans les secrets des Edge Functions du projet Supabase, créer `RATE_LIMIT_SALT` avec une valeur aléatoire forte, conservée uniquement dans Supabase et le gestionnaire de mots de passe. Le runtime Supabase fournit `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` à la fonction; si le dashboard du projet demande de les configurer, ajouter ces valeurs uniquement dans les secrets Supabase. Ne les placer ni dans GitHub Pages ni dans les variables `VITE_*`.
5. Déployer l’endpoint public protégé par limitation serveur : `npx supabase functions deploy get-public-competition-data --no-verify-jwt`. La fonction limite à une requête/minute par navigateur et adresse réseau pseudonymisée par HMAC; la clé privée HMAC et la clé service-role restent côté serveur. Les appels directs du navigateur au RPC de lecture sont refusés.
6. Dans Supabase Auth, définir l’URL du site et les URL de redirection correspondant au site Pages et au développement local, puis activer l’envoi de courriels de confirmation selon la politique de l’organisateur.
7. Créer/inviter le compte administrateur **privément** depuis le dashboard Supabase Auth. Copier son UUID Auth, puis dans le SQL Editor exécuter, en remplaçant le marqueur localement :

   ```sql
   insert into public.user_roles (user_id, role)
   values ('<UUID_AUTH_DE_L_ADMIN>', 'admin');
   ```

   La base n’autorise qu’un seul rôle administrateur. Ne pas mettre le courriel privé de l’administrateur dans le dépôt, les variables, les journaux, les exemples ou les captures.
8. Sur GitHub, activer Pages avec **GitHub Actions** comme source et définir les variables de dépôt `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` depuis Supabase. Ce sont des paramètres publics; ne jamais définir la clé service-role dans Actions. Le workflow `.github/workflows/pages.yml` compile, teste et publie sur chaque push à `main`.

GitHub Pages ne publie la plateforme qu’après intégration du workflow dans `main` et activation du site dans les paramètres du dépôt. Les candidats et votes réels restent indisponibles jusqu’à la création et au raccordement de Supabase, la création de l’administrateur et le déploiement de l’Edge Function.

## Parcours et contrôles

- **Candidats** : inscription par courriel avec confirmation Auth; profil (nom, discipline, biographie, téléphone privé, photo) en attente d’approbation. Le numéro ACEL est attribué de façon unique à la première validation et demeure persistant. Les photos JPG/PNG/WebP sont décodées, limitées en résolution, redimensionnées et recompressées en JPEG avant envoi dans un bucket privé de 5 Mo.
- **Public** : profils approuvés, partage par lien/QR, compteurs, progrès vers 500 voix, points provisoires (/50), rang par discipline et compte à rebours. La note du jury reste masquée jusqu’à la publication explicite d’une version officielle.
- **Votes** : paiement M-Pesa en dehors de la plateforme au 081 516 9891 (titulaire indiqué : Jean Nkitabato), preuve envoyée par WhatsApp au 098 656 6076. Tarifs affichés : 1 voix = 500 FC; 10 = 3 000 FC; 25 = 5 000 FC; 150 = 20 000 FC; 500 = 100 000 FC. Après vérification, seul l’administrateur crédite des voix ou des billets pour un candidat et une étape.
- **Calcul** : voix `min(voix / 500 × 20, 20)`; billets `min(billets / 40 × 30, 30)`; jury collectif de 0 à 50; total officiel sur 100. Les compteurs bruts restent non plafonnés. Le serveur bloque les soldes négatifs et les références M-Pesa optionnelles sont uniques.
- - **Fermeture des votes** : définie par la période de l’étape et l’horaire individuel de prestation; les voix ferment côté base de données 15 minutes après la prestation, au plus tard à la clôture générale. Toute attribution exige un motif; une correction exceptionnelle après fermeture doit être cochée explicitement et laisse une trace avant/après.
- **Publications** : chaque publication crée une version officielle immuable, distincte pour chaque étape. Un départage est une décision admin justifiée, enregistrée et auditée.
- **Données** : aucun justificatif de paiement n’est stocké. Les courriels et téléphones ne sont fournis qu’au propriétaire du profil et à l’administration. Une candidature éliminée n’expose publiquement que son nom et son statut.

## Vérification

`npm test` couvre les calculs de score, leur plafonnement, les compteurs négatifs et les forfaits affichés. `npm run build` valide les types et produit le site statique. La migration SQL et l’Edge Function doivent également être appliquées et testées dans le projet Supabase réel avant la mise en service; aucune base de production n’est incluse dans ce dépôt.
