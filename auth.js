// Sử dụng Firebase phiên bản 8 (Compat)

// Cấu hình Firebase của bạn
const firebaseConfig = {
  apiKey: "AIzaSyDwQJ27i-rXeV9K0rKKK_pYotKtyvpoYp0",
  authDomain: "dq-sigma.vercel.app",
  projectId: "webphim-7a6b2",
  storageBucket: "webphim-7a6b2.firebasestorage.app",
  messagingSenderId: "553878448079",
  appId: "1:553878448079:web:975fc006eaeeaa59e854ba",
};

// Khởi tạo Firebase
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const provider = new firebase.auth.GoogleAuthProvider();
const db = firebase.firestore();

function showSignInError(error) {
  console.error("Lỗi đăng nhập Google:", error);

  const messages = {
    "auth/unauthorized-domain": "Tên miền hiện tại chưa được cấp quyền đăng nhập. Thêm domain của website trong Firebase Console > Authentication > Settings > Authorized domains.",
    "auth/operation-not-allowed": "Đăng nhập Google chưa được bật trong Firebase Console > Authentication > Sign-in method.",
    "auth/operation-not-supported-in-this-environment": "Trình duyệt hoặc địa chỉ hiện tại không hỗ trợ đăng nhập Google. Hãy mở website bằng HTTPS trên Chrome, Safari hoặc trình duyệt ngoài.",
    "auth/network-request-failed": "Không kết nối được Firebase. Kiểm tra mạng rồi thử lại.",
    "auth/web-storage-unsupported": "Trình duyệt đang chặn bộ nhớ cần thiết cho đăng nhập. Hãy bật cookie/bộ nhớ trang web hoặc mở bằng trình duyệt ngoài."
  };
  const message = messages[error.code] || `${error.code || "Lỗi không xác định"}: ${error.message || "Không thể hoàn tất đăng nhập."}`;
  alert(`Đăng nhập Google thất bại: ${message}`);
}

const SYNC_KEYS = ['savedMovies', 'watchHistory', 'videoProgress'];
const SYNC_META_STORAGE_KEY = 'movieSyncMetaV1';
const SYNC_DEVICE_STORAGE_KEY = 'movieSyncDeviceId';
let syncReady = false;
let syncUserId = null;
let syncWriteQueue = Promise.resolve();
let lastSyncTimestamp = 0;

function readStoredObject(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (error) {
    console.error(`Không đọc được dữ liệu đồng bộ "${key}":`, error);
    return {};
  }
}

function writeStoredObject(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error(`Không lưu được dữ liệu đồng bộ "${key}":`, error);
    return false;
  }
}

