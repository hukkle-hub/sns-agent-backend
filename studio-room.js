/* 대화방 (v363): 카드와 단추만 있으면 결재 서류다. 한 방에서 에이전트가 먼저 말을 걸고, 사장님이 그냥 말로 답하면 그대로 일이 된다.
   - 에이전트가 거는 말은 AI 없이 실제 상태(제안, 여쭐 것, 다 된 것)에서 만든다. sync() 가 아직 말하지 않은 것만 한 번씩 올린다
   - 사장님 말은 AI가 알아듣는다. 누가 답할지, 어느 일을 가리키는지, 무엇을 할지 정하되 할 수 있는 일은 HANDS 에 적힌 것뿐이다
   - 했다고 말해 놓고 안 되는 일이 없도록, 실제로 된 일만 말풍선 아래에 적는다 */
const arr = v => Array.isArray(v) ? v : [], str = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n), long = (v, n) => String(v == null ? "" : v).replace(/\r/g, "").trim().slice(0, n);
export function installStudioRoom(app, x){
  const { getDB, saveDB, C, crew, ask, parse, hasAI, madeUp, mind, story, facts, today, memo, tube, run, decline, act, look, remember, away, tell, SEAT } = x, now = () => Date.now(), WHO = Object.fromEntries(crew.map(c => [c.id, c])), byName = n => crew.find(c => c.name === n) || crew.find(c => n && c.name.endsWith(n));
  const R = () => { const c = C(), r = c.room = c.room || {}; r.msgs = arr(r.msgs); r.keys = arr(r.keys); return r; };
  let seq = 0; function post(who, text, o){ const r = R(), m = Object.assign({ id: "t" + now().toString(36) + (seq++ % 1296).toString(36), who, text: long(text, 900), at: now() }, o || {}); r.msgs.push(m); r.msgs = r.msgs.slice(-120); return m; }
  // 기계 검사 문구는 사람 말로 바꾸고, 동료가 한 말이 있으면 그것을 보여 준다
  const voiced = t => { const P = String(t).split(" / "), own = P.filter(z => !/자료 어디에도 없다|웹 글과 그대로|— 뺀다/.test(z)); return own.length ? str(own[0], 190) : /웹 글과/.test(t) ? "다른 글이랑 문장이 겹쳐요. 우리 말로 다시 써 주세요." : /어디에도 없다/.test(t) ? "자료에 없는 숫자가 들어 있어요. 확인되는 것만 남겨 주세요." : "어디서나 보는 말이 있어요. 빼 주세요."; };
  const gist = w => str(w.goal, 60) + (w.goal.length > 60 ? "…" : "");

  /* ───── 먼저 말 걸기 ───── */
  function sync(){
    const r = R(), c = C(), first = !r.msgs.length, L = [], put = (key, who, text, at, ref) => { if (!r.keys.includes(key)) L.push({ key, who, text, at: at || now(), ref, tag: ref && ref.t === "w" ? (mind.list().find(w => w.id === ref.id) || {}).kind : ref && ref.t === "p" ? (WHO[(c.props.find(p => p.id === ref.id) || {}).who] || {}).job : ref && ref.t === "s" ? "동심파괴" : undefined }); };
    if (c.say && c.sayAt && now() - c.sayAt < 864e5) put("say:" + c.sayAt, "ops", c.say, c.sayAt);
    for (const p of c.props){ if (p.st === "open" && !p.asked && !p.err) put("p:" + p.id, "ops", p.title + (p.why && p.why !== p.title ? "\n" + p.why : ""), p.at, { t: "p", id: p.id }); if (p.st === "done" && p.result && !p.work && now() - p.endAt < 864e5) put("pd:" + p.id, p.who, p.result, p.endAt, p.draft ? { t: "d", id: p.draft } : p.go ? { t: "g", id: p.go } : undefined); if (p.st === "open" && p.err) put("pe:" + p.id + p.err, p.who, "하다가 막혔어요. " + p.err, now(), { t: "p", id: p.id }); }
    for (const w of mind.list()){ const at = w.endAt || w.asked || w.at, k = "w:" + w.id + ":" + w.st + ":" + at, ref = { t: "w", id: w.id }, by = SEAT[w.who].by; if (now() - at > 3 * 864e5) continue;
      if (w.st === "ask") put(k, w.who, "하다 보니 사장님께 여쭤봐야 할 게 있어요.\n" + w.qs.map((q, i) => (w.qs.length > 1 ? (i + 1) + ". " : "") + q).join("\n") + "\n모르시면 ‘그냥 진행해’라고 하셔도 돼요.", at, ref);
      if (w.st === "ready"){ const ck = w.trail.filter(t => t.k === "check"), fx = w.trail.filter(t => t.k === "fix").length; if (fx && ck[0]) put(k + ":r", by, "@" + WHO[w.who].name + " " + voiced(ck[0].text), at - 2, { t: "team", id: w.id }); put(k, w.who, (fx ? WHO[by].name + " 의견 듣고 " + fx + "번 고쳤어요. " : "") + "다 됐어요, 봐 주세요.\n‘" + w.out.title + "’" + (arr(w.left).length ? "\n아직 " + w.left.length + "가지가 마음에 걸려요. 열어 보시면 적어 뒀어요." : ""), at, ref); }
      if (w.st === "no") put(k, w.who, "맡은 일을 알아봤는데, 지금은 안 하는 게 낫겠어요.\n" + w.why2 + (w.instead ? "\n대신 이건 어때요? " + w.instead : ""), at, ref);
      if (w.st === "error") put(k, w.who, "‘" + gist(w) + "’ 하다가 막혔어요. " + (w.err || ""), at, ref); }
    for (const m of story.board().me){ if (!m.id) continue; const w = byName(m.who), n = (m.text.match(/‘[^’]+’/) || [""])[0]; put("s:" + m.id + ":" + m.text, w ? w.id : "ops", n + (/훅/.test(m.text) ? " 첫 문장을 세 개 짜 왔어요. 하나 골라 주세요." : /대본/.test(m.text) ? " 대본을 썼어요. 보시고 괜찮으면 승인해 주세요." : " 영상이 다 됐어요. 확인하고 올려 주세요."), now(), { t: "s", id: m.id }); }
    if (!L.length) return false; L.sort((a, b) => a.at - b.at); for (const z of L.slice(first ? -8 : 0)) post(z.who, z.text, Object.assign({ ref: z.ref, tag: z.tag }, first ? { at: z.at } : {})); r.keys = r.keys.concat(L.map(z => z.key)).slice(-300); saveDB(); return true;
  }

  /* ───── 알아듣고 답하기 ───── */
  function table(refs){ // 지금 말로 가리킬 수 있는 일들. 번호는 이번 답에서만 쓴다
    const c = C(), P = c.props.filter(p => p.st === "open").slice(-6), W = mind.list().filter(w => ["ask", "ready", "no", "error"].includes(w.st)).slice(-8), live = mind.live(), T = {}, out = []; for (const id of refs || []){ const w = mind.list().find(z => z.id === id); if (w && !W.includes(w)) W.push(w); }
    P.forEach((p, i) => { T["P" + (i+1)] = { t: "p", o: p }; out.push("[P" + (i+1) + "] 제안(대답 기다림): " + p.title + " — " + str(p.why, 160)); });
    W.forEach((w, i) => { const k = (w.st === "ask" ? "Q" : "W") + (i+1); T[k] = { t: "w", o: w }; out.push("[" + k + "] " + WHO[w.who].name + "의 " + w.kind + " 일 ‘" + gist(w) + "’ → " + (w.st === "ask" ? "사장님께 여쭌 것: " + w.qs.map((q, j) => (j+1) + ") " + q).join(" ") : w.st === "ready" ? "다 됨. 제목 ‘" + w.out.title + "’. 내용: " + str(w.out.body, 420) + " 고른 까닭: " + str(w.why2, 260) + (arr(w.left).length ? " 걸리는 점: " + w.left.map(l => str(l.why, 90)).join(" / ") : "") : live.includes(w) ? "지금 하는 중" : w.st === "used" ? "쓰기로 하심. 제목 ‘" + w.out.title + "’" : w.st === "no" ? "안 하는 게 낫다고 봄: " + str(w.why2, 220) : "막힘: " + str(w.err, 120))); });
    live.forEach(w => out.push("- 하는 중: " + WHO[w.who].name + " ‘" + gist(w) + "’")); const s = story.board(); s.me.concat(s.stuck).forEach(m => out.push("- 동심파괴·말맞춤 화면에서 하실 일: " + m.who + " " + m.text)); s.team.forEach(m => out.push("- 하는 중: " + m.who + " " + m.text));
    return { T, text: out.join("\n") || "없음", tag: ref => ref && Object.keys(T).find(k => T[k].o.id === ref.id) };
  }
  const HANDS = "yes: 제안을 받아들임(id 는 P) / no: 제안을 안 함(id 는 P, arg 는 까닭) / answer: 여쭌 것에 대한 답(id 는 Q, answers 는 물음 차례대로. 모른다거나 그냥 하라면 빈 배열) / revise: 다 된 것을 고쳐 달라거나, 안 하겠다는 걸 그래도 하라고 함(id 는 W, arg 는 사장님 말씀 그대로) / keep: 이대로 쓰겠다고 함(id 는 W) / drop: 안 쓰겠다고 함(id 는 W, arg 는 까닭) / retry: 막힌 것을 다시(id 는 W) / start: 새로 알아보고 만들 일(who 는 맡을 사람, arg 는 이루려는 것 한 문장) / next_dark: 다음 동심파괴 이야기 정하기(arg 는 이야기 이름) / look: 지금 채널과 홈페이지를 둘러보기 / meet: 팀 회의 열기(arg 는 주제 한 문장, 사장님이 회의나 토론을 하라고 하셨을 때만)";
  async function understand(rehearsal){
    const r = R(), mine = rehearsal || r.msgs.filter(m => m.who === "me" && !m.heard), t = table(mine.filter(m => m.ref && m.ref.t === "w").map(m => m.ref.id)), said = mine.map(m => { const ref = m.ref && t.tag(m.ref); return (ref ? "(" + ref + " 에 대한 답) " : "") + (m.to ? "(@" + WHO[m.to].name + ") " : "") + m.text; }).join("\n"), old = r.msgs.filter(m => !mine.includes(m)).slice(-14);
    const refd = mine.map(m => m.ref && t.T[t.tag(m.ref)]).filter(z => z && z.t === "w" && z.o.out)[0], F = facts(), talked = old.map(m => (m.who === "me" ? "사장님" : WHO[m.who].name) + ": " + str(m.text, 260)).join("\n");
    const base = "[오늘] " + today() + "\n[가게 기억]\n" + memo() + "\n\n[배운 것]\n" + (arr((getDB().mind || {}).lessons).slice(-10).map(l => "- " + l.text).join("\n") || "없음") + "\n\n[팀원이 보고 온 것]\n" + F.map(f => "- " + WHO[f.who].name + ": " + f.text).join("\n") + tube() + "\n\n[지금 걸려 있는 일]\n" + t.text + (() => { const mt = x.grow && mine.map(m => m.ref && m.ref.t === "m" && x.grow.text(m.ref.id)).filter(Boolean)[0]; return mt ? "\n\n[방금 가리킨 회의 — 사장님 말은 이 회의에 대한 의견이나 물음이다]\n" + mt : ""; })() + (refd ? "\n\n[방금 가리킨 결과물]\n" + refd.o.out.title + "\n" + refd.o.out.body.slice(0, 3500) + "\n[그걸 만들 때 본 자료]\n" + refd.o.ev.map(e => "(" + e.from + ") " + e.text).join("\n").slice(0, 7000) : ""), seen = base + talked + said + today() + mind.list().map(w => w.goal + " " + (w.why || "") + " " + (w.out ? w.out.title + " " + w.out.body : "") + " " + w.ev.map(e => e.text).join(" ")).join(" ");   // 스스로 찾고 만든 것에 있는 숫자는 지어낸 것이 아니다
    let j = null, why = ""; for (let k = 0; k < 3; k++){ j = parse(await ask("너는 작은 농가 팀의 단체 대화방을 움직인다. 사장님 말에 팀원이 사람처럼 답한다. 총괄은 오세라다.\n[팀원]\n" + crew.map(c => "- " + c.name + "(" + c.job + "): " + c.desk + ". 말투: " + c.voice).join("\n")
      + "\n\n[규칙]\n- 그 일을 맡은 사람이 답한다. 누가 할지 뚜렷하지 않으면 오세라가 답한다. 보통 한 사람, 서로 의견이 다르거나 맡는 사람이 바뀌면 두 사람까지. 사장님이 부른 사람이 있으면 그 사람이 답한다.\n- 해요체로 한두 문장, 길어도 세 문장. 메신저 말투로 짧고 따뜻하게. 이모지는 쓰지 않는다. 사장님 말을 되풀이하지 않는다.\n- 먼저 물음인지 시키는 말인지 가린다. 물음이면 묻는 것에 바로 답하고 do 는 비운다. 결과물을 바꿔 달라는 뜻이 분명할 때만 revise 를 적는다. 답은 [방금 가리킨 결과물]과 [그걸 만들 때 본 자료]에서 찾는다.\n- 물음에는 먼저 답하고, 의견을 물으면 까닭을 들어 제 생각을 말한다. 무조건 맞장구치지 않는다. 걸리는 게 있으면 말한다.\n- 주어진 글에 없는 숫자나 사실은 말하지 않는다. 모르면 모른다고 하고 어떻게 알아볼지 말한다.\n- 짧은 대답(응, 그래, 해, 됐어)은 방금 이야기하던 일을 가리킨다. 어느 것인지 정말 모르겠으면 하지 말고 되묻는다.\n- 하겠다고 말했으면 반드시 do 에 적는다. do 에 적지 않은 일은 하겠다고 말하지 않는다. 사장님이 시키지 않은 일은 do 에 적지 않는다.\n- 유튜브·SNS·홈페이지에 올리거나 고치는 것, 메시지 보내기, 지우기는 못 한다고 솔직히 말한다.\n- 앞으로 계속 지킬 규칙이나 가게 사정을 말씀하시면 remember 에 한 문장으로 적는다.\n[do 에 적을 수 있는 것]\n" + HANDS + "\nJSON만 출력한다.",
      base + "\n\n[앞선 대화]\n" + (talked || "없음") + "\n\n[사장님이 방금 하신 말]\n" + said + (why ? "\n\n[고칠 것] " + why : "") + '\n\n{"replies":[{"who":"이름","text":""}],"do":[{"what":"","id":"","who":"","arg":"","answers":[]}],"remember":""}', 2500), null);
      const L = j && arr(j.replies).filter(z => str(z.text, 9).length); if (!L || !L.length){ j = null; why = "JSON 형식으로, replies 를 채워 답하라"; continue; }
      const m = madeUp(L.map(z => z.text).join(" "), seen); if (!m.length) break; why = "어디에도 없는 숫자(" + m.join(", ") + ")를 빼고 다시 답하라"; if (k === 2) j = { replies: [{ who: "오세라", text: "그건 저희가 직접 본 숫자가 없어서 말씀드리기 어려워요. 둘러보고 다시 말씀드릴게요." }], do: [] }; }
    return { j, mine, t }; }
  async function answer(){
    if (!R().msgs.some(m => m.who === "me" && !m.heard)) return; const { j, mine, t } = await understand(); for (const m of mine){ m.heard = 1; if (x.grow && m.ref && m.ref.t === "m") x.grow.boss(m.ref.id, m.text); } if (!j) throw new Error("답을 만들지 못했어요");
    const did = [], bad = []; for (const d of arr(j.do).slice(0, 4)){ if (!d || !d.what) continue; try { const z = await hand(d, t.T, mine); if (z) did.push(z); } catch (e) { bad.push(str(e.message || e, 140)); } }
    const rem = str(j.remember, 120); if (rem.length > 5) did.push("기억했어요: " + remember(rem));
    const reps = arr(j.replies).slice(0, 2); const ab = [...new Set(mine.filter(m => m.ref).map(m => m.ref.id))]; reps.forEach((z, i) => { const w = byName(str(z.who, 10)) || WHO.ops, o = ab.length === 1 ? { about: ab[0] } : {}; if (i === reps.length - 1){ if (did.length) o.did = did; if (bad.length) o.bad = bad; } post(w.id, z.text, o); }); saveDB(); return reps;
  }
  async function hand(d, T, mine){
    const rf = [...new Set(mine.filter(m => m.ref).map(m => m.ref.id))], own = rf.length === 1 && Object.values(T).find(q => q.o.id === rf[0]), z = own && ["yes", "no", "answer", "revise", "keep", "drop", "retry"].includes(d.what) ? own : T[str(d.id, 6)], a = str(d.arg, 400), w = byName(str(d.who, 10)), words = mine.map(m => m.text).join(" "), P = () => { if (!z || z.t !== "p" || z.o.st !== "open") throw new Error("어느 제안인지 찾지 못했어요"); return z.o; }, K = () => { if (!z || z.t !== "w") throw new Error("어느 일인지 찾지 못했어요"); return z.o; };
    switch (d.what){
      case "yes": { const o = P(); o.quiet = 1; const p = run(o); await Promise.race([p, new Promise(q => setTimeout(q, 1500))]); if (o.err) throw new Error(o.err); return WHO[o.who].name + (o.act === "mission" ? " 시작함" : " 하는 중"); }
      case "no": { const o = P(); decline(o, a || words); return "‘" + str(o.title, 30) + "’ 안 하기로 함"; }
      case "answer": { const o = K(); mind.hand("answer", { id: o.id, answers: arr(d.answers).length ? d.answers : a ? [a] : [] }); return WHO[o.who].name + " 이어서 하는 중"; }
      case "revise": { const o = K(); if (o.st === "ask" || o.st === "error") throw new Error("지금은 고칠 수 없는 일이에요"); mind.hand("say", { id: o.id, text: a || words }); return WHO[o.who].name + " 다시 손보는 중"; }
      case "keep": { const o = K(); mind.hand("keep", { id: o.id }); return "‘" + str(o.out.title, 30) + "’ 쓰기로 함"; }
      case "drop": { const o = K(); mind.hand("drop", { id: o.id, why: a }); return "안 쓰기로 함"; }
      case "retry": { const o = K(); mind.hand("retry", { id: o.id }); return "다시 하는 중"; }
      case "start": { const who = w && SEAT[w.id] ? w.id : "ops"; mind.start({ who, goal: a || words }); return WHO[who].name + " 시작함"; }
      case "next_dark": return await act("next_dark", a);
      case "look": look(); return "둘러보는 중";
      case "meet": if (!x.grow) throw new Error("회의를 열 수 없어요"); if (x.grow.busy()) throw new Error("지금 다른 회의를 하는 중이에요"); x.grow.meet(a || "", a ? "boss" : "auto"); return "회의 여는 중. 끝나면 결론을 여기에 올릴게요";
      default: throw new Error("그 일은 제가 할 수 없어요");
    }
  }
  /* 리허설: 진짜 AI가 말귀를 알아듣는지 본다. 답과 하려던 일을 기록에만 남기고 아무것도 하지 않는다 */
  async function rehearse(lines){ for (const text of lines) try { const { j, t } = await understand([{ who: "me", text }]); console.log("리허설 | 나: " + text + " | " + (j ? arr(j.replies).map(z => z.who + ": " + str(z.text, 260)).join(" // ") + " | 하려던 일 " + JSON.stringify(arr(j.do).map(d => [d.what, d.id && t.T[d.id] ? d.id + "=" + str(t.T[d.id].o.title || t.T[d.id].o.goal, 24) : d.id, d.who, str(d.arg, 60), d.answers])) + (j.remember ? " | 기억 " + j.remember : "") : "답 못 함")); } catch (e) { console.log("리허설 | " + text + " | 실패 " + String(e.message || e).slice(0, 160)); } }
  let busy = null; function listen(){ return busy || (busy = (async () => { for (let i = 0; i < 6 && R().msgs.some(m => m.who === "me" && !m.heard); i++){ try { const L = await answer(); if (L && away() && tell) tell(L.map(z => z.who + ": " + z.text).join("\n")); } catch (e) { for (const m of R().msgs) if (m.who === "me") m.heard = 1; post("ops", "말씀은 들었는데 답을 만들지 못했어요. 잠시 뒤에 다시 말해 주세요.", { bad: [str(e.message || e, 160)] }); console.warn("대화방:", String(e.message || e)); saveDB(); } } })().finally(() => { busy = null; })); }
  function hear(text, o){ post("me", text, o); listen(); }
  /* 단추로 하신 것도 대화에 남긴다. AI를 부르지 않고 짧게 답한다 */
  function press(mineText, ref, who, reply){ post("me", mineText, { ref, heard: 1 }); if (reply) post(who, reply); }

  app.post("/api/room/say", (q, r) => { const b = q.body || {}, t = long(b.text, 900); if (!t) return r.status(400).json({ ok: false, error: "하실 말을 적어 주세요" }); if (!hasAI()) return r.status(400).json({ ok: false, error: "AI 열쇠가 없어서 답할 수 없어요" }); if (R().msgs.filter(m => m.who === "me" && !m.heard).length > 5) return r.status(400).json({ ok: false, error: "앞 말씀에 답하는 중이에요. 잠시만요" }); hear(t, { ref: b.ref && b.ref.id ? { t: str(b.ref.t, 4), id: str(b.ref.id, 60) } : undefined, to: WHO[b.to] ? b.to : undefined }); saveDB(); r.json(x.view()); });
  return { hear: (t, o) => hear(t, o), sync, post, press, listen, rehearse, msgs: () => R().msgs, out: () => ({ msgs: R().msgs.slice(-80), typing: !!busy }) };
}
