# 2.0.0 - 2026-03-30
## New features
- Photos are sent in the background through a queue, and the phone screen stays awake and reconnects on its own after being unlocked. [1f661bc, 803f958]
fr: Les photos partent en arrière-plan grâce à une file d'attente, et l'écran du téléphone reste allumé et se reconnecte tout seul après déverrouillage.
- A continuous camera mode, similar to dedicated scanner apps, sends each page as soon as you take it. [88f9b6f, 8d4bd26]
fr: Un mode caméra continu, proche des applications de scan dédiées, envoie chaque page dès que vous la prenez.
- Received pages are grouped into documents that you can rename, reorder by drag and drop, and export one by one. [0e216d0, 6f43f9a, a1d7d02]
fr: Les pages reçues sont regroupées en documents que vous pouvez renommer, réorganiser par glisser-déposer et exporter séparément.
- Besides photos, you can now send PDFs, other files and whole folders, and admins choose which file types are allowed. [6b9094a, 245d9fb, 46c3f73]
fr: En plus des photos, vous pouvez désormais envoyer des PDF, d'autres fichiers et des dossiers entiers, et les administrateurs choisissent les types de fichiers autorisés.
- Transfers show their speed, progress percentage and remaining time. [97e640b]
fr: Les transferts affichent leur vitesse, leur progression en pourcentage et le temps restant.
## Improvements
- Text recognition runs in the background as pages arrive, so searchable PDFs are ready much faster. [c6451c6, 203413e, 5610ea9]
fr: La reconnaissance de texte tourne en arrière-plan à mesure que les pages arrivent, et les PDF consultables sont donc prêts bien plus vite.
- Edits made in the phone gallery (rotate, crop, black and white) update the page already received on the computer. [d6d0a36, 275cbcb]
fr: Les retouches faites dans la galerie du téléphone (rotation, recadrage, noir et blanc) mettent à jour la page déjà reçue sur l'ordinateur.
## Security
- Rooms now expire after one hour instead of one day, and the server is better protected against flooding and timing attacks. [24de35d, 84cba03, 083c180]
fr: Les salons expirent désormais au bout d'une heure au lieu d'une journée, et le serveur est mieux protégé contre les attaques par saturation et par mesure de temps.
