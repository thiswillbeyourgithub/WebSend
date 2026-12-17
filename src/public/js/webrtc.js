/**
 * WebRTC module for WebSend
 * Handles peer-to-peer connection establishment and data channel communication.
 * Uses server-based signaling for SDP exchange.
 */

/** Thrown when the room is gone (404) — should not trigger the retry loop. */
class RoomGoneError extends Error {
    constructor(msg = 'Room expired or not found') {
        super(msg);
        this.name = 'RoomGoneError';
    }
}

class WebSendRTC {
    constructor() {
        this.tag = 'RTC';
        this.pc = null;
        this.dataChannel = null;
        this.iceServers = [];
        this.roomId = null;
        // OUR room credential, sent as X-Room-Secret: the host secret on
        // the receiver, the QR (sender) secret on the sender. The server
        // checks the role per route (see roomRoleForSecret in server.js).
        this.roomSecret = null;
        this.isOfferer = false; // True for receiver, false for sender

        // Callbacks
        this.onConnected = null;
        this.onDisconnected = null;
        this.onMessage = null;
        this.onStateChange = null;
        this.onConnectionTypeDetected = null; // Called when we know if direct or relay

        // Receive state + file-ack state are managed by PayloadAssembler so
        // WS, LP, and WebRTC all share a single record-parsing implementation
        // (see transport-assembler.js). The host fields installed here are:
        //   _lastLoggedDecile, _sessionTotalBytes, _abusiveTeardown,
        //   _fileAckResolve, _fileAckReject, _fileAckTimeout, and the
        //   _v2* record parser fields.
        window.PayloadAssembler.initState(this);
        this._FILE_ACK_TIMEOUT_MS = 30000; // 30s timeout for receiver to ack

        // ICE candidate handling
        this.pendingIceCandidates = [];
        this.remoteDescriptionSet = false;

        // ICE candidate polling state
        // After the initial fetch of remote candidates, we poll for newly trickled
        // candidates until the connection succeeds or fails. This is needed because
        // candidates arrive asynchronously and the one-shot fetch may miss late ones.
        this._icePollTimer = null;
        this._icePollRemoteSide = null; // 'offer' or 'answer' — the side we fetch from
        this._knownRemoteCandidateCount = 0;
        // Backoff gate so a 429 / 5xx from the ICE poll endpoint doesn't keep
        // the 1 Hz setInterval hammering the server while we're already blocked.
        this._icePollBackoffUntil = 0;

        // Connection timeout — if WebRTC doesn't reach 'connected' or 'failed' within
        // this duration (e.g. TURN server unreachable), we force-fail instead of polling
        // forever. Configurable via TURN_TIMEOUT env var (default: 15s).
        this._connectionTimeout = null;
        this._CONNECTION_TIMEOUT_MS = 15000; // default, overridden by server config

        // Sender-side wait for the receiver's offer to appear. The receiver
        // stores its offer before rendering the QR, so this is belt-and-
        // braces: if a sender still lands in a room-exists-but-no-offer-yet
        // state (slow receiver network, manual URL entry mid-setup), it
        // polls briefly instead of failing the whole join.
        this._OFFER_WAIT_MS = 10000;
        this._OFFER_POLL_INTERVAL_MS = 500;

        // AbortController for in-flight long-polls (waitForAnswer). close()
        // aborts it so a subsequent reconnect doesn't run two polling loops
        // concurrently against the same/old room.
        this._abortController = new AbortController();
    }

    /**
     * Build headers object with room secret for authenticated API calls.
     * All room-related endpoints require the X-Room-Secret header.
     * @param {Object} extraHeaders - Additional headers to include
     * @returns {Object} Headers object with X-Room-Secret
     */
    getAuthHeaders(extraHeaders = {}) {
        const headers = { ...extraHeaders };
        if (this.roomSecret) {
            headers['X-Room-Secret'] = this.roomSecret;
        }
        return headers;
    }

