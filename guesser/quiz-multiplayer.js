'use strict';

/**
 * 対抗早押しクイズ用 WebRTC (P2P) 1対N 通信モジュール（PeerJS）
 * ゲッサー本体(genshin-p2p-)とは別プレフィックス(genshin-quiz-p2p-)で動作します。
 */

(function (root) {
  const PEER_PREFIX = 'genshin-quiz-p2p-';
  const PEERJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';

  let _peer = null;
  let _hostConn = null;        // ゲスト用: ホストへの接続
  let _guestConns = new Map(); // ホスト用: playerKey -> DataConnection
  let _handlers = {};
  let _session = null;         // { roomCode, playerKey, isHost }
  let _isHost = false;
  let _manager = null;
  let _timerInterval = null;
  let _pendingAcks = new Map();
  let _reqIdCounter = 1;
  let _peerLoadPromise = null;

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
    if (_isHost) {
      if (event === 'quiz:phase_changed' && _handlers.onPhaseChanged) _handlers.onPhaseChanged(payload);
      if (event === 'quiz:stamp' && _handlers.onStamp) _handlers.onStamp(payload);
      _guestConns.forEach(conn => {
        if (conn && conn.open) {
          try { conn.send({ type: 'event', event, payload }); } catch (e) { /* noop */ }
        }
      });
    }
  }

  function broadcastState() {
    if (!_manager || !_session) return;
    const room = _manager.getRoom(_session.roomCode);
    if (!room) return;

    // ホスト自身に個別スナップショットを配信
    if (_handlers.onRoomState) {
      _handlers.onRoomState(_manager.buildSnapshot(room, _session.playerKey));
    }

    // 接続中の各ゲストへ、それぞれ専用の個別スナップショットを配信
    _guestConns.forEach((conn, playerKey) => {
      if (conn && conn.open) {
        try {
          const snap = _manager.buildSnapshot(room, playerKey);
          conn.send({ type: 'event', event: 'room:state', payload: snap });
        } catch (e) {
          console.warn('Failed to send state to guest:', e);
        }
      }
    });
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
        const room = _manager.submitBuzz({ code, playerKey: senderKey });
        reply({ ok: true });
        broadcastState();
        broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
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
      } else if (type === 'stamp:send') {
        const { entry } = _manager.sendStamp({ code, playerKey: senderKey, stamp: payload?.stamp });
        reply({ ok: true });
        broadcastState();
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
      if (event === 'room:state' && _handlers.onRoomState) _handlers.onRoomState(payload);
      else if (event === 'quiz:timer' && _handlers.onTimer) _handlers.onTimer(payload);
      else if (event === 'quiz:phase_changed' && _handlers.onPhaseChanged) _handlers.onPhaseChanged(payload);
      else if (event === 'quiz:stamp' && _handlers.onStamp) _handlers.onStamp(payload);
    }
  }

  async function createRoom({ hostName, rules, questionGenerator, answerChecker }) {
    await ensureReady();
    disconnect();

    _isHost = true;
    _manager = new window.QuizRoomManager({ questionGenerator, answerChecker });
    const created = _manager.createRoom({ hostName, rules });
    const roomCode = created.room.code;
    const peerId = PEER_PREFIX + roomCode.toLowerCase();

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
        _session = { roomCode, playerKey: created.playerKey, isHost: true };
        const snap = _manager.buildSnapshot(created.room, created.playerKey);
        if (_handlers.onRoomState) _handlers.onRoomState(snap);
        resolve({ ok: true, roomCode, playerKey: created.playerKey, snapshot: snap });
      });

      _peer.on('connection', conn => {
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
      });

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

  async function joinRoom({ code, playerName, playerKey }) {
    await ensureReady();
    disconnect();

    _isHost = false;
    _manager = null;
    const roomCode = String(code || '').trim().toUpperCase();
    const targetPeerId = PEER_PREFIX + roomCode.toLowerCase();

    return new Promise((resolve, reject) => {
      let settled = false;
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

      _peer.on('open', () => {
        const conn = _peer.connect(targetPeerId, { reliable: true });
        _hostConn = conn;

        const timeoutId = setTimeout(() => {
          if (!settled) {
            settled = true;
            disconnect();
            reject(new Error('ルームが見つかりません。コードとホストの接続状態を確認してください。'));
          }
        }, 10000);

        conn.on('open', () => {
          const reqId = _reqIdCounter++;
          _pendingAcks.set(reqId, {
            resolve: res => {
              clearTimeout(timeoutId);
              if (!settled) {
                settled = true;
                _session = { roomCode: res.roomCode, playerKey: res.playerKey, isHost: false };
                if (_handlers.onRoomState) _handlers.onRoomState(res.snapshot);
                resolve(res);
              }
            },
            reject: err => {
              clearTimeout(timeoutId);
              if (!settled) {
                settled = true;
                disconnect();
                reject(err);
              }
            },
          });
          conn.send({
            type: 'room:join',
            reqId,
            payload: { code: roomCode, playerName, playerKey },
          });
        });

        conn.on('data', data => handleGuestIncoming(data));
        conn.on('close', () => {
          if (settled && _handlers.onDisconnect) _handlers.onDisconnect('host_closed');
        });
        conn.on('error', err => {
          if (!settled) {
            settled = true;
            clearTimeout(timeoutId);
            disconnect();
            reject(new Error('ホストへの接続に失敗しました: ' + (err.message || err.type)));
          } else if (_handlers.onError) {
            _handlers.onError(err);
          }
        });
      });

      _peer.on('error', err => {
        if (!settled) {
          settled = true;
          disconnect();
          reject(new Error('P2P通信エラー: ' + (err.message || err.type)));
        } else if (_handlers.onError) {
          _handlers.onError(err);
        }
      });
    });
  }

  function sendAction(type, payload = {}) {
    if (_isHost) {
      if (!_manager || !_session) return Promise.reject(new Error('ルームが存在しません。'));
      const code = _session.roomCode;
      const key = _session.playerKey;
      try {
        if (type === 'player:rename') _manager.renamePlayer({ code, playerKey: key, name: payload.name });
        else if (type === 'team:rename') _manager.renameTeam({ code, playerKey: key, teamIndex: payload.teamIndex, name: payload.name });
        else if (type === 'team:move') _manager.moveTeam({ code, playerKey: key, targetTeamIndex: payload.targetTeamIndex });
        else if (type === 'rules:update') _manager.updateRules({ code, playerKey: key, rules: payload.rules });
        else if (type === 'teams:shuffle') _manager.shuffleTeams({ code, playerKey: key });
        else if (type === 'game:start') {
          const room = _manager.startGame({ code, playerKey: key });
          broadcastState();
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          startHostTimer();
          return Promise.resolve({ ok: true });
        } else if (type === 'game:return_lobby') {
          stopHostTimer();
          _manager.returnToLobby({ code, playerKey: key });
        } else if (type === 'game:advance_result') {
          const room = _manager.advanceAfterResult({ code, playerKey: key });
          broadcastState();
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
          if (room.status === 'finished') stopHostTimer();
          return Promise.resolve({ ok: true });
        } else if (type === 'game:buzz') {
          const room = _manager.submitBuzz({ code, playerKey: key });
          broadcastState();
          broadcastEvent('quiz:phase_changed', { phase: room.phase, roundNumber: room.roundNumber, lastAction: room.lastAction });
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
        } else if (type === 'stamp:send') {
          const { entry } = _manager.sendStamp({ code, playerKey: key, stamp: payload.stamp });
          broadcastState();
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

  function disconnect() {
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
  }

  function leaveRoom() {
    if (_session && !_isHost && _hostConn && _hostConn.open) {
      try { _hostConn.send({ type: 'room:leave', reqId: _reqIdCounter++, payload: { playerKey: _session.playerKey } }); } catch (e) { /* noop */ }
    }
    disconnect();
  }

  root.QuizMultiplayer = {
    init(handlers = {}) { _handlers = handlers; },
    createRoom,
    joinRoom,
    leaveRoom,
    disconnect,
    getSession: () => (_session ? { ..._session } : null),
    renamePlayer: name => sendAction('player:rename', { name }),
    renameTeam: (teamIndex, name) => sendAction('team:rename', { teamIndex, name }),
    moveTeam: targetTeamIndex => sendAction('team:move', { targetTeamIndex }),
    updateRules: rules => sendAction('rules:update', { rules }),
    shuffleTeams: () => sendAction('teams:shuffle'),
    startGame: () => sendAction('game:start'),
    returnToLobby: () => sendAction('game:return_lobby'),
    advanceAfterResult: () => sendAction('game:advance_result'),
    buzz: () => sendAction('game:buzz'),
    confirmAnswerReady: () => sendAction('game:answer_ready'),
    submitAnswer: answerText => sendAction('game:submit_answer', { answerText }),
    sendStamp: stamp => sendAction('stamp:send', { stamp }),
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
