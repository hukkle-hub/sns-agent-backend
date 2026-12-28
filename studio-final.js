/* 완성본 (v341): 서버가 말맞춤 영상을 끝까지 만들고, 동심파괴는 올릴 글로 다듬는다. 대화로 고치고, 되돌리고, PC 폴더에 보관한다.
   - 밖으로 올리지 않는다. 올리기는 사람이 앱에서 누른다.
   - 클라우드(Supabase)는 잠깐 두는 곳. PC가 가져간 뒤 14일이 지난 것만 치운다. PC가 안 가져간 것은 지우지 않는다. */
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto"; import { spawn } from "node:child_process"; import { fileURLToPath } from "node:url";
import { createRequire } from "node:module"; import { installStudioStory } from "./studio-story.js"; import { readWav, writeWav, split, measure, judgeVoice, takeText, tighten, trim, beat, head, heardAt, sameWords } from "./studio-voice.js";
const STYLE = 3;   // 화면과 목소리 만드는 법의 번호. 올리면 전에 만든 완성본을 새 방식으로 다시 만든다
const HERE = path.dirname(fileURLToPath(import.meta.url)), wait = ms => new Promise(r => setTimeout(r, ms));
const str = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const VOICES = { Gacrux: "낮고 성숙한 여성(남자처럼 들릴 수 있음)", Kore: "단단하고 또렷한 여성", Aoede: "가볍고 산뜻한 여성", Leda: "밝고 또렷한 여성(기본)", Sulafat: "따뜻한 여성", Charon: "차분한 남성", Puck: "밝은 남성", Algieba: "부드러운 남성" };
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
  // hit: 말이 터져야 하는 때. 화면 숫자는 4·5·6초에 바뀌고 정답은 7초, 기억법은 9.79초에 나온다(채널 원본을 잰 값)
  return [ { text: q(say.question || opt.join(", ") + ". 맞는 표현은 무엇일까요?"), at: .3, max: 3.55, rate: o.rate ? r : 1, duck: 1 }, { text: "삼!", at: 4, hit: 4.06, max: .82 }, { text: "이!", at: 5, hit: 5.06, max: .82 }, { text: "일!", at: 6, hit: 6.06, max: .82 },
    { text: q(say.answer || "정답은, " + t.answer + "입니다."), at: 7.12, hit: 7.18, max: 2.55, rate: o.rate ? r : 1, duck: 1 }, { text: q(say.memory || t.memory), at: 9.88, hit: 9.95, max: 4.7, rate: o.rate ? r : 1, duck: 1 } ];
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

  /* 한 편의 말을 한 번에 녹음해 자르고 잰다. 기준을 넘지 못하면 다시 녹음하고, 끝내 안 되면 영상을 만들지 않는다 */
  async function record(cues, o, dir, tag){
    // 전에 쓰던 Gacrux 는 재 보니 124~178Hz 로 낮아서 남자처럼 들렸다. 원본은 203~225Hz 다. 그래서 Leda 를 기본으로 쓴다
    const male = /Charon|Puck|Algieba/.test(o.voice || ""), lines = cues.map(c => c.text), rooms = cues.map(c => c.max * (o.rate && o.rate > 1 ? o.rate : 1)), names = male ? [o.voice, o.voice, o.voice] : [o.voice || "Leda", o.voice || "Leda", o.voice || "Kore", o.voice || "Leda"]; let last = [], tries = [];
    for (let k = 0; k < names.length; k++){ const each = k === names.length - 1; let b, B; try { if (each){ B = []; for (const l of lines) B.push(Buffer.from(await tts(l, names[k], { raw: true, fresh: tag + ":" + k }), "base64")); } else b = Buffer.from(await tts(takeText(lines), names[k], { raw: true, fresh: tag + ":" + k }), "base64"); } catch (e) { last = ["녹음하지 못했어요: " + String(e.message || e).slice(0, 140)]; tries.push(names[k] + ": " + last[0]); if (/quota|429|exhaust|rate|unavailable|overload|high demand/i.test(last[0])) await wait(x.fast ? 1 : 25000 * (k + 1)); continue; }
      const w = readWav(each ? B[0] : b), sr = w.sr, a = w.a; let seg = each ? B.map(z => trim(readWav(z).a, sr)) : split(a, sr, lines); if (!seg){ last = ["말을 여섯 토막으로 나눌 수 없어요(" + (a.length / sr).toFixed(1) + "초)"]; tries.push(names[k] + ": " + last[0]); continue; }
      const cut = seg.map((z, i) => i > 0 && i < 4 ? beat(z, sr) : head(tighten(z, sr), sr)); seg = cut.map(c => c.seg); const M = seg.map(z => measure(z, sr)); last = judgeVoice(M, lines, rooms, male); cut.forEach((c, i) => { if (c.more) last.push(["셋","둘","하나"][i-1] + "에 다른 소리가 섞였어요"); if (i > 0 && i < 4 && M[i].sec < .08) last.push(["셋","둘","하나"][i-1] + "이 너무 짧아요"); }); tries.push(names[k] + ": " + M.map(m => m.hz + "Hz/" + m.sec + "초").join(" ") + (last.length ? " → " + last.join(", ") : " → 통과")); if (last.length) continue;
      cut.forEach((c, i) => { if (cues[i].hit) cues[i].at = +(cues[i].hit - c.at / Math.max(1, i > 0 && i < 4 ? 1 : cues[i].rate || 1)).toFixed(3); }); seg.forEach((z, i) => { cues[i].file = path.join(dir, "c" + i + ".wav"); fs.writeFileSync(cues[i].file, writeWav(z, sr)); }); console.log("목소리 녹음 " + tries.join(" | ")); return { voice: names[k], hz: [0, 4, 5].map(i => M[i].hz), takes: k + 1 }; }
    console.warn("목소리 검수 탈락 " + tries.join(" | ")); throw new Error("목소리 검수에서 걸렸어요: " + last.join(", "));
  }
  /* 다 만든 영상을 사람처럼 듣고 본다. 만든 쪽이 아니라 완성본에서 소리와 화면을 새로 뽑아 확인한다 */
  const FF = () => process.env.FFMPEG || path.join(path.dirname(createRequire(import.meta.url).resolve("@ffmpeg-installer/linux-x64/package.json")), "ffmpeg");
  const ff = a => new Promise((ok, no) => { const p = spawn("nice", ["-n", "15", FF(), "-v", "error", "-y", ...a]); let e = ""; p.stderr.on("data", d => e += d); p.on("error", no); p.on("close", c => c ? no(new Error(e.slice(-200))) : ok()); });
  /* 싱크는 AI의 느낌이 아니라 자로 잰다: 완성본에서 숫자가 바뀌는 프레임과 그 숫자를 말하는 순간을 견준다 */
  async function syncOf(file, dir){ const raw = path.join(dir, "dig.raw"), wav = path.join(dir, "sync.wav"), w = 60; await ff(["-ss", "3.5", "-t", "7", "-i", file, "-an", "-vf", "fps=24,crop=iw*0.24:ih*0.13:iw*0.38:ih*0.27,scale=60:60,format=gray", "-f", "rawvideo", raw]); await ff(["-i", file, "-ac", "1", "-ar", "24000", wav]); const b = fs.readFileSync(raw), n = w * w, ch = []; for (let i = 1; (i + 1) * n <= b.length; i++){ let d = 0; for (let k = 0; k < n; k++) d += Math.abs(b[i * n + k] - b[(i - 1) * n + k]); if (d / n > 2.5) ch.push(+(3.5 + i / 24).toFixed(3)); }
    const { a, sr } = readWav(fs.readFileSync(wav)), near = (t, r) => ch.filter(c => Math.abs(c - t) <= r).sort((p, q) => Math.abs(p - t) - Math.abs(q - t))[0], S = [[4, .9, "3"], [5, .9, "2"], [6, .9, "1"], [7, 1.2, "정답"], [9.79, 1.2, "기억법"]].map(([t, r, nm]) => { const v = near(t, .3), s = heardAt(a, sr, t - .12, t + r); return { nm, seen: v || 0, heard: s, gap: v ? +(s - v).toFixed(2) : null }; }), bad = S.filter((z, i) => z.gap == null || z.gap < -.06 || z.gap > (i < 3 ? .16 : .5)).map(z => z.gap == null ? "‘" + z.nm + "’ 화면이 제때 바뀌지 않아요" : "‘" + z.nm + "’ 화면과 말이 " + Math.abs(z.gap).toFixed(2) + "초 어긋나요"); return { S, bad }; }
  async function inspect(file, cues, t, dir, male){
    if (!x.listen) return null; const wav = path.join(dir, "qc.wav"); await ff(["-i", file, "-ac", "1", "-ar", "16000", wav]); const shots = []; for (const [i, at] of [2, 5.5, 8.5, 12.5].entries()){ const f = path.join(dir, "qc" + i + ".jpg"); await ff(["-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=432:-1", "-q:v", "4", f]); shots.push(fs.readFileSync(f).toString("base64")); }
    const said = cues.map(c => c.text).join(" "), j = parse(await x.listen(fs.readFileSync(wav).toString("base64"), shots, "너는 올리기 전 마지막 검수자다. 15초 맞춤법 영상의 소리를 끝까지 듣고, 2초·5.5초·8.5초·12.5초 화면 네 장을 본다. 느낀 대로만 적고, 좋게 봐주지 않는다. 배경음악은 일부러 넣은 것이다.\n[읽어야 할 말] " + said + "\n[맞는 답] " + t.answer + "\n\nJSON만 출력한다.\n{\"heard\":\"들리는 말을 그대로 받아 적기\",\"voice\":\"female|male|mixed\",\"choppy\":말이 뚝뚝 끊기거나 토막토막 붙인 것처럼 들리면 true,\"rushed\":너무 급하면 true,\"cut\":말끝이 잘리면 true,\"screen\":[\"글자가 가려짐·잘림·깨짐·오타가 있으면 어디가 어떻게\"],\"feel\":\"처음 보는 사람으로서 가장 아쉬운 점 한 문장(없으면 빈칸)\"}"), null);
    if (!j || !j.heard) return null; const bad = [], like = sameWords(said, j.heard); if (like < .55) bad.push("대본과 다르게 들려요(“" + str(j.heard, 60) + "”)"); if (!male && j.voice !== "female") bad.push(j.voice === "mixed" ? "목소리가 중간에 바뀌어요" : "남자 목소리로 들려요"); if (male && j.voice === "female") bad.push("여자 목소리로 들려요"); if (j.choppy === true) bad.push("말이 끊겨 들려요"); if (j.rushed === true) bad.push("말이 너무 급해요"); if (j.cut === true) bad.push("말끝이 잘려요");
    for (const z of (Array.isArray(j.screen) ? j.screen : []).slice(0, 3)) if (str(z, 9).length > 3) bad.push("화면: " + str(z, 90)); return { ok: !bad.length, bad, feel: str(j.feel, 140), heard: str(j.heard, 200), like: +like.toFixed(2) };
  }
  function render(job){ return new Promise((ok, no) => {
    const p = spawn("nice", ["-n", "15", process.execPath, "--max-old-space-size=48", path.join(HERE, "render", "kn-render.mjs"), job], { stdio: ["ignore", "pipe", "pipe"] });
    let o = "", e = ""; const t = setTimeout(() => { p.kill("SIGKILL"); e += "시간이 너무 오래 걸렸어요"; }, 15 * 60000); p.stdout.on("data", d => o += d); p.stderr.on("data", d => e += d); p.on("error", z => { clearTimeout(t); no(z); });
    p.on("close", c => { clearTimeout(t); const m = /DONE (\{.*\})/.exec(o); c === 0 && m ? ok(JSON.parse(m[1])) : no(new Error((e.replace(/^FAIL /, "") || "영상 프로그램이 멈췄어요(" + c + ")").slice(-300))); }); }); }
  async function makeVideo(it){
    const V = it.video, t = topicOf(it), o = optsClean(it.opts), dir = fs.mkdtempSync(path.join(os.tmpdir(), "kn-")); V.st = "making"; V.at = Date.now(); saveDB();
    try {
      const cues = cuesOf(t, o); const male = /Charon|Puck|Algieba/.test(o.voice || ""), rec = await record(cues, o, dir, it.id + "v" + V.v + "r" + (V.redo || 0));
      const job = path.join(dir, "job.json"), out = path.join(dir, "out.mp4"), poster = path.join(dir, "cover.jpg"); fs.writeFileSync(job, JSON.stringify({ topic: t, opts: o, cues, out, poster }));
      const r = await render(job); const sy = await syncOf(out, dir); console.log("싱크:", it.key, sy.S.map(z => z.nm + " 화면 " + z.seen + " 말 " + z.heard + " 차이 " + z.gap).join(" | ") + (sy.bad.length ? " → " + sy.bad.join(", ") : " → 맞음")); if (sy.bad.length) throw new Error("싱크 검사에서 걸렸어요: " + sy.bad.join(", "));
      let qc = null; try { qc = await inspect(out, cues, t, dir, male); } catch (e) { console.warn("검수 못 함:", String(e.message || e).slice(0, 160)); }
      console.log("검수:", it.key, qc ? (qc.ok ? "통과" : "걸림 " + qc.bad.join(", ")) + " · 들은 말 “" + qc.heard + "”" + (qc.feel ? " · " + qc.feel : "") : "듣지 못함");
      if (qc && !qc.ok && (V.redo || 0) < 2){ V.redo = (V.redo || 0) + 1; V.st = "wait"; V.next = Date.now() + (x.fast ? 1 : 60000); V.err = "검수에서 걸려 다시 만들어요: " + qc.bad.join(", "); return; }   // 걸리면 두 번까지 스스로 다시 만든다
      const base = "final/" + it.id + "_v" + V.v; await store.put(base + ".mp4", fs.readFileSync(out), "video/mp4"); await store.put(base + ".jpg", fs.readFileSync(poster), "image/jpeg");
      Object.assign(V, { st: "done", path: base + ".mp4", poster: base + ".jpg", size: r.size, sec: r.sec, doneAt: Date.now(), err: "", tries: 0, style: STYLE, hold: !!(qc && !qc.ok), qc: Object.assign({ at: Date.now(), hz: rec.hz, takes: rec.takes, sync: sy.S.slice(0, 3).map(z => z.gap), heard: !!qc }, qc ? { ok: qc.ok, bad: qc.bad, feel: qc.feel } : { ok: null, bad: [] }) }); delete V.redo; delete it.saved; console.log("완성 영상:", it.key, "v" + V.v, Math.round(r.size / 1e5) / 10 + "MB", r.sec + "초");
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
        const t = topicOf(it), sys = "너는 15초 맞춤법 영상을 고치는 편집자다. 사장님이 물으신 것이면 reply 에 답만 하고 set 은 비운다. 바꾸라는 말일 때만 그것만 바꾼다. 표준국어대사전에 맞는 것만 쓴다. 할 수 없는 것은 할 수 없다고 reply에 솔직히 쓰고 set은 비운다. JSON만 출력한다.";
        const spec = "[바꿀 수 있는 것]\nwrong·right(예문), scene(첫 화면 상황 한 문장), memory(기억법 한 문장 40자 이내)\nopts.voice: " + JSON.stringify(VOICES) + "\nopts.rate: 말 빠르기 0.9~1.4(지금 " + ((it.opts || {}).rate || 1) + ", 천천히는 낮게)\nopts.bgm: 배경음 0~1(지금 " + ((it.opts || {}).bgm ?? .5) + ")\nopts.theme: " + JSON.stringify(THEMES) + "\nopts.scale: 글자 크기 0.8~1.3(지금 " + ((it.opts || {}).scale || 1) + ")\nopts.heads: 장면 제목 4개 배열, opts.foot: 마지막 아래 문구, opts.presenter: 진행자 보이기 true/false\nopts.say: {question, answer, memory} 화면 글은 두고 읽는 말만 바꿀 때(발음이 이상할 때 소리 나는 대로)\nnewTopic: true 면 아예 다른 소재로 바꾼다\n[할 수 없는 것] 길이 15초 바꾸기, 진행자 얼굴·동작 바꾸기, 실제 촬영 영상 넣기, 다른 음악\n맞춤법 정답(answer)이 틀렸다고 하면 스스로 확인해서 정말 틀렸을 때만 newTopic을 쓴다.";
        const j = parse(await ask(sys, spec + "\n\n[지금 내용] " + JSON.stringify({ key: t.key, answer: t.answer, wrong: t.wrong, right: t.right, scene: t.scene, memory: t.memory, opts: it.opts || {} }) + (it.video && it.video.qc ? "\n[완성본을 직접 듣고 본 결과] " + JSON.stringify(it.video.qc) : "") + (talk ? "\n[앞선 대화]\n" + talk : "") + "\n[사장님 말] " + text + '\n\n{"reply":"물음이면 답, 바꿨으면 무엇을 바꿨는지. 해요체 한두 문장","set":{바꿀 것만},"newTopic":false}', 1500), null);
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
        const j = parse(await ask("너는 옛이야기 칼럼을 고치는 편집자다. 사장님이 물으신 것이면 근거 문서로 reply 에 답만 하고 title 과 body 는 비운다. 바꾸라는 말일 때만 그것만 바꾸고 나머지는 그대로 둔다. " + DARK_RULE + " 근거 문서에 없는 사실을 넣어 달라고 하면 넣지 않고 reply에 이유를 쓴다.", "[지금 제목] " + A.title + "\n[지금 글]\n" + A.body + (talk ? "\n[앞선 대화]\n" + talk : "") + "\n[사장님 말] " + text + "\n\n{\"reply\":\"물음이면 답, 바꿨으면 무엇을 바꿨는지. 해요체 한두 문장\",\"title\":\"\",\"body\":\"고친 전체 글(바꿀 게 없으면 빈칸)\"}\n\n[근거 문서]\n" + docOf(topicOf(it)), 4500), null);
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
  setTimeout(() => { for (const q of Q()) if (q.studio === "korean" && q.status !== "completed" && q.status !== "duplicate" && q.video && q.video.st === "done" && (q.video.style || 1) < STYLE && topicOf(q) && !(x.posted && x.posted(q.key))){ snap(q); q.video = { st: "wait", v: (q.video.v || 1) + 1, tries: 0, why: "채널에 올리신 영상과 다르게 만들어져서 새로 만들어요" }; }   // v364
    for (const q of Q()) if (q.studio === "korean" && /^draft/.test(q.status || "") && q.video && (q.video.style || 1) < STYLE && x.posted && x.posted(q.key)){ q.was = q.status; q.status = "duplicate"; q.dupWhy = "이미 채널에 올리신 소재"; console.log("완성본에서 뺌(이미 올리신 소재):", q.key); }   // 옛 방식 영상이 새것과 섞여 보이지 않게
    for (const q of Q()) if (q.video && /목소리 검수|싱크 검사/.test(q.video.err || "") && /^(wait|error)$/.test(q.video.st)) Object.assign(q.video, { st: "wait", tries: 0, next: 0 });   // 만드는 법을 고쳐 올렸으니 바로 다시
    for (const q of Q()){ for (const z of [q.video, q.article]) if (z && z.st === "making") z.st = "wait"; if (q.status !== "completed" && q.status !== "duplicate" && !q.video && !q.article) prepare(q); } kick(); }, (+x.bootMs || 45000) + 3000); setInterval(kick, 4 * 60000);

  const linkOf = async p => p ? await store.sign(p, 7 * 86400) : "";   // 링크는 7일 동안 열린다
  const withPoster = async a => { const V = q => q.studio === "dark" ? q.story && q.story.video : q.video, ps = a.map(q => (V(q) || {}).poster).filter(Boolean), m = ps.length ? await store.signMany(ps, 7 * 86400).catch(() => ({})) : {}; return a.map(q => Object.assign(slim(q), V(q) && m[V(q).poster] ? { posterUrl: m[V(q).poster] } : {})); };
  app.get("/api/final/list", async (req, res) => res.json({ ok: true, items: await withPoster(Q().filter(q => q.status !== "duplicate" && (q.video || q.article)).slice(-80).reverse()), pc: getDB().pcHelper || null, board: story.board() }));
  app.post("/api/final/link", async (req, res) => { try { const q = byId((req.body || {}).id); if (!q || !q.video || !q.video.path) {   // 클라우드에서 치운 옛 영상: PC에 잠깐 올려 달라고 부탁한다
    if (!q || !q.video || !q.video.onPc) return res.json({ ok: false }); q.want = Date.now(); saveDB(); const pc = getDB().pcHelper; return res.json({ ok: false, onPc: true, pcAlive: !!pc && Date.now() - pc.at < 5 * 60000 }); } res.json({ ok: true, video: await linkOf(q.video.path), poster: await linkOf(q.video.poster), v: q.video.v }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  app.post("/api/final/revise", (req, res) => { const b = req.body || {}, q = byId(b.id), text = String(b.text || "").trim().slice(0, 800); if (!q || !text) return res.status(400).json({ ok: false, error: "고칠 내용을 적어 주세요" }); if (!hasAI()) return res.status(400).json({ ok: false, error: "AI 열쇠가 없어서 고칠 수 없어요" }); if (q.askNow) return res.json({ ok: false, error: "앞에 말한 것을 고치는 중이에요" }); say(q, "me", text); q.askNow = text; saveDB(); res.json({ ok: true, item: slim(q) }); kick(); });
  app.post("/api/final/undo", (req, res) => { const q = byId((req.body || {}).id), h = q && (q.hist || []).pop(); if (!h) return res.json({ ok: false, error: "되돌릴 것이 없어요" }); const v = Math.max((q.video || {}).v || 0, (h.video || {}).v || 0); Object.assign(q, { key: h.key, topic: h.topic, opts: h.opts, warn: h.warn }); if (h.article) q.article = h.article; if (h.video){ q.video = h.video; if (!h.video.path) q.video = { st: "wait", v: v + 1, tries: 0 }; } delete q.saved; say(q, "ai", "바로 전 것으로 되돌렸어요."); saveDB(); res.json({ ok: true, item: slim(q) }); kick(); });
  app.post("/api/final/retry", (req, res) => { const q = byId((req.body || {}).id); if (!q) return res.json({ ok: false }); if (q.video && q.video.st === "done" && q.video.hold){ snap(q); q.video = { st: "wait", v: (q.video.v || 1) + 1, tries: 0 }; } for (const z of [q.video, q.article]) if (z && z.st !== "done" && z.st !== "making") Object.assign(z, { st: "wait", tries: 0, next: 0, err: "" }); saveDB(); res.json({ ok: true, item: slim(q) }); kick(); });
  // PC 도우미: 아직 안 가져간 완성본 목록을 받고, 저장했다고 알려 준다
  app.post("/api/pc/list", async (req, res) => { try {
    const b = req.body || {}; getDB().pcHelper = Object.assign({}, getDB().pcHelper, { at: Date.now(), name: str(b.name, 40), folder: str(b.folder, 160) }); const make = story.pcMake(b); saveDB(); const out = [];
    for (const q of Q().filter(q => q.status !== "duplicate" && !q.askNow)){
      if (q.video && q.video.st === "done" && !q.video.hold && q.video.path && !(q.saved && q.saved.v === q.video.v)) out.push({ id: q.id, v: q.video.v, day: q.day, kind: "말맞춤", name: q.key, url: await linkOf(q.video.path), ext: "mp4", text: captionOf(topicOf(q)) });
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
