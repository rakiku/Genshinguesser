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
let bgmList = [];           // [{ id, title, characterName, fileName, audioUrl, answer, acceptAnswers, dummyChoices, explanation }]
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

// ソロBGM制御タイマー
let soloBgmDelayTimer = null;
let soloBgmRoundToken = 0;

// GitHub同期設定
const GITHUB_OWNER = 'rakiku';
const GITHUB_REPO  = 'Genshinguesser';
const VARIETY_JSON_PATH = 'guesser/variety-quiz.json';
const NAMECARD_REPO_DIR = 'files/Characters_Namecard';
const BGM_REPO_DIR = 'files/Characters_BGM';
const LS_VARIETY_KEY = 'genshin-guesser-variety-quiz-v1';
const LS_NAMECARD_KEY = 'genshin-guesser-namecard-list-v1';
const LS_BGM_KEY = 'genshin-guesser-bgm-list-v1';
const ASSET_CACHE_MS = 10 * 60 * 1000;
const SOLO_BGM_DELAY_MS = 3000;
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
    loadBgmList(),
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
// バラエティ問題 & 名刺・BGMファイル一覧ロード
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

async function fetchRepoDirWithCache(repoDir, cacheKey) {
  let cachedItems = [];
  let cacheFresh = false;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        cachedItems = parsed.items;
        cacheFresh = (Date.now() - Number(parsed.fetchedAt || 0)) < ASSET_CACHE_MS;
      }
    }
  } catch (e) { /* noop */ }

  if (cacheFresh) {
    return cachedItems;
  }

  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${repoDir}`;
    const res = await fetch(apiUrl);
    if (res.ok) {
      const files = await res.json();
      if (Array.isArray(files)) {
        return { files, cachedItems };
      }
    }
  } catch (e) {
    console.warn(`${repoDir} の一覧取得に失敗しました:`, e);
  }

  return { files: null, cachedItems };
}

async function loadNamecardList() {
  const result = await fetchRepoDirWithCache(NAMECARD_REPO_DIR, LS_NAMECARD_KEY);
  if (Array.isArray(result)) {
    namecardList = result;
    return;
  }

  const { files, cachedItems } = result;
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

  if (cachedItems.length > 0) {
    namecardList = cachedItems;
  }
}

function parseBgmFileInfo(fileName) {
  const stripped = String(fileName || '').replace(/\.(mp3|ogg|wav|m4a|flac|webm)$/i, '').trim();
  if (!stripped) return null;
  const parts = stripped.split(/\s*[-–—_]\s*/).filter(Boolean);
  const answer = parts[0] || stripped;
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : stripped;
  return {
    title,
    answer,
  };
}

async function loadBgmList() {
  const result = await fetchRepoDirWithCache(BGM_REPO_DIR, LS_BGM_KEY);
  if (Array.isArray(result)) {
    bgmList = result;
    return;
  }

  const { files, cachedItems } = result;
  const chars = (typeof CHARACTERS !== 'undefined' && Array.isArray(CHARACTERS)) ? CHARACTERS : [];
  const charNames = chars.map(c => c && c.name).filter(Boolean);

  if (Array.isArray(files)) {
    const rawEntries = [];
    files.forEach(f => {
      if (!f || f.type === 'dir' || !f.name) return;
      if (!/\.(mp3|ogg|wav|m4a|flac|webm)$/i.test(f.name)) return;
      const parsed = parseBgmFileInfo(f.name);
      if (!parsed) return;
      rawEntries.push({
        id: `bgm_file_${f.name}`,
        title: parsed.title,
        answer: parsed.answer,
        fileName: f.name,
        audioUrl: `../${BGM_REPO_DIR}/${encodeURIComponent(f.name)}`,
      });
    });

    const candidateAnswers = [...new Set([
      ...rawEntries.map(x => x.answer),
      ...charNames,
    ])];

    const list = rawEntries.map(item => {
      const fallbackDummies = shuffleArray(candidateAnswers.filter(n => n !== item.answer)).slice(0, 3);
      return {
        ...item,
        question: 'このBGMのキャラクター・テーマ（解答）はどれ？',
        dummyChoices: fallbackDummies,
        explanation: `ファイル「${item.fileName}」の正解は「${item.answer}」です。`,
      };
    });

    if (list.length > 0) {
      bgmList = list;
      localStorage.setItem(LS_BGM_KEY, JSON.stringify({
        fetchedAt: Date.now(),
        items: list,
      }));
      return;
    }
  }

  if (cachedItems.length > 0) {
    bgmList = cachedItems;
  }
}

function katakanaToHiraganaLocal(src) {
  return String(src || '').replace(/[\u30a1-\u30f6]/g, m => String.fromCharCode(m.charCodeAt(0) - 0x60));
}

function rebuildVarietyHelpers() {
  readingMap = new Map();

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

  const map = new Map();
  for (const v of [...getExpandedVarietyQuestions(), ...bgmList]) {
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

function getBgmSourcePool() {
  const jsonBgm = getExpandedVarietyQuestions().filter(v => Boolean(v && v.audioUrl));
  const combined = [...bgmList, ...jsonBgm];
  const seen = new Set();
  return combined.filter(item => {
    const key = item.audioUrl || item.id;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  let dummies = (v.dummyChoices || []).filter(Boolean).slice(0, 3);
  if (targetKind === 'bgm' && dummies.length < 3) {
    const pool = getBgmSourcePool().map(x => x.answer).filter(a => a && a !== v.answer);
    for (const cand of shuffleArray(pool)) {
      if (!dummies.includes(cand)) dummies.push(cand);
      if (dummies.length >= 3) break;
    }
  }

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
    acceptAnswers: v.acceptAnswers || getCharAcceptAnswers(v.answer),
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
  if (quizKind === 'bgm') {
    return getBgmSourcePool();
  }
  return getExpandedVarietyQuestions();
}

function startQuizSession() {
  const pool = getSoloSourcePool();
  if (quizKind === 'variety' && pool.length === 0) {
    alert('バラエティクイズの問題がまだ登録されていません。');
    return;
  }
  if (quizKind === 'bgm' && pool.length === 0) {
    alert('BGMクイズ（音声付き問題）がまだ登録されていません。files/Characters_BGM/ に音声を追加するか、管理画面（🔐）から音声URL付きの問題を追加してください。');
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
  soloBgmRoundToken++;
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

function clearSoloBgmDelayTimer() {
  if (soloBgmDelayTimer) {
    clearTimeout(soloBgmDelayTimer);
    soloBgmDelayTimer = null;
  }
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
    const isBgmMode = quizKind === 'bgm';
    const badge = document.createElement('span');
    badge.className = 'quiz-bgm-badge';
    badge.id = 'soloBgmBadge';
    badge.textContent = isBgmMode ? '⏳ 3秒後にBGM再生開始…' : '🎶 BGM再生中';

    const audio = document.createElement('audio');
    audio.src = media.audioUrl;
    audio.controls = true;
    audio.loop = isBgmMode;
    audio.autoplay = !isBgmMode;
    audio.className = 'quiz-media-audio';
    audio.id = 'soloMediaAudio';
    box.append(badge, audio);

    if (isBgmMode) {
      const token = soloBgmRoundToken;
      soloBgmDelayTimer = setTimeout(() => {
        if (token !== soloBgmRoundToken) return;
        badge.textContent = '🎶 BGMループ再生中';
        audio.loop = true;
        audio.play().catch(() => {});
      }, SOLO_BGM_DELAY_MS);
    } else {
      audio.play().catch(() => {});
    }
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
  clearSoloBgmDelayTimer();
  const audio = document.getElementById('soloMediaAudio');
  if (audio) {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch (e) { /* noop */ }
  }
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
    stopSoloMedia();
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

  if (currentQuestion?.choiceDetails?.some(c => isNamecardUrl(c.iconUrl))) {
    trimmed = trimmed
      .replace(/[１２３４]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
      .replace(/番$/, '');
  }

  answeredCurrent = true;
  closeQuizSuggest();
  clearSoloBgmDelayTimer();

  const audio = document.getElementById('soloMediaAudio');
  if (audio) {
    if (quizKind === 'bgm') {
      audio.loop = true;
      if (audio.paused) audio.play().catch(() => {});
      const badge = document.getElementById('soloBgmBadge');
      if (badge) badge.textContent = '🎶 解説中もBGMループ再生中（「次の問題へ」まで継続）';
    } else {
      try { audio.pause(); } catch (e) { /* noop */ }
    }
  }
  const video = document.getElementById('soloMediaVideo');
  if (video) { try { video.pause(); } catch (e) { /* noop */ } }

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
window.getQuizBgmQuestions = () => getBgmSourcePool();
