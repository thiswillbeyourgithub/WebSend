/**
 * Crypto module for WebSend
 *
 * Hybrid key exchange: ECDH P-384 (WebCrypto) combined with ML-KEM-1024
 * (FIPS 203, vendored @noble/post-quantum, window.NobleMlKem), then
 * AES-256-GCM. Both halves are ephemeral (fresh per page load), which gives
 * forward secrecy, and the session stays secret as long as EITHER the
 * elliptic-curve half OR the lattice half holds: a "harvest now, decrypt
 * later" adversary with a quantum computer breaks P-384 but not ML-KEM,
 * and a flaw found in the young ML-KEM still leaves P-384.
 *
 * Protocol (suite SUITE = "P384+MLKEM1024", protocol version 4):
 * 1. Receiver generates a P-384 key pair, an ML-KEM-1024 key pair and a QR
 *    secret K (shown only in the QR)
 * 2. Receiver sends its key share: P-384 point || ML-KEM encapsulation key
 * 3. Sender encapsulates to that key and replies with its share:
 *    P-384 point || ML-KEM ciphertext
 * 4. Both derive a master key via HKDF over ECDH || ML-KEM secret, salted
 *    with K, bound to the suite and both shares
 * 5. Each side sends an encrypted key-confirm; the session binds only when
 *    the peer's confirm opens (see pairing.js)
 * 6. Files are encrypted with per-file AES-GCM subkeys of the master key
 */

// Version label of the key schedule, shared by KDF_LABEL and SEGMENT_KDF_INFO.
const WEBSEND_KDF_LABEL = 'WebSend-v4';

