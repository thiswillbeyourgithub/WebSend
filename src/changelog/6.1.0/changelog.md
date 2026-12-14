# 6.1.0 - 2026-12-14
## New features
- A light and a dark theme with a new violet accent, following your system setting, with a day / night switch next to the settings button. [4e56140, 94faa85]
fr: Un thème clair et un thème sombre avec une nouvelle couleur violette, qui suivent le réglage de votre appareil, et un bouton jour / nuit à côté du bouton des réglages.
- A "What's new" window lists the changes of each version, and opens by itself on the home page after an update. [d622f34]
fr: Une fenêtre « Nouveautés » liste les changements de chaque version, et s'ouvre d'elle-même sur la page d'accueil après une mise à jour.
- A short guided tour of the home page, the send page and the receive page on your first visit, which you can replay from the side menu. [ea31d12]
fr: Une courte visite guidée de la page d'accueil, de la page d'envoi et de la page de réception lors de votre première visite, que vous pouvez relancer depuis le menu latéral.
## Improvements
- Unexpected errors now show up as red banners at the top of the page instead of failing silently. [dc3e01e]
fr: Les erreurs inattendues s'affichent désormais dans des bandeaux rouges en haut de la page au lieu de passer inaperçues.
- A tab left open during an update notices the new version: the home page reloads itself, the send and receive pages offer a Reload button so a running transfer is never cut. [dc3e01e]
fr: Un onglet resté ouvert pendant une mise à jour détecte la nouvelle version : la page d'accueil se recharge d'elle-même, les pages d'envoi et de réception proposent un bouton Recharger pour ne jamais couper un transfert en cours.
- Animations are turned off when your system asks for reduced motion. [e1988bd]
fr: Les animations sont désactivées quand votre appareil demande de réduire les mouvements.
- The version number and the author are shown under the title of the home page. [8050d4d]
fr: Le numéro de version et l'auteur s'affichent sous le titre de la page d'accueil.
- Bundled libraries updated, including the text recognition engine. [e7bd54d, 9f9aa9f, a767aa6]
fr: Mise à jour des bibliothèques intégrées, dont le moteur de reconnaissance de texte.
- Instance admins: privacy-safe usage events (pairing, photos sent, button clicks labelled without any file name), a smaller Docker build context and a pre-push check that catches broken scripts. [1257d48, b4ae177, bce289d]
fr: Pour les administrateurs d'instance : des statistiques d'usage respectueuses de la vie privée (appairage, photos envoyées, clics sur les boutons sans aucun nom de fichier), un contexte de build Docker plus léger et une vérification avant envoi du code qui repère les scripts cassés.
## Bug fixes
- The interface language now follows the first supported language of your browser preferences, not only the main one. [f950852]
fr: La langue de l'interface suit désormais la première langue prise en charge parmi les préférences de votre navigateur, et pas seulement la principale.
- Replaying the sender's edits on the receiving computer no longer fails. [e70e316]
fr: La réapplication des retouches de l'expéditeur sur l'ordinateur qui reçoit ne plante plus.
- A relayed transfer whose receiver disconnects now closes right away instead of hanging for 30 seconds. [9124c2a]
fr: Un transfert relayé dont le destinataire se déconnecte se ferme désormais immédiatement au lieu de rester bloqué 30 secondes.
## Security
- The documentation now explains that the QR secret can remain in the browser history after a scan with the camera app. [8cdec47]
fr: La documentation précise désormais que le secret du QR code peut rester dans l'historique du navigateur après un scan avec l'application appareil photo.
