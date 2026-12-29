// --- МЕЛОДИЯ ВЫЗОВА И УВЕДОМЛЕНИЯ ---
let ringInterval = null;

function startRingSound(mode) {
  stopRingSound();
  const playBeat = () => {
    if (mode === 'incoming') {
      playTone(523.25, 0.22, 'sine', 0, 0.22);
      playTone(659.25, 0.22, 'sine', 0.22, 0.22);
      playTone(783.99, 0.35, 'sine', 0.44, 0.24);
      if (navigator.vibrate) navigator.vibrate([400, 150, 400]);
    } else {
      playTone(425, 0.85, 'sine', 0, 0.16);
    }
  };
  playBeat();
  ringInterval = setInterval(playBeat, mode === 'incoming' ? 1800 : 2600);
}

function stopRingSound() {
  if (ringInterval) { clearInterval(ringInterval); ringInterval = null; }
  if (navigator.vibrate) navigator.vibrate(0);
}

function updatePushStatusLabel(isOk) {
  const lbl = document.getElementById('push-status-lbl');
  if (!lbl) return;
  lbl.innerHTML = isOk
    ? '<strong style="color:#4ade80;">🟢 Активны</strong>'
    : '<strong style="color:#fbbf24;">🔴 Нажмите, чтобы включить</strong>';
}

function bindOneSignalUser() {
  if (!me || !me.id) return;
  window.OneSignalDeferred = window.OneSignalDeferred || [];
  OneSignalDeferred.push(async function(OneSignal) {
    try {
      if (Notification.permission === 'granted') await OneSignal.User.PushSubscription.optIn();
      await OneSignal.login(String(me.id));
      setTimeout(() => {
        const subId = OneSignal.User.PushSubscription.id;
        updatePushStatusLabel(Notification.permission === 'granted' && !!subId && OneSignal.User.PushSubscription.optedIn !== false);
      }, 1000);
    } catch (e) { updatePushStatusLabel(false); }
  });
}

async function sendBackgroundPush(targetUserId, title, body, isCall = false, chatId = '') {
  if (!targetUserId) return;
  try {
    await fetch(SB_URL + '/functions/v1/send-push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SB_KEY, 'Authorization': 'Bearer ' + getAuthToken() },
      body: JSON.stringify({ targetUserId: String(targetUserId), title, body, isCall, chatId })
    });
  } catch (e) {}
}

async function testSelfPush() {
  if (!me || !me.id) return;
  if ('Notification' in window && Notification.permission !== 'granted') await requestSysNotifications();
  alert('⏳ Тестовое уведомление отправлено! Заблокируйте экран телефона прямо сейчас — через 2–3 секунды придёт сигнал со звуком.');
  setTimeout(() => {
    sendBackgroundPush(me.id, '🔔 Проверка связи Bach', 'Уведомления и звонки работают отлично! 🦋', true, '');
  }, 2500);
}

async function requestSysNotifications() {
  if (!('Notification' in window)) return alert('Ваш браузер не поддерживает уведомления.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    updatePushStatusLabel(false);
    return alert('Вы запретили уведомления! Разрешите уведомления для Bach в настройках телефона/браузера.');
  }
  window.OneSignalDeferred = window.OneSignalDeferred || [];
  OneSignalDeferred.push(async function(OneSignal) {
    try {
      await OneSignal.Notifications.requestPermission();
      await OneSignal.User.PushSubscription.optIn();
      if (me && me.id) await OneSignal.login(String(me.id));
      const subId = OneSignal.User.PushSubscription.id;
      updatePushStatusLabel(!!subId);
      alert(subId ? '✅ Уведомления и звонки включены!' : '⚠️ Разрешение дано, откройте Bach в Chrome или Safari для пушей.');
    } catch (e) { updatePushStatusLabel(false); }
  });
}

function showSysNotification(title, body, chatId = '', isUrgent = false) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = {
    body, icon: 'icon-192.png', badge: 'icon-192.png',
    tag: isUrgent ? 'bach_call' : ('bach_msg_' + Date.now()),
    renotify: true, requireInteraction: isUrgent, silent: false,
    vibrate: isUrgent ? [500, 200, 500, 200, 500] : [250, 100, 250]
  };
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.ready.then(reg => reg.showNotification(title, opts).catch(() => {})).catch(() => {});
  } else {
    try { new Notification(title, opts); } catch (e) {}
  }
}
// --- АУДИО И ВИДЕОЗВОНКИ (WEBRTC БЕЗ ЛАГОВ) ---
let pc = null, localStream = null, callChatId = null, callPeerId = null;
let isVideoCall = false, callTimerInt = null, callSeconds = 0;
let pendingOfferData = null, pendingCandidates = [], usingFrontCam = true, isScreenSharing = false;
let callPollTimer = null;
const seenSignalIds = new Set();

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:https://google.com' },
    { urls: 'stun:https://google.com' }
  ],
  iceCandidatePoolSize: 4
};

