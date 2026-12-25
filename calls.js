// --- МЕЛОДИЯ ВЫЗОВА И УВЕДОМЛЕНИЯ ---
let ringAudioEl = null;
let ringInterval = null;

function createRingWavUrl(isIncoming) {
  const sampleRate = 11025, duration = isIncoming ? 2.4 : 1.4;
  const numSamples = Math.floor(sampleRate * duration);
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);
  const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + numSamples, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  writeStr(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate, true);
  writeStr(32, 1, true); view.setUint16(34, 8, true); writeStr(36, 'data');
  view.setUint32(40, numSamples, true);
  const notes = [523.25, 659.25, 783.99, 1046.50, 783.99, 659.25];
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let wave = 0;
    if (isIncoming && t < 1.8) {
      const idx = Math.min(notes.length - 1, Math.floor(t / 0.3));
      const env = Math.exp(-(t % 0.3) * 6);
      wave = (Math.sin(2 * Math.PI * notes[idx] * t) * 0.65 + Math.sin(2 * Math.PI * (notes[idx] * 0.5) * t) * 0.35) * env;
    } else if (!isIncoming && t < 0.7) {
      wave = (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 480 * t)) * 0.4 * Math.sin(Math.PI * (t / 0.7));
    }
    view.setUint8(44 + i, Math.max(0, Math.min(255, Math.round(wave * 110 + 128))));
  }
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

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
  if (ringAudioEl) { ringAudioEl.pause(); ringAudioEl.src = ''; ringAudioEl = null; }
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


// --- АУДИО И ВИДЕОЗВОНКИ (WEBRTC + МГНОВЕННЫЙ КАНАЛ) ---
let peerConnection = null;
let localStream = null;
let activeCallId = null;
let activeCallChatId = null;
let activeCallPeerId = null;
let activeCallIsVideo = false;
let incomingOfferPayload = null;
let pendingIceCandidates = [];
let earlyIceBuffer = [];
let callTimerInterval = null;
let offerRetryTimer = null;
let isMuted = false;
let isCamOff = false;
let facingMode = 'user';
let callWasConnected = false;
let callLogChatId = null;
let callLogIsVideo = false;
let isOutgoingCall = false;

const RTC_CONFIG = {
  iceCandidatePoolSize: 6,
  iceServers: [
    { urls: 'stun:stun.l.' + 'google.com:19302' },
    { urls: 'stun:stun.relay.' + 'metered.ca:80' },
    { urls: 'turn:global.relay.' + 'metered.ca:80', username: '479c8e2ef60f14c1cfb0ebcd', credential: 'Q1lWM7QnrNhHKusw' },
    { urls: 'turn:global.relay.' + 'metered.ca:80?transport=tcp', username: '479c8e2ef60f14c1cfb0ebcd', credential: 'Q1lWM7QnrNhHKusw' },
    { urls: 'turn:global.relay.' + 'metered.ca:443', username: '479c8e2ef60f14c1cfb0ebcd', credential: 'Q1lWM7QnrNhHKusw' },
    { urls: 'turns:global.relay.' + 'metered.ca:443?transport=tcp', username: '479c8e2ef60f14c1cfb0ebcd', credential: 'Q1lWM7QnrNhHKusw' }
  ]
};

async function sendCallSignal(chatId, targetUserId, signalObj) {
  if (realtimeChannel && realtimeReady && targetUserId) {
    realtimeChannel.send({
      type: 'broadcast',
      event: 'call_signal',
      payload: { chatId, targetUserId, signal: signalObj }
    }).catch(() => {});
  }
  const sigMsg = {
    id: 'sig_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    chat_id: chatId, sender_id: me.id, sender_name: me.name, sender_avatar: me.avatar || '',
    text: JSON.stringify(signalObj), media: '', media_type: 'call_signal', file_name: '',
    time: '', edited: false, reactions: {}, created_at: Date.now()
  };
  knownMsgIds.add(sigMsg.id);
  await sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(sigMsg) }).catch(() => {});
}

async function cleanupCallSignals(chatId) {
  if (!chatId) return;
  try {
    await sbFetch('bach_messages?chat_id=eq.' + encodeURIComponent(chatId) + '&media_type=eq.call_signal', { method: 'DELETE' });
  } catch (e) {}
}

