const crypto = require('crypto');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');

const PAIRING_COLLECTION = 'tvPairings';
const PAIRING_LIFETIME_MS = 5 * 60 * 1000;
const rateBuckets = new Map();

function createHttpError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function getAdminServices() {
    const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!rawServiceAccount) throw createHttpError(503, 'TV_LOGIN_NOT_CONFIGURED');

    let serviceAccount;
    try {
        serviceAccount = JSON.parse(rawServiceAccount);
    } catch (error) {
        throw createHttpError(503, 'TV_LOGIN_NOT_CONFIGURED');
    }
    if (serviceAccount.project_id !== 'webphim-7a6b2') {
        throw createHttpError(503, 'TV_LOGIN_NOT_CONFIGURED');
    }

    let app = getApps().find(candidate => candidate.name === 'tv-pairing');
    if (!app) {
        app = initializeApp({ credential: cert(serviceAccount) }, 'tv-pairing');
    }

    return { auth: getAuth(app), db: getFirestore(app) };
}

function sendJson(res, statusCode, data) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    return res.status(statusCode).json(data);
}

function verifySameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return;

    let originHost;
    try {
        originHost = new URL(origin).host.toLowerCase();
    } catch (error) {
        throw createHttpError(403, 'CROSS_ORIGIN_REQUEST');
    }
    if (!req.headers.host || originHost !== req.headers.host.toLowerCase()) {
        throw createHttpError(403, 'CROSS_ORIGIN_REQUEST');
    }
}

function enforceRateLimit(req, action, limit, windowMs) {
    const forwardedFor = String(req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || '');
    const clientIp = forwardedFor.split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
    const key = `${action}:${clientIp}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.startedAt >= windowMs) {
        bucket = { startedAt: now, count: 0 };
        rateBuckets.set(key, bucket);
    }
    bucket.count += 1;

    if (rateBuckets.size > 10000) {
        for (const [bucketKey, value] of rateBuckets) {
            if (now - value.startedAt >= windowMs) rateBuckets.delete(bucketKey);
        }
    }
    if (bucket.count > limit) throw createHttpError(429, 'TOO_MANY_REQUESTS');
}

function hashSecret(value) {
    return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function secretsMatch(candidate, storedHash) {
    if (typeof candidate !== 'string' || typeof storedHash !== 'string') return false;
    const candidateHash = hashSecret(candidate);
    const expectedHash = Buffer.from(storedHash, 'base64');
    return candidateHash.length === expectedHash.length && crypto.timingSafeEqual(candidateHash, expectedHash);
}

function secretHash(value) {
    return hashSecret(value).toString('base64');
}

function validSessionId(value) {
    return typeof value === 'string' && /^[a-f0-9]{36}$/.test(value);
}

function validSecret(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{40,50}$/.test(value);
}

function isExpired(pairing) {
    const expiry = pairing.expiresAt && typeof pairing.expiresAt.toMillis === 'function'
        ? pairing.expiresAt.toMillis()
        : new Date(pairing.expiresAt).getTime();
    return !Number.isFinite(expiry) || expiry <= Date.now();
}

async function removeExpiredPairings(db) {
    const expired = await db.collection(PAIRING_COLLECTION)
        .where('expiresAt', '<=', new Date())
        .limit(25)
        .get();
    if (expired.empty) return;

    const batch = db.batch();
    expired.docs.forEach(document => batch.delete(document.ref));
    await batch.commit();
}

function handleError(res, error) {
    if (error.statusCode >= 500) {
        console.error('TV login API error:', error.message);
    }
    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    const messages = {
        TV_LOGIN_NOT_CONFIGURED: 'Đăng nhập TV chưa được cấu hình trên máy chủ.',
        TOO_MANY_REQUESTS: 'Bạn thao tác quá nhanh. Vui lòng đợi rồi thử lại.',
        CROSS_ORIGIN_REQUEST: 'Yêu cầu không hợp lệ.'
    };
    return sendJson(res, statusCode, {
        error: messages[error.message] || 'Không thể hoàn tất đăng nhập TV. Vui lòng thử lại.'
    });
}

module.exports = {
    PAIRING_COLLECTION,
    PAIRING_LIFETIME_MS,
    createHttpError,
    enforceRateLimit,
    getAdminServices,
    handleError,
    isExpired,
    removeExpiredPairings,
    secretHash,
    secretsMatch,
    sendJson,
    validSecret,
    validSessionId,
    verifySameOrigin
};