function startCallSignalPolling() {
  stopCallSignalPolling();
  callPollTimer = setInterval(async () => {
    if (!me || !me.id) return;
    try {
      const since = Date.now() - 45000;
      const rows = await sbFetch(`bach_messages?select=id,chat_id,sender_id,text,created_at&media_type=eq.call_signal&created_at=gt.${since}&order=created_at.asc&limit=15`);
      if (!Array.isArray(rows)) return;
      for (const m of rows) {
        if (seenSignalIds.has(m.id)) continue;
        seenSignalIds.add(m.id);
        if (m.sender_id !== me.id && m.chat_id && m.chat_id.includes(me.id)) {
          try { handleIncomingSignalData(m.chat_id, JSON.parse(m.text)); } catch (e) {}
        }
      }
    } catch (e) {}
  }, 1500);
}

function stopCallSignalPolling() {
  if (callPollTimer) { clearInterval(callPollTimer); callPollTimer = null; }
}

async function sendCallSignal(targetUserId, cid, signalObj) {
  if (!me || !targetUserId) return;
  const sigId = 'sig_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const fullSig = { ...signalObj, sigId, fromId: me.id, fromName: me.name, fromAvatar: me.avatar || '' };

  if (realtimeChannel && realtimeReady) {
    realtimeChannel.send({
      type: 'broadcast', event: 'call_signal',
      payload: { targetUserId, chatId: cid, signal: fullSig }
    }).catch(() => {});
  }

  // В базу данных пишем только ключевые команды (вызов, ответ, сброс), чтобы кандидаты связи не тормозили сеть
  if (signalObj.type !== 'candidate' || !realtimeReady) {
    const now = new Date();
    const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    await sbFetch('bach_messages', {
      method: 'POST',
      body: JSON.stringify({
        id: sigId, chat_id: cid, sender_id: me.id, sender_name: me.name,
        sender_avatar: '', text: JSON.stringify(fullSig), media: '', media_type: 'call_signal',
        file_name: '', time, edited: false, reactions: {}, created_at: Date.now()
      })
    }).catch(() => {});
  }
}
function setupPeerConnection(cid, targetUserId) {
  pc = new RTCPeerConnection(ICE_SERVERS);
  if (localStream) {
    localStream.getTracks().forEach(t => {
      const sender = pc.addTrack(t, localStream);
      if (t.kind === 'video' && sender.getParameters) {
        try {
          const params = sender.getParameters();
          if (!params.encodings) params.encodings = [{}];
          params.encodings[0].maxBitrate = 450000;
          params.encodings[0].maxFramerate = 24;
          sender.setParameters(params).catch(() => {});
        } catch (e) {}
      }
    });
  }

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      sendCallSignal(targetUserId, cid, { type: 'candidate', candidate: e.candidate });
    }
  };

  pc.ontrack = (e) => {
    if (e.streams && e.streams[0]) {
      const remVid = document.getElementById('remote-video');
      const remAud = document.getElementById('remote-audio');
      if (remVid) {
        remVid.srcObject = e.streams[0];
        remVid.play().catch(() => {});
      }
      if (remAud) {
        remAud.srcObject = e.streams[0];
        remAud.play().catch(() => {});
      }
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc && pc.connectionState === 'connected') {
      stopRingSound();
      startCallTimer();
    } else if (pc && ['disconnected', 'failed', 'closed'].includes(pc.connectionState)) {
      endCall(false);
    }
  };
}

