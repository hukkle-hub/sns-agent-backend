/* 동심파괴 영상 (v348): 에이전트가 짜고, 사장님이 고르고, PC가 만든다.
     서다은 원전 조사(studio-daily) → 한지우 훅 3개 → [사장님이 고름] → 이서연·윤소희 대본과 그림 구상
     → 강민서 근거 대조 → [사장님 승인] → 임채원 PC 제작 → 오세라가 막힌 곳을 살펴 알린다
   - 사장님이 고르거나 승인하지 않으면 다음으로 넘어가지 않는다.
   - 유튜브에 올리지 않는다. 완성본까지만 만든다.
   - 고른 것·버린 것·직접 고친 문장을 모아 두었다가 다음 훅과 대본에 쓴다(DB.storyTaste). */
const str = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n), arr = v => Array.isArray(v) ? v : [];
export const WHO = { hooks: "한지우", script: "이서연", check: "강민서", film: "임채원", lead: "오세라" };
/* 기준은 채널에 올라간 ‘성냥팔이 소녀’(10줄, 45.9초, 그림 5~6장, 하늘색 강조 3줄). 말 빠르기와 줄 사이 틈도 그 영상을 재서 넣었다. */
export const LIM = { minLines: 9, maxLines: 11, minLen: 6, maxLen: 40, side: 23, emLen: 24, minShots: 4, maxShots: 6, minSec: 38, maxSec: 53 };
export const CLOSE = "원작, 어디까지 알고 있었나요?";
const RATE = 4.93, TAIL = .02, GAP = .86;
const SAMPLE = ["추운 거리에서 성냥을 켜다 / 얼어 죽은 소녀 (하늘색)", "우리가 기억하는 이야기입니다", "하지만 원작에서 집에 돌아가지 못한 이유는 / 추위만이 아니었습니다", "성냥을 하나도 팔지 못해 / 아버지에게 맞을까 두려웠기 때문입니다", "집도 바람이 들어오는 / 차가운 곳이었죠", "성냥불 속에서 난로와 음식 / 사랑해 준 할머니를 보았습니다", "다음 날 사람들은 / “몸을 녹이려 했나 봐”라고 말했습니다", "아무도 몰랐습니다 (하늘색)", "그 아이에게 돌아가 쉴 곳조차 / 없었다는 것을", CLOSE + " (하늘색)"];
const PICK_MAX = 4, LEASE = 25 * 60000, KEEP = 14 * 864e5;

export const basisOf = t => { const d = (t && t.researchDoc) || {}; return arr(d.versionCheck).concat(arr(d.evidence)).map(z => String(z)); };
const syl = t => (String(t).match(/[가-힣]/g) || []).length + (String(t).match(/[0-9A-Za-z]/g) || []).length * .8;
export const estSec = L => Math.round((L.reduce((n, l) => n + syl(l.text) / RATE + TAIL, 0) + GAP * Math.max(0, L.length - 1) + .35) * 10) / 10;
const bare = t => t.replace(/\s*\/\s*/g, " ");

export function lintHooks(h, n){
  const bad = []; if (h.length !== 3) bad.push("훅은 정확히 3개여야 한다(지금 " + h.length + "개)");
  h.forEach((c, i) => { if (c.hook.length < 10 || c.hook.length > 45) bad.push((i+1) + "번 훅 길이 " + c.hook.length + "자(10~45자)"); if (!c.gap || !c.ending) bad.push((i+1) + "번에 gap 또는 ending 이 없다"); if (!c.basis.length) bad.push((i+1) + "번에 근거 번호가 없다(1~" + n + ")"); });
  if (new Set(h.map(c => c.hook)).size !== h.length) bad.push("같은 훅이 겹친다"); return bad;
}
export function lintScript(L, S, n){
  const bad = []; if (L.length < LIM.minLines || L.length > LIM.maxLines) bad.push("줄 수 " + L.length + "개(" + LIM.minLines + "~" + LIM.maxLines + "줄, 마지막 고정 멘트 포함)");
  L.forEach((l, i) => { const t = bare(l.text), h = l.text.split("/").map(z => z.trim()); if (t.length < LIM.minLen || t.length > LIM.maxLen) bad.push((i+1) + "번 줄 " + t.length + "자(" + LIM.minLen + "~" + LIM.maxLen + "자)"); if (h.length > 2 || h.some(z => z.length > LIM.side)) bad.push((i+1) + "번 줄은 ‘/’ 한 번으로 " + LIM.side + "자 이내 두 줄로 끊어라"); if (l.emphasis && t.length > LIM.emLen) bad.push((i+1) + "번 강조 줄이 길다(" + LIM.emLen + "자 이내)"); });
  const em = L.filter(l => l.emphasis).length; if (!L.length || !L[0].emphasis) bad.push("첫 줄은 emphasis:true"); if (em !== 3) bad.push("강조 줄이 " + em + "개다. 첫 줄·반전 한 줄·마지막 고정 멘트, 딱 3개여야 한다");
  const used = [...new Set(L.map(l => l.shot))]; if (used.length < LIM.minShots || used.length > LIM.maxShots) bad.push("그림 " + used.length + "장(" + LIM.minShots + "~" + LIM.maxShots + "장)");
  if (L.some((l, i) => i && l.shot < L[i-1].shot)) bad.push("shot 번호는 앞에서 뒤로 커져야 한다"); used.forEach(k => { if (((S[k-1] || "").match(/[a-zA-Z]{3,}/g) || []).length < 10) bad.push(k + "번 그림 설명이 없거나 짧다(영어 한두 문장)"); });
  if (n && L.filter(l => l.basis.length).length < 3) bad.push("근거 번호가 달린 줄이 3개 이상이어야 한다");
  const t = estSec(L); if (t < LIM.minSec || t > LIM.maxSec) bad.push("예상 길이 " + t + "초(" + LIM.minSec + "~" + LIM.maxSec + "초). " + (t > LIM.maxSec ? "줄여라" : "늘려라")); return bad;
}

