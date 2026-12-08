(function (root) {
  const PEER_PREFIX = 'genshin-quiz-p2p-';
  const PEERJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';

  let _peer = null;
  let _hostConn = null;
  let _guestConns = new Map();
  let _handlers = {};
  let _session = null;
  let _isHost = false;
  let _manager = null;
  let _timerInterval = null;
  let _pendingAcks = new Map();
  let _reqIdCounter = 1;
  let _peerLoadPromise = null;

  let _hostCallbacks = { questionGenerator: null, answerChecker: null };
  let _latestGuestSnap = null;
  let _migrationBackup = null;
  let _isMigrating = false;
  let _kickedByHost = false;

  function buildPeerId(roomCode, epoch = 1) {
    const base = PEER_PREFIX + String(roomCode || '').trim().toLowerCase();
    return epoch <= 1 ? base : `${base}-e${epoch}`;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === 'true' || typeof window.Peer === 'function') {
          resolve();
          return;
        }
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)));
        return;
      }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => {
        script.dataset.loaded = 'true';
        resolve();
      };
      script.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(script);
    });
  }

  async function ensureReady() {
    if (typeof window.Peer !== 'function') {
      if (!_peerLoadPromise) _peerLoadPromise = loadScript(PEERJS_CDN_URL);
      await _peerLoadPromise;
    }
    if (typeof window.Peer !== 'function' || typeof window.QuizRoomManager !== 'function') {
      throw new Error('通信ライブラリの読み込みに失敗しました。再読み込みしてください。');
    }
  }

  function stopHostTimer() {
    if (_timerInterval) {
      clearInterval(_timerInterval);
      _timerInterval = null;
    }
  }

  function startHostTimer() {
    stopHostTimer();
    if (!_manager || !_session) return;

    _timerInterval = setInterval(() => {
      if (!_manager || !_session) {
        stopHostTimer();
        return;
      }
      const room = _manager.getRoom(_session.roomCode);
      if (!room || room.status !== 'playing') {
        stopHostTimer();
        return;
      }

      const prevPhase = room.phase;
      const prevRound = room.roundNumber;
      const tickRes = _manager.tick(room.code);

      if (tickRes.changed) {
        broadcastState();
        if (room.status === 'finished') {
          stopHostTimer();
        } else if (room.phase !== prevPhase || room.roundNumber !== prevRound) {
          broadcastEvent('quiz:phase_changed', {
            phase: room.phase,
            roundNumber: room.roundNumber,
            lastAction: room.lastAction,
          });
        }
      } else if (tickRes.timerChanged) {
        const timerPayload = {
          remainingSeconds: tickRes.remainingSeconds,
          phase: room.phase,
        };
        if (_handlers.onTimer) _handlers.onTimer(timerPayload);
        broadcastEvent('quiz:timer', timerPayload);
      }
    }, 150);
  }

  function broadcastEvent(event, payload) {
    if (!_isHost) return;
    if (event === 'quiz:phase_changed' && _handlers.onPhaseChanged) _handlers.onPhaseChanged(payload);
    if (event === 'quiz:stamp' && _handlers.onStamp) _handlers.onStamp(payload);
    _guestConns.forEach(conn => {
      if (conn && conn.open) {
        try { conn.send({ type: 'event', event, payload }); } catch (e) { /* noop */ }
      }
    });
  }

  function broadcastState() {
    if (!_manager || !_session) return;
    const room = _manager.getRoom(_session.roomCode);
    if (!room) return;

    if (_handlers.onRoomState) {
      _handlers.onRoomState(_manager.buildSnapshot(room, _session.playerKey));
    }

    const nextHost = _manager.pickNextHost(room, _session.playerKey);
    let backupState = null;

    _guestConns.forEach((conn, playerKey) => {
      if (conn && conn.open) {
        try {
          const snap = _manager.buildSnapshot(room, playerKey);
          conn.send({ type: 'event', event: 'room:state', payload: snap });
          if (nextHost && nextHost.key === playerKey) {
            if (!backupState) backupState = _manager.exportRoomState(room.code);
            conn.send({ type: 'event', event: 'quiz:migration_backup', payload: backupState });
          }
        } catch (e) {
          console.warn('Failed to send state to guest:', e);
        }
      }
    });
  }

  function bindHostPeerConnection(conn) {
    conn.on('data', data => handleHostIncoming(conn, data));
    conn.on('close', () => {
      const pKey = conn.__quizPlayerKey;
      if (pKey) {
        _guestConns.delete(pKey);
        if (_manager && _session) {
          _manager.disconnectPlayer({ code: _session.roomCode, playerKey: pKey });
          broadcastState();
        }
      }
    });
    conn.on('error', err => console.warn('Guest conn error:', err));
  }

  function invokeManagerBgmNext(code, playerKey, payload) {
    const args = { code, playerKey, ...(payload || {}) };
    if (typeof _manager.bgmNext === 'function') return _manager.bgmNext(args);
    if (typeof _manager.triggerBgmNext === 'function') return _manager.triggerBgmNext(args);
    if (typeof _manager.advanceBgmNext === 'function') return _manager.advanceBgmNext(args);
    if (typeof _manager.nextBgmQuestion === 'function') return _manager.nextBgmQuestion(args);

    const room = _manager.getRoom ? _manager.getRoom(code) : null;
    if (room) {
      room.resultWaitingHostOrAudio = false;
      if (typeof room.remainingSeconds !== 'number' || room.remainingSeconds > 5) {
        room.remainingSeconds = 5;
      }
      if (typeof _manager.nextRound === 'function') {
        return _manager.nextRound({ code, playerKey });
      }
      if (typeof _manager.advanceRound === 'function') {
        return _manager.advanceRound({ code, playerKey });
      }
    }
    return room;
  }

  function handleHostIncoming(conn, data) {
    if (!data || !data.type) return;
    const { type, reqId, payload } = data;
    const reply = res => {
      if (conn && conn.open) {
        try { conn.send({ type: 'ack', reqId, response: res }); } catch (e) { /* noop */ }
      }
    };

    try {
      if (!_manager || !_session) throw new Error('ルームが存在しません。');
      const code = _session.roomCode;

      if (type === 'room:join') {
        const res = _manager.joinRoom({
          code: payload?.code || code,
          playerName: payload?.playerName,
          playerKey: payload?.playerKey,
        });
        _guestConns.set(res.playerKey, conn);
        conn.__quizPlayerKey = res.playerKey;

        const snap = _manager.buildSnapshot(res.room, res.playerKey);
        reply({ ok: true, roomCode: res.room.code, playerKey: res.playerKey, snapshot: snap });
        broadcastState();
        return;
      }

      const senderKey = conn.__quizPlayerKey || payload?.playerKey;
      if (!senderKey) throw new Error('認証情報がありません。');

      if (type === 'player:rename') {
        _manager.renamePlayer({ code, playerKey: senderKey, name: payload?.name });
        reply({ ok: true });
        broadcastState();
      } else if (type === 'team:rename') {
        _manager.renameTeam({ code, playerKey: senderKey, teamIndex: payload?.teamIndex, name: payload?.name });
        reply({ ok: true });
        broadcastState();
      } else if (type === 'team:move') {
        _manager.moveTeam({ code, playerKey: senderKey, targetTeamIndex: payload?.targetTeamIndex });
        reply({ ok: true });
        broadcastState();
      } else if (type === 'game:buzz') {
        const prevPhase = _manager.getRoom(code)?.phase;
        const room = _manager.submitBuzz({
          code,
          playerKey: senderKey,
          clientBuzzPhaseId: payload?.buzzPhaseId,
        });
        reply({ ok: true });
        broadcastState();
        if (prevPhase === 'buzzing' && room.phase === 'answering_ready') {
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
        }
      } else if (type === 'game:answer_ready') {
        const room = _manager.confirmAnswerReady({ code, playerKey: senderKey });
        reply({ ok: true });
        broadcastState();
        broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
      } else if (type === 'game:submit_answer') {
        const { room, isCorrect } = _manager.submitAnswer({ code, playerKey: senderKey, answerText: payload?.answerText });
        reply({ ok: true, isCorrect });
        broadcastState();
        broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
      } else if (type === 'game:bgm_next') {
        const room = invokeManagerBgmNext(code, senderKey, payload) || _manager.getRoom(code);
        reply({ ok: true });
        broadcastState();
        if (room) {
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
        }
      } else if (type === 'stamp:send') {
        const { entry } = _manager.sendStamp({ code, playerKey: senderKey, stamp: payload?.stamp });
        reply({ ok: true });
        broadcastEvent('quiz:stamp', entry);
      } else if (type === 'room:leave') {
        _guestConns.delete(senderKey);
        _manager.leaveRoom({ code, playerKey: senderKey });
        reply({ ok: true });
        broadcastState();
      } else {
        throw new Error('未対応の操作です。');
      }
    } catch (err) {
      reply({ ok: false, error: err.message });
    }
  }

  function handleGuestIncoming(data) {
    if (!data || !data.type) return;
    if (data.type === 'ack') {
      const ack = _pendingAcks.get(data.reqId);
      if (ack) {
        _pendingAcks.delete(data.reqId);
        if (data.response && data.response.ok === false) {
          ack.reject(new Error(data.response.error || '通信エラー'));
        } else {
          ack.resolve(data.response);
        }
      }
      return;
    }
    if (data.type === 'event') {
      const { event, payload } = data;
      if (event === 'room:state') {
        _latestGuestSnap = payload;
        if (_session && payload?.epoch) _session.epoch = payload.epoch;
        if (_handlers.onRoomState) _handlers.onRoomState(payload);
      } else if (event === 'room:kicked') {
        _kickedByHost = true;
        const code = _session?.roomCode;
        disconnect();
        if (_handlers.onKicked) _handlers.onKicked({ ...(payload || {}), roomCode: code });
      } else if (event === 'quiz:migration_backup') {
        _migrationBackup = payload;
      } else if (event === 'quiz:host_migrate') {
        handlePlannedHostMigration(payload);
      } else if (event === 'quiz:timer' && _handlers.onTimer) {
        _handlers.onTimer(payload);
      } else if (event === 'quiz:phase_changed' && _handlers.onPhaseChanged) {
        _handlers.onPhaseChanged(payload);
      } else if (event === 'quiz:stamp' && _handlers.onStamp) {
        _handlers.onStamp(payload);
      }
    }
  }

  async function becomeMigratedHost(migrationState, newEpoch) {
    _isMigrating = true;
    const savedSession = { ..._session };
    stopHostTimer();

    if (_hostConn) { try { _hostConn.close(); } catch (e) { /* noop */ } _hostConn = null; }
    if (_peer) { try { _peer.destroy(); } catch (e) { /* noop */ } _peer = null; }

    _isHost = true;
    _guestConns.clear();
    _manager = new window.QuizRoomManager({
      questionGenerator: _hostCallbacks.questionGenerator,
      answerChecker: _hostCallbacks.answerChecker,
    });

    const room = _manager.importRoomState(migrationState, savedSession.playerKey, newEpoch);
    const targetPeerId = buildPeerId(room.code, newEpoch);

    return new Promise((resolve, reject) => {
      let settled = false;
      _peer = new window.Peer(targetPeerId, {
        debug: 1,
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
          ],
        },
      });

      _peer.on('open', () => {
        if (settled) return;
        settled = true;
        _isMigrating = false;
        _session = { ...savedSession, isHost: true, epoch: newEpoch };
        const snap = _manager.buildSnapshot(room, _session.playerKey);
        if (_handlers.onRoomState) _handlers.onRoomState(snap);
        if (_handlers.onHostMigrated) _handlers.onHostMigrated({ becameHost: true });
        if (room.status === 'playing') startHostTimer();
        resolve(snap);
      });

      _peer.on('connection', bindHostPeerConnection);

      _peer.on('error', err => {
        if (!settled) {
          settled = true;
          _isMigrating = false;
          reject(err);
        } else if (_handlers.onError) {
          _handlers.onError(err);
        }
      });
    });
  }

  async function reconnectAsGuestToEpoch(roomCode, newEpoch, playerName, playerKey) {
    _isMigrating = true;
    const delay = ms => new Promise(r => setTimeout(r, ms));
    await delay(450);

    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const res = await joinRoom({ code: roomCode, playerName, playerKey, epoch: newEpoch });
        _isMigrating = false;
        if (_handlers.onHostMigrated) _handlers.onHostMigrated({ becameHost: false });
        return res;
      } catch (e) {
        await delay(700);
      }
    }
    _isMigrating = false;
    if (_handlers.onDisconnect) _handlers.onDisconnect('migration_failed');
  }

  function handlePlannedHostMigration(payload) {
    if (!_session || !payload) return;
    const { newHostPlayerId, newEpoch, migrationState } = payload;
    const myId = _latestGuestSnap?.self?.id;
    const roomCode = _session.roomCode;
    const playerName = _session.playerName;
    const playerKey = _session.playerKey;

    if (myId && myId === newHostPlayerId && migrationState) {
      becomeMigratedHost(migrationState, newEpoch).catch(() => {
        if (_handlers.onDisconnect) _handlers.onDisconnect('migration_failed');
      });
    } else {
      reconnectAsGuestToEpoch(roomCode, newEpoch, playerName, playerKey);
    }
  }

  function handleUnexpectedHostClose() {
    if (_isMigrating || _kickedByHost || !_session || _isHost) return;
    const snap = _latestGuestSnap;
    const nextEpoch = (snap?.epoch || _session.epoch || 1) + 1;
    const myId = snap?.self?.id;
    const nextAutoId = snap?.nextAutoHostId;

    if (myId && nextAutoId && myId === nextAutoId && _migrationBackup) {
      becomeMigratedHost(_migrationBackup, nextEpoch).catch(() => {
        if (_handlers.onDisconnect) _handlers.onDisconnect('host_closed');
      });
    } else if (nextAutoId) {
      reconnectAsGuestToEpoch(_session.roomCode, nextEpoch, _session.playerName, _session.playerKey);
    } else if (_handlers.onDisconnect) {
      _handlers.onDisconnect('host_closed');
    }
  }

  async function createRoom({ hostName, rules, questionGenerator, answerChecker }) {
    await ensureReady();
    disconnect();

    _kickedByHost = false;
    _isHost = true;
    _hostCallbacks = { questionGenerator, answerChecker };
    _manager = new window.QuizRoomManager({ questionGenerator, answerChecker });
    const created = _manager.createRoom({ hostName, rules });
    const roomCode = created.room.code;
    const peerId = buildPeerId(roomCode, 1);

    return new Promise((resolve, reject) => {
      let settled = false;
      _peer = new window.Peer(peerId, {
        debug: 1,
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
          ],
        },
      });

      _peer.on('open', () => {
        if (settled) return;
        settled = true;
        _session = { roomCode, playerKey: created.playerKey, isHost: true, playerName: hostName, epoch: 1 };
        const snap = _manager.buildSnapshot(created.room, created.playerKey);
        if (_handlers.onRoomState) _handlers.onRoomState(snap);
        resolve({ ok: true, roomCode, playerKey: created.playerKey, snapshot: snap });
      });

      _peer.on('connection', bindHostPeerConnection);

      _peer.on('error', err => {
        if (!settled) {
          settled = true;
          disconnect();
          reject(new Error('ルームの作成に失敗しました: ' + (err.message || err.type)));
        } else if (_handlers.onError) {
          _handlers.onError(err);
        }
      });
    });
  }

  async function joinRoom({ code, playerName, playerKey, epoch = null }) {
    await ensureReady();
    const keepCallbacks = { ..._hostCallbacks };
    const keepBackup = _migrationBackup;
    const keepLatestSnap = _latestGuestSnap;
    const wasMigrating = _isMigrating;

    disconnect(true);
    _kickedByHost = false;
    _hostCallbacks = keepCallbacks;
    _migrationBackup = wasMigrating ? keepBackup : null;
    _latestGuestSnap = wasMigrating ? keepLatestSnap : null;
    _isMigrating = wasMigrating;

    _isHost = false;
    _manager = null;
    const roomCode = String(code || '').trim().toUpperCase();
    const explicitEpoch = epoch ? Number(epoch) : null;
    const epochsToTry = explicitEpoch ? [explicitEpoch] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

    return new Promise((resolve, reject) => {
      let settled = false;
      let tryIdx = 0;
      let activeAttemptTimer = null;
      let activeConn = null;
      let currentAttemptToken = 0;

      _peer = new window.Peer(null, {
        debug: 1,
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
          ],
        },
      });

      const failAndCleanup = msg => {
        if (settled) return;
        settled = true;
        clearTimeout(activeAttemptTimer);
        disconnect(true);
        reject(new Error(msg));
      };

      const advanceFromAttempt = token => {
        if (settled || token !== currentAttemptToken) return;
        currentAttemptToken++;
        clearTimeout(activeAttemptTimer);
        tryNextEpoch();
      };

      const tryNextEpoch = () => {
        if (settled) return;
        if (tryIdx >= epochsToTry.length) {
          failAndCleanup('ルームが見つかりません。コードが違うか、ホストが終了した可能性があります。');
          return;
        }
        const currentEpoch = epochsToTry[tryIdx++];
        const targetPeerId = buildPeerId(roomCode, currentEpoch);
        const myToken = ++currentAttemptToken;

        if (activeConn) {
          try { activeConn.close(); } catch (e) { /* noop */ }
          activeConn = null;
        }
        clearTimeout(activeAttemptTimer);

        const conn = _peer.connect(targetPeerId, { reliable: true });
        activeConn = conn;

        const waitMs = explicitEpoch ? 9000 : 4000;
        activeAttemptTimer = setTimeout(() => {
          advanceFromAttempt(myToken);
        }, waitMs);

        conn.on('open', () => {
          if (settled || myToken !== currentAttemptToken) {
            try { conn.close(); } catch (e) { /* noop */ }
            return;
          }
          clearTimeout(activeAttemptTimer);
          _hostConn = conn;

          const reqId = _reqIdCounter++;
          const joinAckTimer = setTimeout(() => {
            if (!settled) failAndCleanup('ホストからの応答がタイムアウトしました。');
          }, 8000);

          _pendingAcks.set(reqId, {
            resolve: res => {
              clearTimeout(joinAckTimer);
              if (!settled) {
                settled = true;
                _session = {
                  roomCode: res.roomCode,
                  playerKey: res.playerKey,
                  isHost: false,
                  playerName,
                  epoch: res.snapshot?.epoch || currentEpoch,
                };
                _latestGuestSnap = res.snapshot;
                if (_handlers.onRoomState) _handlers.onRoomState(res.snapshot);
                resolve(res);
              }
            },
            reject: err => {
              clearTimeout(joinAckTimer);
              failAndCleanup(err.message || '参加できませんでした。');
            },
          });

          conn.send({
            type: 'room:join',
            reqId,
            payload: { code: roomCode, playerName, playerKey },
          });
        });

        conn.on('data', data => {
          if (conn === _hostConn) handleGuestIncoming(data);
        });

        conn.on('close', () => {
          if (settled && conn === _hostConn) {
            handleUnexpectedHostClose();
          } else {
            advanceFromAttempt(myToken);
          }
        });

        conn.on('error', err => {
          if (!settled) {
            advanceFromAttempt(myToken);
          } else if (conn === _hostConn && _handlers.onError) {
            _handlers.onError(err);
          }
        });
      };

      _peer.on('open', () => {
        tryNextEpoch();
      });

      _peer.on('error', err => {
        if (!settled) {
          if (err && err.type === 'peer-unavailable') {
            advanceFromAttempt(currentAttemptToken);
          } else {
            failAndCleanup('P2P通信エラー: ' + (err.message || err.type));
          }
        } else if (_handlers.onError) {
          _handlers.onError(err);
        }
      });
    });
  }

  async function initiateHostTransfer(targetPlayerId, stayAsGuest = true) {
    if (!_isHost || !_manager || !_session) {
      throw new Error('ホスト権限がありません。');
    }
    const code = _session.roomCode;
    const key = _session.playerKey;
    const myName = _session.playerName;

    const transferRes = _manager.transferHost({ code, playerKey: key, targetPlayerId });
    const migrationState = _manager.exportRoomState(code);

    broadcastEvent('quiz:host_migrate', {
      newHostPlayerId: transferRes.newHostId,
      newEpoch: transferRes.newEpoch,
      migrationState,
      reason: stayAsGuest ? 'manual' : 'host_left',
    });

    await new Promise(r => setTimeout(r, 150));

    if (stayAsGuest) {
      await reconnectAsGuestToEpoch(code, transferRes.newEpoch, myName, key);
    } else {
      disconnect();
    }
    return { ok: true };
  }

  function executeKick(targetPlayerId) {
    const code = _session.roomCode;
    const key = _session.playerKey;
    const res = _manager.kickPlayer({ code, playerKey: key, targetPlayerId });
    const targetConn = _guestConns.get(res.kickedPlayerKey);
    if (targetConn) {
      _guestConns.delete(res.kickedPlayerKey);
      if (targetConn.open) {
        try {
          targetConn.send({
            type: 'event',
            event: 'room:kicked',
            payload: { reason: 'ホストによりルームから退出させられました。' },
          });
        } catch (e) { /* noop */ }
        setTimeout(() => {
          try { targetConn.close(); } catch (e) { /* noop */ }
        }, 80);
      }
    }
    broadcastState();
    return { ok: true, kickedPlayerName: res.kickedPlayerName };
  }

  function sendAction(type, payload = {}) {
    if (_isHost) {
      if (!_manager || !_session) return Promise.reject(new Error('ルームが存在しません。'));
      const code = _session.roomCode;
      const key = _session.playerKey;
      try {
        if (type === 'player:rename') {
          _session.playerName = payload.name || _session.playerName;
          _manager.renamePlayer({ code, playerKey: key, name: payload.name });
        } else if (type === 'team:rename') {
          _manager.renameTeam({ code, playerKey: key, teamIndex: payload.teamIndex, name: payload.name });
        } else if (type === 'team:handicap') {
          _manager.setTeamHandicap({ code, playerKey: key, ...payload });
        } else if (type === 'team:move') {
          _manager.moveTeam({ code, playerKey: key, targetTeamIndex: payload.targetTeamIndex });
        } else if (type === 'rules:update') {
          _manager.updateRules({ code, playerKey: key, rules: payload.rules });
        } else if (type === 'teams:shuffle') {
          _manager.shuffleTeams({ code, playerKey: key });
        } else if (type === 'player:kick') {
          return Promise.resolve(executeKick(payload.targetPlayerId));
        } else if (type === 'host:transfer') {
          return initiateHostTransfer(payload.targetPlayerId, true);
        } else if (type === 'game:start') {
          const room = _manager.startGame({ code, playerKey: key });
          broadcastState();
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          startHostTimer();
          return Promise.resolve({ ok: true });
        } else if (type === 'game:return_lobby') {
          stopHostTimer();
          _manager.returnToLobby({ code, playerKey: key });
        } else if (type === 'game:buzz') {
          const prevPhase = _manager.getRoom(code)?.phase;
          const room = _manager.submitBuzz({
            code,
            playerKey: key,
            clientBuzzPhaseId: payload.buzzPhaseId,
          });
          broadcastState();
          if (prevPhase === 'buzzing' && room.phase === 'answering_ready') {
            broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          }
          return Promise.resolve({ ok: true });
        } else if (type === 'game:answer_ready') {
          const room = _manager.confirmAnswerReady({ code, playerKey: key });
          broadcastState();
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          return Promise.resolve({ ok: true });
        } else if (type === 'game:submit_answer') {
          const { room, isCorrect } = _manager.submitAnswer({ code, playerKey: key, answerText: payload.answerText });
          broadcastState();
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          return Promise.resolve({ ok: true, isCorrect });
        } else if (type === 'game:bgm_next') {
          const room = invokeManagerBgmNext(code, key, payload) || _manager.getRoom(code);
          broadcastState();
          if (room) {
            broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          }
          return Promise.resolve({ ok: true });
        } else if (type === 'stamp:send') {
          const { entry } = _manager.sendStamp({ code, playerKey: key, stamp: payload.stamp });
          broadcastEvent('quiz:stamp', entry);
          return Promise.resolve({ ok: true });
        }
        broadcastState();
        return Promise.resolve({ ok: true });
      } catch (err) {
        return Promise.reject(err);
      }
    }

    if (!_hostConn || !_hostConn.open) {
      return Promise.reject(new Error('ホストとの接続が切断されています。'));
    }

    return new Promise((resolve, reject) => {
      const reqId = _reqIdCounter++;
      const timer = setTimeout(() => {
        _pendingAcks.delete(reqId);
        reject(new Error('通信がタイムアウトしました。'));
      }, 8000);

      _pendingAcks.set(reqId, {
        resolve: res => { clearTimeout(timer); resolve(res); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      _hostConn.send({ type, reqId, payload });
    });
  }

  function disconnect(preserveBackup = false) {
    stopHostTimer();
    _pendingAcks.forEach(a => a.reject(new Error('切断されました。')));
    _pendingAcks.clear();

    _guestConns.forEach(conn => {
      try { conn.close(); } catch (e) { /* noop */ }
    });
    _guestConns.clear();

    if (_hostConn) {
      try { _hostConn.close(); } catch (e) { /* noop */ }
      _hostConn = null;
    }
    if (_peer) {
      try { _peer.destroy(); } catch (e) { /* noop */ }
      _peer = null;
    }
    _session = null;
    _isHost = false;
    _manager = null;
    if (!preserveBackup) {
      _latestGuestSnap = null;
      _migrationBackup = null;
      _isMigrating = false;
    }
  }

  async function leaveRoom() {
    if (_session && _isHost && _manager) {
      const room = _manager.getRoom(_session.roomCode);
      const next = room ? _manager.pickNextHost(room, _session.playerKey) : null;
      if (next) {
        try {
          await initiateHostTransfer(next.id, false);
          return;
        } catch (e) { /* noop */ }
      }
      disconnect();
      return;
    }
    if (_session && !_isHost && _hostConn && _hostConn.open) {
      try { _hostConn.send({ type: 'room:leave', reqId: _reqIdCounter++, payload: { playerKey: _session.playerKey } }); } catch (e) { /* noop */ }
    }
    disconnect();
  }

  root.QuizMultiplayer = {
    init(handlers = {}) { _handlers = handlers; },
    setQuestionCallbacks(questionGenerator, answerChecker) {
      _hostCallbacks = { questionGenerator, answerChecker };
    },
    createRoom,
    joinRoom,
    leaveRoom,
    disconnect,
    getSession: () => (_session ? { ..._session } : null),
    renamePlayer: name => sendAction('player:rename', { name }),
    renameTeam: (teamIndex, name) => sendAction('team:rename', { teamIndex, name }),
    setTeamHandicap: (teamIndex, handicapScore, handicapLife, scoreMultiplier) =>
      sendAction('team:handicap', { teamIndex, handicapScore, handicapLife, scoreMultiplier }),
    moveTeam: targetTeamIndex => sendAction('team:move', { targetTeamIndex }),
    updateRules: rules => sendAction('rules:update', { rules }),
    shuffleTeams: () => sendAction('teams:shuffle'),
    kickPlayer: targetPlayerId => sendAction('player:kick', { targetPlayerId }),
    transferHost: targetPlayerId => sendAction('host:transfer', { targetPlayerId }),
    startGame: () => sendAction('game:start'),
    returnToLobby: () => sendAction('game:return_lobby'),
    buzz: buzzPhaseId => sendAction('game:buzz', { buzzPhaseId }),
    confirmAnswerReady: () => sendAction('game:answer_ready'),
    submitAnswer: answerText => sendAction('game:submit_answer', { answerText }),
    bgmNext: payload => sendAction('game:bgm_next', payload || {}),
    sendStamp: stamp => sendAction('stamp:send', { stamp }),
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