const WebSendCrypto = {
    // ============ Key shares ============

    /** Cipher suite id, bound into the HKDF info (crypto agility: a future
     *  suite derives unrelated keys even from identical inputs). */
    SUITE: 'P384+MLKEM1024',
    /** Raw P-384 uncompressed point: 0x04 || X(48) || Y(48) */
    EC_POINT_BYTES: 97,
    /** ML-KEM-1024 encapsulation key and ciphertext are both 1568 bytes */
    KEM_PART_BYTES: 1568,
    /** Both shares are point || kem part: 97 + 1568 = 1665 bytes */
    KEY_SHARE_BYTES: 1665,

    /** The frozen ML-KEM-1024 API from noble-ml-kem1024.js (loaded first). */
    _kem() {
        const kem = window.NobleMlKem && window.NobleMlKem.ml_kem1024;
        if (!kem) throw new Error('ML-KEM library not loaded (noble-ml-kem1024.js)');
        return kem;
    },

    /**
     * Generate our ephemeral key material: a P-384 ECDH key pair plus an
     * ML-KEM-1024 key pair. Only the receiver uses the ML-KEM half (the
     * sender encapsulates to the receiver's key instead); generating it on
     * both sides keeps a single key-pair shape for ~1 ms of work.
     * @returns {Promise<{publicKey: CryptoKey, privateKey: CryptoKey,
     *   kem: {publicKey: Uint8Array, secretKey: Uint8Array}}>}
     */
    async generateKeyPair() {
        logger.info('Generating key pair (ECDH P-384 + ML-KEM-1024)...');
        const ec = await crypto.subtle.generateKey(
            { name: 'ECDH', namedCurve: 'P-384' },
            true, // extractable: the public point goes into our key share
            ['deriveBits']
        );
        const kem = this._kem().keygen();
        logger.success('Key pair generated');
        return { publicKey: ec.publicKey, privateKey: ec.privateKey, kem };
    },

    /**
     * Decode and validate a base64 key share (either role) before any of it
     * reaches WebCrypto or ML-KEM. Bounds the string length first so a
     * hostile peer cannot make us atob() a huge blob. Point-on-curve and the
     * FIPS 203 encapsulation-key modulus check happen later, in importKey /
     * encapsulate.
     * @param {string} b64
     * @returns {{raw: Uint8Array, point: Uint8Array, kemPart: Uint8Array}}
     */
    decodeKeyShare(b64) {
        const maxChars = Math.ceil(this.KEY_SHARE_BYTES / 3) * 4;
        if (typeof b64 !== 'string' || b64.length > maxChars
            || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
            throw new Error('Invalid key share encoding');
        }
        let bin;
        try {
            bin = atob(b64);
        } catch (e) {
            throw new Error('Invalid key share encoding');
        }
        if (bin.length !== this.KEY_SHARE_BYTES || bin.charCodeAt(0) !== 0x04) {
            throw new Error(`Invalid key share: expected ${this.KEY_SHARE_BYTES} bytes starting with an uncompressed P-384 point`);
        }
        const raw = this._binaryStringToBytes(bin);
        return {
            raw,
            point: raw.subarray(0, this.EC_POINT_BYTES),
            kemPart: raw.subarray(this.EC_POINT_BYTES),
        };
    },

    /**
     * The receiver's key share: P-384 point || ML-KEM encapsulation key.
     * @param {{publicKey: CryptoKey, kem: {publicKey: Uint8Array}}} keyPair
     * @returns {Promise<string>} base64 (2220 chars)
     */
    async exportReceiverShare(keyPair) {
        const point = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
        return this._bytesToBase64(this._concatBytes(point, keyPair.kem.publicKey));
    },

    /**
     * ECDH half: import the peer's P-384 point (WebCrypto rejects points
     * off the curve) and derive the 48-byte shared secret.
     */
    async _ecdhBits(privateKey, peerPoint) {
        const peer = await crypto.subtle.importKey(
            'raw', peerPoint, { name: 'ECDH', namedCurve: 'P-384' }, false, []);
        return new Uint8Array(await crypto.subtle.deriveBits(
            { name: 'ECDH', public: peer }, privateKey, 384));
    },

    /**
     * Receiver side: decapsulate the sender's ML-KEM ciphertext, run ECDH
     * against the sender's point, and derive the session keys.
     * ML-KEM decapsulation never fails on a well-sized ciphertext (implicit
     * rejection yields an unrelated secret), so a tampered ciphertext just
     * makes the key-confirm fail.
     * @param {Object} keyPair - from generateKeyPair()
     * @param {string} senderShareB64
     * @param {string} qrSecret - K
     * @returns {Promise<Object>} see deriveSessionKeys
     */
    async receiverSession(keyPair, senderShareB64, qrSecret) {
        const peer = this.decodeKeyShare(senderShareB64);
        const ourShare = this.decodeKeyShare(await this.exportReceiverShare(keyPair));
        const kemSecret = this._kem().decapsulate(peer.kemPart, keyPair.kem.secretKey);
        const ecdhSecret = await this._ecdhBits(keyPair.privateKey, peer.point);
        return this.deriveSessionKeys({
            ecdhSecret, kemSecret, receiverShare: ourShare.raw, senderShare: peer.raw, qrSecret,
        });
    },

    /**
     * Sender side: encapsulate to the receiver's ML-KEM key, run ECDH
     * against the receiver's point, and derive the session keys. Returns
     * our share (point || ciphertext) for the caller to send back; it must
     * be re-sent verbatim on duplicates (a new encapsulation would be a new
     * secret, i.e. a re-key).
     * @param {Object} keyPair - from generateKeyPair()
     * @param {string} receiverShareB64
     * @param {string} qrSecret - K
     * @returns {Promise<{senderShare: string, keys: Object}>}
     */
    async senderSession(keyPair, receiverShareB64, qrSecret) {
        const peer = this.decodeKeyShare(receiverShareB64);
        // Throws on an encapsulation key that fails the FIPS 203 modulus check.
        const { cipherText, sharedSecret } = this._kem().encapsulate(peer.kemPart);
        const point = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
        const ourRaw = this._concatBytes(point, cipherText);
        const ecdhSecret = await this._ecdhBits(keyPair.privateKey, peer.point);
        const keys = await this.deriveSessionKeys({
            ecdhSecret, kemSecret: sharedSecret, receiverShare: peer.raw, senderShare: ourRaw, qrSecret,
        });
        return { senderShare: this._bytesToBase64(ourRaw), keys };
    },

    // ============ QR secret (K) ============
    //
    // K is 32 random bytes generated by the receiver and carried ONLY in the
    // QR URL fragment (`#SECRET:K`). Fragments are never sent in HTTP
    // requests, so the signaling server never sees K. Both peers mix K into
    // the HKDF that derives every session key, so a signaling MITM that
    // swaps public keys cannot derive the same keys and the encrypted
    // key-confirm exchange fails. This replaces the old human-compared
    // verification code.
    //
    // K is also a post-quantum safeguard on top of ML-KEM: an attacker who
    // records a session today and later breaks both key-exchange halves
    // still needs K to derive the master key (like a WireGuard PSK). It
    // only helps while K stays secret, which is why the hybrid KEM exists
    // (a photographed QR or a synced browser history can leak K). 32 bytes (256 bits) leaves 128 bits
    // even under Grover's quadratic speedup on a brute force of K; the
    // previous 16 bytes left 64, considered safe but without margin.
    // Protocol 3 moved K from 16 to 32 bytes (a clean break, see
    // protocol.js), costing 21 more characters in the QR.

    /** Raw byte length of the QR secret K */
    QR_SECRET_BYTES: 32,
    /** base64url (no padding) form of K: 32 bytes -> exactly 43 chars */
    QR_SECRET_RE: /^[A-Za-z0-9_-]{43}$/,

    /** @returns {string} A fresh K as 43-char base64url */
    generateQrSecret() {
        return this._toBase64Url(this.getRandomBytes(this.QR_SECRET_BYTES));
    },

    /** @returns {boolean} true when s is a syntactically valid K */
    isQrSecret(s) {
        return typeof s === 'string' && this.QR_SECRET_RE.test(s);
    },

    /**
     * @param {string} s - 43-char base64url K
     * @returns {Uint8Array} 32 raw bytes
     */
    decodeQrSecret(s) {
        if (!this.isQrSecret(s)) throw new Error('Invalid QR secret');
        // Re-pad from the length so the decoding does not depend on
        // QR_SECRET_BYTES (43 chars need one '=', 22 chars needed two).
        const std = s.replace(/-/g, '+').replace(/_/g, '/');
        const b64 = std + '='.repeat((4 - (std.length % 4)) % 4);
        const bytes = this._binaryStringToBytes(atob(b64));
        if (bytes.length !== this.QR_SECRET_BYTES) throw new Error('Invalid QR secret');
        return bytes;
    },

    // ============ Session key derivation ============

    /** Version label bound into every HKDF salt/info and key-confirm
     *  plaintext. Bumped with the key schedule (v2 -> v4 for the hybrid). */
    KDF_LABEL: WEBSEND_KDF_LABEL,
    /** The two key-confirm directions (each side seals its own, opens the other's) */
    CONFIRM_DIRECTIONS: Object.freeze(['receiver-to-sender', 'sender-to-receiver']),

    /**
     * Derive the session key material from both key-exchange secrets.
     * Callers normally go through receiverSession / senderSession.
     *
     *   ikm    = ECDH-P384 secret (48 B) || ML-KEM-1024 secret (32 B)
     *   transcript = SHA-256(receiverShare || senderShare)      (1665 + 1665 B -> 32 B)
     *   master = HKDF-SHA256(ikm,
     *              salt = "WebSend-v4" || K,                     (10 + 32 B)
     *              info = "WebSend-v4|P384+MLKEM1024|master|" || transcript)
     *                                                            (33 + 32 B)
     *
     * Concatenating both secrets as HKDF input is the standard hybrid
     * combiner (as in TLS X25519MLKEM768): the output is secret if either
     * input is. Binding both full shares (points AND the KEM key/ciphertext)
     * via the transcript hash means a MITM who changes any byte of either
     * share changes master. The shares are hashed rather than put in info
     * raw because OpenSSL-backed WebCrypto (Node) caps HKDF info at 1024
     * bytes; both are fixed-size, so the concatenation is unambiguous.
     * Shares are always ordered receiver first, sender second (by role, not
     * by who calls). Everything else derives from master:
     *
     *   confirm key (dir) = HKDF(master, salt = "", info = "WebSend-v4|key-confirm|<dir>")
     *   file key (salt)   = HKDF(master, salt = fileSalt, info = SEGMENT_KDF_INFO)
     *
     * Returns a frozen handle; master stays captured in the closure
     * (non-extractable, never exposed), so a leaked file key cannot reveal
     * the session secret.
     *
     * @param {Object} binding
     * @param {Uint8Array} binding.ecdhSecret - 48-byte P-384 ECDH output
     * @param {Uint8Array} binding.kemSecret - 32-byte ML-KEM shared secret
     * @param {Uint8Array} binding.receiverShare - raw receiver share (1665 B)
     * @param {Uint8Array} binding.senderShare - raw sender share (1665 B)
     * @param {string} binding.qrSecret - K from the QR fragment (43-char base64url)
     * @returns {Promise<{deriveFileKey: function(Uint8Array): Promise<CryptoKey>,
     *   sealKeyConfirm: function(string): Promise<string>,
     *   openKeyConfirm: function(string, string): Promise<boolean>}>}
     */
    async deriveSessionKeys(binding) {
        const { ecdhSecret, kemSecret, receiverShare, senderShare, qrSecret } = binding || {};
        const k = this.decodeQrSecret(qrSecret);
        const sized = (v, n) => ArrayBuffer.isView(v) && v.byteLength === n;
        if (!sized(ecdhSecret, 48) || !sized(kemSecret, 32)
            || !sized(receiverShare, this.KEY_SHARE_BYTES) || !sized(senderShare, this.KEY_SHARE_BYTES)) {
            throw new Error('deriveSessionKeys: malformed binding');
        }
        const enc = new TextEncoder();
        const label = this.KDF_LABEL;

        logger.info('Deriving session keys (hybrid ECDH + ML-KEM)...');
        const transcript = new Uint8Array(await crypto.subtle.digest(
            'SHA-256', this._concatBytes(receiverShare, senderShare)));
        const ikm = await crypto.subtle.importKey(
            'raw', this._concatBytes(ecdhSecret, kemSecret), 'HKDF', false, ['deriveBits']);
        const masterBits = await crypto.subtle.deriveBits(
            {
                name: 'HKDF',
                hash: 'SHA-256',
                salt: this._concatBytes(enc.encode(label), k),
                info: this._concatBytes(enc.encode(`${label}|${this.SUITE}|master|`), transcript)
            },
            ikm,
            256
        );
        const master = await crypto.subtle.importKey('raw', masterBits, 'HKDF', false, ['deriveKey']);

        const aesFromMaster = (salt, info) => crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) },
            master,
            { name: 'AES-GCM', length: 256 },
            false, // not extractable
            ['encrypt', 'decrypt']
        );

        const directions = this.CONFIRM_DIRECTIONS;
        const confirmInfo = (direction) => {
            if (!directions.includes(direction)) throw new Error('Invalid key-confirm direction');
            return `${label}|key-confirm|${direction}`;
        };
        const confirmKeys = {};
        for (const d of directions) {
            confirmKeys[d] = await aesFromMaster(new Uint8Array(0), confirmInfo(d));
        }
        const self = this;

        logger.success('Session keys derived');
        return Object.freeze({
            deriveFileKey(saltBytes) {
                // ArrayBuffer.isView is realm-agnostic, unlike instanceof
                if (!ArrayBuffer.isView(saltBytes) || saltBytes.byteLength !== 16) {
                    throw new Error('File salt must be 16 bytes');
                }
                return aesFromMaster(saltBytes, self.SEGMENT_KDF_INFO);
            },

            /**
             * Seal our key-confirm for `direction`. Plaintext is the info
             * string itself, so a confirm sealed for one direction never
             * opens as the other. Wire form: base64(IV(12) || ct+tag).
             */
            async sealKeyConfirm(direction) {
                const info = confirmInfo(direction);
                const iv = self.getRandomBytes(12);
                const ct = new Uint8Array(await crypto.subtle.encrypt(
                    { name: 'AES-GCM', iv }, confirmKeys[direction], enc.encode(info)));
                return self._bytesToBase64(self._concatBytes(iv, ct));
            },

            /**
             * @returns {Promise<boolean>} true only when ct decrypts under
             *   the `direction` confirm key AND the plaintext matches.
             */
            async openKeyConfirm(direction, ctB64) {
                const info = confirmInfo(direction);
                try {
                    const bytes = self._binaryStringToBytes(atob(ctB64));
                    if (bytes.length < 12 + 16) return false;
                    const plain = await crypto.subtle.decrypt(
                        { name: 'AES-GCM', iv: bytes.slice(0, 12) },
                        confirmKeys[direction],
                        bytes.slice(12));
                    return new TextDecoder().decode(plain) === info;
                } catch (e) {
                    return false;
                }
            }
        });
    },

    // ============ Chunked AEAD segments (v2, STREAM construction) ============
    //
    // The v2 file format encrypts a file as independent AES-GCM segments
    // instead of one whole-file message, so each segment is individually
    // authenticated on arrival (the transport never has to be trusted for
    // integrity) and a corrupted or lost segment costs one segment, not the
    // file. Each segment is sealed under a per-file subkey from
    // deriveSessionKeys().deriveFileKey(fileSalt) with a deterministic
    // counter nonce that is never transmitted:
    //
    //   nonce (12 bytes) = 7x00 || 4-byte big-endian seq || 1-byte final flag
    //
    // The seq in the nonce makes reordering and duplication fail
    // authentication; the final flag makes truncation fail authentication
    // (the last segment only opens when the receiver knows it is last).
    // Segment plaintext layout (all integers big-endian in v2):
    //
    //   [1B flags][4B dataLen][data][random padding]
    //
    // flags bit0 = data is gzipped. Padding appears only where the caller
    // asks for it (metadata record, final data segment).

    /** Segment plaintext flags */
    SEGMENT_FLAG_GZIP: 0x01,
    /** Bytes of [flags][dataLen] before the data in a segment plaintext */
    SEGMENT_HEADER_BYTES: 5,
    /** HKDF info string for per-file subkeys (domain-separated from the key-confirm keys) */
    SEGMENT_KDF_INFO: `${WEBSEND_KDF_LABEL}|segment|sender-to-receiver`,

    /**
     * Build the deterministic AES-GCM nonce for a segment.
     * @param {number} seq - Record sequence number (0 = metadata record)
     * @param {boolean} isFinal - True only for the last record of the file
     * @returns {Uint8Array} 12-byte nonce
     */
    buildSegmentNonce(seq, isFinal) {
        if (!Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) {
            throw new Error('Invalid segment seq');
        }
        const nonce = new Uint8Array(12);
        new DataView(nonce.buffer).setUint32(7, seq, false); // big-endian
        nonce[11] = isFinal ? 1 : 0;
        return nonce;
    },

    /**
     * Seal one segment: optionally gzip the data, frame it as
     * [flags][dataLen][data][padding], and AES-GCM encrypt under the
     * per-file key with the deterministic nonce for (seq, isFinal).
     *
     * @param {CryptoKey} fileKey - From deriveSessionKeys().deriveFileKey(salt)
     * @param {number} seq - Record sequence number
     * @param {boolean} isFinal - True only for the last record of the file
     * @param {Uint8Array|ArrayBuffer} data - Segment payload
     * @param {Object} [opts]
     * @param {boolean} [opts.tryGzip] - Compress when it shrinks the data
     * @param {number} [opts.padToSize] - Pad the plaintext (header + data +
     *   padding) up to this many bytes with random bytes; ignored when the
     *   data already reaches it
     * @returns {Promise<ArrayBuffer>} Ciphertext including the 16-byte tag
     */
    async sealSegment(fileKey, seq, isFinal, data, opts = {}) {
        const raw = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
        let stored = raw;
        let flags = 0;
        if (opts.tryGzip) {
            const compressed = await this._maybeGzip(raw);
            if (compressed) {
                stored = new Uint8Array(compressed);
                flags |= this.SEGMENT_FLAG_GZIP;
            }
        }

        const minSize = this.SEGMENT_HEADER_BYTES + stored.length;
        const totalSize = Math.max(minSize, opts.padToSize || 0);
        // Random-fill when padding so the padding bytes are indistinguishable
        // from data; an unpadded segment is fully overwritten anyway.
        const plain = totalSize > minSize
            ? this.getRandomBytes(totalSize)
            : new Uint8Array(totalSize);
        plain[0] = flags;
        new DataView(plain.buffer).setUint32(1, stored.length, false);
        plain.set(stored, this.SEGMENT_HEADER_BYTES);

        return crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: this.buildSegmentNonce(seq, isFinal) },
            fileKey,
            plain
        );
    },

    /**
     * Open one sealed segment. Throws when authentication fails, which is
     * also how reordering (wrong seq), truncation (wrong final flag), and
     * any bit corruption surface. Strips padding and undoes gzip.
     *
     * @param {CryptoKey} fileKey - Per-file key the segment was sealed with
     * @param {number} seq - Expected record sequence number
     * @param {boolean} isFinal - Whether this must be the last record
     * @param {ArrayBuffer|Uint8Array} ciphertext - Output of sealSegment
     * @returns {Promise<ArrayBuffer>} The original segment payload
     */
    async openSegment(fileKey, seq, isFinal, ciphertext) {
        const plainBuf = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: this.buildSegmentNonce(seq, isFinal) },
            fileKey,
            ciphertext
        );
        const plain = new Uint8Array(plainBuf);
        if (plain.length < this.SEGMENT_HEADER_BYTES) {
            throw new Error('Segment plaintext too short');
        }
        const flags = plain[0];
        const dataLen = new DataView(plainBuf).getUint32(1, false);
        if (this.SEGMENT_HEADER_BYTES + dataLen > plain.length) {
            throw new Error('Invalid segment data length');
        }
        // slice() copies, so .buffer is exactly dataLen bytes
        const stored = plain.slice(this.SEGMENT_HEADER_BYTES, this.SEGMENT_HEADER_BYTES + dataLen);
        if (flags & this.SEGMENT_FLAG_GZIP) {
            return this._gunzip(stored.buffer);
        }
        return stored.buffer;
    },

    // ============ Hashing ============

    /**
     * Compute SHA-256 hash of an ArrayBuffer and return it as a hex string.
     * Used for transfer acknowledgment: sender hashes plaintext before encryption,
     * receiver hashes decrypted data, and both are compared to verify end-to-end
     * integrity (encryption + transfer + decryption all succeeded).
     *
     * @param {ArrayBuffer} data - Data to hash
     * @returns {Promise<string>} Lowercase hex string of SHA-256 hash
     */
    async sha256Hex(data) {
        const hash = await crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(hash))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    },

    /**
     * SHA-256 returning raw bytes. Used for per-segment digests in the v2
     * composite hash (see finalizeCompositeHash).
     * @param {ArrayBuffer|Uint8Array} data - Data to hash
     * @returns {Promise<Uint8Array>} 32-byte digest
     */
    async sha256Bytes(data) {
        return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    },

    /**
     * Composite file hash for the v2 segment format: SHA-256 over the
     * concatenated per-segment plaintext digests (data segments only, in
     * order; the metadata record is excluded). WebCrypto has no streaming
     * digest, so this is how both sides hash a multi-GiB file without ever
     * holding it in one buffer: each side digests the SEG_SIZE plaintext
     * windows of the original (uncompressed) file bytes as they pass, then
     * hashes the 32-bytes-per-segment digest list once at the end.
     *
     * Deterministic in (plaintext, segment size) and independent of file
     * salt, rewinds, and per-segment gzip, so it serves as the file
     * identity token everywhere the whole-file SHA-256 did (file-ack,
     * gallery delete/replace/transform matching).
     *
     * @param {Uint8Array[]} segmentDigests - One 32-byte digest per data segment
     * @returns {Promise<string>} Lowercase hex string (64 chars)
     */
    async finalizeCompositeHash(segmentDigests) {
        const all = new Uint8Array(segmentDigests.length * 32);
        for (let i = 0; i < segmentDigests.length; i++) {
            if (!ArrayBuffer.isView(segmentDigests[i]) || segmentDigests[i].byteLength !== 32) {
                throw new Error('Segment digest must be 32 bytes');
            }
            all.set(segmentDigests[i], i * 32);
        }
        return this.sha256Hex(all);
    },

    // ============ Utilities ============

    /**
     * Generate random bytes, working around the 65536-byte limit of getRandomValues.
     * Fills the array in chunks to support large buffers (e.g., for padding).
     * @param {number} length - Number of random bytes to generate
     * @returns {Uint8Array} Array filled with cryptographically random bytes
     */
    getRandomBytes(length) {
        const MAX_CHUNK = 65536; // Web Crypto API limit per call
        const result = new Uint8Array(length);
        for (let offset = 0; offset < length; offset += MAX_CHUNK) {
            const chunkSize = Math.min(MAX_CHUNK, length - offset);
            const chunk = new Uint8Array(chunkSize);
            crypto.getRandomValues(chunk);
            result.set(chunk, offset);
        }
        return result;
    },

    /**
     * Compress an ArrayBuffer with gzip via CompressionStream. Returns null
     * if the runtime does not provide CompressionStream (very old browsers)
     * or if compression did not shrink the input. Compression happens
     * before encryption because ciphertext is incompressible; the
     * encoding flag travels inside the encrypted metadata block so it
     * remains end-to-end confidential.
     */
    async _maybeGzip(data) {
        if (typeof CompressionStream !== 'function') return null;
        try {
            const cs = new CompressionStream('gzip');
            const stream = new Blob([data]).stream().pipeThrough(cs);
            const buf = await new Response(stream).arrayBuffer();
            if (buf.byteLength < data.byteLength) {
                logger.info(`gzip: ${data.byteLength}B -> ${buf.byteLength}B (${Math.round(100 * buf.byteLength / data.byteLength)}%)`);
                return buf;
            }
            logger.info(`gzip: ${data.byteLength}B -> ${buf.byteLength}B (no win, sending raw)`);
            return null;
        } catch (e) {
            logger.warn('gzip failed, sending raw: ' + e.message);
            return null;
        }
    },

    _concatBytes(...parts) {
        const total = parts.reduce((n, p) => n + p.length, 0);
        const out = new Uint8Array(total);
        let off = 0;
        for (const p of parts) {
            out.set(p, off);
            off += p.length;
        }
        return out;
    },

    _binaryStringToBytes(bin) {
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    },

    _bytesToBase64(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    },

    _toBase64Url(bytes) {
        return this._bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },

    async _gunzip(data) {
        const ds = new DecompressionStream('gzip');
        const stream = new Blob([data]).stream().pipeThrough(ds);
        return await new Response(stream).arrayBuffer();
    },

};

// Export for use in other modules. Frozen so a hostile script (XSS, malicious
// browser extension, or compromised dependency loaded after this file) cannot
// monkey-patch deriveSessionKeys / sealSegment / decodeQrSecret
// to subvert the E2EE handshake at runtime.
window.WebSendCrypto = Object.freeze(WebSendCrypto);
