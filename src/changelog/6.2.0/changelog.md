# 6.2.0 - 2026-12-24
## New features
- Export modal: editable file name field, prefilled, the extension follows the chosen format. [f75ce47]
fr: Popup d'export : champ nom de fichier modifiable, prérempli, l'extension suit le format choisi.
- Receive page: drag a photo onto the fake new-document zone at the bottom to create document n+1, without stealing the active collection. [43f5bd2]
fr: Page réception : glisser une photo sur la fausse zone nouveau document en bas crée le document n+1, sans voler la collection active.
- Sender capture: the page header (back link + title) stays hidden while the camera viewer is open. [3405d8f]
fr: Capture expéditeur : l'en-tête de page (lien retour + titre) reste masqué pendant que le viseur caméra est ouvert.

## Improvements
- B&W mode: adaptive shadow correction, 4x4 chunk means lower the local Otsu threshold in shadowed areas so shadows tone down instead of turning solid black. [36570b1]
fr: Mode N&B : correction adaptative des ombres, les moyennes par blocs 4x4 abaissent le seuil d'Otsu local dans les zones ombrées pour que les ombres s'atténuent au lieu de devenir des pâtés noirs.
- Receive page: new documents are appended at the bottom, document 1 stays on top. [f6573bb]
fr: Page réception : les nouveaux documents sont ajoutés en bas, le document 1 reste en haut.
- No guided tour offer when WebSend is opened directly via a scan. [359c885]
fr: Pas de visite guidée proposée quand WebSend est ouvert directement par un scan.

## Bug fixes
- The dev maintenance banner is not shown when the restart is more than an hour old. [56bd6d7]
fr: Le bandeau de maintenance dev ne s'affiche pas quand le redémarrage date de plus d'une heure.
- Sender: rotate, flip and B&W applied while a photo was queued or in flight are replayed to the receiver when the send completes. [4f8ba89]
fr: Expéditeur : rotation, miroir et N&B appliqués pendant qu'une photo était en file ou en cours d'envoi sont rejoués chez le récepteur à la fin de l'envoi.
- Gallery: the B&W toggle stays consistent across rotate, flip and crop. [8b49926]
fr: Galerie : le bouton N&B reste cohérent à travers rotation, miroir et recadrage.