export function installStudioStory(app, x){
  const { getDB, saveDB, kstDay, kstNow, ask, parse, hasAI, store, topicOf, notify } = x, Q = () => getDB().studioQueue || [], byId = id => Q().find(q => q.id === id && q.studio === "dark");
  const live = () => Q().filter(q => q.studio === "dark" && q.status !== "duplicate" && q.story);
  const taste = () => (getDB().storyTaste = getDB().storyTaste || []);
  const say = (s, who, text) => { s.chat = arr(s.chat).concat({ who, text: String(text).slice(0, 1200), at: Date.now() }).slice(-30); };
  const nums = (v, n) => [...new Set(arr(v).map(Number).filter(z => z >= 1 && z <= n))];
  const hour = () => { const d = kstNow(); return d.getUTCHours() + d.getUTCMinutes() / 60; };
  let running = false, again = false;

  const RULE = "너는 유튜브 쇼츠 채널 ‘동심파괴’의 이야기팀이다. 채널 소개는 ‘우리가 알고 있던 이야기에는 이상한 틈이 있습니다’. "
    + "[근거]에 적힌 것만 사실로 쓴다. 없는 연도·이름·줄거리·의도를 지어내지 않는다. 추론은 ‘~로 보입니다’처럼 추론이라고 드러낸다. 잔혹한 장면은 사실만 담담하게 짚고 자세히 묘사하지 않는다. 성적인 내용(임신·겁탈·잠든 이에게 한 일 따위)은 근거에 있어도 훅·대본·그림에 넣지 않고 다른 각도를 고른다. "
    + "말투는 차분한 ‘~습니다’체. 감탄사와 과장을 쓰지 않는다. JSON만 출력한다.";
  const facts = t => "[이야기] " + t.key + "\n[대표 가설] " + (t.thesis || "") + "\n[흔히 아는 이야기] " + str(t.researchDoc.commonMemory, 700) + "\n[근거]\n" + basisOf(t).map((b, i) => (i+1) + ". " + str(b, 420)).join("\n") + "\n[가장 센 반론] " + str(t.researchDoc.strongestCounter, 420);
  // 사장님이 그동안 고르고 버리고 고친 것. 이게 없으면 매번 처음부터 짐작한다
  const api = {};
  function tasteText(key){
    const w = api.wise ? api.wise(key) : "", a = taste().slice(-8); if (!a.length) return w;   // 채널 실제 조회수와 배운 것(v350)
    return w + "\n\n[사장님 취향 — 그동안 실제로 고른 것과 고친 것. 여기서 경향을 읽어라]\n" + a.map(z => "- 고름: “" + z.hook + "”" + (arr(z.rejected).length ? " / 안 고름: " + z.rejected.map(r => "“" + r + "”").join(", ") : "") + (arr(z.said).length ? " / 하신 말: " + z.said.join(" · ") : "") + (arr(z.edits).length ? " / 직접 고침: " + z.edits.map(e => "“" + e.a + "”→“" + e.b + "”").join(", ") : "")).join("\n");
  }

  /* ---- 한지우: 훅 3개 ---- */
  async function makeHooks(it){
    const s = it.story, t = topicOf(it), n = basisOf(t).length, talk = arr(s.chat).filter(c => c.who === "me" && !c.q).slice(-4).map(c => c.text).join(" / "), past = arr(s.past).slice(-9);
    let why = "";
    for (let k = 0; k < 3; k++){
      const j = parse(await ask(RULE + " 너는 카피라이터 한지우다. 사람들이 반대로 알고 있는 지점을 한 문장으로 친다.",
        facts(t) + tasteText(t.key) + (past.length ? "\n\n[이미 냈던 훅 — 겹치지 않게] " + past.join(" / ") : "") + (talk ? "\n\n[사장님 말씀 — 이번에 꼭 반영] " + talk : "") + (why ? "\n\n[방금 낸 것의 문제] " + why : "")
        + "\n\n서로 다른 각도의 훅 후보를 정확히 3개 내라. 각도가 겹치면 안 된다(예: 인물의 선택 / 빠진 장면 / 판본이 바뀐 까닭).\n"
        + '{"hooks":[{"angle":"각도 두세 낱말","hook":"첫 자막이 될 한 문장, 45자 이내","gap":"근거에 실제로 적힌 내용 한 문장","ending":"마지막에 남길 여운 한 문장","basis":[근거 번호]}],"mine":{"n":네가 고른다면 몇 번,"why":"고른 까닭 한 문장","weak":"셋을 놓고 아직 자신 없는 점 한 문장"}}', 2000), null);
      const h = arr(j && j.hooks).slice(0, 3).map(c => ({ angle: str(c.angle, 20), hook: str(c.hook, 80), gap: str(c.gap, 160), ending: str(c.ending, 120), basis: nums(c.basis, n) })), bad = j ? lintHooks(h, n) : ["JSON 형식이 깨졌다"];
      if (!bad.length){ s.past = past.concat(h.map(c => c.hook)); s.cands = h; s.mine = j.mine && h[+j.mine.n - 1] && str(j.mine.why, 9) ? { n: +j.mine.n, why: str(j.mine.why, 160), weak: str(j.mine.weak, 160) } : null; delete s.pick; s.st = "pick"; s.readyAt = Date.now(); return; }
      why = bad.join(" / ");
    }
    throw new Error("훅을 형식에 맞게 만들지 못했어요: " + why);
  }

  /* ---- 이서연·윤소희: 대본과 그림 구상, 강민서: 근거 대조 ---- */
  function lines(v, n){ const L = arr(v).slice(0, 12).map(l => ({ text: str(l.text, 80), emphasis: l.emphasis === true, shot: Math.max(1, Math.min(9, Math.round(+l.shot) || 1)), basis: nums(l.basis, n) })).filter(l => l.text);
    const z = L[L.length - 1]; if (!z || !/어디까지 알고/.test(z.text)) L.push({ text: CLOSE, emphasis: true, shot: z ? z.shot : 1, basis: [] }); else Object.assign(z, { text: CLOSE, emphasis: true, basis: [] }); return L; }
  const SPEC = '{"reply":"무엇을 했는지 한두 문장, 해요체","title":"유튜브 제목. 28자 안팎의 질문","desc":"설명글 2~3문장","tags":["5개 안팎"],"shots":["1번 그림 — 영어 한두 문장: 인물·행동·장소·시간·빛·카메라 거리","2번 그림","…"],"lines":[{"text":"자막이자 읽을 말. 끊을 자리에 / 하나","emphasis":false,"shot":1,"basis":[근거 번호, 추론·질문이면 빈칸]}]}';
  const HOW = "\n\n[본보기 — 우리 채널에 올라간 ‘성냥팔이 소녀’ 대본. 문장이 아니라 흐름과 길이를 따라라]\n" + SAMPLE.map((z, i) => (i+1) + ". " + z).join("\n")
    + "\n\n[형식] 10줄 안팎, 전체 45초 안팎.\n- 1번: 모두가 아는 장면을 명사로 끝맺어 친다(강조). 2번: ‘우리가 기억하는 이야기입니다’처럼 짧게 받는다. 3번: ‘하지만 원작에서…’로 뒤집는다. 가운데 줄: 근거에 있는 사실을 하나씩. 끝에서 셋째 줄쯤: " + "10자 안팎의 짧은 반전(강조). 그다음 줄: 그 뜻. 마지막 줄: ‘" + CLOSE + "’(강조, 고정).\n- 강조는 이 세 줄만. 18자가 넘는 줄은 뜻이 끊기는 자리에 ‘ / ’를 한 번 넣는다(한쪽 " + LIM.side + "자 이내).\n- 그림은 5~6장이고 줄 두세 개가 한 장을 이어 쓴다. shots 순서대로 쓴다. 같은 인물은 모든 그림 설명에서 나이·머리·옷을 똑같은 영어 표현으로 되풀이한다. 글자·피·상처는 그리지 않는다. 위쪽은 자막 자리라 하늘이나 어두운 벽으로 비운다.\n";
  async function factCheck(t, L){
    const j = parse(await ask("너는 검수를 맡은 강민서다. 영상 대본이 근거를 벗어났는지만 본다. 문장 취향은 말하지 않는다. JSON만 출력한다.",
      facts(t) + "\n\n[대본]\n" + L.map((l, i) => (i+1) + ". " + bare(l.text) + (l.basis.length ? " (근거 " + l.basis.join(",") + ")" : "")).join("\n") + '\n\n근거에 없는 사실, 근거와 다른 사실, 추론인데 단정한 줄만 골라라. 질문이나 여운처럼 사실 주장이 아닌 줄은 문제가 아니다. 없으면 빈 배열.\n{"problems":[{"line":1,"why":"무엇이 근거와 다른지 한 문장"}]}', 900), null);
    if (!j) return null; return arr(j.problems).map(p => ({ line: +p.line, why: str(p.why, 160) })).filter(p => p.line >= 1 && p.line <= L.length && p.why).slice(0, 6);
  }
  async function makeScript(it, askText){
    const s = it.story, t = topicOf(it), n = basisOf(t).length, c = s.cands[s.pick], old = askText && arr(s.lines).length ? s.lines : null;
    let why = "", best = null;
    for (let k = 0; k < 3; k++){
      const j = parse(await ask(RULE + " 너는 이야기팀 팀장 이서연이고, 그림 구상은 디자인팀 윤소희와 함께 한다." + (old ? " 사장님이 바꾸라는 것만 바꾸고 나머지 줄은 글자 그대로 둔다. 근거에 없는 사실을 넣어 달라고 하면 넣지 않고 reply 에 이유를 쓴다." : ""),
        facts(t) + tasteText(t.key) + "\n\n[사장님이 고른 훅] " + c.hook + "\n[틈] " + c.gap + "\n[여운] " + c.ending
        + (old ? "\n\n[지금 대본]\n" + JSON.stringify({ title: s.title, shots: s.shots, lines: old }) + "\n[사장님 말씀] " + askText : "") + (best ? "\n\n[방금 쓴 것]\n" + JSON.stringify({ shots: best.S, lines: best.L }) : "") + (why ? "\n[고칠 문제] " + why : "") + HOW + SPEC, 4500), null);
      const L = lines(j && j.lines, n), S = arr(j && j.shots).slice(0, 8).map(z => str(typeof z === "string" ? z : z && (z.prompt || z.text), 600)), bad = j ? lintScript(L, S, n) : ["JSON 형식이 깨졌다"];
      if (bad.length){ why = bad.join(" / "); if (j && L.length >= 5 && !best) best = { j, L, S, bad }; continue; }
      const p = await factCheck(t, L); best = { j, L, S, bad: [], p };
      if (p && !p.length) break;
      if (!p) break;
      why = "강민서 검수 — " + p.map(z => z.line + "번 줄: " + z.why).join(" / ");
    }
    if (!best || best.bad.length) throw new Error("대본을 형식에 맞게 쓰지 못했어요: " + why);
    Object.assign(s, { lines: best.L, shots: best.S, sec: estSec(best.L), title: str(best.j.title, 60) || c.hook, desc: str(best.j.desc, 400), tags: arr(best.j.tags).slice(0, 8).map(z => str(z, 20).replace(/^#/, "")).filter(Boolean), check: best.p ? { ok: !best.p.length, problems: best.p } : { ok: false, skipped: true, problems: [] }, v: (s.v || 0) + 1, st: "draft", readyAt: Date.now() });
    s.wrote = best.L.map(l => l.text); return str(best.j.reply, 500);
  }

  /* ---- 하신 말 알아듣기(v364): 물으시면 답하고, 고치라고 하실 때만 고친다. 전에는 무슨 말을 해도 훅을 버리고 새로 짰다 ---- */
  async function listen(it){
    const s = it.story, t = topicOf(it), pick = s.st === "pick", text = s.askText || "", now = pick ? s.cands.map((c, i) => (i+1) + "번 [" + c.angle + "] " + c.hook + " / 근거: " + c.gap).join("\n") : "제목: " + (s.title || "") + "\n" + arr(s.lines).map((l, i) => (i+1) + ". " + l.text).join("\n");
    const j = parse(await ask("너는 " + (pick ? "카피라이터 한지우" : "대본작가 이서연") + "다. 사장님이 하신 말이 물음인지, 바꿔 달라는 말인지 먼저 가린다. 물음이면 근거에 적힌 것으로 바로 답하고 아무것도 바꾸지 않는다. 근거에 없으면 없다고 말한다. 해요체 한두 문장. JSON만 출력한다.",
      facts(t) + "\n\n[지금 " + (pick ? "훅 세 개" : "대본") + "]\n" + now + "\n\n[앞선 대화]\n" + arr(s.chat).slice(-7, -1).map(c => (c.who === "me" ? "사장님: " : "나: ") + c.text).join("\n") + "\n\n[사장님 말] " + text + '\n\n{"kind":"' + (pick ? "ask(물음·의견 구함) | pick(하나를 고르심) | new(훅을 바꿔 달라)" : "ask(물음·의견 구함) | edit(대본을 고쳐 달라)") + '","n":고르신 번호,"reply":"물음이면 답, 아니면 어떻게 할지 한 문장"}', 900), null);
    if (!j || !j.kind || !str(j.reply, 9)) throw new Error("말씀을 알아듣지 못했어요"); const k = String(j.kind), last = arr(s.chat).filter(c => c.who === "me").pop();
    if (/^pick/.test(k) && pick && s.cands[+j.n - 1]){ say(s, "ai", str(j.reply, 400)); s.pick = +j.n - 1; delete s.askText; return "script"; }
    if (/^new/.test(k) && pick){ delete s.askText; return "hooks"; } if (/^edit/.test(k) && !pick){ s.st = "draft"; return "revise"; }
    if (last) last.q = 1; delete s.askText; say(s, "ai", str(j.reply, 600)); return "";   // 물음은 취향이나 고칠 점으로 남기지 않는다
  }

  /* ---- 차례대로 한 가지씩 ---- */
  async function step(it){
    const s = it.story, job = s.todo; s.working = true; saveDB();
    try {
      if (job === "hooks"){ const redo = arr(s.cands).length > 0; await makeHooks(it); if (redo) say(s, "ai", "훅을 다시 세 개 냈어요."); }
      else if (job === "script"){ await makeScript(it); }
      else if (job === "revise"){ const r = await makeScript(it, s.askText || ""); say(s, "ai", r || "말씀하신 대로 고쳤어요."); delete s.askText; }
      else if (job === "listen"){ const n = await listen(it); if (n){ s.todo = n; s.tries = 0; s.err = ""; delete s.working; saveDB(); return; } }
      delete s.todo; s.tries = 0; s.err = ""; console.log("동심파괴 이야기:", it.key, job, "→", s.st);
    } catch (e) {
      s.tries = (s.tries || 0) + 1; s.err = String(e.message || e).slice(0, 300); s.next = Date.now() + 15 * 60000; console.warn("동심파괴 이야기 실패:", it.key, job, s.err);
      if (job === "listen"){ say(s, "ai", "말씀은 들었는데 답을 만들지 못했어요. " + s.err.slice(0, 140) + " 바꾼 것은 없으니 다시 말해 주세요."); delete s.todo; delete s.askText; s.tries = 0; }
      if (job === "revise"){ say(s, "ai", "지금은 고치지 못했어요. " + s.err.slice(0, 160) + " 대본은 그대로 두었어요."); delete s.todo; delete s.askText; s.tries = 0; }
      else if (s.tries >= 4){ s.st = "error"; s.errAt = job; delete s.todo; }
    }
    delete s.working; saveDB();
  }
  const ready = s => s.todo && !(s.tries && s.next > Date.now());
  const begin = it => { it.story = { st: "hooks", todo: "hooks", v: 0, tries: 0, at: Date.now() }; };
  async function kick(){
    if (running){ again = true; return; } running = true;
    try { do { again = false;
        if (!hasAI()) break;
        const day = kstDay(), waiting = live().filter(q => q.story.st === "pick" || q.story.st === "draft").length;
        const fresh = Q().filter(q => q.studio === "dark" && q.day === day && q.automatic && q.status !== "duplicate" && !q.story && topicOf(q) && basisOf(topicOf(q)).length >= 3).pop();
        if (fresh && waiting < PICK_MAX){ begin(fresh); saveDB(); }
        const it = live().find(q => ready(q.story)); if (it){ await step(it); again = true; }
      } while (again); await sweep().catch(e => console.warn("동심파괴 보관 정리:", String(e.message || e))); await tell().catch(e => console.warn("동심파괴 알림:", String(e.message || e))); }
    catch (e) { console.error("동심파괴 이야기 예외:", String(e.message || e)); } finally { running = false; }
  }

  /* ---- 임채원: PC 제작. 서버는 일감을 주고 결과만 받는다 ---- */
  const FIX = {
    render: ["제작 프로그램이 없어요", "PC에서 도우미 새 버전을 받아 install.cmd 를 다시 눌러 주세요"],
    python: ["파이썬이 없어요", "python.org 에서 파이썬 3.11을 받아 설치한 뒤(‘Add to PATH’ 체크) install.cmd 를 다시 눌러 주세요"],
    tts: ["음성 프로그램(Supertonic)이 준비되지 않았어요", "PC에서 install.cmd 를 다시 누르면 다시 설치해요"],
    image: ["그림 프로그램(ComfyUI)을 찾지 못했어요", "Stability Matrix 에서 ComfyUI 를 설치하고 그림 모델을 하나 받은 뒤 한 번 켜 주세요"]
  };
  function pcState(){ const p = getDB().pcHelper; if (!p) return { on: false, can: false, need: [["PC 도우미가 없어요", "앱의 완성본 화면을 PC에서 열고 ‘PC 도우미 받기’를 눌러 설치해 주세요"]] };
    const on = Date.now() - p.at < 6 * 60000, h = p.health, need = !p.make ? [FIX.render] : !h ? [] : Object.keys(FIX).filter(k => h[k] === false).map(k => FIX[k]); return { on, can: !!p.make && !need.length, at: p.at, need }; }
  function pcMake(b){   // /api/pc/list 가 부른다
    const p = getDB().pcHelper || {}; p.make = /make/.test(b.can || ""); if (b.health && typeof b.health === "object"){ p.health = {}; for (const k of Object.keys(FIX)) if (typeof b.health[k] === "boolean") p.health[k] = b.health[k]; }
    if (!p.make) return []; const busy = str(b.busy, 60), now = Date.now();
    for (const q of live()) if (q.story.st === "making"){ if (busy === q.id) q.story.beat = now; else if (now - (q.story.beat || 0) > LEASE){ q.story.st = "approved"; q.story.err = "PC가 만들다 멈췄어요. 다시 맡겼어요"; saveDB(); } }
    if (busy || !pcState().can) return [];
    const q = live().filter(z => z.story.st === "approved" && !(z.story.next > now)).sort((a, z) => a.story.okAt - z.story.okAt)[0]; if (!q) return []; const s = q.story;
    return [{ id: q.id, v: s.v, day: q.day, key: q.key, title: s.title, scenes: s.lines.map(l => ({ text: l.text, shot: l.shot, prompt: s.shots[l.shot - 1] || "", emphasis: !!l.emphasis })) }];
  }
  const base = (q, v) => "final/" + q.id + "_s" + v;
  app.post("/api/pc/make", async (req, res) => { try {
    const b = req.body || {}, q = byId(b.id), s = q && q.story; if (!s || +b.v !== s.v || !/^(approved|making)$/.test(s.st)) return res.json({ ok: false, stop: true });   // 그 사이 대본이 바뀌었으면 그만둔다
    s.beat = Date.now();
    if (b.st === "making"){ const ch = s.st !== "making" || s.step !== str(b.step, 40); s.st = "making"; s.step = str(b.step, 40); s.startAt = s.startAt || Date.now(); if (ch) saveDB(); return res.json({ ok: true }); }
    if (b.st === "ready") return res.json({ ok: true, put: await store.signPut(base(q, s.v) + ".mp4"), putPoster: await store.signPut(base(q, s.v) + ".jpg") });
    if (b.st === "done"){ const p = base(q, s.v) + ".mp4"; if (!(await store.has(p))) return res.json({ ok: false, error: "올린 영상이 없어요" }); const poster = base(q, s.v) + ".jpg";
      s.video = { v: s.v, path: p, poster: await store.has(poster) ? poster : "", sec: +b.sec || 0, size: +b.size || 0, sync: b.sync && typeof b.sync === "object" ? { ok: b.sync.ok === true, early: +b.sync.early || 0, late: +b.sync.late || 0, note: str(b.sync.note, 160) } : null, doneAt: Date.now() }; s.st = "done"; s.err = ""; s.pcTries = 0; delete s.step; delete s.startAt; saveDB(); kick(); return res.json({ ok: true }); }
    if (b.st === "error"){ s.pcTries = (s.pcTries || 0) + 1; s.err = str(b.err, 400) || "PC에서 만들지 못했어요"; delete s.step; delete s.startAt; if (s.pcTries >= 3){ s.st = "error"; s.errAt = "film"; } else { s.st = "approved"; s.next = Date.now() + 10 * 60000; } saveDB(); kick(); return res.json({ ok: true }); }
    res.json({ ok: false }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  // PC에 원본이 있으니 14일 지난 클라우드 영상은 치우고, 앱에서 누르면 PC가 다시 올려 준다. id 앞의 S: 는 글이 아니라 영상이라는 표시
  async function sweep(){ for (const q of live().filter(q => q.story.video && q.story.video.path && Date.now() - Math.max(q.story.video.doneAt, q.story.backAt ? q.story.backAt - 11 * 864e5 : 0) > KEEP).slice(0, 3)){ await store.del([q.story.video.path]); q.story.video.onPc = true; delete q.story.video.path; saveDB(); } }
  const pcWant = async () => { const out = []; for (const q of live().filter(q => q.story.want && q.story.video && q.story.video.onPc).slice(0, 3)) out.push({ id: "S:" + q.id, v: q.story.video.v, put: await store.signPut(base(q, q.story.video.v) + ".mp4") }); return out; };
  async function pcBack(b){ const id = String(b.id || ""); if (!id.startsWith("S:")) return null; const q = byId(id.slice(2)), s = q && q.story; if (!s || !s.want || !s.video) return { ok: false }; if (b.missing){ delete s.want; s.video.lost = true; saveDB(); return { ok: true }; } const p = base(q, s.video.v) + ".mp4"; if (!(await store.has(p))) return { ok: false }; s.video.path = p; delete s.video.onPc; delete s.video.lost; delete s.want; s.backAt = Date.now(); saveDB(); return { ok: true }; }

  /* ---- 오세라: 막힌 곳과 내 차례 ---- */
  function board(){
    const pc = pcState(), me = [], team = [], stuck = [], name = q => "‘" + q.key + "’";
    for (const q of live().slice().reverse()){ const s = q.story, o = (who, text) => ({ id: q.id, who, text });
      if (s.st === "error") stuck.push(o(s.errAt === "film" ? WHO.film : s.errAt === "hooks" ? WHO.hooks : WHO.script, name(q) + " " + (s.errAt === "film" ? "영상을 만들지 못했어요" : "글을 쓰지 못했어요")));
      else if (s.todo) team.push(o(s.todo === "hooks" ? WHO.hooks : WHO.script, name(q) + (s.todo === "listen" ? " 말씀에 답하는 중" : s.todo === "hooks" ? " 훅 세 개 짜는 중" : s.todo === "revise" ? " 대본 고치는 중" : " 대본 쓰는 중")));
      else if (s.st === "pick") me.push(o(WHO.hooks, name(q) + " 훅 세 개 중 하나 고르기")); else if (s.st === "draft") me.push(o(WHO.script, name(q) + " 대본 보고 승인하기"));
      else if (s.st === "approved" || s.st === "making") (s.st === "making" || (pc.on && pc.can) ? team : stuck).push(o(WHO.film, name(q) + (s.st === "making" ? " 영상 만드는 중" + (s.step ? " · " + s.step : "") : pc.on && pc.can ? " 곧 PC에서 만들어요" : " 승인됐는데 PC를 기다려요")));
      else if (s.st === "done" && q.status !== "completed") me.push(o(WHO.film, name(q) + " 완성 영상 확인하고 올리기")); }
    const kn = Q().filter(q => q.studio === "korean" && q.status !== "completed" && q.status !== "duplicate" && q.video && q.video.st === "done" && !q.video.hold), kh = Q().filter(q => q.studio === "korean" && q.status !== "completed" && q.status !== "duplicate" && q.video && q.video.st === "done" && q.video.hold), ke = Q().filter(q => q.studio === "korean" && q.status !== "completed" && q.status !== "duplicate" && q.video && q.video.st === "error");
    if (kn.length) me.push({ who: "말맞춤", tab: "korean", text: "말맞춤 완성본 " + kn.length + "편 확인하기" }); if (kh.length) stuck.push({ id: kh[0].id, who: "말맞춤", text: "말맞춤 " + kh.length + "편이 검수에서 걸렸어요" }); if (ke.length) stuck.push({ id: ke[0].id, who: "말맞춤", text: "말맞춤 " + ke.length + "편을 만들지 못했어요" });
    return { by: WHO.lead, me, team, stuck, pc, taste: taste().length };
  }
  async function tell(){   // 앱 밖으로 부르는 일은 딱 세 가지: 고를 훅, 끝난 영상, PC가 막혔을 때
    if (!notify) return; const h = hour(); if (h < 7.5 || h >= 21.5) return;
    for (const q of live()){ const s = q.story, t = s.told = s.told || {}, out = [];
      if (s.st === "pick" && !t.pick && !s.todo){ t.pick = 1; if (q.day === kstDay() && !x.morning) out.push("🙋 한지우 · ‘" + q.key + "’ 훅 세 개\n\n" + s.cands.map((c, i) => (i+1) + ") " + c.hook).join("\n") + "\n\n→ 골라 주시면 대본을 써요"); }
      if (s.st === "done" && s.video && t.done !== s.video.v){ t.done = s.video.v; out.push("🎬 임채원 · ‘" + q.key + "’ 영상이 다 됐어요 (" + Math.round(s.video.sec) + "초)\n\n→ 보시고 유튜브에 직접 올려 주세요"); }
      if (s.st === "error" && s.errAt === "film" && t.err !== s.v){ t.err = s.v; out.push("❌ 임채원 · ‘" + q.key + "’ 영상을 만들지 못했어요\n\n" + s.err.slice(0, 110)); }
      if (s.st === "approved" && t.pc !== s.v && Date.now() - s.okAt > 3 * 3600000 && !(pcState().on && pcState().can)){ t.pc = s.v; const n = pcState().need[0]; out.push("🖥️ 오세라 · ‘" + q.key + "’ 이 PC를 기다려요\n\n" + (pcState().on && n ? n[0] + "\n→ " + n[1] : "→ PC를 켜 두시면 저절로 만들어요")); }
      for (const m of out){ saveDB(); await notify(m, q.id); } }
  }

  /* ---- 화면에서 부르는 것 ---- */
  const no = (res, m, c) => res.status(c || 400).json({ ok: false, error: m }), wrap = f => async (req, res) => { try { await f(req, res, byId((req.body || {}).id), req.body || {}); } catch (e) { no(res, String(e.message || e), 500); } };
  const send = (res, q) => { saveDB(); res.json({ ok: true, item: x.slim(q) }); kick(); };
  const locked = s => s.todo ? "에이전트가 쓰는 중이에요. 잠시만요" : s.st === "making" ? "PC가 만드는 중이에요. 끝나면 고칠 수 있어요" : "";
  app.get("/api/story/board", (req, res) => res.json(Object.assign({ ok: true }, board())));
  app.post("/api/story/start", wrap((req, res, q) => { if (!q) return no(res, "이야기를 찾지 못했어요"); if (q.story && q.story.st !== "drop") return no(res, "이미 시작했어요"); const t = topicOf(q); if (!t || basisOf(t).length < 3) return no(res, "이 이야기는 원전 조사 문서가 없어서 영상으로 만들 수 없어요"); if (!hasAI()) return no(res, "AI 열쇠가 없어서 시작할 수 없어요"); begin(q); send(res, q); }));
  app.post("/api/story/pick", wrap((req, res, q, b) => { const s = q && q.story, n = +b.n; if (!s || s.st !== "pick" || !(s.cands || [])[n]) return no(res, "고를 훅이 없어요"); if (locked(s)) return no(res, locked(s)); s.pick = n; const h = str(b.hook, 80); if (h && h !== s.cands[n].hook){ s.hookEdit = { a: s.cands[n].hook, b: h }; s.cands[n].hook = h; } s.todo = "script"; s.tries = 0; s.next = 0; send(res, q); }));
  app.post("/api/story/say", wrap((req, res, q, b) => { const s = q && q.story, text = String(b.text || "").trim().slice(0, 800); if (!s || !text) return no(res, "고칠 내용을 적어 주세요"); if (!hasAI()) return no(res, "AI 열쇠가 없어서 고칠 수 없어요"); if (locked(s)) return no(res, locked(s)); if (!/^(pick|draft|approved|done)$/.test(s.st)) return no(res, "지금은 고칠 것이 없어요"); say(s, "me", text); s.todo = "listen"; s.askText = text; s.tries = 0; s.next = 0; send(res, q); }));
  app.post("/api/story/edit", wrap((req, res, q, b) => { const s = q && q.story, t = arr(b.texts); if (!s || !/^(draft|approved|done)$/.test(s.st)) return no(res, "지금은 고칠 대본이 없어요"); if (locked(s)) return no(res, locked(s)); if (t.length !== s.lines.length) return no(res, "줄 수가 맞지 않아요. 화면을 새로 열어 주세요"); const L = s.lines.map((l, i) => Object.assign({}, l, { text: str(t[i], 80) })); if (L.some(l => l.text.length < 2)) return no(res, "빈 줄이 있어요");
    if (JSON.stringify(L) !== JSON.stringify(s.lines)){ s.lines = L; s.sec = estSec(L); s.v++; s.st = "draft"; s.check = Object.assign({}, s.check, { edited: true }); } send(res, q); }));
  app.post("/api/story/approve", wrap((req, res, q) => { const s = q && q.story; if (!s || s.st !== "draft") return no(res, "승인할 대본이 없어요"); if (locked(s)) return no(res, locked(s)); if (s.sec > 56) return no(res, "읽으면 " + s.sec + "초쯤이라 쇼츠 60초를 넘을 수 있어요. 조금 줄여 주세요");
    const c = s.cands[s.pick], said = arr(s.chat).filter(z => z.who === "me" && !z.q).map(z => str(z.text, 80)).slice(-4), edits = arr(s.wrote).map((a, i) => ({ a, b: (s.lines[i] || {}).text })).filter(e => e.b && e.a !== e.b).slice(0, 4); if (s.hookEdit) edits.unshift(s.hookEdit);
    const T = taste(), i = T.findIndex(z => z.id === q.id), rec = { id: q.id, key: q.key, hook: c.hook, rejected: s.cands.filter((z, k) => k !== s.pick).map(z => z.hook), said, edits, at: Date.now() }; if (i >= 0) T[i] = rec; else T.push(rec); getDB().storyTaste = T.slice(-30);
    Object.assign(s, { st: "approved", okAt: Date.now(), err: "", pcTries: 0, next: 0 }); send(res, q); }));
  app.post("/api/story/retry", wrap((req, res, q) => { const s = q && q.story; if (!s || s.st !== "error") return no(res, "다시 할 것이 없어요"); const film = s.errAt === "film"; Object.assign(s, { tries: 0, pcTries: 0, next: 0, err: "" }); if (film) s.st = "approved"; else { s.todo = s.errAt === "hooks" ? "hooks" : "script"; s.st = s.todo === "hooks" ? "hooks" : "pick"; } delete s.errAt; send(res, q); }));
  app.post("/api/story/drop", wrap((req, res, q) => { const s = q && q.story; if (!s) return no(res, "그만둘 것이 없어요"); if (locked(s)) return no(res, locked(s)); s.st = "drop"; send(res, q); }));
  app.post("/api/story/link", wrap(async (req, res, q) => { const V = q && q.story && q.story.video; if (!V) return res.json({ ok: false }); if (!V.path){ if (V.lost) return res.json({ ok: false, lost: true }); if (!q.story.want){ q.story.want = Date.now(); saveDB(); } return res.json({ ok: false, onPc: true, pcAlive: pcState().on }); } res.json({ ok: true, video: await store.sign(V.path, 7 * 86400), poster: V.poster ? await store.sign(V.poster, 7 * 86400) : "", v: V.v }); }));

  setTimeout(() => { for (const q of live()) delete q.story.working; kick(); }, (+x.bootMs || 45000) + 6000); setInterval(kick, 5 * 60000);
  const slim = s => { const r = Object.assign({}, s); for (const k of ["past", "wrote", "told", "hookEdit", "askText"]) delete r[k]; if (r.title) r.caption = r.title + "｜원작, 어디까지 알고 있니?\n\n" + (r.desc || "") + "\n\n" + [...new Set(["쇼츠", "동화원작", "동심파괴"].concat(arr(r.tags).map(z => z.replace(/\s/g, ""))))].map(z => "#" + z).join(" ") + "\n(AI가 그린 그림과 AI 음성으로 만들었어요)"; return r; };
  const start = id => { const q = byId(id); if (!q) return "이야기를 찾지 못했어요"; if (q.story && q.story.st !== "drop") return "이미 시작한 이야기예요"; const t = topicOf(q); if (!t || basisOf(t).length < 3) return "원전 조사 문서가 없는 이야기예요"; begin(q); saveDB(); kick(); return ""; };
  Object.assign(api, { kick, pcMake, pcWant, pcBack, slim, board, start }); return api;
}
