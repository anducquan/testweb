const {
    PAIRING_COLLECTION,
    enforceRateLimit,
    getAdminServices,
    handleError,
    isExpired,
    secretsMatch,
    sendJson,
    validSecret,
    validSessionId,
    verifySameOrigin,
    createHttpError
} = require('../../lib/tv-pairing.cjs');

module.exports = async function handler(req, res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return sendJson(res, 405, { error: 'Phương thức không được hỗ trợ.' });
    }

    try {
        verifySameOrigin(req);
        enforceRateLimit(req, 'poll', 90, 60 * 1000);

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { sessionId, pollToken } = body;
        if (!validSessionId(sessionId) || !validSecret(pollToken)) {
            throw createHttpError(400, 'INVALID_PAIRING');
        }

        const { auth, db } = getAdminServices();
        const pairingRef = db.collection(PAIRING_COLLECTION).doc(sessionId);
        const snapshot = await pairingRef.get();
        if (!snapshot.exists) throw createHttpError(404, 'PAIRING_NOT_FOUND');

        const pairing = snapshot.data();
        if (!secretsMatch(pollToken, pairing.pollTokenHash)) {
            throw createHttpError(403, 'INVALID_PAIRING');
        }
        if (isExpired(pairing)) {
            await pairingRef.delete();
            throw createHttpError(410, 'PAIRING_EXPIRED');
        }
        if (pairing.status === 'pending') return sendJson(res, 202, { status: 'pending' });
        if (pairing.status !== 'approved' || typeof pairing.approvedBy !== 'string') {
            throw createHttpError(410, 'PAIRING_UNAVAILABLE');
        }

        const customToken = await auth.createCustomToken(pairing.approvedBy);
        const claimed = await db.runTransaction(async transaction => {
            const latestSnapshot = await transaction.get(pairingRef);
            if (!latestSnapshot.exists) return false;

            const latestPairing = latestSnapshot.data();
            if (latestPairing.status !== 'approved' ||
                latestPairing.approvedBy !== pairing.approvedBy ||
                isExpired(latestPairing) ||
                !secretsMatch(pollToken, latestPairing.pollTokenHash)) {
                return false;
            }

            transaction.update(pairingRef, {
                status: 'consumed',
                consumedAt: new Date()
            });
            return true;
        });
        if (!claimed) throw createHttpError(410, 'PAIRING_UNAVAILABLE');

        return sendJson(res, 200, { status: 'approved', customToken });
    } catch (error) {
        if (!error.statusCode) error.statusCode = 500;
        return handleError(res, error);
    }
};