async function startCall(isVideo) {
  if (!currentChat || currentChat.type !== 'private') return;
  initAudio();
  const rv = document.getElementById('remote-video');
  rv.srcObject = null;
  rv.muted = false;
  rv.play().catch(() => {});

  facingMode = 'user';
  pendingIceCandidates = [];
  callWasConnected = false;
  isOutgoingCall = true;
  callLogChatId = currentChat.id;
  callLogIsVideo = isVideo;

  sendBackgroundPush(
    currentChat.peerId,
    isVideo ? '📹 Входящий видеозвонок Bach' : '📞 Входящий звонок Bach',
    (me.name || 'Собеседник') + ' вызывает вас — нажмите, чтобы ответить',
    true,
    currentChat.id
  ).catch(() => {});

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: isVideo ? { facingMode, width: { ideal: 640 }, height: { ideal: 480 } } : false
    });
  } catch (err) {
    return alert('Разрешите доступ к микрофону и камере в настройках.');
  }

  activeCallId = 'call_' + Date.now();
  activeCallChatId = currentChat.id;
  activeCallPeerId = currentChat.peerId;
  activeCallIsVideo = isVideo;
  isMuted = false; isCamOff = false;

  setupCallUI(currentChat.title, currentChat.avatar, currentChat.isImg, isVideo, false);
  document.getElementById('call-status').textContent = isVideo ? 'Видеовызов...' : 'Аудиовызов...';
  startRingSound('outgoing');

  createPeerConnection();
  localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);

  const offerPayload = {
    type: 'offer', callId: activeCallId, isVideo, sdp: offer,
    callerId: me.id, callerName: me.name, callerAvatar: me.avatar || ''
  };
  await sendCallSignal(activeCallChatId, activeCallPeerId, offerPayload);

  clearTimeout(offerRetryTimer);
  offerRetryTimer = setTimeout(() => {
    if (activeCallId === offerPayload.callId && !callWasConnected) {
      sendCallSignal(activeCallChatId, activeCallPeerId, offerPayload).catch(() => {});
    }
  }, 2200);
}

function createPeerConnection() {
  if (peerConnection) { try { peerConnection.close(); } catch (e) {} }
  peerConnection = new RTCPeerConnection(RTC_CONFIG);

  peerConnection.onicecandidate = (e) => {
    if (e.candidate && activeCallChatId) {
      sendCallSignal(activeCallChatId, activeCallPeerId, { type: 'ice', callId: activeCallId, candidate: e.candidate }).catch(() => {});
    }
  };

  peerConnection.ontrack = (e) => {
    const rv = document.getElementById('remote-video');
    if (!rv.srcObject) rv.srcObject = new MediaStream();
    if (!rv.srcObject.getTracks().some(t => t.id === e.track.id)) rv.srcObject.addTrack(e.track);
    rv.muted = false;
    rv.play().catch(() => {});
    if (activeCallIsVideo) document.getElementById('call-top-box').classList.add('video-active');
    stopRingSound();
  };

  const onConnOk = () => {
    if (callWasConnected) return;
    stopRingSound();
    startCallTimer();
    const rv = document.getElementById('remote-video');
    if (rv && rv.srcObject) rv.play().catch(() => {});
    if (activeCallIsVideo) document.getElementById('call-top-box').classList.add('video-active');
  };

  peerConnection.oniceconnectionstatechange = () => {
    if (!peerConnection) return;
    const st = peerConnection.iceConnectionState;
    if (st === 'connected' || st === 'completed') onConnOk();
    else if (st === 'failed') endCall(false);
  };

  peerConnection.onconnectionstatechange = () => {
    if (!peerConnection) return;
    if (peerConnection.connectionState === 'connected') onConnOk();
    else if (['failed', 'closed'].includes(peerConnection.connectionState)) endCall(false);
  };
}

