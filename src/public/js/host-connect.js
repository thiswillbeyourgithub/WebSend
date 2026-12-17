/**
 * host-connect.js
 *
 * Signaling helpers for the page that HOSTS a room (creates it, posts
 * the WebRTC offer, shows the QR code and waits for the other device to
 * join). Shared by:
 *   - receive.html in the normal flow (the phone or PC that receives
 *     shows a QR, the sender scans it), and
 *   - send.html in "reverse" mode (a sender without a camera shows the
 *     QR, the receiving phone scans it and joins).
 *
 * Why a separate module: the "host" signaling role (room creator, holder
 * of the host secret, relay slot 'a', offerer) and the "pairing" role
 * (who sends public-key first, who sends files) are independent axes.
 * Reverse mode only swaps the signaling role, so the host-side room
 * lifecycle has to be reusable by both pages without copy-pasting it.
 * Nothing here touches the key exchange: the QR secret K is generated
 * and owned by the caller and only passes through buildInviteUrl.
 *
 * API (window.HostConnect, frozen):
 *   wire(rtc, handlers)            copy the on* callbacks onto a transport
 *   publishOffer(rtc, reuse?)      create the room (or reuse one) and store
 *                                  a fresh offer; resolves to the JOINER
 *                                  secret that goes in the QR fragment
 *   awaitJoiner(rtc, opts)         long-poll for the answer in background,
 *                                  routing RoomGoneError vs other errors
 *   buildInviteUrl(opts)           `${origin}/${page}/${roomId}#${secret}:${K}`
 *   renderInvite(container, url, deps)  QR canvas + copyable link
 *   sendWithRetry(rtc, msg, label, logger)  sendMessage with short backoff
 *
 * Depends on window.QRCode (qrcode.min.js) for renderInvite only.
 * Generated with the help of Claude Code.
 */
