# 3.0.0 - 2026-05-04
## Improvements
- Automatic page detection works better on curved, skewed or low-contrast documents. [16a7dc9, 2b64ae5, 97f52d3]
fr: La détection automatique de la page fonctionne mieux sur les documents courbés, inclinés ou peu contrastés.
- Connection logs clearly tell apart direct, STUN, TURN and TURN-over-TLS paths, which makes network problems easier to diagnose. [446e988, 07829f9]
fr: Les journaux de connexion distinguent clairement les chemins direct, STUN, TURN et TURN sur TLS, ce qui facilite le diagnostic des problèmes réseau.
- WebSend has its own envelope icon, used as favicon and in the sidebar. [333a3b5]
fr: WebSend a désormais sa propre icône en forme d'enveloppe, utilisée comme favicon et dans le menu latéral.
## Bug fixes
- Connections through TURN and TURN-over-TLS relays are more reliable, and the receiver reconnects instead of getting stuck on "expired". [075cf85, 9130c62, e09e813]
fr: Les connexions via les relais TURN et TURN sur TLS sont plus fiables, et le récepteur se reconnecte au lieu de rester bloqué sur « expiré ».
## Security
- Every message exchanged between the two devices is checked against a strict format, and file names coming from the other device are displayed safely. [0709974, a1befcb, e5fcbd2]
fr: Chaque message échangé entre les deux appareils est vérifié selon un format strict, et les noms de fichiers venant de l'autre appareil sont affichés sans risque.
- The receiver resists a malicious sender: oversized files, images or PDFs are refused before they can freeze the browser. [d54b78c, e890183, c1bf607]
fr: Le récepteur résiste à un expéditeur malveillant : les fichiers, images ou PDF démesurés sont refusés avant de pouvoir bloquer le navigateur.
- The phone refuses to send anything before verification is done and rejects QR codes pointing to another site, and the server sends strict browser security headers. [1aa2baf, 9c2a892, 58d32c8]
fr: Le téléphone n'envoie rien tant que la vérification n'est pas faite et refuse les QR codes menant vers un autre site, et le serveur applique des en-têtes de sécurité stricts.
- Pairing with a new device wipes all images and data left from the previous session. [a18226a, beff66e, bb72f2c]
fr: L'appairage avec un nouvel appareil efface toutes les images et données restantes de la session précédente.
