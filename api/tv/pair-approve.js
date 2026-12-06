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
        enforceRateLimit(req, 'approve', 10, 60 * 1000);

        const authorization = String(req.headers.authorization || '');
        const match = authorization.match(/^Bearer ([A-Za-z0-9._-]+)$/);
        if (!match) throw createHttpError(401, 'UNAUTHORIZED');

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { sessionId, approvalToken } = body;
        if (!validSessionId(sessionId) || !validSecret(approvalToken)) {
            throw createHttpError(400, 'INVALID_PAIRING');
        }

        const { auth, db } = getAdminServices();
        const user = await auth.verifyIdToken(match[1], true);
        const pairingRef = db.collection(PAIRING_COLLECTION).doc(sessionId);
        const result = await db.runTransaction(async transaction => {
            const snapshot = await transaction.get(pairingRef);
            if (!snapshot.exists) throw createHttpError(404, 'PAIRING_NOT_FOUND');

            const pairing = snapshot.data();
            if (!secretsMatch(approvalToken, pairing.approvalTokenHash)) {
                throw createHttpError(403, 'INVALID_PAIRING');
            }
            if (isExpired(pairing)) {
                transaction.delete(pairingRef);
                return 'expired';
            }
            if (pairing.status === 'approved' && pairing.approvedBy === user.uid) return 'approved';
            if (pairing.status !== 'pending') throw createHttpError(410, 'PAIRING_UNAVAILABLE');

            transaction.update(pairingRef, {
                status: 'approved',
                approvedBy: user.uid,
                approvedAt: new Date()
            });
            return 'approved';
        });
        if (result === 'expired') throw createHttpError(410, 'PAIRING_EXPIRED');

        return sendJson(res, 200, { status: result });
    } catch (error) {
        if (!error.statusCode) error.statusCode = 500;
        return handleError(res, error);
    }
};