(function () {
    'use strict';

    // The transport callbacks both pages wire. Listed explicitly (rather
    // than copying every key of `handlers`) so a typo in a caller shows up
    // as a missing callback instead of a silently ignored property.
    const RTC_CALLBACKS = [
        'onConnected', 'onDisconnected', 'onMessage', 'onStateChange',
        'onConnectionTypeDetected', 'onReconnecting', 'onReconnected',
    ];

    /**
     * Attach the page's handlers to a freshly created transport. Pages
     * recreate the transport on every reconnect, so this runs several
     * times per session; keeping it in one place avoids the callback list
     * drifting between the init / reconnect / new-pairing paths.
     * @param {object} rtc - RacingTransport (or anything with on* slots)
     * @param {object} handlers - { onConnected, onDisconnected, ... }
     */
    function wire(rtc, handlers) {
        for (const name of RTC_CALLBACKS) {
            if (typeof handlers[name] === 'function') rtc[name] = handlers[name];
        }
    }

    /**
     * Make the room joinable: create it (or re-enter an existing one) and
     * store a fresh SDP offer.
     *
     * The offer is stored BEFORE the caller renders the QR so the room is
     * already joinable the instant the QR is scannable. With trickle ICE
     * createOfferAndStore is about 1 RTT (the offer is posted without
     * waiting for candidate gathering), so this does not delay the QR.
     *
     * @param {object} rtc - transport created with Transport.createForReceiver()
     *   (the "receiver" transport role is the signaling host role)
     * @param {{roomId: string, hostSecret: string, joinerSecret: string}|null} [reuse]
     *   Same-room reconnect: keep the room id and both secrets so the QR
     *   already displayed (or already scanned) stays valid. Null creates a
     *   brand-new room.
     * @returns {Promise<string>} the joiner's room secret (QR fragment part 1)
     */
    async function publishOffer(rtc, reuse) {
        let joinerSecret;
        if (reuse) {
            rtc.roomId = reuse.roomId;
            rtc.roomSecret = reuse.hostSecret;
            joinerSecret = reuse.joinerSecret;
        } else {
            // createRoom stores the host secret as rtc.roomSecret (our own
            // credential); `secret` is the joiner's and only goes in the QR.
            const info = await rtc.createRoom();
            joinerSecret = info.secret;
        }
        await rtc.createOfferAndStore();
        return joinerSecret;
    }

    /**
     * Long-poll for the joiner's answer without blocking the caller.
     * RoomGoneError means the server dropped the room (10 min TTL): the QR
     * is dead and the caller must start a brand-new room. Any other error
     * is surfaced through onError. A close() of the transport resolves the
     * poll silently, which is what the reconnect paths rely on.
     * @param {object} rtc
     * @param {{logger: object, onRoomGone: Function, onError: Function}} opts
     */
    function awaitJoiner(rtc, opts) {
        rtc.waitForAnswer().catch(e => {
            opts.logger.error('Failed waiting for answer: ' + e.message);
            if (e && e.name === 'RoomGoneError') {
                opts.onRoomGone();
                return;
            }
            opts.onError(e);
        });
    }

    /**
     * Build the invite URL printed in the QR code.
     *
     * The fragment (after #) never reaches the server in HTTP requests.
     * It carries SECRET:K where SECRET is the joiner's room secret and K
     * the QR secret that binds the key derivation, so a signaling MITM
     * (who sees neither) cannot pass key-confirm. Callers must never log
     * the returned string.
     *
     * Receiver-only auth (AUTH_SCOPE=receiver): /api/config hands out a
     * senderOrigin (the OPEN host) so the unauthenticated joiner lands
     * there instead of the gated host (which would bounce it to SSO). It
     * is the same app, so the QR parser's foreign-origin defense on that
     * host is unaffected. In the default mode senderOrigin is null and the
     * page's own origin is used.
     *
     * @param {{origin: string, page: 'send'|'receive', roomId: string,
     *          joinerSecret: string, qrSecret: string}} o
     *   page: which page the joiner opens. 'send' in the normal flow (the
     *   joiner sends files), 'receive' in reverse mode (the joiner
     *   receives them).
     * @returns {string}
     */
    function buildInviteUrl(o) {
        if (o.page !== 'send' && o.page !== 'receive') {
            throw new Error('buildInviteUrl: page must be "send" or "receive"');
        }
        return `${o.origin}/${o.page}/${o.roomId}#${o.joinerSecret}:${o.qrSecret}`;
    }

    /**
     * Render the QR code plus a copyable link into `container`.
     *
     * Built with createElement and .value / .textContent (never innerHTML
     * with the URL) so the URL is never fed through HTML parsing.
     * On a QR rendering failure the link alone is shown so the user can
     * still copy it.
     *
     * @param {HTMLElement} container - emptied, then filled
     * @param {string} url - invite URL (contains secrets: do not log)
     * @param {{i18n: object, logger: object}} deps
     * @returns {Promise<boolean>} true when the QR canvas rendered
     */
    async function renderInvite(container, url, deps) {
        const { i18n, logger } = deps;
        container.replaceChildren();
        try {
            const canvas = document.createElement('canvas');
            await window.QRCode.toCanvas(canvas, url, {
                width: 280,
                margin: 2,
                errorCorrectionLevel: 'M', // Medium error correction: the URL is short
            });
            container.appendChild(canvas);

            const urlBox = document.createElement('div');
            urlBox.style.cssText = 'margin-top: 12px; text-align: center; width: 100%;';

            const urlLabel = document.createElement('p');
            urlLabel.style.cssText = 'margin: 0 0 6px 0; color: #666; font-size: 0.85rem;';
            urlLabel.textContent = i18n.t('receive.orCopyLink');

            const urlRow = document.createElement('div');
            urlRow.style.cssText = 'display: flex; gap: 6px; align-items: center;';

            const urlInput = document.createElement('input');
            urlInput.type = 'text';
            urlInput.value = url; // .value assignment is safe: no HTML parsing
            urlInput.readOnly = true;
            urlInput.id = 'qr-url-input';
            urlInput.style.cssText = 'flex: 1; padding: 8px 10px; font-size: 0.75rem; border-radius: 5px; border: 1px solid #ccc; background: #f8f9fa; font-family: monospace;';
            urlInput.addEventListener('click', () => urlInput.select());

            const copyBtn = document.createElement('button');
            copyBtn.style.cssText = 'padding: 8px 12px; border: 1px solid #ccc; border-radius: 5px; background: #fff; cursor: pointer; font-size: 0.85rem;';
            copyBtn.title = i18n.t('receive.copy');
            copyBtn.textContent = '📋';
            copyBtn.addEventListener('click', () => {
                navigator.clipboard.writeText(url)
                    .then(() => { copyBtn.textContent = '✓'; })
                    .catch(() => { urlInput.select(); });
            });

            urlRow.appendChild(urlInput);
            urlRow.appendChild(copyBtn);
            urlBox.appendChild(urlLabel);
            urlBox.appendChild(urlRow);
            container.appendChild(urlBox);
            logger.success('QR code generated');
            return true;
        } catch (e) {
            logger.error('QR code generation failed: ' + e.message);
            const fallbackWrap = document.createElement('div');
            fallbackWrap.style.cssText = 'padding: 20px; text-align: center;';
            const fallbackMsg = document.createElement('p');
            fallbackMsg.style.cssText = 'color: var(--danger); margin-bottom: 10px;';
            fallbackMsg.textContent = i18n.t('receive.qrFailed');
            const fallbackInput = document.createElement('input');
            fallbackInput.type = 'text';
            fallbackInput.value = url;
            fallbackInput.readOnly = true;
            fallbackInput.style.cssText = 'width: 100%; padding: 10px; font-size: 0.8rem; border-radius: 5px; border: 1px solid var(--line);';
            fallbackInput.addEventListener('click', () => fallbackInput.select());
            fallbackWrap.appendChild(fallbackMsg);
            fallbackWrap.appendChild(fallbackInput);
            container.replaceChildren(fallbackWrap);
            return false;
        }
    }

    /**
     * Send a control message, retrying on a short backoff while the
     * underlying channel still reports not-open. The legitimate "data
     * channel just became open" gap is sub-second on a healthy connection;
     * longer means a real failure that the caller should surface. Used by
     * both the receiver (public-key, key-confirm, resume offers) and the
     * sender (key-confirm), whichever signaling role they hold.
     * @returns {Promise<boolean>} true once a send was accepted
     */
    async function sendWithRetry(rtc, message, label, logger) {
        const delaysMs = [0, 50, 150, 300, 600, 1200];
        for (const d of delaysMs) {
            if (d > 0) await new Promise(r => setTimeout(r, d));
            if (rtc.sendMessage(message)) {
                if (d > 0) logger.info(`Sent ${label} after ${d}ms retry`);
                return true;
            }
        }
        logger.error(`Failed to send ${label} after retries - peer will not advance`);
        return false;
    }

    // Frozen like the other connection modules so a hostile script cannot
    // swap buildInviteUrl (to leak K) or publishOffer from outside.
    window.HostConnect = Object.freeze({
        wire,
        publishOffer,
        awaitJoiner,
        buildInviteUrl,
        renderInvite,
        sendWithRetry,
    });
})();