async function handleIncomingSignalData(chatId, data) {
  if (!me || !data) return;
  if (data.type === 'offer') {
    if (activeCallId || isUserBlocked(data.callerId)) return;
    activeCallId = data.callId;
    activeCallChatId = chatId;
    activeCallPeerId = data.callerId;
    activeCallIsVideo = !!data.isVideo;
    incomingOfferPayload = data;
    pendingIceCandidates = earlyIceBuffer.filter(x => x.callId === data.callId).map(x => x.candidate);
    earlyIceBuffer = earlyIceBuffer.filter(x => x.callId !== data.callId);

    setupCallUI(data.callerName || 'Входящий вызов', data.callerAvatar || '🦋', !!data.callerAvatar, activeCallIsVideo, true);
    document.getElementById('call-status').textContent = activeCallIsVideo ? 'Входящий видеозвонок...' : 'Входящий аудиозвонок...';
    startRingSound('incoming');
    showSysNotification('Входящий звонок Bach 📞', (data.callerName || 'Собеседник') + ' вызывает вас', chatId, true);
  } else if (data.type === 'answer' && data.callId === activeCallId && peerConnection) {
    stopRingSound();
    await peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp)).catch(() => {});
    while (pendingIceCandidates.length) {
      try { await peerConnection.addIceCandidate(new RTCIceCandidate(pendingIceCandidates.shift())); } catch (e) {}
    }
    startCallTimer();
  } else if (data.type === 'ice' && data.candidate) {
    if (!activeCallId) { earlyIceBuffer.push({ callId: data.callId, candidate: data.candidate }); return; }
    if (data.callId !== activeCallId) return;
    if (peerConnection && peerConnection.remoteDescription) {
      try { await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (e) {}
    } else {
      pendingIceCandidates.push(data.candidate);
    }
  } else if (data.type === 'hangup' && data.callId === activeCallId) {
    endCall(false);
  }
}

async function acceptIncomingCall() {
  if (!incomingOfferPayload) return;
  initAudio(); stopRingSound(); facingMode = 'user';
  const rv = document.getElementById('remote-video');
  rv.srcObject = null; rv.muted = false; rv.play().catch(() => {});

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: activeCallIsVideo ? { facingMode, width: { ideal: 640 }, height: { ideal: 480 } } : false
    });
  } catch (err) {
    alert('Нет доступа к микрофону или камере');
    return rejectIncomingCall();
  }

  document.getElementById('call-incoming-controls').classList.add('hidden');
  document.getElementById('call-active-controls').classList.remove('hidden');
  document.getElementById('call-status').textContent = 'Соединение...';

  if (activeCallIsVideo) {
    const lv = document.getElementById('local-video');
    lv.srcObject = localStream; lv.classList.remove('hidden'); lv.play().catch(() => {});
  }

  createPeerConnection();
  localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
  await peerConnection.setRemoteDescription(new RTCSessionDescription(incomingOfferPayload.sdp));
  while (pendingIceCandidates.length) {
    try { await peerConnection.addIceCandidate(new RTCIceCandidate(pendingIceCandidates.shift())); } catch (e) {}
  }
  const answer = await peerConnection.createAnswer();
  await peerConnection.setLocalDescription(answer);
  await sendCallSignal(activeCallChatId, activeCallPeerId, { type: 'answer', callId: activeCallId, sdp: answer });
  incomingOfferPayload = null;
}

async function rejectIncomingCall() {
  stopRingSound();
  if (activeCallChatId && activeCallId) {
    await sendCallSignal(activeCallChatId, activeCallPeerId, { type: 'hangup', callId: activeCallId });
  }
  endCall(false);
}

function setupCallUI(name, avatar, isImg, isVideo, isIncoming) {
  document.getElementById('call-top-box').classList.remove('video-active');
  document.getElementById('call-peer-name').textContent = name;
  document.getElementById('call-avatar').innerHTML = isImg ? `<img src="${avatar}">` : esc(avatar);
  document.getElementById('btn-cam').classList.toggle('hidden', !isVideo);
  document.getElementById('btn-flip').classList.toggle('hidden', !isVideo);
  document.getElementById('btn-screen').classList.toggle('hidden', !isVideo);
  document.getElementById('btn-mute').classList.remove('off');
  document.getElementById('btn-cam').classList.remove('off');
  const lv = document.getElementById('local-video');
  if (isVideo && localStream) { lv.srcObject = localStream; lv.classList.remove('hidden'); lv.play().catch(() => {}); }
  else lv.classList.add('hidden');
  document.getElementById('call-incoming-controls').classList.toggle('hidden', !isIncoming);
  document.getElementById('call-active-controls').classList.toggle('hidden', isIncoming);
  document.getElementById('call-overlay').classList.remove('hidden');
}

function startCallTimer() {
  if (callTimerInterval) return;
  callWasConnected = true;
  let sec = 0;
  document.getElementById('call-status').textContent = '00:00';
  callTimerInterval = setInterval(() => {
    sec++;
    document.getElementById('call-status').textContent =
      String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }, 1000);
}

function toggleMute() {
  if (!localStream) return;
  isMuted = !isMuted;
  localStream.getAudioTracks().forEach(t => t.enabled = !isMuted);
  document.getElementById('btn-mute').classList.toggle('off', isMuted);
}

