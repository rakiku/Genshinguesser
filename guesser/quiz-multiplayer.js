/* 対抗早押し専用の通信層（PeerJS・ホスト権威型）。ゲッサー側の multiplayer.js とは別物。 */
(function (root) {
  'use strict';
  const PREFIX = 'gg-quizvs-';           // ゲッサー対戦とPeer IDが衝突しない接頭辞
  let handlers = {}, callbacks = {};
  let peer = null, manager = null, hostConn = null, timer = null;
  let code = null, key = null, isHost = false, reqId = 0;
  const conns = new Map();               // playerKey -> DataConnection（ホストのみ）
  const pending = new Map();
  let offset = 0, readyRound = 0, syncTimers = [];

  const actions = {
    buzz: (a) => manager.submitBuzz({ code, playerKey: a.key, clientBuzzPhaseId: a.args[0] }),
    confirmAnswerReady: (a) => manager.confirmAnswerReady({ code, playerKey: a.key }),
    submitAnswer: (a) => manager.submitAnswer({ code, playerKey: a.key, answerText: a.args[0] }),
    updateRules: (a) => manager.updateRules({ code, playerKey: a.key, rules: a.args[0] }),
    startGame: (a) => manager.startGame({ code, playerKey: a.key }),
    returnToLobby: (a) => manager.returnToLobby({ code, playerKey: a.key }),
    shuffleTeams: (a) => manager.shuffleTeams({ code, playerKey: a.key }),
    moveTeam: (a) => manager.moveTeam({ code, playerKey: a.key, targetTeamIndex: a.args[0] }),
    renamePlayer: (a) => manager.renamePlayer({ code, playerKey: a.key, name: a.args[0] }),
    renameTeam: (a) => manager.renameTeam({ code, playerKey: a.key, teamIndex: a.args[0], name: a.args[1] }),
    setTeamHandicap: (a) => manager.setTeamHandicap({ code, playerKey: a.key, teamIndex: a.args[0],
      handicapScore: a.args[1], handicapLife: a.args[2], scoreMultiplier: a.args[3] }),
    transferHost: (a) => manager.transferHost({ code, playerKey: a.key, targetPlayerId: a.args[0] }),
    bgmNext: (a) => manager.startResultCountdown({ code, playerKey: a.key }),
    sendStamp: (a) => manager.sendStamp({ code, playerKey: a.key, stamp: a.args[0] }),
    mediaReady: (a) => manager.markMediaReady({ code, playerKey: a.key }),
    kickPlayer: (a) => {
      const res = manager.kickPlayer({ code, playerKey: a.key, targetPlayerId: a.args[0] });
      const c = conns.get(res.kickedPlayerKey);
      conns.delete(res.kickedPlayerKey);
      if (c) { c.send({ type: 'kicked' }); setTimeout(() => c.close(), 300); }
    },
  };

  function deliver(snapshot, now) {
    offset = Date.now() - now;           // ホストとの時計のずれを補正
    if (snapshot.bgmPlayStartAt) snapshot.bgmPlayStartAt += offset;
    handlers.onRoomState?.(snapshot);
  }

  function broadcast() {
    const room = manager?.getRoom(code);
    if (!room) return;
    const now = Date.now();
    conns.forEach((c, k) => {
      if (c.open) c.send({ type: 'state', now, snapshot: manager.buildSnapshot(room, k) });
    });
    deliver(manager.buildSnapshot(room, key), now);
  }

  function run(name, playerKey, args) {
    if (!actions[name]) throw new Error('不明な操作です。');
    actions[name]({ key: playerKey, args });
    broadcast();
  }

  function send(name, ...args) {
    if (isHost) {
      try { run(name, key, args); return Promise.resolve({ ok: true }); }
      catch (e) { return Promise.reject(e); }
    }
    if (!hostConn?.open) return Promise.reject(new Error('ホストとの接続が切断されています。'));
    return new Promise((resolve, reject) => {
      const id = ++reqId;
      const t = setTimeout(() => { pending.delete(id); reject(new Error('通信がタイムアウトしました。')); }, 8000);
      pending.set(id, { resolve, reject, t });
      hostConn.send({ type: 'action', id, name, args });
    });
  }

  function onGuestData(conn, msg) {
    try {
      if (msg.type === 'join') {
        const res = manager.joinRoom({ code, playerName: msg.playerName, playerKey: msg.playerKey });
        conn.playerKey = res.playerKey;
        conns.set(res.playerKey, conn);
        conn.send({ type: 'ack', id: msg.id, playerKey: res.playerKey });
        broadcast();
      } else if (msg.type === 'action' && conns.get(conn.playerKey) === conn) {
        run(msg.name, conn.playerKey, msg.args || []);
        conn.send({ type: 'ack', id: msg.id });
      }
    } catch (e) {
      conn.send({ type: 'ack', id: msg.id, error: e.message });
    }
  }

  function onGuestClose(conn) {
    if (!manager || conns.get(conn.playerKey) !== conn) return;
    conns.delete(conn.playerKey);
    manager.disconnectPlayer({ code, playerKey: conn.playerKey });
    broadcast();
  }

  function openPeer(id) {
    if (!root.Peer) return Promise.reject(new Error('通信ライブラリを読み込めませんでした。再読み込みしてください。'));
    return new Promise((resolve, reject) => {
      const p = id ? new root.Peer(id) : new root.Peer();
      const t = setTimeout(() => { p.destroy(); reject(new Error('通信サーバーへの接続がタイムアウトしました。')); }, 10000);
      p.on('open', () => { clearTimeout(t); peer = p; resolve(p); });
      p.on('error', e => {
        clearTimeout(t);
        const err = new Error(e.type === 'peer-unavailable'
          ? 'ルームが見つかりません。コードを確認してください。' : '通信エラー: ' + e.type);
        if (peer === p) {
          pending.forEach(x => { clearTimeout(x.t); x.reject(err); });
          pending.clear();
          handlers.onError?.(err);
        }
        reject(err);
      });
    });
  }

  async function createRoom({ hostName }) {
    disconnect();
    manager = new root.QuizRoomManager({
      questionGenerator: callbacks.generator, answerChecker: callbacks.checker,
    });
    const res = manager.createRoom({ hostName, rules: {} });
    code = res.room.code; key = res.playerKey; isHost = true;
    const p = await openPeer(PREFIX + code.toLowerCase());
    p.on('connection', conn => {
      conn.on('data', msg => onGuestData(conn, msg));
      conn.on('close', () => onGuestClose(conn));
    });
    timer = setInterval(() => {
      const r = manager.tick(code);
      if (r.changed) return broadcast();
      if (r.timerChanged) {
        const now = Date.now();
        conns.forEach(c => c.open && c.send({ type: 'timer', remainingSeconds: r.remainingSeconds }));
        handlers.onTimer?.({ remainingSeconds: r.remainingSeconds, now });
      }
    }, 200);
    broadcast();
    return { roomCode: code, playerKey: key };
  }

  async function joinRoom({ code: roomCode, playerName, playerKey }) {
    disconnect();
    const p = await openPeer();
    code = roomCode;
    return new Promise((resolve, reject) => {
      const c = p.connect(PREFIX + roomCode.toLowerCase(), { reliable: true });
      const t = setTimeout(() => reject(new Error('ルームに接続できませんでした。')), 10000);
      const fail = e => { clearTimeout(t); reject(e); };
      p.on('error', () => fail(new Error('ルームが見つかりません。コードを確認してください。')));
      c.on('open', () => { hostConn = c; c.send({ type: 'join', id: 0, playerName, playerKey }); });
      c.on('data', msg => {
        if (msg.type === 'state') deliver(msg.snapshot, msg.now);
        else if (msg.type === 'timer') handlers.onTimer?.(msg);
        else if (msg.type === 'kicked') { disconnect(); handlers.onKicked?.({ roomCode }); }
        else if (msg.type === 'ack' && msg.id === 0) {
          if (msg.error) return fail(new Error(msg.error));
          clearTimeout(t); key = msg.playerKey; resolve({ roomCode, playerKey: key });
        } else if (msg.type === 'ack') {
          const x = pending.get(msg.id);
          if (!x) return;
          pending.delete(msg.id); clearTimeout(x.t);
          msg.error ? x.reject(new Error(msg.error)) : x.resolve({ ok: true });
        }
      });
      c.on('close', () => { if (hostConn === c) { disconnect(); handlers.onDisconnect?.(); } });
    });
  }

  function clearBgmSyncTimers() { syncTimers.forEach(clearTimeout); syncTimers = []; }

  function syncAudioToPlayStartAt(audio, startAt, onStart) {
    clearBgmSyncTimers();
    syncTimers.push(setTimeout(() => {
      audio.play().then(() => onStart?.()).catch(() => {});
    }, Math.max(0, startAt - Date.now())));
  }

  // 画像・音声の先読みが終わったら（最大6秒）準備完了をホストへ通知
  function prepareRoundAssets(round, media) {
    if (round === readyRound) return;
    readyRound = round;
    const load = (el, url, ev) => new Promise(done => {
      el.addEventListener(ev, done, { once: true });
      el.addEventListener('error', done, { once: true });
      el.src = url;
    });
    const jobs = [];
    if (media?.imageUrl) jobs.push(load(new Image(), media.imageUrl, 'load'));
    if (media?.audioUrl) jobs.push(load(new Audio(), media.audioUrl, 'canplaythrough'));
    Promise.race([Promise.all(jobs), new Promise(r => setTimeout(r, 6000))])
      .then(() => send('mediaReady')).catch(() => {});
  }

  function disconnect() {
    clearInterval(timer); clearBgmSyncTimers();
    pending.forEach(x => clearTimeout(x.t)); pending.clear();
    const p = peer;
    peer = null; hostConn = null; manager = null; isHost = false; key = null; readyRound = 0;
    conns.clear();
    p?.destroy();
  }

  const api = {
    init: h => { handlers = h || {}; },
    setQuestionCallbacks: (generator, checker) => { callbacks = { generator, checker }; },
    createRoom, joinRoom, prepareRoundAssets, syncAudioToPlayStartAt, clearBgmSyncTimers,
    leaveRoom: () => { disconnect(); return Promise.resolve({ ok: true }); },
  };
  Object.keys(actions).forEach(n => { api[n] = (...args) => send(n, ...args); });
  root.QuizMultiplayer = api;
})(window);
