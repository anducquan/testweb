const crypto = require('crypto');
const {
    PAIRING_COLLECTION,
    PAIRING_LIFETIME_MS,
    enforceRateLimit,
    getAdminServices,
    handleError,
    removeExpiredPairings,
    secretHash,
    sendJson,
    verifySameOrigin
} = require('../../lib/tv-pairing.cjs');

module.exports = async function handler(req, res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return sendJson(res, 405, { error: 'Phương thức không được hỗ trợ.' });
    }

    try {
        verifySameOrigin(req);
        enforceRateLimit(req, 'create', 5, 60 * 1000);
        const forwardedProto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
        const publicOrigin = req.headers.origin || `${forwardedProto}://${req.headers.host || ''}`;
        const parsedOrigin = new URL(publicOrigin);
        if (!req.headers.host ||
            parsedOrigin.host.toLowerCase() !== req.headers.host.toLowerCase() ||
            !['http:', 'https:'].includes(parsedOrigin.protocol)) {
            throw new Error('Invalid public origin');
        }

        const { db } = getAdminServices();
        await removeExpiredPairings(db);

        const sessionId = crypto.randomBytes(18).toString('hex');
        const pollToken = crypto.randomBytes(32).toString('base64url');
        const approvalToken = crypto.randomBytes(32).toString('base64url');
        const now = Date.now();
        const expiresAt = new Date(now + PAIRING_LIFETIME_MS);

        await db.collection(PAIRING_COLLECTION).doc(sessionId).create({
            status: 'pending',
            pollTokenHash: secretHash(pollToken),
            approvalTokenHash: secretHash(approvalToken),
            createdAt: new Date(now),
            expiresAt
        });

        const approvalUrl = new URL('/tv-login.html', publicOrigin);
        approvalUrl.hash = new URLSearchParams({ session: sessionId, approve: approvalToken }).toString();

        return sendJson(res, 201, {
            sessionId,
            pollToken,
            approvalUrl: approvalUrl.href,
            expiresInSeconds: PAIRING_LIFETIME_MS / 1000
        });
    } catch (error) {
        if (!error.statusCode) error.statusCode = 500;
        return handleError(res, error);
    }
};
