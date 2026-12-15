# Catalogue photo à préparer dans l’admin

- 8 modèles regroupés par coupe, avec leurs descriptions FR/EN/AR.
- 28 variantes de coloris, toutes en **Taille unique**, conseil **du 36 au 46** fourni par le propriétaire.
- 53 copies de photos sélectionnées, optimisées en WebP sans recadrage.
- Prix et quantités initiaux **provisoires**, fixés dans `catalogue.json` et `recapitulatif.csv`.
- Création en **brouillon**, pour modification avant mise en ligne.

Ouvrir `apercu.html` pour voir les fiches et les photos classées par modèle et couleur. `recapitulatif.csv` se lit dans Excel. `catalogue.json` contient les données de l’import. Les champs de composition, entretien et mesures restent à renseigner à partir des informations produit.

## Import

Double-cliquer `importer.cmd`, puis saisir le mot de passe de l’admin dans la console locale. La saisie est masquée ; le mot de passe et la session ne sont pas enregistrés dans le projet. L’import passe par les actions normales de l’admin pour uploader les photos et créer les fiches.

Les ensembles sont rangés dans la catégorie existante **Hauts**, avec un nom de fiche « Ensemble » ; les vestes, blazers, capes et gilets dans **Vestes**, les pantalons dans **Pantalons**. Aucune nouvelle catégorie SQL n’est nécessaire.

Les photos sont associées au coloris dans la galerie, ce qui permet à la fiche produit de sélectionner les bonnes vues. Les vêtements, accessoires ou chaussures utilisés pour la mise en scène ne sont pas créés comme articles séparés.

L’import conserve les URL déjà uploadées dans `import-checkpoint.json`. Une relance du même fichier reconnaît les références déjà complètes et ne réinitialise pas leurs prix ou leurs quantités. Une fiche personnalisée ou publiée mais incomplète est arrêtée pour vérification, plutôt qu’écrasée. Les copies d’origine du dossier fourni restent référencées dans le manifest.

Une fois terminé : **Admin → Produits** pour les noms, descriptions, photos et prix ; **Admin → Stock** pour les corrections de quantités avec motif. Vérifier les données provisoires avant d’activer les fiches.
