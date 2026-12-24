// 고흥 소식(v343): 지역 신문·기업마당·관광 공지에서 고흥에 관한 것을 한 시간마다 모아 쌓는다
// 고흥군청 홈페이지는 자동 읽기를 막아 두어 읽지 않는다. 화면에 바로 가는 단추만 둔다
import fs from "fs";
import { robotsOk, get, FEEDS } from "./paper.js";
const LOANS = JSON.parse(fs.readFileSync(new URL("./loans.json", import.meta.url), "utf8"));
// 대출·정책자금 소식. 집·가계 대출이나 사기 기사는 뺀다
export const isLoan = t => /융자|정책자금|정책금융|이차보전|이자\s*(차액|지원)|특례보증|특별보증|진흥기금|육성자금|경영안정자금|저리|저금리 대출|대환대출/.test(t) && !/주담대|주택담보|전세|가계대출|사기|피싱|구속|재판/.test(t);
const loanFit = t => /농|축산|어업|어민|수산|소상공|자영업|소공인|1인|전남|고흥|보성|순천|여수|청년/.test(t);
const otherTown = t => /^(\[[^\]]*\]\s*)?(서울|부산|대구|인천|대전|울산|세종|경기|강원|충북|충남|전북|경북|경남|제주|경주|포항|창원|수원|성남|용인|청주|천안|전주|군산|익산|안동|구미|김해|진주|원주|춘천|강릉)/.test(t);
const LOCAL = [
  ["남도신문", "https://www.newsjn.co.kr/rss/allArticle.xml"], ["굿모닝투데이", "https://www.gmitoday.com/rss/allArticle.xml"], ["데일리비즈온", "https://www.dailybizon.com/rss/allArticle.xml"],
  ["뉴스워커", "https://www.newsworker.co.kr/rss/allArticle.xml"], ["내외일보", "https://www.naewoeilbo.com/rss/allArticle.xml"],
  ["민주신문", "https://www.iminju.net/rss/allArticle.xml"], ["이코노믹포스트", "https://www.economicpost.co.kr/rss/rss_news.php"],
  ["광주일보", "http://www.kwangju.co.kr/rss/allArticle.xml"], ["광남일보", "https://www.gwangnam.co.kr/rss/allArticle.xml"], ["전남일보", "https://www.jnilbo.com/rss/allArticle.xml"],
  ["전라도뉴스", "https://www.jeolladonews.com/rss/allArticle.xml"], ["순천광장신문", "https://www.agoranews.kr/rss/allArticle.xml"], ["남도방송", "https://www.nbntv.co.kr/rss/allArticle.xml"], ["프레시안 전국", "https://www.pressian.com/api/v3/site/rss/section/5"]
];
const BOARDS = [["고흥관광 공지", "https://tour.goheung.go.kr/front/M0000037/article/list.do", "공지"], ["고흥군의회 공지", "https://council.goheung.go.kr/main/board/2/60", "공지"]];
export const isGo = t => /(^|[^가-힣])고흥|전남\s*고흥|고흥군/.test(String(t || ""));
export const kindOf = t => /합격|수료|협약|간담회/.test(t) ? "뉴스" : /채용|구인|인턴|기간제|공공근로|일자리|근로자/.test(t) && /모집|채용|구인|접수|신청|공고/.test(t) ? "일자리" : /모집|신청|접수|지원사업|공모/.test(t) ? "모집" : "뉴스";
const strip = h => String(h || "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const FIT = /농업|농촌|농식품|농산물|농가|어업|수산|축산|식품|먹거리|소상공인|자영업|1인|온라인|판로|직거래|로컬|관광|청년|귀농|스마트팜|전통시장|브랜드|크리에이터|디지털/;
// 기업마당 목록 화면 한 쪽을 읽는다
export function parseBiz(html){
  return (String(html).match(/<tr[\s>][\s\S]*?<\/tr>/gi) || []).map(tr => { const id = (/pblancId=(PBLN_\d+)/.exec(tr) || [])[1], a = /<a[^>]*pblancId=PBLN_\d+[^>]*>([\s\S]*?)<\/a>/i.exec(tr); if (!id || !a) return null;
    const td = (tr.match(/<td[\s>][\s\S]*?<\/td>/gi) || []).map(strip), title = strip(a[1]), all = td.join(" | "), p = /(\d{4}[-.]\d\d[-.]\d\d)\s*~\s*(\d{4}[-.]\d\d[-.]\d\d)?/.exec(all), ti = td.findIndex(t => t.includes(title)), rest = td.slice(ti + 1).filter(t => t && !/^[\d,]+$/.test(t) && !/\d{4}[-.]\d\d/.test(t));
    const reg = td.slice(ti + 1).map(t => /^\d{4}[-.]\d\d[-.]\d\d$/.test(t) ? t.replace(/\./g, "-") : "").filter(Boolean)[0] || "";
    return { id, title, start: p ? p[1].replace(/\./g, "-") : "", end: p && p[2] ? p[2].replace(/\./g, "-") : "", when: p ? "" : (rest.find(t => /소진|상시|추후|미정|선착/.test(t)) || ""), by: rest.filter(t => !/소진|상시|추후|미정|선착/.test(t)).slice(0, 2).join(" · ").slice(0, 60), reg }; }).filter(Boolean);
}
export function scopeOf(title, by){ if (isGo(title + " " + by)) return "고흥"; const m = /^\s*\[([^\]]{2,12})\]/.exec(title); if (/전남|전라남도/.test((m ? m[1] : "") + " " + by)) return "전남"; if (m && /서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|경북|경남|제주|충청|경상/.test(m[1])) return ""; if (/특별시|광역시|특별자치|경기도|충청|경상|전북/.test(by)) return ""; return FIT.test(title) ? "전국" : ""; }

