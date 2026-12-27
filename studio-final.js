/* 완성본 (v341): 서버가 말맞춤 영상을 끝까지 만들고, 동심파괴는 올릴 글로 다듬는다. 대화로 고치고, 되돌리고, PC 폴더에 보관한다.
   - 밖으로 올리지 않는다. 올리기는 사람이 앱에서 누른다.
   - 클라우드(Supabase)는 잠깐 두는 곳. PC가 가져간 뒤 14일이 지난 것만 치운다. PC가 안 가져간 것은 지우지 않는다. */
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto"; import { spawn } from "node:child_process"; import { fileURLToPath } from "node:url";
import { installStudioStory } from "./studio-story.js";
const HERE = path.dirname(fileURLToPath(import.meta.url)), wait = ms => new Promise(r => setTimeout(r, ms));
const str = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const VOICES = { Gacrux: "성숙하고 또렷한 여성(기본)", Kore: "단단하고 또렷한 여성", Aoede: "가볍고 산뜻한 여성", Leda: "어리고 밝은 여성", Sulafat: "따뜻한 여성", Charon: "차분한 남성", Puck: "밝은 남성", Algieba: "부드러운 남성" };
const THEMES = { navy: "남색(기본)", green: "짙은 초록", wine: "와인색", black: "검정과 노랑" };
export function optsClean(o){
  const r = {}, n = (v, a, b) => Math.max(a, Math.min(b, +v)); o = o || {};
  if (VOICES[o.voice]) r.voice = o.voice; if (THEMES[o.theme]) r.theme = o.theme;
  if (o.rate != null && isFinite(+o.rate)) r.rate = n(o.rate, .9, 1.4); if (o.bgm != null && isFinite(+o.bgm)) r.bgm = n(o.bgm, 0, 1); if (o.scale != null && isFinite(+o.scale)) r.scale = n(o.scale, .8, 1.3);
  if (typeof o.presenter === "boolean") r.presenter = o.presenter; if (o.foot) r.foot = str(o.foot, 30);
  if (Array.isArray(o.heads)) r.heads = [0,1,2,3].map(i => str(o.heads[i], 20)); if (o.say && typeof o.say === "object") { r.say = {}; for (const k of ["question","answer","memory"]) if (o.say[k]) r.say[k] = str(o.say[k], 90); }
  return r;
}
export function cuesOf(t, o){
  const opt = String(t.key).split("/").map(z => z.trim()), say = o.say || {}, r = o.rate || 1.12, q = z => String(z || "").replace(/[‘’“”'"]/g, "");
  return [ { text: q(say.question || opt.join(", ") + ". 맞는 표현은 무엇일까요?"), at: .07, max: 2.85, rate: r, duck: 1 }, { text: "삼!", at: 3.1, max: .85 }, { text: "이!", at: 4.1, max: .85 }, { text: "일!", at: 5.1, max: .8 },
    { text: q(say.answer || "정답은, " + t.answer + "입니다. " + t.right), at: 6.15, max: 4.6, rate: r, duck: 1 }, { text: q(say.memory || t.memory), at: 11.08, max: 3.75, rate: r, duck: 1 } ];
}
export function captionOf(t){ const tag = String(t.key).split("/").map(z => "#" + z.replace(/\s/g, "")).join(" "); return t.key.split("/").join(" 와 ").replace(" 와 ", " / ") + ", 어느 쪽이 맞을까요?\n\n정답은 ‘" + t.answer + "’\n" + t.memory + "\n\n#맞춤법 #우리말 #말맞춤 " + tag + "\n(AI 진행자와 AI 음성으로 만들었어요)"; }

export function installStudioFinal(app, x){
  const { getDB, saveDB, ask, parse, hasAI, tts, store } = x, Q = () => getDB().studioQueue || [], byId = id => Q().find(q => q.id === id);
  let running = false, again = false;
  const RED = JSON.parse(fs.readFileSync(path.join(HERE, "studio-red.json"), "utf8"));   // 앱에 들어 있던 빨간 모자 조사 문서
  const topicOf = it => it.topic || (it.studio === "korean" ? x.find(it.key) : it.key === RED.key ? RED : null);
  const prepare = it => { if (it.studio === "korean" && topicOf(it)) it.video = { st: "wait", v: 1, tries: 0 }; if (it.studio === "dark" && topicOf(it)) it.article = { st: "wait", v: 1, tries: 0 }; };
  const slim = q => { const r = Object.assign({}, q); delete r.hist; r.canUndo = !!(q.hist || []).length; if (r.studio === "korean" && !r.topic) r.topic = topicOf(q) || undefined; if (r.studio === "korean" && r.topic) r.caption = captionOf(r.topic); if (r.story) r.story = story.slim(r.story); return r; };
  const story = installStudioStory(app, Object.assign({}, x, { topicOf, slim: q => slim(q) }));   // 동심파괴 영상(v348)

  async function voice(text, v, file){
    const key = "tts/" + crypto.createHash("sha1").update(v + "|" + text).digest("hex") + ".wav";
    const hit = await store.get(key).catch(() => null); if (hit && hit.length > 2000){ fs.writeFileSync(file, hit); return; }
    let last; for (let k = 0; k < 4; k++){ try { const b = Buffer.from(await tts(text, v), "base64"); fs.writeFileSync(file, b); store.put(key, b, "audio/wav").catch(() => {}); await wait(x.fast ? 1 : 1500); return; } catch (e) { last = e; if (!/quota|429|exhaust|rate|unavailable|overload|high demand|오디오 응답/i.test(String(e.message))) break; await wait(x.fast ? 1 : 25000 * (k + 1)); } }
    throw new Error("음성을 만들지 못했어요: " + String(last && last.message || last).slice(0, 160));
  }
  function render(job){ return new Promise((ok, no) => {
    const p = spawn("nice", ["-n", "15", process.execPath, "--max-old-space-size=48", path.join(HERE, "render", "kn-render.mjs"), job], { stdio: ["ignore", "pipe", "pipe"] });
    let o = "", e = ""; const t = setTimeout(() => { p.kill("SIGKILL"); e += "시간이 너무 오래 걸렸어요"; }, 15 * 60000); p.stdout.on("data", d => o += d); p.stderr.on("data", d => e += d); p.on("error", z => { clearTimeout(t); no(z); });
    p.on("close", c => { clearTimeout(t); const m = /DONE (\{.*\})/.exec(o); c === 0 && m ? ok(JSON.parse(m[1])) : no(new Error((e.replace(/^FAIL /, "") || "영상 프로그램이 멈췄어요(" + c + ")").slice(-300))); }); }); }
  async function makeVideo(it){
    const V = it.video, t = topicOf(it), o = optsClean(it.opts), dir = fs.mkdtempSync(path.join(os.tmpdir(), "kn-")); V.st = "making"; V.at = Date.now(); saveDB();
    try {
      const cues = cuesOf(t, o); for (let i = 0; i < cues.length; i++){ cues[i].file = path.join(dir, "c" + i + ".wav"); await voice(cues[i].text, o.voice || "Gacrux", cues[i].file); }
      const job = path.join(dir, "job.json"), out = path.join(dir, "out.mp4"), poster = path.join(dir, "cover.jpg"); fs.writeFileSync(job, JSON.stringify({ topic: t, opts: o, cues, out, poster }));
      const r = await render(job), base = "final/" + it.id + "_v" + V.v; await store.put(base + ".mp4", fs.readFileSync(out), "video/mp4"); await store.put(base + ".jpg", fs.readFileSync(poster), "image/jpeg");
      Object.assign(V, { st: "done", path: base + ".mp4", poster: base + ".jpg", size: r.size, sec: r.sec, doneAt: Date.now(), err: "", tries: 0 }); delete it.saved; console.log("완성 영상:", it.key, "v" + V.v, Math.round(r.size / 1e5) / 10 + "MB", r.sec + "초");
    } catch (e) { V.tries = (V.tries || 0) + 1; V.err = String(e.message || e); V.st = V.tries < 4 ? "wait" : "error"; V.next = Date.now() + 15 * 60000; console.warn("완성 영상 실패:", it.key, V.err); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); saveDB(); }
  }
  const DARK_RULE = "아래 [근거 문서]에 있는 사실만 쓴다. 없는 연도·이름·줄거리를 지어내지 않는다. 단정하지 말고 ‘~로 보인다’, ‘~라고 전한다’처럼 쓴다. 잔혹한 장면은 한두 마디로만 짚고 자세히 묘사하지 않는다. 다정하고 차분한 말투(해요체), 문단은 2~4문장으로 짧게. JSON만 출력한다.";
  const docOf = t => JSON.stringify({ 가설: t.thesis, 질문: t.question, 문서: t.researchDoc });
  async function makeArticle(it){
    const A = it.article; A.st = "making"; saveDB();
    try {
      const j = parse(await ask("너는 옛이야기 칼럼을 쓰는 작가다. " + DARK_RULE, "[이야기] " + it.key + "\n블로그에 바로 올릴 글을 써라. 제목은 28자 안팎으로 궁금하게, 과장 없이. 본문 900~1400자: 익숙한 기억 → 낯선 장면 → 옛 판본 비교 → 반대로 볼 점 → 남는 질문. 영어 원문 인용은 넣지 않는다.\n{\"title\":\"\",\"body\":\"문단 사이는 \\n\\n\",\"tags\":[\"5개 안팎\"]}\n\n[근거 문서]\n" + docOf(topicOf(it)), 4000), null);
      if (!j || !j.title || String(j.body || "").length < 500) throw new Error("글이 너무 짧거나 형식이 깨졌어요");
      Object.assign(A, { st: "done", title: str(j.title, 60), body: String(j.body).trim().slice(0, 6000), tags: (Array.isArray(j.tags) ? j.tags : []).slice(0, 8).map(z => str(z, 20).replace(/^#/, "")), sources: topicOf(it).researchDoc.sources, doneAt: Date.now(), err: "", tries: 0 }); delete it.saved; console.log("완성 글:", it.key, A.title);
    } catch (e) { A.tries = (A.tries || 0) + 1; A.err = String(e.message || e); A.st = A.tries < 4 ? "wait" : "error"; A.next = Date.now() + 15 * 60000; console.warn("완성 글 실패:", it.key, A.err); }
    saveDB();
  }
  const say = (it, who, text) => { it.chat = (it.chat || []).concat({ who, text: String(text).slice(0, 1200), at: Date.now() }).slice(-30); };
  const snap = it => { it.hist = (it.hist || []).concat({ key: it.key, topic: it.topic, opts: it.opts, video: it.video && Object.assign({}, it.video), article: it.article && Object.assign({}, it.article), warn: it.warn }).slice(-5); };
  async function revise(it){
    const text = it.askNow, talk = (it.chat || []).slice(-9, -1).map(c => (c.who === "me" ? "사장님: " : "너: ") + c.text).join("\n");
    try {
      if (it.studio === "korean"){
        const t = topicOf(it), sys = "너는 15초 맞춤법 영상을 고치는 편집자다. 사장님 말에서 바꾸라는 것만 바꾼다. 표준국어대사전에 맞는 것만 쓴다. 할 수 없는 것은 할 수 없다고 reply에 솔직히 쓰고 set은 비운다. JSON만 출력한다.";
        const spec = "[바꿀 수 있는 것]\nwrong·right(예문), scene(첫 화면 상황 한 문장), memory(기억법 한 문장 40자 이내)\nopts.voice: " + JSON.stringify(VOICES) + "\nopts.rate: 말 빠르기 0.9~1.4(지금 " + ((it.opts || {}).rate || 1.12) + ", 천천히는 낮게)\nopts.bgm: 배경음 0~1(지금 " + ((it.opts || {}).bgm ?? .5) + ")\nopts.theme: " + JSON.stringify(THEMES) + "\nopts.scale: 글자 크기 0.8~1.3(지금 " + ((it.opts || {}).scale || 1) + ")\nopts.heads: 장면 제목 4개 배열, opts.foot: 마지막 아래 문구, opts.presenter: 진행자 보이기 true/false\nopts.say: {question, answer, memory} 화면 글은 두고 읽는 말만 바꿀 때(발음이 이상할 때 소리 나는 대로)\nnewTopic: true 면 아예 다른 소재로 바꾼다\n[할 수 없는 것] 길이 15초 바꾸기, 진행자 얼굴·동작 바꾸기, 실제 촬영 영상 넣기, 다른 음악\n맞춤법 정답(answer)이 틀렸다고 하면 스스로 확인해서 정말 틀렸을 때만 newTopic을 쓴다.";
        const j = parse(await ask(sys, spec + "\n\n[지금 내용] " + JSON.stringify({ key: t.key, answer: t.answer, wrong: t.wrong, right: t.right, scene: t.scene, memory: t.memory, opts: it.opts || {} }) + (talk ? "\n[앞선 대화]\n" + talk : "") + "\n[사장님 말] " + text + '\n\n{"reply":"무엇을 바꿨는지 해요체 한두 문장","set":{바꿀 것만},"newTopic":false}', 1500), null);
        if (!j || !j.reply) throw new Error("답을 알아듣지 못했어요");
        const set = j.set && typeof j.set === "object" ? j.set : {}, nt = Object.assign({}, t); let fact = false, touched = false, reply = str(j.reply, 500);
        if (j.newTopic === true || set.newTopic === true){ snap(it); const n = await x.nextTopic(); it.key = n.key; it.topic = n; it.opts = optsClean(it.opts); if (it.opts.say) delete it.opts.say; it.warn = false; touched = true; reply += " 새 소재는 ‘" + n.key + "’예요."; }
        else {
          for (const [k, n] of [["wrong", 40], ["right", 40], ["scene", 50], ["memory", 60]]) if (set[k] && str(set[k], n) !== t[k]){ nt[k] = str(set[k], n); touched = true; if (k !== "scene") fact = true; }
          const o = set.opts || {}; const cand = optsClean(Object.assign({}, it.opts || {}, o, o.say ? { say: Object.assign({}, (it.opts || {}).say, o.say) } : {})); if (JSON.stringify(cand) !== JSON.stringify(optsClean(it.opts))) touched = true;
          if (nt.memory !== t.memory && cand.say && !((o.say || {}).memory)) delete cand.say.memory;
          if (touched){ snap(it); it.topic = nt; it.opts = cand; }
          if (fact){ const v = String(await ask("너는 국립국어원 규범을 잘 아는 교열 기자다.", "아래가 모두 맞으면 '맞음', 하나라도 의심되면 '의심: 이유'로만 답하라.\n표현: " + nt.key + "\n맞는 표현: " + nt.answer + "\n틀린 예: " + nt.wrong + "\n맞는 예: " + nt.right + "\n설명: " + nt.memory, 200).catch(() => "맞음")); it.warn = /의심/.test(v); if (it.warn) reply += " 그런데 이 내용은 확실하지 않아요. 올리기 전에 사전에서 확인해 주세요. (" + str(v.replace(/^.*?의심:?/, ""), 120) + ")"; }
        }
        if (touched){ it.video = { st: "wait", v: (it.video && it.video.v || 1) + 1, tries: 0 }; reply += " 영상을 다시 만들고 있어요. 2~4분 걸려요."; }
        say(it, "ai", reply);
      } else {
        const A = it.article; if (!A || A.st !== "done") throw new Error("아직 글이 완성되지 않았어요");
        const j = parse(await ask("너는 옛이야기 칼럼을 고치는 편집자다. 사장님 말에서 바꾸라는 것만 바꾸고 나머지는 그대로 둔다. " + DARK_RULE + " 근거 문서에 없는 사실을 넣어 달라고 하면 넣지 않고 reply에 이유를 쓴다.", "[지금 제목] " + A.title + "\n[지금 글]\n" + A.body + (talk ? "\n[앞선 대화]\n" + talk : "") + "\n[사장님 말] " + text + "\n\n{\"reply\":\"무엇을 바꿨는지 해요체 한두 문장\",\"title\":\"\",\"body\":\"고친 전체 글(바꿀 게 없으면 빈칸)\"}\n\n[근거 문서]\n" + docOf(topicOf(it)), 4500), null);
        if (!j || !j.reply) throw new Error("답을 알아듣지 못했어요");
        const nb = String(j.body || "").trim(), title = str(j.title, 60) || A.title;
        if ((nb.length > 150 && nb !== A.body) || title !== A.title){ snap(it); it.article = Object.assign({}, A, { title, body: nb.length > 150 ? nb.slice(0, 6000) : A.body, v: (A.v || 1) + 1, doneAt: Date.now() }); delete it.saved; }
        say(it, "ai", str(j.reply, 700));
      }
    } catch (e) { say(it, "ai", "지금은 고치지 못했어요. " + str(e.message || e, 200) + " 잠시 뒤 다시 말해 주세요."); }
    delete it.askNow; saveDB();
  }
  async function sweep(){   // PC가 가져간 지 14일 지난 클라우드 파일만 치운다
    const old = Q().filter(q => q.video && q.video.path && q.saved && q.saved.v === q.video.v && Date.now() - Math.max(q.saved.at, q.backAt ? q.backAt - 11 * 864e5 : 0) > 14 * 864e5).slice(0, 5);   // PC에서 다시 불러온 것은 3일 뒤 치운다
    for (const q of old){ const f = [q.video.path].concat((q.hist || []).flatMap(h => h.video && h.video.path ? [h.video.path] : [])); await store.del([...new Set(f)]); q.video.onPc = true; delete q.video.path; q.hist = []; saveDB(); }
  }
  async function kick(){
    if (running){ again = true; return; } running = true;
    try { do { again = false; let it;
      while ((it = Q().find(q => q.askNow))) await revise(it);
      const now = Date.now(), ready = z => z && z.st === "wait" && !(z.tries && z.next > now), live = Q().filter(q => q.status !== "completed" && q.status !== "duplicate").reverse();
      if (hasAI() && (it = live.find(q => ready(q.article)))){ await makeArticle(it); again = true; }
      else if (hasAI() && (it = live.find(q => ready(q.video)))){ await makeVideo(it); again = true; }
    } while (again); await sweep().catch(e => console.warn("보관 정리:", String(e.message || e))); }
    catch (e) { console.error("완성본 작업 예외:", String(e.message || e)); } finally { running = false; }
  }
  setTimeout(() => { for (const q of Q()){ for (const z of [q.video, q.article]) if (z && z.st === "making") z.st = "wait"; if (q.status !== "completed" && q.status !== "duplicate" && !q.video && !q.article) prepare(q); } kick(); }, (+x.bootMs || 45000) + 3000); setInterval(kick, 4 * 60000);

  const linkOf = async p => p ? await store.sign(p, 7 * 86400) : "";   // 링크는 7일 동안 열린다
  const withPoster = async a => { const V = q => q.studio === "dark" ? q.story && q.story.video : q.video, ps = a.map(q => (V(q) || {}).poster).filter(Boolean), m = ps.length ? await store.signMany(ps, 7 * 86400).catch(() => ({})) : {}; return a.map(q => Object.assign(slim(q), V(q) && m[V(q).poster] ? { posterUrl: m[V(q).poster] } : {})); };
  app.get("/api/final/list", async (req, res) => res.json({ ok: true, items: await withPoster(Q().filter(q => q.status !== "duplicate" && (q.video || q.article)).slice(-80).reverse()), pc: getDB().pcHelper || null, board: story.board() }));
  app.post("/api/final/link", async (req, res) => { try { const q = byId((req.body || {}).id); if (!q || !q.video || !q.video.path) {   // 클라우드에서 치운 옛 영상: PC에 잠깐 올려 달라고 부탁한다
    if (!q || !q.video || !q.video.onPc) return res.json({ ok: false }); q.want = Date.now(); saveDB(); const pc = getDB().pcHelper; return res.json({ ok: false, onPc: true, pcAlive: !!pc && Date.now() - pc.at < 5 * 60000 }); } res.json({ ok: true, video: await linkOf(q.video.path), poster: await linkOf(q.video.poster), v: q.video.v }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  app.post("/api/final/revise", (req, res) => { const b = req.body || {}, q = byId(b.id), text = String(b.text || "").trim().slice(0, 800); if (!q || !text) return res.status(400).json({ ok: false, error: "고칠 내용을 적어 주세요" }); if (!hasAI()) return res.status(400).json({ ok: false, error: "AI 열쇠가 없어서 고칠 수 없어요" }); if (q.askNow) return res.json({ ok: false, error: "앞에 말한 것을 고치는 중이에요" }); say(q, "me", text); q.askNow = text; saveDB(); res.json({ ok: true, item: slim(q) }); kick(); });
  app.post("/api/final/undo", (req, res) => { const q = byId((req.body || {}).id), h = q && (q.hist || []).pop(); if (!h) return res.json({ ok: false, error: "되돌릴 것이 없어요" }); const v = Math.max((q.video || {}).v || 0, (h.video || {}).v || 0); Object.assign(q, { key: h.key, topic: h.topic, opts: h.opts, warn: h.warn }); if (h.article) q.article = h.article; if (h.video){ q.video = h.video; if (!h.video.path) q.video = { st: "wait", v: v + 1, tries: 0 }; } delete q.saved; say(q, "ai", "바로 전 것으로 되돌렸어요."); saveDB(); res.json({ ok: true, item: slim(q) }); kick(); });
  app.post("/api/final/retry", (req, res) => { const q = byId((req.body || {}).id); if (!q) return res.json({ ok: false }); for (const z of [q.video, q.article]) if (z && z.st !== "done" && z.st !== "making") Object.assign(z, { st: "wait", tries: 0, next: 0, err: "" }); saveDB(); res.json({ ok: true, item: slim(q) }); kick(); });
  // PC 도우미: 아직 안 가져간 완성본 목록을 받고, 저장했다고 알려 준다
  app.post("/api/pc/list", async (req, res) => { try {
    const b = req.body || {}; getDB().pcHelper = Object.assign({}, getDB().pcHelper, { at: Date.now(), name: str(b.name, 40), folder: str(b.folder, 160) }); const make = story.pcMake(b); saveDB(); const out = [];
    for (const q of Q().filter(q => q.status !== "duplicate" && !q.askNow)){
      if (q.video && q.video.st === "done" && q.video.path && !(q.saved && q.saved.v === q.video.v)) out.push({ id: q.id, v: q.video.v, day: q.day, kind: "말맞춤", name: q.key, url: await linkOf(q.video.path), ext: "mp4", text: captionOf(topicOf(q)) });
      if (q.article && q.article.st === "done" && !(q.saved && q.saved.v === q.article.v)) out.push({ id: q.id, v: q.article.v, day: q.day, kind: "동심파괴", name: q.key, url: "", ext: "", text: q.article.title + "\r\n\r\n" + q.article.body.replace(/\r?\n/g, "\r\n") + "\r\n\r\n" + (q.article.tags || []).map(z => "#" + z).join(" ") + "\r\n\r\n참고한 자료\r\n" + (q.article.sources || []).join("\r\n") });
      if (out.length >= 20) break; }
    if (x.pcMore) out.push(...await x.pcMore().catch(() => []));
    const want = []; for (const q of Q().filter(q => q.want && q.video && q.video.onPc && q.saved).slice(0, 5)){ const p = "final/" + q.id + "_v" + q.saved.v + ".mp4"; want.push({ id: q.id, v: q.saved.v, put: await store.signPut(p) }); }
    want.push(...await story.pcWant().catch(() => []));
    res.json({ ok: true, items: out, want, make, read: x.pcJobs && /read/.test(b.can || "") ? x.pcJobs() : [] }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  app.post("/api/pc/read", async (req, res) => { try { res.json({ ok: !!(x.pcRead && await x.pcRead(req.body || {})) }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  app.post("/api/pc/saved", (req, res) => { const b = req.body || {}; if (x.pcMoreSaved && x.pcMoreSaved(String(b.id || ""))) return res.json({ ok: true }); const q = byId(b.id); if (!q) return res.json({ ok: false }); q.saved = { v: +b.v || 1, at: Date.now() }; saveDB(); res.json({ ok: true }); });
  app.post("/api/pc/back", async (req, res) => { const b = req.body || {}, sb = await story.pcBack(b); if (sb) return res.json(sb); const q = byId(b.id); if (!q || !q.want || !q.video || !q.saved) return res.json({ ok: false }); if (b.missing){ delete q.want; q.video.lost = true; saveDB(); return res.json({ ok: true }); }
    const p = "final/" + q.id + "_v" + q.saved.v + ".mp4"; if (!(await store.has(p))) return res.json({ ok: false }); q.video.path = p; delete q.video.onPc; delete q.video.lost; delete q.want; q.backAt = Date.now(); saveDB(); res.json({ ok: true }); });
  // 80개가 넘어 표로 옮겨진 옛 완성본도 날짜별로 보여준다
  app.get("/api/final/old", async (req, res) => { try { const rows = await x.oldItems(Math.max(0, +req.query.skip || 0)); res.json({ ok: true, items: await withPoster(rows.filter(q => q && (q.video || q.article))) }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  app.post("/api/final/pull", async (req, res) => { try { const id = String((req.body || {}).id || ""); if (!byId(id)){ const o = await x.oldItem(id); if (!o) return res.json({ ok: false }); getDB().studioQueue.unshift(o); saveDB(); } res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  return { prepare, slim, story, kick: () => { kick(); story.kick(); } };
}
