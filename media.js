// --- ВИДЕОКРУЖОЧКИ (ПЛАВНАЯ ЗАПИСЬ, БЕЗ ЛАГОВ И ДЛЯ СТАТУСА) ---
let circleRecorder = null;
let circleChunks = [];
let circleStream = null;
let circleTimerInt = null;
let circleCanceled = false;
let isCircleBusy = false;
let circleTargetMode = 'chat';
let pendingStoryCircleBlob = null;
let pendingStoryCircleExt = 'webm';

function toggleVideoCirclePlay(e, wrapEl) {
  e.stopPropagation();
  const vid = wrapEl.querySelector('video');
  const badge = wrapEl.querySelector('.circle-badge');
  if (!vid) return;

  document.querySelectorAll('.video-circle').forEach(other => {
    if (other !== vid && !other.paused) {
      other.pause();
      const b = other.parentElement && other.parentElement.querySelector('.circle-badge');
      if (b) b.textContent = '▶️ Смотреть';
    }
  });

  if (vid.paused) {
    vid.muted = false;
    vid.play().catch(() => {});
    if (badge) badge.textContent = '🔊 Играет';
  } else {
    vid.pause();
    if (badge) badge.textContent = '▶️ Смотреть';
  }
}

function startStoryCircleRec() {
  startCircleRec('story');
}

async function startCircleRec(targetMode = 'chat') {
  if (targetMode === 'chat' && !currentChat) return;
  if (isCircleBusy) return;
  circleTargetMode = targetMode;
  initAudio();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return alert('Камера не поддерживается вашим устройством.');
  }
  try {
    isCircleBusy = true;
    circleStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 360, max: 480 }, height: { ideal: 360, max: 480 }, frameRate: { ideal: 24, max: 30 } },
      audio: { echoCancellation: true, noiseSuppression: true }
    });
    circleCanceled = false;
    circleChunks = [];

    const prev = document.getElementById('circle-preview-vid');
    prev.srcObject = circleStream;
    await prev.play().catch(() => {});
    document.getElementById('circle-rec-overlay').classList.remove('hidden');
    if (circleTargetMode === 'chat' && typeof sendTypingStatus === 'function') sendTypingStatus('circle');

    const vMime = (window.MediaRecorder && MediaRecorder.isTypeSupported)
      ? (MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4'
        : (MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus'
          : (MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : ''))) : '';
    const vExt = vMime.includes('mp4') ? 'mp4' : 'webm';
    const cOpts = { videoBitsPerSecond: 240000, audioBitsPerSecond: 24000 };
    if (vMime) cOpts.mimeType = vMime;

    try {
      circleRecorder = new MediaRecorder(circleStream, cOpts);
    } catch (e) {
      circleRecorder = vMime ? new MediaRecorder(circleStream, { mimeType: vMime }) : new MediaRecorder(circleStream);
    }

    circleRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) circleChunks.push(e.data);
    };

    circleRecorder.onstop = async () => {
      if (circleStream) {
        circleStream.getTracks().forEach(t => t.stop());
        circleStream = null;
      }
      const prevEl = document.getElementById('circle-preview-vid');
      if (prevEl) prevEl.srcObject = null;
      document.getElementById('circle-rec-overlay').classList.add('hidden');
      isCircleBusy = false;

      const chunksCopy = circleChunks.slice();
      circleRecorder = null;
      if (circleCanceled || !chunksCopy.length) return;

      const finalType = (vMime || 'video/webm').split(';')[0];
      const blob = new Blob(chunksCopy, { type: finalType });
      if (blob.size < 500) return;

      if (circleTargetMode === 'story') {
        pendingStoryCircleBlob = blob;
        pendingStoryCircleExt = vExt;
        const fileInp = document.getElementById('story-file');
        if (fileInp) fileInp.value = '';
        const prevLbl = document.getElementById('story-media-preview');
        if (prevLbl) prevLbl.textContent = '🎥 Видеокружочек записан! Нажмите «Опубликовать»';
        return;
      }

      const localUrl = URL.createObjectURL(blob);
      const targetChat = { ...currentChat };
      const now = new Date();
      const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

      const instantMsg = {
        id: msgId, chat_id: targetChat.id, sender_id: me.id, sender_name: me.name,
        sender_avatar: me.avatar || '', text: '', media: localUrl, media_type: 'circle',
        file_name: 'circle.' + vExt, time, edited: false, reactions: {}, created_at: Date.now(),
        _queued: true
      };
      knownMsgIds.add(msgId);
      messages.push(instantMsg);
      if (currentChat && currentChat.id === targetChat.id) renderMessages(true);
      playSendSound();

      try {
        const cloudUrl = await uploadToStorage(blob, vExt);
        instantMsg.media = cloudUrl;
        instantMsg._queued = false;
        URL.revokeObjectURL(localUrl);
        const dbMsg = { ...instantMsg, media: cloudUrl };
        delete dbMsg._queued;
        await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(dbMsg) });
        if (currentChat && currentChat.id === targetChat.id) renderMessages(true);
        if (targetChat.type === 'private' && targetChat.peerId && typeof sendBackgroundPush === 'function') {
          sendBackgroundPush(targetChat.peerId, me.name || 'Bach', '🎥 Видеокружочек', false, targetChat.id);
        }
      } catch (err) {
        alert('Не удалось сохранить видеокружочек в облако: ' + err.message);
      }
    };

    circleRecorder.start(500);
    let sec = 0;
    document.getElementById('circle-timer').textContent = '00:00';
    circleTimerInt = setInterval(() => {
      sec++;
      if (sec % 2 === 0 && circleTargetMode === 'chat' && typeof sendTypingStatus === 'function') sendTypingStatus('circle');
      document.getElementById('circle-timer').textContent =
        String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
      if (sec >= 20) stopAndSendCircle();
    }, 1000);
  } catch (err) {
    isCircleBusy = false;
    alert('Разрешите доступ к камере и микрофону: ' + err.message);
  }
}