async function startCall(videoMode) {
  if (!currentChat || currentChat.type !== 'private') return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return alert('Ваш браузер не поддерживает звонки.');
  }
  initAudio();
  isVideoCall = videoMode;
  callChatId = currentChat.id;
  callPeerId = currentChat.peerId;
  usingFrontCam = true;
  pendingCandidates = [];

  try {
    const constraints = videoMode
      ? { audio: { echoCancellation: true, noiseSuppression: true }, video: { facingMode: 'user', width: { ideal: 480, max: 640 }, height: { ideal: 360, max: 480 }, frameRate: { ideal: 24, max: 24 } } }
      : { audio: { echoCancellation: true, noiseSuppression: true }, video: false };
    localStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    return alert('Разрешите доступ к микрофону и камере: ' + err.message);
  }

  document.getElementById('call-name').textContent = currentChat.title;
  document.getElementById('call-status').textContent = videoMode ? 'Видеовызов...' : 'Аудиовызов...';
  document.getElementById('call-avatar').innerHTML = currentChat.isImg ? `<img src="${currentChat.avatar}">` : esc(currentChat.avatar);
  document.getElementById('local-video').srcObject = videoMode ? localStream : null;
  document.getElementById('local-video').classList.toggle('hidden', !videoMode);
  document.getElementById('remote-video').classList.toggle('hidden', !videoMode);
  document.getElementById('call-avatar').classList.toggle('hidden', videoMode);
  document.getElementById('incoming-actions').classList.add('hidden');
  document.getElementById('active-actions').classList.remove('hidden');
  document.getElementById('call-screen').classList.remove('hidden');

  startRingSound('outgoing');
  startCallSignalPolling();
  setupPeerConnection(callChatId, callPeerId);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await sendCallSignal(callPeerId, callChatId, { type: 'offer', sdp: offer, video: videoMode });
  sendBackgroundPush(callPeerId, (videoMode ? '📹 Видеозвонок от ' : '📞 Звонок от ') + (me.name || 'Bach'), 'Нажмите, чтобы ответить', true, callChatId);
}
async function handleIncomingSignalData(cid, sig) {
  if (!sig || !sig.type) return;
  if (sig.sigId) {
    if (seenSignalIds.has(sig.sigId)) return;
    seenSignalIds.add(sig.sigId);
  }
  if (sig.fromId && isUserBlocked(sig.fromId)) return;

  if (sig.type === 'offer') {
    if (pc || !document.getElementById('call-screen').classList.contains('hidden')) return;
    pendingOfferData = { cid, sig };
    callChatId = cid;
    callPeerId = sig.fromId;
    isVideoCall = Boolean(sig.video);
    pendingCandidates = [];

    document.getElementById('call-name').textContent = sig.fromName || 'Собеседник';
    document.getElementById('call-status').textContent = isVideoCall ? 'Входящий видеозвонок...' : 'Входящий аудиозвонок...';
    document.getElementById('call-avatar').innerHTML = sig.fromAvatar ? `<img src="${sig.fromAvatar}">` : esc((sig.fromName || '🦋')[0]);
    document.getElementById('local-video').classList.add('hidden');
    document.getElementById('remote-video').classList.add('hidden');
    document.getElementById('call-avatar').classList.remove('hidden');
    document.getElementById('active-actions').classList.add('hidden');
    document.getElementById('incoming-actions').classList.remove('hidden');
    document.getElementById('call-screen').classList.remove('hidden');

    startRingSound('incoming');
    startCallSignalPolling();
    showSysNotification((isVideoCall ? '📹 Видеозвонок от ' : '📞 Звонок от ') + (sig.fromName || 'Bach'), 'Откройте Bach, чтобы ответить', cid, true);
  } else if (sig.type === 'answer' && pc) {
    await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
    while (pendingCandidates.length) {
      await pc.addIceCandidate(new RTCIceCandidate(pendingCandidates.shift())).catch(() => {});
    }
  } else if (sig.type === 'candidate') {
    if (pc && pc.remoteDescription) {
      await pc.addIceCandidate(new RTCIceCandidate(sig.candidate)).catch(() => {});
    } else {
      pendingCandidates.push(sig.candidate);
    }
  } else if (sig.type === 'hangup') {
    endCall(false);
  }
}

