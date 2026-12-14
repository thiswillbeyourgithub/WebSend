# 6.0.0 - 2026-12-07
## Improvements
- A new, highly readable font. [09177e3]
fr: Une nouvelle police très lisible.
## Security
- Post-quantum protection: devices now agree on keys with a hybrid exchange (P-384 + ML-KEM-1024), so recorded transfers stay safe even against future quantum computers. [b9fb395, 62875d6]
fr: Protection post-quantique : les appareils conviennent de leurs clés via un échange hybride (P-384 + ML-KEM-1024), et les transferts enregistrés restent protégés même face aux futurs ordinateurs quantiques.
- The secret carried by the QR code grows from 16 to 32 bytes, adding another strong layer of protection. [1144792]
fr: Le secret transporté par le QR code passe de 16 à 32 octets, ce qui ajoute une solide couche de protection supplémentaire.
- The QR secret is removed from the address bar once the phone page opens, so it is no longer shown on screen or in shared links. [5b06339]
fr: Le secret du QR code est retiré de la barre d'adresse dès l'ouverture de la page sur le téléphone, et n'apparaît donc plus à l'écran ni dans les liens partagés.