    /**
     * Initialize by fetching ICE server configuration from server
     */
    async init() {
        logger.info('Fetching ICE server configuration...');
        // Retry with backoff: a transient /api/config failure (rate limit,
        // network blip) used to silently fall back to Google STUN only,
        // losing TURN/TURNS for the entire session.
        const retryDelays = [500, 1500, 3000];
        let lastErr;
        let config = null;
        for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
            try {
                const response = await fetch('/api/config');
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                config = await response.json();
                break;
            } catch (e) {
                lastErr = e;
                if (attempt < retryDelays.length) {
                    logger.warn(`Failed to fetch config (attempt ${attempt + 1}): ${e.message} — retrying in ${retryDelays[attempt]}ms`);
                    await new Promise(r => setTimeout(r, retryDelays[attempt]));
                }
            }
        }
        if (config) {
            this.iceServers = config.iceServers;
            // iceTransportPolicy: 'relay' forces TURN-only (set by DEV_FORCE_CONNECTION on server)
            this.iceTransportPolicy = config.iceTransportPolicy || 'all';
            // Enable DEV mode in logger if server has it enabled
            this._devMode = !!config.dev;
            if (config.dev) {
                logger.setDevMode(true);
            }
            if (config.forceConnection) {
                logger.warn(`DEV_FORCE_CONNECTION=${config.forceConnection} — ICE servers filtered for debugging`);
            }
            if (config.turnTimeout) {
                this._CONNECTION_TIMEOUT_MS = config.turnTimeout * 1000;
            }
            logger.success(`Got ${this.iceServers.length} ICE servers (transport policy: ${this.iceTransportPolicy})`);
            // Surface protocol breakdown in plain logs so the user can tell at
            // a glance whether TURNS was actually offered for this session.
            const breakdown = { stun: 0, turn: 0, turns: 0 };
            this.iceServers.forEach(s => {
                const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
                urls.forEach(u => {
                    if (typeof u !== 'string') return;
                    if (u.startsWith('turns:')) breakdown.turns++;
                    else if (u.startsWith('turn:')) breakdown.turn++;
                    else if (u.startsWith('stun:')) breakdown.stun++;
                });
            });
            logger.info(`ICE breakdown: STUN=${breakdown.stun}, TURN=${breakdown.turn}, TURNS=${breakdown.turns}`);
            logger.debug('CONFIG', 'ICE servers loaded', { servers: this.iceServers, iceTransportPolicy: this.iceTransportPolicy });
            // Fire-and-forget ICE server reachability check (DEV mode only)
            this.diagnoseIceServers();
        } else {
            logger.warn('Failed to fetch config after retries, using defaults: ' + (lastErr ? lastErr.message : 'unknown'));
            this.iceServers = [
                { urls: 'stun:stun.l.google.com:19302' }
            ];
        }
    }

    /**
     * Create the RTCPeerConnection with configured ICE servers
     */
    createPeerConnection() {
        logger.info('Creating peer connection...');

        this.pc = new RTCPeerConnection({
            iceServers: this.iceServers,
            iceTransportPolicy: this.iceTransportPolicy
        });

        // Trickle ICE: candidates are relayed through the server as they are
        // gathered. This is the PRIMARY candidate-exchange mechanism: both
        // sides store their SDP immediately after setLocalDescription (with
        // few or no embedded candidates) so the room is joinable in ~1 RTT
        // instead of after a full ICE gather (up to 15s with TURNS). The
        // remote side polls /ice/{offer,answer} at 1 Hz to pick these up.
        this.pc.onicecandidate = (event) => {
            // Browsers emit an "end-of-candidates" signal as a non-null
            // RTCIceCandidate whose .candidate string is empty. Skip it:
            // the server rejects empty candidate strings with a 400.
            if (event.candidate && event.candidate.candidate) {
                const cand = event.candidate;
                // cand.url (Firefox) / event.url (Chromium) names the ICE server
                // that produced this candidate. Surfacing it makes TURN vs TURNS
                // visible in the gather log without needing getStats().
                const sourceUrl = cand.url || event.url || '';
                let label = cand.type || 'unknown';
                if (cand.type === 'relay' && sourceUrl) {
                    if (sourceUrl.startsWith('turns:')) {
                        label = `relay via TURNS(TLS) ${sourceUrl}`;
                    } else if (sourceUrl.startsWith('turn:')) {
                        label = `relay via TURN/${cand.protocol || '?'} ${sourceUrl}`;
                    }
                } else if ((cand.type === 'srflx' || cand.type === 'prflx') && sourceUrl) {
                    label = `${cand.type} via ${sourceUrl}`;
                }
                logger.info(`ICE candidate: ${label}`);
                logger.debug('ICE', 'Local candidate generated', {
                    type: cand.type,
                    protocol: cand.protocol,
                    address: cand.address,
                    port: cand.port,
                    url: sourceUrl || null,
                    relatedAddress: cand.relatedAddress,
                    relatedPort: cand.relatedPort,
                    candidateStr: cand.candidate?.substring(0, 120)
                });

                // Send to server with room secret for authorization
                if (this.roomId) {
                    const endpoint = this.isOfferer ? 'offer' : 'answer';
                    fetch(`/api/rooms/${this.roomId}/ice/${endpoint}`, {
                        method: 'POST',
                        headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
                        body: JSON.stringify(cand.toJSON())
                    }).catch(e => logger.warn('Failed to send ICE candidate: ' + e.message));
                }
            } else {
                logger.info('ICE gathering complete');
                logger.debug('ICE', 'Gathering finished, all candidates sent');
            }
        };

        // onicecandidateerror fires once per STUN/TURN/TURNS server that fails
        // to produce a candidate. errorCode + url + address/port let us tell
        // coturn-auth failures (401) apart from DNS (701), network (>=700),
        // or coturn-side errors (5xx). Without this handler the user only
        // sees "no relay candidate gathered" with no clue why.
        this.pc.onicecandidateerror = (event) => {
            const url = event.url || '(unknown server)';
            const code = event.errorCode;
            const text = event.errorText || '';
            // event.address is the LOCAL interface Chrome used to reach the
            // STUN/TURN server. Its address family implies which family of the
            // remote endpoint was queried (Chrome picks a local interface per
            // family, then resolves the matching A/AAAA on the remote).
            // Surfacing IPv4/IPv6 explicitly disambiguates dual-stack 701s
            // where one family works and the other does not.
            const localAddr = event.address || '';
            let family = '';
            if (localAddr.includes(':')) family = 'IPv6';
            else if (/\d+\.\d+\.\d+\.\d+/.test(localAddr)) family = 'IPv4';
            const familyTag = family ? ` [${family}]` : '';
            const hint = this._explainIceError(code, url);
            // 701 (host lookup error) routinely fires for the failing half of
            // a dual-stack gather while the other half succeeds. Logging it at
            // ERROR makes benign noise look fatal; warn is the right level.
            const logFn = code === 701 ? logger.warn : logger.error;
            logFn.call(logger, `ICE error from ${url}${familyTag}: code=${code} "${text}" :: ${hint}`);
            logger.debug('ICE', 'ICE candidate error', {
                url,
                errorCode: code,
                errorText: text,
                address: event.address,
                port: event.port,
                family: family || null,
                hostCandidate: event.hostCandidate
            });
        };

        // Monitor connection state
        this.pc.onconnectionstatechange = () => {
            const state = this.pc.connectionState;
            logger.info(`Connection state: ${state}`);
            logger.debug('CONNECTION', 'Peer connection state changed', {
                connectionState: state,
                iceConnectionState: this.pc.iceConnectionState,
                iceGatheringState: this.pc.iceGatheringState,
                signalingState: this.pc.signalingState
            });
            if (this.onStateChange) {
                this.onStateChange(state);
            }
            if (state === 'connected') {
                logger.success('Peer connection established!');
                // Cancel any pending disconnect grace timer (recovery from transient "disconnected")
                if (this._disconnectTimer) {
                    clearTimeout(this._disconnectTimer);
                    this._disconnectTimer = null;
                }
                this._clearVisibilityResume();
                this.stopIceCandidatePolling();
                if (this.onConnected) this.onConnected();
                this.detectConnectionType();
            } else if (state === 'failed') {
                // Gather diagnostic info to explain WHY the connection failed
                this._logConnectionFailure();
                if (this.onDisconnected) this.onDisconnected();
            } else if (state === 'disconnected') {
                // "disconnected" is often transient in WebRTC (ICE may recover),
                // and is *expected* while the page is backgrounded (the user
                // opened the native file/photo picker or switched apps) because
                // the browser suspends the connection. Defer the terminal
                // decision rather than tearing down a session that will almost
                // certainly self-heal on resume. See _scheduleDisconnectGrace.
                this._scheduleDisconnectGrace();
            }
        };

        this.pc.oniceconnectionstatechange = () => {
            const iceState = this.pc.iceConnectionState;
            logger.info(`ICE connection state: ${iceState}`);
            logger.debug('ICE', 'ICE connection state changed', {
                iceConnectionState: iceState,
                connectionState: this.pc.connectionState
            });

            if (iceState === 'failed') {
                logger.error('ICE connection failed: no working network path between peers');
                logger.error('Likely causes: (1) symmetric NATs and no TURN/TURNS relay reachable, (2) coturn down or wrong port, (3) coturn rejected credentials. See preceding "ICE error from ..." lines for the precise per-server failure.');
            }
        };

        // Handle incoming data channel (for sender side when receiver creates one)
        this.pc.ondatachannel = (event) => {
            logger.info('Received data channel from peer');
            this.setupDataChannel(event.channel);
        };
    }

    /**
     * Decide when a transient "disconnected" should be treated as a real
     * drop. WebRTC frequently reports "disconnected" for a few seconds
     * before ICE re-establishes, and *always* reports it while the page is
     * backgrounded (e.g. the user opened the native file/photo picker, or
     * switched apps) because the browser suspends the connection. Tearing
     * the session down in that window is the "too eager to disconnect"
     * pitfall: the user returns from the picker to a dead pairing and a
     * fresh verification ceremony.
     *
     * So while the page is hidden we do NOT declare a disconnect at all.
     * We arm a one-shot visibilitychange listener and only start the short
     * recovery grace once the page is visible again, giving ICE a chance to
     * recover on resume. If it recovers, onconnectionstatechange fires
     * "connected" and cancels everything; only if the grace expires while
     * we are visible and still disconnected do we notify onDisconnected.
     */
    _scheduleDisconnectGrace() {
        if (this._disconnectTimer) {
            clearTimeout(this._disconnectTimer);
            this._disconnectTimer = null;
        }
        const hidden = (typeof document !== 'undefined' && document.visibilityState === 'hidden');
        if (hidden) {
            logger.warn('Peer connection disconnected while page hidden (likely file picker / app switch) — deferring teardown until the page is visible again');
            this._armVisibilityResume();
            return;
        }
        logger.warn('Peer connection disconnected — waiting 5s for recovery...');
        this._disconnectTimer = setTimeout(() => {
            if (this.pc && this.pc.connectionState === 'disconnected') {
                logger.error('Peer connection did not recover after 5s');
                this._logConnectionFailure();
                if (this.onDisconnected) this.onDisconnected();
            }
        }, 5000);
    }

    /**
     * Arm a one-shot visibilitychange listener that re-evaluates the
     * disconnect once the page returns to the foreground. Idempotent: a
     * second disconnect event while already armed does not stack listeners.
     */
    _armVisibilityResume() {
        if (this._visibilityResumeHandler) return;
        if (typeof document === 'undefined') return;
        this._visibilityResumeHandler = () => {
            if (document.visibilityState !== 'visible') return;
            this._clearVisibilityResume();
            // Back in the foreground. If ICE already recovered, the
            // "connected" handler cleared our state and pc is no longer
            // disconnected, so this is a no-op. Otherwise run the normal
            // short grace now that we can meaningfully time recovery.
            if (this.pc && this.pc.connectionState === 'disconnected') {
                this._scheduleDisconnectGrace();
            }
        };
        document.addEventListener('visibilitychange', this._visibilityResumeHandler);
    }

    /** Remove any armed visibilitychange resume listener. */
    _clearVisibilityResume() {
        if (this._visibilityResumeHandler && typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', this._visibilityResumeHandler);
        }
        this._visibilityResumeHandler = null;
    }

    /**
     * Set up the data channel with event handlers
     * @param {RTCDataChannel} channel
     */
    setupDataChannel(channel) {
        this.dataChannel = channel;
        this.dataChannel.binaryType = 'arraybuffer';
        logger.debug('DATACHANNEL', 'Setting up data channel', {
            label: channel.label,
            id: channel.id,
            ordered: channel.ordered,
            readyState: channel.readyState
        });

        this.dataChannel.onopen = () => {
            logger.success('Data channel open');
            logger.debug('DATACHANNEL', 'Channel opened', {
                label: channel.label,
                bufferedAmount: channel.bufferedAmount
            });
        };

        this.dataChannel.onclose = () => {
            logger.info('Data channel closed');
            logger.debug('DATACHANNEL', 'Channel closed');
            // Fail any in-flight sendFile waiting on an ack. Without this the
            // sender would otherwise time out 30s later for a transfer that is
            // already known-doomed.
            window.PayloadAssembler.rejectFileAck(this, new Error('Data channel closed before file-ack arrived'));
        };

        this.dataChannel.onerror = (event) => {
            const errorMsg = event.error ? event.error.message : (event.message || 'Unknown error');
            logger.error('Data channel error: ' + errorMsg);
            logger.debug('DATACHANNEL', 'Channel error', { error: errorMsg });
            window.PayloadAssembler.rejectFileAck(this, new Error('Data channel error: ' + errorMsg));
        };

        this.dataChannel.onmessage = (event) => {
            this.handleMessage(event.data);
        };
    }

    /**
     * Handle incoming messages on the data channel.
     * File transfers now only reveal the padded encrypted size in the file-start
     * message. Actual metadata (name, type, original size) is encrypted inside
     * the payload and extracted by the application layer after decryption.
     *
     * @param {string|ArrayBuffer} data
     */
    handleMessage(data) {
        if (typeof data === 'string') {
            // Wire-level size cap: refuse before JSON.parse so a hostile
            // peer cannot force a multi-MB allocation by sending a huge
            // JSON string. Legitimate control messages top out around a
            // few hundred bytes (sender-public-key is the largest). We
            // also approximate UTF-16 byte size as 2x string length for
            // the comparison so an attacker cannot use astral codepoints
            // to balloon memory at half the apparent character cost.
            if (data.length * 2 > Protocol.MAX_CONTROL_MSG_BYTES) {
                logger.error(`Dropping oversized control message (${data.length} chars)`);
                return;
            }
            let msg;
            try {
                msg = JSON.parse(data);
            } catch (e) {
                logger.error('Failed to parse message: ' + e.message);
                return;
            }
            // Validate wire messages. 'progress' and 'file-segment' are local
            // synthetic events (never on the wire) so they bypass this path.
            const vr = Protocol.validate(msg);
            if (!vr.ok) {
                logger.error('Dropping inbound message: ' + vr.error);
                return;
            }
            logger.info(`Received message type: ${msg.type}`);

            // file-start / file-end / file-ack / file-nack are handled by the
            // shared PayloadAssembler. Anything else is dispatched to onMessage.
            if (!window.PayloadAssembler.handleControl(this, msg)) {
                if (this.onMessage) this.onMessage(msg);
            }
            return;
        }
        // Binary data (record chunk). PayloadAssembler enforces the same
        // defense-in-depth bounds the WS/LP transports use:
        //   1. chunk arrives before a valid file-start (parser disarmed)
        //   2. record length or seq out of bounds (framing desync/hostile)
        //   3. session aggregate would exceed Protocol.MAX_TOTAL_SESSION_BYTES
        // On any breach it calls back into _abortTransport(reason) below.
        const buf = (data instanceof ArrayBuffer) ? data : (data && data.buffer) || data;
        window.PayloadAssembler.handleBinary(this, buf);
    }

    /**
     * PayloadAssembler hook: tear down the WebRTC transport on detected
     * protocol abuse. The assembler has already discarded the partial
     * receive buffer and latched _abusiveTeardown; we just need to close
     * the data channel and peer connection. onDisconnected is fired by
     * the assembler after this returns, so we do not call it here.
     */
    _abortTransport(_reason) {
        try { if (this.dataChannel) this.dataChannel.close(); } catch (_) {}
        try { if (this.pc) this.pc.close(); } catch (_) {}
    }

    /**
     * Send a text message (JSON) over the data channel
     * @param {Object} message
     */
    sendMessage(message) {
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
            logger.error('Data channel not open');
            return false;
        }
        const vr = Protocol.validate(message);
        if (!vr.ok) {
            logger.error('Refusing to send invalid message: ' + vr.error);
            return false;
        }
        this.dataChannel.send(JSON.stringify(message));
        return true;
    }

    /**
     * True when the data channel can carry traffic right now. Same
     * probe the WS/LP transports expose, so RacingTransport (and the
     * SenderSend drain gate behind it) can ask any inner uniformly.
     */
    isConnected() {
        return !!this.dataChannel && this.dataChannel.readyState === 'open';
    }

    /**
     * Send (or resume sending) a file over the data channel as sealed v2
     * records. This transport never sees plaintext: SegmentStream.pump
     * pulls already-encrypted records from {segmentSender} and slices
     * them into 16 KiB data-channel chunks via the io primitives below.
     *
     * @param {Object} segmentSender - From SegmentStream.createSender
     * @param {Function} onProgress - (percent, deliveredBytes, totalBytes)
     * @param {number} [resumeFromSeq] - Continue an interrupted transfer
     *     from this record. Set by SenderSend after the receiver answered
     *     our file-resume-offer; no file-start is sent (the receiver kept
     *     its verified segments and was re-keyed via file-resume-ack).
     *
     * A drop mid-transfer throws TransientDisconnectError (tagged
     * .transient, .nextSeq) so SenderSend pauses the queue head for a
     * resume instead of failing the file: same contract as WS/LP.
     */
    async sendFile(segmentSender, onProgress, resumeFromSeq) {
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
            // Throw (not `return false`): a falsy resolve would let
            // sendOnePhoto run its post-transfer tail (finishHash) and
            // fail the file even though nothing was sent. Same contract
            // as ws-transport.js / lp-transport.js.
            logger.error('Data channel not open, cannot send file');
            const err = new window.TransientDisconnectError(
                'Data channel not open at sendFile start', resumeFromSeq || 0);
            if (!resumeFromSeq) err.beforeFileStart = true;
            throw err;
        }

        if (this._fileAckInFlight) {
            throw new Error('sendFile already in progress, wait for the previous transfer to finish');
        }
        this._fileAckInFlight = true;
        // Forget any segment-nack left over from a previous, concluded
        // transfer; only nacks for THIS transfer may trigger a rewind.
        this._segmentNackSeq = null;

        try {
            const io = {
                chunkSize: 16384, // 16KB chunks
                sendControl: (message) => this.sendMessage(message),
                // Report bytes actually handed off to the network, not bytes
                // written into the local send buffer, so the sender's % and
                // rate track the receiver's instead of running ahead by up
                // to the bufferedAmount high-water mark.
                backlogBytes: () => (this.dataChannel ? this.dataChannel.bufferedAmount : 0),
                sendChunk: async (chunk) => {
                    while (this.dataChannel && this.dataChannel.readyState === 'open'
                            && this.dataChannel.bufferedAmount > 1024 * 1024) {
                        await new Promise(resolve => setTimeout(resolve, 50));
                    }
                    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
                        throw new window.TransientDisconnectError('Data channel closed mid-transfer');
                    }
                    this.dataChannel.send(chunk);
                },
                // Receiver verdict: file-ack value, or {segmentNack: seq}.
                // PayloadAssembler.handleControl routes the ack messages into
                // resolveFileAck/rejectFileAck so the in-flight flag and ack
                // state are cleared exactly once across all three transports.
                waitForAck: () => new Promise((resolve, reject) => {
                    window.PayloadAssembler.setupFileAck(this, resolve, reject, this._FILE_ACK_TIMEOUT_MS);
                }),
            };
            // transfer() owns the record pump, the file-end, and the
            // segment-nack → rewind → resend retry tail.
            return await window.SegmentStream.transfer(segmentSender, io, onProgress, resumeFromSeq);
        } finally {
            // Clear in-flight flag in every exit path. Ack-state pointers are
            // already null after resolveFileAck/rejectFileAck; if we threw
            // before installing them, there is nothing to clear.
            this._fileAckInFlight = false;
        }
    }

    // ============ Server-based Signaling ============

    /**
     * Create a room on the server (for receiver).
     * Returns the room ID plus both per-role secrets: `secret` is the
     * sender's (goes in the QR code URL), `hostSecret` is ours and becomes
     * this.roomSecret so every receiver-side call authenticates as host.
     * @returns {Promise<{roomId: string, secret: string, hostSecret: string}>}
     */
    async createRoom() {
        logger.debug('SIGNALING', 'Creating room...');
        const response = await fetch('/api/rooms', { method: 'POST' });
        if (!response.ok) {
            // Without this guard, a 429/5xx leaves data.roomId undefined, and
            // every subsequent /api/rooms/undefined/... call returns 404 with
            // no useful error surfaced to the user.
            const retryAfter = response.headers.get('Retry-After');
            const suffix = retryAfter ? ` (retry after ${retryAfter}s)` : '';
            throw new Error(`Failed to create room (HTTP ${response.status})${suffix}`);
        }
        const data = await response.json();
        this.roomId = data.roomId;
        this.roomSecret = data.hostSecret;
        logger.info(`Created room: ${this.roomId}`);
        logger.debug('SIGNALING', 'Room created', { roomId: this.roomId });
        return { roomId: this.roomId, secret: data.secret, hostSecret: data.hostSecret };
    }

    /**
     * Create an offer and store it on the server (for receiver)
     * @returns {Promise<{roomId: string}>}
     */
    async createOfferAndStore() {
        this.isOfferer = true;

        // Step 1: Create peer connection
        logger.info('[Step 1/3] Creating peer connection...');
        this.createPeerConnection();

        // Step 2: Create data channel and SDP offer
        logger.info('[Step 2/3] Creating data channel and SDP offer...');
        const dc = this.pc.createDataChannel('websend', { ordered: true });
        this.setupDataChannel(dc);

        const offer = await this.pc.createOffer();
        await this.pc.setLocalDescription(offer);
        logger.info('[Step 2/3] Offer created, gathering ICE candidates in background...');
        logger.debug('SIGNALING', 'Local description set', {
            type: offer.type,
            sdpLength: offer.sdp?.length
        });

        // Step 3: Store the offer immediately (trickle ICE). Candidates are
        // relayed via POST /api/rooms/:id/ice/offer as they are gathered and
        // the sender polls that endpoint, so blocking here on full gathering
        // (up to 15s for a TURNS Allocate) only delayed the room becoming
        // joinable without making the connection any more reliable.
        logger.info('[Step 3/3] Storing offer on signaling server...');
        const fullOffer = {
            type: this.pc.localDescription.type,
            sdp: this.pc.localDescription.sdp
        };

        const response = await fetch(`/api/rooms/${this.roomId}/offer`, {
            method: 'POST',
            headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(fullOffer)
        });

        if (!response.ok) {
            throw new Error(`Failed to store offer on server (HTTP ${response.status})`);
        }

        logger.success('Offer stored on server — ready for sender to connect');
        return { roomId: this.roomId };
    }

    /**
     * Wait for answer from server (for receiver)
     * Uses long-polling
     */
    async waitForAnswer() {
        logger.info('Waiting for sender to connect...');
        logger.debug('SIGNALING', 'Starting long-poll for answer', { roomId: this.roomId });

        while (true) {
            if (this._abortController.signal.aborted) {
                logger.debug('SIGNALING', 'waitForAnswer aborted by close() — exiting silently');
                return;
            }
            try {
                const response = await fetch(`/api/rooms/${this.roomId}/answer?wait=true`, {
                    headers: this.getAuthHeaders(),
                    signal: this._abortController.signal,
                });

                logger.debug('SIGNALING', 'Poll response', { status: response.status });

                if (response.status === 200) {
                    const answer = await response.json();
                    logger.info('Received answer from server');
                    logger.debug('SIGNALING', 'Answer received', {
                        type: answer.type,
                        sdpLength: answer.sdp?.length
                    });

                    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
                    this.remoteDescriptionSet = true;
                    logger.debug('SIGNALING', 'Remote description set');

                    // Process any pending ICE candidates
                    for (const candidate of this.pendingIceCandidates) {
                        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
                        logger.debug('ICE', 'Added pending remote candidate');
                    }
                    this.pendingIceCandidates = [];

                    // Fetch sender's ICE candidates and start polling for late arrivals
                    await this.fetchRemoteIceCandidates('answer');
                    this.startIceCandidatePolling('answer');
                    this._startConnectionTimeout();

                    logger.success('Answer processed');
                    return;
                } else if (response.status === 204) {
                    // No answer yet, continue polling
                    logger.debug('SIGNALING', 'No answer yet, continuing poll');
                    continue;
                } else if (response.status === 404) {
                    throw new RoomGoneError();
                } else {
                    // Unexpected status (401, 429, 5xx, ...). Without this branch
                    // the while(true) re-fetches immediately — a hot loop that
                    // hammers the server and can self-trigger rate limiting.
                    logger.warn(`Unexpected status ${response.status} from answer poll, backing off`);
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
            } catch (e) {
                // RoomGoneError is terminal — stop polling and propagate
                if (e instanceof RoomGoneError) throw e;
                // AbortError from close() — terminal, exit silently. The
                // caller (reconnect flow) has already discarded this rtc.
                if (e.name === 'AbortError' || this._abortController.signal.aborted) {
                    logger.debug('SIGNALING', 'waitForAnswer fetch aborted — exiting silently');
                    return;
                }
                // TypeError means a network failure (fetch rejected); retry after backoff
                logger.warn('Polling error, retrying: ' + e.message);
                await new Promise(resolve => setTimeout(resolve, 2000));
            }
        }
    }

    /**
     * Join a room and process offer (for sender).
     * Requires the room secret obtained from the QR code URL.
     * @param {string} roomId - The 6-character room ID
     * @param {string} secret - The room secret from URL hash fragment
     */
    async joinRoom(roomId, secret) {
        this.roomId = roomId;
        this.roomSecret = secret;
        this.isOfferer = false;

        // Step 1: Verify room exists and has an offer. The receiver renders
        // the QR as soon as the room id exists and posts its offer ~1 RTT
        // later, so a very fast sender (pasted URL, prefetched QR) can land
        // in the gap where the room exists but the offer is not stored yet.
        // Poll briefly instead of failing the whole join for that race.
        logger.info(`[Step 1/6] Checking room ${roomId} exists...`);
        const offerDeadline = Date.now() + this._OFFER_WAIT_MS;
        for (;;) {
            const checkResponse = await fetch(`/api/rooms/${roomId}`, {
                headers: this.getAuthHeaders()
            });
            if (!checkResponse.ok) {
                if (checkResponse.status === 401) {
                    throw new Error('Invalid room secret — the QR code may be corrupted or expired');
                }
                if (checkResponse.status === 404) {
                    // RoomGoneError (not a plain Error) so a reverse-mode
                    // receiver can stop retrying a dead room (receive.html
                    // rejoinHostedRoom); the message is unchanged for UIs.
                    throw new RoomGoneError('Room not found: it may have expired (rooms last 10 minutes)');
                }
                throw new Error(`Room check failed (HTTP ${checkResponse.status})`);
            }
            const roomInfo = await checkResponse.json();
            if (roomInfo.hasOffer) break;
            if (Date.now() >= offerDeadline) {
                throw new Error('Room exists but the receiver has not finished setting up yet — try again in a moment');
            }
            logger.info('[Step 1/6] Room found but offer not stored yet, retrying...');
            await new Promise(resolve => setTimeout(resolve, this._OFFER_POLL_INTERVAL_MS));
        }
        logger.success('[Step 1/6] Room found and offer is ready');

        // Step 2: Fetch receiver's SDP offer
        logger.info('[Step 2/6] Fetching receiver\'s connection offer...');
        const offerResponse = await fetch(`/api/rooms/${roomId}/offer`, {
            headers: this.getAuthHeaders()
        });
        if (!offerResponse.ok) {
            throw new Error(`Failed to get offer from server (HTTP ${offerResponse.status})`);
        }
        const offer = await offerResponse.json();
        logger.success('[Step 2/6] Got offer from receiver');

        // Step 3: Create peer connection and set remote description
        logger.info('[Step 3/6] Setting up peer connection...');
        this.createPeerConnection();
        await this.pc.setRemoteDescription(new RTCSessionDescription(offer));
        this.remoteDescriptionSet = true;

        // Step 4: Fetch receiver's trickle ICE candidates and start polling.
        // With trickle ICE the receiver's offer usually carries zero embedded
        // candidates, so polling /ice/offer is what actually feeds the
        // sender's checklist as the receiver's candidates arrive.
        logger.info('[Step 4/6] Fetching receiver\'s ICE candidates...');
        await this.fetchRemoteIceCandidates('offer');
        this.startIceCandidatePolling('offer');

        // Step 5: Create and send SDP answer
        logger.info('[Step 5/6] Creating connection answer...');
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        logger.info('[Step 5/6] Answer created, gathering ICE candidates in background...');

        // Step 6: Store the answer immediately (trickle ICE). Our candidates
        // are relayed via POST /api/rooms/:id/ice/answer as they are gathered
        // and the receiver polls that endpoint, so there is no reason to sit
        // through a full gather (up to 15s for a TURNS Allocate) first.
        logger.info('[Step 6/6] Sending answer to signaling server...');
        const fullAnswer = {
            type: this.pc.localDescription.type,
            sdp: this.pc.localDescription.sdp
        };

        const answerResponse = await fetch(`/api/rooms/${roomId}/answer`, {
            method: 'POST',
            headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(fullAnswer)
        });

        if (!answerResponse.ok) {
            throw new Error(`Failed to store answer on server (HTTP ${answerResponse.status})`);
        }

        logger.success('[Step 6/6] Answer sent — establishing peer connection...');

        // Start the connection-establishment timeout now that both SDPs have
        // been exchanged. With trickle ICE the budget also covers any relay
        // gathering still in flight (it started back at createPeerConnection),
        // which is why the default TURN_TIMEOUT keeps headroom over a TURNS
        // TCP+TLS+Allocate round (a few seconds on first use).
        this._startConnectionTimeout();
    }

    /**
     * Fetch remote ICE candidates from server and add any new ones.
     * Tracks how many candidates we've already processed to avoid duplicates.
     * @param {string} side - 'offer' or 'answer'
     */
    async fetchRemoteIceCandidates(side) {
        try {
            const response = await fetch(`/api/rooms/${this.roomId}/ice/${side}`, {
                headers: this.getAuthHeaders()
            });
            if (response.ok) {
                const data = await response.json();
                const allCandidates = data.candidates;
                // Only process candidates we haven't seen yet
                const newCandidates = allCandidates.slice(this._knownRemoteCandidateCount);
                if (newCandidates.length > 0) {
                    logger.debug('ICE', `Got ${newCandidates.length} new remote candidates (total: ${allCandidates.length})`);
                }
                this._knownRemoteCandidateCount = allCandidates.length;

                for (const candidate of newCandidates) {
                    if (this.remoteDescriptionSet) {
                        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
                        logger.info('Added remote ICE candidate');
                        logger.debug('ICE', 'Added remote candidate', {
                            candidateStr: candidate.candidate?.substring(0, 80)
                        });
                    } else {
                        this.pendingIceCandidates.push(candidate);
                        logger.debug('ICE', 'Queued remote candidate (remote desc not set yet)');
                    }
                }
            } else {
                // Without this branch the 1 Hz setInterval re-fires regardless
                // of status, so a server-side rate-limit block produces a wall
                // of identical 429s in the user's log. Honor Retry-After when
                // present, otherwise default to 2s (consistent with the
                // waitForAnswer backoff).
                const retryAfterHeader = response.headers.get('Retry-After');
                const retryAfterSec = Math.max(2, Number(retryAfterHeader) || 0);
                this._icePollBackoffUntil = Date.now() + retryAfterSec * 1000;
                logger.warn(`ICE poll got ${response.status}, backing off ${retryAfterSec}s`);
            }
        } catch (e) {
            logger.warn('Failed to fetch ICE candidates: ' + e.message);
        }
    }

    /**
     * Start polling for new remote ICE candidates.
     * Trickle ICE means candidates arrive asynchronously — a single fetch may miss
     * late-arriving candidates (especially STUN srflx). Polling every 1s until the
     * connection is established ensures we pick them all up.
     * @param {string} side - 'offer' or 'answer' — the remote side to poll
     */
    startIceCandidatePolling(side) {
        // Guard against double-start: a stray setInterval would orphan the
        // previous timer and double the request rate.
        if (this._icePollTimer) this.stopIceCandidatePolling();
        this._icePollRemoteSide = side;
        logger.debug('ICE', `Starting ICE candidate polling (${side} side)`);

        this._icePollTimer = setInterval(async () => {
            // Stop polling once connected or failed
            if (!this.pc || this.pc.connectionState === 'connected' || this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed') {
                this.stopIceCandidatePolling();
                return;
            }
            if (Date.now() < this._icePollBackoffUntil) return;
            await this.fetchRemoteIceCandidates(side);
        }, 1000);
    }

    /**
     * Stop ICE candidate polling and connection timeout.
     * Called when connection succeeds, fails, or times out.
     */
    stopIceCandidatePolling() {
        if (this._icePollTimer) {
            clearInterval(this._icePollTimer);
            this._icePollTimer = null;
            logger.debug('ICE', 'Stopped ICE candidate polling');
        }
        this._icePollBackoffUntil = 0;
        if (this._connectionTimeout) {
            clearTimeout(this._connectionTimeout);
            this._connectionTimeout = null;
        }
    }

    /**
     * Start a timeout that fires if WebRTC never reaches a terminal state.
     * Without this, a misconfigured TURN server (unreachable, bad credentials)
     * causes infinite polling with no user-visible error.
     */
    _startConnectionTimeout() {
        if (this._connectionTimeout) return; // already running
        this._connectionTimeout = setTimeout(() => {
            if (!this.pc) return;
            const state = this.pc.connectionState;
            const iceState = this.pc.iceConnectionState;
            // Only fire if still stuck in a non-terminal state
            if (state !== 'connected' && state !== 'failed' && state !== 'closed') {
                logger.error(`Connection timed out after ${this._CONNECTION_TIMEOUT_MS / 1000}s — WebRTC never connected`);
                logger.error(`Final states: connectionState=${state}, iceConnectionState=${iceState}`);
                logger.error('Likely causes: TURN/TURNS server unreachable, coturn rejected credentials, or firewall blocking the relay ports. Check earlier "ICE error from ..." lines for the precise failure.');
                this._logConnectionFailure();
                this.stopIceCandidatePolling();
                if (this.onDisconnected) this.onDisconnected();
            }
        }, this._CONNECTION_TIMEOUT_MS);
    }

    /**
     * Log detailed diagnostics when a connection fails.
     * Collects ICE candidate info, connection stats, and configuration to help
     * the user understand exactly what was tried and why it failed.
     */
    async _logConnectionFailure() {
        logger.error('=== CONNECTION FAILURE DIAGNOSTICS ===');
        logger.error(`ICE connection state: ${this.pc.iceConnectionState}`);
        logger.error(`ICE gathering state: ${this.pc.iceGatheringState}`);
        logger.error(`Signaling state: ${this.pc.signalingState}`);

        // Split configured servers by protocol so the user can immediately
        // see whether TURNS was actually in the offered set (the old log
        // collapsed turn: and turns: into a single "TURN: yes" flag).
        const config = this.pc.getConfiguration();
        const counts = { stun: 0, turn: 0, turns: 0 };
        const urlsByKind = { stun: [], turn: [], turns: [] };
        (config.iceServers || []).forEach(s => {
            const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
            urls.forEach(u => {
                if (typeof u !== 'string') return;
                if (u.startsWith('turns:')) { counts.turns++; urlsByKind.turns.push(u); }
                else if (u.startsWith('turn:')) { counts.turn++; urlsByKind.turn.push(u); }
                else if (u.startsWith('stun:')) { counts.stun++; urlsByKind.stun.push(u); }
            });
        });
        logger.error(`ICE servers configured: STUN=${counts.stun}, TURN=${counts.turn}, TURNS=${counts.turns}`);
        if (counts.stun)  logger.error(`  STUN URLs:  ${urlsByKind.stun.join(', ')}`);
        if (counts.turn)  logger.error(`  TURN URLs:  ${urlsByKind.turn.join(', ')}`);
        if (counts.turns) logger.error(`  TURNS URLs: ${urlsByKind.turns.join(', ')}`);
        if (counts.turn === 0 && counts.turns === 0) {
            logger.error('No TURN nor TURNS in the offered list: symmetric-NAT peers will not connect.');
        } else if (counts.turns === 0) {
            logger.error('No TURNS in the offered list: networks that block UDP and plain-TCP TURN (default 3478) will fail. Set TURNS_PORT on the server.');
        }

        try {
            const stats = await this.pc.getStats();
            const localById = new Map();
            const remoteById = new Map();
            const pairs = [];
            stats.forEach(report => {
                if (report.type === 'local-candidate') localById.set(report.id, report);
                else if (report.type === 'remote-candidate') remoteById.set(report.id, report);
                else if (report.type === 'candidate-pair') pairs.push(report);
            });

            // Bucket local relay candidates by relayProtocol so the user can
            // see whether TURNS specifically produced anything, vs plain TURN.
            const localSummary = { host: 0, srflx: 0, prflx: 0, 'relay/udp': 0, 'relay/tcp': 0, 'relay/tls': 0 };
            localById.forEach(c => {
                if (c.candidateType === 'relay') {
                    const key = `relay/${(c.relayProtocol || '?').toLowerCase()}`;
                    localSummary[key] = (localSummary[key] || 0) + 1;
                } else if (c.candidateType in localSummary) {
                    localSummary[c.candidateType]++;
                }
            });
            logger.error(`Local candidates: ${JSON.stringify(localSummary)}`);

            if (counts.turns > 0 && localSummary['relay/tls'] === 0) {
                logger.error('TURNS was offered but no relay/tls candidate was gathered. Likely: coturn TLS port unreachable, TLS handshake failed (cert?), or TURN_SECRET mismatch. Look for an "ICE error from turns:..." line above for the exact reason.');
            }
            const anyRelay = localSummary['relay/udp'] + localSummary['relay/tcp'] + localSummary['relay/tls'];
            if ((counts.turn > 0 || counts.turns > 0) && anyRelay === 0) {
                logger.error('Relay was offered but zero relay candidates were gathered. coturn did not allocate (auth, network, or coturn down).');
            }
            if (localSummary.host === 0 && localSummary.srflx === 0 && anyRelay === 0) {
                logger.error('No local candidates of any kind: browser could not gather (permission, network interface, or transport policy too restrictive).');
            }

            const remoteSummary = { host: 0, srflx: 0, prflx: 0, relay: 0 };
            remoteById.forEach(c => {
                if (c.candidateType in remoteSummary) remoteSummary[c.candidateType]++;
            });
            logger.error(`Remote candidates: ${JSON.stringify(remoteSummary)}`);
            if (remoteSummary.host + remoteSummary.srflx + remoteSummary.prflx + remoteSummary.relay === 0) {
                logger.error('No remote candidates received: the other peer failed to gather, or signaling never delivered them.');
            }

            // Dump every pair so the user can see whether a path was tried,
            // got STUN binding responses, or never moved past "waiting".
            if (pairs.length === 0) {
                logger.error('No candidate pairs were formed: the two sides did not exchange compatible candidates.');
            } else {
                logger.error(`Candidate pairs (${pairs.length}):`);
                pairs.forEach((p, i) => {
                    const l = localById.get(p.localCandidateId);
                    const r = remoteById.get(p.remoteCandidateId);
                    const lDesc = l ? `${l.candidateType}/${l.protocol || '?'}${l.relayProtocol ? `(relay=${l.relayProtocol})` : ''}` : '?';
                    const rDesc = r ? `${r.candidateType}/${r.protocol || '?'}` : '?';
                    const rtt = p.currentRoundTripTime !== undefined ? `${Math.round(p.currentRoundTripTime * 1000)}ms` : '-';
                    logger.error(`  [${i}] ${lDesc} -> ${rDesc} state=${p.state} nominated=${!!p.nominated} reqSent=${p.requestsSent || 0} respRcvd=${p.responsesReceived || 0} reqRcvd=${p.requestsReceived || 0} respSent=${p.responsesSent || 0} rtt=${rtt}`);
                });
                const anySucceeded = pairs.some(p => p.state === 'succeeded');
                const anyInFlight = pairs.some(p => p.requestsSent > 0 && p.responsesReceived === 0);
                if (!anySucceeded && anyInFlight) {
                    logger.error('At least one pair sent STUN binding requests but got no response: peer side dropped them (firewall on the peer, or its TURN allocation never reached us).');
                }
            }
        } catch (e) {
            logger.error('Could not gather stats: ' + e.message);
        }

        logger.error('=== END DIAGNOSTICS ===');

        // Probe each configured ICE server now so the user gets a per-server
        // reachability report even outside DEV mode. Once per session: probes
        // can take ~12s and we do not want to spam on every disconnect.
        if (!this._diagnosticsAlreadyRun) {
            this._diagnosticsAlreadyRun = true;
            this.diagnoseIceServers({ force: true });
        }
    }

    /**
     * Map an RTCPeerConnectionIceErrorEvent.errorCode to a human-readable
     * cause hint, tailored by whether the failing URL was STUN, TURN, or TURNS.
     * STUN codes (300-699) and TURN codes (4xx) follow RFC 5389/5766/8489;
     * codes >=700 are reserved by the spec for host-level network failures.
     */
    _explainIceError(code, url) {
        const isTurns = !!url && url.startsWith('turns:');
        const isTurn = !!url && url.startsWith('turn:');
        const family = isTurns ? 'TURNS' : isTurn ? 'TURN' : 'STUN';
        if (code === 401) return `${family}: credentials rejected by server. Check that TURN_SECRET on WebSend matches coturn's static-auth-secret and that coturn's clock is in sync.`;
        if (code === 403) return `${family}: forbidden. coturn ACL denies this user (denied-peer-ip / allowed-peer-ip?).`;
        if (code === 437) return `${family}: server lost allocation state (transient, usually clears on retry).`;
        if (code === 438) return `${family}: stale nonce (transient).`;
        if (code === 441) return `${family}: wrong credentials for the server's realm. Realm mismatch between WebSend and coturn?`;
        if (code === 442) return `${family}: unsupported transport requested by client.`;
        if (code === 486) return `${family}: server at allocation capacity.`;
        if (code === 508) return `${family}: server insufficient capacity.`;
        if (code === 701) return `${family}: DNS lookup for the server hostname failed.`;
        if (code === 702) return `${family}: cannot reach server address (firewall, wrong port, or no route).`;
        if (code >= 300 && code < 400) return `${family}: server redirected or temporarily unavailable.`;
        if (code >= 700) {
            if (isTurns) return `TURNS: network-level failure (TCP connect refused, TLS handshake failed, cert invalid, or TURNS_PORT blocked by firewall).`;
            if (isTurn)  return `TURN: network-level failure (UDP relay blocked AND TCP-3478 unreachable).`;
            return `${family}: network-level failure (host unreachable or port blocked).`;
        }
        if (code >= 400 && code < 500) return `${family}: protocol or auth error from server.`;
        if (code >= 500) return `${family}: server-side error.`;
        return `${family}: unrecognised error code ${code}.`;
    }

    /**
     * Detect the connection type by examining the selected ICE candidate pair.
     * Uses getStats() API to find the active candidate pair and determine
     * if connection is direct (host/srflx/prflx) or relayed (TURN).
     */
    async detectConnectionType() {
        if (!this.pc) return;

        try {
            const stats = await this.pc.getStats();
            let selectedPair = null;

            // Find the selected candidate pair
            stats.forEach(report => {
                if (report.type === 'candidate-pair' && report.state === 'succeeded') {
                    // Prefer nominated pair if available
                    if (report.nominated || !selectedPair) {
                        selectedPair = report;
                    }
                }
            });

            if (!selectedPair) {
                logger.warn('Could not find selected candidate pair');
                return;
            }

            // Get the local and remote candidate details
            let localCandidate = null;
            let remoteCandidate = null;

            stats.forEach(report => {
                if (report.type === 'local-candidate' && report.id === selectedPair.localCandidateId) {
                    localCandidate = report;
                }
                if (report.type === 'remote-candidate' && report.id === selectedPair.remoteCandidateId) {
                    remoteCandidate = report;
                }
            });

            // Determine connection type based on candidate types:
            // - "host": direct local network connection
            // - "srflx": server reflexive (via STUN, but still P2P)
            // - "prflx": peer reflexive (discovered during connectivity checks, P2P)
            // - "relay": relayed through TURN server
            const localType = localCandidate?.candidateType || 'unknown';
            const remoteType = remoteCandidate?.candidateType || 'unknown';

            let connectionType;
            let connectionDetails;

            if (localType === 'relay' || remoteType === 'relay') {
                connectionType = 'relay';
                // Distinguish TURN (UDP/TCP) from TURNS (TLS) via relayProtocol
                const relayProtocol = localCandidate?.relayProtocol || remoteCandidate?.relayProtocol;
                if (relayProtocol === 'tls') {
                    connectionDetails = i18n.t('connection.relaySecureDetails');
                } else {
                    connectionDetails = i18n.t('connection.relayDetails');
                }
            } else if (localType === 'host' && remoteType === 'host') {
                connectionType = 'direct-local';
                connectionDetails = i18n.t('connection.directLocalDetails');
            } else {
                connectionType = 'direct-p2p';
                connectionDetails = i18n.t('connection.directP2PDetails');
            }

            logger.info(`Connection type: ${connectionDetails} (local: ${localType}, remote: ${remoteType})`);
            logger.debug('CONNECTION', 'Connection type detected', {
                connectionType,
                localType,
                remoteType,
                localAddress: localCandidate?.address,
                remoteAddress: remoteCandidate?.address
            });

            if (this.onConnectionTypeDetected) {
                this.onConnectionTypeDetected({
                    type: connectionType,
                    details: connectionDetails,
                    localType,
                    remoteType
                });
            }
        } catch (e) {
            logger.warn('Failed to detect connection type: ' + e.message);
        }
    }

    /**
     * Probe each configured ICE server for reachability (DEV mode only).
     * Creates a temporary RTCPeerConnection per server, triggers ICE gathering,
     * and checks whether the expected candidate type appears within a timeout.
     * Results are logged to help diagnose firewall/configuration issues.
     */
    async diagnoseIceServers(opts = {}) {
        // DEV mode runs probes on init for proactive feedback; failure
        // paths pass {force:true} so the report shows up in prod too.
        if (!opts.force && !this._devMode) return;
        if (!this.iceServers || this.iceServers.length === 0) {
            logger.debug('DIAG', 'No ICE servers to diagnose');
            return;
        }

        logger.info(`=== ICE SERVER REACHABILITY CHECK${opts.force ? ' (post-failure)' : ' (DEV)'} ===`);

        // Build a list of individual probes: one per URL
        const probes = [];
        for (const server of this.iceServers) {
            const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
            for (const url of urls) {
                probes.push({
                    url,
                    username: server.username,
                    credential: server.credential
                });
            }
        }

        const results = await Promise.all(probes.map(probe => this._probeIceServer(probe)));

        let allOk = true;
        for (const r of results) {
            if (r.reachable) {
                logger.success(`[DIAG] ${r.url} — reachable (got ${r.candidateType} candidate in ${r.elapsed}ms)`);
            } else {
                allOk = false;
                logger.error(`[DIAG] ${r.url} — UNREACHABLE (no candidate after ${r.elapsed}ms) — likely blocked by firewall or server is down`);
            }
        }

        if (allOk) {
            logger.success('=== All ICE servers reachable ===');
        } else {
            logger.warn('=== Some ICE servers unreachable — check firewall rules ===');
        }
    }

    /**
     * Probe a single ICE server URL by creating a temporary peer connection
     * and checking if the expected candidate type is gathered.
     * @param {Object} probe - {url, username, credential}
     * @returns {Promise<{url, reachable, candidateType, elapsed}>}
     */
    _probeIceServer(probe) {
        return new Promise((resolve) => {
            // First-use TURNS gathering (TCP connect + TLS handshake + Allocate)
            // routinely exceeds 5s, which produced false "UNREACHABLE" reports.
            const isTurns = probe.url.startsWith('turns:');
            const TIMEOUT_MS = isTurns ? 12000 : 5000;
            const start = performance.now();

            const iceServer = { urls: probe.url };
            if (probe.username) iceServer.username = probe.username;
            if (probe.credential) iceServer.credential = probe.credential;

            // For TURN/TURNS probes, force relay-only so we specifically test relay reachability
            const isTurn = probe.url.startsWith('turn:') || probe.url.startsWith('turns:');
            const pc = new RTCPeerConnection({
                iceServers: [iceServer],
                iceTransportPolicy: isTurn ? 'relay' : 'all'
            });

            let resolved = false;
            const expectedType = isTurn ? 'relay' : 'srflx';

            const done = (reachable, candidateType) => {
                if (resolved) return;
                resolved = true;
                clearTimeout(timer);
                pc.close();
                resolve({
                    url: probe.url,
                    reachable,
                    candidateType: candidateType || null,
                    elapsed: Math.round(performance.now() - start)
                });
            };

            pc.onicecandidate = (event) => {
                if (event.candidate) {
                    const type = event.candidate.type;
                    if (type === expectedType || type === 'relay') {
                        done(true, type);
                    }
                }
            };

            // Also check gathering complete with no matching candidate
            pc.onicegatheringstatechange = () => {
                if (pc.iceGatheringState === 'complete' && !resolved) {
                    done(false, null);
                }
            };

            const timer = setTimeout(() => done(false, null), TIMEOUT_MS);

            // Create a dummy data channel and offer to trigger ICE gathering
            pc.createDataChannel('probe');
            pc.createOffer()
                .then(offer => pc.setLocalDescription(offer))
                .catch(() => done(false, null));
        });
    }

    /**
     * Close the connection
     */
    close() {
        // Abort any in-flight long-poll (waitForAnswer) so a fresh
        // WebSendRTC instance doesn't race with the old loop.
        try { this._abortController.abort(); } catch (_) {}
        this.stopIceCandidatePolling();
        if (this._disconnectTimer) {
            clearTimeout(this._disconnectTimer);
            this._disconnectTimer = null;
        }
        this._clearVisibilityResume();
        if (this._fileAckReject) {
            window.PayloadAssembler.rejectFileAck(this, new Error(
                'Connection closed before receiver acknowledged transfer'));
        }
        // Clear any in-progress receive buffers via the shared assembler.
        window.PayloadAssembler.resetReceive(this);
        this._lastLoggedDecile = -1;
        this.pendingIceCandidates = [];
        if (this.dataChannel) {
            this.dataChannel.close();
        }
        if (this.pc) {
            this.pc.close();
        }
        logger.info('Connection closed');
    }
}

window.WebSendRTC = WebSendRTC;
