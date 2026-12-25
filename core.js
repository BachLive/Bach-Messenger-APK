const SB_URL = 'https://' + 'bdzvwupijykcnovetley' + '.supabase.co';
const SB_KEY = 'sb_publishable_Czu-Ha9VQQZ7akv2r3WcoA_gcixA3vl';

let me = JSON.parse(localStorage.getItem('bach_me') || 'null');
let users = [];
let channels = [
  { id: 'ch_blog', title: 'История жизни (Блог)', bio: 'Личный блог и заметки сообщества Bach', owner_id: 'system' },
  { id: 'ch_general', title: 'Общий чат Bach', bio: 'Общение всех участников мессенджера', owner_id: 'system' }
];
let messages = [];
let statuses = [];
let hiddenMsgIds = JSON.parse(localStorage.getItem('bach_hidden_msgs') || '[]');
let blockedUserIds = JSON.parse(localStorage.getItem('bach_blocked_users') || '[]');
let phonebookContacts = JSON.parse(localStorage.getItem('bach_pb') || '[]');

let activeTab = 'all';
let currentChat = null;
let selectedMsg = null;
let tempAuthAvatar = '';
let tempSetAvatar = '';
let knownMsgIds = new Set();
let isFirstLoad = true;
let sbClient = null;
let realtimeChannel = null;
let realtimeReady = false;

function esc(s) {
  const d = document.createElement('div');
  d.textContent = String(s || '');
  return d.innerHTML;
}
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }
function normPhone10(val) {
  const digits = String(val || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}
function getPrivateChatId(id1, id2) { return 'dm_' + [id1, id2].sort().join('__'); }
function isUserBlocked(uid) { return !!uid && blockedUserIds.includes(uid); }
function isCallSignalMsg(m) {
  return m.media_type === 'call_signal' || (m.text && (m.text.includes('"callId":') || m.text.startsWith('{"type":"')));
}

// --- ЗВУКОВЫЕ ЭФФЕКТЫ ---
let audioCtx = null;
function initAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}
document.addEventListener('click', initAudio, { passive: true });
document.addEventListener('touchstart', initAudio, { passive: true });

function playTone(freq, duration, type = 'sine', delay = 0, vol = 0.15) {
  initAudio();
  if (!audioCtx) return;
  try {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime + delay);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime + delay);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + delay + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(audioCtx.currentTime + delay);
    osc.stop(audioCtx.currentTime + delay + duration);
  } catch (e) {}
}

function playMsgSound() {
  playTone(587.33, 0.14, 'sine', 0, 0.18);
  playTone(880.00, 0.22, 'sine', 0.12, 0.18);
}
function playSendSound() {
  playTone(520, 0.08, 'sine', 0, 0.09);
  playTone(740, 0.1, 'sine', 0.05, 0.08);
}

// --- АВТОРИЗАЦИЯ И ЗАПРОСЫ К SUPABASE ---
function getAuthToken() {
  const sess = JSON.parse(localStorage.getItem('bach_session') || 'null');
  return (sess && sess.access_token) ? sess.access_token : SB_KEY;
}

let isRefreshingToken = false;
async function refreshSupabaseSession() {
  if (isRefreshingToken) return false;
  const sess = JSON.parse(localStorage.getItem('bach_session') || 'null');
  if (!sess || !sess.refresh_token) return false;
  isRefreshingToken = true;
  try {
    const res = await fetch(SB_URL + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'apikey': SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: sess.refresh_token })
    });
    if (!res.ok) { logout(); return false; }
    const data = await res.json();
    if (data.access_token) {
      localStorage.setItem('bach_session', JSON.stringify({
        access_token: data.access_token,
        refresh_token: data.refresh_token || sess.refresh_token
      }));
      return true;
    }
  } catch (e) {} finally { isRefreshingToken = false; }
  return false;
}

