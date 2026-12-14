# 5.0.0 - 2026-11-27
## New features
- No more codes to compare: a secret hidden in the QR code lets both devices automatically confirm they are talking to each other. [19b845e, e4f9779, 0f3c8e3]
fr: Plus de codes à comparer : un secret caché dans le QR code permet aux deux appareils de confirmer automatiquement qu'ils communiquent bien entre eux.
- The command-line receiver supports the new automatic pairing. [09d2a5d]
fr: Le récepteur en ligne de commande prend en charge le nouvel appairage automatique.
## Improvements
- Links and app versions from before 5.0 are refused with an "outdated link" message, so reload the page and scan a fresh QR code. [19b845e, c3d7b33]
fr: Les liens et versions de l'application antérieurs à la 5.0 sont refusés avec un message « lien obsolète » : rechargez la page et scannez un nouveau QR code.
- Instance admins get limits on the number of live rooms per instance and per user, and higher rate limits for many users sharing one network. [3f5bc43, 2d6db2a]
fr: Les administrateurs d'instance disposent de limites sur le nombre de salons actifs par instance et par utilisateur, et de quotas plus souples pour de nombreux utilisateurs partageant un même réseau.
- The relay server uses a single, smaller memory budget for all transfers, so a busy instance stays stable. [347118b, 594a76f, 4c9b2a6]
fr: Le serveur relais utilise un budget mémoire unique et plus réduit pour tous les transferts, ce qui garde une instance chargée stable.
## Bug fixes
- Users are told apart correctly behind IPv6 and reverse proxies, so rate limits no longer hit the wrong people. [d0ee6d9]
fr: Les utilisateurs sont correctement distingués derrière IPv6 et les proxys inverses, et les quotas ne pénalisent plus les mauvaises personnes.
## Security
- The receiver and the phone now have separate secrets, so the QR code alone never grants receiver-side access. [c3d7b33, 4f9c966]
fr: Le récepteur et le téléphone ont désormais des secrets distincts, et le QR code seul ne donne jamais accès au côté récepteur.
- The Docker image drops unneeded build tools and installs the latest system security updates. [07970b6]
fr: L'image Docker se débarrasse des outils de compilation inutiles et intègre les dernières mises à jour de sécurité du système.