function getSyncDeviceId() {
  try {
    let id = localStorage.getItem(SYNC_DEVICE_STORAGE_KEY);
    if (!id) {
      id = window.crypto && typeof window.crypto.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(SYNC_DEVICE_STORAGE_KEY, id);
    }
    return id;
  } catch (error) {
    console.error('Không lưu được mã thiết bị đồng bộ:', error);
    return `temporary-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

const syncDeviceId = getSyncDeviceId();

function legacyRecordTime(key, value) {
  if (key === 'watchHistory' && value && Number.isFinite(Number(value.time))) {
    return Number(value.time);
  }
  return 0;
}

function normalizeSyncState(dataSource, metaSource) {
  const data = {};
  const meta = { version: 1 };

  SYNC_KEYS.forEach(key => {
    const keyData = dataSource && dataSource[key];
    data[key] = keyData && typeof keyData === 'object' && !Array.isArray(keyData)
      ? { ...keyData }
      : {};

    const keyMeta = metaSource && metaSource[key];
    meta[key] = keyMeta && typeof keyMeta === 'object' && !Array.isArray(keyMeta)
      ? Object.fromEntries(Object.entries(keyMeta).map(([id, record]) => [
        id,
        {
          updatedAt: Number.isFinite(Number(record && record.updatedAt)) ? Number(record.updatedAt) : 0,
          deviceId: String(record && record.deviceId || 'legacy'),
          deleted: Boolean(record && record.deleted),
          signature: String(record && record.signature || '')
        }
      ]))
      : {};

    Object.entries(data[key]).forEach(([id, value]) => {
      if (!meta[key][id]) {
        meta[key][id] = {
          updatedAt: legacyRecordTime(key, value),
          deviceId: 'legacy',
          deleted: false,
          signature: syncValueSignature(value)
        };
      }
    });
  });

  return { data, meta };
}

function readLocalSyncState() {
  const data = {};
  SYNC_KEYS.forEach(key => { data[key] = readStoredObject(key); });
  const state = normalizeSyncState(data, readStoredObject(SYNC_META_STORAGE_KEY));
  SYNC_KEYS.forEach(key => {
    Object.entries(state.data[key]).forEach(([id, value]) => {
      const record = state.meta[key][id];
      if (record.deleted) {
        delete state.data[key][id];
        return;
      }

      const signature = syncValueSignature(value);
      if (record.signature && record.signature !== signature) {
        record.updatedAt = nextSyncTimestamp(state.meta);
        record.deviceId = syncDeviceId;
      }
      record.signature = signature;
    });
    Object.entries(state.meta[key]).forEach(([id, record]) => {
      if (!record.deleted && record.signature && !Object.prototype.hasOwnProperty.call(state.data[key], id)) {
        record.updatedAt = nextSyncTimestamp(state.meta);
        record.deviceId = syncDeviceId;
        record.deleted = true;
        record.signature = '';
      }
    });
  });
  return state;
}

function readRemoteSyncState(documentData) {
  const data = {};
  SYNC_KEYS.forEach(key => {
    data[key] = documentData && documentData[key];
  });
  return normalizeSyncState(data, documentData && documentData.syncMeta);
}

function compareSyncRecords(left, right) {
  if (left.updatedAt !== right.updatedAt) return left.updatedAt > right.updatedAt ? 1 : -1;
  if (left.deviceId !== right.deviceId) return left.deviceId > right.deviceId ? 1 : -1;
  if (left.deleted !== right.deleted) return left.deleted ? 1 : -1;
  return 0;
}

function mergeSyncStates(localState, remoteState) {
  const data = {};
  const meta = { version: 1 };

  SYNC_KEYS.forEach(key => {
    data[key] = {};
    meta[key] = {};
    const ids = new Set([
      ...Object.keys(localState.meta[key]),
      ...Object.keys(remoteState.meta[key]),
      ...Object.keys(localState.data[key]),
      ...Object.keys(remoteState.data[key])
    ]);

    ids.forEach(id => {
      const localRecord = localState.meta[key][id];
      const remoteRecord = remoteState.meta[key][id];
      const useLocal = localRecord && (!remoteRecord || compareSyncRecords(localRecord, remoteRecord) > 0);
      const chosenRecord = useLocal ? localRecord : remoteRecord;
      const chosenData = useLocal ? localState.data[key] : remoteState.data[key];
      const otherData = useLocal ? remoteState.data[key] : localState.data[key];
      if (!chosenRecord) return;

      meta[key][id] = chosenRecord;
      if (!chosenRecord.deleted) {
        if (Object.prototype.hasOwnProperty.call(chosenData, id)) data[key][id] = chosenData[id];
        else if (Object.prototype.hasOwnProperty.call(otherData, id)) data[key][id] = otherData[id];
        if (Object.prototype.hasOwnProperty.call(data[key], id)) {
          meta[key][id] = { ...chosenRecord, signature: syncValueSignature(data[key][id]) };
        }
      }
    });
  });

  return { data, meta };
}

function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function syncValueSignature(value) {
  const serialized = stableSerialize(value) || 'undefined';
  let hash = 2166136261;
  for (let index = 0; index < serialized.length; index += 1) {
    hash = Math.imul(hash ^ serialized.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(36);
}

function nextSyncTimestamp(meta) {
  let latest = lastSyncTimestamp;
  SYNC_KEYS.forEach(key => {
    Object.values(meta[key] || {}).forEach(record => {
      latest = Math.max(latest, Number(record.updatedAt) || 0);
    });
  });
  lastSyncTimestamp = Math.max(Date.now(), latest + 1);
  return lastSyncTimestamp;
}

function syncStatesEqual(left, right) {
  return stableSerialize(left.data) === stableSerialize(right.data)
    && stableSerialize(left.meta) === stableSerialize(right.meta);
}

function saveLocalSyncState(state) {
  let success = writeStoredObject(SYNC_META_STORAGE_KEY, state.meta);
  SYNC_KEYS.forEach(key => {
    success = writeStoredObject(key, state.data[key]) && success;
  });
  return success;
}

function refreshSyncedUI(changedKeys) {
  try {
    if (changedKeys.includes('savedMovies') && window.loadSavedMovies) window.loadSavedMovies();
    if (changedKeys.includes('savedMovies') && window.refreshMovieStatusButtons) window.refreshMovieStatusButtons();
    if (changedKeys.includes('watchHistory') && window.loadHistory) window.loadHistory();
    if (changedKeys.includes('savedMovies') && window.checkSavedStatus) window.checkSavedStatus();
    if (typeof window.onCloudSyncDataUpdated === 'function') window.onCloudSyncDataUpdated(changedKeys);
    if (changedKeys.includes('savedMovies') && window.backfillSavedMovies) window.backfillSavedMovies();
    if (changedKeys.includes('watchHistory') && window.backfillHistoryData) window.backfillHistoryData();
  } catch (error) {
    console.error('Không thể cập nhật giao diện sau khi đồng bộ:', error);
  }
}

function persistSyncState() {
  if (!syncReady || !auth.currentUser || auth.currentUser.uid !== syncUserId) return;
  const userId = syncUserId;

  syncWriteQueue = syncWriteQueue.catch(error => {
    console.error('Lỗi trong hàng đợi đồng bộ trước đó:', error);
  }).then(() => db.runTransaction(async transaction => {
    const userRef = db.collection('users').doc(userId);
    const snapshot = await transaction.get(userRef);
    const documentData = snapshot.exists ? snapshot.data() : {};
    const remoteState = readRemoteSyncState(documentData);
    const mergedState = mergeSyncStates(readLocalSyncState(), remoteState);
    const requiresMigration = !snapshot.exists || documentData.syncVersion !== 1;

    if (requiresMigration || !syncStatesEqual(mergedState, remoteState)) {
      transaction.set(userRef, {
        ...mergedState.data,
        syncMeta: mergedState.meta,
        syncVersion: 1
      }, { merge: true });
    }

    return mergedState;
  })).catch(error => {
    console.error('Không thể đồng bộ dữ liệu lên cloud:', error);
  });
}

window.syncToCloud = function (key, data, changes) {
  if (!SYNC_KEYS.includes(key)) {
    console.error(`Không hỗ trợ đồng bộ dữ liệu "${key}".`);
    return;
  }
  if (!Array.isArray(changes) || changes.length === 0) {
    console.error(`Thiếu danh sách thay đổi cho dữ liệu "${key}".`);
    return;
  }

  const state = readLocalSyncState();
  const updatedData = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const now = nextSyncTimestamp(state.meta);
  changes.forEach(change => {
    const id = String(change && change.id || '');
    if (!id) {
      console.error(`Bỏ qua thay đổi đồng bộ không có mã mục trong "${key}".`);
      return;
    }

    const deleted = Boolean(change.deleted);
    if (!deleted && !Object.prototype.hasOwnProperty.call(updatedData, id)) {
      console.error(`Không tìm thấy mục "${id}" trong dữ liệu "${key}" để đồng bộ.`);
      return;
    }
    if (!deleted) state.data[key][id] = updatedData[id];
    state.meta[key][id] = {
      updatedAt: now,
      deviceId: syncDeviceId,
      deleted,
      signature: deleted ? '' : syncValueSignature(state.data[key][id])
    };
    if (deleted) delete state.data[key][id];
  });

  writeStoredObject(key, state.data[key]);
  writeStoredObject(SYNC_META_STORAGE_KEY, state.meta);
  persistSyncState();
};

function drainPendingSyncOperations() {
  if (typeof window.takePendingSyncOperations !== 'function') return;

  window.takePendingSyncOperations().forEach(operation => {
    if (!operation || !SYNC_KEYS.includes(operation.key) || !Array.isArray(operation.changes)) {
      console.error('Bỏ qua thay đổi đồng bộ chờ không hợp lệ.');
      return;
    }

    const data = readStoredObject(operation.key);
    const changes = [];
    operation.changes.forEach(change => {
      const id = String(change && change.id || '');
      if (!id) {
        console.error('Bỏ qua thay đổi chờ đồng bộ không có mã mục.');
        return;
      }

      if (change.deleted) {
        delete data[id];
        changes.push({ id, deleted: true });
      } else if (Object.prototype.hasOwnProperty.call(change, 'value')) {
        data[id] = change.value;
        changes.push({ id });
      } else {
        console.error(`Thay đổi chờ đồng bộ "${id}" bị thiếu dữ liệu.`);
      }
    });

    if (changes.length === 0) return;
    writeStoredObject(operation.key, data);
    window.syncToCloud(operation.key, data, changes);
  });
}

drainPendingSyncOperations();

const redirectPendingKey = 'googleSignInRedirectPending';

function startRedirectSignIn() {
  sessionStorage.setItem(redirectPendingKey, '1');
  auth.signInWithRedirect(provider).catch((error) => {
    sessionStorage.removeItem(redirectPendingKey);
    showSignInError(error);
  });
}

// Xử lý kết quả redirect khi quay lại trang (cho mobile hoặc khi popup bị chặn)
auth.getRedirectResult().then((result) => {
  sessionStorage.removeItem(redirectPendingKey);
  if (result && result.user) {
    console.log("Đăng nhập thành công qua redirect!", result.user.displayName);
  }
}).catch((error) => {
  const redirectWasPending = sessionStorage.getItem(redirectPendingKey) === '1';
  sessionStorage.removeItem(redirectPendingKey);
  if (redirectWasPending) showSignInError(error);
  else console.error("Lỗi redirect result:", error);
});

function renderAuthUI(user) {
  const authArea = document.getElementById('authArea');
  if (!authArea) return;
  const tvLoginTrigger = window.location.pathname.endsWith('/tv-login.html')
    ? ''
    : '<button class="tv-login-trigger" type="button" onclick="startTvPairing()">📺 Đăng nhập TV bằng QR</button>';

  if (user) {
    let photoUrl = 'https://via.placeholder.com/28';
    try {
      const parsedPhotoUrl = new URL(user.photoURL || '');
      if (parsedPhotoUrl.protocol === 'https:') photoUrl = parsedPhotoUrl.href;
    } catch (error) {
      console.warn('Bỏ qua URL ảnh đại diện không hợp lệ.');
    }

    // Đã đăng nhập
    authArea.innerHTML = `
            <div class="user-profile" onclick="handleSignOut()">
                <img src="${photoUrl}" class="user-avatar" alt="Avatar" referrerpolicy="no-referrer">
                <span class="logout-text">Đăng xuất</span>
            </div>
            ${tvLoginTrigger}
        `;
  } else {
    // Chưa đăng nhập
    authArea.innerHTML = `
            <button class="auth-btn" onclick="handleSignIn()">
                <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.7 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/><path fill="none" d="M0 0h48v48H0z"/></svg>
                Đăng nhập
            </button>
            ${tvLoginTrigger}
        `;
  }
}

let tvPairingController = null;
let tvPairingGeneration = 0;
let qrCodeLibraryPromise = null;

function loadQrCodeLibrary() {
  if (window.QRCode) return Promise.resolve();
  if (qrCodeLibraryPromise) return qrCodeLibraryPromise;

  qrCodeLibraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
    script.integrity = 'sha384-3zSEDfvllQohrq0PHL1fOXJuC/jSOO34H46t6UQfobFOmxE5BpjjaIJY5F2/bMnU';
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = () => {
      qrCodeLibraryPromise = null;
      reject(new Error('Không tải được thư viện tạo mã QR.'));
    };
    document.head.appendChild(script);
  });
  return qrCodeLibraryPromise;
}

function getTvPairingModal() {
  let modal = document.getElementById('tvLoginModal');
  if (modal) return modal;

  if (!document.getElementById('tvLoginStyles')) {
    const styles = document.createElement('style');
    styles.id = 'tvLoginStyles';
    styles.textContent = `
      .tv-login-modal { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center; padding: 18px; background: rgba(0,0,0,.78); }
      .tv-login-dialog { width: min(100%, 430px); padding: 24px; border: 1px solid rgba(255,255,255,.12); border-radius: 16px; background: #171922; color: #fff; text-align: center; box-shadow: 0 24px 80px rgba(0,0,0,.5); }
      .tv-login-dialog h2 { margin: 0 0 8px; }
      .tv-login-dialog p { color: #c3c5ce; line-height: 1.5; }
      .tv-login-qr { display: grid; place-items: center; min-height: 250px; margin: 16px auto; padding: 12px; border-radius: 12px; background: #fff; }
      .tv-login-qr img, .tv-login-qr canvas { max-width: 100%; height: auto; }
      .tv-login-message { min-height: 24px; }
      .tv-login-close { padding: 9px 16px; border: 1px solid #444; border-radius: 8px; color: #fff; background: #252833; cursor: pointer; }
    `;
    document.head.appendChild(styles);
  }
  modal = document.createElement('div');
  modal.id = 'tvLoginModal';
  modal.className = 'tv-login-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'tvLoginTitle');
  modal.innerHTML = `
    <section class="tv-login-dialog">
      <h2 id="tvLoginTitle">Đăng nhập TV bằng QR</h2>
      <p>Dùng camera điện thoại quét mã, đăng nhập Google nếu cần, rồi xác nhận ghép TV.</p>
      <div class="tv-login-qr" id="tvLoginQr" aria-label="Mã QR đăng nhập TV"></div>
      <p class="tv-login-message" id="tvLoginMessage" role="status" aria-live="polite">Đang tạo mã đăng nhập...</p>
      <button class="tv-login-close" type="button" id="tvLoginClose">Đóng</button>
    </section>
  `;
  document.body.appendChild(modal);
  modal.querySelector('#tvLoginClose').addEventListener('click', closeTvPairing);
  modal.addEventListener('click', event => {
    if (event.target === modal) closeTvPairing();
  });
  return modal;
}

function closeTvPairing() {
  tvPairingGeneration += 1;
  if (tvPairingController) tvPairingController.abort();
  tvPairingController = null;
  const modal = document.getElementById('tvLoginModal');
  if (modal) modal.remove();
}

function waitForPairingPoll(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Đã hủy ghép TV.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function tvPairingRequest(path, payload, signal) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  });
  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error('Máy chủ trả về phản hồi không hợp lệ.');
  }
  if (!response.ok && response.status !== 202) {
    throw new Error(data.error || 'Không thể ghép TV lúc này.');
  }
  return { response, data };
}

window.startTvPairing = async function () {
  closeTvPairing();
  const generation = tvPairingGeneration;
  const controller = new AbortController();
  tvPairingController = controller;
  const modal = getTvPairingModal();
  const qrContainer = modal.querySelector('#tvLoginQr');
  const message = modal.querySelector('#tvLoginMessage');
  qrContainer.replaceChildren();
  message.textContent = 'Đang tạo mã đăng nhập...';

  try {
    const { data: pairing } = await tvPairingRequest('/api/tv/pair-create', {}, controller.signal);
    if (generation !== tvPairingGeneration) return;

    const approvalUrl = new URL(pairing.approvalUrl, window.location.origin);
    if (approvalUrl.origin !== window.location.origin) {
      throw new Error('Máy chủ trả về liên kết đăng nhập không an toàn.');
    }

    await loadQrCodeLibrary();
    if (generation !== tvPairingGeneration) return;
    new QRCode(qrContainer, {
      text: approvalUrl.href,
      width: 240,
      height: 240,
      colorDark: '#000000',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M
    });
    message.textContent = 'Quét bằng điện thoại và xác nhận trong vòng 5 phút.';

    const expiresAt = Date.now() + (Number(pairing.expiresInSeconds) || 300) * 1000;
    while (generation === tvPairingGeneration && Date.now() < expiresAt) {
      await waitForPairingPoll(2000, controller.signal);
      const { response, data } = await tvPairingRequest('/api/tv/pair-poll', {
        sessionId: pairing.sessionId,
        pollToken: pairing.pollToken
      }, controller.signal);
      if (response.status === 202 || data.status === 'pending') continue;
      if (!data.customToken) throw new Error('Máy chủ không cấp được phiên đăng nhập TV.');

      await auth.signInWithCustomToken(data.customToken);
      message.textContent = 'Đăng nhập TV thành công.';
      qrContainer.replaceChildren();
      tvPairingController = null;
      return;
    }
    if (generation === tvPairingGeneration) message.textContent = 'Mã QR đã hết hạn. Đóng cửa sổ rồi tạo mã mới.';
  } catch (error) {
    if (error.name === 'AbortError' || generation !== tvPairingGeneration) return;
    console.error('Không thể tạo phiên đăng nhập TV:', error);
    message.textContent = error.message || 'Không thể tạo mã QR. Hãy thử lại sau.';
    qrContainer.replaceChildren();
  }
};

// Các hàm này cần gán vào window để HTML có thể gọi qua onclick=""
window.handleSignIn = function () {
  const isMobileBrowser = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isMobileBrowser) {
    startRedirectSignIn();
    return;
  }

  auth.signInWithPopup(provider)
    .then((result) => {
      console.log("Đăng nhập thành công!", result.user.displayName);
    }).catch((error) => {
      // Nếu popup bị chặn -> dùng redirect thay thế
      if (['auth/popup-blocked', 'auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/operation-not-supported-in-this-environment'].includes(error.code)) {
        console.warn("Popup bị chặn, chuyển sang đăng nhập bằng redirect...");
        startRedirectSignIn();
      } else {
        showSignInError(error);
      }
    });
}

window.handleSignOut = function () {
  if (confirm("Bạn có chắc chắn muốn đăng xuất?")) {
    auth.signOut().then(() => {
      console.log("Đăng xuất thành công");
      // Có thể reload lại trang để clear data nếu muốn
      window.location.reload();
    }).catch((error) => {
      console.error("Lỗi đăng xuất", error);
    });
  }
}

let unsubscribeSnapshot = null;

function applyCloudSyncState(state) {
  const previousState = readLocalSyncState();
  const changedKeys = SYNC_KEYS.filter(key =>
    stableSerialize(previousState.data[key]) !== stableSerialize(state.data[key])
  );
  saveLocalSyncState(state);
  if (changedKeys.length > 0) refreshSyncedUI(changedKeys);
  return changedKeys;
}

auth.onAuthStateChanged((user) => {
  renderAuthUI(user);
  syncReady = false;
  syncUserId = user ? user.uid : null;

  if (unsubscribeSnapshot) {
    unsubscribeSnapshot();
    unsubscribeSnapshot = null;
  }
  if (!user) return;

  const userRef = db.collection('users').doc(user.uid);
  unsubscribeSnapshot = userRef.onSnapshot((snapshot) => {
    if (syncUserId !== user.uid) return;

    const documentData = snapshot.exists ? snapshot.data() : {};
    const remoteState = readRemoteSyncState(documentData);
    const mergedState = mergeSyncStates(readLocalSyncState(), remoteState);
    applyCloudSyncState(mergedState);
    syncReady = true;

    const requiresMigration = !snapshot.exists || documentData.syncVersion !== 1;
    if (requiresMigration || !syncStatesEqual(mergedState, remoteState)) persistSyncState();
  }, error => {
    console.error('Không nhận được dữ liệu đồng bộ từ cloud:', error);
  });
});

window.addEventListener('online', persistSyncState);