function toggleCam() {
  if (!localStream) return;
  isCamOff = !isCamOff;
  localStream.getVideoTracks().forEach(t => t.enabled = !isCamOff);
  document.getElementById('btn-cam').classList.toggle('off', isCamOff);
}

async function shareScreenInCall() {
  if (!peerConnection || !navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    return alert('Демонстрация экрана не поддерживается этим браузером.');
  }
  try {
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const screenTrack = screenStream.getVideoTracks()[0];
    const sender = peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender) await sender.replaceTrack(screenTrack);
    document.getElementById('local-video').srcObject = screenStream;
    screenTrack.onended = async () => {
      if (localStream) {
        const camTrack = localStream.getVideoTracks()[0];
        if (sender && camTrack) await sender.replaceTrack(camTrack);
        document.getElementById('local-video').srcObject = localStream;
      }
    };
  } catch (e) {}
}

async function flipCamera() {
  if (!localStream || !activeCallIsVideo) return;
  facingMode = facingMode === 'user' ? 'environment' : 'user';
  try {
    const newStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode } });
    const newTrack = newStream.getVideoTracks()[0];
    const oldTrack = localStream.getVideoTracks()[0];
    if (peerConnection) {
      const sender = peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);
    }
    if (oldTrack) { oldTrack.stop(); localStream.removeTrack(oldTrack); }
    localStream.addTrack(newTrack);
    document.getElementById('local-video').srcObject = localStream;
  } catch (e) {}
}

async function endCall(notifyPeer) {
  stopRingSound();
  const savedChatId = callLogChatId || activeCallChatId;
  const wasOut = isOutgoingCall, wasConn = callWasConnected, wasVid = callLogIsVideo || activeCallIsVideo;

  if (notifyPeer && activeCallChatId && activeCallId) {
    sendCallSignal(activeCallChatId, activeCallPeerId, { type: 'hangup', callId: activeCallId }).catch(() => {});
  }
  if (savedChatId) setTimeout(() => cleanupCallSignals(savedChatId), 1500);

  if (wasOut && savedChatId && activeCallId) {
    const now = new Date();
    const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const logText = wasConn ? (wasVid ? '📹 Видеозвонок завершён' : '📞 Аудиозвонок завершён') : (wasVid ? '📵 Пропущенный видеозвонок' : '📵 Пропущенный аудиозвонок');
    const logMsg = {
      id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      chat_id: savedChatId, sender_id: me.id, sender_name: me.name, sender_avatar: me.avatar || '',
      text: logText, media: '', media_type: '', file_name: '', time, edited: false, reactions: {}, created_at: Date.now()
    };
    knownMsgIds.add(logMsg.id);
    messages.push(logMsg);
    if (currentChat && currentChat.id === savedChatId && typeof renderMessages === 'function') renderMessages(true);
    if (typeof renderChatList === 'function') renderChatList();
    sbFetch('bach_messages', { method: 'POST', body: JSON.stringify(logMsg) }).catch(() => {});
  }

  clearInterval(callTimerInterval); callTimerInterval = null;
  clearTimeout(offerRetryTimer); offerRetryTimer = null;
  if (peerConnection) { peerConnection.close(); peerConnection = null; }
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  document.getElementById('remote-video').srcObject = null;
  document.getElementById('local-video').srcObject = null;
  document.getElementById('call-overlay').classList.add('hidden');
  activeCallId = null; activeCallChatId = null; activeCallPeerId = null; incomingOfferPayload = null;
  pendingIceCandidates = []; callWasConnected = false; isOutgoingCall = false; callLogChatId = null;
}


// Быстрая проверка входящих звонков каждые 2 сек
setInterval(async () => {
  if (!me || activeCallId || !navigator.onLine) return;
  try {
    const sigs = await sbFetch(
      'bach_messages?media_type=eq.call_signal&order=created_at.desc&limit=25'
    );
    if (!Array.isArray(sigs)) return;
    sigs.reverse();
    for (const m of sigs) {
      if (!knownMsgIds.has(m.id) && m.sender_id !== me.id && m.chat_id && m.chat_id.includes(me.id) && Math.abs(Date.now() - (m.created_at || 0)) < 60000) {
        knownMsgIds.add(m.id);
        handleIncomingSignalData(m.chat_id, JSON.parse(m.text));
      }
    }
  } catch (e) {}
}, 2000);
