// Chạy: node server.js  (Node 18 trở lên, không cần cài thư viện)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const PASS = process.env.ADMIN_PASS || crypto.randomBytes(5).toString('hex');
const FILE = path.join(__dirname, 'data.json');
const uid = () => crypto.randomBytes(8).toString('hex');
const pin6 = () => String(crypto.randomInt(100000, 1000000));
const COLS = ['classes', 'students', 'questions', 'exams', 'attempts', 'courses', 'contents'];

// Có 2 biến UPSTASH_... thì lưu dữ liệu trên Upstash, không thì lưu vào data.json
const URL_ = process.env.UPSTASH_REDIS_REST_URL, KEY = process.env.UPSTASH_REDIS_REST_TOKEN;
async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + KEY }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(15000) });
  const j = await r.json(); if (!r.ok || j.error) throw Error('Upstash: ' + (j.error || r.status));
  return j.result;
}
let db = { sessions: {} };
async function load() {
  // Đọc lỗi thì dừng hẳn, để không ghi đè dữ liệu cũ bằng dữ liệu trống
  const raw = URL_ ? await redis(['GET', 'sudb']) : fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : null;
  if (raw) { db = JSON.parse(raw); return; }
  COLS.forEach(c => db[c] = []);
  [['Ai lãnh đạo trận Bạch Đằng năm 938?', 'Ngô Quyền', 'Lê Hoàn', 'Trần Hưng Đạo', 'Lý Thường Kiệt'],
   ['Lý Công Uẩn dời đô ra Thăng Long năm nào?', '1010', '968', '1054', '1225'],
   ['Người lãnh đạo khởi nghĩa Lam Sơn là ai?', 'Lê Lợi', 'Quang Trung', 'Mai Thúc Loan', 'Phùng Hưng'],
   ['Tuyên ngôn Độc lập được đọc vào ngày nào?', '2/9/1945', '19/8/1945', '30/4/1975', '7/5/1954'],
   ['Chiến dịch Điện Biên Phủ thắng lợi ngày nào?', '7/5/1954', '21/7/1954', '22/12/1944', '27/1/1973']
  ].forEach(([text, ...options]) => db.questions.push({ id: uid(), topic: 'Lịch sử Việt Nam', text, options, answer: 0 }));
}
async function write() {
  const json = JSON.stringify(db);
  if (URL_) return redis(['SET', 'sudb', json]);
  fs.writeFileSync(FILE + '.tmp', json); fs.renameSync(FILE + '.tmp', FILE);
}
let timer, chain = Promise.resolve();
const flush = () => chain = chain.then(write).catch(e => { console.error(e.message); save(); });
const save = () => { if (!timer) timer = setTimeout(() => { timer = null; flush(); }, 2000); };
['SIGINT', 'SIGTERM'].forEach(s => process.on(s, async () => { await flush(); process.exit(); }));

const need = (ok, msg) => { if (!ok) throw Error(msg); };
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (topic, n) => shuffle(db.questions.filter(q => !topic || q.topic === topic)).slice(0, n);
const fails = {};
function guard(key, ok, msg) {
  const f = fails[key] && Date.now() - fails[key].t < 60000 ? fails[key] : { n: 0, t: Date.now() };
  need(f.n < 8, 'Sai quá nhiều lần, hãy chờ 1 phút');
  if (!ok) { f.n++; fails[key] = f; need(false, msg); }
}
const rooms = {};
function liveView(r, sid) {
  const q = r.qs[r.i], left = q ? Math.max(0, Math.ceil(r.sec - (Date.now() - r.t0) / 1000)) : 0;
  const me = r.players[sid];
  return {
    pin: r.pin, i: r.i, total: r.qs.length, left, count: Object.keys(r.players).length,
    q: q && { text: q.text, options: q.options, answer: left ? null : q.answer },
    answered: !!me && me.last === r.i, score: me ? me.score : 0,
    top: left ? [] : Object.values(r.players).sort((a, b) => b.score - a.score).slice(0, 10).map(p => ({ name: p.name, score: p.score }))
  };
}

