# Virement CCP / BaridiMob (DZD, Algérie)

Paiement manuel pour les commandes livrées en Algérie, sans carte Stripe.

## Flux

1. Le checkout propose **CCP / BaridiMob** uniquement lorsque la devise de la
   boutique est `dzd` et que le propriétaire a activé le virement dans
   `/admin` → Réglages (banque, titulaire, CCP, RIP, WhatsApp).
2. La case « J'accepte les conditions… » doit être cochée : elle débloque
   « Valider et payer par virement ».
3. Le pays Algérie affiche wilaya → daïra → commune (jeu de données local
   `public/js/algeria.js`, codes postaux inclus). L'adresse exacte, la commune
   et le code postal sont envoyés au serveur.
4. `POST /api/checkout` avec `payment_method: 'ccp'` crée la commande
   `pending` (`payment_flow = 'ccp_transfer'`) **sans session Stripe et sans
   réserver le stock**. La réponse contient le numéro, le jeton privé et
   `/transfer.html?order=…&token=…`.
5. Le client copie le montant exact, le compte CCP/RIP et la référence, fait le
   virement, puis envoie son reçu (image ou PDF ≤ 3 Mo) sur la page de suivi.
   Il peut annuler tant que le virement n'est pas vérifié.
6. L'admin vérifie le reçu : `ccp_verify_transfer` réserve le stock (même ordre
   de verrouillage que `reserve_order`, catalogue supprimé refusé) puis passe
   la commande en `paid`. Si le stock manque, la commande est payée avec
   `stock_issue = true` et l'admin la contrôle.

La carte bancaire reste le flux Stripe habituel pour `eur`/`usd`. En `dzd`,
toute tentative de paiement carte est refusée (`payment_method_required`).

## Endpoints

- `GET /api/config` expose `transfer` (activé, banque, titulaire, CCP, RIP,
  WhatsApp).
- `GET /api/orders?manual=HN-…&token=…` renvoie une commande de virement
  minimale + `has_receipt` + les réglages de virement. Un client authentifié
  propriétaire peut l'utiliser sans jeton.
- `POST /api/transfer` (`report` / `cancel`) exige le numéro + jeton **ou** la
  session propriétaire, avec limitation de débit. Le reçu est stocké dans la
  table privée `order_transfer_receipts` : lecture réservée à l'admin
  authentifié.

## Base de données (exécution propriétaire)

`supabase/migration_ccp_transfer.sql` doit être exécuté par le propriétaire
avant publication. Il étend les contraintes `payment_flow` / `status`, ajoute
les colonnes de suivi, crée `order_transfer_receipts` et les RPC
`transfer_orders_schema_version()`, `ccp_report_transfer`,
`ccp_cancel_order`, `ccp_verify_transfer`. Le build local ne teste pas la
base ; valider le parcours complet sur une base isolée.

## Emails et documents

Aucun email automatique n'est envoyé à la création d'une commande de virement.
Le propriétaire traite la confirmation depuis l'admin après vérification du
reçu. Les montants sont formatés en `DA` (DZD) côté checkout, page de virement,
compte client et admin.