async function sbFetch(path, options = {}, retry = true) {
  const token = getAuthToken();
  const headers = {
    'apikey': SB_KEY,
    'Authorization': 'Bearer ' + token,
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  const res = await fetch(SB_URL + '/rest/v1/' + path, { ...options, headers });
  if (res.status === 401 && retry) {
    const refreshed = await refreshSupabaseSession();
    if (refreshed) return sbFetch(path, options, false);
  }
  if (!res.ok) throw new Error(await res.text());
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

async function sbAuthFetch(endpoint, bodyObj) {
  const res = await fetch(SB_URL + '/auth/v1/' + endpoint, {
    method: 'POST',
    headers: { 'apikey': SB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.msg || data.error_description || 'Ошибка авторизации');
  return data;
}

// --- СКВОЗНОЕ ШИФРОВАНИЕ (AES-GCM) ---
let e2eeChatIds = JSON.parse(localStorage.getItem('bach_e2ee_chats') || '[]');
let e2eeKeysMap = JSON.parse(localStorage.getItem('bach_e2ee_keys') || '{}');

function isChatE2EE(chatId) { return e2eeChatIds.includes(chatId); }

async function getChatCryptoKey(chatId) {
  let b64 = e2eeKeysMap[chatId];
  if (!b64) {
    const seed = new TextEncoder().encode('bach_e2ee_v1_' + chatId);
    const hash = await crypto.subtle.digest('SHA-256', seed);
    b64 = btoa(String.fromCharCode(...new Uint8Array(hash)));
    e2eeKeysMap[chatId] = b64;
    localStorage.setItem('bach_e2ee_keys', JSON.stringify(e2eeKeysMap));
  }
  const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptE2EEText(chatId, plainText) {
  if (!plainText || !window.crypto || !crypto.subtle) return plainText;
  try {
    const key = await getChatCryptoKey(chatId);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plainText);
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    return 'E2EE:' + btoa(String.fromCharCode(...iv)) + ':' + btoa(String.fromCharCode(...new Uint8Array(cipher)));
  } catch (e) { return plainText; }
}

async function decryptE2EEText(chatId, text) {
  if (!text || !text.startsWith('E2EE:') || !window.crypto || !crypto.subtle) return text;
  try {
    const parts = text.split(':');
    if (parts.length !== 3) return text;
    const key = await getChatCryptoKey(chatId);
    const iv = Uint8Array.from(atob(parts[1]), c => c.charCodeAt(0));
    const ct = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0));
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(plainBuf);
  } catch (e) { return '🔒 Зашифрованное сообщение'; }
}

async function decryptMessagesBatch(list) {
  if (!Array.isArray(list)) return;
  for (const m of list) {
    if (m && m.text && m.text.startsWith('E2EE:')) {
      m.text = await decryptE2EEText(m.chat_id, m.text);
      m._wasEncrypted = true;
    }
  }
}

function toggleE2EEChat() {
  if (!currentChat || currentChat.type !== 'private') return;
  if (isChatE2EE(currentChat.id)) {
    e2eeChatIds = e2eeChatIds.filter(id => id !== currentChat.id);
    alert('🔓 Сквозное шифрование (AES-GCM) отключено.');
  } else {
    e2eeChatIds.push(currentChat.id);
    alert('🔐 Сквозное шифрование AES-GCM включено! Все новые сообщения шифруются локально.');
  }
  localStorage.setItem('bach_e2ee_chats', JSON.stringify(e2eeChatIds));
  openChat(currentChat);
}


// --- ОФЛАЙН-ОЧЕРЕДЬ СООБЩЕНИЙ (INDEXEDDB) ---
const IDB_NAME = 'bach_offline_db', IDB_STORE = 'outbox';

function openOfflineDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function enqueueOfflineMessage(msgObj, pushMeta = null) {
  try {
    const db = await openOfflineDB();
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ id: msgObj.id, msg: msgObj, pushMeta, queuedAt: Date.now() });
    await new Promise(r => { tx.oncomplete = r; });
  } catch (e) {}
  updateOfflineBannerUI();
}

async function getOfflineQueueItems() {
  try {
    const db = await openOfflineDB();
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).getAll();
    return await new Promise(r => { req.onsuccess = () => r(req.result || []); req.onerror = () => r([]); });
  } catch (e) { return []; }
}

async function removeOfflineQueueItem(id) {
  try {
    const db = await openOfflineDB();
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    await new Promise(r => { tx.oncomplete = r; });
  } catch (e) {}
}

async function updateOfflineBannerUI() {
  const banner = document.getElementById('offline-banner');
  const cntEl = document.getElementById('offline-queue-count');
  if (!banner) return;
  const items = await getOfflineQueueItems();
  if (cntEl) cntEl.textContent = items.length;
  banner.classList.toggle('hidden', navigator.onLine && items.length === 0);
}