function stopAndSendCircle() {
  clearInterval(circleTimerInt);
  if (circleRecorder && circleRecorder.state === 'recording') {
    circleRecorder.stop();
  } else {
    isCircleBusy = false;
    if (circleStream) {
      circleStream.getTracks().forEach(t => t.stop());
      circleStream = null;
    }
    document.getElementById('circle-rec-overlay').classList.add('hidden');
  }
}

function cancelCircleRec() {
  circleCanceled = true;
  stopAndSendCircle();
}
// --- ГОЛОСОВЫЕ СООБЩЕНИЯ И РЕЖИМ КНОПКИ ---
let mediaRecorder = null;
let audioChunks = [];
let recTimerInt = null;
let isRecording = false;
let voiceCanceled = false;
let recordMode = 'voice';
let isVoiceBusy = false;

function cycleAudioSpeed(e, btn) {
  e.stopPropagation();
  const audio = btn.parentElement.querySelector('audio');
  if (!audio) return;
  const rates = [1, 1.5, 2];
  const next = rates[(rates.indexOf(audio.playbackRate) + 1) % rates.length] || 1.5;
  audio.playbackRate = next;
  btn.textContent = next + 'x';
}

function toggleRecordMode() {
  recordMode = (recordMode === 'voice') ? 'circle' : 'voice';
  updateActionBtn();
}

function updateActionBtn() {
  if (isRecording) return;
  const txt = document.getElementById('msg-input').value.trim();
  const schedBtn = document.getElementById('btn-schedule');
  const modeBtn = document.getElementById('btn-rec-mode');
  if (txt) {
    document.getElementById('main-action-btn').textContent = '➤';
    if (schedBtn) schedBtn.classList.remove('hidden');
    if (modeBtn) modeBtn.classList.add('hidden');
  } else {
    document.getElementById('main-action-btn').textContent = recordMode === 'circle' ? '🎥' : '🎤';
    if (schedBtn) schedBtn.classList.add('hidden');
    if (modeBtn) modeBtn.classList.remove('hidden');
  }
}

async function handleSendOrVoice() {
  if (isRecording) return stopAndSendVoice();
  const txt = document.getElementById('msg-input').value.trim();
  if (txt) await sendText();
  else if (recordMode === 'circle') await startCircleRec('chat');
  else await startVoiceRec();
}

