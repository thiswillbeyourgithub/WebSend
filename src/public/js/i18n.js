/**
 * WebSend Internationalization (i18n) Module
 *
 * Simple translation system supporting English and French.
 * Detects browser locale and falls back to English if not French.
 *
 * Usage:
 *   1. Include this script in your HTML
 *   2. Add data-i18n="key" attributes to elements
 *   3. Call i18n.init() to apply translations
 *   4. Use i18n.t('key') for dynamic translations
 */

const i18n = (function() {
    // Translation dictionaries
    const translations = {
        en: {
            // Common
            // {brand} is substituted with the instance name (BRANDING env var,
            // default "WebSend") in t(); see setBrand().
            'app.name': '{brand}',
            'app.subtitle': 'Secure Photo & files Transfer',
            'app.by': 'by',
            'nav.back': '← Back',
            'common.close': 'Close',

            // Index page
            'index.receive': 'Receive',
            'index.receive.hint': 'Show QR code on this device',
            'index.send': 'Send',
            'index.send.hint': 'Scan QR & send photos',
            'index.footer': 'Your photos are encrypted end-to-end.<br>They never pass unencrypted through any server.',
            'index.about': 'About',
            'index.firefoxAndroidFlashWarning': 'Heads up: Firefox on Android does not support camera flash/torch. If you need flash while taking photos, use Chrome or another Chromium-based browser instead. Tap OK to continue anyway.',

            // About modal
            'about.title': 'About {brand}',
            // Shown only on branded instances (brand !== "WebSend"): clarifies
            // that the renamed instance is still running the WebSend program.
            'about.instanceLine': '{brand} is an instance running a program called WebSend.',
            'about.description': 'A secure, end-to-end encrypted photo and file transfer app designed for environments where data privacy is paramount. Photos never leave your device unencrypted, and only the intended recipient can decrypt them, no middleman, not even the server, ever has access.',
            'about.techStack': 'Tech Stack',
            'about.techStack.frontend': 'Vanilla HTML, CSS, JavaScript (no frameworks)',
            'about.techStack.transport': 'WebRTC peer-to-peer data channels',
            'about.techStack.encryption': 'Hybrid post-quantum key exchange (ECDH P-384 + ML-KEM-1024) + AES-GCM',
            'about.techStack.signaling': 'Express.js server (SDP relay only)',
            'about.techStack.qr': 'qrcode.js / jsQR',
            'about.techStack.turn': 'coturn (fallback when direct P2P fails)',
            'about.security': 'Security',
            'about.security.1': 'Photos are encrypted before leaving your device',
            'about.security.2': 'The server only relays connection metadata (SDP)',
            'about.security.3': 'Keys are generated fresh for each session',
            'about.security.4': 'A one-time secret in the QR code binds the key exchange, which prevents MITM attacks',
            'about.credits': 'Credits',
            'about.credits.text': 'Built with',
            'about.credits.link': 'Claude Code',
            'about.credits.suffix': '(AI-assisted development).',
            'about.credits.repo': 'Source code on GitHub (AGPLv3)',
            'about.thirdParty': 'Third-Party Libraries',
            'about.thirdParty.note': 'All client-side libraries are vendored directly in the repository (no CDN at runtime). All licenses are compatible with AGPL-3.0.',
            // About modal: tech-stack labels (French puts a space before ':')
            'about.label.frontend': 'Frontend:',
            'about.label.transport': 'Transport:',
            'about.label.encryption': 'Encryption:',
            'about.label.signaling': 'Signaling:',
            'about.label.qr': 'QR Codes:',
            'about.label.turn': 'TURN Relay:',
            // About modal: third-party library descriptions
            'about.lib.qrGen': 'QR code generation',
            'about.lib.qrScan': 'QR code scanning',
            'about.lib.zipExport': 'ZIP export',
            'about.lib.ocrEngine': 'OCR engine',
            'about.lib.httpFramework': 'server-side HTTP framework',

            // Send page
            'send.title': 'Send Photos',
            // Browser tab title (data-i18n-title on <html>); carries the brand.
            'send.tabTitle': '{brand} - Send Photos',
            'send.scanSubtitle': 'Scan the QR code from the receiver\'s screen',
            'send.startCamera': 'Start Camera to Scan',
            'send.scanning': 'Scanning...',
            'send.tip': '<strong>Tip:</strong> Point your camera at the QR code on the receiver\'s screen. The QR code contains a security token that cannot be typed manually.',
            'send.orPasteLink': '<strong>No camera?</strong> Paste the link from the receiver\'s screen:',
            'send.orPasteLink.go': 'Go',
            'send.host.start': 'No camera? Show a QR code for the phone to scan',
            'send.host.subtitle': 'Scan this QR code with the phone that should receive the files',
            'send.host.waiting': 'Waiting for the phone...',
            'send.host.phoneDisconnected': 'The phone disconnected. Scan the QR code again to reconnect.',
            'send.host.noCamera': 'No camera found on this device: show a QR code and scan it with the phone that should receive the files.',
            'send.connecting': 'Connecting to receiver...',
            'send.establishing': 'Establishing connection...',
            'send.connected': 'Connected!',
            'send.failed': 'Connection failed. Please try again.',
            'send.failedNoTurn': 'No relay (TURN) server is configured. Direct connection may be impossible if both devices are behind restrictive networks. Check the Logs for details.',
            'send.connectedSecure': 'Connected securely!',
            'send.detectingConnection': 'Detecting connection type...',
            'send.howToSend': 'How would you like to send photos?',
            'send.takePhoto': 'Take New Photo',
            'send.choosePhoto': 'Choose Existing Photo',
            'send.chooseFile': 'Choose File(s)',
            'send.chooseDir': 'Upload Directory',
            'send.capture': '📸',
            'send.backToOptions': '← Back',
            'send.backToScan': '← Back to Scan',
            'send.preview': 'Preview',
            'send.encrypting': 'Encrypting and sending...',
            'send.sendingProgress': 'Sending...',
            'send.sendPhoto': 'Send Photo',
            'send.retake': 'Retake',
            'send.cancel': 'Cancel',
            'send.sentSuccess': 'Photo sent successfully!',
            'send.transferVerified': 'Photo sent and verified!',
            'send.sendAnother': 'Send Another',
            'send.awaitingConfirmation': 'Awaiting confirmation from receiver...',
            'send.checksumMismatch': 'Transfer verification failed — checksums don\'t match. Retry?',
            'send.retryTransfer': 'Retry',
            'send.transferTimeout': 'No confirmation received. The photo may not have arrived. Retry?',
            'send.transferIncomplete': 'Some of the file was lost in transit. Please send it again.',
            'send.invalidQR.noRoom': 'Invalid QR code. Please scan the QR code from the receiver.',
            'send.invalidQR.secretMissing': 'Invalid QR code - security token missing. Please scan a fresh QR code.',
            'send.invalidQR.foreignOrigin': 'Refusing this QR: it points to a different WebSend server than the one you are on. Only scan QRs from the receiver page running on this same server.',
            'send.invalidQR.outdatedLink': 'This link comes from an older WebSend version and is no longer accepted. Reload the receiver page and scan its new QR code.',
            'pairing.confirmed': '🔒 Pairing confirmed. Connection is secure.',
            'pairing.failed': 'Pairing failed: the other device could not prove it scanned this QR code. No files were accepted. Rescan the QR code to try again.',
            'pairing.versionMismatch': 'The other device runs a different WebSend version. Reload the page on both devices and pair again.',
            'send.flashOff': 'Off',
            'send.flashTorch': 'On',
            'send.flashAuto': 'Auto',
            'send.flashUnsupported': 'N/A',
            'send.flashUnsupportedReason': 'Flash is not supported on this device or browser',
            'send.flashFallbackNoFlash': 'Flash failed — photo taken without flash',
            'send.detectOff': 'Detect',
            'send.detectOn': 'Detect',
            'send.cameraError': 'Could not access camera. Please allow camera access or use manual input.',
            'send.cameraFailed': 'Could not access camera.',
            'send.sendFailed': 'Failed to send photo. Please try again.',
            'send.fileUnreadable': 'Could not read this file. It may have been moved or deleted, or the app was put in the background while picking it. Re-select the file and try again.',
            'send.fileTooLarge': 'This file exceeds the 4 GiB limit and cannot be sent.',
            'send.unexpectedRekey': 'Security warning: the receiver tried to change keys mid-session. The attempt was blocked. If you keep seeing this, start a new pairing.',
            'send.transformFailedUnknown': 'Image edit could not be applied on the receiver and the original is no longer available.',
            'send.transformRetrying': 'Image edit failed on receiver — re-sending the edited image.',
            'send.disconnected': 'Connection lost. Please start over.',
            'send.edit': 'Edit',
            'send.rotate': 'Rotate',
            'send.flip': 'Flip',
            'send.applyBW': 'B&W',
            'send.queueSending': '📤 Sending {n} photo(s) in background…',
            'send.queueSendingFiles': '📤 Sending {n} file(s) in background…',
            'send.allSent': 'All {n} photos sent!',
            'send.done': '✓',
            'send.gallery': 'Gallery',
            'send.clearAll': 'Clear',
            'send.sendAll': 'Send All ({n})',
            'send.editPhoto': 'Edit',
            'send.noPhotos': 'No photos yet. Take some photos first!',
            'send.galleryEmpty': 'Gallery is empty',
            'send.fileQueued': '{name} queued for sending',
            'send.tooManyFiles': 'Too many files ({count}). Please select {max} or fewer at a time.',
            'send.imagesFailed': '{count} image(s) could not be processed',
            'send.photosQueued': '{count} photo(s) queued for sending',
            'send.flashMode': 'Flash mode',
            'send.documentDetection': 'Document detection',
            'send.doneTitle': 'Done',
            'send.photoAlt': 'Photo {n}',
            'send.editPreviewAlt': 'Edit preview',
            'send.photoPreviewAlt': 'Photo preview',

            // Receive page
            'receive.title': 'Receive Photos',
            // Browser tab title (data-i18n-title on <html>); carries the brand.
            'receive.tabTitle': '{brand} - Receive Photos',
            'receive.scanSubtitle': 'Scan this QR code with your phone',
            'receive.generating': 'Generating secure connection...',
            'receive.waiting': 'Waiting for sender to scan...',
            'receive.join.connecting': 'Connecting to the computer...',
            'receive.join.expired': 'This link has expired. Ask the computer to show a new QR code and scan it.',
            'receive.join.failed': 'Could not connect to the computer. Check the network and scan its QR code again.',
            'receive.connecting': 'Connecting...',
            'receive.connected': 'Connected!',
            'receive.failed': 'Connection failed. Please try again.',
            'receive.failedNoTurn': 'No relay (TURN) server is configured. Direct connection may be impossible if both devices are behind restrictive networks. Check the Logs for details.',
            'receive.connectedWaiting': 'Connected! Waiting for photos...',
            'receive.transferIncomplete': 'A file arrived incomplete and was discarded. Ask the sender to retry.',
            'receive.largeFileBlobOnly': 'Large file received: it is available as a download only (no preview, edits, or OCR).',
            'receive.waitingConfirmation': '⏳ Confirming secure pairing with the sender...',
            'receive.detectingConnection': 'Detecting connection type...',
            'receive.receivedPhotos': 'Received Photos',
            'receive.photosPlaceholder': 'Waiting for sender to send photos.',
            'receive.downloadPdf': 'Download All as PDF',
            'receive.downloadPdfCount': 'Download All as PDF ({count} image{plural})',
            'receive.generatingPdf': '⏳ Generating PDF...',
            'receive.exportBtn': 'Export All',
            'receive.exportBtnCount': 'Export ({count} file{plural})',
            'receive.selectAll': 'Select All',
            'receive.deselectAll': 'Deselect All',
            'receive.toggleSelect': 'Select (Shift+Click)',
            'receive.selectionCount': '{selected}/{total} selected',
            'receive.document': 'Document',
            'receive.exportTitle': 'Export',
            'receive.exportZip': 'ZIP of all images',
            'receive.exportPdf': 'PDF',
            'receive.exportBW': 'Black & white (document mode)',
            'receive.exportOCR': 'OCR (searchable PDF)',
            'receive.exportConfirm': 'Export',
            'receive.exportCancel': 'Cancel',
            'receive.exportFilename': 'File name',
            'receive.comingSoon': '(coming soon)',
            'receive.generatingZip': '⏳ Generating ZIP...',
            'receive.ocrProcessing': '⏳ OCR processing {count} image(s)... allow max 1 min/image',
            'receive.ocrInitializing': '⏳ Loading OCR engine...',
            'receive.ocrTimeout': 'OCR timed out after {minutes} min. You can retry.',
            'receive.ocrFailed': 'OCR failed: {error}. You can retry.',
            'receive.ocrCancel': '❌ Cancel OCR (export plain PDF instead)',
            'receive.ocrCancelledFallback': 'OCR cancelled — exporting plain PDF instead.',
            'receive.crop': 'Crop',
            'receive.download': 'Download',
            'receive.pdfToImages': 'Export pages as images (ZIP)',
            'receive.pdfToOcr': 'Export as searchable PDF (OCR)',
            'receive.pdfExporting': 'Exporting PDF...',
            'receive.discard': 'Delete',
            'receive.discardConfirm': 'Remove this file?',
            'receive.discardYes': '✓ Remove',
            'receive.discardNo': '✗ Cancel',
            'receive.expired': 'Connection expired. Please refresh.',
            'receive.initFailed': 'Failed to initialize. Please refresh.',
            'receive.orCopyLink': 'Or copy this link:',
            'receive.disconnected': 'Disconnected',
            'receive.qrFailed': 'QR code failed. Share this URL:',
            // Transfer / replacement status toasts (receive-flow, transform-replay)
            'receive.ackLost': 'Connection lost before ack, sender may retry',
            'receive.imageReplaced': 'Image updated by sender',
            'receive.ocrAlreadyRunning': 'Export already in progress',
            // Export status toasts (receive-export.js)
            'receive.exportZipFailed': 'Failed to generate ZIP: {error}',
            'receive.exportNoImagesPdf': 'No images selected for PDF export',
            'receive.exportPdfFailed': 'Failed to generate PDF: {error}',
            'receive.exportNoImagesOcrPdf': 'No images selected for OCR PDF export',
            'receive.ocrCacheFailed': 'Cached OCR failed, running full OCR...',
            'receive.exportFailed': 'Export failed: {error}',
            'receive.ocrExportFailed': 'OCR export failed: {error}',
            // Collection header / card tooltips
            'receive.newDocument': 'New Document',
            'receive.collapseExpand': 'Collapse/Expand',
            'receive.copy': 'Copy',
            'receive.dragToReorder': 'Drag to reorder',
            'receive.actions': 'Actions',
            'receive.receivedPhotoAlt': 'Received photo',
            'receive.previewAlt': 'Preview',
            // Background-OCR status badge: "OCR" is a universal acronym and the
            // symbol carries the state, so the fr values intentionally match en.
            'receive.ocrBadgeDone': 'OCR ✓',
            'receive.ocrBadgeRunning': 'OCR…',
            'receive.ocrBadgePending': 'OCR ⏳',

            // Crop modal
            'crop.title': 'Crop Document',
            'crop.instructions': 'Drag the corners to mark the document edges',
            'crop.cancel': 'Cancel',
            'crop.apply': 'Apply Crop',
            'crop.failed': 'Crop failed: {error}',
            'crop.imageAlt': 'Image to crop',

            // Verification modal

            // Connection types
            'connection.relay': '🔄 {details}',
            'connection.direct': '⚡ {details}',
            'connection.relayDetails': 'Relayed via TURN server',
            'connection.relaySecureDetails': 'Relayed via TURNS server (TLS)',
            // HTTP-relay fallback transport (commit 3): used when WebRTC
            // is blocked by a corporate network and the WS racer wins.
            // Bytes still travel end-to-end encrypted (ECDH + AES-GCM);
            // the relay never sees plaintext, hence the label uses the
            // protocol name "HTTPS" rather than a "fallback" tag that
            // could read as "insecure".
            'connection.relayHttpDetails': 'Relayed via HTTP fallback',
            'connection.relayHttpSecureDetails': 'Relayed via HTTPS fallback',
            'connection.relayHttpHint': 'Your network blocks the direct path. WebSend is using an HTTP relay; transfers are slower. End-to-end encryption is always on.',
            'connection.relayHttpSecureHint': 'Your network blocks the direct path. WebSend is using an HTTPS relay; transfers are slower. End-to-end encryption is always on.',
            'connection.directLocalDetails': 'Direct (local network)',
            'connection.directP2PDetails': 'Direct P2P (via STUN)',
            'connection.verified': '✓ Verified by both parties',

            // Menu / Sidebar
            'menu.logs': 'Logs',
            'menu.closeLogs': 'Close Logs',
            'menu.copyLogs': 'Copy Logs',
            'menu.logsCopied': 'Copied!',
            'menu.about': 'About',
            'menu.language': 'Language',
            'menu.connection': 'Connection',
            'menu.settings': 'Settings',
            'menu.theme': 'Day / night theme',
            'menu.whatsNew': "What's new",
            // Guided tour (tour-steps.js)
            'menu.tour': 'Guided tour',
            'about.tour': 'See the tutorial',
            'tour.back': 'Back',
            'tour.skip': 'Skip',
            'tour.next': 'Next',
            'tour.done': 'Done',
            'tour.index.welcome': 'Welcome to WebSend: send photos and files from your phone to a computer, encrypted end to end. This short tour shows the essentials.',
            'tour.index.receive': 'On the computer that should get the files, open Receive: it shows a QR code.',
            'tour.index.send': 'On the phone that takes the photos, open Send and scan that QR code.',
            'tour.index.theme': 'Switch between the day and night themes here.',
            'tour.index.settings': 'Tap the gear to open the settings.',
            'tour.index.sidebar': "Language, What's new, About and this guided tour live here: replay it at any time.",
            'tour.send.scan': 'Start the camera and point it at the QR code shown on the receiving screen.',
            'tour.send.paste': 'No camera? Paste the link from the receiving screen instead.',
            'tour.send.host': 'Sending from a computer without a camera? Show a QR code here instead: the phone that scans it receives the files.',
            'tour.send.after': 'Once connected, take photos in continuous mode or pick files, crop or rotate them, then send. Everything is encrypted on this phone before it leaves.',
            'tour.receive.qr': 'Scan this QR code with your phone (its camera app, or the Send page of WebSend). It carries a one-time key: the server never sees your files.',
            'tour.receive.after': 'Photos appear on this page as they arrive. Select them, then export them as a PDF (black and white, searchable with OCR) or a ZIP.',
            'error.prefix': 'Error: {msg}',
            'error.failedLoad': 'Could not load {what}',
            'error.unhandled': 'Unexpected error: {msg}',
            'error.dismiss': 'Dismiss',
            'update.available': 'A new version ({version}) is available. Reload once your transfer is finished.',
            'update.reload': 'Reload',
            'changelog.title': "What's new",
            'changelog.sinceTitle': "What's new since v{version}",
            'changelog.empty': 'No release notes available.',
            'changelog.cat.new': 'New features',
            'changelog.cat.improvements': 'Improvements',
            'changelog.cat.fixes': 'Bug fixes',
            'changelog.cat.security': 'Security',
            'changelog.cat.docs': 'Documentation',
            'menu.devMode': 'DEV mode enabled',
            'menu.prodMode': 'Production mode',
            // The issues URL is appended as a real <a> by sidebar.js, so this
            // string ends right where the link begins (note the trailing space).
            'maintenance.banner': '\u26a0\ufe0f Developer instance, restarted {age}. It is being actively modified and may be temporarily broken. If something seems off, please come back in a few hours. If the problem persists, open an issue at ',
            'maintenance.ageJustNow': 'just now',
            'maintenance.ageMinute': '1 minute ago',
            'maintenance.ageMinutes': '{n} minutes ago',
            'maintenance.ageHour': '1 hour ago',
            'maintenance.ageHours': '{n} hours ago',
            'maintenance.ageDay': '1 day ago',
            'maintenance.ageDays': '{n} days ago',

            // Disconnection hints
            'receive.disconnectedHint': 'Disconnected. Reload the page or click Back to restart.',
            'receive.reconnecting': 'Reconnecting...',
            'receive.reconnectFailed': 'Reconnection failed. Reload the page to restart.',
            'receive.senderDisconnected': 'Sender disconnected',
            'receive.showQRCode': 'Show QR Code to reconnect',
            'receive.startNewPairing': 'Start new pairing (deletes photos)',
            'receive.startNewPairingConfirm': 'Starting a new pairing will permanently delete the photos received so far. Continue?',
            'send.disconnectedHint': 'Connection lost. Reload the page or click Back to restart.',
            'send.queuedAwaitingReconnect': 'Connection lost: file kept in the queue, it will be sent automatically after reconnecting.',
            'send.reconnecting': 'Reconnecting...',
            'send.reconnectFailed': 'Reconnection failed. Reload the page or click Back to restart.',
            'send.confirmShredOnNewPairing': 'You have unsent or recently sent photos in this gallery. Connecting to a new receiver will delete them. Continue?',
            'send.peerChangedOnReconnect': 'Receiver key changed during reconnect, please rescan the QR code',
            'receive.peerChangedOnReconnect': 'Sender key changed during reconnect; files are blocked until the new key passes the QR secret check',

            // Errors
            'error.noPhotoOrKey': 'No photo or key exchange not complete',
            'error.selectImage': 'Please select an image file',
            'error.fileNotAllowed': 'This file type is not allowed'
        },

        fr: {
            // Common
            'app.name': '{brand}',
            'app.subtitle': 'Transfert de Photos & fichiers Sécurisé',
            'app.by': 'par',
            'nav.back': '← Retour',
            'common.close': 'Fermer',

            // Index page
            'index.receive': 'Recevoir',
            'index.receive.hint': 'Afficher le QR code sur cet appareil',
            'index.send': 'Envoyer',
            'index.send.hint': 'Scanner le QR et envoyer des photos',
            'index.footer': 'Vos photos sont chiffrées de bout en bout.<br>Elles ne transitent jamais en clair par aucun serveur.',
            'index.about': 'À propos',
            'index.firefoxAndroidFlashWarning': 'Attention : Firefox sur Android ne supporte pas le flash/torche de l\'appareil photo. Si vous avez besoin du flash pour prendre des photos, utilisez Chrome ou un autre navigateur basé sur Chromium. Appuyez sur OK pour continuer quand même.',

            // About modal
            'about.title': 'À propos de {brand}',
            'about.instanceLine': '{brand} est une instance qui exécute un programme appelé WebSend.',
            'about.description': 'Une application de transfert de photos et fichiers sécurisée, chiffrée de bout en bout, conçue pour les environnements où la confidentialité des données est primordiale. Les photos ne quittent jamais votre appareil sans être chiffrées, et seul le destinataire peut les déchiffrer, aucun intermédiaire, pas même le serveur, n\'y a accès.',
            'about.techStack': 'Technologies',
            'about.techStack.frontend': 'HTML, CSS, JavaScript pur (sans framework)',
            'about.techStack.transport': 'Canaux de données WebRTC pair-à-pair',
            'about.techStack.encryption': 'Échange de clés hybride post-quantique (ECDH P-384 + ML-KEM-1024) + AES-GCM',
            'about.techStack.signaling': 'Serveur Express.js (relais SDP uniquement)',
            'about.techStack.qr': 'qrcode.js / jsQR',
            'about.techStack.turn': 'coturn (relais quand le P2P direct échoue)',
            'about.security': 'Sécurité',
            'about.security.1': 'Les photos sont chiffrées avant de quitter votre appareil',
            'about.security.2': 'Le serveur ne relaie que les métadonnées de connexion (SDP)',
            'about.security.3': 'Les clés sont générées à neuf pour chaque session',
            'about.security.4': 'Un secret à usage unique dans le QR code lie l\'échange de clés, ce qui empêche les attaques MITM',
            'about.credits': 'Crédits',
            'about.credits.text': 'Développé avec',
            'about.credits.link': 'Claude Code',
            'about.credits.suffix': '(développement assisté par IA).',
            'about.credits.repo': 'Code source sur GitHub (AGPLv3)',
            'about.thirdParty': 'Bibliothèques tierces',
            'about.thirdParty.note': 'Toutes les bibliothèques côté client sont incluses directement dans le dépôt (pas de CDN à l\'exécution). Toutes les licences sont compatibles avec l\'AGPL-3.0.',
            // About modal: tech-stack labels (French puts a space before ':')
            'about.label.frontend': 'Frontend :',
            'about.label.transport': 'Transport :',
            'about.label.encryption': 'Chiffrement :',
            'about.label.signaling': 'Signalisation :',
            'about.label.qr': 'Codes QR :',
            'about.label.turn': 'Relais TURN :',
            // About modal: third-party library descriptions
            'about.lib.qrGen': 'Génération de QR codes',
            'about.lib.qrScan': 'Scan de QR codes',
            'about.lib.zipExport': 'Export ZIP',
            'about.lib.ocrEngine': 'Moteur OCR',
            'about.lib.httpFramework': 'framework HTTP côté serveur',

            // Send page
            'send.title': 'Envoyer des Photos',
            'send.tabTitle': '{brand} - Envoyer des Photos',
            'send.scanSubtitle': 'Scannez le QR code affiché sur l\'écran du destinataire',
            'send.startCamera': 'Activer la caméra pour scanner',
            'send.scanning': 'Scan en cours...',
            'send.tip': '<strong>Astuce :</strong> Pointez votre caméra vers le QR code sur l\'écran du destinataire. Le QR code contient un jeton de sécurité qui ne peut pas être saisi manuellement.',
            'send.orPasteLink': '<strong>Pas de caméra ?</strong> Collez le lien affiché sur l\'écran du destinataire :',
            'send.orPasteLink.go': 'OK',
            'send.host.start': 'Pas de caméra ? Afficher un QR code à scanner avec le téléphone',
            'send.host.subtitle': 'Scannez ce QR code avec le téléphone qui doit recevoir les fichiers',
            'send.host.waiting': 'En attente du téléphone...',
            'send.host.phoneDisconnected': 'Le téléphone s\'est déconnecté. Rescannez le QR code pour reconnecter.',
            'send.host.noCamera': 'Aucune caméra trouvée sur cet appareil : affichez un QR code et scannez-le avec le téléphone qui doit recevoir les fichiers.',
            'send.connecting': 'Connexion au destinataire...',
            'send.establishing': 'Établissement de la connexion...',
            'send.connected': 'Connecté !',
            'send.failed': 'Échec de la connexion. Veuillez réessayer.',
            'send.failedNoTurn': 'Aucun serveur relais (TURN) n\'est configuré. La connexion directe peut être impossible si les deux appareils sont derrière des réseaux restrictifs. Consultez les Logs pour plus de détails.',
            'send.connectedSecure': 'Connecté de manière sécurisée !',
            'send.detectingConnection': 'Détection du type de connexion...',
            'send.howToSend': 'Comment souhaitez-vous envoyer des photos ?',
            'send.takePhoto': 'Prendre une nouvelle photo',
            'send.choosePhoto': 'Choisir une photo existante',
            'send.chooseFile': 'Choisir fichier(s)',
            'send.chooseDir': 'Envoyer un dossier',
            'send.capture': '📸',
            'send.backToOptions': '← Retour',
            'send.backToScan': '← Retour au scan',
            'send.preview': 'Aperçu',
            'send.encrypting': 'Chiffrement et envoi...',
            'send.sendingProgress': 'Envoi...',
            'send.sendPhoto': 'Envoyer la photo',
            'send.retake': 'Reprendre',
            'send.cancel': 'Annuler',
            'send.sentSuccess': 'Photo envoyée avec succès !',
            'send.transferVerified': 'Photo envoyée et vérifiée !',
            'send.sendAnother': 'Envoyer une autre',
            'send.awaitingConfirmation': 'En attente de confirmation du destinataire...',
            'send.checksumMismatch': 'Échec de vérification — les sommes de contrôle ne correspondent pas. Réessayer ?',
            'send.retryTransfer': 'Réessayer',
            'send.transferTimeout': 'Aucune confirmation reçue. La photo n\'est peut-être pas arrivée. Réessayer ?',
            'send.transferIncomplete': 'Une partie du fichier a été perdue en transit. Veuillez le renvoyer.',
            'send.invalidQR.noRoom': 'QR code invalide. Veuillez scanner le QR code du destinataire.',
            'send.invalidQR.secretMissing': 'QR code invalide - jeton de sécurité manquant. Veuillez scanner un nouveau QR code.',
            'send.invalidQR.foreignOrigin': 'QR refusé : il pointe vers un autre serveur WebSend que celui sur lequel vous êtes. Ne scannez que les QR de la page de réception sur ce même serveur.',
            'send.invalidQR.outdatedLink': 'Ce lien provient d\'une ancienne version de WebSend et n\'est plus accepté. Rechargez la page du destinataire et scannez son nouveau QR code.',
            'pairing.confirmed': '🔒 Appairage confirmé. La connexion est sécurisée.',
            'pairing.failed': 'Échec de l\'appairage : l\'autre appareil n\'a pas pu prouver qu\'il a scanné ce QR code. Aucun fichier n\'a été accepté. Rescannez le QR code pour réessayer.',
            'pairing.versionMismatch': 'L\'autre appareil utilise une version différente de WebSend. Rechargez la page sur les deux appareils et appairez-les à nouveau.',
            'send.flashOff': 'Off',
            'send.flashTorch': 'On',
            'send.flashAuto': 'Auto',
            'send.flashUnsupported': 'N/A',
            'send.flashUnsupportedReason': 'Le flash n\'est pas supporté sur cet appareil ou navigateur',
            'send.flashFallbackNoFlash': 'Flash échoué — photo prise sans flash',
            'send.detectOff': 'Détecter',
            'send.detectOn': 'Détecter',
            'send.cameraError': 'Impossible d\'accéder à la caméra. Veuillez autoriser l\'accès à la caméra.',
            'send.cameraFailed': 'Impossible d\'accéder à la caméra.',
            'send.sendFailed': 'Échec de l\'envoi. Veuillez réessayer.',
            'send.fileUnreadable': 'Impossible de lire ce fichier. Il a peut-être été déplacé ou supprimé, ou l\'application est passée en arrière-plan pendant la sélection. Resélectionnez le fichier et réessayez.',
            'send.fileTooLarge': 'Ce fichier dépasse la limite de 4 Gio et ne peut pas être envoyé.',
            'send.unexpectedRekey': 'Avertissement de sécurité : le destinataire a tenté de changer les clés en cours de session. La tentative a été bloquée. Si cela persiste, démarrez un nouvel appairage.',
            'send.transformFailedUnknown': 'L\'édition d\'image n\'a pas pu être appliquée chez le destinataire et l\'original n\'est plus disponible.',
            'send.transformRetrying': 'Échec de l\'édition chez le destinataire — renvoi de l\'image éditée.',
            'send.disconnected': 'Connexion perdue. Veuillez recommencer.',
            'send.edit': 'Modifier',
            'send.rotate': 'Tourner',
            'send.flip': 'Miroir',
            'send.applyBW': 'N&B',
            'send.queueSending': '📤 Envoi de {n} photo(s) en arrière-plan…',
            'send.queueSendingFiles': '📤 Envoi de {n} fichier(s) en arrière-plan…',
            'send.allSent': '{n} photos envoyées !',
            'send.done': '✓',
            'send.gallery': 'Galerie',
            'send.clearAll': 'Vider',
            'send.sendAll': 'Tout envoyer ({n})',
            'send.editPhoto': 'Modifier',
            'send.noPhotos': 'Aucune photo. Prenez des photos d\'abord !',
            'send.galleryEmpty': 'La galerie est vide',
            'send.fileQueued': "{name} en attente d'envoi",
            'send.tooManyFiles': 'Trop de fichiers ({count}). Veuillez en sélectionner {max} ou moins à la fois.',
            'send.imagesFailed': "{count} image(s) n'ont pas pu être traitées",
            'send.photosQueued': "{count} photo(s) en attente d'envoi",
            'send.flashMode': 'Mode flash',
            'send.documentDetection': 'Détection de document',
            'send.doneTitle': 'Terminé',
            'send.photoAlt': 'Photo {n}',
            'send.editPreviewAlt': "Aperçu de l'édition",
            'send.photoPreviewAlt': 'Aperçu de la photo',

            // Receive page
            'receive.title': 'Recevoir des Photos',
            'receive.tabTitle': '{brand} - Recevoir des Photos',
            'receive.scanSubtitle': 'Scannez ce QR code avec votre téléphone',
            'receive.generating': 'Génération de la connexion sécurisée...',
            'receive.waiting': 'En attente du scan...',
            'receive.join.connecting': 'Connexion à l\'ordinateur...',
            'receive.join.expired': 'Ce lien a expiré. Affichez un nouveau QR code sur l\'ordinateur et scannez-le.',
            'receive.join.failed': 'Impossible de joindre l\'ordinateur. Vérifiez le réseau et scannez à nouveau son QR code.',
            'receive.connecting': 'Connexion...',
            'receive.connected': 'Connecté !',
            'receive.failed': 'Échec de la connexion. Veuillez réessayer.',
            'receive.failedNoTurn': 'Aucun serveur relais (TURN) n\'est configuré. La connexion directe peut être impossible si les deux appareils sont derrière des réseaux restrictifs. Consultez les Logs pour plus de détails.',
            'receive.connectedWaiting': 'Connecté ! En attente des photos...',
            'receive.transferIncomplete': 'Un fichier est arrivé incomplet et a été ignoré. Demandez à l\'expéditeur de réessayer.',
            'receive.largeFileBlobOnly': 'Fichier volumineux reçu : disponible uniquement en téléchargement (pas d\'aperçu, de retouches ni d\'OCR).',
            'receive.waitingConfirmation': '⏳ Confirmation de l\'appairage sécurisé avec l\'expéditeur...',
            'receive.detectingConnection': 'Détection du type de connexion...',
            'receive.receivedPhotos': 'Photos reçues',
            'receive.photosPlaceholder': 'En attente d\'envoi des photos par l\'expéditeur.',
            'receive.downloadPdf': 'Télécharger tout en PDF',
            'receive.downloadPdfCount': 'Télécharger tout en PDF ({count} image{plural})',
            'receive.generatingPdf': '⏳ Génération du PDF...',
            'receive.exportBtn': 'Exporter tout',
            'receive.exportBtnCount': 'Exporter ({count} fichier{plural})',
            'receive.selectAll': 'Tout sélectionner',
            'receive.deselectAll': 'Tout désélectionner',
            'receive.toggleSelect': 'Sélectionner (Shift+Clic)',
            'receive.selectionCount': '{selected} / {total} sélectionnée(s)',
            'receive.document': 'Document',
            'receive.exportTitle': 'Exporter',
            'receive.exportZip': 'ZIP de toutes les images',
            'receive.exportPdf': 'PDF',
            'receive.exportBW': 'Noir et blanc (mode document)',
            'receive.exportOCR': 'OCR (PDF avec recherche)',
            'receive.exportConfirm': 'Exporter',
            'receive.exportCancel': 'Annuler',
            'receive.exportFilename': 'Nom du fichier',
            'receive.comingSoon': '(bientôt)',
            'receive.generatingZip': '⏳ Génération du ZIP...',
            'receive.ocrProcessing': '⏳ OCR en cours pour {count} image(s)... comptez max 1 min/image',
            'receive.ocrInitializing': '⏳ Chargement du moteur OCR...',
            'receive.ocrTimeout': 'L\'OCR a expiré après {minutes} min. Vous pouvez réessayer.',
            'receive.ocrFailed': 'L\'OCR a échoué : {error}. Vous pouvez réessayer.',
            'receive.ocrCancel': '❌ Annuler l\'OCR (exporter en PDF simple)',
            'receive.ocrCancelledFallback': 'OCR annulé — export en PDF simple à la place.',
            'receive.crop': 'Recadrer',
            'receive.download': 'Télécharger',
            'receive.pdfToImages': 'Exporter les pages en images (ZIP)',
            'receive.pdfToOcr': 'Exporter en PDF cherchable (OCR)',
            'receive.pdfExporting': 'Export du PDF en cours...',
            'receive.discard': 'Supprimer',
            'receive.discardConfirm': 'Supprimer ce fichier ?',
            'receive.discardYes': '✓ Supprimer',
            'receive.discardNo': '✗ Annuler',
            'receive.expired': 'Connexion expirée. Veuillez actualiser.',
            'receive.initFailed': 'Échec de l\'initialisation. Veuillez actualiser.',
            'receive.orCopyLink': 'Ou copiez ce lien :',
            'receive.disconnected': 'Déconnecté',
            'receive.qrFailed': 'Échec du QR code. Partagez cette URL :',
            // Transfer / replacement status toasts (receive-flow, transform-replay)
            'receive.ackLost': "Connexion perdue avant confirmation, l'expéditeur peut réessayer",
            'receive.imageReplaced': "Image mise à jour par l'expéditeur",
            'receive.ocrAlreadyRunning': 'Export déjà en cours',
            // Export status toasts (receive-export.js)
            'receive.exportZipFailed': 'Échec de la génération du ZIP : {error}',
            'receive.exportNoImagesPdf': "Aucune image sélectionnée pour l'export PDF",
            'receive.exportPdfFailed': 'Échec de la génération du PDF : {error}',
            'receive.exportNoImagesOcrPdf': "Aucune image sélectionnée pour l'export PDF OCR",
            'receive.ocrCacheFailed': "Échec de l'OCR en cache, lancement de l'OCR complet...",
            'receive.exportFailed': "Échec de l'export : {error}",
            'receive.ocrExportFailed': "Échec de l'export OCR : {error}",
            // Collection header / card tooltips
            'receive.newDocument': 'Nouveau document',
            'receive.collapseExpand': 'Réduire/Développer',
            'receive.copy': 'Copier',
            'receive.dragToReorder': 'Glisser pour réorganiser',
            'receive.actions': 'Actions',
            'receive.receivedPhotoAlt': 'Photo reçue',
            'receive.previewAlt': 'Aperçu',
            // Background-OCR status badge: "OCR" is a universal acronym and the
            // symbol carries the state, so the fr values intentionally match en.
            'receive.ocrBadgeDone': 'OCR ✓',
            'receive.ocrBadgeRunning': 'OCR…',
            'receive.ocrBadgePending': 'OCR ⏳',

            // Crop modal
            'crop.title': 'Recadrer le document',
            'crop.instructions': 'Faites glisser les coins pour marquer les bords du document',
            'crop.cancel': 'Annuler',
            'crop.apply': 'Appliquer',
            'crop.failed': 'Échec du recadrage : {error}',
            'crop.imageAlt': 'Image à recadrer',

            // Verification modal

            // Connection types
            'connection.relay': '🔄 {details}',
            'connection.direct': '⚡ {details}',
            'connection.relayDetails': 'Relayé via le serveur TURN',
            'connection.relaySecureDetails': 'Relayé via le serveur TURNS (TLS)',
            // Relais HTTPS de secours (commit 3) : utilisé quand WebRTC
            // est bloqué par un réseau d\'entreprise. Le contenu reste
            // chiffré de bout en bout (ECDH + AES-GCM) ; le relais ne
            // voit jamais le clair, d\'où le nom du protocole "HTTPS".
            'connection.relayHttpDetails': 'Relayé via HTTP de secours',
            'connection.relayHttpSecureDetails': 'Relayé via HTTPS de secours',
            'connection.relayHttpHint': 'Votre réseau bloque la voie directe. WebSend utilise un relais HTTP ; les transferts sont plus lents. Le chiffrement de bout en bout est toujours actif.',
            'connection.relayHttpSecureHint': 'Votre réseau bloque la voie directe. WebSend utilise un relais HTTPS ; les transferts sont plus lents. Le chiffrement de bout en bout est toujours actif.',
            'connection.directLocalDetails': 'Direct (réseau local)',
            'connection.directP2PDetails': 'Direct P2P (via STUN)',
            'connection.verified': '✓ Vérifié par les deux parties',

            // Menu / Sidebar
            'menu.logs': 'Journaux',
            'menu.closeLogs': 'Fermer les journaux',
            'menu.copyLogs': 'Copier les journaux',
            'menu.logsCopied': 'Copié !',
            'menu.about': 'À propos',
            'menu.language': 'Langue',
            'menu.connection': 'Connexion',
            'menu.settings': 'Paramètres',
            'menu.theme': 'Thème jour / nuit',
            'menu.whatsNew': 'Nouveautés',
            // Guided tour (tour-steps.js)
            'menu.tour': 'Visite guidée',
            'about.tour': 'Voir le tutoriel',
            'tour.back': 'Précédent',
            'tour.skip': 'Passer',
            'tour.next': 'Suivant',
            'tour.done': 'Terminer',
            'tour.index.welcome': "Bienvenue sur WebSend : envoyez photos et fichiers de votre téléphone vers un ordinateur, chiffrés de bout en bout. Cette courte visite montre l'essentiel.",
            'tour.index.receive': "Sur l'ordinateur qui doit recevoir les fichiers, ouvrez Recevoir : un QR code s'affiche.",
            'tour.index.send': 'Sur le téléphone qui prend les photos, ouvrez Envoyer et scannez ce QR code.',
            'tour.index.theme': 'Basculez ici entre le thème jour et le thème nuit.',
            'tour.index.settings': "Touchez l'engrenage pour ouvrir les réglages.",
            'tour.index.sidebar': 'Langue, Nouveautés, À propos et cette visite guidée sont ici : relancez-la quand vous voulez.',
            'tour.send.scan': "Démarrez la caméra et visez le QR code affiché sur l'écran qui reçoit.",
            'tour.send.paste': "Pas de caméra ? Collez plutôt le lien affiché sur l'écran qui reçoit.",
            'tour.send.host': "Vous envoyez depuis un ordinateur sans caméra ? Affichez plutôt un QR code ici : le téléphone qui le scanne reçoit les fichiers.",
            'tour.send.after': 'Une fois connecté, prenez des photos en rafale ou choisissez des fichiers, recadrez-les ou faites-les pivoter, puis envoyez. Tout est chiffré sur ce téléphone avant de partir.',
            'tour.receive.qr': 'Scannez ce QR code avec votre téléphone (son appareil photo, ou la page Envoyer de WebSend). Il contient une clé à usage unique : le serveur ne voit jamais vos fichiers.',
            'tour.receive.after': "Les photos apparaissent sur cette page à leur arrivée. Sélectionnez-les, puis exportez-les en PDF (noir et blanc, recherchable avec l'OCR) ou en ZIP.",
            'error.prefix': 'Erreur : {msg}',
            'error.failedLoad': 'Impossible de charger {what}',
            'error.unhandled': 'Erreur inattendue : {msg}',
            'error.dismiss': 'Fermer',
            'update.available': 'Une nouvelle version ({version}) est disponible. Rechargez la page une fois votre transfert terminé.',
            'update.reload': 'Recharger',
            'changelog.title': 'Nouveautés',
            'changelog.sinceTitle': 'Nouveautés depuis la v{version}',
            'changelog.empty': 'Aucune note de version disponible.',
            'changelog.cat.new': 'Nouvelles fonctionnalités',
            'changelog.cat.improvements': 'Améliorations',
            'changelog.cat.fixes': 'Corrections',
            'changelog.cat.security': 'Sécurité',
            'changelog.cat.docs': 'Documentation',
            'menu.devMode': 'Mode DEV activé',
            'menu.prodMode': 'Mode production',
            'maintenance.banner': '\u26a0\ufe0f Instance de développement, redémarrée {age}. Elle est en cours de modification et peut être temporairement cassée. Si quelque chose ne va pas, revenez dans quelques heures. Si le problème persiste, ouvrez un ticket sur ',
            'maintenance.ageJustNow': 'à l\'instant',
            'maintenance.ageMinute': 'il y a 1 minute',
            'maintenance.ageMinutes': 'il y a {n} minutes',
            'maintenance.ageHour': 'il y a 1 heure',
            'maintenance.ageHours': 'il y a {n} heures',
            'maintenance.ageDay': 'il y a 1 jour',
            'maintenance.ageDays': 'il y a {n} jours',

            // Disconnection hints
            'receive.disconnectedHint': 'Déconnecté. Rechargez la page ou cliquez sur Retour pour redémarrer.',
            'receive.reconnecting': 'Reconnexion en cours...',
            'receive.reconnectFailed': 'Reconnexion échouée. Rechargez la page pour recommencer.',
            'receive.senderDisconnected': 'Expéditeur déconnecté',
            'receive.showQRCode': 'Afficher le QR Code pour reconnecter',
            'receive.startNewPairing': 'Nouvel appairage (supprime les photos)',
            'receive.startNewPairingConfirm': 'Démarrer un nouvel appairage supprimera définitivement les photos reçues. Continuer ?',
            'send.disconnectedHint': 'Connexion perdue. Rechargez la page ou cliquez sur Retour pour redémarrer.',
            'send.queuedAwaitingReconnect': "Connexion perdue : fichier gardé en file d'attente, il sera envoyé automatiquement après la reconnexion.",
            'send.reconnecting': 'Reconnexion en cours...',
            'send.reconnectFailed': 'Reconnexion échouée. Rechargez la page ou cliquez sur Retour pour recommencer.',
            'send.confirmShredOnNewPairing': 'Des photos non envoyées ou récemment envoyées sont dans la galerie. Se connecter à un nouveau récepteur les supprimera. Continuer ?',
            'send.peerChangedOnReconnect': 'La clé du récepteur a changé pendant la reconnexion, veuillez rescanner le QR code',
            'receive.peerChangedOnReconnect': 'La clé de l\'expéditeur a changé pendant la reconnexion ; les fichiers sont bloqués jusqu\'à ce que la nouvelle clé passe la vérification du secret du QR code',

            // Errors
            'error.noPhotoOrKey': 'Pas de photo ou échange de clés incomplet',
            'error.selectImage': 'Veuillez sélectionner un fichier image',
            'error.fileNotAllowed': 'Ce type de fichier n\'est pas autorisé'
        }
    };

    // Detect locale - use French if browser is French, otherwise English
    let currentLocale = 'en';

    // Instance display name, substituted for {brand} in every translation.
    // Defaults to "WebSend" so strings render correctly before /api/config is
    // fetched; setBrand() updates it from config.branding. Kept here (not on
    // window) so it stays the single source of truth shared by t(), the page
    // headings/titles, and the default filename prefix (getBrandSlug).
    let currentBrand = 'WebSend';

    // localStorage key for persisted language choice
    const STORAGE_KEY = 'imageSS_locale';

    /**
     * Detect browser locale and set current locale.
     * Checks localStorage first so user preference overrides browser default.
     */
    function detectLocale() {
        // User's explicit choice takes priority over browser locale
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved && translations[saved]) {
            currentLocale = saved;
            console.log(`[i18n] Restored saved locale: ${currentLocale}`);
            return currentLocale;
        }
        // Walk the visitor's languages in preference order and keep the first
        // one we translate: ['de-DE', 'fr-FR', 'en'] gives 'fr', not 'en'.
        const prefs = (navigator.languages && navigator.languages.length)
            ? navigator.languages
            : [navigator.language || navigator.userLanguage || 'en'];
        const match = prefs
            .map(lang => String(lang).toLowerCase().split('-')[0])
            .find(base => translations[base]);
        currentLocale = match || 'en';
        console.log(`[i18n] Detected locales: ${prefs.join(', ')}, using: ${currentLocale}`);
        return currentLocale;
    }

    /**
     * Get translation for a key with optional parameter substitution
     * @param {string} key - Translation key
     * @param {Object} params - Optional parameters for substitution (e.g., {count: 5})
     * @returns {string} Translated string
     */
    function t(key, params = {}) {
        const dict = translations[currentLocale] || translations.en;
        let text = dict[key] || translations.en[key] || key;

        // {brand} is always available so any string can embed the instance
        // name; an explicit `brand` param (rare) still wins via the spread.
        params = { brand: currentBrand, ...params };

        // Substitute parameters
        for (const [param, value] of Object.entries(params)) {
            text = text.replace(new RegExp(`\\{${param}\\}`, 'g'), value);
        }

        return text;
    }

    // Explicit allowlist of i18n keys whose translation is intentionally HTML
    // (e.g. embedded <br> or <strong>). All other keys go through textContent
    // — `translated.includes('<')` was a fragile heuristic that would treat
    // any future translation containing a `<` as trusted HTML.
    const HTML_KEYS = new Set([
        'index.footer', // contains <br>
        'send.tip',     // contains <strong>
        'send.orPasteLink', // contains <strong>
    ]);

    // Tag whitelist for HTML translations. Anything else (script, img with
    // event handlers, etc.) is dropped to text. Defence in depth: the
    // translations themselves are bundled, but a typo in a future PR or a
    // mistakenly-added key shouldn't translate to an XSS sink.
    const HTML_TAG_WHITELIST = new Set(['BR', 'STRONG', 'EM', 'B', 'I', 'SPAN']);

    function appendSafeHtml(target, html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const sanitize = (src) => {
            const out = [];
            src.childNodes.forEach(node => {
                if (node.nodeType === Node.TEXT_NODE) {
                    out.push(document.createTextNode(node.nodeValue));
                } else if (node.nodeType === Node.ELEMENT_NODE &&
                           HTML_TAG_WHITELIST.has(node.tagName)) {
                    const clone = document.createElement(node.tagName);
                    sanitize(node).forEach(child => clone.appendChild(child));
                    out.push(clone);
                } else if (node.nodeType === Node.ELEMENT_NODE) {
                    // Disallowed element: keep its text content only.
                    out.push(document.createTextNode(node.textContent));
                }
            });
            return out;
        };
        target.replaceChildren(...sanitize(doc.body));
    }

    /**
     * Apply translations to all elements with data-i18n attribute
     */
    function applyTranslations() {
        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            const translated = t(key);
            if (HTML_KEYS.has(key)) {
                appendSafeHtml(el, translated);
            } else {
                el.textContent = translated;
            }
        });

        // Also apply to elements with data-i18n-placeholder for placeholders
        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const key = el.getAttribute('data-i18n-placeholder');
            el.placeholder = t(key);
        });

        // Apply to elements with data-i18n-title for title attributes
        // Skip <html> element — its title is handled below via document.title
        document.querySelectorAll('[data-i18n-title]').forEach(el => {
            if (el === document.documentElement) return;
            const key = el.getAttribute('data-i18n-title');
            el.title = t(key);
        });

        // Apply to elements with data-i18n-aria-label for the aria-label attr
        // (screen-reader labels; e.g. icon-only buttons).
        document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
            el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
        });

        // Apply to elements with data-i18n-alt for the alt attribute (images:
        // screen-reader text and the broken-image fallback).
        document.querySelectorAll('[data-i18n-alt]').forEach(el => {
            el.setAttribute('alt', t(el.getAttribute('data-i18n-alt')));
        });

        // Update document title if there's a matching key
        const pageTitleKey = document.documentElement.getAttribute('data-i18n-title');
        if (pageTitleKey) {
            document.title = t(pageTitleKey);
        }
    }

    /**
     * Initialize i18n - detect locale and apply translations
     */
    function init() {
        detectLocale();
        applyTranslations();

        // Update html lang attribute
        document.documentElement.lang = currentLocale;
    }

    /**
     * Get current locale
     * @returns {string} Current locale code ('en' or 'fr')
     */
    function getLocale() {
        return currentLocale;
    }

    /**
     * Set locale manually (for user preference or testing).
     * Persists the choice to localStorage so it survives page navigation.
     * @param {string} locale - Locale code ('en' or 'fr')
     */
    function setLocale(locale) {
        if (translations[locale]) {
            currentLocale = locale;
            // Persist so the user doesn't have to re-select on every page
            localStorage.setItem(STORAGE_KEY, locale);
            applyTranslations();
            document.documentElement.lang = currentLocale;
        }
    }

    /**
     * Set the instance brand (from /api/config.branding) and re-render every
     * translated element so the heading, tab title, sidebar header, and About
     * title pick it up. Ignores empty / non-string values, keeping the
     * "WebSend" default. The server validates the value (1-32 chars of
     * [A-Za-z0-9 _-]) before it ever reaches here.
     *
     * @param {string} brand - The instance display name.
     */
    function setBrand(brand) {
        if (typeof brand !== 'string' || brand.trim() === '') return;
        currentBrand = brand;
        applyTranslations();
        // The "is an instance running WebSend" line is meaningful only when the
        // instance was actually renamed; hide it on the default-branded build.
        const instanceLine = document.getElementById('about-instance-line');
        if (instanceLine) instanceLine.classList.toggle('hidden', brand === 'WebSend');
    }

    /**
     * @returns {string} The current instance brand (display form).
     */
    function getBrand() {
        return currentBrand;
    }

    /**
     * @returns {string} The brand as a filename-safe slug (lowercased, spaces
     *   collapsed to underscores). Used as the default prefix for received-file
     *   names. The server's validation guarantees only [A-Za-z0-9 _-], so this
     *   slug needs no further sanitisation.
     */
    function getBrandSlug() {
        return currentBrand.toLowerCase().replace(/\s+/g, '_');
    }

    // Public API
    return {
        init,
        t,
        getLocale,
        setLocale,
        setBrand,
        getBrand,
        getBrandSlug,
        detectLocale,
        applyTranslations
    };
})();

// Expose the module on window. A top-level `const` lives in the global lexical
// scope but is NOT a property of window, so callers that defensively gate on
// `window.i18n` (crop-modal.js, sidebar.js) would otherwise never find it: the
// BRANDING-to-UI hook (setBrand) and the crop-modal label re-translation
// silently no-op. Bare `i18n` keeps working for the modules that use it
// directly.
if (typeof window !== 'undefined') {
    window.i18n = i18n;
}