async function acceptCall() {
  if (!pendingOfferData) return;
  initAudio();
  stopRingSound();
  const { cid, sig } = pendingOfferData;
  pendingOfferData = null;

  try {
    const constraints = isVideoCall
      ? { audio: { echoCancellation: true, noiseSuppression: true }, video: { facingMode: 'user', width: { ideal: 480, max: 640 }, height: { ideal: 360, max: 480 }, frameRate: { ideal: 24, max: 24 } } }
      : { audio: { echoCancellation: true, noiseSuppression: true }, video: false };
    localStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    alert('Нет доступа к микрофону/камере: ' + err.message);
    return endCall(true);
  }

  document.getElementById('local-video').srcObject = isVideoCall ? localStream : null;
  document.getElementById('local-video').classList.toggle('hidden', !isVideoCall);
  document.getElementById('remote-video').classList.toggle('hidden', !isVideoCall);
  document.getElementById('call-avatar').classList.toggle('hidden', isVideoCall);
  document.getElementById('incoming-actions').classList.add('hidden');
  document.getElementById('active-actions').classList.remove('hidden');

  setupPeerConnection(cid, sig.fromId);
  await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
  while (pendingCandidates.length) {
    await pc.addIceCandidate(new RTCIceCandidate(pendingCandidates.shift())).catch(() => {});
  }
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  await sendCallSignal(sig.fromId, cid, { type: 'answer', sdp: answer });
}
function endCall(notifyPeer = true) {
  stopRingSound();
  stopCallSignalPolling();
  if (callTimerInt) { clearInterval(callTimerInt); callTimerInt = null; }
  callSeconds = 0;

  if (notifyPeer && callPeerId && callChatId) {
    sendCallSignal(callPeerId, callChatId, { type: 'hangup' });
  }

  if (pc) {
    try { pc.close(); } catch (e) {}
    pc = null;
  }
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }

  const locVid = document.getElementById('local-video');
  const remVid = document.getElementById('remote-video');
  const remAud = document.getElementById('remote-audio');
  if (locVid) locVid.srcObject = null;
  if (remVid) remVid.srcObject = null;
  if (remAud) remAud.srcObject = null;

  pendingOfferData = null;
  pendingCandidates = [];
  isScreenSharing = false;
  callChatId = null;
  callPeerId = null;

  const muteBtn = document.getElementById('btn-mute');
  const camBtn = document.getElementById('btn-cam');
  if (muteBtn) muteBtn.style.opacity = '1';
  if (camBtn) camBtn.style.opacity = '1';
  document.getElementById('call-screen').classList.add('hidden');
}

function startCallTimer() {
  if (callTimerInt) return;
  callSeconds = 0;
  const stEl = document.getElementById('call-status');
  if (stEl) stEl.textContent = '00:00';
  callTimerInt = setInterval(() => {
    callSeconds++;
    if (stEl) {
      stEl.textContent = String(Math.floor(callSeconds / 60)).padStart(2, '0') + ':' + String(callSeconds % 60).padStart(2, '0');
    }
  }, 1000);
}

function toggleMute() {
  if (!localStream) return;
  const track = localStream.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  const btn = document.getElementById('btn-mute');
  if (btn) btn.style.opacity = track.enabled ? '1' : '0.45';
}

function toggleCam() {
  if (!localStream) return;
  const track = localStream.getVideoTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  const btn = document.getElementById('btn-cam');
  if (btn) btn.style.opacity = track.enabled ? '1' : '0.45';
}

async function switchCamera() {
  if (!localStream || !isVideoCall || !pc) return;
  usingFrontCam = !usingFrontCam;
  try {
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: usingFrontCam ? 'user' : 'environment', width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 24 } }
    });
    const newTrack = newStream.getVideoTracks()[0];
    const oldTrack = localStream.getVideoTracks()[0];
    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender && newTrack) await sender.replaceTrack(newTrack);
    if (oldTrack) { oldTrack.stop(); localStream.removeTrack(oldTrack); }
    if (newTrack) localStream.addTrack(newTrack);
    document.getElementById('local-video').srcObject = localStream;
  } catch (e) {}
}

async function toggleScreenShare() {
  if (!pc || !navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    return alert('Демонстрация экрана не поддерживается на этом устройстве.');
  }
  try {
    if (!isScreenSharing) {
      const scrStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const scrTrack = scrStream.getVideoTracks()[0];
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) await sender.replaceTrack(scrTrack);
      isScreenSharing = true;
      scrTrack.onended = () => { if (isScreenSharing) toggleScreenShare(); };
    } else {
      isScreenSharing = false;
      usingFrontCam = !usingFrontCam;
      await switchCamera();
    }
  } catch (e) {}
}

// Фоновая проверка входящих вызовов (работает только когда нет активного звонка)
setInterval(async () => {
  if (!me || !me.id || pc || !document.getElementById('call-screen').classList.contains('hidden')) return;
  try {
    const since = Date.now() - 25000;
    const rows = await sbFetch(`bach_messages?select=id,chat_id,sender_id,text,created_at&media_type=eq.call_signal&created_at=gt.${since}&order=created_at.desc&limit=5`);
    if (!Array.isArray(rows)) return;
    for (const m of rows) {
      if (seenSignalIds.has(m.id)) continue;
      seenSignalIds.add(m.id);
      if (m.sender_id !== me.id && m.chat_id && m.chat_id.includes(me.id)) {
        try { handleIncomingSignalData(m.chat_id, JSON.parse(m.text)); } catch (e) {}
      }
    }
  } catch (e) {}
}, 3500);