async function startVoiceRec() {
  if (!currentChat || isRecording || isVoiceBusy) return;
  initAudio();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return alert('Ваш браузер не поддерживает запись голоса.');
  }
  try {
    isVoiceBusy = true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    voiceCanceled = false;
    audioChunks = [];
    const mimeType = (window.MediaRecorder && MediaRecorder.isTypeSupported)
      ? (MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus'
        : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm'
          : (MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : ''))) : '';
    const ext = mimeType.includes('mp4') ? 'm4a' : 'webm';
    const vOpts = { audioBitsPerSecond: 32000 };
    if (mimeType) vOpts.mimeType = mimeType;

    try { mediaRecorder = new MediaRecorder(stream, vOpts); }
    catch (e) { mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream); }

    mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) audioChunks.push(e.data); };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      isVoiceBusy = false;
      const chunksCopy = audioChunks.slice();
      mediaRecorder = null;
      if (voiceCanceled || !chunksCopy.length) return;

      const finalMime = (mimeType || 'audio/webm').split(';')[0];
      const blob = new Blob(chunksCopy, { type: finalMime });
      if (blob.size < 200) return;

      const localUrl = URL.createObjectURL(blob);
      const targetChat = { ...currentChat };
      const now = new Date();
      const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      const msgId = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      const instantMsg = {
        id: msgId, chat_id: targetChat.id, sender_id: me.id, sender_name: me.name,
        sender_avatar: me.avatar || '', text: '', media: localUrl, media_type: 'audio',
        file_name: 'voice.' + ext, time, edited: false, reactions: {}, created_at: Date.now()
      };
      knownMsgIds.add(msgId);
      messages.push(instantMsg);
      if (currentChat && currentChat.id === targetChat.id) renderMessages(true);
      playSendSound();

        try {
        const cloudUrl = await uploadToStorage(blob, ext);
        instantMsg.media = cloudUrl;
        URL.revokeObjectURL(localUrl);
        await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify({ ...instantMsg }) });
        if (currentChat && currentChat.id === targetChat.id) renderMessages(true);

        if (targetChat.type === 'ai') {
          const subEl = document.getElementById('cv-sub');
          if (subEl) { subEl.textContent = '🤖 Слушаю голосовое...'; subEl.style.color = '#f472b6'; }
          const history = messages
            .filter(m => m.chat_id === targetChat.id && m.text)
            .slice(-8)
            .map(m => ({ role: m.sender_id === 'bach_ai' ? 'assistant' : 'user', content: m.text }));
          const aiRes = await fetch(SB_URL + '/functions/v1/bach-ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': SB_KEY, 'Authorization': 'Bearer ' + getAuthToken() },
            body: JSON.stringify({ history, audioUrl: cloudUrl })
          });
          const aiData = await aiRes.json();
          if (aiData && aiData.transcript) instantMsg.text = '🎤 ' + aiData.transcript;
          const nowR = new Date();
          const timeR = String(nowR.getHours()).padStart(2, '0') + ':' + String(nowR.getMinutes()).padStart(2, '0');
          const aiMsg = {
            id: 'ai_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
            chat_id: targetChat.id, sender_id: 'bach_ai', sender_name: 'Bach AI 🤖',
            sender_avatar: '', text: (aiData && aiData.reply) || 'Не удалось ответить на голосовое 🦋',
            media: '', media_type: '', file_name: '', time: timeR, edited: false, reactions: {}, created_at: Date.now()
          };
          knownMsgIds.add(aiMsg.id);
          messages.push(aiMsg);
          saveCachedData();
          if (currentChat && currentChat.id === targetChat.id) renderMessages(true);
          playMsgSound();
          sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(aiMsg) }).catch(() => {});
          if (subEl && currentChat && currentChat.id === targetChat.id) { subEl.style.color = ''; subEl.textContent = currentChat.sub; }
        } else if (targetChat.type === 'private' && targetChat.peerId && typeof sendBackgroundPush === 'function') {
          sendBackgroundPush(targetChat.peerId, me.name || 'Bach', '🎤 Голосовое сообщение', false, targetChat.id);
        }
      }

      } catch (err) {
        alert('Не удалось доставить голосовое: ' + err.message);
      }
    };

    mediaRecorder.start(400);
    isRecording = true;
    if (typeof sendTypingStatus === 'function') sendTypingStatus('voice');
    document.getElementById('msg-input').classList.add('hidden');
    document.getElementById('rec-bar').classList.remove('hidden');
    const btn = document.getElementById('main-action-btn');
    btn.classList.add('recording'); btn.textContent = '➤';

    let sec = 0;
    document.getElementById('rec-timer').textContent = '00:00';
    const maxSec = (me && me.is_vip) ? 300 : 120;
    recTimerInt = setInterval(() => {
      sec++;
      if (sec % 2 === 0 && typeof sendTypingStatus === 'function') sendTypingStatus('voice');
      document.getElementById('rec-timer').textContent =
        String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
      if (sec >= maxSec) stopAndSendVoice();
    }, 1000);
  } catch (err) {
    isVoiceBusy = false;
    alert('Нет доступа к микрофону: ' + err.message);
  }
}