export function installGoheung(app, x){
  const { getDB, saveDB, kstDay, kstNow, store, rss } = x, F = "goheung/all.json"; let mem = null, busy = false;
  const G = () => { const d = getDB(); d.goheung = d.goheung || { src: {} }; return d.goheung; };
  const load = async () => { if (mem) return mem; const b = await store.get(F).catch(() => null); try { mem = b ? JSON.parse(b.toString("utf8")) : null; } catch (e) { mem = null; } return mem = mem || { items: [] }; };
  const tok = t => new Set(String(t).replace(/\[[^\]]*\]|고흥군|고흥|전남|전라남도/g, " ").replace(/[^0-9A-Za-z가-힣\s]/g, " ").split(/\s+/).map(w => w.slice(0, 3)).filter(w => w.length > 1));
  const same = (a, b) => { const A = tok(a), B = tok(b); if (A.size < 2 || B.size < 2) return a === b; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size) >= 0.6; };
  function add(m, it){
    const old = m.items.find(i => i.url === it.url || (it.id && i.id === it.id)); if (old){ if (it.type === "지원"){ Object.assign(old, { end: it.end, start: it.start, title: it.title }); } return 0; }
    if (it.type !== "지원" && it.type !== "공지"){ const g = m.items.find(i => i.type === it.type && Math.abs(i.at - it.at) < 4 * 864e5 && same(i.title, it.title)); if (g){ g.more = g.more || []; if (g.by !== it.by && !g.more.some(z => z.by === it.by) && g.more.length < 9){ g.more.push({ by: it.by, url: it.url }); } return 0; } }
    m.items.push(Object.assign({ seen: Date.now() }, it)); return 1;
  }
  // 지원사업 목록에서 우리와 상관있는 것만 담는다. [담은 수, 새것 수]
  function bizRows(m, rows){ let c = 0, n = 0; for (const r of rows){ const sc = scopeOf(r.title, r.by); if (!sc || (r.end && r.end < kstDay())) continue; c++; n += add(m, { type: "지원", id: r.id, scope: sc, title: r.title.slice(0, 160), url: "https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=" + r.id, by: r.by, at: r.reg ? Date.parse(r.reg + "T00:00:00+09:00") : Date.now(), start: r.start, end: r.end, when: r.when }); } return [c, n]; }
  const BIZ = "기업마당 지원사업", BIZURL = "https://www.bizinfo.go.kr/sii/siia/selectSIIA200View.do?rows=50&cpage=";
  async function sweep(){
    if (busy) return; busy = true; const g = G(), m = await load(), robots = {}; let n = 0;
    const ok = async url => { const u = new URL(url); if (robots[u.origin] === undefined) robots[u.origin] = await get(u.origin + "/robots.txt", 9000).catch(e => { if (e.status >= 400 && e.status < 500) return ""; return { why: e.name === "AbortError" ? "응답 없음" : String((e.cause && (e.cause.code || e.cause.message)) || e.message).slice(0, 40) }; }); if (robots[u.origin].why) throw new Error("연결 안 됨: " + robots[u.origin].why); if (!robotsOk(robots[u.origin], u.pathname + u.search)) throw new Error("사이트가 자동 읽기를 막음"); };
    const mark = (by, good, c, err) => { g.src[by] = { ok: good, n: c, err: err || "", at: Date.now() }; }, bad = e => String(e.name === "AbortError" ? "응답이 늦음" : e.message || e).slice(0, 60);
    try {
      const L = LOCAL.concat(FEEDS.filter(f => /농|지역|먹거리|경제/.test(f[2])).map(f => [f[0], f[1]]));
      for (const [by, url] of L){ try { await ok(url); const rows = rss(await get(url)).filter(r => r.title && /^https?:/.test(r.url)); if (!rows.length) throw new Error("읽을 수 없는 모양"); let c = 0;
          for (const r of rows) if (!isGo(r.title) && isLoan(r.title) && loanFit(r.title + " " + String(r.text).slice(0, 160)) && !otherTown(r.title)) n += add(m, { type: "자금", title: r.title.slice(0, 140), url: r.url, by, at: r.postedAt && r.postedAt < Date.now() + 36e5 ? r.postedAt : Date.now(), text: String(r.text || "").replace(/\s+/g, " ").slice(0, 160) });
          for (const r of rows) if (isGo(r.title) || isGo(String(r.text).slice(0, 160))){ c++; n += add(m, { type: isLoan(r.title) ? "자금" : kindOf(r.title), title: r.title.slice(0, 140), url: r.url, by, at: r.postedAt && r.postedAt < Date.now() + 36e5 ? r.postedAt : Date.now(), text: String(r.text || "").replace(/\s+/g, " ").slice(0, 160) }); } mark(by, true, c); } catch (e) { mark(by, false, 0, bad(e)); } }
      if (Date.now() - (g.bizAt || 0) > 5 * 36e5){ const by = BIZ; try { let c = 0, tot = 0; let pages = g.bizFull ? 4 : 24;
          for (let p = 1; p <= pages; p++){ const url = BIZURL + p; await ok(url); const rows = parseBiz(await get(url, 25000)); if (p === 1 && !rows.length) throw new Error("목록 모양이 바뀜"); tot += rows.length; if (p === 1) pages = Math.min(80, Math.ceil((g.bizFull ? 200 : 1200) / rows.length));   // 한 쪽에 몇 건씩 오는지에 맞춘다
            const k = bizRows(m, rows); c += k[0]; n += k[1];
            if (rows.length < 10) break; await new Promise(z => setTimeout(z, x.bootMs ? 1 : 1500)); }
          g.bizAt = Date.now(); g.bizFull = true; g.needPc = false; mark(by, true, c, "공고 " + tot + "건에서 골라냄"); } catch (e) { if (!(g.pcDoneAt && Date.now() - g.pcDoneAt < 24 * 36e5 && (g.src[by] || {}).ok)) mark(by, false, 0, bad(e)); g.bizAt = Date.now() - 4 * 36e5; g.needPc = true; } }
      for (const [by, url, type] of BOARDS){ if (g.src[by] && Date.now() - g.src[by].at < 3 * 36e5) continue; try { await ok(url); const html = await get(url, 20000); let c = 0;
          for (const tr of html.match(/<tr[\s>][\s\S]*?<\/tr>/gi) || []){ const a = /<a[^>]*>([\s\S]*?)<\/a>/i.exec(tr), d = /(20\d\d)[-.](\d\d)[-.](\d\d)/.exec(strip(tr)); if (!a || !d) continue; const t = strip(a[1]), href = (/href="([^"#]+)"/i.exec(a[0]) || [])[1]; if (t.length < 4) continue; c++;
            const at = Date.parse(d[1] + "-" + d[2] + "-" + d[3] + "T00:00:00+09:00"); if (Date.now() - at > 90 * 864e5) continue; let link = url; try { if (href && !/^javascript/i.test(href)) link = new URL(href.replace(/&amp;/g, "&"), url).href; } catch (e) {}
            n += add(m, { type, title: t.slice(0, 140), url: link === url ? url + "#" + encodeURIComponent(t.slice(0, 20)) : link, by, at }); }
          if (!c) throw new Error("목록 모양이 달라 읽지 못함"); mark(by, true, c); } catch (e) { mark(by, false, 0, bad(e)); } }
      const today = kstDay(); m.items = m.items.filter(i => i.type === "지원" ? (i.end ? i.end >= today : Date.now() - i.at < 60 * 864e5) : Date.now() - i.at < 60 * 864e5).sort((a, b) => b.at - a.at).slice(0, 900); m.at = Date.now();
      await store.put(F, Buffer.from(JSON.stringify(m)), "application/json"); g.at = Date.now(); saveDB();
      console.log("고흥 새 제목: " + m.items.slice(0, 12).map(i => i.type + "/" + i.title.slice(0, 40)).join(" | "));
      const s = Object.entries(g.src), no = s.filter(([, v]) => !v.ok); console.log("고흥 소식: 새것 " + n + "건 · 모두 " + m.items.length + "건 · 소식통 " + (s.length - no.length) + "/" + s.length + (no.length ? " · 못 읽음: " + no.map(([k, v]) => k + "(" + v.err + ")").join(", ") : ""));
    } catch (e) { console.warn("고흥 소식 실패:", String(e.message || e)); } finally { busy = false; }
  }
  // 이 사이트는 외국에 있는 서버의 접속을 받지 않아, 한국에 있는 사장님 PC가 대신 읽어 준다. 규칙 파일부터 확인하고 허용된 쪽만 천천히 읽는다
  function pcJobs(){
    const g = G(); if (!g.needPc || Date.now() - (g.pcDoneAt || 0) < 6 * 36e5) return []; const w = g.pcw && Date.now() - g.pcw.at < 36e5 ? g.pcw : (g.pcw = { at: Date.now(), p: 0, last: 0, tot: 0, c: 0, n: 0 });
    if (w.robots === undefined) return [{ id: "biz_robots", url: "https://www.bizinfo.go.kr/robots.txt" }]; const out = []; for (let p = w.p + 1; p <= Math.max(1, w.last) && out.length < 8; p++) out.push({ id: "biz_" + p, url: BIZURL + p }); return out;
  }
  async function pcRead(b){
    const g = G(), w = g.pcw, id = String(b.id || ""), st = +b.status || 0, text = String(b.text || "").slice(0, 2500000); if (!w || !/^biz_/.test(id)) return false;
    const end = (ok, err) => { g.pcDoneAt = ok ? Date.now() : Date.now() - 5 * 36e5; delete g.pcw; g.src[BIZ] = { ok, n: w.c, err: err || "공고 " + w.tot + "건에서 골라냄 · PC가 읽음", at: Date.now() }; saveDB(); };
    if (id === "biz_robots"){ if (st >= 200 && st < 300) w.robots = text.slice(0, 20000); else if (st >= 400 && st < 500) w.robots = ""; else { end(false, "PC에서도 연결 안 됨"); return true; } if (!robotsOk(w.robots, new URL(BIZURL + "1").pathname)) end(false, "사이트가 자동 읽기를 막음"); else saveDB(); return true; }
    const p = +id.slice(4); if (p !== w.p + 1) return false; const rows = st >= 200 && st < 300 ? parseBiz(text) : []; if (p === 1 && !rows.length){ end(false, st ? "목록 모양이 바뀜" : "PC에서도 연결 안 됨"); return true; }
    if (p === 1) w.last = Math.min(80, Math.ceil((g.pcFull ? 200 : 1200) / rows.length)); const m = await load(), k = bizRows(m, rows); w.p = p; w.tot += rows.length; w.c += k[0]; w.n += k[1];
    if (p >= w.last || rows.length < 10){ g.pcFull = true; await store.put(F, Buffer.from(JSON.stringify(m)), "application/json").catch(() => {}); console.log("지원사업(PC): 공고 " + w.tot + "건 중 " + w.c + "건, 새것 " + w.n); end(true); } return true;
  }
  setTimeout(() => sweep(), +x.bootMs || 40000); setInterval(() => { const h = kstNow().getUTCHours(); if (h >= 5 && h <= 23 && Date.now() - (G().at || 0) > 55 * 60000) sweep(); }, 5 * 60000);
  app.get("/api/goheung", async (req, res) => { try { const m = await load(), g = G(); res.json({ ok: true, loans: LOANS, today: kstDay(), at: g.at || 0, busy, items: m.items.map(({ seen, id, ...i }) => i.type === "지원" && isLoan(i.title) ? Object.assign({ loan: 1 }, i) : i), src: Object.entries(g.src).map(([k, v]) => ({ name: k, ok: v.ok, n: v.n, err: v.err })) }); } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); } });
  return { sweep, pcJobs, pcRead, wait: async () => { for (let i = 0; i < 90 && (busy || !G().at); i++) await new Promise(r => setTimeout(r, 2000)); },
    recent: async h => (await load()).items.filter(i => i.type !== "지원" && (i.type !== "자금" || isGo(i.title)) && Date.now() - i.at < h * 36e5), due: async () => (await load()).items.filter(i => i.type === "지원" && i.end).sort((a, b) => a.end < b.end ? -1 : 1) };
}