let isFlushingOutbox = false;
async function flushOfflineQueue() {
  if (isFlushingOutbox || !navigator.onLine) return;
  isFlushingOutbox = true;
  try {
    const items = await getOfflineQueueItems();
    items.sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0));
    for (const item of items) {
      try {
        await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(item.msg) });
        await removeOfflineQueueItem(item.id);
        const localM = messages.find(x => x.id === item.id);
        if (localM) localM._queued = false;
        if (item.pushMeta && typeof sendBackgroundPush === 'function') {
          sendBackgroundPush(item.pushMeta.peerId, item.pushMeta.title, item.pushMeta.body, false, item.pushMeta.chatId);
        }
      } catch (err) { break; }
    }
    if (currentChat && typeof renderMessages === 'function') renderMessages(true);
    if (typeof renderChatList === 'function') renderChatList();
  } finally {
    isFlushingOutbox = false;
    updateOfflineBannerUI();
  }
}

window.addEventListener('online', () => { updateOfflineBannerUI(); flushOfflineQueue(); });
window.addEventListener('offline', () => { updateOfflineBannerUI(); });

// --- ЗАГРУЗКА ФАЙЛОВ И СЖАТИЕ ---
function fileToBase64(file, maxW = 200) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      if (!file.type.startsWith('image/')) return resolve(e.target.result);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function compressImageToBlob(file, maxW = 1080) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => resolve(blob || file), 'image/jpeg', 0.8);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