function stopAndSendVoice() {
  if (!isRecording) return;
  isRecording = false; clearInterval(recTimerInt);
  document.getElementById('rec-bar').classList.add('hidden');
  document.getElementById('msg-input').classList.remove('hidden');
  const btn = document.getElementById('main-action-btn');
  btn.classList.remove('recording'); updateActionBtn();
  if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop();
  else isVoiceBusy = false;
}

function cancelVoiceRec() { if (!isRecording) return; voiceCanceled = true; stopAndSendVoice(); }
// --- ФАЙЛЫ, ПРОСМОТР ФОТО И СТИКЕРЫ ---
async function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file || !currentChat) return;
  const maxMb = (me && me.is_vip) ? 200 : 45;
  if (file.size > maxMb * 1024 * 1024) { e.target.value = ''; return alert(`Файл слишком большой (максимум ${maxMb} МБ)`); }
  const inp = document.getElementById('msg-input');
  const oldPlaceholder = inp.placeholder;
  inp.placeholder = 'Загрузка файла...'; inp.disabled = true;
  try {
    let fileToUpload = file, ext = (file.name.split('.').pop() || 'bin').toLowerCase(), mType = 'file';
    if (file.type.startsWith('image/')) { mType = 'image'; fileToUpload = await compressImageToBlob(file, 1080); ext = 'jpg'; }
    else if (file.type.startsWith('video/')) mType = 'video';
    else if (file.type.startsWith('audio/')) mType = 'audio';
    const publicUrl = await uploadToStorage(fileToUpload, ext);
    await pushMessage({ text: '', media: publicUrl, media_type: mType, file_name: file.name });
  } catch (err) { alert('Ошибка загрузки файла: ' + err.message); }
  finally { inp.placeholder = oldPlaceholder; inp.disabled = false; e.target.value = ''; }
}

function openLightbox(url) {
  document.getElementById('lightbox-img').src = url;
  document.getElementById('lightbox-dl').href = url;
  document.getElementById('lightbox-modal').classList.remove('hidden');
}
function closeLightbox() {
  document.getElementById('lightbox-modal').classList.add('hidden');
  document.getElementById('lightbox-img').src = '';
}

const EMOJI_LIST = [
  '😀','😂','🤣','😊','😍','🥰','😘','🤩','🥳','😎','🤔','🤗','🤭','🤫','😴','🤤','😭','😢','😡','🤯','😱','🥶','🥵','🤢',
  '❤️','🩷','🧡','💛','💚','💙','💜','🖤','🤍','💔','❣️','💕','💞','💓','💗','💖','💘','💝','🦋','🌸','🌹','🌷','🌺','✨',
  '🔥','⭐','🌟','💫','🎉','🎊','🎁','🎈','🥂','🍾','☕','🍰','🍓','🍒','🍑','🍕','👑','💎','🚀','🌈','☀️','🌙','⚡','❄️',
  '👍','👎','👏','🙌','🤝','🙏','💪','✌️','🤞','🤟','🤘','👌','👋','🫶','👀','💋','💯','✅','❌','🎵','🎶','📞','📹','💬'
];
const NOTO_BASE = 'https://fonts.' + 'gstatic' + '.com/s/e/notoemoji/latest/';
const ANIM_STICKERS = {
  vip: [{ id: 'v1', code: '1f451' }, { id: 'v2', code: '1f48e' }, { id: 'v3', code: '1f680' }, { id: 'v4', code: '1f31f' }, { id: 'v5', code: '1f929' }, { id: 'v6', code: '1f381' }, { id: 'v7', code: '1f3c6' }, { id: 'v8', code: '1f984' }],
  bach: [{ id: 'b1', code: '1f98b' }, { id: 'b2', code: '1f602' }, { id: 'b3', code: '1f60e' }, { id: 'b4', code: '1f973' }, { id: 'b5', code: '1f917' }, { id: 'b6', code: '1f97a' }, { id: 'b7', code: '1f92f' }, { id: 'b8', code: '1f631' }],
  love: [{ id: 'l1', code: '2764_fe0f' }, { id: 'l2', code: '1f60d' }, { id: 'l3', code: '1f618' }, { id: 'l4', code: '1f970' }, { id: 'l5', code: '1f496' }, { id: 'l6', code: '1f498' }, { id: 'l7', code: '1f339' }, { id: 'l8', code: '1f48b' }],
  fun: [{ id: 'f1', code: '1f389' }, { id: 'f2', code: '1f382' }, { id: 'f3', code: '1f942' }, { id: 'f4', code: '1f388' }, { id: 'f5', code: '1f525' }, { id: 'f6', code: '1f44f' }, { id: 'f7', code: '1f483' }, { id: 'f8', code: '1f57a' }],
  pets: [{ id: 'p1', code: '1f63b' }, { id: 'p2', code: '1f639' }, { id: 'p3', code: '1f436' }, { id: 'p4', code: '1f430' }, { id: 'p5', code: '1f98a' }, { id: 'p6', code: '1f43c' }, { id: 'p7', code: '1f438' }, { id: 'p8', code: '1f419' }],
  magic: [{ id: 'm1', code: '2728' }, { id: 'm2', code: '1f308' }, { id: 'm3', code: '26a1' }, { id: 'm4', code: '1f319' }, { id: 'm5', code: '1f47b' }, { id: 'm6', code: '1f47d' }, { id: 'm7', code: '1f916' }, { id: 'm8', code: '1f340' }]
};

