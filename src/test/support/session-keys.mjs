/**
 * Derive a real receiver/sender session-key pair with
 * WebSendCrypto.senderSession / receiverSession (hybrid ECDH P-384 +
 * ML-KEM-1024, QR secret K, both key shares), the way pairing.js does in
 * production. Shared by every unit test that needs matching keys so the
 * handshake shape lives in one place.
 *
 * `override.receiver.qrSecret` / `override.sender.qrSecret` give one side
 * another K to model a mismatched QR or a MITM.
 *
 * Built with Claude Code (Opus 5.5).
 */
export async function makeSessionPair(C, override = {}) {
    const kpR = await C.generateKeyPair();
    const kpS = await C.generateKeyPair();
    const qrSecret = C.generateQrSecret();
    const receiverShare = await C.exportReceiverShare(kpR);
    const { senderShare, keys: senderKeys } = await C.senderSession(
        kpS, receiverShare, override.sender?.qrSecret ?? qrSecret);
    const receiverKeys = await C.receiverSession(
        kpR, senderShare, override.receiver?.qrSecret ?? qrSecret);
    return { receiverKeys, senderKeys, receiverShare, senderShare, qrSecret };
}
