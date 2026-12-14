# 1.0.0 - 2026-01-26
## New features
- Scan a QR code with your phone to send photos straight to a computer browser, end-to-end encrypted over a direct peer-to-peer link, with short codes to compare aloud so you know nobody is in the middle. [b3664b7]
fr: Scannez un QR code avec votre téléphone pour envoyer vos photos directement vers le navigateur d'un ordinateur, chiffrées de bout en bout via une liaison directe, avec de courts codes à comparer à voix haute pour vérifier que personne ne s'est interposé.
- Export received pages as a PDF, a ZIP of images, or an experimental searchable PDF with text recognition (OCR). [b4e4381, eccb85a, 2a3b2b0]
fr: Exportez les pages reçues en PDF, en archive ZIP d'images, ou en PDF consultable grâce à la reconnaissance de texte (OCR, expérimentale).
- Crop documents with perspective correction, automatic page edge detection, rotation and a black-and-white mode, on the phone or on the receiving computer. [074dd7d, 8f800d4, 1a96e50]
fr: Recadrez vos documents avec correction de perspective, détection automatique des bords de la page, rotation et mode noir et blanc, sur le téléphone comme sur l'ordinateur qui reçoit.
- Camera flash toggle and higher capture quality for sharper scans. [73305d7, 2ca82a4, 536fd72]
fr: Bouton de flash et meilleure qualité de capture pour des scans plus nets.
- The interface is available in English and French. [bb1ec0b]
fr: L'interface est disponible en anglais et en français.
- Instance admins can enable a TURN-over-TLS relay for strict networks, Keycloak single sign-on, and privacy-friendly Umami analytics. [18c5475, 682b93c, 96a2c73]
fr: Les administrateurs d'instance peuvent activer un relais TURN chiffré en TLS pour les réseaux restrictifs, l'authentification unique Keycloak et des statistiques Umami respectueuses de la vie privée.
## Improvements
- A copyable link is shown next to the QR code for when scanning is not possible. [36c9d4e, e58cfbe]
fr: Un lien à copier s'affiche sous le QR code quand le scan n'est pas possible.
## Security
- Photo metadata (such as location) is stripped before sending, and every file is checked with a checksum on arrival. [5f4cd20, 2537cca, b7beff0]
fr: Les métadonnées des photos (comme la localisation) sont supprimées avant l'envoi, et chaque fichier est vérifié par une somme de contrôle à son arrivée.
