'use strict';

// ---------------------------------------------------------------------------
// 状態管理
// ---------------------------------------------------------------------------
let quizKind = 'data';      // 'data' | 'variety' | 'bgm'
let quizGenre = 'mix';      // 'mix' | 'character' | 'weapon' | 'silhouette'
let quizDiff = 'easy';      // 'easy' | 'normal' | 'hard'
let quizRule = 'ten';       // 'ten' | 'endless' | 'challenge'

let varietyQuestions = [];
let namecardList = [];      // [{ name, fileName, imageUrl }]
let readingMap = new Map(); // キャラ名/回答 -> [読み仮名...]
let uniqueVarietyAnswerPool = [];
let varietyQueue = [];
let currentQuestion = null;
let questionNumber = 0;
let correctCount = 0;
let challengeLives = 3;
let answeredCurrent = false;
let sessionHistory = [];
let suggestItems = [];
let suggestIndex = -1;

// GitHub同期設定
const GITHUB_OWNER = 'rakiku';
const GITHUB_REPO  = 'Genshinguesser';
const VARIETY_JSON_PATH = 'guesser/variety-quiz.json';
const NAMECARD_REPO_DIR = 'files/Characters_Namecard';
const LS_VARIETY_KEY = 'genshin-guesser-variety-quiz-v1';
const LS_NAMECARD_KEY = 'genshin-guesser-namecard-list-v1';
const NAMECARD_CACHE_MS = 10 * 60 * 1000;
const ADMIN_PASS = 'Liliavanrouge0101';
let adminClicks = 0;
let adminClickTimer = null;

// ---------------------------------------------------------------------------
// 初期化
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  parseQueryParams();
  await Promise.all([
    loadVarietyQuestions(),
    loadNamecardList(),
  ]);
  rebuildVarietyHelpers();
  bindSetupUI();
  bindPlayUI();
  bindResultUI();
  bindAdminUI();
  syncSetupButtons();
});

function parseQueryParams() {
  const p = new URLSearchParams(location.search);
  const k = p.get('kind');
  const g = p.get('genre');
  const d = p.get('diff');
  const r = p.get('rule');
  if (k === 'data' || k === 'variety' || k === 'bgm') quizKind = k;
  if (g === 'character' || g === 'weapon' || g === 'mix') quizGenre = g;
  if (d === 'easy' || d === 'normal' || d === 'hard') quizDiff = d;
  if (r === 'ten' || r === 'endless' || r === 'challenge') quizRule = r;
}

// ---------------------------------------------------------------------------
// バラエティ問題 & 名刺ファイル一覧ロード
// ---------------------------------------------------------------------------
async function loadVarietyQuestions() {
  try {
    const cached = localStorage.getItem(LS_VARIETY_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) varietyQuestions = parsed;
    }
  } catch (e) { /* noop */ }

  try {
    const res = await fetch(`variety-quiz.json?v=${Date.now()}`);
    if (res.ok) {
      const remote = await res.json();
      if (Array.isArray(remote)) {
        varietyQuestions = remote;
        localStorage.setItem(LS_VARIETY_KEY, JSON.stringify(varietyQuestions));
      }
    }
  } catch (e) {
    console.warn('variety-quiz.json の取得に失敗しました:', e);
  }
}

async function loadNamecardList() {
  let cachedItems = [];
  let cacheFresh = false;
  try {
    const raw = localStorage.getItem(LS_NAMECARD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        cachedItems = parsed.items;
        cacheFresh = (Date.now() - Number(parsed.fetchedAt || 0)) < NAMECARD_CACHE_MS;
      }
    }
  } catch (e) { /* noop */ }

  if (cacheFresh) {
    namecardList = cachedItems;
    return;
  }

  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${NAMECARD_REPO_DIR}`;
    const res = await fetch(apiUrl);
    if (res.ok) {
      const files = await res.json();
      if (Array.isArray(files)) {
        const list = [];
        files.forEach(f => {
          if (!f || !f.name) return;
          const m = f.name.match(/^(.+?)名刺\.(png|jpe?g|webp)$/i);
          if (m) {
            list.push({
              name: m[1],
              fileName: f.name,
              imageUrl: `../${NAMECARD_REPO_DIR}/${encodeURIComponent(f.name)}`,
            });
          }
        });
        if (list.length > 0) {
          namecardList = list;
          localStorage.setItem(LS_NAMECARD_KEY, JSON.stringify({
            fetchedAt: Date.now(),
            items: list,
          }));
          return;
        }
      }
    }
  } catch (e) {
    console.warn('名刺画像一覧の取得に失敗しました:', e);
  }

  if (cachedItems.length > 0) {
    namecardList = cachedItems;
  }
}

function katakanaToHiraganaLocal(src) {
  return String(src || '').replace(/[\u30a1-\u30f6]/g, m => String.fromCharCode(m.charCodeAt(0) - 0x60));
}

function rebuildVarietyHelpers() {
  readingMap = new Map();

  // variety-quiz.json 内の既存キャラ名・読み仮名を収集
  for (const v of varietyQuestions) {
    if (!v || !v.answer || v.type === 'namecard_who' || v.type === 'namecard_which') continue;
    const list = readingMap.get(v.answer) || [];
    if (Array.isArray(v.acceptAnswers)) {
      v.acceptAnswers.forEach(a => {
        if (a && !list.includes(a)) list.push(a);
      });
    }
    readingMap.set(v.answer, list);
  }

  // data.js の CHARACTERS からも名前・displayNames を補強
  const chars = (typeof CHARACTERS !== 'undefined' && Array.isArray(CHARACTERS)) ? CHARACTERS : [];
  for (const c of chars) {
    if (!c || !c.name) continue;
    const list = readingMap.get(c.name) || [];
    const hira = katakanaToHiraganaLocal(c.name);
    if (hira !== c.name && !list.includes(hira)) list.push(hira);
    if (Array.isArray(c.displayNames)) {
      c.displayNames.forEach(dn => {
        if (dn && !list.includes(dn)) list.push(dn);
      });
    }
    readingMap.set(c.name, list);
  }

  // サジェスト用の重複なし回答プールを構築
  const map = new Map();
  for (const v of getExpandedVarietyQuestions()) {
    if (!v || !v.answer || v.type === 'namecard_which') continue;
    const ans = v.type === 'namecard_who' ? v._namecardTarget.name : v.answer;
    if (!ans) continue;
    if (!map.has(ans)) {
      map.set(ans, { answer: ans, acceptAnswers: getCharAcceptAnswers(ans) });
    }
  }
  uniqueVarietyAnswerPool = Array.from(map.values());
}

function getCharAcceptAnswers(charName) {
  const set = new Set(readingMap.get(charName) || []);
  const hira = katakanaToHiraganaLocal(charName);
  if (hira && hira !== charName) set.add(hira);
  return Array.from(set);
}

function getExpandedVarietyQuestions() {
  const expanded = [];
  for (const v of varietyQuestions) {
    if (v && (v.type === 'namecard_who' || v.type === 'namecard_which')) {
      if (namecardList.length >= 4) {
        for (const nc of namecardList) {
          expanded.push({
            ...v,
            id: `${v.id || v.type}_${nc.name}`,
            _namecardTarget: nc,
          });
        }
      }
    } else if (v) {
      expanded.push(v);
    }
  }
  return expanded;
}

function buildVarietyQuestionObject(v, kindOverride = null) {
  const targetKind = kindOverride || (quizKind === 'bgm' ? 'bgm' : 'variety');

  // ① 名刺：この画像の名刺は誰の？
  if (v && v.type === 'namecard_who' && v._namecardTarget) {
    const target = v._namecardTarget;
    const dummies = shuffleArray(namecardList.filter(x => x.name !== target.name))
      .slice(0, 3)
      .map(x => x.name);
    const qText = (v.question || 'この画像の名刺は誰の？').replace(/\{name\}/g, target.name);
    const expText = (v.explanation || 'この名刺は「{name}」の名刺です。').replace(/\{name\}/g, target.name);
    return {
      kind: 'variety',
      question: qText,
      answer: target.name,
      forceChoice: false,
      showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
      acceptAnswers: getCharAcceptAnswers(target.name),
      choices: shuffleArray([target.name, ...dummies]),
      choiceDetails: [],
      varietyAnswerPool: uniqueVarietyAnswerPool,
      hintIcons: [],
      media: {
        imageUrl: target.imageUrl,
        audioUrl: '',
        videoUrl: '',
        isSilhouette: false,
      },
      explanation: expText,
    };
  }

  // ② 名刺逆問：〇〇の名刺はどれ？
  if (v && v.type === 'namecard_which' && v._namecardTarget) {
    const target = v._namecardTarget;
    const others = shuffleArray(namecardList.filter(x => x.name !== target.name)).slice(0, 3);
    const picked4 = shuffleArray([target, ...others]);
    const correctIdx = picked4.findIndex(x => x.name === target.name);
    const answerLabel = String(correctIdx + 1);
    const fullWidthMap = { '1': '１', '2': '２', '3': '３', '4': '４' };
    const choiceDetails = picked4.map((item, idx) => ({
      label: String(idx + 1),
      iconUrl: item.imageUrl,
    }));
    const qText = (v.question || '「{name}」の名刺はどれ？').replace(/\{name\}/g, target.name);
    const expText = (v.explanation || '「{name}」の名刺は {answer} 番です。')
      .replace(/\{name\}/g, target.name)
      .replace(/\{answer\}/g, answerLabel);

    return {
      kind: 'variety',
      question: qText,
      answer: answerLabel,
      forceChoice: true,
      showChoicesBeforeBuzz: true,
      acceptAnswers: [answerLabel, fullWidthMap[answerLabel], `${answerLabel}番`].filter(Boolean),
      choices: choiceDetails.map(c => c.label),
      choiceDetails,
      varietyAnswerPool: [],
      hintIcons: [],
      media: null,
      explanation: expText,
    };
  }

  // ③ 通常のバラエティ・BGM問題
  const dummies = (v.dummyChoices || []).filter(Boolean).slice(0, 3);
  const isChoiceText = Boolean(
    v.showChoicesBeforeBuzz ||
    v.forceChoice ||
    dummies.length === 1 ||
    /(^次のうち|次の.*うち|間違っているのは|正しいのは)/.test(v.question)
  );

  return {
    kind: targetKind,
    question: v.question,
    answer: v.answer,
    forceChoice: isChoiceText,
    showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
    acceptAnswers: v.acceptAnswers || [],
    choices: shuffleArray([v.answer, ...dummies]),
    choiceDetails: [],
    varietyAnswerPool: uniqueVarietyAnswerPool,
    hintIcons: [],
    media: (v.imageUrl || v.audioUrl || v.videoUrl) ? {
      imageUrl: v.imageUrl || '',
      audioUrl: v.audioUrl || '',
      videoUrl: v.videoUrl || '',
      isSilhouette: false,
    } : null,
    explanation: v.explanation || `正解は「${v.answer}」です。`,
  };
}

function getGitHubToken() {
  let token = localStorage.getItem('github_pat');
  if (!token) {
    token = prompt('【初回設定】GitHubのアクセストークン（repo権限）を入力してください:');
    if (!token) return null;
    token = token.trim();
    localStorage.setItem('github_pat', token);
  }
  return token;
}

function b64EncodeUnicode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function saveVarietyToGitHub() {
  localStorage.setItem(LS_VARIETY_KEY, JSON.stringify(varietyQuestions));
  rebuildVarietyHelpers();
  const token = getGitHubToken();
  if (!token) {
    alert('トークン未入力のため、このブラウザ内のみに一時保存しました。');
    return;
  }

  try {
    const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${VARIETY_JSON_PATH}`;
    let sha = undefined;
    const getRes = await fetch(url, { headers: { Authorization: `token ${token}` } });
    if (getRes.ok) {
      const data = await getRes.json();
      sha = data.sha;
    }

    const content = b64EncodeUnicode(JSON.stringify(varietyQuestions, null, 2));
    const putRes = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: 'Update variety-quiz.json via Quiz Admin Panel',
        content,
        ...(sha ? { sha } : {}),
      }),
    });

    if (putRes.ok) {
      alert('GitHubへの保存が完了しました！数分後に全ユーザーへ反映されます。');
    } else {
      const err = await putRes.json();
      alert('GitHub保存に失敗しました: ' + (err.message || putRes.status));
      if (putRes.status === 401 || putRes.status === 403) localStorage.removeItem('github_pat');
    }
  } catch (e) {
    alert('通信エラーによりGitHubへ保存できませんでした。');
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf('base64,');
      resolve(idx >= 0 ? res.slice(idx + 7) : res);
    };
    reader.onerror = () => reject(new Error('ファイルの読み込みに失敗しました。'));
    reader.readAsDataURL(file);
  });
}

function sanitizeRepoFolder(raw) {
  let clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  clean = clean.replace(/\.\.+/g, '').replace(/[^a-zA-Z0-9_\-\/]/g, '');
  return clean || 'guesser/media';
}