const nm = n => String(n ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 60);
const hash = (cid, p) => crypto.createHash('sha256').update(cid + p).digest('hex');
function parseText(text) {
  return String(text).normalize('NFC').split(/^\s*Câu\s*\d+\s*[:.]/im).map((block, k) => {
    const options = [], head = []; let answer = -1;
    block.split('\n').map(l => l.trim()).filter(Boolean).forEach(l => {
      const parts = /^\*?\s*A\s*[.)]/.test(l) ? l.split(/(?:\t|\s{2,})\s*(?=\*?\s*[BCD]\s*[.)])/) : [l];
      parts.forEach(p => {
        const m = p.trim().match(/^(\*?)\s*[A-D]\s*[.)]\s*(.+)/);
        if (m) { if (m[1]) answer = options.length; options.push(m[2].trim()); }
        else if (!options.length) head.push(p);
      });
    });
    return { no: k, text: head.join(' '), options, answer };
  }).slice(1);
}

const teacher = {
  importStudents({ classId, list }) {
    need(db.classes.some(c => c.id === classId), 'Hãy tạo và chọn lớp');
    let added = 0, updated = 0;
    for (const r of list || []) {
      const name = nm(r.name), pin = String(r.pin || '');
      if (!name) continue;
      need(!pin || /^\d{4}$/.test(pin), 'PIN của ' + name + ' phải gồm 4 chữ số');
      let s = db.students.find(s => s.classId === classId && nm(s.name).toLowerCase() === name.toLowerCase());
      if (!s) { s = { id: uid(), classId, name, secret: '' }; db.students.push(s); added++; }
      else if (pin) updated++;
      if (pin) s.secret = hash(classId, pin);
    }
    save(); return { added, updated };
  },
  importQuestions({ text, rows, topic, exam }) {
    const all = rows || parseText(text), bad = [], good = [];
    all.forEach((q, k) => {
      if (q.text && q.options?.length >= 2 && q.options[q.answer]) good.push({ id: uid(), topic: q.topic || topic || 'Chung', text: q.text, options: q.options, answer: q.answer });
      else bad.push(q.no || k + 1);
    });
    need(good.length, 'Không đọc được câu nào. Kiểm tra mẫu file và đáp án đúng');
    if (exam) {
      need(!bad.length, 'Chưa tạo đề. Cần sửa câu thứ: ' + bad.join(', '));
      need(db.classes.some(c => c.id === exam.classId), 'Hãy tạo và chọn lớp');
      db.exams.push({ ...exam, id: uid(), qs: good });
    }
    db.questions.push(...good); save();
    return { n: good.length, bad };
  },
  data: () => ({ ...db, sessions: undefined, students: db.students.map(({ secret, ...s }) => s) }),
  add({ col, item }) {
    need(['classes', 'questions', 'exams', 'courses', 'contents'].includes(col), 'Mục không hợp lệ');
    const x = { ...item, id: uid() };
    if (col === 'classes') x.code = pin6();
    if (col === 'questions') need(x.text && x.options?.length >= 2 && x.options[x.answer] !== undefined, 'Câu hỏi thiếu nội dung hoặc đáp án');
    if (col === 'exams') {
      x.qs = pick(x.topic, +x.n || 10);
      need(x.qs.length, 'Ngân hàng chưa có câu hỏi phù hợp');
      need(db.classes.some(c => c.id === x.classId), 'Hãy tạo và chọn lớp');
    }
    db[col].push(x); save();
  },
  del({ col, id }) {
    need(COLS.includes(col), 'Mục không hợp lệ');
    db[col] = db[col].filter(x => x.id !== id); save();
  },
  liveNew({ topic, n, sec }) {
    const qs = pick(topic, +n || 10); need(qs.length, 'Không có câu hỏi');
    let pin; do pin = pin6(); while (rooms[pin]);
    rooms[pin] = { pin, qs, sec: Math.max(5, +sec || 20), i: -1, t0: 0, players: {} };
    return liveView(rooms[pin]);
  },
  liveState({ pin }) { need(rooms[pin], 'Phòng đã đóng'); return liveView(rooms[pin]); },
  liveNext({ pin }) {
    const r = rooms[pin]; need(r, 'Phòng đã đóng');
    if (r.i < r.qs.length) { r.i++; r.t0 = Date.now(); }
    return liveView(r);
  }
};

