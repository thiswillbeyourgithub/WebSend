# 4.0.0 - 2026-05-12
## New features
- HTTP relay fallback: when no direct peer-to-peer connection works, photos still go through, end-to-end encrypted. [5cd4832, 280b6b8, 882760f]
fr: Relais HTTP de secours : quand aucune connexion directe ne fonctionne, les photos passent quand même, chiffrées de bout en bout.
- Interrupted transfers pick up where they stopped after a reconnection, and queued files wait for the link to come back instead of being lost. [33e6684, f0695eb, c4e4f7d]
fr: Les transferts interrompus reprennent là où ils s'étaient arrêtés après une reconnexion, et les fichiers en attente patientent jusqu'au retour de la liaison au lieu d'être perdus.
- Large files up to 4 GiB can be sent, streamed in encrypted chunks. [1c022c3, 52faefe, 4611348]
fr: Vous pouvez envoyer des fichiers volumineux jusqu'à 4 Gio, transmis par morceaux chiffrés.
- Instance admins can require single sign-on only for the receiver page and customise the app name with branding. [4681365, 6abc678, 944f00a]
fr: Les administrateurs d'instance peuvent exiger l'authentification unique sur la seule page de réception et personnaliser le nom de l'application.
## Improvements
- Captured documents are cropped automatically, and re-cropping always starts from the full original so you can undo it. [bdbf8d4, 2018691, d294cd1]
fr: Les documents photographiés sont recadrés automatiquement, et un nouveau recadrage repart toujours de l'image complète, ce qui permet de revenir en arrière.
- Pairing is faster: the QR code appears sooner and the phone can join almost instantly. [3991eba, c3f6269]
fr: L'appairage est plus rapide : le QR code s'affiche plus tôt et le téléphone peut se connecter presque immédiatement.
## Bug fixes
- The capture button reacts instantly without taking duplicate photos, and picking many files at once no longer crashes the phone. [a065dd3, e97ca2e]
fr: Le bouton de capture réagit immédiatement sans prendre de photos en double, et sélectionner beaucoup de fichiers d'un coup ne fait plus planter le téléphone.
## Security
- Secure HTTPS connections are enforced, and session data is wiped as soon as you close or leave the page. [aaca017, aebe386]
fr: Les connexions HTTPS sécurisées sont imposées, et les données de session sont effacées dès que vous fermez ou quittez la page.