function sanitizeFileName(raw) {
  const base = String(raw || 'file').trim().replace(/\s+/g, '_');
  return base.replace(/[^a-zA-Z0-9._\-]/g, '') || `media_${Date.now()}`;
}

function toQuizRelativePath(repoPath) {
  if (repoPath.startsWith('guesser/')) return repoPath.slice('guesser/'.length);
  return '../' + repoPath;
}

async function uploadMediaFileToGitHub(fileInputId, targetUrlInputId, subDefault) {
  const fileEl = document.getElementById(fileInputId);
  const urlEl = document.getElementById(targetUrlInputId);
  const statusEl = document.getElementById('vMediaUploadStatus');
  const folderEl = document.getElementById('vMediaFolderInput');

  const file = fileEl?.files?.[0];
  if (!file) {
    alert('アップロードするファイルを選択してください。');
    return;
  }

  if (file.size > 25 * 1024 * 1024) {
    if (!confirm('ファイルサイズが25MBを超えています（GitHubの制限や読み込み遅延の原因になる可能性があります）。続行しますか？')) {
      return;
    }
  }

  const token = getGitHubToken();
  if (!token) return;

  const folder = sanitizeRepoFolder(folderEl?.value || `guesser/media/${subDefault}`);
  const safeName = `${Date.now()}_${sanitizeFileName(file.name)}`;
  const repoPath = `${folder}/${safeName}`;

  if (statusEl) {
    statusEl.textContent = `⏳ "${repoPath}" へアップロード中…`;
    statusEl.classList.remove('hidden');
  }

  try {
    const base64Content = await readFileAsBase64(file);
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${repoPath}`;
    let sha = undefined;
    const getRes = await fetch(apiUrl, { headers: { Authorization: `token ${token}` } });
    if (getRes.ok) {
      const data = await getRes.json();
      sha = data.sha;
    }

    const putRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: `Upload quiz media: ${repoPath}`,
        content: base64Content,
        ...(sha ? { sha } : {}),
      }),
    });

    if (putRes.ok) {
      const relPath = toQuizRelativePath(repoPath);
      if (urlEl) urlEl.value = relPath;
      if (fileEl) fileEl.value = '';
      if (statusEl) {
        statusEl.textContent = `✅ アップロード完了: ${relPath}（※GitHub Pages反映まで1〜2分かかる場合があります）`;
      }
    } else {
      const err = await putRes.json();
      if (statusEl) statusEl.textContent = `❌ 失敗: ${err.message || putRes.status}`;
      if (putRes.status === 401 || putRes.status === 403) localStorage.removeItem('github_pat');
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = `❌ アップロード中にエラーが発生しました: ${e.message}`;
  }
}

// ---------------------------------------------------------------------------
// セットアップUI
// ---------------------------------------------------------------------------
function bindSetupUI() {
  document.querySelectorAll('[data-kind]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizKind = btn.dataset.kind;
      syncSetupButtons();
    });
  });
  document.querySelectorAll('[data-qgenre]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizGenre = btn.dataset.qgenre;
      syncSetupButtons();
    });
  });
  document.querySelectorAll('[data-diff]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizDiff = btn.dataset.diff;
      syncSetupButtons();
    });
  });
  document.querySelectorAll('[data-rule]').forEach(btn => {
    btn.addEventListener('click', () => {
      quizRule = btn.dataset.rule;
      syncSetupButtons();
    });
  });
  document.getElementById('quizStartBtn')?.addEventListener('click', startQuizSession);
}

function syncSetupButtons() {
  document.querySelectorAll('[data-kind]').forEach(b => b.classList.toggle('active', b.dataset.kind === quizKind));
  document.querySelectorAll('[data-qgenre]').forEach(b => b.classList.toggle('active', b.dataset.qgenre === quizGenre));
  document.querySelectorAll('[data-diff]').forEach(b => b.classList.toggle('active', b.dataset.diff === quizDiff));
  document.querySelectorAll('[data-rule]').forEach(b => b.classList.toggle('active', b.dataset.rule === quizRule));
  document.getElementById('quizGenreGroup')?.classList.toggle('hidden', quizKind !== 'data');
}

// ---------------------------------------------------------------------------
// クイズ進行
// ---------------------------------------------------------------------------
function getSoloSourcePool() {
  const expanded = getExpandedVarietyQuestions();
  if (quizKind === 'bgm') {
    return expanded.filter(v => Boolean(v.audioUrl));
  }
  return expanded;
}

function startQuizSession() {
  const pool = getSoloSourcePool();
  if (quizKind === 'variety' && pool.length === 0) {
    alert('バラエティクイズの問題がまだ登録されていません。');
    return;
  }
  if (quizKind === 'bgm' && pool.length === 0) {
    alert('BGMクイズ（音声付き問題）がまだ登録されていません。管理画面（🔐）から音声URL付きの問題を追加してください。');
    return;
  }

  questionNumber = 0;
  correctCount = 0;
  challengeLives = 3;
  sessionHistory = [];
  varietyQueue = shuffleArray([...pool]);

  document.getElementById('quizSetupCard')?.classList.add('hidden');
  document.getElementById('quizResultCard')?.classList.add('hidden');
  document.getElementById('quizPlayCard')?.classList.remove('hidden');

  loadNextQuestion();
}

function shuffleArray(arr) {
  const c = [...arr];
  for (let i = c.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [c[i], c[j]] = [c[j], c[i]];
  }
  return c;
}

function buildNextQuestion() {
  if (quizKind === 'data') {
    return window.GenshinQuizEngine.generateDataQuestion(quizGenre, Math.random, '../files');
  }

  const pool = getSoloSourcePool();
  if (varietyQueue.length === 0) {
    varietyQueue = shuffleArray([...pool]);
  }
  const v = varietyQueue.pop();
  return buildVarietyQuestionObject(v);
}

function loadNextQuestion() {
  answeredCurrent = false;
  questionNumber++;
  currentQuestion = buildNextQuestion();

  if (!currentQuestion) {
    alert('問題の生成に失敗しました。');
    return;
  }

  updateHud();
  renderQuestionCard();
}

function updateHud() {
  const kindLabel = { data: 'データクイズ', variety: 'バラエティ', bgm: 'BGMクイズ' }[quizKind] || 'クイズ';
  const diffLabel = { easy: 'イージー', normal: 'ノーマル', hard: 'ハード' }[quizDiff];
  document.getElementById('hudModeBadge').textContent = `${kindLabel} / ${diffLabel}`;

  const progressText = quizRule === 'ten' ? `第 ${questionNumber} / 10 問` : `第 ${questionNumber} 問`;
  document.getElementById('hudProgress').textContent = progressText;
  document.getElementById('hudScore').textContent = `正解: ${correctCount}`;

  const livesEl = document.getElementById('hudLives');
  if (quizRule === 'challenge') {
    livesEl.classList.remove('hidden');
    livesEl.textContent = '❤️'.repeat(Math.max(0, challengeLives)) + '🖤'.repeat(Math.max(0, 3 - challengeLives));
  } else {
    livesEl.classList.add('hidden');
  }
}

function isNamecardUrl(url) {
  return String(url || '').includes('Characters_Namecard');
}

function renderSoloMedia(media) {
  const box = document.getElementById('quizMediaBox');
  if (!box) return;
  stopSoloMedia();
  box.innerHTML = '';

  if (!media || (!media.imageUrl && !media.audioUrl && !media.videoUrl)) {
    box.classList.add('hidden');
    return;
  }

  if (media.imageUrl) {
    const img = document.createElement('img');
    img.src = media.imageUrl;
    img.alt = '問題画像';
    img.className = `quiz-media-img${isNamecardUrl(media.imageUrl) ? ' is-namecard-img' : ''}`;
    img.id = 'soloMediaImg';
    img.onerror = () => img.remove();
    box.appendChild(img);
  }
  if (media.audioUrl) {
    const badge = document.createElement('span');
    badge.className = 'quiz-bgm-badge';
    badge.textContent = '🎶 BGM再生中';
    const audio = document.createElement('audio');
    audio.src = media.audioUrl;
    audio.controls = true;
    audio.autoplay = true;
    audio.className = 'quiz-media-audio';
    audio.id = 'soloMediaAudio';
    box.append(badge, audio);
    audio.play().catch(() => {});
  }
  if (media.videoUrl) {
    const video = document.createElement('video');
    video.src = media.videoUrl;
    video.controls = true;
    video.playsInline = true;
    video.className = 'quiz-media-video';
    video.id = 'soloMediaVideo';
    box.appendChild(video);
  }
  box.classList.remove('hidden');
}

function stopSoloMedia() {
  const audio = document.getElementById('soloMediaAudio');
  if (audio) { try { audio.pause(); } catch (e) { /* noop */ } }
  const video = document.getElementById('soloMediaVideo');
  if (video) { try { video.pause(); } catch (e) { /* noop */ } }
}

function renderQuestionCard() {
  document.getElementById('quizQuestionText').textContent = currentQuestion.question;
  renderSoloMedia(currentQuestion.media);

  const hasChoiceImages = Boolean(
    currentQuestion.choiceDetails &&
    currentQuestion.choiceDetails.some(c => isNamecardUrl(c.iconUrl))
  );

  // ノーマル/ハード用：選択式問題の選択肢テキスト（または画像）表示
  const textChoicesEl = document.getElementById('quizTextChoices');
  if (textChoicesEl) {
    textChoicesEl.innerHTML = '';
    textChoicesEl.classList.remove('is-namecard-preview-grid');
    if (quizDiff !== 'easy' && currentQuestion.forceChoice && Array.isArray(currentQuestion.choices)) {
      if (hasChoiceImages) {
        textChoicesEl.classList.add('is-namecard-preview-grid');
        currentQuestion.choiceDetails.forEach(c => {
          const div = document.createElement('div');
          div.className = 'quiz-text-choice-item is-namecard-preview-item';
          const num = document.createElement('strong');
          num.textContent = `${c.label}.`;
          const img = document.createElement('img');
          img.src = c.iconUrl;
          img.alt = `選択肢 ${c.label}`;
          img.className = 'quiz-text-choice-img';
          img.onerror = () => img.remove();
          div.append(num, img);
          textChoicesEl.appendChild(div);
        });
      } else {
        currentQuestion.choices.forEach((choice, idx) => {
          const div = document.createElement('div');
          div.className = 'quiz-text-choice-item';
          div.textContent = `${idx + 1}. ${choice}`;
          textChoicesEl.appendChild(div);
        });
      }
      textChoicesEl.classList.remove('hidden');
    } else {
      textChoicesEl.classList.add('hidden');
    }
  }

  // アイコンヒント
  const iconsRow = document.getElementById('quizIconsRow');
  iconsRow.innerHTML = '';
  if (currentQuestion.hintIcons && currentQuestion.hintIcons.length > 0) {
    currentQuestion.hintIcons.forEach(icon => {
      const chip = document.createElement('div');
      chip.className = 'quiz-hint-chip';
      const img = document.createElement('img');
      img.src = icon.url;
      img.alt = icon.label;
      img.onerror = () => chip.remove();
      const span = document.createElement('span');
      span.textContent = icon.label;
      chip.append(img, span);
      iconsRow.appendChild(chip);
    });
    iconsRow.classList.remove('hidden');
  } else {
    iconsRow.classList.add('hidden');
  }

  // フィードバック初期化
  const fb = document.getElementById('quizFeedback');
  fb.classList.add('hidden');
  fb.textContent = '';
  document.getElementById('quizNextBtn').classList.add('hidden');

  const choicesGrid = document.getElementById('quizChoicesGrid');
  const inputWrap = document.getElementById('quizInputWrap');

  if (quizDiff === 'easy') {
    inputWrap.classList.add('hidden');
    choicesGrid.classList.remove('hidden');
    choicesGrid.classList.toggle('is-namecard-grid', hasChoiceImages);
    choicesGrid.innerHTML = '';

    const items = (currentQuestion.choiceDetails && currentQuestion.choiceDetails.length > 0)
      ? currentQuestion.choiceDetails
      : currentQuestion.choices.map(c => ({ label: c, iconUrl: '' }));

    items.forEach(choiceObj => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-choice-btn';
      btn.dataset.value = choiceObj.label;

      const isNc = isNamecardUrl(choiceObj.iconUrl);
      if (choiceObj.iconUrl) {
        btn.classList.add('has-icon');
        if (isNc) btn.classList.add('is-namecard-choice');
        const img = document.createElement('img');
        img.src = choiceObj.iconUrl;
        img.alt = choiceObj.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => {
          img.remove();
          btn.classList.remove('has-icon', 'is-namecard-choice');
        };
        btn.appendChild(img);
      }

      const span = document.createElement('span');
      span.textContent = choiceObj.label;
      btn.appendChild(span);

      btn.addEventListener('click', () => submitAnswer(choiceObj.label, btn));
      choicesGrid.appendChild(btn);
    });
  } else {
    choicesGrid.classList.add('hidden');
    choicesGrid.classList.remove('is-namecard-grid');
    inputWrap.classList.remove('hidden');
    const input = document.getElementById('quizAnswerInput');
    const submitBtn = document.getElementById('quizAnswerSubmit');
    const hint = document.getElementById('quizInputHint');
    input.value = '';
    input.disabled = false;
    submitBtn.disabled = false;
    closeQuizSuggest();

    if (hasChoiceImages) {
      hint.textContent = '💡 正解だと思う名刺の番号（1〜4）を入力してください。';
    } else if (quizDiff === 'normal') {
      hint.textContent = '💡 入力すると候補（サジェスト）が表示されます。';
    } else {
      hint.textContent = currentQuestion.answerType === 'entity'
        ? '🔥 ハード：愛称不可・正式名称のみで解答してください。'
        : '🔥 ハード：サジェストなし（漢字またはひらがな読みで解答）。';
    }
    setTimeout(() => input.focus(), 50);
  }
}

// ---------------------------------------------------------------------------
// プレイ画面イベント（入力・サジェスト・次へ）
// ---------------------------------------------------------------------------
function bindPlayUI() {
  const input = document.getElementById('quizAnswerInput');
  input?.addEventListener('input', () => {
    if (quizDiff !== 'normal' || answeredCurrent) return;
    const q = input.value.trim();
    if (!q) { closeQuizSuggest(); return; }
    const results = window.GenshinQuizEngine.searchQuizSuggestions(currentQuestion, q);
    renderQuizSuggest(results);
  });

  input?.addEventListener('keydown', e => {
    const list = document.getElementById('quizSuggestList');
    const isOpen = list && !list.classList.contains('hidden');
    if (e.key === 'ArrowDown' && isOpen) {
      e.preventDefault();
      suggestIndex = Math.min(suggestIndex + 1, suggestItems.length - 1);
      highlightSuggest();
    } else if (e.key === 'ArrowUp' && isOpen) {
      e.preventDefault();
      suggestIndex = Math.max(suggestIndex - 1, -1);
      highlightSuggest();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (isOpen && suggestIndex >= 0 && suggestItems[suggestIndex]) {
        selectQuizSuggest(suggestItems[suggestIndex].name);
      } else {
        submitAnswer(input.value);
      }
    } else if (e.key === 'Escape') {
      closeQuizSuggest();
    }
  });

  document.getElementById('quizAnswerSubmit')?.addEventListener('click', () => {
    submitAnswer(document.getElementById('quizAnswerInput').value);
  });

  document.addEventListener('click', e => {
    if (!e.target.closest('.quiz-input-wrap')) closeQuizSuggest();
  });

  document.getElementById('quizNextBtn')?.addEventListener('click', () => {
    if (shouldEndSession()) {
      showFinalResult();
    } else {
      loadNextQuestion();
    }
  });

  document.getElementById('quizQuitBtn')?.addEventListener('click', () => {
    stopSoloMedia();
    if (sessionHistory.length > 0 && confirm('現在の結果を終了して結果画面を見ますか？')) {
      showFinalResult();
    } else if (sessionHistory.length === 0 || confirm('設定画面に戻りますか？')) {
      document.getElementById('quizPlayCard').classList.add('hidden');
      document.getElementById('quizSetupCard').classList.remove('hidden');
    }
  });
}

function renderQuizSuggest(items) {
  const list = document.getElementById('quizSuggestList');
  suggestItems = items;
  suggestIndex = -1;
  if (!items || items.length === 0) { closeQuizSuggest(); return; }

  list.innerHTML = '';
  items.forEach(entry => {
    const row = document.createElement('div');
    row.className = 'suggest-item';
    if (entry.iconUrl) {
      const img = document.createElement('img');
      img.src = entry.iconUrl;
      img.className = 'suggest-icon';
      img.onerror = () => img.remove();
      row.appendChild(img);
    }
    const span = document.createElement('span');
    span.textContent = entry.sub ? `${entry.name} (${entry.sub})` : entry.name;
    row.appendChild(span);
    row.addEventListener('mousedown', e => {
      e.preventDefault();
      selectQuizSuggest(entry.name);
    });
    list.appendChild(row);
  });
  list.classList.remove('hidden');
}

function highlightSuggest() {
  const rows = document.querySelectorAll('#quizSuggestList .suggest-item');
  rows.forEach((r, i) => r.classList.toggle('highlighted', i === suggestIndex));
}

function selectQuizSuggest(name) {
  document.getElementById('quizAnswerInput').value = name;
  closeQuizSuggest();
  submitAnswer(name);
}

function closeQuizSuggest() {
  document.getElementById('quizSuggestList')?.classList.add('hidden');
  suggestIndex = -1;
}

function submitAnswer(value, clickedBtn = null) {
  if (answeredCurrent) return;
  let trimmed = String(value || '').trim();
  if (!trimmed) return;

  // 画像4択問題で全角数字や「○番」が入力された場合、ノーマルモードでも通るよう正規化
  if (currentQuestion?.choiceDetails?.some(c => isNamecardUrl(c.iconUrl))) {
    trimmed = trimmed
      .replace(/[１２３４]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
      .replace(/番$/, '');
  }

  answeredCurrent = true;
  closeQuizSuggest();
  stopSoloMedia();

  const isCorrect = window.GenshinQuizEngine.checkQuizAnswer(currentQuestion, trimmed, quizDiff);
  if (isCorrect) {
    correctCount++;
  } else if (quizRule === 'challenge') {
    challengeLives--;
  }

  sessionHistory.push({
    question: currentQuestion.question,
    answer: currentQuestion.answer,
    userAnswer: trimmed,
    isCorrect,
  });

  if (quizDiff === 'easy') {
    document.querySelectorAll('#quizChoicesGrid .quiz-choice-btn').forEach(btn => {
      btn.disabled = true;
      const val = btn.dataset.value || btn.textContent;
      if (val === currentQuestion.answer) btn.classList.add('is-correct');
      else if (btn === clickedBtn && !isCorrect) btn.classList.add('is-wrong');
    });
  } else {
    document.getElementById('quizAnswerInput').disabled = true;
    document.getElementById('quizAnswerSubmit').disabled = true;
  }

  updateHud();

  const fb = document.getElementById('quizFeedback');
  fb.className = `quiz-feedback ${isCorrect ? 'correct' : 'wrong'}`;
  fb.innerHTML = isCorrect
    ? `<strong>⭕ 正解！</strong><br>${escapeHtml(currentQuestion.explanation)}`
    : `<strong>❌ 不正解… 正解は「${escapeHtml(currentQuestion.answer)}」</strong><br>${escapeHtml(currentQuestion.explanation)}`;
  fb.classList.remove('hidden');

  const nextBtn = document.getElementById('quizNextBtn');
  nextBtn.textContent = shouldEndSession() ? '結果を見る →' : '次の問題へ →';
  nextBtn.classList.remove('hidden');
}

function shouldEndSession() {
  if (quizRule === 'ten' && questionNumber >= 10) return true;
  if (quizRule === 'challenge' && challengeLives <= 0) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 結果画面 & 共有
// ---------------------------------------------------------------------------
function showFinalResult() {
  stopSoloMedia();
  document.getElementById('quizPlayCard').classList.add('hidden');
  document.getElementById('quizResultCard').classList.remove('hidden');

  const total = sessionHistory.length;
  document.getElementById('quizFinalScore').textContent = `${correctCount} / ${total} 問正解`;
  const rate = total > 0 ? Math.round((correctCount / total) * 100) : 0;
  const ruleLabel = { ten: '10問モード', endless: 'エンドレスモード', challenge: 'チャレンジモード' }[quizRule];
  document.getElementById('quizResultSub').textContent = `${ruleLabel}（正答率 ${rate}%）`;

  const list = document.getElementById('quizHistoryList');
  list.innerHTML = '';
  sessionHistory.forEach((h, i) => {
    const div = document.createElement('div');
    div.className = `quiz-history-item ${h.isCorrect ? 'ok' : 'ng'}`;
    div.innerHTML = `<b>Q${i + 1}.</b> ${escapeHtml(h.question)}<br>
      <span>${h.isCorrect ? '⭕' : '❌'} あなた: ${escapeHtml(h.userAnswer)} / 正解: <b>${escapeHtml(h.answer)}</b></span>`;
    list.appendChild(div);
  });
}

function bindResultUI() {
  document.getElementById('quizRetryBtn')?.addEventListener('click', startQuizSession);
  document.getElementById('quizBackSetupBtn')?.addEventListener('click', () => {
    document.getElementById('quizResultCard').classList.add('hidden');
    document.getElementById('quizSetupCard').classList.remove('hidden');
  });
  document.getElementById('quizShareBtn')?.addEventListener('click', () => {
    const text = buildQuizShareText();
    window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  });
  document.getElementById('quizCopyBtn')?.addEventListener('click', () => {
    navigator.clipboard.writeText(buildQuizShareText()).then(() => alert('結果をコピーしました！'));
  });
}

function buildQuizShareText() {
  const kindLabel = { data: 'データクイズ', variety: 'バラエティクイズ', bgm: 'BGMクイズ' }[quizKind] || 'クイズ';
  const diffLabel = { easy: 'イージー', normal: 'ノーマル', hard: 'ハード' }[quizDiff];
  const ruleLabel = { ten: '10問', endless: 'エンドレス', challenge: 'チャレンジ' }[quizRule];
  const marks = sessionHistory.map(h => (h.isCorrect ? '⭕' : '❌')).join('');
  return `#GenshinGuesser ${kindLabel} [${diffLabel}/${ruleLabel}]\n結果: ${correctCount}/${sessionHistory.length} 問正解！\n${marks}\nhttps://rakiku.github.io/Genshinguesser/guesser/quiz.html`;
}

// ---------------------------------------------------------------------------
// バラエティクイズ管理者モーダル
// ---------------------------------------------------------------------------
function bindAdminUI() {
  document.getElementById('varietyAdminTrigger')?.addEventListener('click', () => {
    adminClicks++;
    clearTimeout(adminClickTimer);
    adminClickTimer = setTimeout(() => { adminClicks = 0; }, 10000);
    if (adminClicks >= 10) {
      adminClicks = 0;
      clearTimeout(adminClickTimer);
      document.getElementById('vAdminPassInput').value = '';
      document.getElementById('vAuthError').classList.add('hidden');
      document.getElementById('vAuthOverlay').classList.remove('hidden');
      document.getElementById('vAuthModal').classList.remove('hidden');
    }
  });

  document.getElementById('vAuthClose')?.addEventListener('click', closeVAuth);
  document.getElementById('vAuthOverlay')?.addEventListener('click', closeVAuth);
  document.getElementById('vAuthSubmit')?.addEventListener('click', handleVAuth);
  document.getElementById('vAdminPassInput')?.addEventListener('keydown', e => { if (e.key === 'Enter') handleVAuth(); });

  document.getElementById('vManageClose')?.addEventListener('click', closeVManage);
  document.getElementById('vManageOverlay')?.addEventListener('click', closeVManage);
  document.getElementById('vSaveBtn')?.addEventListener('click', handleSaveVarietyQuestion);
  document.getElementById('vCancelEditBtn')?.addEventListener('click', resetVarietyForm);

  document.getElementById('vUploadImageBtn')?.addEventListener('click', () => uploadMediaFileToGitHub('vImageFileInput', 'vImageUrlInput', 'images'));
  document.getElementById('vUploadAudioBtn')?.addEventListener('click', () => uploadMediaFileToGitHub('vAudioFileInput', 'vAudioUrlInput', 'audio'));
  document.getElementById('vUploadVideoBtn')?.addEventListener('click', () => uploadMediaFileToGitHub('vVideoFileInput', 'vVideoUrlInput', 'video'));
}

function closeVAuth() {
  document.getElementById('vAuthOverlay').classList.add('hidden');
  document.getElementById('vAuthModal').classList.add('hidden');
}

function handleVAuth() {
  if (document.getElementById('vAdminPassInput').value === ADMIN_PASS) {
    closeVAuth();
    resetVarietyForm();
    renderVarietyAdminList();
    document.getElementById('vManageOverlay').classList.remove('hidden');
    document.getElementById('vManageModal').classList.remove('hidden');
  } else {
    document.getElementById('vAuthError').classList.remove('hidden');
  }
}

function closeVManage() {
  document.getElementById('vManageOverlay').classList.add('hidden');
  document.getElementById('vManageModal').classList.add('hidden');
}

function resetVarietyForm() {
  document.getElementById('vEditIndex').value = '';
  document.getElementById('vQuestionInput').value = '';
  document.getElementById('vAnswerInput').value = '';
  document.getElementById('vAcceptInput').value = '';
  document.getElementById('vDummy1').value = '';
  document.getElementById('vDummy2').value = '';
  document.getElementById('vDummy3').value = '';
  document.getElementById('vShowChoicesInput').checked = false;
  document.getElementById('vImageUrlInput').value = '';
  document.getElementById('vAudioUrlInput').value = '';
  document.getElementById('vVideoUrlInput').value = '';
  document.getElementById('vExplanationInput').value = '';
  document.getElementById('vMediaUploadStatus')?.classList.add('hidden');
  document.getElementById('vSaveBtn').textContent = '追加してGitHubへ保存';
  document.getElementById('vCancelEditBtn').classList.add('hidden');
}

async function handleSaveVarietyQuestion() {
  const question = document.getElementById('vQuestionInput').value.trim();
  const answer = document.getElementById('vAnswerInput').value.trim();
  const dummies = [
    document.getElementById('vDummy1').value.trim(),
    document.getElementById('vDummy2').value.trim(),
    document.getElementById('vDummy3').value.trim(),
  ].filter(Boolean);
  const acceptRaw = document.getElementById('vAcceptInput').value.trim();
  const showChoicesBeforeBuzz = document.getElementById('vShowChoicesInput').checked;
  const imageUrl = document.getElementById('vImageUrlInput').value.trim();
  const audioUrl = document.getElementById('vAudioUrlInput').value.trim();
  const videoUrl = document.getElementById('vVideoUrlInput').value.trim();
  const explanation = document.getElementById('vExplanationInput').value.trim();

  if (!question || !answer || dummies.length < 1) {
    alert('問題文・正解・ダミー選択肢（最低1つ、通常3つ）を入力してください。');
    return;
  }

  const entry = {
    id: 'v_' + Date.now(),
    question,
    answer,
    acceptAnswers: acceptRaw ? acceptRaw.split(/[,、]/).map(s => s.trim()).filter(Boolean) : [],
    dummyChoices: dummies,
    explanation,
  };
  if (showChoicesBeforeBuzz) entry.showChoicesBeforeBuzz = true;
  if (imageUrl) entry.imageUrl = imageUrl;
  if (audioUrl) entry.audioUrl = audioUrl;
  if (videoUrl) entry.videoUrl = videoUrl;

  const editIdx = document.getElementById('vEditIndex').value;
  if (editIdx !== '') {
    const prev = varietyQuestions[Number(editIdx)];
    entry.id = prev.id || entry.id;
    if (prev.type) entry.type = prev.type;
    if (prev.genre) entry.genre = prev.genre;
    varietyQuestions[Number(editIdx)] = entry;
  } else {
    varietyQuestions.unshift(entry);
  }

  resetVarietyForm();
  renderVarietyAdminList();
  await saveVarietyToGitHub();
}

function renderVarietyAdminList() {
  document.getElementById('vCountLabel').textContent = varietyQuestions.length;
  const list = document.getElementById('vAdminList');
  list.innerHTML = '';

  varietyQuestions.forEach((q, idx) => {
    const tags = [];
    if (q.type) tags.push(`自動展開:${q.type}`);
    if (q.showChoicesBeforeBuzz) tags.push('選択強制');
    if (q.imageUrl) tags.push('画像');
    if (q.audioUrl) tags.push('BGM');
    if (q.videoUrl) tags.push('動画');
    const tagStr = tags.length ? ` <span style="color:var(--accent);">[${tags.join('・')}]</span>` : '';

    const card = document.createElement('div');
    card.className = 'variety-item-card';
    card.innerHTML = `
      <div><strong>Q:</strong> ${escapeHtml(q.question)}${tagStr}</div>
      <div><strong>A:</strong> ${escapeHtml(q.answer || '(自動)')} <span style="opacity:.75;">（他択: ${(q.dummyChoices || []).map(escapeHtml).join(', ')}）</span></div>
    `;

    const actions = document.createElement('div');
    actions.className = 'variety-item-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'icon-btn';
    editBtn.textContent = '編集';
    editBtn.onclick = () => {
      document.getElementById('vEditIndex').value = String(idx);
      document.getElementById('vQuestionInput').value = q.question;
      document.getElementById('vAnswerInput').value = q.answer || '';
      document.getElementById('vAcceptInput').value = (q.acceptAnswers || []).join(', ');
      document.getElementById('vDummy1').value = (q.dummyChoices || [])[0] || '';
      document.getElementById('vDummy2').value = (q.dummyChoices || [])[1] || '';
      document.getElementById('vDummy3').value = (q.dummyChoices || [])[2] || '';
      document.getElementById('vShowChoicesInput').checked = Boolean(q.showChoicesBeforeBuzz);
      document.getElementById('vImageUrlInput').value = q.imageUrl || '';
      document.getElementById('vAudioUrlInput').value = q.audioUrl || '';
      document.getElementById('vVideoUrlInput').value = q.videoUrl || '';
      document.getElementById('vExplanationInput').value = q.explanation || '';
      document.getElementById('vSaveBtn').textContent = '更新してGitHubへ保存';
      document.getElementById('vCancelEditBtn').classList.remove('hidden');
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn';
    delBtn.textContent = '削除';
    delBtn.onclick = async () => {
      if (!confirm('この問題を削除しますか？')) return;
      varietyQuestions.splice(idx, 1);
      renderVarietyAdminList();
      await saveVarietyToGitHub();
    };

    actions.append(editBtn, delBtn);
    card.appendChild(actions);
    list.appendChild(card);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

window.getQuizVarietyQuestions = () => getExpandedVarietyQuestions();
window.buildGenshinVarietyQuestion = buildVarietyQuestionObject;
```

---

### 手順④：`quiz-versus.js` を以下で置き換えてください

オンラインの対抗早押しクイズでも、名刺画像（通常問・逆問）が正しく出題・表示されるようになります。

```javascript
'use strict';

/**
 * quiz-versus.js — 対抗早押しクイズ UI・文字送り・メディア制御・効果音制御
 */

(function () {
  const LS_MUTE_KEY = 'genshin-quiz-versus-muted';
  const LS_STREAMER_KEY = 'genshin-quiz-versus-streamer';
  const LS_NAME_KEY = 'genshin-quiz-versus-name';
  const LS_SESSION_PREFIX = 'genshin-quiz-versus-session-';

  let currentSnap = null;
  let typewriterRaf = null;
  let lastActionSeenId = 0;
  let isMuted = localStorage.getItem(LS_MUTE_KEY) === '1';
  let isStreamerMode = localStorage.getItem(LS_STREAMER_KEY) === '1';
  let currentMediaKey = '';
  let inviteEpochParam = null;

  const QuizSFX = {
    ctx: null,
    getCtx() {
      if (isMuted) return null;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },
    tone(freq, startOffset, duration, type = 'sine', gainVal = 0.14) {
      const ctx = this.getCtx();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    },
    playQuestion() {
      this.tone(523.25, 0, 0.09, 'triangle', 0.12);
      this.tone(659.25, 0.08, 0.14, 'triangle', 0.14);
    },
    playBuzz() {
      this.tone(987.77, 0, 0.07, 'square', 0.11);
      this.tone(1318.51, 0.05, 0.2, 'square', 0.12);
    },
    playReady() {
      this.tone(783.99, 0, 0.08, 'sine', 0.11);
    },
    playCorrect() {
      this.tone(659.25, 0, 0.11, 'sine', 0.15);
      this.tone(523.25, 0.1, 0.11, 'sine', 0.15);
      this.tone(1046.5, 0.2, 0.28, 'sine', 0.17);
    },
    playWrong() {
      this.tone(185, 0, 0.14, 'sawtooth', 0.1);
      this.tone(146.83, 0.14, 0.24, 'sawtooth', 0.1);
    },
    playWin() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        this.tone(f, i * 0.09, 0.3, 'triangle', 0.15);
      });
    },
  };

  function isNamecardUrl(url) {
    return String(url || '').includes('Characters_Namecard');
  }

  document.addEventListener('DOMContentLoaded', () => {
    initQuizVersus();
  });

  function initQuizVersus() {
    if (!window.QuizMultiplayer) return;

    window.QuizMultiplayer.setQuestionCallbacks(generateQuestionForRoom, checkAnswerForRoom);
    window.QuizMultiplayer.init({
      onRoomState: handleRoomState,
      onTimer: handleTimerUpdate,
      onPhaseChanged: handlePhaseChanged,
      onStamp: entry => appendStampAndRender(entry),
      onHostMigrated: ({ becameHost }) => {
        showNotice(
          becameHost ? '👑 あなたが新しいホストを引き継ぎました！' : '👑 ホストが交代しました。ゲームを続行します。',
          'info'
        );
      },
      onKicked: ({ reason, roomCode }) => {
        stopTypewriter();
        stopVersusMedia();
        if (roomCode) {
          try { sessionStorage.removeItem(LS_SESSION_PREFIX + roomCode); } catch (e) { /* noop */ }
        }
        currentSnap = null;
        showVersusScreen('entry');
        showNotice(reason || 'ホストによりルームから退出させられました。', 'error');
      },
      onDisconnect: () => {
        stopVersusMedia();
        showNotice('ホストとの接続が切断されました。', 'error');
      },
      onError: err => {
        showNotice(err.message || '通信エラーが発生しました。', 'error');
      },
    });

    bindVersusEvents();
    syncMuteButtons();
    syncStreamerUI();

    const savedName = localStorage.getItem(LS_NAME_KEY);
    if (savedName) {
      const nInput = document.getElementById('qvPlayerNameInput');
      if (nInput) nInput.value = savedName;
    }

    const params = new URLSearchParams(location.search);
    const roomParam = params.get('room');
    const eParam = params.get('e');
    if (eParam && Number(eParam) >= 1) inviteEpochParam = Number(eParam);

    if (roomParam || params.get('mode') === 'versus') {
      switchTopMode('versus');
      if (roomParam) {
        const codeEl = document.getElementById('qvJoinCodeInput');
        if (codeEl) codeEl.value = roomParam.trim().toUpperCase();
      }
    }

    window.addEventListener('beforeunload', () => {
      window.QuizMultiplayer.leaveRoom();
    });
  }

  function switchTopMode(mode) {
    const isVersus = mode === 'versus';
    document.querySelectorAll('[data-topmode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.topmode === mode);
    });

    const soloCards = ['quizSetupCard', 'quizPlayCard', 'quizResultCard'];
    soloCards.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      if (isVersus) {
        el.dataset.prevHidden = el.classList.contains('hidden') ? '1' : '0';
        el.classList.add('hidden');
      } else {
        if (id === 'quizSetupCard' && !el.dataset.prevHidden) {
          el.classList.remove('hidden');
        } else if (el.dataset.prevHidden === '0') {
          el.classList.remove('hidden');
        }
      }
    });

    document.getElementById('quizVersusRoot')?.classList.toggle('hidden', !isVersus);
  }

  function bindVersusEvents() {
    document.querySelectorAll('[data-topmode]').forEach(btn => {
      btn.addEventListener('click', () => switchTopMode(btn.dataset.topmode));
    });

    document.getElementById('qvCreateRoomBtn')?.addEventListener('click', handleCreateRoom);
    document.getElementById('qvJoinRoomBtn')?.addEventListener('click', handleJoinRoom);
    document.getElementById('qvJoinCodeInput')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') handleJoinRoom();
    });

    document.getElementById('qvCopyCodeBtn')?.addEventListener('click', () => {
      if (!currentSnap) return;
      navigator.clipboard.writeText(currentSnap.roomCode).then(() => flashBtn('qvCopyCodeBtn', 'コピー完了！'));
    });

    document.getElementById('qvCopyInviteBtn')?.addEventListener('click', () => {
      if (!currentSnap) return;
      const url = new URL(window.location.href);
      url.search = '';
      url.searchParams.set('room', currentSnap.roomCode);
      if (currentSnap.epoch && currentSnap.epoch > 1) {
        url.searchParams.set('e', String(currentSnap.epoch));
      }
      navigator.clipboard.writeText(url.toString()).then(() => flashBtn('qvCopyInviteBtn', 'リンクコピー完了！'));
    });

    const handleLeave = async () => {
      if (!confirm('ルームから退出しますか？')) return;
      stopVersusMedia();
      await window.QuizMultiplayer.leaveRoom();
      currentSnap = null;
      showVersusScreen('entry');
    };
    document.getElementById('qvLeaveRoomBtn')?.addEventListener('click', handleLeave);
    document.getElementById('qvLeavePlayBtn')?.addEventListener('click', handleLeave);

    document.querySelectorAll('.qv-mute-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        isMuted = !isMuted;
        localStorage.setItem(LS_MUTE_KEY, isMuted ? '1' : '0');
        syncMuteButtons();
      });
    });

    document.querySelectorAll('.qv-streamer-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        isStreamerMode = !isStreamerMode;
        localStorage.setItem(LS_STREAMER_KEY, isStreamerMode ? '1' : '0');
        syncStreamerUI();
      });
    });

    document.getElementById('qvSelfRenameBtn')?.addEventListener('click', async () => {
      const val = document.getElementById('qvSelfNameInput')?.value.trim();
      if (!val) return;
      localStorage.setItem(LS_NAME_KEY, val);
      try {
        await window.QuizMultiplayer.renamePlayer(val);
        flashBtn('qvSelfRenameBtn', '変更しました');
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    const ruleIds = [
      'qvRuleTeamCount', 'qvRuleKind', 'qvRuleQuestionCount',
      'qvRuleDisplayMode', 'qvRuleHideQuestion', 'qvRulePenalty', 'qvRuleLifeLimit',
    ];
    ruleIds.forEach(id => {
      document.getElementById(id)?.addEventListener('change', pushHostRules);
    });

    document.getElementById('qvShuffleBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.shuffleTeams();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.getElementById('qvStartGameBtn')?.addEventListener('click', async () => {
      try {
        await pushHostRules();
        await window.QuizMultiplayer.startGame();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.getElementById('qvHostTransferPlayBtn')?.addEventListener('click', async () => {
      const sel = document.getElementById('qvHostTransferSelect');
      const targetId = sel?.value;
      if (!targetId) return;
      if (!confirm('選択したプレイヤーにホスト権限を譲りますか？')) return;
      try {
        await window.QuizMultiplayer.transferHost(targetId);
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    // 試合中ホストバーに「🚫 キック」ボタンを自動追加
    const hostBar = document.getElementById('qvHostPlayBar');
    if (hostBar && !document.getElementById('qvHostKickPlayBtn')) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.id = 'qvHostKickPlayBtn';
      kickBtn.className = 'icon-btn qv-mini-btn qv-kick-chip-btn';
      kickBtn.textContent = '🚫 キック';
      kickBtn.onclick = async () => {
        const sel = document.getElementById('qvHostTransferSelect');
        const targetId = sel?.value;
        if (!targetId) return;
        const p = currentSnap?.players?.find(x => x.id === targetId);
        if (!confirm(`${p ? p.name : '選択したプレイヤー'} をルームからキックしますか？`)) return;
        try {
          await window.QuizMultiplayer.kickPlayer(targetId);
        } catch (e) {
          showNotice(e.message, 'error');
        }
      };
      hostBar.appendChild(kickBtn);
    }

    document.getElementById('qvBuzzBtn')?.addEventListener('click', triggerBuzz);
    document.getElementById('qvWaitStatusMsg')?.addEventListener('click', () => {
      if (currentSnap && canSendLateBuzz(currentSnap)) {
        triggerBuzz();
      }
    });

    document.getElementById('qvReadyBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.confirmAnswerReady();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });

    document.addEventListener('keydown', e => {
      if (!currentSnap || currentSnap.status !== 'playing') return;
      if (document.getElementById('quizVersusRoot')?.classList.contains('hidden')) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

      if (e.code === 'Space' && (currentSnap.phase === 'buzzing' || canSendLateBuzz(currentSnap))) {
        e.preventDefault();
        triggerBuzz();
      } else if (e.code === 'Enter' && currentSnap.phase === 'answering_ready' && currentSnap.self?.isBuzzing) {
        e.preventDefault();
        window.QuizMultiplayer.confirmAnswerReady().catch(() => {});
      }
    });

    document.querySelectorAll('[data-qvstamp]').forEach(btn => {
      btn.addEventListener('click', () => {
        window.QuizMultiplayer.sendStamp(btn.dataset.qvstamp).catch(() => {});
      });
    });

    document.getElementById('qvBackLobbyBtn')?.addEventListener('click', async () => {
      try {
        await window.QuizMultiplayer.returnToLobby();
      } catch (e) {
        showNotice(e.message, 'error');
      }
    });
    document.getElementById('qvCopyResultBtn')?.addEventListener('click', () => {
      navigator.clipboard.writeText(buildShareText()).then(() => flashBtn('qvCopyResultBtn', 'コピーしました！'));
    });
    document.getElementById('qvShareResultBtn')?.addEventListener('click', () => {
      window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(buildShareText())}`, '_blank', 'noopener,noreferrer');
    });
  }

  function canSendLateBuzz(snap) {
    if (!snap || snap.phase !== 'answering_ready') return false;
    const myTeam = snap.self?.teamIndex ?? -1;
    if (myTeam < 0) return false;
    if (snap.self?.isSpectator || snap.self?.isBuzzing) return false;
    if (snap.teams[myTeam]?.eliminated) return false;
    if (snap.lockedTeamIndex === myTeam) return false;
    if (snap.buzzTeamIndex === myTeam) return false;
    if (snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(myTeam)) return false;
    const rec = snap.buzzRecordsByTeam?.[myTeam];
    if (rec && rec.buzzPhaseId === snap.buzzPhaseId) return false;
    return true;
  }

  // -------------------------------------------------------------------------
  // 問題生成・判定コールバック（ホスト側で使用）
  // -------------------------------------------------------------------------
  function getVarietyList() {
    if (typeof window.getQuizVarietyQuestions === 'function') {
      const list = window.getQuizVarietyQuestions();
      if (Array.isArray(list) && list.length > 0) return list;
    }
    try {
      const cached = localStorage.getItem('genshin-guesser-variety-quiz-v1');
      return cached ? JSON.parse(cached) : [];
    } catch (e) {
      return [];
    }
  }

  function shuffle(arr) {
    const c = [...arr];
    for (let i = c.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [c[i], c[j]] = [c[j], c[i]];
    }
    return c;
  }

  function buildVarietyRoomQuestion(v, kindName, prefix) {
    if (typeof window.buildGenshinVarietyQuestion === 'function') {
      const built = window.buildGenshinVarietyQuestion(v, kindName);
      return {
        uniqueKey: `${prefix}:${v.id || v.question}`,
        kind: built.kind,
        question: built.question,
        answer: built.answer,
        showChoicesBeforeBuzz: Boolean(built.showChoicesBeforeBuzz),
        acceptAnswers: built.acceptAnswers || [],
        choices: built.choices,
        choiceDetails: built.choiceDetails || [],
        hintIcons: built.hintIcons || [],
        media: built.media ? {
          imageUrl: built.media.imageUrl || '',
          audioUrl: built.media.audioUrl || '',
          videoUrl: built.media.videoUrl || '',
        } : null,
        explanation: built.explanation,
      };
    }

    const dummies = (v.dummyChoices || []).filter(Boolean).slice(0, 3);
    return {
      uniqueKey: `${prefix}:${v.id || v.question}`,
      kind: kindName,
      question: v.question,
      answer: v.answer,
      showChoicesBeforeBuzz: Boolean(v.showChoicesBeforeBuzz),
      acceptAnswers: v.acceptAnswers || [],
      choices: shuffle([v.answer, ...dummies]),
      choiceDetails: [],
      hintIcons: [],
      media: (v.imageUrl || v.audioUrl || v.videoUrl) ? {
        imageUrl: v.imageUrl || '',
        audioUrl: v.audioUrl || '',
        videoUrl: v.videoUrl || '',
      } : null,
      explanation: v.explanation || `正解は「${v.answer}」です。`,
    };
  }

  function generateQuestionForRoom(rules, usedKeys) {
    const varietyList = getVarietyList();
    const bgmList = varietyList.filter(v => Boolean(v.audioUrl));
    let kind = rules.kind;

    if (kind === 'all') {
      if (varietyList.length > 0 && Math.random() < 0.5) kind = 'variety';
      else kind = 'data_mix';
    }
    if (kind === 'variety' && varietyList.length === 0) {
      kind = 'data_mix';
    }

    if (kind === 'bgm') {
      if (bgmList.length === 0) return null;
      let candidates = bgmList.filter(v => !usedKeys.has(`bgm:${v.id || v.question}`));
      if (candidates.length === 0) candidates = bgmList;
      const v = candidates[Math.floor(Math.random() * candidates.length)];
      return buildVarietyRoomQuestion(v, 'bgm', 'bgm');
    }

    if (kind === 'variety') {
      let candidates = varietyList.filter(v => !usedKeys.has(`v:${v.id || v.question}`));
      if (candidates.length === 0) candidates = varietyList;
      const v = candidates[Math.floor(Math.random() * candidates.length)];
      return buildVarietyRoomQuestion(v, 'variety', 'v');
    }

    const genreMap = {
      data_mix: 'mix',
      data_char: 'character',
      data_weapon: 'weapon',
    };
    const dataGenre = genreMap[kind] || 'mix';

    for (let i = 0; i < 15; i++) {
      const q = window.GenshinQuizEngine.generateDataQuestion(dataGenre, Math.random, '../files');
      if (!q) continue;
      const key = `d:${q.subType}:${q.answer}:${q.attrKey || ''}`;
      if (!usedKeys.has(key) || i === 14) {
        q.uniqueKey = key;
        return q;
      }
    }
    return null;
  }

  function checkAnswerForRoom(q, userInput) {
    return window.GenshinQuizEngine.checkQuizAnswer(q, userInput, 'easy');
  }

  // -------------------------------------------------------------------------
  // ルーム作成・参加
  // -------------------------------------------------------------------------
  async function handleCreateRoom() {
    const btn = document.getElementById('qvCreateRoomBtn');
    const name = document.getElementById('qvPlayerNameInput')?.value.trim() || 'プレイヤー1';
    localStorage.setItem(LS_NAME_KEY, name);
    clearNotice();
    if (btn) btn.disabled = true;

    try {
      const res = await window.QuizMultiplayer.createRoom({
        hostName: name,
        rules: {},
        questionGenerator: generateQuestionForRoom,
        answerChecker: checkAnswerForRoom,
      });
      saveSessionKey(res.roomCode, res.playerKey);
      showVersusScreen('lobby');
    } catch (e) {
      showNotice(e.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleJoinRoom() {
    const btn = document.getElementById('qvJoinRoomBtn');
    const name = document.getElementById('qvPlayerNameInput')?.value.trim() || 'プレイヤー';
    const code = (document.getElementById('qvJoinCodeInput')?.value || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      showNotice('6桁の英数字ルームコードを入力してください。', 'error');
      return;
    }
    localStorage.setItem(LS_NAME_KEY, name);
    clearNotice();
    if (btn) btn.disabled = true;

    try {
      const storedKey = sessionStorage.getItem(LS_SESSION_PREFIX + code) || undefined;
      const res = await window.QuizMultiplayer.joinRoom({
        code,
        playerName: name,
        playerKey: storedKey,
        epoch: inviteEpochParam,
      });
      inviteEpochParam = null;
      saveSessionKey(res.roomCode, res.playerKey);
      showVersusScreen('lobby');
    } catch (e) {
      sessionStorage.removeItem(LS_SESSION_PREFIX + code);
      if (inviteEpochParam) {
        inviteEpochParam = null;
        try {
          const res2 = await window.QuizMultiplayer.joinRoom({ code, playerName: name });
          saveSessionKey(res2.roomCode, res2.playerKey);
          showVersusScreen('lobby');
          return;
        } catch (e2) {
          showNotice(e2.message, 'error');
          return;
        }
      }
      showNotice(e.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function pushHostRules() {
    if (!currentSnap || !currentSnap.self?.isHost) return;
    const teamCount = Number(document.getElementById('qvRuleTeamCount')?.value || 2);
    const kind = document.getElementById('qvRuleKind')?.value || 'all';
    const qInput = document.getElementById('qvRuleQuestionCount');
    const questionCount = Math.max(1, Math.min(100, Math.round(Number(qInput?.value || 10))));
    if (qInput) qInput.value = String(questionCount);

    const displayMode = document.getElementById('qvRuleDisplayMode')?.value || 'typewriter';
    const hideQuestionOnBuzz = document.getElementById('qvRuleHideQuestion')?.value === 'hide';
    const pInput = document.getElementById('qvRulePenalty');
    const missPenalty = Math.max(0, Math.min(100, Number(pInput?.value || 0) || 0));
    if (pInput) pInput.value = String(missPenalty);

    const lInput = document.getElementById('qvRuleLifeLimit');
    const lifeLimit = Math.max(0, Math.min(20, Math.round(Number(lInput?.value || 0) || 0)));
    if (lInput) lInput.value = String(lifeLimit);

    try {
      await window.QuizMultiplayer.updateRules({
        teamCount,
        kind,
        questionCount,
        displayMode,
        hideQuestionOnBuzz,
        missPenalty,
        lifeLimit,
      });
    } catch (e) {
      showNotice(e.message, 'error');
    }
  }

  async function triggerBuzz() {
    if (!currentSnap || currentSnap.status !== 'playing') return;
    if (currentSnap.phase !== 'buzzing' && !canSendLateBuzz(currentSnap)) return;
    const btn = document.getElementById('qvBuzzBtn');
    if (currentSnap.phase === 'buzzing' && btn && btn.disabled) return;
    try {
      await window.QuizMultiplayer.buzz(currentSnap.buzzPhaseId);
    } catch (e) {
      showNotice(e.message, 'error');
    }
  }

  // -------------------------------------------------------------------------
  // 状態受信 & 画面レンダリング
  // -------------------------------------------------------------------------
  function handleRoomState(snap) {
    if (!snap) return;
    currentSnap = snap;

    if (snap.lastAction && snap.lastAction.id > lastActionSeenId) {
      lastActionSeenId = snap.lastAction.id;
      playSfxForAction(snap.lastAction);
    }

    if (snap.status === 'lobby') {
      stopTypewriter();
      stopVersusMedia();
      showVersusScreen('lobby');
      renderLobby(snap);
    } else if (snap.status === 'playing') {
      showVersusScreen('play');
      renderPlay(snap);
    } else if (snap.status === 'finished') {
      stopTypewriter();
      stopVersusMedia();
      showVersusScreen('result');
      renderResult(snap);
    }
    renderStamps(snap);
  }

  function handlePhaseChanged(payload) {
    if (!payload) return;
    if (payload.phase === 'round_started' || payload.phase === 'sudden_death_started') {
      QuizSFX.playQuestion();
    }
  }

  function playSfxForAction(action) {
    if (!action || !action.type) return;
    if (action.type === 'game_started' || action.type === 'round_started' || action.type === 'sudden_death_started') {
      QuizSFX.playQuestion();
    } else if (action.type === 'player_buzzed') {
      QuizSFX.playBuzz();
    } else if (action.type === 'answer_choices_opened') {
      QuizSFX.playReady();
    } else if (action.type === 'player_wrong' || action.type === 'answer_timeout') {
      QuizSFX.playWrong();
    } else if (action.type === 'round_ended') {
      if (action.reason === 'correct') QuizSFX.playCorrect();
      else QuizSFX.playWrong();
    } else if (action.type === 'game_ended') {
      QuizSFX.playWin();
    }
  }

  function handleTimerUpdate(payload) {
    if (!currentSnap || currentSnap.status !== 'playing') return;
    currentSnap.remainingSeconds = payload.remainingSeconds;
    const el = document.getElementById('qvTimerText');
    if (el) el.textContent = `残り ${payload.remainingSeconds} 秒`;

    if (currentSnap.phase === 'round_result') {
      const cd = document.getElementById('qvResultCountdown');
      if (cd) cd.textContent = `あと ${payload.remainingSeconds} 秒で自動進行します…`;
    }
  }

  function showVersusScreen(name) {
    document.getElementById('qvEntryCard')?.classList.toggle('hidden', name !== 'entry');
    document.getElementById('qvLobbyCard')?.classList.toggle('hidden', name !== 'lobby');
    document.getElementById('qvPlayCard')?.classList.toggle('hidden', name !== 'play');
    document.getElementById('qvResultCard')?.classList.toggle('hidden', name !== 'result');
  }

  // -------------------------------------------------------------------------
  // ロビー描画
  // -------------------------------------------------------------------------
  function renderLobby(snap) {
    const isHost = !!snap.self?.isHost;
    syncStreamerUI();

    const selfInput = document.getElementById('qvSelfNameInput');
    if (selfInput && document.activeElement !== selfInput && snap.self) {
      selfInput.value = snap.self.name;
    }

    const ruleFields = [
      ['qvRuleTeamCount', String(snap.rules.teamCount)],
      ['qvRuleKind', snap.rules.kind],
      ['qvRuleQuestionCount', String(snap.rules.questionCount)],
      ['qvRuleDisplayMode', snap.rules.displayMode],
      ['qvRuleHideQuestion', snap.rules.hideQuestionOnBuzz ? 'hide' : 'show'],
      ['qvRulePenalty', String(snap.rules.missPenalty)],
      ['qvRuleLifeLimit', String(snap.rules.lifeLimit || 0)],
    ];
    ruleFields.forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (document.activeElement !== el) el.value = val;
      el.disabled = !isHost;
    });

    document.getElementById('qvShuffleBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvStartGameBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvGuestWaitHint')?.classList.toggle('hidden', isHost);

    const grid = document.getElementById('qvTeamsGrid');
    if (grid) {
      grid.innerHTML = '';
      snap.teams.forEach(team => {
        const members = snap.players.filter(p => p.teamIndex === team.index);
        const isMyTeam = snap.self?.teamIndex === team.index;
        const canRenameTeam = isHost || isMyTeam;

        const card = document.createElement('div');
        card.className = `qv-team-card ${isMyTeam ? 'is-mine' : ''}`;
        card.style.borderColor = team.color.hex;
        card.style.background = team.color.bg;

        const header = document.createElement('div');
        header.className = 'qv-team-header';

        const dot = document.createElement('span');
        dot.className = 'qv-team-dot';
        dot.style.background = team.color.hex;
        header.appendChild(dot);

        if (canRenameTeam) {
          const nameInput = document.createElement('input');
          nameInput.type = 'text';
          nameInput.className = 'qv-team-name-input';
          nameInput.value = team.name;
          nameInput.maxLength = 16;

          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'icon-btn qv-mini-btn';
          saveBtn.textContent = '名称変更';
          saveBtn.onclick = () => {
            window.QuizMultiplayer.renameTeam(team.index, nameInput.value).catch(e => showNotice(e.message, 'error'));
          };
          header.append(nameInput, saveBtn);
        } else {
          const title = document.createElement('strong');
          title.textContent = team.name;
          header.appendChild(title);
        }

        const handicapBox = document.createElement('div');
        handicapBox.className = 'qv-handicap-box';

        const makeHField = (labelText, val, min, max, step, onChange) => {
          const lbl = document.createElement('label');
          lbl.className = 'qv-handicap-field';
          lbl.textContent = labelText;
          const inp = document.createElement('input');
          inp.type = 'number';
          inp.value = String(val);
          inp.min = String(min);
          inp.max = String(max);
          inp.step = String(step);
          inp.disabled = !isHost;
          inp.onchange = () => onChange(Number(inp.value));
          lbl.appendChild(inp);
          return { lbl, inp };
        };

        const fScore = makeHField('初期pt', team.handicapScore || 0, -50, 50, 0.5, v => {
          window.QuizMultiplayer.setTeamHandicap(team.index, v, fLife.inp.value, fMult.inp.value)
            .catch(e => showNotice(e.message, 'error'));
        });
        const fLife = makeHField('ﾗｲﾌ±', team.handicapLife || 0, -5, 10, 1, v => {
          window.QuizMultiplayer.setTeamHandicap(team.index, fScore.inp.value, v, fMult.inp.value)
            .catch(e => showNotice(e.message, 'error'));
        });
        const fMult = makeHField('倍率×', team.scoreMultiplier || 1, 0.1, 10, 0.5, v => {
          window.QuizMultiplayer.setTeamHandicap(team.index, fScore.inp.value, fLife.inp.value, v)
            .catch(e => showNotice(e.message, 'error'));
        });
        handicapBox.append(fScore.lbl, fLife.lbl, fMult.lbl);

        const memberList = document.createElement('div');
        memberList.className = 'qv-member-list';
        if (members.length === 0) {
          const empty = document.createElement('span');
          empty.className = 'qv-empty-seat';
          empty.textContent = 'メンバーなし（最低1人必要）';
          memberList.appendChild(empty);
        } else {
          members.forEach(m => {
            memberList.appendChild(buildMemberChip(m, isHost));
          });
        }

        const joinBtn = document.createElement('button');
        joinBtn.type = 'button';
        joinBtn.className = 'icon-btn qv-join-team-btn';
        joinBtn.textContent = isMyTeam ? '✔ 参加中' : 'このチームへ入る';
        joinBtn.disabled = isMyTeam;
        joinBtn.onclick = () => {
          window.QuizMultiplayer.moveTeam(team.index).catch(e => showNotice(e.message, 'error'));
        };

        card.append(header, handicapBox, memberList, joinBtn);
        grid.appendChild(card);
      });

      const specs = snap.players.filter(p => p.teamIndex === -1);
      const isSpec = snap.self?.teamIndex === -1;
      const specCard = document.createElement('div');
      specCard.className = `qv-team-card qv-spectator-card ${isSpec ? 'is-mine' : ''}`;
      specCard.innerHTML = `<div class="qv-team-header"><strong>👀 観戦（進行専用も可）</strong></div>`;

      const specList = document.createElement('div');
      specList.className = 'qv-member-list';
      if (specs.length === 0) {
        specList.innerHTML = `<span class="qv-empty-seat">観戦者なし</span>`;
      } else {
        specs.forEach(m => specList.appendChild(buildMemberChip(m, isHost)));
      }

      const specBtn = document.createElement('button');
      specBtn.type = 'button';
      specBtn.className = 'icon-btn qv-join-team-btn';
      specBtn.textContent = isSpec ? '✔ 観戦中' : '観戦に回る';
      specBtn.disabled = isSpec;
      specBtn.onclick = () => {
        window.QuizMultiplayer.moveTeam(-1).catch(e => showNotice(e.message, 'error'));
      };
      specCard.append(specList, specBtn);
      grid.appendChild(specCard);
    }

    const startBtn = document.getElementById('qvStartGameBtn');
    if (startBtn && isHost) {
      const allReady = snap.teams.every(t => t.memberCount >= 1);
      const hasBgmError = snap.rules.kind === 'bgm' && getVarietyList().filter(v => v.audioUrl).length === 0;
      startBtn.disabled = !allReady || hasBgmError;
      if (hasBgmError) startBtn.textContent = 'BGMクイズ問題が未登録です';
      else startBtn.textContent = allReady ? '🎮 早押しクイズ開始！' : '全チームに1人以上必要です';
    }
  }

  function buildMemberChip(m, isHost) {
    const chip = document.createElement('span');
    chip.className = `qv-member-chip ${m.isSelf ? 'self' : ''} ${!m.connected ? 'disconnected' : ''}`;
    const label = document.createElement('span');
    const connMark = !m.connected ? '🔌 ' : '';
    label.textContent = `${connMark}${m.isHost ? '👑 ' : ''}${m.name}${m.isSelf ? ' (あなた)' : ''}${!m.connected ? ' [切断]' : ''}`;
    chip.appendChild(label);

    if (isHost && !m.isSelf) {
      if (m.connected) {
        const trBtn = document.createElement('button');
        trBtn.type = 'button';
        trBtn.className = 'qv-transfer-chip-btn';
        trBtn.title = 'この人にホストを譲る';
        trBtn.textContent = '👑譲る';
        trBtn.onclick = () => {
          if (!confirm(`${m.name} さんにホストを譲りますか？`)) return;
          window.QuizMultiplayer.transferHost(m.id).catch(e => showNotice(e.message, 'error'));
        };
        chip.appendChild(trBtn);
      }

      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'qv-kick-chip-btn';
      kickBtn.title = 'この人をルームからキックする';
      kickBtn.textContent = '🚫';
      kickBtn.onclick = () => {
        if (!confirm(`${m.name} さんをルームからキック（除外）しますか？`)) return;
        window.QuizMultiplayer.kickPlayer(m.id).catch(e => showNotice(e.message, 'error'));
      };
      chip.appendChild(kickBtn);
    }
    return chip;
  }

  // -------------------------------------------------------------------------
  // プレイ画面描画
  // -------------------------------------------------------------------------
  function renderPlay(snap) {
    syncStreamerUI();

    const roundLabel = snap.isSuddenDeath
      ? `🔥 サドンデス 第${snap.roundNumber - snap.rules.questionCount}問`
      : `第 ${snap.roundNumber} / ${snap.rules.questionCount} 問`;
    const roundBadge = document.getElementById('qvRoundBadge');
    if (roundBadge) roundBadge.textContent = roundLabel;

    const phaseLabels = {
      buzzing: '早押し受付中',
      answering_ready: '解答準備（3秒）',
      answering_choices: '解答中（7秒）',
      round_result: '解答発表',
    };
    const phaseBadge = document.getElementById('qvPhaseBadge');
    if (phaseBadge) phaseBadge.textContent = phaseLabels[snap.phase] || '';
    const timerText = document.getElementById('qvTimerText');
    if (timerText) timerText.textContent = `残り ${snap.remainingSeconds ?? 0} 秒`;

    const hostBar = document.getElementById('qvHostPlayBar');
    const hostSel = document.getElementById('qvHostTransferSelect');
    if (hostBar && hostSel) {
      const others = snap.players.filter(p => !p.isSelf);
      if (snap.self?.isHost && others.length > 0) {
        const prevVal = hostSel.value;
        hostSel.innerHTML = '';
        others.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.connected ? p.name : `${p.name} [切断]`;
          hostSel.appendChild(opt);
        });
        if (others.some(o => o.id === prevVal)) hostSel.value = prevVal;
        hostBar.classList.remove('hidden');
      } else {
        hostBar.classList.add('hidden');
      }
    }

    const board = document.getElementById('qvScoreboard');
    if (board) {
      board.innerHTML = '';
      snap.teams.forEach(t => {
        const isLocked = snap.lockedTeamIndex === t.index;
        const isBuzzing = snap.buzzTeamIndex === t.index;
        const isOutSudden = snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(t.index);
        const isEliminated = Boolean(t.eliminated);
        const isMine = snap.self?.teamIndex === t.index;

        const pill = document.createElement('div');
        pill.className = `qv-score-pill ${isMine ? 'mine' : ''} ${isBuzzing ? 'buzzing' : ''} ${isLocked ? 'locked' : ''} ${isOutSudden ? 'out' : ''} ${isEliminated ? 'eliminated' : ''}`;
        pill.style.borderColor = t.color.hex;
        pill.style.background = t.color.bg;

        let badge = '';
        if (isEliminated) badge = ' 💀脱落';
        else if (isBuzzing) badge = ' ⚡';
        else if (isLocked) badge = ' ❌お手付き';
        else if (isOutSudden) badge = ' (観戦)';

        const lifeHtml = (snap.rules.lifeLimit > 0 && t.life !== null)
          ? `<span>❤️×${t.life}</span>`
          : '';
        const multHtml = t.scoreMultiplier && t.scoreMultiplier !== 1
          ? `<span>×${t.scoreMultiplier}</span>`
          : '';

        const rec = snap.buzzRecordsByTeam?.[t.index];
        let timeHtml = '';
        if (rec) {
          if (rec.isWinner) {
            timeHtml = `<div class="qv-score-time is-win">⚡ ${escapeHtml(rec.playerName)}: ${Number(rec.timeSec).toFixed(2)}秒</div>`;
          } else {
            timeHtml = `<div class="qv-score-time is-late">⏱ ${escapeHtml(rec.playerName)}: ${Number(rec.timeSec).toFixed(2)}秒 (+${Number(rec.diffSec).toFixed(2)}s)</div>`;
          }
        }

        pill.innerHTML = `
          <div class="qv-score-top">
            <span class="qv-score-team">${escapeHtml(t.name)}${badge}</span>
            <strong class="qv-score-val">${t.score} pt</strong>
          </div>
          ${(lifeHtml || multHtml) ? `<div class="qv-score-sub">${lifeHtml}${multHtml}</div>` : ''}
          ${timeHtml}
        `;
        board.appendChild(pill);
      });
    }

    const iconsRow = document.getElementById('qvIconsRow');
    if (iconsRow) {
      iconsRow.innerHTML = '';
      if (snap.question?.hintIcons?.length) {
        snap.question.hintIcons.forEach(ic => {
          const chip = document.createElement('div');
          chip.className = 'quiz-hint-chip';
          const img = document.createElement('img');
          img.src = ic.url;
          img.alt = ic.label;
          img.onerror = () => chip.remove();
          const sp = document.createElement('span');
          sp.textContent = ic.label;
          chip.append(img, sp);
          iconsRow.appendChild(chip);
        });
        iconsRow.classList.remove('hidden');
      } else {
        iconsRow.classList.add('hidden');
      }
    }

    renderVersusMedia(snap);

    const qTextEl = document.getElementById('qvQuestionText');
    if (qTextEl) {
      if (snap.phase === 'round_result' && snap.roundResult) {
        stopTypewriter();
        qTextEl.textContent = snap.roundResult.question;
      } else if (snap.question?.hiddenByRule) {
        stopTypewriter();
        qTextEl.textContent = '🙈 早押し解答中のため問題文は非表示です';
      } else if (snap.question) {
        if (snap.rules.displayMode === 'typewriter') {
          if (snap.phase === 'buzzing') {
            startTypewriter(snap);
          } else {
            stopTypewriter();
            qTextEl.textContent = snap.question.question.slice(0, snap.question.revealBaseCount);
          }
        } else {
          stopTypewriter();
          qTextEl.textContent = snap.question.question;
        }
      }
    }

    const textChoicesEl = document.getElementById('qvTextChoices');
    if (textChoicesEl) {
      const hasPreChoiceImages = Boolean(
        snap.question?.choiceDetails &&
        snap.question.choiceDetails.some(c => isNamecardUrl(c.iconUrl))
      );
      const showPreChoices = Boolean(
        (snap.phase !== 'round_result' &&
          (snap.question?.isChoiceQuestion || hasPreChoiceImages) &&
          !snap.question?.hiddenByRule &&
          Array.isArray(snap.question?.choices) &&
          snap.question.choices.length > 0) ||
        (snap.phase === 'round_result' && hasPreChoiceImages)
      );

      if (showPreChoices) {
        const myWrong = new Set(snap.myTeamWrongChoices || []);
        textChoicesEl.innerHTML = '';
        textChoicesEl.classList.toggle('is-namecard-preview-grid', hasPreChoiceImages);

        if (hasPreChoiceImages) {
          snap.question.choiceDetails.forEach(c => {
            const isWrong = snap.phase !== 'round_result' && myWrong.has(c.label);
            const div = document.createElement('div');
            div.className = `quiz-text-choice-item is-namecard-preview-item${isWrong ? ' is-team-wrong' : ''}`;
            const num = document.createElement('strong');
            num.textContent = `${c.label}.`;
            const img = document.createElement('img');
            img.src = c.iconUrl;
            img.alt = `選択肢 ${c.label}`;
            img.className = 'quiz-text-choice-img';
            img.onerror = () => img.remove();
            div.append(num, img);
            if (isWrong) {
              const b = document.createElement('span');
              b.className = 'qv-wrong-badge';
              b.textContent = '❌ 味方誤答済';
              div.appendChild(b);
            }
            textChoicesEl.appendChild(div);
          });
        } else {
          snap.question.choices.forEach((choice, idx) => {
            const isWrong = myWrong.has(choice);
            const div = document.createElement('div');
            div.className = `quiz-text-choice-item${isWrong ? ' is-team-wrong' : ''}`;
            const sp = document.createElement('span');
            sp.textContent = `${idx + 1}. ${choice}`;
            div.appendChild(sp);
            if (isWrong) {
              const b = document.createElement('span');
              b.className = 'qv-wrong-badge';
              b.textContent = '❌ 味方誤答済';
              div.appendChild(b);
            }
            textChoicesEl.appendChild(div);
          });
        }
        textChoicesEl.classList.remove('hidden');
      } else {
        textChoicesEl.classList.add('hidden');
        textChoicesEl.classList.remove('is-namecard-preview-grid');
        textChoicesEl.innerHTML = '';
      }
    }

    const buzzArea = document.getElementById('qvBuzzArea');
    const readyArea = document.getElementById('qvReadyArea');
    const choicesArea = document.getElementById('qvChoicesArea');
    const statusMsg = document.getElementById('qvWaitStatusMsg');
    const specPanel = document.getElementById('qvSpectatorPanel');
    const resultBox = document.getElementById('qvRoundResultBox');

    buzzArea?.classList.add('hidden');
    readyArea?.classList.add('hidden');
    choicesArea?.classList.add('hidden');
    statusMsg?.classList.add('hidden');
    specPanel?.classList.add('hidden');
    resultBox?.classList.add('hidden');

    if (snap.phase !== 'answering_choices') {
      const cg = document.getElementById('qvChoicesGrid');
      if (cg) {
        cg.innerHTML = '';
        cg.dataset.renderedTag = '';
        cg.classList.remove('is-namecard-grid');
      }
    }

    const myTeam = snap.self?.teamIndex ?? -1;
    const isSpectator = Boolean(snap.self?.isSpectator);
    const myTeamEliminated = myTeam >= 0 && Boolean(snap.teams[myTeam]?.eliminated);
    const isSuddenExcluded = snap.isSuddenDeath && !snap.suddenDeathTeamIndices.includes(myTeam);
    const isMyTeamLocked = snap.lockedTeamIndex === myTeam;
    const isMyBuzz = !!snap.self?.isBuzzing;

    if (snap.phase === 'buzzing') {
      buzzArea?.classList.remove('hidden');
      const buzzBtn = document.getElementById('qvBuzzBtn');
      const buzzHint = document.getElementById('qvBuzzHint');
      const missPrefix = buildMissNoticeText(snap);

      if (buzzBtn && buzzHint) {
        if (myTeamEliminated) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}💀 ライフが0になったため脱落しました（観戦中）。`;
        } else if (isSpectator) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}👀 観戦中のため早押しできません。`;
        } else if (isSuddenExcluded) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}🔥 同点チーム同士のサドンデス決戦中です。`;
        } else if (isMyTeamLocked) {
          buzzBtn.disabled = true;
          buzzHint.textContent = `${missPrefix}あなたのチームはお手付き中です（別チームが誤答すると解除されます）。`;
        } else {
          buzzBtn.disabled = false;
          buzzHint.textContent = `${missPrefix}💡 分かったらボタンまたは Space キーで早押し！`;
        }
      }
    } else if (snap.phase === 'answering_ready') {
      if (isMyBuzz) {
        readyArea?.classList.remove('hidden');
        const rc = document.getElementById('qvReadyCountText');
        if (rc) rc.textContent = `${snap.remainingSeconds}秒後に自動で選択肢が表示されます`;
      } else if (statusMsg) {
        statusMsg.classList.remove('hidden');
        const bTeam = snap.teams[snap.buzzTeamIndex]?.name || '';
        const myRec = myTeam >= 0 ? snap.buzzRecordsByTeam?.[myTeam] : null;
        if (myRec && myRec.buzzPhaseId === snap.buzzPhaseId && !myRec.isWinner) {
          statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押し！ ／ ⏱ あなたのチーム: ${Number(myRec.timeSec).toFixed(2)}秒 (+${Number(myRec.diffSec).toFixed(2)}秒差)`;
        } else if (canSendLateBuzz(snap)) {
          statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押し！ （僅差で押した場合は Space またはここをタップで秒数差を計測）`;
        } else {
          statusMsg.textContent = `⚡ ${snap.buzzPlayerName}（${bTeam}）が早押ししました！解答準備中…`;
        }
      }
      if (isSpectator) renderSpectatorPanel(snap);
    } else if (snap.phase === 'answering_choices') {
      if (isMyBuzz) {
        choicesArea?.classList.remove('hidden');
        renderChoiceButtons(snap);
      } else if (statusMsg) {
        statusMsg.classList.remove('hidden');
        const bTeam = snap.teams[snap.buzzTeamIndex]?.name || '';
        statusMsg.textContent = `💭 ${snap.buzzPlayerName}（${bTeam}）が解答中…（選んだ選択肢は他チームには見えません）`;
      }
      if (isSpectator) renderSpectatorPanel(snap);
    } else if (snap.phase === 'round_result' && snap.roundResult && resultBox) {
      const rr = snap.roundResult;
      resultBox.classList.remove('hidden');
      const isWin = rr.reason === 'correct';
      resultBox.className = `quiz-feedback ${isWin ? 'correct' : 'wrong'}`;

      const timeStr = (isWin && rr.buzzTimeSec !== null && rr.buzzTimeSec !== undefined)
        ? `⚡ 早押しタイム: ${Number(rr.buzzTimeSec).toFixed(2)}秒`
        : '';

      let head = '⏰ 時間切れ！誰も早押ししませんでした。';
      if (isWin) {
        head = `⭕ ${rr.winnerName}（${rr.winnerTeamName}）が正解！`;
      } else if (rr.reason === 'elimination_end') {
        head = '💀 脱落チームが発生し、勝負が決着しました！';
      } else if (rr.reason === 'budget_exhausted') {
        head = '⌛ 制限時間終了！誰も正解できませんでした。';
      }

      const missHtml = (snap.spectatorMissLog && snap.spectatorMissLog.length > 0)
        ? `<div style="margin-top:.4rem; font-size:.82rem; opacity:.9;">${snap.spectatorMissLog.map(m =>
          `<div>❌ ${escapeHtml(m.playerName)}（${escapeHtml(m.teamName)}）: ${m.choice ? escapeHtml(m.choice) : '時間切れ'}</div>`
        ).join('')}</div>`
        : '';

      resultBox.innerHTML = `<strong>${escapeHtml(head)}</strong><br>
        正解：<b>${escapeHtml(rr.answer)}</b><br>
        ${escapeHtml(rr.explanation)}${timeStr ? `<br><span>${escapeHtml(timeStr)}</span>` : ''}
        ${missHtml}
        <div id="qvResultCountdown" style="margin-top:.5rem; font-size:.82rem; color:var(--accent); font-weight:700;">あと ${snap.remainingSeconds ?? 5} 秒で自動進行します…</div>`;
    }
  }

  function buildMissNoticeText(snap) {
    const act = snap.lastAction;
    if (!act || (act.type !== 'player_wrong' && act.type !== 'answer_timeout')) return '';
    const myTeam = snap.self?.teamIndex ?? -1;
    if (act.teamIndex === myTeam && (snap.myTeamWrongChoices || []).length > 0) {
      const lastW = snap.myTeamWrongChoices[snap.myTeamWrongChoices.length - 1];
      return `❌ ${act.playerName} が「${lastW}」を選んで不正解！ `;
    }
    return `❌ ${act.playerName} が不正解！ `;
  }

  function renderVersusMedia(snap) {
    const box = document.getElementById('qvMediaBox');
    if (!box) return;

    const media = snap.phase === 'round_result'
      ? (snap.roundResult?.media || snap.question?.media)
      : snap.question?.media;

    if (!media || (!media.imageUrl && !media.audioUrl && !media.videoUrl)) {
      if (currentMediaKey !== '') {
        stopVersusMedia();
        box.innerHTML = '';
        box.classList.add('hidden');
        currentMediaKey = '';
      }
      return;
    }

    const key = `${snap.roundNumber}|${media.imageUrl}|${media.audioUrl}|${media.videoUrl}`;
    if (currentMediaKey !== key) {
      stopVersusMedia();
      box.innerHTML = '';
      currentMediaKey = key;

      if (media.imageUrl) {
        const img = document.createElement('img');
        img.src = media.imageUrl;
        img.alt = '問題画像';
        img.id = 'qvMediaImg';
        img.className = `quiz-media-img${isNamecardUrl(media.imageUrl) ? ' is-namecard-img' : ''}`;
        img.onerror = () => img.remove();
        box.appendChild(img);
      }

      if (media.audioUrl) {
        const badge = document.createElement('span');
        badge.className = 'quiz-bgm-badge';
        badge.id = 'qvBgmBadge';
        badge.textContent = '🎶 BGM再生中（早押しで停止）';

        const audio = document.createElement('audio');
        audio.src = media.audioUrl;
        audio.controls = true;
        audio.className = 'quiz-media-audio';
        audio.id = 'qvMediaAudio';
        box.append(badge, audio);
      }

      if (media.videoUrl) {
        const video = document.createElement('video');
        video.src = media.videoUrl;
        video.controls = true;
        video.playsInline = true;
        video.className = 'quiz-media-video';
        video.id = 'qvMediaVideo';
        box.appendChild(video);
      }

      box.classList.remove('hidden');
    }

    const imgEl = document.getElementById('qvMediaImg');
    if (imgEl) {
      if (snap.question?.hiddenByRule && snap.phase !== 'round_result') {
        imgEl.classList.add('hidden');
      } else {
        imgEl.classList.remove('hidden');
      }
    }

    const audioEl = document.getElementById('qvMediaAudio');
    const bgmBadge = document.getElementById('qvBgmBadge');
    if (audioEl) {
      if (snap.phase === 'buzzing') {
        if (bgmBadge) bgmBadge.textContent = '🎶 BGM再生中（早押しで停止）';
        if (audioEl.paused) audioEl.play().catch(() => {});
      } else {
        if (bgmBadge) bgmBadge.textContent = '⏸ BGM停止中';
        if (!audioEl.paused) {
          try { audioEl.pause(); } catch (e) { /* noop */ }
        }
      }
    }
  }

  function stopVersusMedia() {
    const audio = document.getElementById('qvMediaAudio');
    if (audio) { try { audio.pause(); } catch (e) { /* noop */ } }
    const video = document.getElementById('qvMediaVideo');
    if (video) { try { video.pause(); } catch (e) { /* noop */ } }
  }

  function renderSpectatorPanel(snap) {
    const panel = document.getElementById('qvSpectatorPanel');
    const grid = document.getElementById('qvSpectatorChoicesGrid');
    const logEl = document.getElementById('qvSpectatorMissLog');
    if (!panel || !grid || !logEl) return;

    const items = (snap.question?.choiceDetails?.length)
      ? snap.question.choiceDetails
      : (snap.question?.choices || []).map(c => ({ label: c, iconUrl: '' }));

    const hasNamecard = items.some(c => isNamecardUrl(c.iconUrl));
    grid.classList.toggle('is-namecard-grid', hasNamecard);
    grid.innerHTML = '';
    items.forEach(c => {
      const div = document.createElement('div');
      div.className = 'quiz-choice-btn is-spectator-choice';
      if (c.iconUrl) {
        div.classList.add('has-icon');
        if (isNamecardUrl(c.iconUrl)) div.classList.add('is-namecard-choice');
        const img = document.createElement('img');
        img.src = c.iconUrl;
        img.alt = c.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => { img.remove(); div.classList.remove('has-icon', 'is-namecard-choice'); };
        div.appendChild(img);
      }
      const sp = document.createElement('span');
      sp.textContent = c.label;
      div.appendChild(sp);
      grid.appendChild(div);
    });

    const logs = snap.spectatorMissLog || [];
    logEl.innerHTML = logs.map(m =>
      `<div>❌ ${escapeHtml(m.playerName)}（${escapeHtml(m.teamName)}）が ${m.choice ? `「${escapeHtml(m.choice)}」を選んで` : ''}不正解</div>`
    ).join('');

    panel.classList.remove('hidden');
  }

  function renderChoiceButtons(snap) {
    const grid = document.getElementById('qvChoicesGrid');
    if (!grid) return;
    const wrongSet = new Set(snap.myTeamWrongChoices || []);
    const tag = `${snap.roundNumber}-${snap.buzzPlayerName}-${Array.from(wrongSet).join(',')}`;
    if (grid.dataset.renderedTag === tag && grid.children.length > 0) return;
    grid.dataset.renderedTag = tag;
    grid.innerHTML = '';

    const items = (snap.question?.choiceDetails?.length)
      ? snap.question.choiceDetails
      : (snap.question?.choices || []).map(c => ({ label: c, iconUrl: '' }));

    const hasNamecard = items.some(c => isNamecardUrl(c.iconUrl));
    grid.classList.toggle('is-namecard-grid', hasNamecard);

    items.forEach(c => {
      const isTeamWrong = wrongSet.has(c.label);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `quiz-choice-btn${isTeamWrong ? ' is-team-wrong' : ''}`;
      if (isTeamWrong) btn.disabled = true;

      if (c.iconUrl) {
        btn.classList.add('has-icon');
        if (isNamecardUrl(c.iconUrl)) btn.classList.add('is-namecard-choice');
        const img = document.createElement('img');
        img.src = c.iconUrl;
        img.alt = c.label;
        img.className = 'quiz-choice-icon';
        img.onerror = () => { img.remove(); btn.classList.remove('has-icon', 'is-namecard-choice'); };
        btn.appendChild(img);
      }

      const sp = document.createElement('span');
      sp.textContent = c.label;
      btn.appendChild(sp);

      if (isTeamWrong) {
        const badge = document.createElement('span');
        badge.className = 'qv-wrong-badge';
        badge.textContent = '❌ 誤答済';
        btn.appendChild(badge);
      } else {
        btn.onclick = async () => {
          grid.querySelectorAll('button').forEach(b => { b.disabled = true; });
          try {
            await window.QuizMultiplayer.submitAnswer(c.label);
          } catch (e) {
            showNotice(e.message, 'error');
          }
        };
      }
      grid.appendChild(btn);
    });
  }

  function startTypewriter(snap) {
    stopTypewriter();
    const qTextEl = document.getElementById('qvQuestionText');
    if (!qTextEl || !snap.question) return;

    const fullText = snap.question.question || '';
    const baseCount = snap.question.revealBaseCount || 1;
    const speed = snap.question.revealCharsPerSec || 9;
    const serverElapsedMs = snap.question.revealElapsedMs || 0;
    const clientStart = performance.now();

    const step = () => {
      const localElapsedMs = performance.now() - clientStart;
      const totalElapsedSec = (serverElapsedMs + localElapsedMs) / 1000;
      const count = Math.min(fullText.length, Math.max(1, baseCount + Math.floor(totalElapsedSec * speed)));
      qTextEl.textContent = fullText.slice(0, count);
      if (count < fullText.length) {
        typewriterRaf = requestAnimationFrame(step);
      } else {
        typewriterRaf = null;
      }
    };
    step();
  }

  function stopTypewriter() {
    if (typewriterRaf) {
      cancelAnimationFrame(typewriterRaf);
      typewriterRaf = null;
    }
  }

  function renderResult(snap) {
    const winTeam = snap.teams.find(t => t.index === snap.winnerTeamIndex);
    const titleEl = document.getElementById('qvFinalWinnerTitle');
    if (titleEl) {
      titleEl.textContent = winTeam ? `🏆 優勝：${winTeam.name}（${winTeam.score} pt）` : '🏁 試合終了';
      if (winTeam) titleEl.style.color = winTeam.color.hex;
    }

    const sortedTeams = [...snap.teams].sort((a, b) => {
      if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
      return b.score - a.score || a.index - b.index;
    });
    const rankBox = document.getElementById('qvFinalStandings');
    if (rankBox) {
      rankBox.innerHTML = '';
      sortedTeams.forEach((team, idx) => {
        const members = snap.players
          .filter(p => p.teamIndex === team.index)
          .sort((a, b) => b.score - a.score || b.correctCount - a.correctCount);

        const card = document.createElement('div');
        card.className = 'qv-result-team-card';
        card.style.borderLeft = `5px solid ${team.color.hex}`;

        const elimTag = team.eliminated ? ' 💀脱落' : '';
        const head = document.createElement('div');
        head.className = 'qv-result-team-head';
        head.innerHTML = `<span>${idx === 0 ? '👑' : `${idx + 1}位`} <strong>${escapeHtml(team.name)}</strong>${elimTag}</span>
          <strong>${team.score} pt</strong>`;

        const mList = document.createElement('div');
        mList.className = 'qv-result-members';
        members.forEach(m => {
          const row = document.createElement('div');
          row.className = 'qv-result-member-row';
          row.innerHTML = `<span>${escapeHtml(m.name)}${m.isSelf ? ' (あなた)' : ''}</span>
            <span><strong>${m.score} pt</strong>（⭕ ${m.correctCount}問 / ❌ ${m.missCount}回）</span>`;
          mList.appendChild(row);
        });

        card.append(head, mList);
        rankBox.appendChild(card);
      });
    }

    const histBox = document.getElementById('qvFinalHistory');
    if (histBox) {
      histBox.innerHTML = '';
      (snap.history || []).forEach(h => {
        const div = document.createElement('div');
        const ok = h.reason === 'correct';
        div.className = `quiz-history-item ${ok ? 'ok' : 'ng'}`;
        const tag = h.isSuddenDeath ? '[サドンデス] ' : '';
        const who = ok ? `⭕ ${h.winnerName}（${h.winnerTeamName}）` : '⏰ 正解者なし';
        const tStr = (ok && h.buzzTimeSec != null) ? ` / ⚡ ${Number(h.buzzTimeSec).toFixed(2)}秒` : '';
        div.innerHTML = `<b>Q${h.roundNumber}. ${tag}</b>${escapeHtml(h.question)}<br>
          <span>${escapeHtml(who)} / 正解: <b>${escapeHtml(h.answer)}</b>${escapeHtml(tStr)}</span>`;
        histBox.appendChild(div);
      });
    }

    const isHost = !!snap.self?.isHost;
    document.getElementById('qvBackLobbyBtn')?.classList.toggle('hidden', !isHost);
    document.getElementById('qvGuestResultWait')?.classList.toggle('hidden', isHost);
  }

  function appendStampAndRender(entry) {
    if (currentSnap && entry) {
      if (!Array.isArray(currentSnap.stamps)) currentSnap.stamps = [];
      currentSnap.stamps.push(entry);
      currentSnap.stamps = currentSnap.stamps.slice(-25);
    }
    renderStamps(currentSnap);
  }

  function renderStamps(snapArg) {
    const snap = snapArg || currentSnap;
    const timelines = document.querySelectorAll('.qv-stamp-timeline');
    if (!timelines.length || !snap) return;
    const recent = (snap.stamps || []).slice().reverse().slice(0, 12);
    timelines.forEach(timeline => {
      timeline.innerHTML = '';
      recent.forEach(st => {
        const item = document.createElement('div');
        item.className = 'stamp-timeline-item';
        item.textContent = `${st.playerName}（${st.teamName}）：${st.stamp}`;
        timeline.appendChild(item);
      });
    });
  }

  function buildShareText() {
    if (!currentSnap) return '';
    const sorted = [...currentSnap.teams].sort((a, b) => b.score - a.score);
    const lines = ['#GenshinGuesser 対抗早押しクイズ'];
    sorted.forEach((t, i) => {
      lines.push(`${i === 0 ? '👑' : `${i + 1}位`} ${t.name}: ${t.score}pt`);
    });
    lines.push('https://rakiku.github.io/Genshinguesser/guesser/quiz.html');
    return lines.join('\n');
  }

  function saveSessionKey(code, playerKey) {
    try { sessionStorage.setItem(LS_SESSION_PREFIX + code, playerKey); } catch (e) { /* noop */ }
  }

  function syncMuteButtons() {
    document.querySelectorAll('.qv-mute-btn').forEach(btn => {
      btn.textContent = isMuted ? '🔇 SE: OFF' : '🔊 SE: ON';
    });
  }

  function syncStreamerUI() {
    document.querySelectorAll('.qv-streamer-btn').forEach(btn => {
      btn.textContent = isStreamerMode ? '🎥 配信者モード: ON' : '🎥 配信者モード: OFF';
      btn.classList.toggle('active', isStreamerMode);
    });

    const codeBadge = document.getElementById('qvRoomCodeDisplay');
    if (codeBadge && currentSnap) {
      codeBadge.textContent = isStreamerMode ? '******' : currentSnap.roomCode;
    }

    const joinInput = document.getElementById('qvJoinCodeInput');
    if (joinInput) {
      joinInput.type = isStreamerMode ? 'password' : 'text';
    }
  }

  function showNotice(msg, type = 'error') {
    const el = document.getElementById('qvNoticeBox');
    if (!el) return;
    el.textContent = msg;
    el.className = `qv-notice ${type}`;
    el.classList.remove('hidden');
  }

  function clearNotice() {
    document.getElementById('qvNoticeBox')?.classList.add('hidden');
  }

  function flashBtn(id, text) {
    const btn = document.getElementById(id);
    if (!btn) return;
    const orig = btn.dataset.orig || btn.textContent;
    btn.dataset.orig = orig;
    btn.textContent = text;
    setTimeout(() => { btn.textContent = orig; }, 1600);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
})();