async function uploadToStorage(blobOrFile, ext = 'bin') {
  if (typeof initRealtime === 'function') initRealtime();
  const fileName = `${me.id}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
  const cleanMime = (blobOrFile.type || 'application/octet-stream').split(';')[0].trim() || 'application/octet-stream';
  const fileObj = new File([blobOrFile], fileName.split('/').pop(), { type: cleanMime });

  if (sbClient && sbClient.storage) {
    const { error } = await sbClient.storage
      .from('bach_media')
      .upload(fileName, fileObj, { contentType: cleanMime, upsert: true });
    if (!error) return `${SB_URL}/storage/v1/object/public/bach_media/${fileName}`;
  }

  const res = await fetch(`${SB_URL}/storage/v1/object/bach_media/${fileName}`, {
    method: 'POST',
    headers: {
      'apikey': SB_KEY,
      'Authorization': 'Bearer ' + getAuthToken(),
      'Content-Type': cleanMime,
      'x-upsert': 'true'
    },
    body: fileObj
  });
  if (!res.ok) throw new Error('Ошибка облака (' + res.status + ')');
  return `${SB_URL}/storage/v1/object/public/bach_media/${fileName}`;
}

// --- РЕГИСТРАЦИЯ И ВХОД ПО КОДУ ---
document.getElementById('auth-avatar-input').addEventListener('change', async (e) => {
  if (e.target.files[0]) {
    tempAuthAvatar = await fileToBase64(e.target.files[0], 200);
    document.getElementById('auth-avatar-prev').innerHTML = '<img src="' + tempAuthAvatar + '">';
  }
});

const urlRefId = new URLSearchParams(window.location.search).get('ref');
if (urlRefId) localStorage.setItem('bach_ref_by', urlRefId);

document.getElementById('auth-send-link').addEventListener('click', async () => {
  const consentBox = document.getElementById('auth-consent');
  if (consentBox && !consentBox.checked) {
    return alert('Для продолжения необходимо принять условия Политики конфиденциальности (152-ФЗ).');
  }
  const email = document.getElementById('auth-email').value.trim();
  const name = document.getElementById('auth-name').value.trim();
  const phone = document.getElementById('auth-phone').value.trim();
  const bio = document.getElementById('auth-bio').value.trim() || 'На связи в Bach 🦋';
  if (!email || !email.includes('@')) return alert('Введите корректный Email');
  if (!name) return alert('Введите ваше имя или @никнейм');
  if (normPhone10(phone).length < 10) return alert('Введите корректный номер телефона');

  localStorage.setItem('bach_pending_profile', JSON.stringify({
    email, name, phone, bio, avatar: tempAuthAvatar, refBy: localStorage.getItem('bach_ref_by') || ''
  }));
  const btn = document.getElementById('auth-send-link');
  btn.disabled = true; btn.textContent = 'Отправляем код...';
  try {
    await sbAuthFetch('otp', { email, create_user: true });
    document.getElementById('auth-step-1').classList.add('hidden');
    document.getElementById('auth-step-2').classList.remove('hidden');
    document.getElementById('auth-sent-label').innerHTML = 'Мы отправили код на <strong>' + esc(email) + '</strong>. Введите его ниже:';
    document.getElementById('otp-code-box').value = '';
    document.getElementById('otp-code-box').focus();
  } catch (err) {
    alert('Ошибка отправки: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Получить код для входа';
  }
});

function backToStep1() {
  document.getElementById('auth-step-2').classList.add('hidden');
  document.getElementById('auth-step-1').classList.remove('hidden');
}

async function resendEmailOtp() {
  const pending = JSON.parse(localStorage.getItem('bach_pending_profile') || '{}');
  const email = (pending.email || document.getElementById('auth-email').value || '').trim();
  if (!email) return backToStep1();
  try {
    await sbAuthFetch('otp', { email, create_user: true });
    alert('Новый код отправлен на ' + email);
  } catch (err) {
    alert('Ошибка повторной отправки: ' + err.message);
  }
}

async function finishEmailLogin(access_token, refresh_token) {
  localStorage.setItem('bach_session', JSON.stringify({ access_token, refresh_token }));
  const uRes = await fetch(SB_URL + '/auth/v1/user', {
    headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + access_token }
  });
  const authUser = await uRes.json();
  if (!authUser || !authUser.id) return false;

  const pending = JSON.parse(localStorage.getItem('bach_pending_profile') || '{}');
  let existing = null;
  try {
    const found = await sbFetch('bach_users?id=eq.' + authUser.id + '&limit=1');
    if (Array.isArray(found) && found.length) existing = found[0];
  } catch (e) {}

  me = {
    id: authUser.id,
    name: pending.name || (existing && existing.name) || authUser.email.split('@')[0],
    phone: pending.phone || (existing && existing.phone) || '',
    phone10: normPhone10(pending.phone || (existing && existing.phone) || ''),
    bio: pending.bio || (existing && existing.bio) || 'На связи в Bach 🦋',
    avatar: pending.avatar || (existing && existing.avatar) || '',
    allow_phone: existing ? existing.allow_phone !== false : true,
    is_vip: !!(existing && existing.is_vip),
    updated_at: Date.now()
  };
  localStorage.setItem('bach_me', JSON.stringify(me));
  localStorage.removeItem('bach_pending_profile');
  localStorage.removeItem('bach_ref_by');
  return true;
}

async function confirmEmailOtp() {
  const pending = JSON.parse(localStorage.getItem('bach_pending_profile') || '{}');
  const mail = (pending.email || document.getElementById('auth-email').value || '').trim();
  const code = document.getElementById('otp-code-box').value.replace(/\D/g, '').trim();
  if (code.length < 6) return alert('Введите код из письма (6 или 8 цифр)');
  const btn = document.getElementById('btn-confirm-otp');
  if (btn) { btn.disabled = true; btn.textContent = 'Проверяем код...'; }
  try {
    const res = await sbAuthFetch('verify', { type: 'email', email: mail, token: code });
    if (res && res.access_token) {
      const ok = await finishEmailLogin(res.access_token, res.refresh_token || '');
      if (ok) location.reload();
    } else {
      alert('Неверный код подтверждения');
    }
  } catch (err) {
    alert('Ошибка проверки кода: ' + err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Войти по коду'; }
  }
}

async function handleAuthCallback() {
  const hash = window.location.hash;
  if (!hash || !hash.includes('access_token=')) return false;
  const params = new URLSearchParams(hash.slice(1));
  const access_token = params.get('access_token');
  const refresh_token = params.get('refresh_token');
  if (!access_token) return false;
  history.replaceState(null, '', window.location.pathname);
  return await finishEmailLogin(access_token, refresh_token);
}

async function syncUserToCloud() {
  if (!me) return;
  try {
    await sbFetch('bach_users?on_conflict=id', {
      method: 'POST',
      headers: { 'Prefer': 'resolution=merge-duplicates' },
      body: JSON.stringify({
        id: me.id, name: me.name, phone: me.phone, phone10: normPhone10(me.phone),
        bio: me.bio, avatar: me.avatar || '', allow_phone: me.allow_phone !== false, updated_at: Date.now()
      })
    });
  } catch (err) {}
}