const student = {
  home(_, me) {
    const mine = x => !x.classId || x.classId === me.classId;
    return {
      name: me.name,
      exams: db.exams.filter(mine).map(e => {
        const a = db.attempts.find(a => a.exam === e.id && a.student === me.id);
        return { id: e.id, title: e.title, type: e.type, minutes: e.minutes, n: e.qs.length, done: !!a?.done, score: a?.score };
      }),
      courses: db.courses.filter(mine), contents: db.contents.filter(mine)
    };
  },
  start({ id }, me) {
    const e = db.exams.find(e => e.id === id && e.classId === me.classId); need(e, 'Không tìm thấy đề');
    let a = db.attempts.find(a => a.exam === id && a.student === me.id);
    if (a?.done) {
      need(e.type === 'homework', 'Bạn đã nộp đề thi này');
      db.attempts = db.attempts.filter(x => x !== a); a = null;
    }
    if (!a) { a = { id: uid(), exam: id, student: me.id, order: shuffle(e.qs.map(q => q.id)), start: Date.now() }; db.attempts.push(a); save(); }
    return {
      id, title: e.title,
      left: e.type === 'exam' ? Math.max(0, Math.round(e.minutes * 60 - (Date.now() - a.start) / 1000)) : null,
      qs: a.order.map(i => e.qs.find(q => q.id === i)).map(({ id, text, options }) => ({ id, text, options }))
    };
  },
  submit({ id, answers = {}, away }, me) {
    const e = db.exams.find(e => e.id === id), a = db.attempts.find(a => a.exam === id && a.student === me.id);
    need(e && a, 'Chưa bắt đầu làm bài');
    if (!a.done) {
      const right = e.qs.filter(q => answers[q.id] === q.answer).length;
      Object.assign(a, { done: Date.now(), answers, away: +away || 0, score: Math.round(right / e.qs.length * 100) / 10,
        late: e.type === 'exam' && Date.now() - a.start > (e.minutes * 60 + 60) * 1000 });
      save();
    }
    return { score: a.score, review: e.type === 'homework' ? e.qs.map(q => ({ text: q.text, right: q.options[q.answer], ok: a.answers[q.id] === q.answer })) : null };
  },
  liveJoin({ pin }, me) {
    const r = rooms[pin]; need(r, 'Mã phòng không đúng');
    r.players[me.id] ||= { name: me.name, score: 0, last: -1 };
    return liveView(r, me.id);
  },
  liveState({ pin }, me) { need(rooms[pin], 'Phòng đã đóng'); return liveView(rooms[pin], me.id); },
  liveAns({ pin, i, choice }, me) {
    const r = rooms[pin], p = r?.players[me.id]; need(p, 'Bạn chưa vào phòng');
    const left = r.sec - (Date.now() - r.t0) / 1000;
    if (i === r.i && r.qs[i] && p.last !== i && left > 0) {
      p.last = i;
      if (choice === r.qs[i].answer) p.score += 500 + Math.round(500 * left / r.sec);
    }
    return liveView(r, me.id);
  }
};

function handle(b, ip) {
  if (b.a === 'login') {
    guard('gv' + ip, b.pass === PASS, 'Sai mật khẩu');
    const token = uid(); db.sessions[token] = { role: 'teacher' }; save(); return { token, role: 'teacher' };
  }
  if (b.a === 'join') {
    const c = db.classes.find(c => c.code === String(b.code).trim()); need(c, 'Mã lớp không đúng');
    const name = nm(b.name); need(name && /^\d{4}$/.test(b.pin), 'Nhập họ tên và mã PIN 4 số');
    const secret = hash(c.id, b.pin);
    let s = db.students.find(s => s.classId === c.id && nm(s.name).toLowerCase() === name.toLowerCase());
    if (!s) { s = { id: uid(), classId: c.id, name, secret }; db.students.push(s); }
    if (!s.secret) { s.secret = secret; save(); }
    guard(c.id + name.toLowerCase(), s.secret === secret, 'Sai mã PIN');
    const token = uid(); db.sessions[token] = { role: 'student', id: s.id }; save(); return { token, role: 'student' };
  }
  const ses = db.sessions[b.token];
  const me = ses?.role === 'student' && db.students.find(s => s.id === ses.id);
  need(ses && (ses.role === 'teacher' || me), 'Hãy đăng nhập lại');
  const set = me ? student : teacher;
  need(Object.hasOwn(set, b.a), 'Không có quyền');
  return set[b.a](b, me) || {};
}

load().then(() => http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }
  const chunks = []; let size = 0;
  req.on('data', d => { size += d.length; if (size > 1e6) req.destroy(); else chunks.push(d); });
  req.on('end', () => {
    let code = 200, out;
    try { out = handle(JSON.parse(Buffer.concat(chunks)), req.socket.remoteAddress); }
    catch (e) { code = 400; out = { error: e.message }; }
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
  });
}).listen(PORT, () => console.log(`Mở http://localhost:${PORT}\nMật khẩu giáo viên: ${PASS}`)))
  .catch(e => { console.error(e.message); process.exit(1); });