function getAnimStickerUrl(id) {
  for (const pack of Object.values(ANIM_STICKERS)) {
    const found = pack.find(s => s.id === id);
    if (found) return NOTO_BASE + found.code + '/512.webp';
  }
  return NOTO_BASE + '1f98b/512.webp';
}

function toggleStickers() {
  const drawer = document.getElementById('sticker-drawer');
  drawer.classList.toggle('hidden');
  if (!drawer.classList.contains('hidden')) {
    selectStickerPack('bach', document.querySelectorAll('.sticker-tab')[3]);
  }
}

function insertEmoji(em) {
  const inp = document.getElementById('msg-input');
  inp.value += em;
  updateActionBtn();
  inp.focus();
}

let myCustomStickers = JSON.parse(localStorage.getItem('bach_my_stickers') || '[]');

async function createStickerFromPhoto(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const blob = await compressImageToBlob(file, 360);
    const url = await uploadToStorage(blob, 'jpg');
    myCustomStickers.unshift(url);
    localStorage.setItem('bach_my_stickers', JSON.stringify(myCustomStickers));
    selectStickerPack('my', document.querySelectorAll('.sticker-tab')[1]);
  } catch (err) {
    alert('Не удалось создать стикер: ' + err.message);
  } finally {
    e.target.value = '';
  }
}

async function sendCustomSticker(url) {
  if (!currentChat) return;
  document.getElementById('sticker-drawer').classList.add('hidden');
  await pushMessage({ text: '', media: url, media_type: 'sticker' });
}

function selectStickerPack(packKey, btnEl) {
  if (packKey === 'vip' && !(me && me.is_vip)) {
    return alert('👑 Набор VIP доступен только владельцам статуса Bach VIP!');
  }
  document.querySelectorAll('.sticker-tab').forEach(t => t.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');
  const grid = document.getElementById('sticker-grid');
  if (packKey === 'emoji') {
    grid.className = 'emoji-grid';
    grid.innerHTML = EMOJI_LIST.map(em => `<button class="emoji-cell" onclick="insertEmoji('${em}')">${em}</button>`).join('');
  } else if (packKey === 'my') {
    grid.className = 'sticker-grid';
    const addBtn = `<button class="sticker-anim-cell" style="border:2px dashed #ec4899;font-size:11px;font-weight:700;flex-direction:column;gap:2px;" onclick="document.getElementById('custom-sticker-input').click()"><span style="font-size:20px;">➕</span><span>Из фото</span></button>`;
    grid.innerHTML = addBtn + myCustomStickers.map(url => `<button class="custom-sticker-cell" onclick="sendCustomSticker('${url}')"><img src="${url}"></button>`).join('');
  } else {
    grid.className = 'sticker-grid';
    const list = ANIM_STICKERS[packKey] || ANIM_STICKERS.bach;
    grid.innerHTML = list.map(s => `<button class="sticker-anim-cell" onclick="sendSticker('${s.id}')"><img src="${NOTO_BASE}${s.code}/512.webp" loading="lazy"></button>`).join('');
  }
}
