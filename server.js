// server.js — SNS 에이전트 플랫폼 확장 백엔드 (v15: 작가 블로그 글쓰기 모드 + 블로그·대본 심화 자율학습)
// 기능: AI 호출 + 총괄 라우팅/부서 협업 + 부서 학습 메모리 + 회의록
//       + 실제 발행(어댑터) + 동기화 + 카카오톡 양방향 + 백그라운드 워커
// 의존성: express, cors (그 외는 Node 18+ 내장 fetch/fs 사용)
//
// 환경변수:
//   ANTHROPIC_API_KEY   (필수) Anthropic API 키
//   MODEL               (선택) 기본 claude-sonnet-4-6
//   ALLOWED_KAKAO_IDS   (선택) 카톡 허용 사용자 id, 콤마구분(보안)
//   DATA_DIR            (선택) 데이터 저장 폴더, 기본 ./data
//   PUBLIC_BASE         (선택) OAuth 콜백용 공개 주소(예: https://앱.onrender.com)
//   -- 카카오 --
//   KAKAO_ACCESS_TOKEN  카카오 "나에게 보내기" 토큰 (또는 아래 refresh 방식)
//   KAKAO_REST_KEY / KAKAO_REFRESH_TOKEN  토큰 자동 갱신용
//   -- 유튜브(YouTube Data API) --
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / YT_REFRESH_TOKEN
//   (또는 YT_ACCESS_TOKEN 직접 지정)
//   -- 인스타그램(Graph API) --
//   IG_ACCESS_TOKEN / IG_USER_ID
//   -- 블로그(WordPress) --
//   WP_BASE / WP_USER / WP_APP_PASSWORD
//   -- 홈페이지 --
//   SITE_WEBHOOK_URL

import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { installVNextRoutes } from "./vnext-core.js";
import { installStudioDaily, DP_LIST, readSources } from "./studio-daily.js";
import { installStudioCrew } from "./studio-crew.js";
import { installPaper } from "./paper.js";
import { installGoheung } from "./goheung.js";
import { installStock } from "./stock.js";
import { installTrend } from "./trend.js";

// .env 자동 로드 (의존성 없이) — start 스크립트가 만든 .env에서 키를 읽음
try {
  const _envPath = new URL("./.env", import.meta.url);
  const _env = fs.readFileSync(_envPath, "utf8");
  _env.split(/\r?\n/).forEach(line=>{
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  });
} catch(e){ /* .env 없으면 무시 (클라우드는 환경변수 사용) */ }

const app = express();
app.use(cors());
app.use(express.json({ limit: "40mb" }));

const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.MODEL || "claude-sonnet-4-6";
const KAKAO_TOKEN = process.env.KAKAO_ACCESS_TOKEN || "";
const ALLOWED_KAKAO = (process.env.ALLOWED_KAKAO_IDS || "").split(",").map(s=>s.trim()).filter(Boolean);

// ===== 간단 파일 DB (운영 시 PostgreSQL 등으로 교체) =====
const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_FILE = path.join(DATA_DIR, "db.json");
const SUPA_URL = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/,"");      // 끝 슬래시·공백 제거
const SUPA_KEY = (process.env.SUPABASE_KEY || "").replace(/[^A-Za-z0-9._-]/g,"");  // JWT 허용문자만 남김(보이지 않는 문자·개행·공백 전부 제거 → 헤더 오류 방지)
const SUPA_TABLE = (process.env.SUPABASE_TABLE || "agent_state").trim();
/* v332: 스스로 하는 일(정기 루틴·학습·브리핑·예약 회의)은 AUTO_WORK=1 을 넣었을 때만 돈다.
   열쇠를 넣자마자 예전 루틴이 살아나 AI 요금이 나가는 일을 막는다. 사람이 누른 일은 그대로 된다. */
const AUTO_WORK = /^(1|on|true|yes)$/i.test(String(process.env.AUTO_WORK||"").trim());
/* v335: 새 방식 열쇠(sb_secret_…)는 JWT 가 아니라서 Authorization 으로 보내면 거절된다. 옛 열쇠(eyJ…)일 때만 함께 보낸다. */
const SUPA_AUTH = SUPA_KEY.startsWith("eyJ") ? { Authorization:"Bearer "+SUPA_KEY } : {};
const useSupabase = !!(SUPA_URL && SUPA_KEY);
function emptyDB(){ return { jobs:[], meetings:[], meetingSchedules:[], patches:[], deptMemory:{}, deptKnowledge:{}, clientProfile:{text:"",at:0,basis:0}, clientLog:[], clientCount:0, scheduled:[], pubSchedules:[], approvals:[], contentApprovals:[], collections:[], lastCollectAt:0, usage:{ in:0, out:0, calls:0 }, usageDaily:{ date:"", in:0, out:0, calls:0 }, usageMonthly:{ month:"", in:0, out:0, calls:0, alerted:"" }, geminiUsage:{ in:0, out:0, calls:0 }, geminiDaily:{ date:"", in:0, out:0, calls:0 }, geminiMonthly:{ month:"", in:0, out:0, calls:0, alerted:"", dayAlerted:"" }, geminiSearchDaily:{ date:"", n:0 }, geminiSearchTotal:0, briefings:[], lastBriefDay:"", briefDone:{ morning:"", evening:"", weekly:"" }, leadDirectives:[], leaderDailyDirective:{}, lastLeaderDirectDay:"", dirFeedback:{}, dailyReview:{}, lastReviewDay:"", nightResearch:{}, lastNightResearchDay:"", staleHandled:{}, lastKShareAt:0, lastTrainAt:{}, lastTrainRoundAt:0, growBurst:{active:false,total:0,done:0}, lastDailyGrowthDay:"", capability:{}, capHistory:[], cloudBackup:null, errors:[], retryQueue:[], state:null, exp:{}, learnIdx:0, autoRunDay:{}, projects:[], pubInbox:[], pageJobs:[], learnJobs:[], patchProposals:[], costApprovals:[], guidelineLog:[], appliedLog:[], lessons:[], projectMeetings:[], updatedAt:0 }; }
// Supabase REST: 단일 행(id='main')에 전체 상태를 jsonb로 저장 (의존성 0)
//   테이블 준비(SQL):
//   create table agent_state ( id text primary key, data jsonb, updated_at bigint );
async function supaLoad(){
  const r = await fetch(SUPA_URL+"/rest/v1/"+SUPA_TABLE+"?id=eq.main&select=data", {
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH }
  });
  if (!r.ok) throw new Error("supaLoad HTTP "+r.status+": "+(await r.text().catch(()=>"")).slice(0,120));
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new Error("supaLoad 예상치 못한 응답");
  return (rows[0] && rows[0].data) ? rows[0].data : null;  // 행 없으면 null(정상), 에러는 throw
}
async function supaSave(data){
  const r = await fetch(SUPA_URL+"/rest/v1/"+SUPA_TABLE+"?on_conflict=id", {
    method:"POST",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH, "Content-Type":"application/json", Prefer:"resolution=merge-duplicates" },
    body: JSON.stringify([{ id:"main", data, updated_at:Date.now() }])
  });
  if (!r.ok) throw new Error("supaSave HTTP "+r.status+": "+(await r.text().catch(()=>"")).slice(0,120));
  return true;
}
// v251: cloudBackup 은 본체 행에서 분리해 id='backup' 행에 따로 저장한다.
//   기존에는 2.9MB짜리 백업 스냅샷이 매 저장마다 함께 전송되어 아웃바운드 대역폭의 64%를 먹었다.
async function supaSaveBackup(b){
  const r = await fetch(SUPA_URL+"/rest/v1/"+SUPA_TABLE+"?on_conflict=id", {
    method:"POST",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH, "Content-Type":"application/json", Prefer:"resolution=merge-duplicates" },
    body: JSON.stringify([{ id:"backup", data:b, updated_at:Date.now() }])
  });
  if (!r.ok) throw new Error("supaSaveBackup HTTP "+r.status+": "+(await r.text().catch(()=>"")).slice(0,120));
  return true;
}
async function supaLoadBackup(){
  const r = await fetch(SUPA_URL+"/rest/v1/"+SUPA_TABLE+"?id=eq.backup&select=data", {
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH }
  });
  if (!r.ok) throw new Error("supaLoadBackup HTTP "+r.status);
  const rows = await r.json();
  return (Array.isArray(rows) && rows[0] && rows[0].data) ? rows[0].data : null;
}
// ─────────────────────────────────────────────────────────────
// v252: 예약 발행 스케줄러
//   Streamlit(관제탑)은 무료 인스턴스라 유휴 시 잠들어 예약 발사를 못 한다.
//   이 백엔드는 13분 자기-핑으로 항상 깨어 있으므로 여기서 발사한다.
// ─────────────────────────────────────────────────────────────
const PUBLISH_TABLE = "content_generations";
const SCHED_INTERVAL_MS = 5 * 60 * 1000;   // 5분마다 점검

async function fetchDuePublishes(){
  const now = new Date().toISOString();
  const url = SUPA_URL + "/rest/v1/" + PUBLISH_TABLE
    + "?publish_status=eq.scheduled&scheduled_at=lte." + encodeURIComponent(now)
    + "&select=generation_id,topic,ai_raw_output,human_modified_output,channel_outputs,target_channel,threads_chain"
    + "&limit=10";
  const r = await fetch(url, { headers:{ apikey:SUPA_KEY, ...SUPA_AUTH } });
  if (!r.ok) throw new Error("fetchDue HTTP "+r.status);
  return await r.json();
}

async function markPublish(id, patch){
  await fetch(SUPA_URL+"/rest/v1/"+PUBLISH_TABLE+"?generation_id=eq."+id, {
    method:"PATCH",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH, "Content-Type":"application/json" },
    body: JSON.stringify(patch)
  });
}

async function runPublishScheduler(){
  if (!useSupabase) return;
  const hook = process.env.N8N_WEBHOOK_URL || "";
  let due = [];
  try { due = await fetchDuePublishes(); }
  catch(e){ console.error("예약 조회 실패:", String(e&&e.message||e)); return; }
  if (!Array.isArray(due) || !due.length) return;

  for (const row of due){
    const id = row.generation_id;
    const text = row.human_modified_output || row.ai_raw_output || "";
    const ch = String(row.target_channel||"");
    try {
      // v253: 스레드 채널이면 웹훅이 아니라 Threads API 로 직접 발행
      if (ch.includes("스레드") || ch.toLowerCase().includes("threads")){
        const chain = Array.isArray(row.threads_chain) ? row.threads_chain : [];
        if (!chain.length) throw new Error("threads_chain 이 비어 있습니다");
        const ids = await threadsPublishChain(chain, id);
        await markPublish(id, { publish_status:"published", published_at:new Date().toISOString(), publish_error:null });
        console.log("스레드 예약 발행 완료:", id, ids.length+"건");
        continue;
      }
      if (!hook) throw new Error("N8N_WEBHOOK_URL 미설정");
      const res = await fetch(hook, {
        method:"POST",
        headers:{ "Content-Type":"application/json" },
        body: JSON.stringify({
          content_id: id,
          topic: row.topic || "",
          final_text: text,
          channels: row.channel_outputs || null,
          target_channel: row.target_channel || ""
        })
      });
      if (!res.ok) throw new Error("웹훅 HTTP "+res.status);
      await markPublish(id, { publish_status:"published", published_at:new Date().toISOString(), publish_error:null });
      console.log("예약 발행 완료:", id, row.topic||"");
    } catch(e){
      const msg = String(e&&e.message||e).slice(0,300);
      await markPublish(id, { publish_status:"failed", publish_error:msg }).catch(()=>{});
      console.error("예약 발행 실패:", id, msg);
    }
  }
}

setInterval(()=>{ runPublishScheduler().catch(e=>console.error("스케줄러 예외:", String(e&&e.message||e))); }, SCHED_INTERVAL_MS);
setTimeout(()=>{ runPublishScheduler().catch(()=>{}); }, 30000);  // 부팅 30초 뒤 1회

// ─────────────────────────────────────────────────────────────
// v306: 정기 일감(루틴)
//   사람이 매번 시키지 않아도 정해진 시각에 부서로 일이 떨어진다.
//   결과물은 결재로 올라오고, 사람이 고친 흔적이 그대로 학습 신호가 된다.
//
//   주의 — 렌더 무료 인스턴스는 한국시각 새벽에 잠든다.
//   그 시간에 걸린 루틴은 소리 없이 건너뛰므로 06~23시만 허용한다.
// ─────────────────────────────────────────────────────────────
const ROUTINE_TABLE = "routines";

/* ══ 권한 표 (v308) ══
   업계에서 자리잡은 방식은 '총괄(supervisor)이 일을 나눠주는' 형태이고,
   거기서 가장 흔한 사고가 아랫사람이 필요 이상의 권한을 물려받는 것이다.
   그래서 할 수 있는 일을 부서마다 하나씩 적어 둔다. 여기 없으면 못 한다.

   또 하나 — 총괄에게 다 맡기면 총괄이 병목이 된다.
   그래서 총괄도 '고칠 수 있는 것'과 '여쭤야 하는 것'을 갈라 놓았다. */
const CAN = {
  ops: {
    // 총괄만 가진 것 — 스케줄은 여기서 관리한다
    "schedule.read":   true,
    "schedule.shift":  true,   // 시각을 옮기는 것까지만
    "schedule.create": false,  // 새로 만들거나 없애는 것은 사람 몫
    "schedule.delete": false,
    "schedule.toggle": false,  // 끄는 것도 사람 몫 — 조용히 멈추면 원인을 못 찾는다
    "routine.retry":   true,
    "engine.switch":   true,   // 죽은 엔진을 다른 곳으로 우회
    "ask":             true,
    "report":          true,
    "publish":         false   // 발행은 언제나 사람이 한다
  },
  analytics: { "schedule.read":true, "observe.write":true, "plan.propose":true, "ask":true, "report":true },
  scout:     { "web.read":true, "draft.write":true, "ask":true, "report":true },
  creation:  { "draft.write":true, "plan.propose":true, "ask":true, "report":true },
  strategy:  { "draft.write":true, "ask":true, "report":true },
  advisory:  { "draft.write":true, "comment.draft":true, "comment.post":false, "ask":true, "report":true },
  publishing:{ "draft.write":true, "ask":true, "report":true },
  graphic:   { "draft.write":true, "ask":true, "report":true },
  monetization:{ "draft.write":true, "ask":true, "report":true },
  editing:   { "draft.write":true, "html.build":true, "ask":true, "report":true }
};
function can(dept, act){ return !!(CAN[dept] && CAN[dept][act] === true); }
function denyNote(dept, act){
  return ((typeof MEMBERS!=="undefined" && MEMBERS[dept]) || dept)
       + " 은(는) '" + act + "' 권한이 없습니다";
}

/* ══ 맡은 일 (v309) ══
   위의 CAN 은 "해도 된다"일 뿐이다. 권한만 있으면 아무도 안 해도 아무 일이 안 일어난다.
   그래서 "이건 네 몫이다"를 따로 적는다.

   여기 적힌 것은 반드시 누군가 하고 있어야 한다.
   맡은 사람이 없거나, 있는데 기한이 지났으면 그건 사고다. 조용히 넘어가면 안 된다.

   every  — 몇 일마다 한 번은 있어야 하는가 (0이면 기한 없음)
   routine— 이 일을 실제로 굴리는 루틴 id (없으면 '아무도 안 하는 일')  */
const DUTY = {
  ops: [
    { id:"duty.schedule", 무엇:"스케줄을 훑어 겹침·몰림·멈춤을 찾는다",  every:7,  routine:null, 자체:true },
    { id:"duty.digest",   무엇:"하루 마감 보고를 올린다",                every:1,  routine:null, 자체:true },
    { id:"duty.triage",   무엇:"실패한 일을 먼저 보고 고칠 것은 고친다",   every:0,  routine:null, 자체:true }
  ],
  scout:     [ { id:"duty.news",    무엇:"고흥 소식을 취재해 우리 글로 다시 쓴다", every:3, routine:"rt_news" } ],
  creation:  [ { id:"duty.field",   무엇:"오늘의 밭을 남긴다",                  every:1, routine:"rt_field" },
    { id:"duty.story",  무엇:"고른 훅으로 동심파괴 대본을 쓴다",     every:1, routine:null, 자체:true } ],
  strategy:  [ { id:"duty.product", 무엇:"상품 글을 쓴다",                      every:7, routine:"rt_product" },
    { id:"duty.hook",   무엇:"동심파괴 훅 세 개를 올린다",           every:1, routine:null, 자체:true } ],
  advisory:  [ { id:"duty.comment", 무엇:"댓글·문의 답변 초안을 만든다",         every:1, routine:"rt_comment" } ],
  analytics: [
    { id:"duty.daily",  무엇:"어제 성과를 세 줄로 보고한다",       every:1,  routine:"rt_report" },
    { id:"duty.watch",  무엇:"카페를 살펴 숫자를 남긴다",          every:4,  routine:"rt_cafe_watch" },
    { id:"duty.plan",   무엇:"카페 개편안을 낸다",                every:31, routine:"rt_cafe_plan" },
    { id:"duty.cost",   무엇:"살림을 점검해 낭비를 찾는다",         every:8,  routine:"rt_cost" }
  ],
  // 아래 넷은 아직 채널이 열리지 않아 정기 몫이 없다. 비워 두되 비었다는 것을 드러낸다.
  publishing:  [ { id:"duty.video",   무엇:"승인된 동심파괴 대본을 PC에서 영상으로 만든다", every:1, routine:null, 자체:true } ],
  graphic:     [ { id:"duty.visual",  무엇:"썸네일·카드뉴스", every:0, routine:null, 대기:"유튜브를 열면 시작" } ],
  monetization:[ { id:"duty.concept", 무엇:"비주얼 방향",   every:0, routine:null, 대기:"카페 디자인 때 시작" } ],
  editing:     [ { id:"duty.build",   무엇:"스킨·페이지 구현", every:0, routine:null, 대기:"카페 디자인 때 시작" } ]
};
function dutiesOf(dept){ return DUTY[dept] || []; }

/* 맡은 일이 실제로 굴러가고 있는지 맞춰 본다.
   — 몫은 있는데 굴릴 루틴이 없다        → 아무도 안 하는 일
   — 루틴은 도는데 어느 몫인지 모른다     → 주인 없는 일
   — 굴러는 가는데 기한이 지났다          → 밀린 일 */
async function dutyCoverage(){
  const rts = useSupabase ? ((await supaSelect(ROUTINE_TABLE, "select=*&limit=50")) || []) : [];
  const byId = {}; for (const r of rts) byId[r.routine_id] = r;
  const today = kstParts().day;
  const 빈몫 = [], 밀림 = [], 꺼짐 = [], 주인없음 = [], 대기 = [];

  for (const dept of Object.keys(DUTY)){
    for (const d of dutiesOf(dept)){
      const who = (typeof MEMBERS!=="undefined" && MEMBERS[dept]) || dept;
      if (d.자체) continue;                                   // 총괄이 스스로 도는 것
      if (d.every === 0){ 대기.push({ 부서:dept, 이름:who, 몫:d.무엇, 사유:d.대기||"아직 아님" }); continue; }
      const rt = d.routine ? byId[d.routine] : null;
      if (!rt){ 빈몫.push({ 부서:dept, 이름:who, 몫:d.무엇, 왜:"굴릴 루틴이 없습니다" }); continue; }
      if (!rt.enabled){ 꺼짐.push({ 부서:dept, 이름:who, 몫:d.무엇, 루틴:rt.name }); continue; }
      if (rt.last_run_day){
        const gap = Math.round((Date.parse(today) - Date.parse(rt.last_run_day)) / 86400000);
        if (gap > d.every) 밀림.push({ 부서:dept, 이름:who, 몫:d.무엇, 지남:gap+"일", 기한:d.every+"일마다" });
      }
    }
  }
  const claimed = new Set();
  for (const dept of Object.keys(DUTY)) for (const d of dutiesOf(dept)) if (d.routine) claimed.add(d.routine);
  for (const r of rts) if (!claimed.has(r.routine_id))
    주인없음.push({ 루틴:r.name||r.routine_id, 부서:r.dept, 왜:"어느 몫인지 적혀 있지 않습니다" });

  const 탈 = 빈몫.length + 밀림.length + 꺼짐.length + 주인없음.length;
  return { ok:true, 문제:탈, 빈몫, 밀림, 꺼짐, 주인없음, 대기,
           전체몫: Object.keys(DUTY).reduce((n,d)=>n+dutiesOf(d).length,0) };
}

/* ══ 수시 질문 (v308) ══
   부서가 막히면 혼자 짐작하지 말고 물어야 한다. 짐작한 결과물은 매번 크게 고쳐야 하고,
   그건 학습 신호로도 못 쓴다. 질문은 결재판에 '확인 대기'로 올라간다. */
async function agentAsk(dept, question, opts){
  opts = opts || {};
  if (!can(dept, "ask")) return { ok:false, error:denyNote(dept, "ask") };
  if (!useSupabase) return { ok:false, error:"Supabase 미설정" };
  const genId = crypto.randomUUID();
  const who = (typeof MEMBERS!=="undefined" && MEMBERS[dept]) || dept;
  await cgInsert({
    generation_id: genId,
    topic: (opts.title || "여쭐 것") + " — " + who,
    target_channel: opts.channel || "",
    approval_status: "needs_input",
    stage: "ask",
    assigned_dept: dept,
    routine_id: opts.routine_id || null,
    ai_raw_output: String(question).slice(0,4000),
    blocked_reason: String(question).slice(0,300),
    created_at: new Date().toISOString(),
    heartbeat_at: new Date().toISOString()
  });
  await logReport({ kind:"ask", ref_id:genId, dept:dept,
    title:(opts.title||"질문") + " — " + who, status:"ok",
    summary:String(question).slice(0,200),
    detail:{ 보기: opts.choices || [], 이유: opts.why || "" } });
  return { ok:true, generation_id:genId };
}

/* ══ 카톡 말투 (v316) ══
   길게 쓰면 안 읽는다. 그렇다고 "실패했습니다"만 보내면 뭘 해야 할지 모른다.
   그래서 한 줄에 반드시 셋을 담는다 — 누가 · 무엇을 · 어디까지.

     서다은 · 고흥 유자축제 · 자료 읽는 중
     └ 부서       주제(경로)      지금 단계                          */
const STAGE_KR_S = {
  queued:"대기", photo:"사진 보는 중", research:"자료 읽는 중", director:"기준 잡는 중",
  write:"쓰는 중", critic:"검수 중", crossjudge:"교차 검증", adapt:"채널 맞춤",
  cards:"카드 구성", page:"페이지 구성", design:"디자인", build:"제작",
  publishing_check:"퍼블리싱 점검", threads:"스레드", ask:"물어봄",
  cancelled:"멈춤", done:"끝"
};
function whoKr(dept){ return (typeof MEMBERS!=="undefined" && MEMBERS[dept]) || dept || "?"; }
/* 한 건을 한 줄로. 30자 안쪽을 지킨다 — 폰에서 두 줄로 접히면 못 읽는다. */
function kLine(o){
  const who   = whoKr(o.dept);
  const topic = String(o.topic||"").replace(/\s*·\s*\d{4}-\d{2}-\d{2}\s*$/,"").slice(0,20);
  const stage = o.stage ? (STAGE_KR_S[o.stage] || o.stage) : "";
  const mark  = o.mark || "";
  let line = (mark?mark+" ":"") + who + " · " + topic + (stage ? " · " + stage : "");
  if (line.length > 30) line = line.slice(0,29) + "…";   // 폰에서 두 줄로 접히면 못 읽는다
  return line;
}

/* ══ 보고 대장 (v307) ══
   무엇을 하든 여기에 한 줄이 남는다. 성공도 실패도.
   "했는데 기록이 없다"는 상태를 없애는 것이 이 표의 목적이다. */
const REPORT_TABLE = "reports";
async function logReport(o){
  try{
    if (!useSupabase) return null;
    const id = "rp_" + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
    await supaInsert(REPORT_TABLE, {
      report_id: id,
      kind:    String(o.kind||"job").slice(0,20),
      ref_id:  o.ref_id ? String(o.ref_id).slice(0,60) : null,
      dept:    String(o.dept||"").slice(0,30),
      title:   String(o.title||"").slice(0,160),
      status:  ["ok","fixed","failed","skipped"].indexOf(o.status)>=0 ? o.status : "ok",
      summary: String(o.summary||"").slice(0,600),
      detail:  o.detail || {},
      notified: !!o.notified,
      day_kst: kstParts().day,
      created_at: new Date().toISOString()
    });
    return id;
  }catch(e){ console.error("보고 기록 실패:", String(e&&e.message||e)); return null; }
}

/* ══ 총괄 자가복구 (v307) ══
   사람을 부르기 전에 오세라가 먼저 본다.
   스스로 고칠 수 있는 것은 고치고, 고쳤더라도 반드시 보고를 남긴다.
   — 사장님 지시: "해결해도 보고는 해야 된다" */
async function opsTriage(rt, msg){
  const d = routineDiagnose(msg);
  const tried = [];
  let fixed = false;

  // (1) 한도·과부하·일시적 끊김 — 기다리면 풀린다. 다음 점검(5분 뒤)에 자동 재시도된다.
  if (/429|rate.?limit|quota|overload|timeout|ETIMEDOUT|ECONNRESET|fetch failed/i.test(String(msg))){
    tried.push("일시적인 문제로 판단 — 다음 점검에서 자동 재시도되도록 두었습니다");
    fixed = true;
  }
  // (2) 특정 엔진이 죽었으면 무료 풀로 우회할 수 있는지 본다
  else if (/ANTHROPIC|GEMINI|engine|모델/i.test(String(msg)) && typeof FREE_PROVIDERS !== "undefined"){
    try{
      const alive = (FREE_PROVIDERS||[]).filter(p=>p && !p.cooldownUntil || (p.cooldownUntil||0) < Date.now());
      if (alive.length){ tried.push("무료 엔진 " + alive.length + "곳이 살아 있어 그쪽으로 넘겼습니다"); fixed = true; }
      else tried.push("무료 엔진도 전부 쉬는 중이라 넘기지 못했습니다");
    }catch(e){ tried.push("엔진 상태를 확인하지 못했습니다"); }
  }
  // (3) 표·권한 문제 — 사람만 고칠 수 있다
  else if (/PGRST|does not exist|42P01|401|403|JWT|apikey|RLS/i.test(String(msg))){
    tried.push("설정 문제라 제가 손댈 수 없습니다");
  }
  else tried.push("원인을 짚지 못해 그대로 두었습니다");

  const rid = await logReport({
    kind: "recovery", ref_id: rt.routine_id, dept: "ops",
    title: (rt.name||rt.routine_id) + " — 총괄 확인",
    status: fixed ? "fixed" : "failed",
    summary: (fixed ? "제가 처리했습니다. " : "제 선에서 해결하지 못했습니다. ") + d.why,
    detail: { 원인:d.why, 할일:d.todo, 시도:tried, 원문:String(msg).slice(0,300), 담당:rt.dept },
    notified: !fixed
  });

  // 못 고친 것만 즉시 부른다. 고친 것은 하루 마감 보고에 담긴다.
  if (!fixed){
    const t = "⚠️ " + whoKr(rt.dept) + " · " + String(rt.name||rt.routine_id).slice(0,20) + " · 멈춤\n\n"
      + d.why + "\n"
      + "→ " + d.todo;
    await kakaoNotify(t, process.env.APP_URL || "").catch(()=>{});
  }
  return { fixed, reportId: rid, why: d.why, tried };
}

/* 오류 문구를 사람이 읽을 수 있는 원인과 할 일로 바꾼다.
   "HTTP 500" 만 보내면 받아도 뭘 해야 할지 모른다. */
function routineDiagnose(msg){
  const m = String(msg||"");
  if (/PGRST|relation .* does not exist|42P01/i.test(m))
    return { why:"작업표에 필요한 칸이 없습니다", todo:"v306 마이그레이션 SQL을 아직 안 돌리셨는지 확인해 주세요" };
  if (/401|403|JWT|apikey|RLS/i.test(m))
    return { why:"데이터베이스 접근이 거부됐습니다", todo:"렌더 환경변수 SUPABASE_KEY 에 Supabase 의 Secret key 가 들어 있는지 확인해 주세요" };
  if (/429|rate.?limit|quota|overload/i.test(m))
    return { why:"AI 호출 한도에 걸렸습니다", todo:"잠시 뒤 자동으로 다시 시도합니다. 계속되면 무료 풀 키를 늘려 주세요" };
  if (/timeout|ETIMEDOUT|ECONNRESET|fetch failed|ENOTFOUND/i.test(m))
    return { why:"바깥 서버와 연결이 끊겼습니다", todo:"대개 저절로 풀립니다. 30분 넘게 이어지면 알려 주세요" };
  if (/API key|ANTHROPIC|GEMINI|미설정/i.test(m))
    return { why:"AI 열쇠가 없거나 잘못됐습니다", todo:"렌더 환경변수에서 키를 확인해 주세요" };
  return { why:"알 수 없는 문제입니다", todo:"설정 › 진단 화면에서 최근 오류를 확인해 주세요" };
}
const ROUTINE_MIN_HOUR = 6, ROUTINE_MAX_HOUR = 23;

function kstParts(){
  const d = new Date(Date.now() + 9*3600*1000);   // UTC+9
  return {
    day:  d.toISOString().slice(0,10),            // YYYY-MM-DD
    hour: d.getUTCHours(),
    dow:  d.getUTCDay(),                          // 0=일
    date: d.getUTCDate()
  };
}

/* 오늘 이 루틴을 돌려야 하는가 */
function routineDue(rt, now){
  if (!rt.enabled) return false;
  if (rt.last_run_day === now.day) return false;              // 하루 한 번
  const h = Math.min(ROUTINE_MAX_HOUR, Math.max(ROUTINE_MIN_HOUR, Number(rt.at_hour)||9));
  if (now.hour < h) return false;                             // 아직 이르다
  const days = Array.isArray(rt.days) ? rt.days : null;
  if (rt.freq === "weekly")  return !days || !days.length || days.indexOf(now.dow) >= 0;
  if (rt.freq === "monthly") return !days || !days.length || days.indexOf(now.date) >= 0;
  return true;                                                // daily
}

async function runRoutines(){
  if (!AUTO_WORK) return;
  if (!useSupabase) return;
  const now = kstParts();
  if (now.hour < ROUTINE_MIN_HOUR) return;   // 새벽엔 아무것도 하지 않는다
  let list = [];
  try { list = await supaSelect(ROUTINE_TABLE, "enabled=eq.true&select=*&limit=50"); }
  catch(e){ console.error("루틴 조회 실패:", String(e&&e.message||e)); return; }
  if (!Array.isArray(list) || !list.length) return;

  for (const rt of list){
    if (!routineDue(rt, now)) continue;
    /* 살림 점검은 AI 를 부르지 않는다. 숫자를 세는 일이라 계산으로 끝난다.
       AI 에게 시키면 돈을 쓰면서 돈 아끼는 법을 묻는 꼴이 된다. */
    if (rt.routine_id === "rt_cost"){
      try{
        await runCostAudit(true);
        await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(rt.routine_id), {
          last_run_day: now.day, last_run_at: new Date().toISOString(), fail_count:0, last_error:"" });
      }catch(e){ console.error("살림 점검 실패:", String(e&&e.message||e)); }
      continue;
    }
    // 먼저 표시하지 않는다 — 실제로 시작된 뒤에 적어야 건너뛴 날이 안 생긴다
    try {
      const genId = crypto.randomUUID();
      const topic = rt.name + " · " + now.day;
      await cgInsert({
        generation_id: genId,
        topic: topic,
        target_channel: rt.channel || "",
        approval_status: "processing",
        stage: "queued",
        created_at: new Date().toISOString(),
        heartbeat_at: new Date().toISOString(),
        routine_id: rt.routine_id,
        assigned_dept: rt.dept
      });
      pipeRun(genId, {
        topic: topic,
        channels: rt.channel ? [rt.channel] : [],
        source: rt.brief || "",
        answers: [],
        refUrls: [],
        dept: rt.dept
      }).catch(e=>console.error("루틴 파이프 예외:", rt.routine_id, String(e&&e.message||e)));

      await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(rt.routine_id), {
        last_run_day: now.day,
        last_run_at: new Date().toISOString(),
        last_gen_id: genId,
        fail_count: 0,
        last_error: ""
      });
      console.log("루틴 시작:", rt.routine_id, "→", rt.dept, topic);
      await logReport({
        kind:"routine", ref_id:rt.routine_id, dept:rt.dept,
        title:(rt.name||rt.routine_id) + " 시작",
        status:"ok",
        summary:((typeof MEMBERS!=="undefined" && MEMBERS[rt.dept])||rt.dept) + "에게 넘겼습니다 — " + topic,
        detail:{ 작업번호:genId, 채널:rt.channel||"(없음)", 시각:now.hour+"시" }
      });
    } catch(e){
      const msg = String(e&&e.message||e).slice(0,300);
      const n = (Number(rt.fail_count)||0) + 1;
      console.error("루틴 실패:", rt.routine_id, msg);
      await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(rt.routine_id), {
        fail_count: n, last_error: msg
      }).catch(()=>{});
      // last_run_day 는 건드리지 않는다 — 다음 점검(5분 뒤)에서 다시 시도한다.
      // 실패는 매번 대장에 남긴다. 조용히 넘어가는 실패가 제일 나쁘다.
      await logReport({
        kind:"routine", ref_id:rt.routine_id, dept:rt.dept,
        title:(rt.name||rt.routine_id) + " 실패",
        status:"failed", summary:"연속 " + n + "회째 실패", detail:{ 원문:msg }
      });
      // 세 번 내리 실패하면 스스로 푸는 문제가 아니다. 그때 총괄이 나선다.
      if (n === 3) opsTriage(rt, msg).catch(()=>{});
    }
  }
}
/* ══ 하루 마감 보고 (v307) ══
   오늘 무엇을 했는지 하루 한 번 통째로 알린다.
   실패만 알리면 "조용하다 = 잘 돌아간다"인지 "조용하다 = 죽었다"인지 알 수 없다. */
const DIGEST_HOUR = 21;
let _digestDay = "";
async function runDailyDigest(force){
  if (!AUTO_WORK && !force) return { ok:true, skipped:"자동 꺼짐" };
  if (!useSupabase) return { ok:false, skipped:"supabase" };
  const now = kstParts();
  if (!force){
    if (now.hour < DIGEST_HOUR) return { ok:true, skipped:"이른 시각" };
    // 서버가 다시 떠도 오늘 보냈는지 안다 — 같은 보고를 두 번 보내지 않는다
    DB.state = DB.state || {};
    if (!_digestDay && DB.state.digestDay) _digestDay = DB.state.digestDay;
    if (_digestDay === now.day)  return { ok:true, skipped:"오늘 이미 보냄" };
  }
  let rows = [];
  try{ rows = await supaSelect(REPORT_TABLE,
    "day_kst=eq."+encodeURIComponent(now.day)+"&select=kind,dept,title,status,summary&order=created_at.asc&limit=100"); }
  catch(e){ return { ok:false, error:String(e&&e.message||e) }; }
  rows = rows || [];

  const done   = rows.filter(r=>r.kind==="routine" && r.status==="ok");
  const failed = rows.filter(r=>r.status==="failed");
  const fixed  = rows.filter(r=>r.status==="fixed");
  const nm = d => (typeof MEMBERS!=="undefined" && MEMBERS[d]) || d || "";

  /* 지금 일이 어디까지 갔는지 — 이게 제일 궁금한 것이다 */
  let live = [];
  try{ live = (await supaSelect(CG_TABLE,
    "approval_status=in.(processing,pending,needs_input)&select=topic,stage,assigned_dept,approval_status&limit=20")) || []; }
  catch(e){}
  const wait = live.filter(r=>r.approval_status==="pending");
  const askn = live.filter(r=>r.approval_status==="needs_input");
  const runn = live.filter(r=>r.approval_status==="processing");

  let t = "📋 " + now.day.slice(5) + " 오늘\n";
  t += "넘긴 일 " + done.length + " · 처리 " + fixed.length + " · 문제 " + failed.length + "\n";

  if (runn.length){
    t += "\n[ 하는 중 ]\n" + runn.slice(0,6).map(r=>
      kLine({ dept:r.assigned_dept, topic:r.topic, stage:r.stage })).join("\n") + "\n";
  }
  if (wait.length || askn.length){
    t += "\n[ 내 차례 " + (wait.length+askn.length) + " ]\n"
      + wait.slice(0,4).map(r=>kLine({ dept:r.assigned_dept, topic:r.topic, stage:"결재 기다림", mark:"●" })).join("\n")
      + (wait.length&&askn.length ? "\n" : "")
      + askn.slice(0,3).map(r=>kLine({ dept:r.assigned_dept, topic:r.topic, stage:"물어봄", mark:"?" })).join("\n") + "\n";
  }
  if (fixed.length){
    t += "\n[ 총괄이 처리 ]\n" + fixed.slice(0,3).map(r=>
      "🔧 " + whoKr(r.dept) + " · " + String(r.title||"").replace(/ — 총괄 확인$/,"").slice(0,20)).join("\n") + "\n";
  }
  if (failed.length){
    const uniq = [];
    for (const r of failed){ if (!uniq.some(u=>u.title===r.title)) uniq.push(r); }
    t += "\n[ 손이 필요 ]\n" + uniq.slice(0,3).map(r=>
      "⚠️ " + whoKr(r.dept) + " · " + String(r.title||"").slice(0,22)).join("\n") + "\n";
  }
  if (!rows.length && !live.length) t += "\n오늘 아무것도 안 돌았습니다. 정기 일감이 꺼져 있는지 봐 주세요.\n";

  await kakaoNotify(t, process.env.APP_URL || "").catch(()=>{});
  await logReport({ kind:"digest", dept:"ops", title:"하루 마감 보고", status:"ok",
    summary:"일감 "+done.length+" · 처리 "+fixed.length+" · 남음 "+failed.length,
    detail:{ 건수: rows.length }, notified:true });
  _digestDay = now.day;
  DB.state = DB.state || {}; DB.state.digestDay = now.day;
  try{ saveDB(); }catch(e){}
  return { ok:true, sent:true, done:done.length, fixed:fixed.length, failed:failed.length };
}

setInterval(()=>{ runRoutines().catch(e=>console.error("루틴 예외:", String(e&&e.message||e))); }, SCHED_INTERVAL_MS);
setInterval(()=>{ runDailyDigest().catch(e=>console.error("마감 보고 예외:", String(e&&e.message||e))); }, SCHED_INTERVAL_MS);

/* ══ 총괄의 스케줄 점검 (v308) ══
   오세라가 주 1회 스케줄을 훑는다. 시각을 옮기는 것까지는 스스로 하고,
   그 밖의 것(만들기·없애기·끄기)은 여쭙기만 한다.
   — 총괄에게 다 맡기면 총괄이 병목이 되고, 조용히 꺼진 루틴은 원인을 못 찾는다. */
let _schedDay = "";
async function opsReviewSchedule(force){
  if (!AUTO_WORK && !force) return { ok:true, skipped:"자동 꺼짐" };
  if (!useSupabase) return { ok:false, skipped:"supabase" };
  if (!can("ops","schedule.read")) return { ok:false, error:denyNote("ops","schedule.read") };
  const now = kstParts();
  if (!force){
    if (now.dow !== 1 || now.hour !== 7) return { ok:true, skipped:"점검 시간 아님" };  // 월 07시
    if (_schedDay === now.day) return { ok:true, skipped:"이번 주 이미 봄" };
  }
  const rts = (await supaSelect(ROUTINE_TABLE, "select=*&order=at_hour.asc&limit=50")) || [];
  const fixed = [], asks = [];

  // (1) 같은 시각에 겹친 것 — 스스로 옮긴다
  const bySlot = {};
  for (const r of rts){ if(!r.enabled) continue; (bySlot[r.at_hour] = bySlot[r.at_hour] || []).push(r); }
  for (const h of Object.keys(bySlot)){
    const group = bySlot[h];
    if (group.length < 2) continue;
    for (let i = 1; i < group.length; i++){
      const r = group[i];
      let to = Number(h) + i;
      while (to <= ROUTINE_MAX_HOUR && bySlot[to] && bySlot[to].length) to++;
      if (to > ROUTINE_MAX_HOUR) continue;                       // 밀 자리가 없다
      if (!can("ops","schedule.shift")) continue;
      await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(r.routine_id), { at_hour: to });
      fixed.push((r.name||r.routine_id) + " " + h + "시 → " + to + "시 (겹침)");
      (bySlot[to] = bySlot[to] || []).push(r);
    }
  }

  // (2) 한 사람에게 몰린 것 — 옮길 자리를 제가 못 정한다. 여쭌다.
  const load = {};
  for (const r of rts){ if(r.enabled) load[r.dept] = (load[r.dept]||0) + 1; }
  for (const d of Object.keys(load)){
    if (load[d] >= 3 && d !== "ops")
      asks.push(((typeof MEMBERS!=="undefined" && MEMBERS[d])||d) + " 한 사람에게 일감이 " + load[d] + "개 몰려 있습니다");
  }

  // (3) 계속 실패하는 것 — 끄는 것은 제 권한이 아니다
  for (const r of rts){
    if (Number(r.fail_count) >= 5)
      asks.push((r.name||r.routine_id) + " 이(가) " + r.fail_count + "번째 실패 중입니다 (" + String(r.last_error||"").slice(0,60) + ")");
  }

  // (4) 오래 안 돈 것
  for (const r of rts){
    if (!r.enabled || !r.last_run_day) continue;
    const gap = Math.round((Date.parse(now.day) - Date.parse(r.last_run_day)) / 86400000);
    if (r.freq === "daily" && gap >= 3)
      asks.push((r.name||r.routine_id) + " 이(가) " + gap + "일째 돌지 않았습니다");
  }

  // (5) v309 — 맡은 일이 실제로 굴러가는가.
  //     겹침·몰림보다 이게 먼저다. 아무도 안 하고 있는 일이 제일 무섭다.
  let cov = { 문제:0, 빈몫:[], 밀림:[], 꺼짐:[], 주인없음:[] };
  try { cov = await dutyCoverage(); } catch(e){ /* 못 재도 점검은 계속한다 */ }
  for (const x of cov.빈몫)     asks.push("⛔ " + x.이름 + " 의 몫 '" + x.몫 + "' — " + x.왜);
  for (const x of cov.꺼짐)     asks.push("⛔ " + x.이름 + " 의 몫 '" + x.몫 + "' — 루틴이 꺼져 있습니다");
  for (const x of cov.밀림)     asks.push("⏰ " + x.이름 + " 의 몫 '" + x.몫 + "' — " + x.지남 + "째 안 됐습니다 (" + x.기한 + ")");
  for (const x of cov.주인없음) asks.push("❓ 루틴 '" + x.루틴 + "' — " + x.왜);

  await logReport({ kind:"audit", dept:"ops", title:"주간 스케줄 점검",
    status: fixed.length ? "fixed" : "ok",
    summary: fixed.length ? ("겹친 " + fixed.length + "건을 제가 옮겼습니다") : "고칠 것은 없었습니다",
    detail:{ 옮김:fixed, 여쭐것:asks, 일감수:rts.length,
             맡은일:{ 전체:cov.전체몫, 빈몫:cov.빈몫.length, 밀림:cov.밀림.length,
                     꺼짐:cov.꺼짐.length, 주인없음:cov.주인없음.length } } });

  if (asks.length){
    await agentAsk("ops",
      "스케줄을 살펴봤습니다. 제 선에서 정할 수 없는 것들입니다.\n\n"
      + asks.map((a,i)=>(i+1)+". "+a).join("\n")
      + (fixed.length ? ("\n\n(겹친 것 " + fixed.length + "건은 제가 옮겨 두었습니다: " + fixed.join(" / ") + ")") : "")
      + "\n\n어떻게 할까요?",
      { title:"스케줄 상의", why:"루틴을 만들거나 끄는 것은 제 권한이 아닙니다" });
  }
  _schedDay = now.day;
  return { ok:true, fixed, asks };
}
setInterval(()=>{ opsReviewSchedule().catch(e=>console.error("스케줄 점검 예외:", String(e&&e.message||e))); }, SCHED_INTERVAL_MS);

/* ══ 맡은 일 매일 확인 (v309) ══
   주 1회로는 늦다. 아무도 안 하는 일은 하루만 지나도 하루치가 빈다.
   조용히 비는 것이 제일 위험하므로 매일 아침 확인해 대장에 남긴다. */
const DUTY_HOUR = 7;
let _dutyDay = "", _dutySig = "";
async function runDutyCheck(force){
  if (!AUTO_WORK && !force) return { ok:true, skipped:"자동 꺼짐" };
  if (!useSupabase) return { ok:false, skipped:"supabase" };
  const now = kstParts();
  /* v324: 렌더 무료 서버는 수시로 다시 뜬다. 그때 머릿속 기억이 지워져
     같은 점검이 하루에 몇 번씩 돌았다(22:04·22:49·23:01…).
     그래서 표에 적어 둔다 — 다시 떠도 오늘 봤는지 안다. */
  DB.state = DB.state || {};
  if (!_dutyDay && DB.state.dutyDay) _dutyDay = DB.state.dutyDay;
  if (!_dutySig && DB.state.dutySig) _dutySig = DB.state.dutySig;
  if (!force){
    if (now.hour < DUTY_HOUR) return { ok:true, skipped:"이른 시각" };
    if (_dutyDay === now.day)  return { ok:true, skipped:"오늘 이미 봄" };
  }
  const cov = await dutyCoverage();
  const 급함 = cov.빈몫.length + cov.꺼짐.length;      // 아예 아무도 안 하는 일

  /* v324: 결과가 지난번과 같으면 적지 않는다.
     "전부 굴러가고 있습니다"가 시각만 바뀐 채 쌓이면 정작 볼 것이 묻힌다.
     달라졌을 때만 남긴다 — 보고는 변화를 알리는 것이지 생존 신고가 아니다. */
  const sig = [cov.문제, cov.빈몫.length, cov.밀림.length, cov.꺼짐.length, cov.주인없음.length].join("/");
  if (!force && _dutySig === sig){
    _dutyDay = now.day;
    DB.state.dutyDay = now.day; try{ saveDB(); }catch(e){}
    return { ok:true, skipped:"지난번과 같음", ...cov };
  }
  _dutySig = sig;

  await logReport({
    kind:"duty", dept:"ops", title:"맡은 일 점검",
    status: cov.문제 ? (급함 ? "failed" : "ok") : "ok",
    summary: cov.문제
      ? ("몫 " + cov.전체몫 + "개 중 " + cov.문제 + "개에 문제가 있습니다"
         + (급함 ? " (아무도 안 하는 일 " + 급함 + "개)" : " (밀린 일)"))
      : ("몫 " + cov.전체몫 + "개 전부 굴러가고 있습니다"),
    detail: cov
  });
  // 아무도 안 하고 있는 일은 즉시 알린다. 밀린 것은 마감 보고에 담긴다.
  if (급함){
    const lines = [].concat(
      cov.빈몫.map(x=>"⛔ " + x.이름 + " · " + String(x.몫).slice(0,18) + " · 루틴 없음"),
      cov.꺼짐.map(x=>"⛔ " + x.이름 + " · " + String(x.몫).slice(0,18) + " · 꺼져 있음")
    );
    await kakaoNotify("⛔ 아무도 안 하는 일 " + lines.length + "건\n\n" + lines.join("\n")
      + "\n\n→ 루틴을 켜 주세요", process.env.APP_URL || "").catch(()=>{});
  }
  _dutyDay = now.day;
  DB.state.dutyDay = now.day; DB.state.dutySig = sig;
  try{ saveDB(); }catch(e){}
  return { ok:true, ...cov };
}
setInterval(()=>{ runDutyCheck().catch(e=>console.error("맡은 일 점검 예외:", String(e&&e.message||e))); }, SCHED_INTERVAL_MS);
setTimeout(()=>{ runRoutines().catch(()=>{}); }, 45000);

// ─────────────────────────────────────────────────────────────
// v254: 통합 인증
//   관제탑(Streamlit)과 v249 앱이 각각 따로 로그인하던 것을 백엔드로 일원화한다.
//   토큰은 상태를 저장하지 않는 서명 방식이라 서버가 재시작해도 유효하다.
//   (무료 인스턴스는 자주 재시작되므로 메모리 저장은 부적합)
// ─────────────────────────────────────────────────────────────
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const REQUIRE_AUTH   = /^(1|true|yes|on)$/i.test(process.env.REQUIRE_AUTH || "");
const TOKEN_TTL_MS   = 365 * 24 * 60 * 60 * 1000;   // 1년(v337) — 비밀번호를 바꾸면 모든 기기에서 풀린다

function signToken(expMs){
  const h = crypto.createHmac("sha256", ADMIN_PASSWORD || "no-password")
                  .update(String(expMs)).digest("hex").slice(0, 32);
  return Buffer.from(String(expMs)).toString("base64url") + "." + h;
}
function issueToken(){
  const exp = Date.now() + TOKEN_TTL_MS;
  return { token: signToken(exp), expires: exp };
}
function verifyToken(tok){
  if (!ADMIN_PASSWORD) return !REQUIRE_AUTH;     // 잠금을 켰는데 비밀번호가 없으면 아무도 못 들어온다(v331)
  if (!tok || typeof tok !== "string") return false;
  const [b64, sig] = tok.split(".");
  if (!b64 || !sig) return false;
  let exp;
  try { exp = Number(Buffer.from(b64, "base64url").toString()); } catch { return false; }
  if (!exp || Date.now() > exp) return false;
  const expected = signToken(exp).split(".")[1];
  // 타이밍 공격 방지
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch { return false; }
}
function tokenFromReq(req){
  const h = req.headers["authorization"] || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  return req.headers["x-auth-token"] || (req.query && req.query.token) || "";
}

// 인증 없이도 열려 있어야 하는 경로
const AUTH_FREE = new Set(["/api/ping", "/api/login", "/api/auth-check", "/api/health", "/api/vnext/health"]);

app.use((req, res, next)=>{ if (req.method !== "GET" && req.method !== "OPTIONS" && !/^\/api\/(pc\/|ping|login|auth-check|health)/.test(req.path)) _userAt = Date.now(); next(); });   // v346: 사람이 누른 요청만 '빨리 저장'으로 친다
app.use((req, res, next)=>{
  if (!REQUIRE_AUTH) return next();
  if (!req.path.startsWith("/api/")) return next();
  if (AUTH_FREE.has(req.path)) return next();
  // 새 창으로 여는 문서는 출입증을 못 붙이므로, 그 문서만의 열람표(t)가 맞을 때만 연다
  if (req.method === "GET" && req.query.t && (req.path === "/api/inbox/view" || req.path === "/api/project-meetings/view")){
    const it = (req.path === "/api/inbox/view" ? DB.pubInbox || [] : DB.projectMeetings || []).find(x=>String(x.id)===String(req.query.id));
    if (it && it.token && String(it.token) === String(req.query.t)) return next();
  }
  if (verifyToken(tokenFromReq(req))) return next();
  return res.status(401).json({ ok:false, error:"인증이 필요합니다", code:"AUTH_REQUIRED" });
});

let _loginFails = [];   // 비밀번호를 마구 넣어 보는 것 막기: 10분에 10번까지
app.post("/api/login", (req, res)=>{
  _loginFails = _loginFails.filter(t=>Date.now()-t < 600000);
  if (_loginFails.length >= 10) return res.status(429).json({ ok:false, error:"여러 번 틀렸어요. 10분 뒤에 다시 해 주세요" });
  const pw = String((req.body && req.body.password) || "");
  if (!ADMIN_PASSWORD && REQUIRE_AUTH) return res.status(503).json({ ok:false, code:"NO_PASSWORD", error:"아직 비밀번호가 없어요. Render의 Environment에 ADMIN_PASSWORD를 넣고 저장해 주세요" });
  if (!ADMIN_PASSWORD){
    // 비밀번호가 설정되지 않은 상태 — 잠기지 않도록 통과시키되 경고를 준다
    return res.json({ ok:true, ...issueToken(), warning:"ADMIN_PASSWORD 미설정: 누구나 접속 가능합니다" });
  }
  let ok = false;
  try {
    const a = Buffer.from(pw), b = Buffer.from(ADMIN_PASSWORD);
    ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { ok = false; }
  if (!ok){ _loginFails.push(Date.now()); return res.status(401).json({ ok:false, error:"비밀번호가 올바르지 않습니다" }); }
  res.json({ ok:true, ...issueToken() });
});

app.get("/api/auth-check", (req, res)=>{
  res.json({
    ok: verifyToken(tokenFromReq(req)),
    required: REQUIRE_AUTH,
    passwordSet: !!ADMIN_PASSWORD
  });
});

// ─────────────────────────────────────────────────────────────
// v253: Threads 발행 · 자동 답글
//   Streamlit 관제탑은 유휴 시 잠들어 예약 발행과 댓글 감시를 못 한다.
//   토큰도 한 군데서만 관리해야 갱신 시 빠뜨리지 않는다. 그래서 여기에 둔다.
// ─────────────────────────────────────────────────────────────
const TH_BASE = "https://graph.threads.net/v1.0";
const TH_TEXT_LIMIT = 500;
const TH_POLL_MS = 10 * 60 * 1000;   // 댓글 감시 주기

async function supaSelect(table, query){
  const r = await fetch(SUPA_URL+"/rest/v1/"+table+"?"+query, {
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH }
  });
  if (!r.ok) throw new Error(table+" select HTTP "+r.status);
  return await r.json();
}
async function supaInsert(table, row){
  const r = await fetch(SUPA_URL+"/rest/v1/"+table, {
    method:"POST",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
              "Content-Type":"application/json", Prefer:"return=minimal" },
    body: JSON.stringify([row])
  });
  if (!r.ok) console.error("저장 실패:", table, "HTTP "+r.status, (await r.text().catch(()=>"")).slice(0,200));
  return r.ok;
}
/* v333: 작업 칸(content_generations)이 저장되지 않으면 AI 를 부르지 않는다.
   번호 모양이 표(uuid)와 달라 저장이 거절됐는데도 그대로 진행해, 8월 정기 작업 결과가 남지 않았다. */
async function cgInsert(row){
  if (!(await supaInsert(CG_TABLE, row))) throw new Error("작업을 저장하지 못해 시작하지 않았어요 ("+(row.topic||"제목 없음")+")");
}

// 토큰은 registered_services 에 등록된 것을 우선 쓰고, 없으면 환경변수
async function threadsCreds(){
  if (useSupabase){
    try {
      const rows = await supaSelect("registered_services",
        "service_type=eq.Threads%20API&is_active=eq.true&select=api_key,endpoint_url&limit=1");
      if (rows && rows[0] && rows[0].api_key && rows[0].endpoint_url){
        return { token: rows[0].api_key, userId: rows[0].endpoint_url };
      }
    } catch(e){ /* 환경변수로 폴백 */ }
  }
  return {
    token: process.env.THREADS_ACCESS_TOKEN || "",
    userId: process.env.THREADS_USER_ID || ""
  };
}

async function thPost(userId, token, path, body){
  const form = new URLSearchParams({ ...body, access_token: token });
  const r = await fetch(`${TH_BASE}/${path}`, {
    method:"POST",
    headers:{ "Content-Type":"application/x-www-form-urlencoded" },
    body: form
  });
  const j = await r.json().catch(()=>({}));
  if (j.error) throw new Error((j.error.code||"")+" "+(j.error.message||""));
  if (!r.ok) throw new Error("HTTP "+r.status+": "+JSON.stringify(j).slice(0,200));
  return j;
}

// 글 하나 발행 (컨테이너 생성 -> publish 2단계)
async function threadsCreatePost(userId, token, text, replyToId){
  const t = String(text||"").trim();
  if (!t) throw new Error("본문이 비어 있습니다");
  if (t.length > TH_TEXT_LIMIT) throw new Error(`본문 ${t.length}자, 최대 ${TH_TEXT_LIMIT}자`);
  const payload = { media_type:"TEXT", text:t };
  if (replyToId) payload.reply_to_id = String(replyToId);
  const c = await thPost(userId, token, `${userId}/threads`, payload);
  if (!c.id) throw new Error("컨테이너 생성 실패");
  const p = await thPost(userId, token, `${userId}/threads_publish`, { creation_id: c.id });
  if (!p.id) throw new Error("발행 실패");
  return p.id;
}

// 체인 발행: 배치 API가 없어 앞 글 id 를 받아가며 순차로 올린다
async function threadsPublishChain(parts, generationId){
  const { token, userId } = await threadsCreds();
  if (!token || !userId) throw new Error("Threads 인증정보가 없습니다");

  const ids = [];
  let parent = null;
  for (let i=0; i<parts.length; i++){
    try {
      const id = await threadsCreatePost(userId, token, parts[i], parent);
      ids.push(id); parent = id;
      if (useSupabase){
        await supaInsert("threads_posts", {
          media_id:id, generation_id:generationId||null,
          text_preview:String(parts[i]).slice(0,200), is_chain_head:(i===0)
        }).catch(()=>{});
      }
    } catch(e){
      // 이미 올라간 글은 되돌릴 수 없다. 어디까지 갔는지 알려야 한다.
      throw new Error(`${i+1}번째 실패(${e.message}). 이미 발행됨 ${ids.length}건: ${ids.join(",")}`);
    }
    if (i < parts.length-1) await new Promise(r=>setTimeout(r, 2000));
  }
  return ids;
}

async function threadsLimit(){
  const { token, userId } = await threadsCreds();
  if (!token || !userId) return { error:"인증정보 없음" };
  const r = await fetch(`${TH_BASE}/${userId}/threads_publishing_limit?fields=quota_usage,config&access_token=${encodeURIComponent(token)}`);
  const j = await r.json().catch(()=>({}));
  if (j.error) return { error:(j.error.message||"조회 실패") };
  const row = (j.data||[{}])[0] || {};
  const used = Number(row.quota_usage||0);
  const total = Number((row.config||{}).quota_total||250);
  return { used, total, remaining: Math.max(0, total-used) };
}

// 댓글 감시 → 키워드 자동 답글 (중복 방지 필수)
async function threadsPollReplies(){
  if (!useSupabase) return { skipped:"supabase off" };
  const { token, userId } = await threadsCreds();
  if (!token || !userId) return { skipped:"인증정보 없음" };

  let rules = [], posts = [], repliedSet = new Set();
  try {
    rules = await supaSelect("threads_auto_replies", "is_active=eq.true&select=trigger_keyword,reply_content");
    if (!rules.length) return { skipped:"활성 규칙 없음" };
    posts = await supaSelect("threads_posts",
      "watch_replies=eq.true&is_chain_head=eq.true&select=media_id&order=posted_at.desc&limit=20");
    const done = await supaSelect("threads_replied", "select=reply_to_id");
    repliedSet = new Set((done||[]).map(d=>d.reply_to_id));
  } catch(e){ return { error:e.message }; }

  let count = 0;
  for (const p of posts){
    let replies = [];
    try {
      const r = await fetch(`${TH_BASE}/${p.media_id}/replies?fields=id,text&access_token=${encodeURIComponent(token)}`);
      const j = await r.json().catch(()=>({}));
      replies = j.data || [];
    } catch(e){ continue; }

    for (const rep of replies){
      if (!rep.id || repliedSet.has(rep.id)) continue;
      const body = rep.text || "";
      const hit = rules.find(ru => ru.trigger_keyword && body.includes(ru.trigger_keyword));
      if (!hit) continue;
      try {
        await threadsCreatePost(userId, token, hit.reply_content, rep.id);
        repliedSet.add(rep.id);
        await supaInsert("threads_replied", {
          reply_to_id:rep.id, media_id:p.media_id, keyword:hit.trigger_keyword
        });
        count++;
        await new Promise(r=>setTimeout(r, 1500));
      } catch(e){ console.error("자동 답글 실패:", e.message); }
    }
  }
  return { replied: count };
}

setInterval(()=>{ threadsPollReplies().catch(e=>console.error("댓글 감시 예외:", e.message)); }, TH_POLL_MS);

// ─────────────────────────────────────────────────────────────
// v257: 콘텐츠 파이프라인 (Streamlit/LangGraph 에서 이식)
//   디렉터 → 작성 → 검수(재작성 루프) → 채널별 재가공 → 스레드 체인
//   실행은 수 분이 걸리므로 요청은 즉시 반환하고 백그라운드로 돌린다.
//   진행 상황은 content_generations 행으로만 주고받는다(관제탑 방식과 동일).
// ─────────────────────────────────────────────────────────────
const CG_TABLE = "content_generations";
const PIPE_PASS_SCORE     = Number(process.env.PASS_SCORE || 85);
const PIPE_CREATIVITY_MIN = Number(process.env.CREATIVITY_MIN || 70);
const PIPE_MAX_REVISIONS  = Number(process.env.MAX_REVISIONS || 3);

async function supaPatch(table, query, patch){
  const r = await fetch(SUPA_URL+"/rest/v1/"+table+"?"+query, {
    method:"PATCH",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
              "Content-Type":"application/json", Prefer:"return=minimal" },
    body: JSON.stringify(patch)
  });
  if (!r.ok) console.error("고쳐 쓰기 실패:", table, "HTTP "+r.status, (await r.text().catch(()=>"")).slice(0,200));
  return r.ok;
}
async function supaInsertReturn(table, row){
  const r = await fetch(SUPA_URL+"/rest/v1/"+table, {
    method:"POST",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
              "Content-Type":"application/json", Prefer:"return=representation" },
    body: JSON.stringify([row])
  });
  if (!r.ok) throw new Error(table+" insert HTTP "+r.status);
  const j = await r.json();
  return Array.isArray(j) ? j[0] : null;
}

function pipeJson(text){
  const t = String(text||"").replace(/^```(?:json)?/gm,"").replace(/```$/gm,"").trim();
  try { return JSON.parse(t); } catch(_){}
  const m = t.match(/\{[\s\S]*\}/);
  if (m){ try { return JSON.parse(m[0]); } catch(_){} }
  return {};
}

// 브랜드 보이스 + 누적 규칙을 프롬프트 블록으로
/* 파이프라인에 들어가는 배경 지식.
   v285 이전에는 Supabase의 brand_voice·learned_rules 두 표만 읽었는데
   설정 화면과 학습 검토는 DB 쪽(brandProfile·projRules·deptKnowledge)에 쌓고 있었다.
   두 표가 0건이라 파이프라인은 아무것도 배우지 못한 채 매번 백지에서 시작했다. */
async function pipeContext(topic, channels){
  let block = "";

  // ① 브랜드 보이스 — 설정 화면이 저장하는 곳을 먼저 본다
  let voice = String((DB.brandProfile && DB.brandProfile.text) || "").trim();
  if (!voice && useSupabase){
    try{
      const v = await supaSelect("brand_voice", "is_active=eq.true&select=content&limit=1");
      if (v && v[0]) voice = String(v[0].content||"").trim();
    }catch(_){}
  }
  if (voice){
    block += "\n\n=== 브랜드 보이스 ===\n" + voice.slice(0,2500) +
             "\n=== 끝 ===\n말투, 금지 표현, 채널별 규칙을 반드시 지켜라.\n";
  }

  // ② 사람이 못 박은 규칙 — 이번 주제와 관련된 것만 골라 넣는다(대화 경로와 같은 장부)
  try{ block += lessonsBlock(String(topic||"")); }catch(_){}

  // ③ 품질 공식 — 웹·유튜브에서 최고 사례를 조사해 쌓은 기준.
  //    이번 채널을 맡는 부서 것만 넣는다(전 부서를 넣으면 서로를 묻는다).
  deptsForChannels(channels, topic).forEach(d=>{
    const f = qualityFormula(d);
    if (f) block += "\n\n=== " + (AGENTS[d] ? AGENTS[d].kr : d)
      + " 품질 공식 (벤치마크 학습) ===\n" + f
      + "\n=== 끝 ===\n이 공식은 실제 고품질 사례를 조사해 뽑은 것이다."
      + " 여기 적힌 기준을 하나씩 충족시켜라. 충족한 뒤에 우리만의 각도를 얹어라.\n";
  });

  // ④ 사람이 검토해 통과시킨 배움 — 부서 지식의 검토 줄 + learned_rules
  const seen = {}, learned = [];
  const take = (line)=>{
    const t = String(line||"").trim();
    if (!t) return;
    const key = t.replace(/^[-·\s]+/,"").slice(0,40);
    if (seen[key]) return;
    seen[key] = 1; learned.push(t.replace(/^[-·\s]+/,"- "));
  };
  Object.keys(AGENTS||{}).forEach(d=>{
    String(knowledgeText(d)||"").split("\n")
      .filter(x=>/^\s*-\s*\[/.test(x))          // '- [날짜 사람 검토] …' 줄만
      .slice(-4).forEach(take);
  });
  if (useSupabase){
    try{
      const r = await supaSelect("learned_rules",
        "is_active=eq.true&select=rule_text&order=hit_count.desc,created_at.desc&limit="
        + Math.max(5, lessonInjectMax()));
      (r||[]).forEach(x=>take(x.rule_text));
    }catch(_){}
  }
  if (learned.length){
    block += "\n\n=== 사람이 승인한 배움 (최우선) ===\n" + learned.slice(0,24).join("\n") +
             "\n=== 끝 ===\n사람이 직접 검토해 통과시킨 것이다. 위 규칙과 충돌하면 이쪽을 따른다.\n";
  }
  return block;
}

/* ═══ 총괄의 학습 점검 ═══
   부서가 스스로 조사해 쌓은 품질 공식이 '진짜 쓸 수 있는 기준'인지 총괄(오세라)이 읽고 판단한다.
   그냥 쌓기만 하면 추상적인 말이 늘어날 뿐 지능이 오르지 않는다.
   판단 결과로 다음 조사 과제를 총괄이 직접 지정한다 — 이것이 학습의 방향키다.
   채점은 무료 엔진으로 돌린다. 이 고리를 도는 데 돈이 들면 계속 돌 수 없다. */
async function leaderReviewKnowledge(){
  const out = [];
  const depts = Object.keys(AGENTS).filter(d=>d!=="ops" && String(knowledgeText(d)||"").trim());
  for (const d of depts){
    const body = qualityFormula(d);
    if (!body || body.length < 60) continue;
    let txt = "";
    try{
      txt = await genText(
        "너는 '"+(AGENTS.ops?AGENTS.ops.kr:"총괄")+"'이다. 아래는 "+(AGENTS[d]?AGENTS[d].kr:d)
        + " 부서가 웹·유튜브에서 최고 사례를 조사해 정리한 품질 공식이다.\n"
        + "이것이 '결과물을 만들 때 그대로 쓸 수 있는 기준'인지 냉정하게 판단하라.\n"
        + "판단 잣대(취향 금지):\n"
        + "- 숫자·구체 행동으로 적혀 있는가(예: '섹션 5개 이하'는 O, '깔끔하게'는 X)\n"
        + "- 지켰는지 안 지켰는지 나중에 대조할 수 있는가\n"
        + "- 이 브랜드가 아니어도 통하는 뻔한 말만 있지는 않은가\n"
        + "아래 형식만, 한국어(설명·서론 금지):\n"
        + "점수: (0~100 정수 하나. 구체적이고 대조 가능할수록 높다)\n"
        + "쓸 만한 것: (그대로 쓸 수 있는 기준 1~2줄)\n"
        + "허술한 것: (모호해서 못 쓰는 항목 1~2줄. 없으면 '없음')\n"
        + "다음 학습 과제: (이 부서가 다음에 웹에서 조사해 채워야 할 구체적 빈틈 한 줄)",
        body.slice(0,2200), 500, "gemini");
    }catch(e){ continue; }
    const t = String(txt||"").trim();
    if (!t) continue;
    const score = (function(){ const m=t.match(/점수\s*[:：]\s*(\d{1,3})/); return m?Math.max(0,Math.min(100,+m[1])):null; })();
    const gap   = (function(){ const m=t.match(/다음 학습 과제\s*[:：]\s*([^\n]{4,200})/); return m?m[1].trim():""; })();

    DB.knowledgeReview = DB.knowledgeReview || {};
    DB.knowledgeReview[d] = { at:Date.now(), score, text:t.slice(0,1200), gap };

    // 총괄이 지정한 과제를 부서 지식 끝에 박아 둔다 → 다음 벤치마크 조사 주제가 된다
    if (gap){
      const cur = DB.deptKnowledge[d];
      if (cur && typeof cur === "object" && !Array.isArray(cur)){
        const base = String(cur.text||"").replace(/\n?다음 학습 과제\s*[:：][^\n]*/g, "").replace(/\s+$/,"");
        DB.deptKnowledge[d] = Object.assign({}, cur, {
          text: base + "\n다음 학습 과제: " + gap.slice(0,200),
          reviewedAt: Date.now(), reviewScore: score });
      }
    }
    out.push({ dept:d, score, gap });
  }
  if (out.length){
    try{ saveDB(); }catch(_){}
    const avg = Math.round(out.filter(x=>x.score!=null).reduce((a,b)=>a+b.score,0) / Math.max(1,out.filter(x=>x.score!=null).length));
    const worst = out.filter(x=>x.score!=null).sort((a,b)=>a.score-b.score)[0];
    kakaoNotify("🧭 총괄 학습 점검 — "+out.length+"개 부서 평균 "+avg+"점"
      + (worst ? ("\n가장 허술한 곳: "+(AGENTS[worst.dept]?AGENTS[worst.dept].kr:worst.dept)+" "+worst.score+"점"
                 + (worst.gap?("\n다음 과제로 지정: "+worst.gap.slice(0,60)):"")) : "")).catch(()=>{});
  }
  return { ok:true, reviewed: out.length, rows: out };
}
app.post("/api/learn/leader-review", async (req,res)=>{
  try{ res.json(await leaderReviewKnowledge()); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* 지능이 어디까지 올라왔는지 한 장으로 — 부서별 학습·점검 상태 */
app.get("/api/growth", (req,res)=>{
  const rv = DB.knowledgeReview || {};
  const rows = Object.keys(AGENTS).filter(d=>d!=="ops").map(d=>{
    const k = DB.deptKnowledge && DB.deptKnowledge[d];
    const text = String((k && k.text) || "");
    const gapM = text.match(/다음 학습 과제\s*[:：]\s*([^\n]{4,200})/);
    return {
      dept: d, name: AGENTS[d] ? AGENTS[d].kr : d,
      has: !!text.trim(),
      chars: text.length,
      learnedAt: (k && k.at) || 0,
      benchmark: (k && k.benchmark) || "",
      humanReviewed: (k && k.humanReviewed) || 0,
      exp: (DB.exp && DB.exp[d]) || 0,
      score: rv[d] ? rv[d].score : null,
      reviewedAt: rv[d] ? rv[d].at : 0,
      gap: gapM ? gapM[1].trim() : ""
    };
  });
  const scored = rows.filter(r=>r.score!=null);
  res.json({ ok:true, rows,
    avgScore: scored.length ? Math.round(scored.reduce((a,b)=>a+b.score,0)/scored.length) : null,
    perDay: Math.max(1, Math.min(5, +((DB.state&&DB.state.benchmarkPerDay)||1))),
    lastBenchmarkDay: DB.lastBenchmarkDay || "", todayDone: (DB.bmDay===kstDay() ? (DB.bmCount||0) : 0) });
});

/* 이번 작업의 채널을 실제로 맡는 부서. 그 부서가 쌓은 기준만 넣는다. */
function deptsForChannels(channels, topic){
  const t = (Array.isArray(channels) ? channels.join(" ") : "") + " " + String(topic||"");
  const out = [];
  const add = d => { if (AGENTS[d] && out.indexOf(d) < 0) out.push(d); };
  if (/홈페이지|랜딩|웹|상세|상품/.test(t)){    add("analytics"); add("editing"); }
  if (/블로그|카페|네이버|티스토리/.test(t))     add("creation");
  if (/카카오|카톡|문의|응대|고객|CS|친구/i.test(t)) add("advisory");
  if (/유튜브|영상|쇼츠|릴스/.test(t))          add("publishing");
  if (/인스타|카드뉴스|썸네일|배너/.test(t))     add("monetization");
  if (/스레드|threads/i.test(t))               add("strategy");
  add("creation");                             // 콘텐츠 디렉터는 늘 낀다
  return out.slice(0, 3);
}

/* 벤치마크 학습이 쌓아 둔 품질 공식.
   '다음 학습 과제'는 그 부서의 숙제일 뿐 이번 원고의 기준이 아니라 잘라낸다. */
function qualityFormula(dept){
  const t = String(knowledgeText(dept)||"").trim();
  if (!t) return "";
  const body = t.split(/\n\s*다음 학습 과제\s*[:：]/)[0]
                .split("\n").filter(x=>!/^\s*-\s*\[/.test(x))   // 사람 검토 줄은 아래에서 따로 넣는다
                .join("\n").trim();
  return body.slice(0, 1800);
}

/* 검토 대기열에 곧장 올린다(표본 추출 없이).
   사람이 고친 것·진 대결처럼 드물고 값진 신호는 건너뛰면 안 된다. */
async function pushLearning(dept, source, trigger, learned){
  if (!useSupabase) return;
  const t = String(learned||"").trim();
  if (t.length < 15) return;
  const d = AGENTS[dept] ? dept : "creation";
  await supaInsert(LR_TABLE, {
    dept: d,
    dept_name: AGENTS[d] ? (AGENTS[d].no+" "+AGENTS[d].kr) : d,
    source: source,
    trigger: String(trigger||"").slice(0,300),
    ai_learned: t.slice(0,2000)
  }).catch(()=>{});
}

/* 사람이 무엇을 고쳤는지가 가장 강한 신호다.
   지금까지는 수정률(숫자)만 남기고 '무엇을 왜 고쳤는지'는 버리고 있었다. */
async function learnFromEdit(topic, before, after){
  try{
    const a = String(before||""), b = String(after||"");
    if (a.length < 80 || b.length < 80) return;
    const out = await anthropic(
      "너는 사람이 AI 원고를 어떻게 고쳤는지 비교해 '다음에 처음부터 그렇게 쓰는 법'을 뽑는 정리자다.\n"
      + "규칙:\n"
      + "- 무엇이 달라졌는지 나열하지 마라. 다음 글을 쓸 때 지킬 지침 한두 줄로 적어라.\n"
      + "- 이번 주제에만 해당하는 내용은 버려라.\n"
      + "- 단순 오타·띄어쓰기 수정뿐이면 정확히 '없음' 이라고만 답하라.\n"
      + "- 2문장 이내, 한국어.",
      "주제: " + String(topic||"").slice(0,120)
      + "\n\n[AI 원고]\n" + a.slice(0,2500)
      + "\n\n[사람이 고친 최종본]\n" + b.slice(0,2500), 400);
    const t = String(out||"").trim();
    if (!t || /^없음/.test(t)) return;
    await pushLearning("creation", "edit", "사람이 고친 원고 — "+String(topic||"").slice(0,150), t);
  }catch(e){}
}

const DIRECTOR_SYS = `너는 콘텐츠 디렉터다. 작성자가 쓰기 전에 무엇을 쓸지 정한다.
너는 나중에 이 기준으로 직접 채점하므로, 스스로 지킬 수 있는 기준만 세워라.
1. 이번 글의 목표를 정한다.
2. 흔한 각도를 피해 각도를 정하고 근거를 댄다.
3. 반드시 넣을 것과 절대 넣지 말 것을 구체적으로 적는다.
4. 성공 기준 3~5개. 판정 불가능한 문장("자연스러울 것") 금지.
   좋은 예: "첫 문장에 숫자나 장면이 있어 스크롤을 멈추게 한다"
5. open_questions 에는 **바깥에서 알아낼 수 없는 것만** 적는다.
   물어도 되는 것: 우리 가격·재고·규격·일정, 우리가 가진 사진·영상, 브랜드 결정(타깃·톤·목표),
                   우리만 아는 경험·후기, 아직 정해지지 않은 선택.
   절대 묻지 말 것: 검색하면 나오는 사실(지역 기후·재배 환경·공식 기관 자료·공공 URL·
                   교통 소요시간·시세·경쟁사 정보). 이런 것은 스스로 찾거나, 못 찾으면
                   그 문장을 빼고 쓴다. 공개된 사실을 되묻는 것은 일을 떠넘기는 것이다.
   질문은 최대 2개. 없으면 빈 배열로 둔다. 억지로 만들지 마라.
자료가 부실하면 그 사실을 명시하고 없는 사실을 지어내지 말라고 못박아라.
반드시 JSON만 출력한다.
{"goal":"","angle":"","why_angle":"","must_include":[],"must_avoid":[],"success_criteria":[],"open_questions":[]}`;

const CRITIC_SYS = `원고를 두 축으로 엄격히 평가하고 JSON만 출력한다.

[축1 score 0~100] 결함 점검. 과장광고·사실오류·채널규칙 위반·CTA 부재를 감점.
  이 축은 '문제가 없는가'만 본다. 문제가 없다고 좋은 글은 아니다.

[축2 creativity 0~100] 수준 평가. 기본값 50이며 근거 없이 올리지 마라.
  위에 '품질 공식(벤치마크 학습)'이 주어졌다면 그것이 채점 기준이다.
  네 취향으로 매기지 말고, 공식의 항목을 하나씩 충족했는지 대조해서 매겨라.
  공식을 다 지켰지만 흔하기만 하면 60점이다 — 기준 충족은 바닥이지 천장이 아니다.
  공식을 지킨 위에 이 브랜드만의 각도가 얹혔을 때 70점을 넘긴다.
  - 첫 문장이 같은 주제의 흔한 글과 구별되는가
  - 이 브랜드가 아니면 할 수 없는 말이 있는가
  - 구성에 의도가 보이는가(나열이 아니라 설계인가)
  - 읽고 나서 남는 것이 있는가
  무난하고 매끄럽기만 하면 50점. 흔한 표현으로 채워졌으면 40점 이하.
  '전문가가 썼다면 이 정도는 넘었을 것'을 기준선으로 삼아라.

[가장 중요 — 지적마다 원인과 귀속을 판정하라]
문제를 지적했으면 그것을 '누가 고칠 수 있는지' 반드시 정한다.

  owner="ai"    : 다시 쓰면 나아지는 것.
                  표현, 구조, 어조, 길이, 흔한 문장, 논리 비약 등.
                  fix 에 무엇을 어떻게 바꾸라고 적는다.

  owner="human" : 다시 써도 절대 해결되지 않고, **우리 안에서만 알 수 있는** 것.
                  우리 가격·규격·재고·일정·링크, 확정되지 않은 브랜드 선택(타깃·톤·채널),
                  우리가 가진 자료(사진·후기)의 유무.
                  ask 에 운영자에게 물을 질문을 한 문장으로 적는다.

  검색하면 나오는 사실(기후·재배 환경·공식 기관 자료·공공 URL·교통 시간·시세)이
  근거 없이 쓰였다면 owner="human" 이 아니라 owner="ai" 로 지적하고,
  fix 에 "출처를 확인해 쓰거나 그 문장을 삭제하라" 고 적는다.
  확인되지 않는 문장은 빼면 그만이다. 그걸 운영자에게 되묻지 마라.

판단 기준은 하나다: **같은 자료로 다시 써서 고쳐지는가.**
고쳐지지 않는데 owner="ai" 로 적으면 무한히 되돌아가며 시간만 쓴다.
정보가 없어서 비운 자리를 owner="ai" 로 지적하지 마라.

critique 에는 이번 판정의 요지를 두세 문장으로 적는다.

{"score":0,"creativity":0,"would_pay":false,"critique":"",
 "issues":[{"what":"","cause":"","owner":"ai","fix":"","ask":""}]}`;

const ADAPTER_SYS = `승인된 원고를 채널별로 다시 쓴다.
채널마다 길이·어조·해시태그 개수를 다르게 한다. 복사하지 마라.
브랜드 보이스의 채널별 규칙이 있으면 그대로 따른다.
원고에 없는 사실·수치·효능을 만들지 마라. JSON만 출력한다.
{"channels":{"채널명":"완성 원고"}}`;

const CARD_SYS = `원고를 6장 캐러셀로 구성한다.
1장은 후킹, 6장은 행동 유도. 각 장 body 는 40자 이내.
visual_prompt 는 이미지 생성기에 넣을 영어 프롬프트다. 글자를 그리라는 지시는 넣지 마라.
원고에 없는 사실을 만들지 마라. JSON만 출력한다.
{"cards":[{"no":1,"title":"","body":"","visual_prompt":""}]}`;

const THREADS_SYS = `원고를 스레드 체인으로 바꾼다.
각 글 500자 이하, 3~6개. 1번 글 첫 두 줄에서 멈추게 하라. 인사말 금지.
각 글은 그 자체로 읽히되 다음을 궁금하게 끝낸다. 마지막 글에 행동 유도.
해시태그는 마지막 글에만 3개 이하. 본문에 외부 링크를 넣지 마라(노출이 줄어든다).
JSON만 출력한다. {"chain":["",""]}`;

/* v260: 디렉터가 던진 질문에 아무도 답을 안 해주는데 검수자가 그 공백을 감점하면
   재작성을 아무리 돌려도 점수가 오르지 않는다. 미확인 항목을 검수자에게 알려준다. */
function unknownBlock(sp){
  const q = (sp && Array.isArray(sp.open_questions)) ? sp.open_questions : [];
  if (!q.length) return "";
  return "\n\n=== 정보 미제공 항목 (감점 금지) ===\n"
    + q.map(x=>"- "+x).join("\n")
    + "\n위 항목은 운영자가 아직 알려주지 않아 확정할 수 없다. "
    + "이로 인해 생긴 공백(가격 미표기, 링크 부재, 톤 불일치 등)은 감점하지 마라. "
    + "대신 critique 에 '무엇을 알려주면 무엇이 좋아지는지'를 한 줄로 적어라.\n";
}

function specBlock(sp){
  if (!sp || !sp.goal) return "";
  const L = k => Array.isArray(sp[k]) ? sp[k].map(x=>"  - "+x).join("\n") : "";
  return "\n\n=== 이번 글의 기준 (디렉터 지시) ===\n"
    + "목표: " + (sp.goal||"") + "\n"
    + "각도: " + (sp.angle||"") + " (" + (sp.why_angle||"") + ")\n"
    + "반드시 포함:\n" + L("must_include") + "\n"
    + "절대 금지:\n"   + L("must_avoid") + "\n"
    + "성공 기준:\n"   + L("success_criteria") + "\n=== 끝 ===\n";
}

// v262: 작업이 죽었는지 알 방법이 없으면 원인도 알 수 없다.
//   각 단계마다 신호를 남기고, 신호가 끊긴 작업은 감시견이 실패로 정리한다.
//   (무료 인스턴스는 수시로 재시작되며 그때 백그라운드 작업은 흔적 없이 사라진다)
const PIPE_STALL_MS  = 8 * 60 * 1000;    // 8분간 신호 없으면 죽은 것으로 본다
const PIPE_WATCH_MS  = 4 * 60 * 1000;    // 감시 주기
const PIPE_MAX_AUTO_RETRY = 1;           // 스스로 다시 해보는 횟수. 넘으면 사람을 부른다

/* v305: 사람이 중단시킨 건 — 다음 단계 경계에서 즉시 멈춘다 */
const PIPE_CANCELLED = new Set();
async function pipeBeat(genId, stage, note){
  if (PIPE_CANCELLED.has(String(genId))){
    const e = new Error("운영자가 중단함"); e.__cancelled = true; throw e;
  }
  const patch = { heartbeat_at: new Date().toISOString(), stage: stage };
  if (note) patch.ai_raw_output = note;
  await supaPatch(CG_TABLE, "generation_id=eq."+genId, patch).catch(()=>{});
}

async function pipeWatchdog(){
  if (!useSupabase) return;
  try {
    const cutoff = new Date(Date.now() - PIPE_STALL_MS).toISOString();
    const rows = await supaSelect(CG_TABLE,
      "approval_status=eq.processing&or=(heartbeat_at.lt."+cutoff+",heartbeat_at.is.null)"
      + "&created_at.lt."+cutoff
      + "&select=generation_id,stage,topic,target_channel,human_answers,ref_urls,retry_count,spec,ref_summary,ai_raw_output,photo_notes&limit=20");
    for (const r of (rows||[])){
      const tried = Number(r.retry_count||0);
      // 무료 인스턴스는 수시로 재시작된다. 사람을 부르기 전에 한 번은 스스로 다시 해본다.
      if (tried < PIPE_MAX_AUTO_RETRY){
        await supaPatch(CG_TABLE, "generation_id=eq."+r.generation_id, {
          retry_count: tried + 1,
          stage: "queued",
          revision_count: 0,
          blocked_reason: null,
          ai_raw_output: "⏳ 신호가 끊겨 처음부터 다시 돌립니다 (" + (tried+1) + "번째).",
          heartbeat_at: new Date().toISOString()
        });
        console.log("감시견: 자동 재개", r.generation_id, r.stage||"-", "→", tried+1, "회");
        pipeRun(r.generation_id, {
          topic: r.topic || "",
          channels: String(r.target_channel||"").split(",").map(x=>x.trim()).filter(Boolean),
          source: "watchdog",
          answers: Array.isArray(r.human_answers) ? r.human_answers : [],
          refUrls: Array.isArray(r.ref_urls) ? r.ref_urls : [],
          spec: r.spec || null,
          refSummary: r.ref_summary || "",
          draft: r.ai_raw_output || "",
          photoNotes: Array.isArray(r.photo_notes) ? r.photo_notes : null
        }).catch(e=>console.error("pipeRun(자동재개) 예외:", String(e&&e.message||e)));
        continue;
      }
      await supaPatch(CG_TABLE, "generation_id=eq."+r.generation_id, {
        approval_status: "failed",
        blocked_reason: "작업이 중단되었습니다 (단계: " + (r.stage||"시작 전")
          + "). 스스로 " + tried + "번 다시 해봤지만 진행 신호가 또 끊겼습니다. 손이 필요합니다.",
        ai_raw_output: "❌ 중단됨 — " + (r.stage||"시작 전") + " 단계에서 신호가 끊겼습니다."
      });
      console.log("감시견: 중단 작업 정리", r.generation_id, r.stage||"-");
      notifyNeedsHand("fail", r.topic || "",
        (STAGE_KR_S[r.stage]||r.stage||"시작 전") + " 에서 끊김", r.assigned_dept).catch(()=>{});
    }
  } catch(e){ console.error("감시견 예외:", String(e&&e.message||e)); }
}

setInterval(()=>{ pipeWatchdog().catch(()=>{}); }, PIPE_WATCH_MS);
setTimeout(()=>{ pipeWatchdog().catch(()=>{}); }, 20000);   // 부팅 직후 1회 — 재시작으로 죽은 작업 정리

/* v268: 판단의 보편성 검증.
   우리 검수자가 74점을 매겼을 때, 그 74점이 옳은지 확인할 방법이 없었다.
   같은 원고를 완전히 독립된 다른 모델에게도 채점시켜 두 판단을 대조한다.
   두 판단이 갈리면 그 기준은 '우리 안에서만 통하는 것'일 가능성이 높다.
   중요: 첫 번째 판단 결과를 알려주지 않는다. 알려주면 따라가 버린다. */
const JUDGE_GAP_OK = 12;   // 이 이상 벌어지면 기준을 의심한다

const CROSS_JUDGE_SYS = `아래 원고를 평가하고 JSON만 출력한다. 다른 사람의 평가는 참고하지 마라(주어지지도 않는다).

[score 0~100] 결함: 과장광고, 사실오류, 채널 규칙 위반, CTA 부재를 감점.
[creativity 0~100] 수준: 기본 50에서 시작한다.
  - 첫 문장이 같은 주제의 흔한 글과 구별되는가
  - 이 브랜드가 아니면 할 수 없는 말이 있는가
  - 구성에 의도가 보이는가
  - 읽고 나서 남는 것이 있는가
  무난하고 매끄럽기만 하면 50점. 흔한 표현으로 채워졌으면 40점 이하.
  '전문가가 썼다면 이 정도는 넘었을 것'을 기준선으로 삼아라.

critique 에는 점수의 근거를 두 문장으로 적는다.
{"score":0,"creativity":0,"critique":""}`;

async function crossJudge(draft, channel){
  try {
    /* v304: 본 검수를 제미나이가 했으면 검증은 제3 벤더(무료 풀)가 맡는다 — 3각 교차.
       무료 벤더가 없으면 유료 지출 대신 검증 생략(기존에도 실패 시 계속 진행하는 구조). */
    const userMsg = "작성 대상 채널: " + (channel||"미지정") + "\n\n원고:\n" + String(draft||"").slice(0, 6000);
    let raw;
    if (_lastJudgeVia === "gemini"){
      if (!freeAvailable()) return null;
      raw = await freeChat(CROSS_JUDGE_SYS, userMsg, 800);
    } else {
      raw = await geminiText(CROSS_JUDGE_SYS + "\n\n" + userMsg, 800);
    }
    const j = pipeJson(raw);
    if (typeof j.creativity === "undefined") return null;
    return {
      score: Number(j.score||0),
      creativity: Number(j.creativity||0),
      critique: String(j.critique||"")
    };
  } catch(e){
    console.error("교차 판단 실패:", String(e&&e.message||e));
    return null;   // 실패해도 본 흐름은 계속된다
  }
}

function judgmentNote(gap, ours, theirs){
  if (gap === null) return "교차 판단 없음 — 보편성 미확인";
  if (gap <= 5)  return "두 판단이 거의 일치 — 기준이 보편적으로 통함";
  if (gap <= JUDGE_GAP_OK) return "판단 차이 보통 — 허용 범위";
  return "판단이 크게 갈림(" + ours + " vs " + theirs + ") — 우리 기준이 밖에서 통하지 않을 수 있음. 사람 확인 필요";
}

/* v270: 사람 채점과의 편차를 검수자에게 되먹인다.
   Python 관제탑에만 있던 것을 Node 파이프라인으로 옮긴다.
   이게 없으면 검수자는 자기 기준이 사람 기준과 얼마나 어긋나는지 모른 채 계속 매긴다. */
async function calibrationNote(){
  if (!useSupabase) return "";
  try {
    const rows = await supaSelect(CG_TABLE,
      "human_score=not.is.null&creativity_score=not.is.null"
      + "&select=creativity_score,human_score&order=approved_at.desc&limit=10");
    if (!rows || rows.length < 3) return "";
    let sum = 0;
    for (const r of rows) sum += Number(r.creativity_score||0) - Number(r.human_score||0);
    const gap = sum / rows.length;
    if (Math.abs(gap) < 5) return "";
    if (gap > 0){
      return "\n[채점 보정] 최근 " + rows.length + "건에서 너는 사람 기준보다 평균 "
        + gap.toFixed(0) + "점 후하게 매겼다. 그만큼 더 엄격하게 보라. "
        + "특히 '무난하다'고 느껴지면 50점 이하로 내려라.\n";
    }
    return "\n[채점 보정] 최근 " + rows.length + "건에서 너는 사람 기준보다 평균 "
      + Math.abs(gap).toFixed(0) + "점 낮게 매겼다. 잘된 부분을 놓치고 있지 않은지 다시 보라.\n";
  } catch(e){ return ""; }
}

/* v272: 참고 URL 수집.
   기존에는 참고자료를 텍스트로 직접 넣어야만 했다.
   유튜브뿐 아니라 홈페이지·블로그 어떤 주소든 읽어서 재료로 쓴다.
   중요: 원문을 그대로 저장하지 않는다. 구조·패턴만 추출해 남긴다(저작권). */
const REF_SYS = `너는 참고 자료에서 '다시 쓸 수 있는 구조와 패턴'만 뽑아내는 분석가다.

규칙:
- 원문 문장을 그대로 옮기지 마라. 표현이 아니라 구조를 적어라.
- 무엇을 어떤 순서로 배치했는지, 어떤 방식으로 설득했는지를 적어라.
- 홈페이지·랜딩페이지라면 섹션 구성과 각 섹션의 목적을 적어라.
- 영상·글이라면 도입 방식, 전개 순서, 마무리 방식을 적어라.
- 왜 그 방식이 통하는지 한 줄로 덧붙여라.
- 한국어, 마크다운 없이 간결하게.`;

async function collectRefs(urls){
  const list = (Array.isArray(urls) ? urls : []).map(u=>String(u||"").trim())
    .filter(u=>/^https?:\/\//.test(u)).slice(0, 3);   // 최대 3개
  if (!list.length) return { text:"", used:[] };

  const parts = [], used = [];
  for (const u of list){
    try {
      const raw = await fetchPageText(u);
      if (raw && raw.length > 200){ parts.push("[출처] "+u+"\n"+raw.slice(0, 6000)); used.push(u); }
    } catch(e){
      console.error("참고 수집 실패:", u, String(e&&e.message||e));
    }
  }
  if (!parts.length) return { text:"", used:[] };

  let summary = "";
  try {
    summary = await anthropic(REF_SYS, parts.join("\n\n---\n\n"), 1500);
  } catch(e){ summary = ""; }
  return { text: String(summary||"").trim(), used: used };
}

const PAGE_SYS = `너는 랜딩페이지 기획자다. 원고를 웹페이지 구성안으로 바꾼다.

규칙:
- 섹션 5~7개. 각 섹션마다 목적이 분명해야 한다.
- 첫 화면(hero)은 3초 안에 '무엇을 파는 곳인지'가 읽혀야 한다.
- 각 섹션에 실제로 들어갈 문구(headline, body)를 쓴다. 자리표시자를 쓰지 마라.
- 확정되지 않은 정보(가격·연락처·인증)는 body 에 쓰지 말고 needs 에 적는다.
- 마지막은 행동 유도 섹션으로 끝낸다.
- 원고에 없는 사실을 만들지 마라.

JSON만 출력한다.
{"title":"","sections":[{"id":"hero","purpose":"","headline":"","body":""}],"cta":"","needs":[]}`;

/* v273: 홈페이지 디자인.
   두 단계로 나눈다 — 먼저 디자인 토큰을 확정하고, 그다음 그 토큰만 따라 코딩한다.
   한 번에 시키면 매번 비슷한 결과가 나온다. */
const TOKEN_SYS = `너는 작은 스튜디오의 디자인 리드다. 이 클라이언트는 '어디서 본 것 같은' 시안을 이미 거절했다.
이 브리프에만 맞는 선택을 하고, 근거를 댈 수 있는 모험을 하나만 감행하라.

먼저 주제의 세계에서 출발하라. 그 업의 재료·도구·현장·말투에서 시각 언어를 끌어와라.
일반적인 '깔끔한 웹사이트'가 아니라 이 주제가 아니면 나올 수 없는 화면을 만들어라.

[반드시 피할 것 — AI가 만든 티가 나는 세 가지 기본형]
1. 크림색 배경(#F4F1EA 근처) + 고대비 세리프 + 테라코타 액센트(#D97757 근처)
2. 검정에 가까운 배경 + 형광 초록/주홍 액센트 하나
3. 신문식 레이아웃 — 헤어라인 괘선, 라운드 0, 빽빽한 단
브리프가 명시적으로 요구하지 않는 한 이 셋을 쓰지 마라.

[정할 것]
- color: 이름 붙인 4~6개 hex. 각 색이 왜 이 주제인지 한 줄씩.
- type: 역할별 서체 2~3개(개성 있는 디스플레이 / 본문 / 캡션·수치용).
        웹폰트는 Google Fonts 에서 실제 존재하는 이름만 쓴다.
- layout: 레이아웃 개념을 한 문장으로. 히어로가 무엇을 주장하는지 명시.
- signature: 이 페이지를 기억하게 만들 단 하나의 요소. 나머지는 조용히 둔다.
- risk: 감행한 모험 하나와 그 근거.

JSON만 출력한다.
{"color":[{"name":"","hex":"","why":""}],"type":{"display":"","body":"","utility":""},
 "layout":"","signature":"","risk":""}`;

const HTML_SYS = `너는 프론트엔드 개발자다. 확정된 디자인 토큰과 페이지 구성안을 받아 단일 파일 HTML 을 만든다.

[지켜야 할 것]
- 토큰의 색·서체를 그대로 쓴다. 임의로 바꾸지 마라.
- 외부 CSS 프레임워크를 쓰지 마라. CSS 는 <style> 안에 직접 쓴다.
  (Google Fonts 링크만 허용)
- 완전히 동작하는 하나의 HTML 문서. <!DOCTYPE html> 로 시작한다.
- 모바일에서 먼저 제대로 보이게 만들고 데스크톱으로 넓힌다.
- 키보드 포커스가 보이게 하고, prefers-reduced-motion 을 존중한다.
- 이미지는 넣지 말고 자리만 잡되, 그 자리에 어떤 사진이 들어갈지
  data-photo 속성에 한국어로 적어라. (나중에 사람이 채운다)
- 확정되지 않은 정보(가격·연락처·인증)는 지어내지 마라. 그 자리는 비우고
  data-need 속성으로 표시한다.
- CSS 선택자 특이도에 주의하라. 섹션 여백이 서로 상쇄되지 않게 한다.

시그니처 요소에 힘을 몰아주고 나머지는 절제하라. 장식을 위한 장식은 빼라.
HTML 만 출력한다. 설명이나 코드펜스를 붙이지 마라.`;

async function designPage(pageSpec, draft, ctx, refSummary){
  let tokens = null;
  try {
    tokens = pipeJson(await anthropic(
      TOKEN_SYS,
      "페이지 구성안:\n" + JSON.stringify(pageSpec).slice(0, 3000)
      + (refSummary ? "\n\n참고한 사이트에서 뽑은 구조:\n" + refSummary.slice(0,1500) : "")
      + ctx, 2500));
  } catch(e){ return { tokens:null, html:"" }; }
  if (!tokens || !Array.isArray(tokens.color) || !tokens.color.length) return { tokens:null, html:"" };

  let html = "";
  try {
    html = await anthropic(
      HTML_SYS,
      "디자인 토큰:\n" + JSON.stringify(tokens)
      + "\n\n페이지 구성안:\n" + JSON.stringify(pageSpec), 12000);
  } catch(e){ return { tokens: tokens, html:"" }; }

  html = String(html||"").replace(/^```(?:html)?/m,"").replace(/```\s*$/m,"").trim();
  if (!/^<!DOCTYPE/i.test(html)){
    const k = html.indexOf("<!DOCTYPE");
    if (k > 0) html = html.slice(k);
  }
  return { tokens: tokens, html: html };
}

/* v274: 홈페이지 디자인 세션.
   한 번에 만들어 내놓지 않는다. 참고 구조를 먼저 확인받고,
   방향을 몇 개 제안해 고르게 하고, 합의된 뒤에 코딩한다.
   만든 뒤에도 말로 고칠 수 있다. */
const DS_TABLE = "design_sessions";

const REF_STRUCT_SYS = `참고 사이트의 구성을 정확히 뜯어낸다. 인상 비평이 아니라 구조 기록이다.

각 섹션마다:
- 화면에서 몇 번째인지
- 무슨 역할인지 (설득 단계상 어디인지)
- 어떤 요소로 채웠는지 (제목/사진/표/후기/버튼 등)
- 왜 그 자리에 있는지

그리고 전체에 대해:
- 네비게이션 항목
- 처음 화면이 무엇을 주장하는지
- 사람을 어디로 보내려 하는지 (최종 행동)
- 이 구성이 통하는 이유 한 줄

원문 문장을 옮기지 마라. 구조만 적어라. JSON만 출력한다.
{"nav":[],"hero_claim":"","final_action":"","why_it_works":"",
 "sections":[{"no":1,"role":"","elements":[],"why":""}]}`;

const PROPOSE_SYS = `너는 디자인 리드다. 서로 뚜렷하게 다른 방향 3개를 제안한다.
셋이 비슷하면 제안이 아니다. 색·서체·구조·분위기가 확실히 갈리게 하라.

각 방향마다:
- name: 방향 이름 (부르기 쉽게)
- one_line: 한 문장 설명
- color: 이름 붙인 hex 4~5개
- type: {display, body}  — Google Fonts 에 실제 있는 이름만
- signature: 이 방향을 기억하게 만들 요소 하나
- fits_when: 어떤 경우에 이 방향이 맞는지
- risk: 이 방향의 약점 (반드시 솔직하게)

주제의 세계에서 시각 언어를 끌어와라. 일반적인 '깔끔한 사이트'는 제안이 아니다.

[쓰지 말 것 — AI 시안에서 반복되는 기본형]
1. 크림색(#F4F1EA 근처) + 세리프 + 테라코타(#D97757 근처)
2. 검정 배경 + 형광 액센트 하나
3. 신문식 헤어라인 + 라운드 0

JSON만 출력한다. {"proposals":[{...},{...},{...}]}`;

async function dsGet(id){
  const rows = await supaSelect(DS_TABLE, "session_id=eq."+encodeURIComponent(id)+"&select=*");
  return (rows && rows[0]) || null;
}
async function dsPatch(id, patch){
  patch.updated_at = new Date().toISOString();
  return supaPatch(DS_TABLE, "session_id=eq."+id, patch);
}
function dsPush(msgs, role, text){
  const arr = Array.isArray(msgs) ? msgs.slice(-30) : [];
  arr.push({ role: role, text: String(text||"").slice(0, 3000), at: Date.now() });
  return arr;
}

/* ⚠ v288: 스튜디오를 /api/studio/* 로 옮겼다.
   /api/design/start 과 /api/design/get 이 두 벌 등록돼 있었고,
   Express 는 먼저 등록된 것만 태운다 → v272 앱의 '디자인실'(designJobs) 요청이
   여기 홈페이지 스튜디오로 잘못 들어와 조용히 깨지고 있었다.
   이제 /api/design/* 는 전부 디자인실 것이고, 스튜디오는 /api/studio/* 다. */
// 1) 세션 시작 — 참고 사이트 구조부터 뜯는다
app.post("/api/studio/start", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const topic = String(req.body?.topic||"").trim();
    if (!topic) return res.status(400).json({ ok:false, error:"주제가 필요합니다" });
    const urls = (Array.isArray(req.body?.refUrls) ? req.body.refUrls : [])
      .map(u=>String(u||"").trim()).filter(u=>/^https?:\/\//.test(u)).slice(0,3);

    const row = await supaInsertReturn(DS_TABLE, {
      topic: topic, ref_urls: urls, status: "analyzing",
      messages: [{ role:"user", text: topic, at: Date.now() }]
    });
    if (!row) throw new Error("세션 생성 실패");
    res.json({ ok:true, session_id: row.session_id });

    (async ()=>{
      let structure = null;
      if (urls.length){
        const parts = [];
        for (const u of urls){
          try {
            const raw = await fetchPageText(u);
            if (raw && raw.length > 200) parts.push("[출처] "+u+"\n"+raw.slice(0,7000));
          } catch(e){ console.error("참고 읽기 실패:", u, e.message); }
        }
        if (parts.length){
          structure = pipeJson(await anthropic(REF_STRUCT_SYS, parts.join("\n\n---\n\n"), 2500));
        }
      }
      const ctx = await pipeContext(topic, ["홈페이지"]);
      const p = pipeJson(await anthropic(
        PROPOSE_SYS,
        "주제: " + topic
        + (structure ? "\n\n참고 사이트 구조:\n" + JSON.stringify(structure) : "")
        + ctx, 3000));

      await dsPatch(row.session_id, {
        ref_structure: structure,
        proposals: (p && Array.isArray(p.proposals)) ? p.proposals : null,
        status: "proposing"
      });
    })().catch(e=>console.error("design start 예외:", e.message));

  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 2) 참고 구조 수정 — 분석이 틀렸으면 사람이 고친다
app.post("/api/studio/fix-structure", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.session_id||"");
    const st = req.body?.structure;
    if (!id || !st) return res.status(400).json({ ok:false, error:"session_id 와 structure 가 필요합니다" });
    await dsPatch(id, { ref_structure: st });
    res.json({ ok:true });
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 3) 대화 — 방향을 고르거나 고쳐달라고 말한다
app.post("/api/studio/reply", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id  = String(req.body?.session_id||"");
    const msg = String(req.body?.message||"").trim();
    if (!id || !msg) return res.status(400).json({ ok:false, error:"session_id 와 message 가 필요합니다" });
    const row = await dsGet(id);
    if (!row) return res.status(404).json({ ok:false, error:"세션을 찾을 수 없습니다" });

    const out = pipeJson(await anthropic(
      `너는 디자인 리드다. 클라이언트 의견을 듣고 방향을 조정한다.
의견이 방향 하나를 고른 것이면 그 방향을 다듬어 확정안으로 만든다.
방향을 고치라는 것이면 고쳐서 확정안을 낸다.
아직 정할 수 없으면 무엇이 더 필요한지 되묻는다.

reply 는 클라이언트에게 하는 말이다. 2~4문장, 무엇을 어떻게 바꿨는지 구체적으로.
chosen 은 확정된 방향이다. 아직 확정 못 하면 null.

JSON만 출력한다.
{"reply":"","chosen":{"name":"","color":[{"name":"","hex":"","why":""}],
 "type":{"display":"","body":"","utility":""},"layout":"","signature":"","risk":""}}`,
      "주제: " + row.topic
      + "\n\n제안했던 방향들:\n" + JSON.stringify(row.proposals||[])
      + (row.chosen ? "\n\n현재 확정안:\n" + JSON.stringify(row.chosen) : "")
      + "\n\n지금까지 대화:\n"
      + (Array.isArray(row.messages)?row.messages:[]).slice(-8)
          .map(m=>(m.role==="user"?"클라이언트: ":"디자이너: ")+m.text).join("\n")
      + "\n\n클라이언트: " + msg, 2500));

    let msgs = dsPush(row.messages, "user", msg);
    msgs = dsPush(msgs, "designer", out.reply || "");
    const chosen = (out.chosen && out.chosen.color) ? out.chosen : (row.chosen || null);

    await dsPatch(id, {
      messages: msgs, chosen: chosen,
      status: chosen ? "direction_set" : "proposing"
    });
    res.json({ ok:true, reply: out.reply||"", chosen: chosen });
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 4) 제작 — 합의된 방향으로만 만든다
app.post("/api/studio/build", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.session_id||"");
    const row = await dsGet(id);
    if (!row) return res.status(404).json({ ok:false, error:"세션을 찾을 수 없습니다" });
    if (!row.chosen) return res.status(400).json({ ok:false, error:"방향이 아직 정해지지 않았습니다" });
    res.json({ ok:true, building:true });

    (async ()=>{
      const ctx = await pipeContext(row.topic, ["홈페이지"]);
      const spec = pipeJson(await anthropic(
        PAGE_SYS,
        "주제: " + row.topic
        + (row.ref_structure ? "\n\n참고 구조(이 순서를 참고하되 베끼지 마라):\n"
            + JSON.stringify(row.ref_structure) : "")
        + "\n\n확정된 디자인 방향:\n" + JSON.stringify(row.chosen) + ctx, 4000));

      let html = await anthropic(
        HTML_SYS,
        "디자인 토큰:\n" + JSON.stringify(row.chosen)
        + "\n\n페이지 구성안:\n" + JSON.stringify(spec), 12000);
      html = String(html||"").replace(/^```(?:html)?/m,"").replace(/```\s*$/m,"").trim();
      const k = html.indexOf("<!DOCTYPE");
      if (k > 0) html = html.slice(k);

      // 퍼블리셔(디3 노아라)가 마지막으로 훑는다 — 깨진 채로 내보내지 않는다
      await dsPatch(id, { status:"publishing" }).catch(()=>{});
      const pub = await publisherPass(html, row.chosen);
      html = pub.html;
      const note = pub.defects.length
        ? (AGENTS.editing ? MEMBERS.editing : "퍼블리셔") + " 점검 — "
          + (pub.fixed ? pub.defects.length+"곳을 고쳤습니다: " : "다음을 발견했습니다(수정 실패): ")
          + pub.defects.slice(0,6).join(" / ")
          + ((pub.left && pub.left.length) ? "\n아직 남은 것: "+pub.left.slice(0,3).join(" / ") : "")
        : (MEMBERS.editing||"퍼블리셔") + " 점검 — 깨진 곳 없습니다.";

      await dsPatch(id, { page_spec: spec, html: html, status: "built",
        messages: dsPush(row.messages, "assistant", note) });

      // 자주 나오는 결함은 부서가 배워야 한다
      if (pub.defects.length >= 3){
        pushLearning("editing", "publish-check",
          "홈페이지 생성 — " + String(row.topic||"").slice(0,120),
          "생성된 HTML에서 반복해서 발견되는 결함: " + pub.defects.slice(0,6).join(" / ")
          + " → 다음부터 생성 단계에서 미리 막을 것.").catch(()=>{});
      }
    })().catch(async e=>{
      console.error("design build 예외:", e.message);
      await dsPatch(id, { status:"direction_set" }).catch(()=>{});
    });

  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});


/* ═══ 웹 퍼블리셔 점검 (디3 노아라) ═══
   생성된 HTML을 그대로 내보내면 태그가 안 닫히거나 섹션이 잘린 채로 나간다.
   실제로 "결과물 자체가 미완성(표 잘림)으로 끝났다"는 기록이 남아 있었다.
   ① 기계로 셀 수 있는 것은 기계가 센다(토큰 낭비 금지)
   ② 고칠 게 있을 때만 AI를 부른다 */
function htmlDefects(html){
  const h = String(html||"");
  const out = [];
  if (h.length < 500) out.push("내용이 너무 짧다 — 생성이 중간에 끊겼다");
  if (!/<\/html>\s*$/i.test(h.trim())) out.push("</html> 로 끝나지 않는다 — 뒷부분이 잘렸다");
  if (!/<meta[^>]+viewport/i.test(h)) out.push("viewport 메타태그가 없다 — 모바일에서 깨진다");
  if (!/<title[^>]*>[^<]+<\/title>/i.test(h)) out.push("title 이 비어 있다");
  if (/<html(?![^>]*lang=)/i.test(h)) out.push("html 태그에 lang 이 없다");
  // 태그 짝 맞춤 — 자주 깨지는 것만
  ["div","section","main","header","footer","ul","table","a","p"].forEach(t=>{
    const open  = (h.match(new RegExp("<"+t+"(\\\\s|>)","gi"))||[]).length;
    const close = (h.match(new RegExp("</"+t+">","gi"))||[]).length;
    if (open - close > 0) out.push("<"+t+"> 가 "+(open-close)+"개 안 닫혔다");
  });
  const imgs = h.match(/<img[^>]*>/gi) || [];
  const noAlt = imgs.filter(x=>!/alt\s*=/i.test(x)).length;
  if (noAlt) out.push("이미지 "+noAlt+"개에 alt 가 없다");
  const badSrc = imgs.filter(x=>/src\s*=\s*["'](?:#|about:blank|)["']/i.test(x)).length;
  if (badSrc) out.push("이미지 "+badSrc+"개의 경로가 비었다");
  if (/href\s*=\s*["']#["']/i.test(h) && (h.match(/href\s*=\s*["']#["']/gi)||[]).length > 3)
    out.push("빈 링크(href=\"#\")가 많다");
  if (/\bfont-size\s*:\s*(?:[0-9]|1[0-2])px/i.test(h)) out.push("12px 이하 글자가 있다 — 모바일에서 안 읽힌다");
  if (/lorem ipsum|샘플 텍스트|여기에 내용/i.test(h)) out.push("자리표시 문구가 남아 있다");
  return out;
}

async function publisherPass(html, tokens){
  const defects = htmlDefects(html);
  if (!defects.length) return { html, defects: [], fixed: false };
  try{
    let fixed = await anthropic(
      "너는 웹 퍼블리셔다. 디자인을 바꾸는 사람이 아니라 무너진 것을 세우는 사람이다.\n"
      + "아래 HTML에서 지적된 결함만 고쳐라. 색·문구·구성은 절대 바꾸지 마라.\n"
      + "잘려 있으면 같은 톤으로 이어 완성하고, 안 닫힌 태그는 닫고, 빠진 메타태그는 넣어라.\n"
      + "완성된 HTML 전체만 출력한다. 설명·코드펜스 금지.",
      "발견된 결함:\n- " + defects.join("\n- ")
      + "\n\n디자인 토큰(참고, 바꾸지 말 것):\n" + JSON.stringify(tokens||{})
      + "\n\nHTML:\n" + String(html).slice(0, 40000), 12000);
    fixed = String(fixed||"").replace(/^```(?:html)?/m,"").replace(/```\s*$/m,"").trim();
    const k = fixed.indexOf("<!DOCTYPE");
    if (k > 0) fixed = fixed.slice(k);
    if (fixed.length < Math.max(500, String(html).length * 0.6)) return { html, defects, fixed:false };
    return { html: fixed, defects, fixed: true, left: htmlDefects(fixed) };
  }catch(e){ return { html, defects, fixed:false }; }
}

// 5) 보정 — 만든 뒤 말로 고친다
app.post("/api/studio/revise", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id  = String(req.body?.session_id||"");
    const msg = String(req.body?.message||"").trim();
    const row = await dsGet(id);
    if (!row || !row.html) return res.status(400).json({ ok:false, error:"먼저 페이지를 만들어야 합니다" });
    res.json({ ok:true, revising:true });

    (async ()=>{
      let html = await anthropic(
        HTML_SYS + "\n\n지금은 기존 페이지를 고치는 중이다. 요청받은 부분만 고치고 나머지는 그대로 두어라.",
        "고칠 점: " + msg
        + "\n\n디자인 토큰:\n" + JSON.stringify(row.chosen||{})
        + "\n\n현재 HTML:\n" + String(row.html).slice(0, 40000), 12000);
      html = String(html||"").replace(/^```(?:html)?/m,"").replace(/```\s*$/m,"").trim();
      const k = html.indexOf("<!DOCTYPE");
      if (k > 0) html = html.slice(k);
      if (html.length < 500) return;

      let msgs = dsPush(row.messages, "user", msg);
      msgs = dsPush(msgs, "designer", "요청하신 부분을 반영했습니다.");
      await dsPatch(id, { html: html, messages: msgs, status: "built" });
    })().catch(e=>console.error("design revise 예외:", e.message));

  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.get("/api/studio/get", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.query.id||"");
    if (id){
      const row = await dsGet(id);
      return res.json({ ok:true, row: row });
    }
    const rows = await supaSelect(DS_TABLE,
      "select=session_id,created_at,updated_at,topic,status&order=updated_at.desc&limit=20");
    res.json({ ok:true, rows: rows });
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* v276: 결재·확인이 필요할 때 카톡으로 알린다.
   화면을 계속 보고 있을 수 없으니, 사람 손이 필요한 순간에만 부른다.
   진행 중이나 완료는 알리지 않는다 — 알림이 잦으면 아무도 안 본다. */
const NOTIFY_ON = !/^(0|false|off|no)$/i.test(process.env.NOTIFY_APPROVAL || "1");
const APP_URL = process.env.APP_URL || "https://hukkle-hub.github.io/sns-agent-app/index.html";

async function notifyNeedsHand(kind, topic, detail, dept){
  if (!NOTIFY_ON) return;
  /* v316: 짧게 쓰되 누가·무엇을·어디까지는 반드시 담는다.
     "결재가 필요합니다"만 오면 앱을 열어야 무슨 일인지 안다. */
  const head = kind === "approve" ? "🔴 결재"
             : kind === "ask"     ? "🙋 확인"
             : "❌ 멈춤";
  const who  = dept ? whoKr(dept) + " · " : "";
  const body = head + " · " + who + String(topic||"").slice(0,26)
             + (detail ? "\n\n" + String(detail).slice(0,110) : "");
  try { await kakaoNotify(body, APP_URL); }
  catch(e){ console.error("알림 실패:", String(e&&e.message||e)); }
}

async function pipeRun(genId, opts){
  // 이 건이 몇 바퀴째인지 남긴다. 재실행이 조용히 쌓이면 비용이 몇 배가 된다.
  try{
    if (useSupabase && opts && opts.source && opts.source !== "new"){
      const _p = await supaSelect(CG_TABLE, "generation_id=eq."+encodeURIComponent(genId)+"&select=run_count");
      const _n = (_p && _p[0] ? (+_p[0].run_count||0) : 0) + 1;
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, { run_count: _n }).catch(()=>{});
      if (_n >= 4) console.warn("⚠ 같은 건이 "+_n+"바퀴째:", genId);
    }
  }catch(_){}
  const topic     = String(opts.topic||"").trim();
  const channels  = Array.isArray(opts.channels) ? opts.channels : [];
  let   source    = String(opts.source||"").slice(0, 6000);
  const refUrls   = Array.isArray(opts.refUrls) ? opts.refUrls : [];
  const ctx       = await pipeContext(topic, channels);
  const calNote   = await calibrationNote();

  // 이 파이프라인은 사람이 기다리는 백그라운드 작업이다.
  // 평소 모드면 응답이 조금만 늦어도(90~135초) 통째로 죽는다. 작업 모드에서는
  // 타임아웃을 넉넉히 잡고(150초→225→337) 분당 한도도 기다렸다 다시 시도한다.
  beginJobMode();
  try {
    // ── 0. 사진 (v305) — 운영자가 첨부한 사진을 먼저 읽는다.
    //   원본은 저장하지 않는다(대역폭 사고 재발 방지). 설명만 DB에 남겨 재시작 후에도 쓴다.
    /* v310: 되돌려받은 원고라면 고칠 점을 맨 앞에 세운다.
       참고자료에 섞어 넣으면 묻혀서 같은 지적을 또 받는다. */
    const rejectBlock = opts.rejectNote
      ? "\n\n=== 사장님이 고치라고 한 것 (최우선) ===\n" + String(opts.rejectNote)
        + "\n이 지적을 반영하지 않은 원고는 다시 되돌아옵니다. 지적된 부분을 분명히 바꾸세요.\n"
      : "";
    let photoNotes = Array.isArray(opts.photoNotes) && opts.photoNotes.length ? opts.photoNotes : null;
    if (!photoNotes && Array.isArray(opts.photos) && opts.photos.length){
      await pipeBeat(genId, "photo", "⏳ 첨부 사진을 살펴보는 중...");
      const pj = pipeJson(await anthropic(
        "너는 콘텐츠 팀의 사진 담당이다. 운영자가 준 사진을 하나씩 보고, 글에 쓸 수 있게 무엇이 어떻게 찍혔는지 구체적으로 묘사하라."
        + ' 반드시 아래 JSON 하나만 출력한다: {"notes":["사진1: ...","사진2: ..."]}',
        "주제: "+topic+"\n각 사진을 순서대로 설명하라.", 1500, opts.photos.slice(0,3)));
      if (pj && Array.isArray(pj.notes) && pj.notes.length){
        photoNotes = pj.notes.map(x=>String(x||"").slice(0,300)).slice(0,3);
        await supaPatch(CG_TABLE, "generation_id=eq."+genId, { photo_notes: photoNotes }).catch(()=>{});
      }
    }
    let photoBlock = "";
    if (photoNotes && photoNotes.length){
      photoBlock = "\n\n=== 운영자가 준비한 사진 "+photoNotes.length+"장 ===\n"
        + photoNotes.map((n,i)=>"("+(i+1)+") "+n).join("\n")
        + "\n규칙: 본문의 알맞은 위치에 (사진1), (사진2) 형식 마커를 반드시 배치하고, 마커 앞뒤 문장이 그 사진과 자연스럽게 이어지게 써라. 없는 사진 번호는 만들지 마라.\n";
    }

    // ── 1. 디렉터
    if (refUrls.length){
      await pipeBeat(genId, "research", "⏳ 참고 자료를 읽는 중...");
      const ref = await collectRefs(refUrls);
      if (ref.text){
        source = (source ? source + "\n\n" : "")
               + "=== 참고 자료에서 뽑은 구조·패턴 ===\n" + ref.text;
        await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
          ref_urls: ref.used, ref_summary: ref.text.slice(0, 4000) });
      }
    }

    // 사람에게 묻기 전에 먼저 스스로 찾아본다. 공개된 사실을 물어보는 것은 일을 떠넘기는 것이다.
    // 지난번에 모아 둔 자료가 있으면 다시 찾지 않는다
    if (!String(source||"").trim() && opts.refSummary){
      source = "=== 지난번에 찾아 둔 자료 ===\n" + String(opts.refSummary).slice(0, 4000);
    }
    if (!String(source||"").trim()){
      await pipeBeat(genId, "research", "⏳ 자료를 찾아보는 중...");
      try{
        const rs = await gatherResearch("", topic, topic);
        if (rs && rs.brief){
          source = "=== 스스로 찾은 자료" + (rs.searched ? " (웹 검색)" : " (모델 지식 — 확인 필요)") + " ===\n" + rs.brief;
          await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
            ref_summary: String(rs.brief).slice(0, 4000) }).catch(()=>{});
        }
      }catch(e){ /* 못 찾으면 없는 대로 진행 */ }
    }

    // 답변·재시도·자동재개는 전부 여기로 다시 들어온다.
    // 예전에는 그때마다 기준을 처음부터 다시 세웠다 — 한 건에 파이프라인이 몇 바퀴씩 돌았다.
    // 이미 세워 둔 기준이 있으면 그대로 쓴다. 다시 만들 이유가 없다.
    let spec = (opts.spec && typeof opts.spec === "object") ? opts.spec : null;
    if (spec){
      await pipeBeat(genId, "director", "⏳ 세워둔 기준을 그대로 씁니다...");
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
        ai_raw_output: "⏳ 기준은 그대로 — 원고부터 다시 씁니다..." }).catch(()=>{});
    } else {
      await pipeBeat(genId, "director", "⏳ 기준을 세우는 중...");
      spec = pipeJson(await anthropic(
        DIRECTOR_SYS,
        "주제: "+topic+"\n대상 채널: "+(channels.join(", ")||"미지정")+
        "\n\n참고 자료:\n"+(source||"(없음)")+photoBlock+ctx, 2000));
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
        spec: spec, open_questions: spec.open_questions || null,
        ai_raw_output: "⏳ 기준 수립 완료 — 원고 작성 중..."
      });
    }

    // ── 2. 작성 ↔ 검수 루프
    //   원인을 분류해 갈 곳을 정한다.
    //   AI가 고칠 수 있는 것만 되돌리고, 사람만 답할 수 있는 것은 멈추고 묻는다.
    //   같은 지적이 두 번 반복되면 되돌려도 안 고쳐지는 것이므로 역시 사람에게 올린다.
    let draft = "", critique = "", rev = 0, score = 0, creativity = 0, wouldPay = false;

    let issues = [], askList = [], blocked = "";
    const seenIssues = new Map();   // 지적 요지 → 반복 횟수
    const answers = Array.isArray(opts.answers) ? opts.answers : [];
    const answerBlock = answers.length
      ? "\n\n=== 운영자가 답한 정보 (확정 사실) ===\n" + answers.map(a=>"- "+a).join("\n") + "\n"
      : "";

    /* ── 이어서 하기 ──
       답변·재시도·자동재개는 지난번 원고를 이미 갖고 있다.
       그런데 예전에는 그것을 버리고 백지에서 3번을 다시 썼다.
       원고+검수 루프가 한 바퀴 비용의 74%다 — 여기가 진짜 새는 곳이었다.
       지난 원고가 쓸 만하면 그것을 출발점으로 삼고 한 번만 더 고친다.
       ※ answers 를 읽으므로 반드시 그 선언 '뒤'에 와야 한다. */
    const prevDraft = String(opts.draft||"").trim();
    const usablePrev = prevDraft.length > 200 && !/^[⏳❌]/.test(prevDraft);
    if (usablePrev){
      draft = prevDraft;
      rev = Math.max(0, PIPE_MAX_REVISIONS - 1);   // 남은 기회는 한 번
      critique = answers.length
        ? "운영자가 위 질문에 답했다. 그 답을 반영해 고쳐라. 나머지는 그대로 두어라."
        : "지난 원고를 이어서 다듬어라. 처음부터 다시 쓰지 마라.";
      console.log("이어서 하기:", genId, "지난 원고", prevDraft.length, "자");
    }

    while (rev < PIPE_MAX_REVISIONS){
      const wp = (rev === 0 && !usablePrev)
        ? "주제: "+topic+"\n\n참고 자료:\n"+(source||"(없음)")+specBlock(spec)+answerBlock+photoBlock+rejectBlock+ctx+
          "\n위 기준에 맞춰 원고를 작성하라. 과장광고 표현과 근거 없는 수치는 쓰지 마라."
        : "이전 원고:\n"+draft+"\n\n고쳐야 할 것:\n"+critique+specBlock(spec)+answerBlock+photoBlock+rejectBlock+ctx+
          "\n지적된 부분만 고쳐라. 지적되지 않은 부분은 그대로 두어라.";
      await pipeBeat(genId, "write", "⏳ "+(rev+1)+"차 원고 작성 중...");
      draft = await anthropic("너는 전문 콘텐츠 작가다. 지시받은 기준을 그대로 지킨다.", wp, 4000);
      rev++;
      await pipeBeat(genId, "critic", "⏳ "+rev+"차 원고 검수 중...");
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, { revision_count: rev });

      const c = pipeJson(await judgeCall(   /* v304: 크로스 벤더 검수 — 기본 제미나이 */
        CRITIC_SYS,
        specBlock(spec)+unknownBlock(spec)+answerBlock+calNote+
        "\n위 성공 기준을 하나씩 따져서 creativity 를 매겨라.\n"
        + ctx + "\n작성 대상 채널: "+(channels[0]||"미지정")+"\n\n원고:\n"+draft, 3000));

      score      = Number(c.score||0);
      creativity = Number(c.creativity||0);
      wouldPay   = !!c.would_pay;
      critique   = String(c.critique||"");
      issues     = Array.isArray(c.issues) ? c.issues : [];

      await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
        last_critique: "["+rev+"차 · 결함"+score+" 수준"+creativity+"] "+critique,
        issues: issues.length ? issues : null });

      if (score >= PIPE_PASS_SCORE && creativity >= PIPE_CREATIVITY_MIN){ blocked=""; break; }

      // 사람만 답할 수 있는 지적 → 되돌려도 소용없다. 멈추고 묻는다.
      askList = issues.filter(i=>i && i.owner==="human")
                      .map(i=>String(i.ask||i.what||"").trim()).filter(Boolean);
      if (askList.length){
        blocked = "사람 확인 필요 " + askList.length + "건 — 다시 써도 해결되지 않는 항목입니다.";
        break;
      }

      // 같은 지적이 두 번 반복 → AI가 못 고치는 것이다. 역시 사람에게.
      let stuck = null;
      for (const i of issues){
        const key = String(i && i.what || "").trim().slice(0, 20);
        if (!key) continue;
        const n = (seenIssues.get(key) || 0) + 1;
        seenIssues.set(key, n);
        if (n >= 2) stuck = key;
      }
      if (stuck){
        askList = ["\""+stuck+"\" — 두 번 고쳐 봤지만 같은 지적이 반복됩니다. 방향을 정해 주세요."];
        blocked = "재작성 한계 — 같은 지적이 반복되어 멈췄습니다.";
        break;
      }
    }

    if (!blocked && rev >= PIPE_MAX_REVISIONS
        && !(score >= PIPE_PASS_SCORE && creativity >= PIPE_CREATIVITY_MIN)){
      blocked = "재작성 한도(" + PIPE_MAX_REVISIONS + "회) 소진 — 기준에 도달하지 못했습니다.";
      askList = ["기준을 낮출지, 방향을 바꿀지 정해 주세요."];
    }

    // 사람 확인이 필요하면 재가공하지 않고 여기서 멈춘다.
    // 미확정 정보로 채널별 원고까지 만들면 나중에 전부 다시 써야 한다.
    if (blocked && askList.length){
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
        ai_raw_output: draft,
        ai_self_score: score, creativity_score: creativity, would_pay: wouldPay,
        revision_count: rev, approval_status: "needs_input",
        blocked_reason: blocked, open_questions: askList,
        target_channel: channels.join(", ") || null });
      console.log("파이프라인 보류:", genId, blocked);
      notifyNeedsHand("ask", topic, askList[0] || blocked, opts.dept).catch(()=>{});
      return;
    }

    // ── 2.5 판단의 보편성 검증 (독립된 두 번째 판단자)
    await pipeBeat(genId, "crossjudge", "⏳ 판단 검증 중...");
    const cj = await crossJudge(draft, channels[0]);
    let gap = null;
    if (cj){
      gap = Math.abs(creativity - cj.creativity);
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
        cross_score: cj.score,
        cross_creativity: cj.creativity,
        cross_critique: cj.critique.slice(0, 1000),
        judgment_gap: gap,
        judgment_note: judgmentNote(gap, creativity, cj.creativity)
      });
      console.log("교차 판단:", genId, "우리"+creativity, "vs 상대"+cj.creativity, "차이"+gap);
    } else {
      await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
        judgment_note: judgmentNote(null) });
    }

    // ── 3. 채널별 재가공
    let channelOutputs = null;
    if (channels.length){
      await pipeBeat(genId, "adapt", "⏳ 채널별로 다시 쓰는 중...");
      const a = pipeJson(await anthropic(
        ADAPTER_SYS, "대상 채널: "+channels.join(", ")+"\n\n원고:\n"+draft+ctx, 4000));
      if (a && a.channels && typeof a.channels === "object") channelOutputs = a.channels;
    }

    // ── 4. 카드뉴스 (인스타 선택 시)
    let cards = null;
    if (channels.some(p=>/인스타|instagram/i.test(p))){
      await pipeBeat(genId, "cards", "⏳ 카드뉴스 구성 중...");
      const k = pipeJson(await anthropic(CARD_SYS, draft, 3000));
      if (Array.isArray(k.cards)) cards = k.cards.slice(0,6);
    }

    // ── 4.5 홈페이지 구성안 (홈페이지 선택 시)
    let pageSpec = null, designTokens = null, pageHtml = "";
    if (channels.some(p=>/홈페이지|랜딩|웹사이트/i.test(p))){
      await pipeBeat(genId, "page", "⏳ 페이지 구성안 작성 중...");
      const ps = pipeJson(await anthropic(PAGE_SYS, draft + ctx, 4000));
      if (ps && Array.isArray(ps.sections) && ps.sections.length) pageSpec = ps;

      if (pageSpec){
        await pipeBeat(genId, "design", "⏳ 디자인 방향을 정하는 중...");
        let refSum = "";
        try {
          const rr = await supaSelect(CG_TABLE,
            "generation_id=eq."+genId+"&select=ref_summary");
          refSum = (rr && rr[0] && rr[0].ref_summary) || "";
        } catch(_){}
        const d = await designPage(pageSpec, draft, ctx, refSum);
        if (d.tokens){
          designTokens = d.tokens;
          await pipeBeat(genId, "build", "⏳ 페이지를 만드는 중...");
        }
        if (d.html && d.html.length > 500) pageHtml = d.html;
      }
    }

    // ── 5. 스레드 체인 (스레드 선택 시)
    let chain = null;
    if (channels.some(p=>/스레드|threads/i.test(p))){
      await pipeBeat(genId, "threads", "⏳ 스레드 체인 구성 중...");
      const t = pipeJson(await anthropic(THREADS_SYS, draft+ctx, 3000));
      if (Array.isArray(t.chain)){
        chain = t.chain.map(x=>String(x||"").trim()).filter(Boolean)
                       .map(x=>x.length>500 ? x.slice(0,500) : x).slice(0,8);
      }
    }

    await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
      ai_raw_output: draft,
      ai_self_score: score,
      creativity_score: creativity,
      would_pay: wouldPay,
      revision_count: rev,
      approval_status: "pending",
      stage: "done",
      heartbeat_at: new Date().toISOString(),
      channel_outputs: channelOutputs,
      cards: cards,
      threads_chain: chain,
      page_spec: pageSpec,
      design_tokens: designTokens,
      page_html: pageHtml || null,
      target_channel: channels.join(", ") || null
    });
    console.log("파이프라인 완료:", genId, "결함"+score, "수준"+creativity, rev+"차");
    notifyNeedsHand("approve", topic,
      "결함 "+score+" · 수준 "+creativity + (channels.length ? " · "+channels.join(", ") : ""),
      opts.dept
    ).catch(()=>{});

  } catch(e){
    if (e && e.__cancelled){
      PIPE_CANCELLED.delete(String(genId));
      console.log("파이프라인 중단(사람):", genId);
      return;   // 상태는 cancel 엔드포인트가 이미 기록했다 — finally 는 그대로 실행된다
    }
    const msg = String(e && e.message || e).slice(0, 500);
    console.error("파이프라인 실패:", genId, msg);
    notifyNeedsHand("fail", opts.topic || "", msg, opts.dept).catch(()=>{});
    await supaPatch(CG_TABLE, "generation_id=eq."+genId, {
      ai_raw_output: "❌ 생성 오류: "+msg, approval_status: "failed",
      blocked_reason: msg, heartbeat_at: new Date().toISOString() }).catch(()=>{});
  } finally { endJobMode(); }
}

app.post("/api/pipeline/run", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const topic = String(req.body?.topic||"").trim();
    if (!topic) return res.status(400).json({ ok:false, error:"주제가 필요합니다" });

    const row = await supaInsertReturn(CG_TABLE, {
      topic: topic,
      ai_raw_output: "⏳ 작업을 시작합니다...",
      ai_self_score: 0,
      revision_count: 0,
      approval_status: "processing",
      stage: "queued",
      heartbeat_at: new Date().toISOString()
    });
    if (!row || !row.generation_id) throw new Error("행 생성 실패");

    // 응답은 즉시. 실제 작업은 백그라운드.
    res.json({ ok:true, generation_id: row.generation_id });
    pipeRun(row.generation_id, {
      topic: topic,
      channels: Array.isArray(req.body?.channels) ? req.body.channels : [],
      source: req.body?.source || "",
      answers: Array.isArray(req.body?.answers) ? req.body.answers : [],
      refUrls: Array.isArray(req.body?.refUrls) ? req.body.refUrls
               : (req.body?.refUrl ? [req.body.refUrl] : []),
      photos: Array.isArray(req.body?.photos)
               ? req.body.photos.filter(p=>p && typeof p.data==="string" && p.data.length>100).slice(0,3)
               : []
    }).catch(e=>console.error("pipeRun 예외:", String(e&&e.message||e)));

  } catch(e){
    res.status(500).json({ ok:false, error:String(e&&e.message||e) });
  }
});

// 사람이 답하면 그 답을 확정 사실로 넣고 이어서 돌린다.
/* 사람이 답을 주지 못했을 때 쓰는 표식.
   이 표식이 들어오면 부서는 '확인되지 않은 것은 아예 쓰지 않는' 쪽으로 진행한다.
   묻고 멈추는 것보다, 못 쓴다고 알고 빼는 편이 낫다. */
const SKIP_ANSWER = "[답 못 받음] 이 질문은 답을 받지 못했다. 다시 묻지 말고, 확인되지 않은 내용은 문장째 빼고 진행하라. 추측해서 지어내지 마라.";

app.post("/api/pipeline/answer", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.generation_id||"");
    const answers = Array.isArray(req.body?.answers) ? req.body.answers.filter(Boolean) : [];
    if (!id) return res.status(400).json({ ok:false, error:"generation_id 가 필요합니다" });
    // 답을 못 주는 것도 답이다. 사람이 없다고 일이 멎으면 자율이 아니다.
    if (!answers.length) answers.push(SKIP_ANSWER);

    const rows = await supaSelect(CG_TABLE,
      "generation_id=eq."+encodeURIComponent(id)+"&select=topic,target_channel,human_answers,spec,ref_summary,ai_raw_output,photo_notes");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"해당 작업을 찾을 수 없습니다" });

    // 이전 답변에 누적한다. 물어본 걸 또 묻지 않기 위해.
    const merged = (Array.isArray(row.human_answers) ? row.human_answers : []).concat(answers);

    await supaPatch(CG_TABLE, "generation_id=eq."+id, {
      human_answers: merged,
      approval_status: "processing",
      blocked_reason: null,
      revision_count: 0,
      ai_raw_output: "⏳ 답변을 반영해 다시 시작합니다..."
    });
    res.json({ ok:true, generation_id:id, answers:merged.length });

    pipeRun(id, {
      topic: row.topic || "",
      channels: String(row.target_channel||"").split(",").map(x=>x.trim()).filter(Boolean),
      source: req.body?.source || "answer",
      answers: merged,
      spec: row.spec || null,              // 기준은 이미 섰다. 다시 세우지 않는다
      refSummary: row.ref_summary || "",   // 자료도 이미 모았다
      draft: row.ai_raw_output || "",      // 지난 원고에서 이어 쓴다
      photoNotes: Array.isArray(row.photo_notes) ? row.photo_notes : null
    }).catch(e=>console.error("pipeRun(재개) 예외:", String(e&&e.message||e)));

  } catch(e){
    res.status(500).json({ ok:false, error:String(e&&e.message||e) });
  }
});

// ===================== 노아라 코드 검토 =====================
/* 바깥(클로드·제미나이)에서 받은 코드와 제안을 그대로 붙이지 않는다.
   ① 기계가 셀 수 있는 것은 기계가 센다 — 문법·위험 패턴·자리표시
   ② 그 위에서 판단한다 — 우리 것에 맞나, 되돌릴 수 있나, 무엇부터 할까
   판단은 취향이 아니라 대조다. 같은 코드면 같은 결과가 나와야 한다. */

function guessKind(code){
  const c = String(code||"");
  if (/^\s*[\[{]/.test(c) && /[}\]]\s*$/.test(c)) return "json";
  if (/<!DOCTYPE|<html[\s>]/i.test(c)) return "html";
  if (/^\s*(#|##)\s|^\s*[-*]\s.+\n/m.test(c) && !/[;{}]\s*$/m.test(c)) return "제안글";
  if (/\bfunction\b|=>|\bconst\b|\blet\b|\bapp\.(get|post)\(/.test(c)) return "js";
  if (/^[.#@a-zA-Z][^{]*\{[^}]*:[^}]*\}/m.test(c)) return "css";
  return "기타";
}

/* 실행하지 않는다. 파싱만 해서 문법이 성립하는지 본다. */
function codeDefects(code, kind){
  const c = String(code||""); const out = [];
  if (c.trim().length < 10) return ["내용이 거의 없다"];

  if (kind === "js"){
    try { new Function(c); }
    catch(e){ out.push("문법 오류 — " + String(e.message||e).slice(0,120)); }
  }
  if (kind === "json"){
    try { JSON.parse(c); } catch(e){ out.push("JSON 형식이 깨졌다 — " + String(e.message||e).slice(0,100)); }
  }
  if (kind === "html") htmlDefects(c).forEach(x=>out.push(x));

  // 괄호 균형 (문자열 안까지는 보지 않는다 — 대략의 신호)
  const bal = (a,b)=> (c.split(a).length - c.split(b).length);
  if (Math.abs(bal("{","}")) > 2) out.push("중괄호 짝이 크게 안 맞는다 — 잘렸을 수 있다");
  // '…생략…' 은 조각을 받았다는 가장 확실한 신호다. 통째로 붙이면 파일이 깨진다.
  if (/(생략|이하 동일|기존과 동일|나머지는 그대로|여기에 기존|이전과 같음|unchanged|rest of|\.\.\.\s*기존)/i.test(c))
    out.push("'생략' 표시가 있다 — 조각만 받았다. 통째로 붙이면 안 된다");
  if (/\bTODO\b|FIXME|자리표시|placeholder/i.test(c)) out.push("TODO·자리표시가 남아 있다");

  // 위험 신호
  if (/localStorage|sessionStorage/.test(c) && kind==="js") out.push("브라우저 저장소를 쓴다 — 우리 앱 규칙과 충돌하는지 확인 필요");
  if (/\beval\s*\(|new\s+Function\s*\(/.test(c)) out.push("eval/new Function 을 쓴다 — 남의 코드에서는 위험하다");
  if (/(sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._-]{20,})/.test(c))
    out.push("키·토큰처럼 보이는 값이 코드에 박혀 있다 — 절대 그대로 올리지 마라");
  if (/\b(DROP\s+TABLE|TRUNCATE)\b/i.test(c)) out.push("표를 통째로 지우는 SQL 이 있다 — 되돌릴 수 없다");
  if (/rm\s+-rf|process\.exit\(/.test(c)) out.push("서버를 지우거나 끄는 명령이 있다");
  if (/http:\/\/(?!localhost|127\.)/.test(c)) out.push("https 가 아닌 주소가 있다");
  return out;
}

const REVIEW_SYS = `너는 웹 퍼블리셔다. 바깥에서 받아 온 코드·제안을 우리 플랫폼에 넣을지 판단한다.
너는 코드를 예쁘게 다시 쓰는 사람이 아니라, 넣어도 되는지 가려내고 넣는 순서를 정하는 사람이다.

판단 잣대(취향 금지 — 같은 코드면 늘 같은 판정이 나와야 한다):
1) 통째인가 조각인가 — '생략' 표시가 있으면 그대로 붙일 수 없다
2) 무엇을 건드리는가 — 파일·함수·표 이름을 짚어라. 못 짚으면 그것부터 물어야 한다
3) 되돌릴 수 있는가 — 데이터를 지우거나 구조를 바꾸면 되돌리기 어렵다
4) 우리가 이미 가진 것과 겹치는가 — 겹치면 새로 넣지 말고 기존 것을 고친다
5) 확인할 방법이 있는가 — 넣고 나서 맞는지 볼 방법이 없으면 넣지 마라

판정은 셋 중 하나다.
- "적용": 그대로 넣어도 된다
- "손봐야": 쓸 만하지만 고쳐야 넣을 수 있다
- "쓰면 안 됨": 위험하거나 조각이거나 우리와 안 맞는다

아래 형식만, 한국어. 설명·서론 금지.
판정: (적용|손봐야|쓰면 안 됨)
확신: (0~100 정수)
무엇인가: (이 코드가 하는 일 한 줄)
건드리는 곳: (파일·함수·표 이름. 모르면 '알 수 없음 — 물어봐야 함')
걸리는 점: (넣기 전에 해결해야 할 것 1~3줄. 없으면 '없음')
넣는 순서: (실제로 할 일 1~4단계, 번호로)
되돌리기: (잘못됐을 때 어떻게 되돌리나 한 줄)`;

app.post("/api/publisher/review", async (req,res)=>{
  try{
    const code = String(req.body?.code||"");
    if (code.trim().length < 20) return res.status(400).json({ ok:false, error:"검토할 내용이 너무 짧습니다" });
    const note = String(req.body?.note||"").slice(0,600);
    const kind = String(req.body?.kind||"") || guessKind(code);
    const defects = codeDefects(code, kind);

    // 기계가 먼저 본 것을 판단의 재료로 넘긴다.
    // AI 가 안 되더라도 기계 점검만으로 답한다 — 붙여넣기 전 확인은 끊기면 안 된다.
    let t = "", aiFailed = "";
    try{
      const ctx = await pipeContext(String(note||"코드 검토"), ["홈페이지"]);
      const txt = await genText(REVIEW_SYS,
        "종류: " + kind
        + (note ? "\n받은 맥락: " + note : "")
        + "\n\n기계 점검 결과:\n" + (defects.length ? "- "+defects.join("\n- ") : "(걸린 것 없음)")
        + ctx
        + "\n\n코드:\n" + code.slice(0, 24000),
        1200, (DB.state && DB.state.workEngine === "gemini") ? "gemini" : undefined);
      t = String(txt||"").trim();
    }catch(e){ aiFailed = String(e&&e.message||e).slice(0,120); }

    if (!t){
      // 기계가 본 것만으로 판정한다. 확실히 위험한 것은 AI 없이도 막을 수 있다.
      const hard = defects.filter(x=>/문법 오류|생략|키·토큰|통째로 지우는|서버를 지우|JSON 형식이 깨/.test(x));
      t = "판정: " + (hard.length ? "쓰면 안 됨" : (defects.length ? "손봐야" : "손봐야"))
        + "\n확신: " + (hard.length ? 90 : 40)
        + "\n무엇인가: (AI 판단을 받지 못했다 — 기계 점검 결과만 본다)"
        + "\n건드리는 곳: 알 수 없음 — 물어봐야 함"
        + "\n걸리는 점: " + (defects.length ? defects.join(" / ") : "기계로는 걸린 것이 없다. 사람이 직접 봐야 한다.")
        + "\n넣는 순서: 1) 위 지적을 먼저 해결 2) 다시 검토 3) 한 곳만 바꿔 확인"
        + "\n되돌리기: 바꾸기 전 파일을 그대로 보관했다가 다시 올린다"
        + (aiFailed ? "\n(AI 실패: " + aiFailed + ")" : "");
    }
    const pick = re => { const m = t.match(re); return m ? m[1].trim() : ""; };
    const verdict = pick(/판정\s*[:：]\s*([^\n]+)/) || "손봐야";
    const conf = (function(){ const m=t.match(/확신\s*[:：]\s*(\d{1,3})/); return m?Math.min(100,+m[1]):null; })();

    const rec = {
      id: "cr"+Date.now().toString(36),
      at: Date.now(),
      kind, note,
      head: code.trim().slice(0,120),
      chars: code.length,
      defects,
      verdict, conf,
      text: t.slice(0,3000),
      outcome: null                     // 나중에 사람이 맞았는지 알려준다
    };
    DB.codeReviews = (DB.codeReviews||[]).concat([rec]).slice(-40);
    try{ saveDB(); }catch(_){}
    res.json({ ok:true, review: rec });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.get("/api/publisher/reviews", (req,res)=>{
  const rows = (DB.codeReviews||[]).slice().reverse();
  const judged = rows.filter(r=>r.outcome==="right"||r.outcome==="wrong");
  res.json({ ok:true, rows: rows.slice(0,20),
    n: rows.length, judged: judged.length,
    hitRate: judged.length ? judged.filter(r=>r.outcome==="right").length/judged.length : null });
});

/* 판정이 맞았는지 사람이 알려준다. 이것이 노아라의 수준을 올리는 유일한 신호다.
   틀렸다고 하면 그 이유가 학습 검토로 올라가 다음 판단 기준이 된다. */
app.post("/api/publisher/outcome", async (req,res)=>{
  try{
    const id = String(req.body?.id||"");
    const right = req.body?.right === true;
    const why = String(req.body?.why||"").trim();
    const rec = (DB.codeReviews||[]).find(x=>x.id===id);
    if (!rec) return res.status(404).json({ ok:false, error:"검토 기록을 찾을 수 없습니다" });
    rec.outcome = right ? "right" : "wrong";
    rec.outcomeWhy = why.slice(0,500);
    rec.outcomeAt = Date.now();
    try{ saveDB(); }catch(_){}
    res.json({ ok:true });

    if (!right && why){
      pushLearning("editing", "code-review",
        "코드 판정이 틀림 — " + String(rec.head||"").slice(0,80),
        "'" + rec.verdict + "' 이라고 판정했지만 실제로는 아니었다. 이유: " + why
        + " → 다음부터 같은 모양의 코드는 이 점을 먼저 확인할 것.").catch(()=>{});
    }
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// ===================== 노아라 파일 손보기 =====================
/* 붙여넣은 글자만 보고는 "우리 파일 어디랑 부딪히는지"를 알 수 없다.
   그래서 실제 파일을 읽어와 그 자리에서 고친다.

   핵심은 '파일을 다시 쓰게 하지 않는 것'이다.
   80만 자짜리 파일을 통째로 생성시키면 반드시 어딘가 잘린다.
   대신 AI 는 '바꿀 자리(find)와 바꿀 내용(replace)'만 내놓고, 붙이는 것은 서버가 한다.
   find 가 파일에 정확히 한 번 나오지 않으면 그 수정은 버린다 — 엉뚱한 곳을 고치느니 안 고치는 게 낫다. */

const GH_APP  = process.env.GH_APP_RAW  || "https://raw.githubusercontent.com/hukkle-hub/sns-agent-app/main/";
const GH_BACK = process.env.GH_BACK_RAW || "https://raw.githubusercontent.com/hukkle-hub/sns-agent-backend/main/";
const REPO_FILES = {
  "agent-manager.html": GH_APP  + "agent-manager.html",
  "settings.html":      GH_APP  + "settings.html",
  "old.html":           GH_APP  + "old.html",
  "server.js":          GH_BACK + "server.js"
};
const PATCH_STORE = new Map();          // id → { file, before, after, at }
const PATCH_TTL   = 6 * 60 * 60 * 1000; // 6시간이면 충분하다. 서버가 재시작되면 어차피 사라진다.
function patchGC(){
  const now = Date.now();
  for (const [k,v] of PATCH_STORE) if (now - v.at > PATCH_TTL) PATCH_STORE.delete(k);
}

async function ghRead(file){
  const url = REPO_FILES[file];
  if (!url) throw new Error("모르는 파일입니다: " + file);
  const r = await fetch(url, { headers:{ "Cache-Control":"no-cache" } });
  if (!r.ok) throw new Error("파일을 읽지 못했습니다 (" + r.status + ")");
  return await r.text();
}

/* 고칠 자리를 기계로 먼저 좁힌다. 80만 자를 다 보낼 수는 없다.
   지시문에서 뽑은 낱말이 나오는 구간의 앞뒤를 잘라 후보로 만든다. */
function findWindows(text, instruction, maxWin){
  const words = String(instruction||"")
    .split(/[^A-Za-z0-9가-힣_./-]+/).filter(w=>w.length>=2)
    .filter(w=>!/^(그리고|하는|해줘|하게|에서|으로|것을|부분|코드|파일|수정|추가|삭제|바꿔|바꾸|줄여|늘려)$/.test(w));
  if (!words.length) return [];
  const lines = text.split("\n");
  const hit = new Array(lines.length).fill(0);
  lines.forEach((ln,i)=>{ words.forEach(w=>{ if (ln.includes(w)) hit[i] += (w.length >= 4 ? 3 : 1); }); });

  // 한 줄이 아니라 '구간'으로 센다 — 낱말이 몰려 있는 곳이 진짜 자리다
  const R = 25, W = 60;
  const win = new Array(lines.length).fill(0);
  let run = 0;
  for (let i = 0; i < lines.length; i++){
    run += hit[i];
    if (i >= W) run -= hit[i-W];
    win[Math.max(0, i-Math.floor(W/2))] = run;
  }
  const picks = [], taken = [];
  for (let n = 0; n < (maxWin||4); n++){
    let best = 0, bi = -1;
    for (let i = 0; i < lines.length; i++){
      if (win[i] <= best) continue;
      if (taken.some(t => Math.abs(t - i) < W)) continue;
      best = win[i]; bi = i;
    }
    if (bi < 0) break;
    taken.push(bi);
    const a = Math.max(0, bi - 5), b = Math.min(lines.length, bi + W);
    picks.push({ from:a+1, to:b, score:best, text: lines.slice(a,b).join("\n") });
  }
  return picks;
}

/* 이 방식(search/replace)의 알려진 실패 지점은 하나다 — 원문을 옮겨 적을 때
   들여쓰기·공백이 조금 달라져서 '못 찾음'이 나는 것.
   그래서 정확히 안 맞으면 공백만 느슨하게 풀어 한 번 더 찾는다.
   단, '한 곳에서만 걸릴 것'이라는 조건은 절대 풀지 않는다. */
function applyEdit(text, find, replace){
  const n = text.split(find).length - 1;
  if (n === 1) return { text: text.replace(find, replace), how:"정확히 일치" };
  if (n > 1)  return { fail:"같은 자리가 "+n+"곳이라 어디인지 정할 수 없다" };

  // 공백을 느슨하게: 줄 앞 들여쓰기와 줄 사이 공백 차이를 무시한다
  const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = String(find).split("\n").map(l=>l.trim()).filter(l=>l.length);
  if (!lines.length) return { fail:"find 가 비었다" };
  const re = new RegExp(lines.map(esc).join("\\s*\\n\\s*"), "g");
  const hits = text.match(re);
  if (!hits) return { fail:"그 자리를 파일에서 찾지 못했다 (원문과 다르게 옮겨 적었다)" };
  if (hits.length > 1) return { fail:"공백을 풀고 찾아도 "+hits.length+"곳이라 정할 수 없다" };
  return { text: text.replace(re, ()=>replace), how:"공백 차이를 무시하고 일치" };
}

const PATCH_SYS = `너는 웹 퍼블리셔다. 실제 파일의 일부를 보고, 고칠 자리를 정확히 집어낸다.

절대 규칙:
- 파일을 다시 쓰지 마라. 바꿀 자리(find)와 바꿀 내용(replace)만 내놓는다.
- find 는 파일에 **정확히 한 번만** 나오는 문자열이어야 한다. 짧으면 여러 곳에 걸린다 — 앞뒤 줄을 넉넉히 포함시켜라.
- find 는 보여준 원문을 **한 글자도 바꾸지 말고** 그대로 옮겨라. 공백·들여쓰기까지 같아야 한다.
- 지우기만 할 때는 replace 를 빈 문자열로 둔다.
- 보여준 구간 밖은 건드리지 마라. 필요하면 need_more 에 무엇을 더 봐야 하는지 적는다.
- 확신이 없으면 edits 를 비우고 이유를 적어라. 엉뚱한 곳을 고치는 것보다 안 고치는 게 낫다.

JSON만 출력한다. 코드펜스 금지.
{"edits":[{"find":"","replace":"","why":""}],"risk":"낮음|보통|높음","note":"","need_more":""}`;

app.get("/api/publisher/files", (req,res)=>{
  res.json({ ok:true, files: Object.keys(REPO_FILES) });
});

app.post("/api/publisher/patch", async (req,res)=>{
  try{
    patchGC();
    const file = String(req.body?.file||"");
    const instruction = String(req.body?.instruction||"").trim();
    if (!REPO_FILES[file]) return res.status(400).json({ ok:false, error:"파일을 골라 주세요" });
    if (instruction.length < 5) return res.status(400).json({ ok:false, error:"무엇을 고칠지 적어 주세요" });

    // 1) 읽기
    const before = await ghRead(file);

    // 2) 자리 좁히기
    const wins = findWindows(before, instruction + " " + String(req.body?.hint||""), 4);
    if (!wins.length) return res.json({ ok:true, applied:0, edits:[],
      note:"지시문의 낱말이 파일에서 하나도 안 보입니다. 함수 이름이나 화면에 뜨는 문구를 그대로 적어 주세요.",
      file, size: before.length });

    // 3) 어디를 어떻게 바꿀지 받아온다
    let out = null, aiErr = "";
    try{
      const txt = await genText(PATCH_SYS,
        "파일: " + file + " (전체 " + before.length + "자)\n고칠 것: " + instruction
        + "\n\n" + wins.map(w=>"=== "+w.from+"~"+w.to+"행 ===\n"+w.text).join("\n\n"),
        4000, (DB.state && DB.state.workEngine === "gemini") ? "gemini" : undefined);
      out = pipeJson(txt);
    }catch(e){ aiErr = String(e&&e.message||e).slice(0,140); }
    if (!out) return res.json({ ok:false, error: aiErr || "고칠 자리를 정하지 못했습니다",
      file, windows: wins.map(w=>({from:w.from,to:w.to})) });

    // 4) 붙이는 것은 서버가 한다. 한 번만 나오는 자리만 바꾼다.
    let after = before;
    const applied = [], skipped = [];
    const runEdits = (edits)=>{
      for (const e of (Array.isArray(edits) ? edits : [])){
        const find = String(e && e.find || "");
        if (!find){ skipped.push({ why:"find 가 비었다" }); continue; }
        const r = applyEdit(after, find, String(e.replace==null ? "" : e.replace));
        if (r.fail){ skipped.push({ why:r.fail, head:find.slice(0,60) }); continue; }
        after = r.text;
        applied.push({ why:String(e.why||"").slice(0,200), head:find.slice(0,60),
          how:r.how, delta:(String(e.replace||"").length - find.length) });
      }
    };
    runEdits(out.edits);

    // 못 찾은 것이 있으면 무엇이 틀렸는지 알려주고 한 번만 다시 받는다.
    // (아무 답이나 계속 받아내면 엉뚱한 곳을 고친다 — 한 번으로 끝낸다)
    if (skipped.length && applied.length < (Array.isArray(out.edits)?out.edits.length:0)){
      try{
        const retry = pipeJson(await genText(PATCH_SYS,
          "파일: " + file + "\n고칠 것: " + instruction
          + "\n\n방금 낸 수정 중 아래가 실패했다. 원문을 한 글자도 바꾸지 말고 그대로 옮겨 적어라.\n"
          + skipped.map(x=>"- "+x.why+(x.head?(" / 네가 적은 것: "+x.head+"…"):"")).join("\n")
          + "\n\n" + wins.map(w=>"=== "+w.from+"~"+w.to+"행 ===\n"+w.text).join("\n\n"),
          3000, (DB.state && DB.state.workEngine === "gemini") ? "gemini" : undefined));
        if (retry && Array.isArray(retry.edits) && retry.edits.length){
          const beforeCount = applied.length;
          skipped.length = 0;
          runEdits(retry.edits);
          if (applied.length > beforeCount) applied[beforeCount].retried = true;
        }
      }catch(e){ /* 되묻기 실패는 무시 — 이미 적용된 것만 쓴다 */ }
    }

    if (!applied.length) return res.json({ ok:true, applied:0, skipped,
      note: out.note || "고칠 자리를 정확히 짚지 못했습니다.", needMore: out.need_more||"", file });

    // 5) 문법 검사 — 깨진 것을 내보내면 안 된다
    const kind = /\.js$/.test(file) ? "js" : (/\.html?$/.test(file) ? "html" : "기타");
    const checkTarget = (kind === "html") ? after : after;
    let defects = [];
    if (kind === "js"){ try{ new Function(after); }catch(e){ defects.push("문법 오류 — "+String(e.message||e).slice(0,140)); } }
    if (kind === "html"){
      defects = htmlDefects(after);
      const m = after.match(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/);
      if (m){ try{ new Function(m[1]); }catch(e){ defects.push("화면 스크립트 문법 오류 — "+String(e.message||e).slice(0,140)); } }
    }
    const shrink = 1 - (after.length / Math.max(1, before.length));
    if (shrink > 0.2) defects.push("파일이 "+Math.round(shrink*100)+"% 줄었다 — 실수로 크게 지웠을 수 있다");

    const id = "px"+Date.now().toString(36);
    PATCH_STORE.set(id, { file, before, after, at: Date.now() });

    res.json({ ok:true, id, file, applied, skipped,
      risk: out.risk||"보통", note: out.note||"", needMore: out.need_more||"",
      sizeBefore: before.length, sizeAfter: after.length,
      defects, safe: defects.length === 0 });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 고친 파일 받기 / 원래대로 되돌리기 — 되돌릴 수 없으면 맡길 수 없다
app.get("/api/publisher/patched", (req,res)=>{
  patchGC();
  const p = PATCH_STORE.get(String(req.query.id||""));
  if (!p) return res.status(404).json({ ok:false, error:"만료됐거나 없는 작업입니다" });
  const which = String(req.query.which||"after");
  res.type("text/plain; charset=utf-8").send(which === "before" ? p.before : p.after);
});

// ===================== PC 로컬 작업 큐 =====================
/* PC를 24시간 켜둘 수는 없다. 그래서 클라우드가 계속 받아 두고,
   PC가 켜졌을 때 밀린 것을 무제한으로 가져가 처리한다.

   설계에서 중요한 것 셋:
   ① 당기기(pull) — PC가 서버로 요청한다. 포트포워딩·터널링이 필요 없다.
   ② 빌려주기(lease) — 가져간 뒤 정해진 시간 안에 안 돌려주면 큐로 되돌린다.
      (PC가 작업 중에 잠들 수 있다)
   ③ 되돌아가기(fallback) — 아무도 안 가져가면 클라우드가 대신 한다.
      로컬에 맡겼다는 이유로 일이 영영 멈추면 안 된다. */
const LJQ_TABLE   = "local_job_queue";
const LJQ_LEASE_MS   = 15 * 60 * 1000;   // 15분 안에 안 돌려주면 회수
const LJQ_FALLBACK_H = 12;               // 12시간 아무도 안 가져가면 클라우드가 처리

async function localEnqueue(kind, payload, priority){
  if (!useSupabase) return null;
  try{
    await supaInsert(LJQ_TABLE, {
      kind: String(kind||"").slice(0,40),
      payload: payload || {},
      priority: Math.max(1, Math.min(9, +priority || 5))
    });
    return true;
  }catch(e){ return null; }
}

// PC 워커가 일을 가져간다
app.post("/api/local/claim", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const who = String(req.body?.worker||"pc").slice(0,60);
    const want = Math.max(1, Math.min(10, +(req.body?.limit) || 3));
    const kinds = Array.isArray(req.body?.kinds) && req.body.kinds.length
      ? req.body.kinds.map(x=>String(x).trim()).filter(Boolean) : null;

    DB.localWorker = { at: Date.now(), who };   // 살아 있다는 표시

    // 빌려간 채 돌아오지 않는 것부터 회수한다
    const dead = new Date(Date.now() - LJQ_LEASE_MS).toISOString();
    const stuck = await supaSelect(LJQ_TABLE,
      "status=eq.running&claimed_at.lt."+dead+"&select=job_id,attempts&limit=10");
    for (const j of (stuck||[])){
      await supaPatch(LJQ_TABLE, "job_id=eq."+j.job_id,
        (j.attempts||0) >= 3
          ? { status:"failed", error:"세 번 가져갔지만 끝내지 못했습니다", finished_at:new Date().toISOString() }
          : { status:"queued", claimed_at:null, claimed_by:null });
    }

    let q = "status=eq.queued&order=priority.asc,created_at.asc&limit="+want+"&select=*";
    if (kinds) q = "status=eq.queued&kind=in.("+kinds.join(",")+")&order=priority.asc,created_at.asc&limit="+want+"&select=*";
    const rows = await supaSelect(LJQ_TABLE, q);

    const taken = [];
    for (const r of (rows||[])){
      // 두 워커가 같은 것을 가져가지 않게, 아직 queued 인 것만 바꾼다
      const ok = await supaPatch(LJQ_TABLE, "job_id=eq."+r.job_id+"&status=eq.queued", {
        status:"running", claimed_at:new Date().toISOString(),
        claimed_by:who, attempts:(r.attempts||0)+1 });
      if (ok !== false) taken.push({ job_id:r.job_id, kind:r.kind, payload:r.payload });
    }
    res.json({ ok:true, jobs: taken, leaseMs: LJQ_LEASE_MS });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// PC 워커가 결과를 돌려준다
app.post("/api/local/result", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.job_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"job_id 가 필요합니다" });
    const err = String(req.body?.error||"").trim();
    const out = String(req.body?.result||"").trim();
    DB.localWorker = { at: Date.now(), who: String(req.body?.worker||"pc").slice(0,60) };

    await supaPatch(LJQ_TABLE, "job_id=eq."+encodeURIComponent(id), err
      ? { status:"queued", claimed_at:null, claimed_by:null, error: err.slice(0,400) }
      : { status:"done", finished_at:new Date().toISOString(), result: out.slice(0,20000), error:null });
    res.json({ ok:true });

    if (!err && out) applyLocalResult(id, out).catch(()=>{});
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* 로컬이 낸 결과를 실제 자리에 꽂는다. 결과가 큐에만 쌓이면 아무 소용이 없다. */
async function applyLocalResult(jobId, out){
  const rows = await supaSelect(LJQ_TABLE, "job_id=eq."+encodeURIComponent(jobId)+"&select=kind,payload");
  const r = rows && rows[0];
  if (!r) return;
  const p = r.payload || {};

  if (r.kind === "benchmark" && p.dept && AGENTS[p.dept]){
    // 로컬이 조사·정리한 품질 공식을 사람 검토 관문으로 올린다(바로 넣지 않는다)
    await pushLearning(p.dept, "local-benchmark",
      "PC 로컬 조사 — " + String(p.what||"").slice(0,150), out);
  }
  if (r.kind === "classify" && p.cs_id){
    await supaPatch(CS_TABLE, "cs_id=eq."+p.cs_id, { product_category: out.slice(0,40) }).catch(()=>{});
  }
}

// 상태판 — 큐 깊이와 워커 생사
app.get("/api/local/status", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(LJQ_TABLE,
      "select=job_id,kind,status,created_at,claimed_by,priority&order=created_at.desc&limit=200");
    const all = rows||[];
    const by = k => all.filter(x=>x.status===k).length;
    const w = DB.localWorker || null;
    res.json({ ok:true,
      queued: by("queued"), running: by("running"), done: by("done"),
      failed: by("failed"), fellback: by("fellback"),
      worker: w ? { who:w.who, at:w.at, alive: (Date.now()-w.at) < 10*60*1000 } : null,
      recent: all.slice(0,10).map(x=>({ kind:x.kind, status:x.status, at:x.created_at })) });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/local/enqueue", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const kind = String(req.body?.kind||"").trim();
    if (!kind) return res.status(400).json({ ok:false, error:"kind 가 필요합니다" });
    const ok = await localEnqueue(kind, req.body?.payload||{}, req.body?.priority);
    res.json({ ok: !!ok });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// ===================== 비용 추적 =====================
/* 총합만 알면 줄일 수가 없다. 어느 단계가 얼마를 먹는지 나눠 담는다.
   호출부를 하나도 고치지 않으려고, 시스템 프롬프트 앞머리로 단계를 알아낸다. */
function costLabel(system){
  const t = String(system||"").slice(0, 120);
  const has = (...ws) => ws.some(w => t.includes(w));
  if (has("디렉터","기준을 세운")) return "기준 세우기";
  if (has("검수자","심사","PASS","FAIL")) return "검수";
  if (has("채널",  "재가공","맞게 다시")) return "채널별 재가공";
  if (has("카드뉴스")) return "카드뉴스";
  if (has("페이지 구성","구성안")) return "페이지 구성안";
  if (has("HTML","html")) return "HTML 생성";
  if (has("퍼블리셔")) return "퍼블리셔 점검";
  if (has("스레드")) return "스레드 체인";
  if (has("교차","다른 눈")) return "교차 심사";
  if (has("고친","비교해")) return "수정 학습";
  if (has("총괄","오케스트","비서")) return "총괄";
  if (has("바꿀 자리","find")) return "파일 손보기";
  if (has("품질 공식","조사자")) return "벤치마크 학습";
  if (has("작성","원고","써라","쓴다")) return "원고 작성";
  return "기타";
}
function costTag(system, inTok, outTok){
  const day = todayStr();
  if (!DB.costByStage || DB.costByStage.date !== day) DB.costByStage = { date: day, rows: {} };
  const k = costLabel(system);
  const r = DB.costByStage.rows[k] || { in:0, out:0, calls:0 };
  r.in += inTok; r.out += outTok; r.calls += 1;
  DB.costByStage.rows[k] = r;
}

app.get("/api/cost", (req,res)=>{
  const st = DB.state || {};
  const inR  = +(process.env.PRICE_IN_PER_M  || 3);
  const outR = +(process.env.PRICE_OUT_PER_M || 15);
  const rate = +(st.usdKrw) || +(process.env.PRICE_USD_KRW || 1540);
  const won = (i,o) => Math.round(((i/1e6)*inR + (o/1e6)*outR) * rate);

  const src = (DB.costByStage && DB.costByStage.date === todayStr())
    ? (DB.costByStage.rows || {}) : {};
  const rows = Object.keys(src).map(k=>({
    stage:k, calls:src[k].calls, in:src[k].in, out:src[k].out, won: won(src[k].in, src[k].out)
  })).sort((a,b)=>b.won-a.won);

  const d = DB.usageDaily || { in:0, out:0, calls:0 };
  const m = DB.usageMonthly || { in:0, out:0, calls:0 };
  res.json({ ok:true, model: MODEL,
    today: { calls:d.calls, in:d.in, out:d.out, won: won(d.in, d.out) },
    month: { calls:m.calls, in:m.in, out:m.out, won: won(m.in, m.out) },
    byStage: rows,
    tracked: rows.reduce((a,b)=>a+b.won,0),
    price: { inPerM:inR, outPerM:outR, usdKrw:rate } });
});

// ===================== 카톡 CS → 콘텐츠 =====================
/* 손님이 실제로 물어본 것이 가장 정확한 콘텐츠 수요다.
   상상한 주제로 만드는 것보다, 이미 물어본 것에 답하는 편이 반드시 읽힌다. */
const CS_TABLE = "kakao_cs_inquiries";

app.get("/api/cs", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(CS_TABLE,
      "select=*&order=converted_to_content.asc,frequency_count.desc,created_at.desc&limit=60");
    const open = (rows||[]).filter(r=>!r.converted_to_content);
    res.json({ ok:true, rows: rows||[], open: open.length });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/cs", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const q = String(req.body?.question||"").trim();
    if (q.length < 3) return res.status(400).json({ ok:false, error:"문의 내용을 적어 주세요" });

    // 같은 질문이 또 들어오면 건수를 올린다 — 자주 묻는 것이 곧 우선순위다
    const same = await supaSelect(CS_TABLE,
      "converted_to_content=eq.false&customer_question=eq."+encodeURIComponent(q)+"&select=cs_id,frequency_count&limit=1");
    if (same && same[0]){
      await supaPatch(CS_TABLE, "cs_id=eq."+same[0].cs_id,
        { frequency_count: (same[0].frequency_count||1) + 1 });
      return res.json({ ok:true, merged:true, count:(same[0].frequency_count||1)+1 });
    }
    await supaInsert(CS_TABLE, {
      customer_question: q.slice(0,500),
      product_category: String(req.body?.category||"").slice(0,40),
      answer: String(req.body?.answer||"").slice(0,2000)
    });
    res.json({ ok:true, created:true });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/cs/delete", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.cs_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"cs_id 가 필요합니다" });
    const r = await fetch(SUPA_URL+"/rest/v1/"+CS_TABLE+"?cs_id=eq."+encodeURIComponent(id), {
      method:"DELETE", headers:{ apikey:SUPA_KEY, ...SUPA_AUTH } });
    res.json({ ok: r.ok });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 문의를 그대로 콘텐츠 주제로 넘긴다 — 파이프라인은 이미 있는 것을 쓴다
app.post("/api/cs/to-content", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.cs_id||"");
    const rows = await supaSelect(CS_TABLE, "cs_id=eq."+encodeURIComponent(id)+"&select=*");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"문의를 찾을 수 없습니다" });

    const channels = Array.isArray(req.body?.channels) && req.body.channels.length
      ? req.body.channels.map(x=>String(x).trim()).filter(Boolean)
      : ["인스타그램"];
    const topic = "자주 묻는 질문 — " + String(row.customer_question).slice(0,80);
    const genId = crypto.randomUUID();

    await cgInsert({
      generation_id: genId, topic,
      target_channel: channels.join(","),
      approval_status: "processing", stage: "queued",
      ai_raw_output: "⏳ 실제 문의를 바탕으로 만들고 있습니다..."
    });
    await supaPatch(CS_TABLE, "cs_id=eq."+id,
      { converted_to_content:true, generation_id:genId });
    res.json({ ok:true, generation_id:genId, topic });

    // 손님이 물은 그대로를 답변 근거로 넘긴다. 지어내지 않게.
    const answers = [
      "이것은 상상한 주제가 아니라 손님이 실제로 " + (row.frequency_count||1) + "번 물어본 질문이다.",
      "질문 원문: " + String(row.customer_question).slice(0,300),
      row.product_category ? ("품목: " + row.product_category) : "",
      row.answer ? ("우리가 실제로 답한 내용(이 사실만 쓸 것): " + String(row.answer).slice(0,800))
                 : "우리 답변이 아직 없다. 확인되지 않은 사실은 쓰지 말고 문의 안내로 마무리하라."
    ].filter(Boolean);

    pipeRun(genId, { topic, channels, source:"cs", answers })
      .catch(e=>console.error("pipeRun(CS) 예외:", String(e&&e.message||e)));
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// ===================== 정답지(학습 데이터) =====================
/* 사람이 고쳐서 승인한 원고 = 우리 문체의 정답지.
   지금 미세조정을 하려는 게 아니다. 나중에 로컬 모델을 우리 말투로 길들일 때
   이게 있어야 한다. 안 모으면 영영 못 모은다. */
app.get("/api/dataset", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(CG_TABLE,
      "approval_status=eq.approved&select=topic,ai_raw_output,human_modified_output,edit_distance,target_channel,approved_at&order=approved_at.desc&limit=500");
    const all = rows||[];
    const edited = all.filter(r=>r.human_modified_output && String(r.human_modified_output).trim());
    res.json({ ok:true, approved: all.length, edited: edited.length,
      avgEdit: edited.length ? (edited.reduce((a,b)=>a+(+b.edit_distance||0),0)/edited.length) : null });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.get("/api/dataset/jsonl", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(CG_TABLE,
      "approval_status=eq.approved&select=topic,human_modified_output,ai_raw_output,target_channel&order=approved_at.desc&limit=1000");
    const voice = String((DB.brandProfile && DB.brandProfile.text) || "").trim();
    const sys = "너는 전남 고흥 특산물을 파는 브랜드의 콘텐츠 담당이다."
      + (voice ? "\n브랜드 보이스:\n" + voice.slice(0,800) : "");
    const lines = (rows||[])
      .filter(r=>r.human_modified_output && String(r.human_modified_output).trim().length > 50)
      .map(r=>JSON.stringify({ messages:[
        { role:"system",    content: sys },
        { role:"user",      content: "주제: " + String(r.topic||"")
                                    + (r.target_channel ? ("\n채널: " + r.target_channel) : "") },
        { role:"assistant", content: String(r.human_modified_output).trim() }
      ]}));
    res.type("application/jsonl; charset=utf-8")
       .set("Content-Disposition", 'attachment; filename="goheung-dataset.jsonl"')
       .send(lines.join("\n"));
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* 브랜드 보이스가 비어 있으면 모든 원고가 말투 없이 시작한다.
   사람이 고친 흔적이 곧 그 사람의 말투다. 그걸로 초안을 뽑아 준다.
   저장은 하지 않는다 — 사람이 읽고 고쳐서 직접 저장해야 자기 말이 된다. */
app.post("/api/brand/draft", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(CG_TABLE,
      "approval_status=eq.approved&select=topic,ai_raw_output,human_modified_output&order=approved_at.desc&limit=8");
    const pairs = (rows||[]).filter(r=>r.human_modified_output && String(r.human_modified_output).trim().length>50);
    if (pairs.length < 2) return res.status(400).json({ ok:false,
      error:"사람이 고쳐서 승인한 원고가 2건은 있어야 말투를 뽑을 수 있습니다 (지금 "+pairs.length+"건)" });

    const body = pairs.slice(0,5).map((r,i)=>
      "["+(i+1)+"] 주제: "+String(r.topic||"").slice(0,80)
      + "\n(AI 원고)\n" + String(r.ai_raw_output||"").slice(0,1200)
      + "\n(사람이 고친 최종본)\n" + String(r.human_modified_output).slice(0,1200)).join("\n\n---\n\n");

    const txt = await genText(
      "너는 브랜드 보이스를 정리하는 사람이다. 아래는 AI 원고와, 사람이 그것을 고친 최종본 쌍이다.\n"
      + "고친 방향에서 이 사람의 말투 규칙을 뽑아라. 원고 내용이 아니라 '말하는 방식'만 본다.\n"
      + "규칙:\n"
      + "- 근거 없는 추측 금지. 두 건 이상에서 반복된 것만 적어라.\n"
      + "- '자연스럽게' 같은 모호한 말 금지. 지켰는지 대조할 수 있게 적어라.\n"
      + "- 한국어, 아래 형식만. 각 항목 3줄 이내.\n\n"
      + "[말투]\n[자주 쓰는 표현]\n[쓰지 않는 표현]\n[손님을 부르는 방식]\n[글을 여는 방식]",
      body, 900, (DB.state && DB.state.workEngine === "gemini") ? "gemini" : undefined);

    const draft = String(txt||"").trim();
    if (!draft) return res.status(502).json({ ok:false, error:"초안을 만들지 못했습니다" });
    res.json({ ok:true, draft, basedOn: pairs.length });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// ===================== 단일 변수 실험 =====================
/* "배우면 무조건 좋아진다"는 가정을 깨기 위한 장치.
   한 번에 한 가지만 바꾸고, 바꾸기 전 평균과 대조해서, 나아졌을 때만 남긴다. */
const EXP_TABLE = "agent_experiments";

async function baselineScore(){
  const rows = await supaSelect(CG_TABLE,
    "approval_status=in.(approved,pending)&creativity_score=not.is.null"
    + "&select=creativity_score&order=created_at.desc&limit=20");
  const xs = (rows||[]).map(r=>+r.creativity_score).filter(n=>n>0);
  return xs.length ? { avg: xs.reduce((a,b)=>a+b,0)/xs.length, n: xs.length } : { avg:null, n:0 };
}

app.get("/api/experiments", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(EXP_TABLE, "select=*&order=created_at.desc&limit=20");
    const running = (rows||[]).find(r=>r.status==="running") || null;
    res.json({ ok:true, rows: rows||[], running, baseline: await baselineScore() });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/experiments", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const cur = await supaSelect(EXP_TABLE, "status=eq.running&select=experiment_id&limit=1");
    if (cur && cur[0]) return res.status(409).json({ ok:false,
      error:"이미 진행 중인 실험이 있습니다. 한 번에 하나만 — 두 개를 같이 바꾸면 무엇 때문인지 알 수 없습니다." });
    const b = req.body||{};
    const variable = String(b.variable||"").trim(), hypothesis = String(b.hypothesis||"").trim();
    if (!variable || !hypothesis)
      return res.status(400).json({ ok:false, error:"무엇을 바꿨는지와 무엇이 좋아질 것인지 둘 다 필요합니다" });
    const base = await baselineScore();
    await supaInsert(EXP_TABLE, {
      target: String(b.target||"전체").slice(0,80),
      variable: variable.slice(0,300), hypothesis: hypothesis.slice(0,500),
      baseline_score: base.avg, baseline_n: base.n
    });
    res.json({ ok:true, baseline: base });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/experiments/close", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.experiment_id||"");
    const adopt = req.body?.adopt === true;
    if (!id) return res.status(400).json({ ok:false, error:"experiment_id 가 필요합니다" });
    await supaPatch(EXP_TABLE, "experiment_id=eq."+encodeURIComponent(id), {
      status: adopt ? "adopted" : "discarded",
      closed_at: new Date().toISOString(),
      note: String(req.body?.note||"").slice(0,500)
    });
    res.json({ ok:true });

    // 버린 실험도 기록이다 — 무엇이 안 통했는지가 다음 판단의 재료가 된다
    const rows = await supaSelect(EXP_TABLE, "experiment_id=eq."+encodeURIComponent(id)+"&select=*");
    const r = rows && rows[0];
    if (r){
      const exp = r.exp_n ? (r.exp_score_sum / r.exp_n) : null;
      pushLearning("creation", "experiment",
        "단일 변수 실험 — " + String(r.variable||"").slice(0,150),
        (adopt ? "채택: " : "버림: ") + String(r.variable||"")
        + " (기준 " + (r.baseline_score!=null?Math.round(r.baseline_score):"?") + "점 → 실험 "
        + (exp!=null?Math.round(exp):"?") + "점, " + (r.exp_n||0) + "건)"
        + (req.body?.note ? " / " + String(req.body.note).slice(0,200) : "")).catch(()=>{});
    }
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* 실험이 도는 동안 만들어진 결과물의 점수를 모은다. 사람이 따로 기록할 필요가 없다. */
async function feedExperiment(score){
  try{
    if (!useSupabase) return;
    const n = Number(score);
    if (!Number.isFinite(n) || n <= 0) return;
    const rows = await supaSelect(EXP_TABLE, "status=eq.running&select=experiment_id,exp_score_sum,exp_n&limit=1");
    const r = rows && rows[0];
    if (!r) return;
    await supaPatch(EXP_TABLE, "experiment_id=eq."+r.experiment_id, {
      exp_score_sum: (+r.exp_score_sum||0) + n,
      exp_n: (+r.exp_n||0) + 1
    });
  }catch(e){}
}

// ===================== 외부 서비스 등록 =====================
// 키를 다루므로 잠금(REQUIRE_AUTH)이 켜져 있을 때만 쓰는 것을 전제로 한다.
// 키 값은 절대 되돌려주지 않는다 — 등록 여부와 끝 4자리만 보여준다.
const SVC_TABLE = "registered_services";
const maskKey = k => { const t=String(k||""); return t ? ("••••"+t.slice(-4)) : ""; };

app.get("/api/services", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(SVC_TABLE,
      "select=service_id,service_name,service_type,endpoint_url,api_key,is_active,created_at&order=created_at.desc&limit=50");
    res.json({ ok:true, locked: !!REQUIRE_AUTH, rows: (rows||[]).map(r=>({
      service_id:r.service_id, service_name:r.service_name, service_type:r.service_type,
      endpoint_url:r.endpoint_url||"", is_active:r.is_active!==false,
      key_tail: maskKey(r.api_key), created_at:r.created_at })) });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/services", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const key = String(b.api_key||"").trim();

    // 수정: 준 것만 덮는다. 이름을 안 보냈다고 이름을 지우면 안 된다.
    if (b.service_id){
      const patch = {};
      if (b.service_name!=null && String(b.service_name).trim() && String(b.service_name)!=="-")
        patch.service_name = String(b.service_name).trim().slice(0,80);
      if (b.service_type!=null && String(b.service_type).trim() && String(b.service_type)!=="-")
        patch.service_type = String(b.service_type).trim().slice(0,40);
      if (b.endpoint_url!=null) patch.endpoint_url = String(b.endpoint_url).slice(0,500);
      if (typeof b.is_active === "boolean") patch.is_active = b.is_active;
      if (key) patch.api_key = key.slice(0,2000);      // 비우면 기존 키를 그대로 둔다
      if (!Object.keys(patch).length) return res.json({ ok:true, updated:false });
      await supaPatch(SVC_TABLE, "service_id=eq."+encodeURIComponent(String(b.service_id)), patch);
      return res.json({ ok:true, updated:true });
    }

    // 새로 등록
    const name = String(b.service_name||"").trim();
    const type = String(b.service_type||"").trim();
    if (!name || !type) return res.status(400).json({ ok:false, error:"서비스 이름과 종류가 필요합니다" });
    if (!key) return res.status(400).json({ ok:false, error:"새 서비스는 키가 필요합니다" });
    await supaInsert(SVC_TABLE, {
      service_name: name.slice(0,80), service_type: type.slice(0,40),
      endpoint_url: String(b.endpoint_url||"").slice(0,500),
      is_active: b.is_active !== false, api_key: key.slice(0,2000)
    });
    res.json({ ok:true, created:true });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/services/delete", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.service_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"service_id 가 필요합니다" });
    const r = await fetch(SUPA_URL+"/rest/v1/"+SVC_TABLE+"?service_id=eq."+encodeURIComponent(id), {
      method:"DELETE", headers:{ apikey:SUPA_KEY, ...SUPA_AUTH } });
    res.json({ ok: r.ok });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// (잠금 상태 조회는 위쪽 /api/auth-check 가 이미 하고 있다 — 중복 등록하지 않는다)

// ===================== 설정(부분 저장) =====================
// /api/state 는 몸통을 통째로 갈아끼운다. 설정 화면 하나가 그걸 쓰면
// 다른 화면이 저장해 둔 값이 통째로 날아간다. 여기서는 준 것만 덮는다.
const SETTING_KEYS = [
  "oseraGate","oseraMin","viralGate","viralMin","designReviewLoops","lessonInject",
  "deliberate","semanticSearch","researchMode","workEngine","freeLLMFirst",
  "nvidiaModel","allowPaidFallback","collect","safety",
  "benchmarkPerDay","benchmarkLearnOn","knowledgeReviewOn",
  "askWaitHours","askAutoResume","claudeFallbackGemini",
  "crossVendorJudge","autoPassOn","freeBenchOn","freeModels"
];
const SETTING_DEFAULTS = {
  oseraGate:true, oseraMin:80, viralGate:false, viralMin:70,
  designReviewLoops:1, lessonInject:14, deliberate:false, semanticSearch:true,
  researchMode:"free", workEngine:"claude", freeLLMFirst:false,
  nvidiaModel:"", allowPaidFallback:false,
  collect:{ everyMin:0, prompt:"" }, safety:{ audit:false, dailyLimit:0 },
  benchmarkPerDay:1, benchmarkLearnOn:true, knowledgeReviewOn:true,
  askWaitHours:6, askAutoResume:true, claudeFallbackGemini:true,
  crossVendorJudge:true, autoPassOn:true, freeBenchOn:true, freeModels:{}
};
const isPlain = o => !!o && typeof o === "object" && !Array.isArray(o);

app.get("/api/settings", (req,res)=>{
  const st = DB.state || {};
  const out = {};
  SETTING_KEYS.forEach(k=>{
    const d = SETTING_DEFAULTS[k];
    out[k] = (st[k] === undefined) ? d
           : (isPlain(d) && isPlain(st[k])) ? Object.assign({}, d, st[k])
           : st[k];
  });
  res.json({ ok:true, settings: out, defaults: SETTING_DEFAULTS,
    env: {
      nvidia: !!process.env.NVIDIA_API_KEY,
      groq: !!process.env.GROQ_API_KEY,
      cerebras: !!process.env.CEREBRAS_API_KEY,
      openrouter: !!process.env.OPENROUTER_API_KEY,
      openai: !!process.env.OPENAI_API_KEY,
      geminiPaid: !!process.env.GEMINI_API_KEY_PAID,
      freeBenchOrder: (DB.state && DB.state.freeBenchOrder) || null,
      version: SERVER_VERSION
    } });
});

app.post("/api/settings", (req,res)=>{
  const b = req.body || {};
  DB.state = DB.state || {};
  const changed = [];
  SETTING_KEYS.forEach(k=>{
    if (b[k] === undefined) return;
    if (isPlain(b[k])){                                    // 객체는 안쪽만 덮는다
      DB.state[k] = Object.assign({}, isPlain(DB.state[k]) ? DB.state[k] : {}, b[k]);
    } else {
      DB.state[k] = b[k];
    }
    changed.push(k);
  });
  if (!changed.length) return res.json({ ok:true, changed:[] });
  try{ saveDB(); }catch(e){}
  res.json({ ok:true, changed });
});

// ===================== 대결 평가 =====================
// 우리 결과물과 전문가 결과물을 '어느 쪽인지 모르는 채로' 비교한다.
// 점수가 아니라 승률로 본다. 점수는 우리끼리 후하게 줄 수 있지만 승률은 못 속인다.
const DUELS_TABLE = "duels";

function duelStats(rows){
  const n = rows.length;
  if (!n) return { n:0 };
  const wins    = rows.filter(r=>r.winner==="ours").length;
  const payOurs = rows.filter(r=>r.would_pay_ours).length;
  const payRef  = rows.filter(r=>r.would_pay_ref).length;
  const recent  = rows.slice(-10);
  const rWins   = recent.filter(r=>r.winner==="ours").length;
  // 검수자가 높게 준 쪽을 사람도 골랐는지 (우리끼리 대결에서만 기록된다)
  const agreed  = rows.filter(r=>r.ai_agreed===true).length;
  const judged  = rows.filter(r=>r.ai_agreed===true||r.ai_agreed===false).length;
  return {
    n, wins, winRate: wins/n,
    payRateOurs: payOurs/n, payRateRef: payRef/n,
    recentN: recent.length, recentWinRate: rWins/recent.length,
    criticN: judged, criticAgreeRate: judged ? agreed/judged : null
  };
}

// 판정 대기 + 성적표를 한 번에 — 화면 하나에 요청 하나
app.get("/api/duels", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const pending = await supaSelect(DUELS_TABLE,
      "winner=is.null&order=created_at.desc&limit=20&select=*");
    const decided = await supaSelect(DUELS_TABLE,
      "winner=not.is.null&order=decided_at.asc&limit=200"
      + "&select=winner,would_pay_ours,would_pay_ref,ai_agreed,decided_at,topic,note");
    res.json({ ok:true, pending: pending||[], stats: duelStats(decided||[]),
               lost: (decided||[]).filter(r=>r.winner==="ref"&&r.note).slice(-5).reverse() });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 새 대결 — 전문가 결과물은 비교 전용. 생성 프롬프트에는 절대 들어가지 않는다.
app.post("/api/duel", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const ours = String(b.ours_text||"").trim(), ref = String(b.ref_text||"").trim();
    if (!ours || !ref) return res.status(400).json({ ok:false, error:"양쪽 결과물이 모두 필요합니다" });
    const row = await supaInsertReturn(DUELS_TABLE, {
      topic: String(b.topic||"").slice(0,300),
      ours_text: ours, ref_text: ref,
      ref_source: String(b.ref_source||"").slice(0,500),
      deliverable: String(b.deliverable||"").slice(0,100),
      price_standard: (b.price_standard!=null && b.price_standard!=="") ? Number(b.price_standard) : null,
      ours_is_a: Math.random() < 0.5           // 좌우를 섞는다 — 어느 쪽이 우리 것인지 모르게
    });
    res.json({ ok:true, duel_id: row && row.duel_id });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 우리끼리 대결 — 검수자가 높게 준 쪽을 사람도 고르는지 본다. 어긋나면 검수 기준이 틀린 것.
app.get("/api/duel/candidates", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(CG_TABLE,
      "approval_status=in.(approved,pending)&order=created_at.desc&limit=20"
      + "&select=generation_id,topic,ai_raw_output,human_modified_output,creativity_score,created_at");
    res.json({ ok:true, rows: rows||[] });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/duel/internal", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const ids = [String(req.body?.a||""), String(req.body?.b||"")];
    if (!ids[0] || !ids[1] || ids[0]===ids[1])
      return res.status(400).json({ ok:false, error:"서로 다른 결과물 두 개를 골라 주세요" });
    const rows = await supaSelect(CG_TABLE,
      "generation_id=in.("+ids.join(",")+")"
      + "&select=generation_id,topic,ai_raw_output,human_modified_output,creativity_score");
    if (!rows || rows.length < 2) return res.status(404).json({ ok:false, error:"결과물을 찾지 못했습니다" });
    const textOf = r => String(r.human_modified_output || r.ai_raw_output || "").trim();
    const sc = r => Number(r.creativity_score||0);
    const [hi, lo] = sc(rows[0]) >= sc(rows[1]) ? [rows[0], rows[1]] : [rows[1], rows[0]];
    if (!textOf(hi) || !textOf(lo))
      return res.status(400).json({ ok:false, error:"내용이 빈 결과물은 붙일 수 없습니다" });
    const row = await supaInsertReturn(DUELS_TABLE, {
      kind: "internal",
      topic: String(hi.topic||"")+" ↔ "+String(lo.topic||""),
      ours_text: textOf(hi), ref_text: textOf(lo),        // ours = 검수자가 높게 준 쪽
      ours_ai_score: sc(hi), ref_ai_score: sc(lo),
      generation_id: hi.generation_id,
      deliverable: "검수자 검증",
      ours_is_a: Math.random() < 0.5
    });
    res.json({ ok:true, duel_id: row && row.duel_id });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 판정. 진 판의 이유는 그냥 두지 않고 학습 검토로 올린다 — 져도 남는 게 있어야 한다.
app.post("/api/duel/decide", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const id = String(b.duel_id||"");
    const winner = (b.winner==="ours") ? "ours" : "ref";
    if (!id) return res.status(400).json({ ok:false, error:"duel_id 가 필요합니다" });

    const cur = (await supaSelect(DUELS_TABLE,
      "duel_id=eq."+encodeURIComponent(id)+"&select=kind,topic,winner"))[0];
    if (!cur) return res.status(404).json({ ok:false, error:"대결을 찾을 수 없습니다" });
    if (cur.winner) return res.status(409).json({ ok:false, error:"이미 판정된 대결입니다" });

    const note = String(b.note||"").trim();
    const patch = {
      winner,
      would_pay_ours: !!b.would_pay_ours,
      would_pay_ref: !!b.would_pay_ref,
      note: note.slice(0,1000),
      decided_at: new Date().toISOString()
    };
    // 우리끼리 대결이면 'ours'는 검수자가 높게 준 쪽 — 사람이 그쪽을 골랐는지가 곧 검수 정확도
    if (cur.kind === "internal") patch.ai_agreed = (winner === "ours");
    await supaPatch(DUELS_TABLE, "duel_id=eq."+encodeURIComponent(id), patch);

    // 졌고 이유를 적었으면 배울 거리로 올린다 (사람이 설정 화면에서 승인해야 지식이 된다)
    if (winner === "ref" && note){
      await supaInsert(LR_TABLE, {
        dept: "creation",
        dept_name: (AGENTS.creation ? (AGENTS.creation.no+" "+AGENTS.creation.kr) : "제작"),
        source: "duel",
        trigger: "대결에서 짐 — "+String(cur.topic||"").slice(0,200),
        ai_learned: note.slice(0,2000)
      }).catch(()=>{});
    }
    res.json({ ok:true });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 중단된 일 다시 — 새 건을 만들지 않고 같은 자리에서 처음부터 다시 돌린다.
// 사람이 답해둔 것(human_answers)과 참고 자료(ref_urls)는 그대로 들고 간다.
app.post("/api/pipeline/retry", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.generation_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"generation_id 가 필요합니다" });

    const rows = await supaSelect(CG_TABLE,
      "generation_id=eq."+encodeURIComponent(id)
      + "&select=topic,target_channel,human_answers,ref_urls,approval_status,spec,ref_summary,ai_raw_output,photo_notes");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"해당 작업을 찾을 수 없습니다" });
    if (row.approval_status === "processing")
      return res.status(409).json({ ok:false, error:"이미 진행 중입니다" });
    PIPE_CANCELLED.delete(id);   // v305: 중단됐던 건을 사람이 되살렸다

    await supaPatch(CG_TABLE, "generation_id=eq."+id, {
      approval_status: "processing",
      stage: "queued",
      blocked_reason: null,
      revision_count: 0,
      retry_count: 0,                     // 사람이 다시 시켰으니 자동 재개 몫을 되돌려 준다
      ai_raw_output: "⏳ 다시 시작합니다...",
      heartbeat_at: new Date().toISOString()
    });
    res.json({ ok:true, generation_id:id });

    pipeRun(id, {
      topic: row.topic || "",
      channels: String(row.target_channel||"").split(",").map(x=>x.trim()).filter(Boolean),
      source: "retry",
      answers: Array.isArray(row.human_answers) ? row.human_answers : [],
      refUrls: Array.isArray(row.ref_urls) ? row.ref_urls : [],
      spec: row.spec || null,
      refSummary: row.ref_summary || "",
      draft: row.ai_raw_output || "",
      photoNotes: Array.isArray(row.photo_notes) ? row.photo_notes : null
    }).catch(e=>console.error("pipeRun(재시도) 예외:", String(e&&e.message||e)));

  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ══ 조각만 다시 시키기 (v315) ══
   사장님은 손으로 뜯어고치지 않는다. 살펴보고 마음에 안 드는 조각만 다시 시킨다.
   그래서 그 조각과 지시만 담당 부서에 넘겨 다시 쓰게 하고, 자리에 되박는다.
   — 문서 전체를 다시 돌리면 멀쩡한 조각까지 바뀌고 토큰도 몇 배로 든다. */
app.post("/api/content/redo-part", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const id   = String(b.generation_id||"");
    const part = String(b.part||"");
    const note = String(b.note||"").trim();
    const lang = String(b.lang||"");
    const by   = String(b.by||"claude");        // claude | gemini
    if (!id || !part) return res.status(400).json({ ok:false, error:"어느 조각인지 알려 주세요" });
    if (!note) return res.status(400).json({ ok:false, error:"무엇이 마음에 안 드는지 적어 주세요" });

    const rows = await supaSelect(CG_TABLE, "generation_id=eq."+encodeURIComponent(id)
      + "&select=topic,assigned_dept,ai_raw_output,human_modified_output,spec");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"찾을 수 없습니다" });

    const dept = row.assigned_dept || "creation";
    const who  = (typeof MEMBERS!=="undefined" && MEMBERS[dept]) || dept;
    const isCode = !!lang && lang !== "본문";

    /* v317: 사장님이 밑줄 친 데만 고칠 때가 있다.
       그럴 땐 앞뒤를 문맥으로 보여 주되, 고친 그 부분만 돌려받는다.
       조각 전체를 다시 쓰게 하면 멀쩡한 데까지 바뀐다. */
    const ctxAll = String(b.context||"");
    const partial = !!ctxAll && ctxAll !== part;

    const sys = "너는 " + who + "다. " + ((AGENTS[dept]&&AGENTS[dept].role) || "")
      + (partial
          ? "\n지금은 이미 낸 결과물에서 사장님이 '집어낸 부분'만 고쳐 쓰는 일이다."
            + "\n반드시 집어낸 부분을 대신할 것만 출력한다. 앞뒤 문맥은 참고만 하고 다시 쓰지 마라."
            + "\n길이와 모양을 원래와 비슷하게 맞춰라 — 그 자리에 그대로 끼워 넣을 것이다."
          : "\n지금은 이미 낸 결과물 중 '한 조각'만 다시 쓰는 일이다.")
      + "\n규칙: 지적된 것만 고친다. 지적과 무관한 부분은 글자 하나 바꾸지 마라."
      + (isCode ? "\n이것은 " + lang + " 코드다. 코드만 출력한다. 설명·머리말·```울타리를 붙이지 마라."
                : "\n이것은 본문이다. 본문만 출력한다. 머리말이나 사족을 붙이지 마라.");
    const usr = "주제: " + String(row.topic||"") + "\n\n"
      + (partial ? "[ 앞뒤 문맥 (고치지 마라) ]\n" + ctxAll.slice(0,4000) + "\n\n"
                   + "[ 집어낸 부분 — 이것만 고쳐라 ]\n" + part + "\n\n"
                 : "[ 지금 조각 ]\n" + part + "\n\n")
      + "[ 사장님 지적 ]\n" + note + "\n\n"
      + (partial ? "집어낸 부분을 대신할 것만 내라. 다른 말은 붙이지 않는다."
                 : "위 지적을 반영해 이 조각을 다시 써라. 다른 말 없이 결과만 낸다.");

    let out = "", via = by;
    try {
      out = (by === "gemini") ? await geminiText(sys + "\n\n" + usr, 3000)
                              : await anthropic(sys, usr, 3000);
    } catch(e){
      // 한쪽이 막히면 다른 쪽으로 넘긴다 — 되돌아오는 손이 비면 안 된다
      try { out = (by === "gemini") ? await anthropic(sys, usr, 3000)
                                    : await geminiText(sys + "\n\n" + usr, 3000);
            via = (by === "gemini") ? "claude" : "gemini"; }
      catch(e2){ return res.status(502).json({ ok:false, error:"다시 쓰지 못했습니다: " + String(e2&&e2.message||e2).slice(0,120) }); }
    }
    out = String(out||"").trim().replace(/^```[A-Za-z0-9+#-]*\s*\n?/,"").replace(/\n?```\s*$/,"").trim();
    if (!out) return res.status(502).json({ ok:false, error:"빈 결과가 돌아왔습니다" });

    // 문서에서 그 조각만 갈아 끼운다
    // 부분만 고른 경우엔 어느 자리인지 화면이 안다. 서버가 짐작해 바꾸면 엉뚱한 데가 바뀐다.
    let spliced = false;
    if (!partial){
      const full = String(row.human_modified_output || row.ai_raw_output || "");
      if (full.indexOf(part) >= 0){
        await supaPatch(CG_TABLE, "generation_id=eq."+id, { human_modified_output: full.replace(part, out) });
        spliced = true;
      }
    }
    res.json({ ok:true, text: out, via, spliced, partial, dept, who });

    logReport({ kind:"job", ref_id:id, dept:dept,
      title:"조각 다시 — " + String(row.topic||"").slice(0,45), status:"ok",
      summary:who + "이(가) " + (isCode?lang+" 코드":"본문") + " 한 조각을 다시 썼습니다 ("+via+")",
      detail:{ 지적:note.slice(0,300), 되박음:spliced } }).catch(()=>{});
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* v313: 결과물 일부만 고쳐 저장한다.
   결재(승인)와는 다르다 — 코드 한 덩이를 손보고 저장만 하고 싶을 때 쓴다.
   승인 상태는 건드리지 않는다. */
app.post("/api/content/patch", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id  = String(req.body?.generation_id||"");
    const txt = String(req.body?.text||"");
    if (!id)  return res.status(400).json({ ok:false, error:"generation_id 가 필요합니다" });
    if (!txt) return res.status(400).json({ ok:false, error:"내용이 비어 있습니다" });
    const rows = await supaSelect(CG_TABLE, "generation_id=eq."+encodeURIComponent(id)+"&select=ai_raw_output,topic");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"찾을 수 없습니다" });

    const patch = { human_modified_output: txt };
    // 사람이 얼마나 고쳤는지 — 학습의 핵심 신호라 여기서도 잰다
    if (row.ai_raw_output){
      const a = String(row.ai_raw_output), b = txt;
      let same = 0; const len = Math.min(a.length, b.length);
      for (let i=0;i<len;i++) if (a[i]===b[i]) same++;
      patch.edit_distance = Math.round((1 - same/Math.max(a.length,b.length,1))*10000)/10000;
    }
    await supaPatch(CG_TABLE, "generation_id=eq."+id, patch);
    res.json({ ok:true, edit_distance: patch.edit_distance ?? null });

    logReport({ kind:"job", ref_id:id, dept:"ops",
      title:"손질 — " + String(row.topic||"").slice(0,50), status:"ok",
      summary:"사장님이 결과물 일부를 고쳤습니다"
        + (patch.edit_distance!=null ? " (수정률 "+Math.round(patch.edit_distance*100)+"%)" : ""),
      detail:{ 글자수: txt.length } }).catch(()=>{});
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ══ 살림 점검 (v328) ══
   프롬프트 캐시를 안 쓰고 있다는 걸 우리가 아니라 본사 메일이 먼저 알려줬다.
   그건 우리 잘못이다 — 안에서 먼저 알아챘어야 한다.
   그래서 낭비를 스스로 찾아 보고하는 몫을 만든다. 강민서가 맡는다. */
function costAudit(){
  const found = [];
  const c = DB.cache || { read:0, write:0, miss:0 };
  const cTotal = c.read + c.write + c.miss;

  // ① 캐시가 놀고 있나
  if (cTotal > 50000){
    const hit = c.read / cTotal;
    if (hit < 0.10) found.push({
      급: "높음", 무엇: "같은 지시문을 매번 새로 읽히고 있습니다",
      숫자: "캐시 적중 " + Math.round(hit*100) + "%",
      할일: "지시문이 호출마다 달라지고 있는지 봐야 합니다 (날짜·시각이 섞이면 캐시가 깨집니다)"
    });
  }

  // ② 만든 것에 비해 읽힌 것이 지나치게 많나
  const u = DB.usage || { in:0, out:0, calls:0 };
  if (u.calls > 30 && u.out > 0){
    const ratio = u.in / u.out;
    if (ratio > 25) found.push({
      급: "보통", 무엇: "읽히는 양이 만드는 양보다 " + Math.round(ratio) + "배입니다",
      숫자: "읽기 " + Math.round(u.in/1000) + "k / 쓰기 " + Math.round(u.out/1000) + "k",
      할일: "참고자료를 너무 많이 붙이고 있는지 봐야 합니다"
    });
  }

  // ③ 헛도는 루틴 — 결과 없이 물어보기만 하는 것
  const asks = (DB.reports||[]).filter(r=>r && r.kind==="ask").length;

  // ④ 클로드가 죽어 제미나이로 넘어간 횟수
  if ((DB.fallbackCount||0) >= 5) found.push({
    급: "보통", 무엇: "클로드가 " + DB.fallbackCount + "번 응답하지 않아 제미나이로 넘겼습니다",
    숫자: String(DB.fallbackCount) + "회",
    할일: "한도에 자주 걸린다면 무료 엔진 키를 늘리는 편이 낫습니다"
  });

  // ⑤ 저장소가 얼마나 불었나 — 한 덩어리로 저장하므로 커지면 통째로 실패한다
  try{
    const size = Buffer.byteLength(JSON.stringify(DB));
    const mb = size / 1048576;
    // 어느 칸이 살을 찌우고 있는지도 함께 짚는다 — "크다"만 알면 손을 못 댄다
    const big = Object.keys(DB)
      .map(k=>({ k, n: Array.isArray(DB[k]) ? DB[k].length : 0,
                 b: Buffer.byteLength(JSON.stringify(DB[k]||null)) }))
      .filter(x=>x.b > 200000)
      .sort((a,b)=>b.b-a.b).slice(0,3)
      .map(x=>x.k + " " + Math.round(x.b/1024) + "KB" + (x.n?("("+x.n+"건)"):""));
    if (mb > 6) found.push({
      급:"높음", 무엇:"저장소가 " + mb.toFixed(1) + "MB 로 불었습니다",
      숫자: big.join(" · ") || (mb.toFixed(1)+"MB"),
      할일:"한 덩어리로 저장하므로 더 커지면 저장 자체가 실패합니다. 오래된 기록을 덜어내야 합니다"
    });
    else if (mb > 3) found.push({
      급:"보통", 무엇:"저장소가 " + mb.toFixed(1) + "MB 입니다",
      숫자: big.join(" · ") || (mb.toFixed(1)+"MB"),
      할일:"아직 여유는 있지만 무엇이 쌓이는지 봐 두는 게 좋습니다"
    });
  }catch(e){}

  // ⑥ 저장이 조용히 실패하고 있나 — 가장 무서운 것은 실패한 줄도 모르는 것이다
  try{
    if (_saveFailStreak > 0) found.push({
      급:"높음", 무엇:"저장이 " + _saveFailStreak + "번 내리 실패했습니다",
      숫자:String(_lastSaveErr||"").slice(0,60),
      할일:"고친 것이 사라질 수 있습니다. 저장소 용량과 키를 확인해 주세요"
    });
  }catch(e){}

  // ⑦ 무료 엔진을 쓸 수 있는데 안 쓰고 있나
  try{
    if (typeof FREE_PROVIDERS !== "undefined"){
      const alive = (FREE_PROVIDERS||[]).filter(p=>p && p.key).length;
      if (alive === 0) found.push({
        급: "낮음", 무엇: "무료 엔진이 하나도 없습니다",
        숫자: "0곳",
        할일: "Groq·Cerebras·OpenRouter 키를 넣으면 가벼운 일은 공짜로 돌릴 수 있습니다"
      });
    }
  }catch(e){}

  return { ok:true, 찾음: found.length, 항목: found,
           캐시: { 적중: cTotal ? Math.round(c.read/cTotal*100)+"%" : "0%", 읽음:c.read, 만듦:c.write },
           호출: u.calls || 0 };
}

async function runCostAudit(force){
  const a = costAudit();
  const 급함 = a.항목.filter(x=>x.급==="높음");
  await logReport({
    kind:"audit", dept:"analytics", title:"살림 점검",
    status: 급함.length ? "failed" : "ok",
    summary: a.찾음 ? (a.찾음 + "가지 낭비를 찾았습니다 — " + a.항목[0].무엇)
                    : ("낭비 없음 · 캐시 적중 " + a.캐시.적중),
    detail: a
  });
  if (급함.length){
    await kakaoNotify("💸 강민서 · 살림 점검 · 낭비 발견\n\n"
      + 급함.map(x=>"· " + x.무엇 + "\n  (" + x.숫자 + ")\n  → " + x.할일).join("\n\n"),
      process.env.APP_URL || "").catch(()=>{});
  }
  return a;
}
app.get("/api/cost/audit", (req,res)=>{ res.json(costAudit()); });
app.post("/api/cost/audit", async (req,res)=>{
  try{ res.json(await runCostAudit(true)); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* 캐시가 얼마나 먹히고 있나 */
app.get("/api/cache", (req,res)=>{
  const c = DB.cache || { read:0, write:0, miss:0 };
  const total = c.read + c.write + c.miss;
  // 캐시로 읽으면 값이 1/10, 캐시를 새로 만들 때만 1.25배
  const saved = Math.round(c.read * 0.9 - c.write * 0.25);
  res.json({ ok:true,
    캐시로_읽음: c.read, 캐시_만듦: c.write, 그냥_읽음: c.miss,
    적중률: total ? Math.round(c.read / total * 100) + "%" : "0%",
    아낀_토큰: saved,
    설명: saved > 0 ? "캐시가 이득을 내고 있습니다" : "아직 이득 구간이 아닙니다 — 같은 지시문이 반복돼야 효과가 납니다"
  });
});

/* ── v308: 권한·질문·스케줄 점검 ── */
app.get("/api/roles", (req,res)=>{
  const rows = Object.keys(CAN).map(d=>({
    부서: d,
    이름: (typeof MEMBERS!=="undefined" && MEMBERS[d]) || d,
    맡은일:     dutiesOf(d).map(x=>x.무엇),          // 반드시 해야 하는 것
    할수있는것: Object.keys(CAN[d]).filter(k=>CAN[d][k]===true),
    막힌것:     Object.keys(CAN[d]).filter(k=>CAN[d][k]===false)
  }));
  res.json({ ok:true, roles: rows });
});
app.get("/api/duty", async (req,res)=>{
  try{ res.json(await dutyCoverage()); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/duty/check", async (req,res)=>{
  try{ res.json(await runDutyCheck(true)); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/ask", async (req,res)=>{
  try{
    const b = req.body||{};
    const dept = String(b.dept||"");
    if (!CAN[dept]) return res.status(400).json({ ok:false, error:"없는 부서입니다" });
    if (!b.question) return res.status(400).json({ ok:false, error:"question 이 필요합니다" });
    res.json(await agentAsk(dept, String(b.question), {
      title: b.title, channel: b.channel, choices: b.choices, why: b.why, routine_id: b.routine_id
    }));
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/schedule/review", async (req,res)=>{
  try{ res.json(await opsReviewSchedule(true)); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ── v307: 보고 ── */
app.get("/api/reports", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const day = String(req.query?.day||"") || kstParts().day;
    const rows = await supaSelect(REPORT_TABLE,
      "day_kst=eq."+encodeURIComponent(day)+"&select=*&order=created_at.desc&limit=100");
    const list = rows||[];
    res.json({ ok:true, day, reports:list, count:{
      전체:list.length,
      한일:list.filter(r=>r.kind==="routine"&&r.status==="ok").length,
      처리:list.filter(r=>r.status==="fixed").length,
      남음:list.filter(r=>r.status==="failed").length
    }});
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/reports/digest", async (req,res)=>{
  try{ res.json(await runDailyDigest(true)); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ── v306: 채널 자산(카페 게시판·홈페이지 구성) ── */
const PLAN_TABLE = "channel_plans";
app.get("/api/plans", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const ch = String(req.query?.channel||"");
    const q = (ch ? "channel=eq."+encodeURIComponent(ch)+"&" : "")
            + "select=*&order=created_at.desc&limit=30";
    res.json({ ok:true, plans: (await supaSelect(PLAN_TABLE, q))||[] });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/plans/save", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const channel = String(b.channel||"").slice(0,40);
    if (!channel) return res.status(400).json({ ok:false, error:"channel 이 필요합니다" });
    const structure = Array.isArray(b.structure) ? b.structure.slice(0,40) : [];
    if (!structure.length) return res.status(400).json({ ok:false, error:"구성이 비어 있습니다" });
    // 같은 채널의 이전 판을 세어 판 번호를 올린다 — 덮어쓰지 않고 쌓는다
    const prev = await supaSelect(PLAN_TABLE, "channel=eq."+encodeURIComponent(channel)+"&select=version&order=version.desc&limit=1");
    const version = ((prev && prev[0] && Number(prev[0].version)) || 0) + 1;
    const planId = "plan_" + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
    await supaInsert(PLAN_TABLE, {
      plan_id: planId, channel, title: String(b.title||channel).slice(0,120),
      structure, notes: String(b.notes||"").slice(0,2000),
      version, status: b.approve ? "approved" : "draft",
      dept: String(b.dept||"").slice(0,30),
      generation_id: b.generation_id || null,
      approved_at: b.approve ? new Date().toISOString() : null
    });
    res.json({ ok:true, plan_id: planId, version });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/plans/approve", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.plan_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"plan_id 가 필요합니다" });
    const rows = await supaSelect(PLAN_TABLE, "plan_id=eq."+encodeURIComponent(id)+"&select=channel");
    if (!rows || !rows[0]) return res.status(404).json({ ok:false, error:"없는 구성안입니다" });
    // 한 채널에 승인된 구성은 하나만 — 이전 것은 물러난다
    await supaPatch(PLAN_TABLE, "channel=eq."+encodeURIComponent(rows[0].channel)+"&status=eq.approved", { status:"retired" }).catch(()=>{});
    await supaPatch(PLAN_TABLE, "plan_id=eq."+encodeURIComponent(id), { status:"approved", approved_at:new Date().toISOString() });
    res.json({ ok:true, plan_id:id });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ── v307: 카페 관찰 ── */
const OBS_TABLE = "cafe_observations";
app.post("/api/cafe/observe", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const boards = Array.isArray(b.boards) ? b.boards.slice(0,20) : [];
    if (!boards.length) return res.status(400).json({ ok:false, error:"boards 가 비어 있습니다" });
    const day = kstParts().day, ch = String(b.channel||"naver_cafe").slice(0,40);
    for (const x of boards){
      await supaInsert(OBS_TABLE, {
        obs_id: "obs_" + Date.now().toString(36) + Math.random().toString(36).slice(2,7),
        channel: ch, board: String(x.board||"").slice(0,60),
        posts: Number(x.posts)||0, comments: Number(x.comments)||0,
        views: Number(x.views)||0, members: Number(b.members)||0,
        inflow: x.inflow || b.inflow || {}, note: String(x.note||"").slice(0,400),
        day_kst: day, created_at: new Date().toISOString()
      });
    }
    await logReport({ kind:"audit", dept:"analytics", title:"카페 관찰 기록", status:"ok",
      summary: boards.length + "개 게시판을 살펴봤습니다",
      detail:{ 채널:ch, 게시판:boards.map(x=>x.board) } });
    res.json({ ok:true, saved: boards.length, day });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* 쌓인 관찰을 흐름으로 돌려준다.
   한 번 찍은 숫자로는 아무것도 못 판단한다. 죽은 게시판은 흐름에서만 보인다. */
app.get("/api/cafe/trend", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const ch = String(req.query?.channel||"naver_cafe");
    const rows = (await supaSelect(OBS_TABLE,
      "channel=eq."+encodeURIComponent(ch)+"&select=*&order=created_at.desc&limit=200")) || [];
    const byBoard = {};
    for (const r of rows){
      const b = r.board || "(이름없음)";
      (byBoard[b] = byBoard[b] || []).push(r);
    }
    const boards = Object.keys(byBoard).map(b=>{
      const list = byBoard[b];                       // 최신순
      const recent = list.slice(0, 4), older = list.slice(4, 8);
      const sum = (a,k)=>a.reduce((x,r)=>x+(Number(r[k])||0),0);
      const pr = sum(recent,"posts"), po = sum(older,"posts");
      const vr = sum(recent,"views"), vo = sum(older,"views");
      let verdict = "지켜보는 중";
      if (pr === 0) verdict = "죽었음 — 합치거나 빼는 것을 검토";
      else if (po > 0 && pr < po * 0.5) verdict = "식는 중";
      else if (po > 0 && pr > po * 1.5) verdict = "달아오름 — 쪼개는 것을 검토";
      else if (list.length < 3) verdict = "기록이 모자람 — 판단하기 이름";
      // 유입경로 합산
      const inflow = {};
      for (const r of recent){ const f=r.inflow||{}; for (const k in f) inflow[k]=(inflow[k]||0)+(Number(f[k])||0); }
      const top = Object.keys(inflow).sort((a,b2)=>inflow[b2]-inflow[a]).slice(0,3)
                    .map(k=>k+" "+inflow[k]);
      return { 게시판:b, 관찰수:list.length, 최근글:pr, 이전글:po,
               최근조회:vr, 이전조회:vo, 주요유입:top, 판정:verdict };
    }).sort((a,b)=>b.최근글-a.최근글);
    res.json({ ok:true, channel:ch, 관찰기록:rows.length, boards });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ── v306: 루틴 ── */
app.get("/api/routines", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const rows = await supaSelect(ROUTINE_TABLE, "select=*&order=at_hour.asc&limit=50");
    res.json({ ok:true, now:kstParts(), routines: rows||[] });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/routines/toggle", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.routine_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"routine_id 가 필요합니다" });
    const rows = await supaSelect(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(id)+"&select=enabled");
    if (!rows || !rows[0]) return res.status(404).json({ ok:false, error:"없는 루틴입니다" });
    const next = !rows[0].enabled;
    await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(id), { enabled: next });
    res.json({ ok:true, enabled: next });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/routines/save", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const b = req.body||{};
    const id = String(b.routine_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"routine_id 가 필요합니다" });
    const patch = {};
    if (b.name   != null) patch.name    = String(b.name).slice(0,80);
    if (b.dept   != null) patch.dept    = String(b.dept).slice(0,30);
    if (b.brief  != null) patch.brief   = String(b.brief).slice(0,2000);
    if (b.channel!= null) patch.channel = String(b.channel).slice(0,40);
    if (b.freq   != null) patch.freq    = ["daily","weekly","monthly"].indexOf(b.freq)>=0 ? b.freq : "daily";
    if (b.at_hour!= null){
      // 새벽에 걸면 렌더가 자느라 소리 없이 건너뛴다. 아예 못 넣게 막는다.
      const h = Math.round(Number(b.at_hour));
      if (!(h >= ROUTINE_MIN_HOUR && h <= ROUTINE_MAX_HOUR))
        return res.status(400).json({ ok:false, error:"시각은 "+ROUTINE_MIN_HOUR+"시~"+ROUTINE_MAX_HOUR+"시 사이여야 해요 (새벽엔 서버가 잠듭니다)" });
      patch.at_hour = h;
    }
    if (Array.isArray(b.days)) patch.days = b.days.map(Number).filter(n=>!isNaN(n));
    // v308: 총괄이 부른 경우 시각 말고는 못 바꾼다
    if (String(req.body?.by||"") === "ops"){
      const only = Object.keys(patch).every(k => k === "at_hour");
      if (!only) return res.status(403).json({ ok:false, error:denyNote("ops","schedule.create") + " (시각만 옮길 수 있어요)" });
      if (!can("ops","schedule.shift")) return res.status(403).json({ ok:false, error:denyNote("ops","schedule.shift") });
    }
    if (!Object.keys(patch).length) return res.status(400).json({ ok:false, error:"바꿀 내용이 없습니다" });
    await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(id), patch);
    res.json({ ok:true, routine_id:id, patch });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
/* 기다리지 않고 지금 한 번 돌린다 — 만들어 놓고 확인할 때 쓴다 */
app.post("/api/routines/run", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.routine_id||"");
    const rows = await supaSelect(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(id)+"&select=*");
    const rt = rows && rows[0];
    if (!rt) return res.status(404).json({ ok:false, error:"없는 루틴입니다" });
    const now = kstParts();
    const genId = crypto.randomUUID();
    const topic = rt.name + " · " + now.day;
    await cgInsert({
      generation_id: genId, topic: topic, target_channel: rt.channel||"",
      approval_status:"processing", stage:"queued",
      created_at:new Date().toISOString(), heartbeat_at:new Date().toISOString(),
      routine_id: rt.routine_id, assigned_dept: rt.dept
    });
    pipeRun(genId, { topic, channels: rt.channel?[rt.channel]:[], source: rt.brief||"",
                     answers:[], refUrls:[], dept: rt.dept })
      .catch(e=>console.error("루틴 수동실행 예외:", String(e&&e.message||e)));
    await supaPatch(ROUTINE_TABLE, "routine_id=eq."+encodeURIComponent(id), {
      last_run_day: now.day, last_run_at: new Date().toISOString(), last_gen_id: genId
    });
    res.json({ ok:true, generation_id: genId, topic });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

/* ── v305: 중단·삭제 ──
   멈추라면 멈추고, 지우라면 지운다. 지금까지는 '다시'만 있어서
   실패한 건이 화면에 영원히 남았다. */
async function supaDeleteRow(table, query){
  const r = await fetch(SUPA_URL+"/rest/v1/"+table+"?"+query, {
    method:"DELETE",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH, Prefer:"return=minimal" }
  });
  if (!r.ok) throw new Error("삭제 실패 HTTP "+r.status);
  return true;
}
app.post("/api/pipeline/cancel", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.generation_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"generation_id 가 필요합니다" });
    const rows = await supaSelect(CG_TABLE, "generation_id=eq."+encodeURIComponent(id)+"&select=approval_status");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"해당 작업을 찾을 수 없습니다" });
    if (row.approval_status !== "processing" && row.approval_status !== "needs_input")
      return res.status(409).json({ ok:false, error:"진행 중이거나 확인 대기인 작업만 중단할 수 있어요" });
    PIPE_CANCELLED.add(id);
    setTimeout(()=>{ try{ PIPE_CANCELLED.delete(id); }catch(_){} }, 30*60*1000);  // 메모리 정리
    await supaPatch(CG_TABLE, "generation_id=eq."+id, {
      approval_status: "cancelled",
      stage: "cancelled",
      blocked_reason: "운영자가 중단함",
      ai_raw_output: "■ 운영자가 중단했습니다. '다시' 버튼으로 재개할 수 있어요.",
      heartbeat_at: new Date().toISOString()
    });
    res.json({ ok:true, generation_id:id });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
app.post("/api/pipeline/delete", async (req,res)=>{
  try{
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.body?.generation_id||"");
    if (!id) return res.status(400).json({ ok:false, error:"generation_id 가 필요합니다" });
    const rows = await supaSelect(CG_TABLE, "generation_id=eq."+encodeURIComponent(id)+"&select=approval_status");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"해당 작업을 찾을 수 없습니다" });
    if (["processing","pending","needs_input"].indexOf(row.approval_status) >= 0)
      return res.status(409).json({ ok:false, error:"진행·대기 중인 작업은 먼저 중단한 뒤 지울 수 있어요" });
    await supaDeleteRow(CG_TABLE, "generation_id=eq."+encodeURIComponent(id));
    res.json({ ok:true, deleted:id });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 보관된 원문 조회 — 화면 로그를 지워도 여기서 다시 볼 수 있다
// 검토 대기 목록
app.get("/api/learning/pending", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const st = String(req.query.status||"pending");
    const q = "status=eq."+encodeURIComponent(st)
            + "&select=review_id,created_at,dept,dept_name,source,trigger,ai_learned,human_edited,status"
            + "&order=created_at.desc&limit="+Math.min(100, Number(req.query.limit||30));
    res.json({ ok:true, rows: await supaSelect(LR_TABLE, q) });
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 검토 결과 반영 — 사람이 고친 내용이 실제 부서 지식이 된다
app.post("/api/learning/review", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id     = String(req.body?.review_id||"");
    const action = String(req.body?.action||"approve");   // approve | reject
    const edited = String(req.body?.edited||"").trim();
    if (!id) return res.status(400).json({ ok:false, error:"review_id 가 필요합니다" });

    const rows = await supaSelect(LR_TABLE,
      "review_id=eq."+encodeURIComponent(id)+"&select=dept,ai_learned,source,trigger");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"항목을 찾을 수 없습니다" });

    if (action === "reject"){
      await supaPatch(LR_TABLE, "review_id=eq."+id, {
        status:"rejected", reviewed_at:new Date().toISOString() });
      return res.json({ ok:true, applied:false });
    }

    // 사람이 고쳤으면 고친 것이, 안 고쳤으면 원문이 기억이 된다
    const finalText = edited || row.ai_learned;
    const wasEdited = !!edited && edited !== row.ai_learned;

    // 부서 지식은 { text, at, ... } 한 덩어리다(knowledgeText()가 .text 를 읽어 프롬프트에 넣는다).
    // 예전엔 여기서 배열로 push 해 두 가지가 어긋났고, 그래서 승인해도 부서에 닿지 않았다.
    const d = row.dept;
    DB.deptKnowledge = DB.deptKnowledge || {};
    const cur  = DB.deptKnowledge[d];
    const prev = Array.isArray(cur)
      ? cur.map(x=>String((x&&x.text)||"")).filter(Boolean).join("\n")   // 옛 배열 형태를 흡수
      : String((cur && cur.text) || "");
    const stamp = new Date().toLocaleDateString("ko-KR", { timeZone:"Asia/Seoul" });
    const line  = "- ["+stamp+" 사람 검토"+(wasEdited?"·수정":"")+"] " + finalText.replace(/\s+/g," ").slice(0, 600);

    const LIMIT = 6000;                       // 통째로 프롬프트에 들어가므로 상한을 둔다
    let lines = (prev ? prev.split("\n") : []).map(x=>x.replace(/\s+$/,"")).filter(Boolean);
    lines.push(line);
    while (lines.join("\n").length > LIMIT && lines.length > 1) lines.shift();   // 오래된 줄부터 덜어낸다
    let merged = lines.join("\n");
    if (merged.length > LIMIT) merged = merged.slice(merged.length - LIMIT);      // 한 줄이 통째로 길 때
    DB.deptKnowledge[d] = Object.assign(
      {}, (cur && !Array.isArray(cur)) ? cur : {},
      { text: merged, at: Date.now(),
        humanReviewed: (((cur && cur.humanReviewed) || 0) + 1) });
    saveDB();

    // 부서 지식과 별개로, 조회·검색이 되는 표에도 남긴다.
    // DB 몸통이 어떤 이유로 초기화돼도 배운 것은 여기 남는다.
    // v304: 같은 지점 지식은 고도 비교 후 승급/재확인 처리(중복 축적 방지) + 옥타브 기록
    await insertRuleDedup(row.dept, finalText,
      { from:"learning_review", review_id:id,
        trigger:String(row.trigger||"").slice(0,300), edited:wasEdited }).catch(()=>{});

    await supaPatch(LR_TABLE, "review_id=eq."+id, {
      status: wasEdited ? "edited" : "approved",
      human_edited: wasEdited ? finalText : null,
      applied: true,
      reviewed_at: new Date().toISOString()
    });
    res.json({ ok:true, applied:true, edited:wasEdited });
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.get("/api/exchanges", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const dept  = String(req.query.dept||"");
    const limit = Math.min(200, Number(req.query.limit||50));
    let q = "select=exchange_id,created_at,dept,dept_name,instruction,response,elapsed_ms"
          + "&order=created_at.desc&limit="+limit;
    if (dept) q += "&dept=eq."+encodeURIComponent(dept);
    if (req.query.since) q += "&created_at=gte."+encodeURIComponent(String(req.query.since));
    res.json({ ok:true, rows: await supaSelect("agent_exchanges", q) });
  } catch(e){
    res.status(500).json({ ok:false, error:String(e&&e.message||e) });
  }
});

/* v277: 에이전트 매니저 화면용 통로.
   결재·반려·목록을 앱에서 직접 처리한다. */
app.post("/api/content/approve", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id     = String(req.body?.generation_id||"");
    const action = String(req.body?.action||"approve");   // approve | reject
    const edited = String(req.body?.edited||"");
    const reason = String(req.body?.reason||"").trim();   // 반려 사유 — 이것도 배움이다
    const score  = req.body?.human_score;
    if (!id) return res.status(400).json({ ok:false, error:"generation_id 가 필요합니다" });

    const rows = await supaSelect(CG_TABLE,
      "generation_id=eq."+encodeURIComponent(id)
      + "&select=ai_raw_output,creativity_score,topic,assigned_dept,target_channel,spec,ref_summary,photo_notes,revision_count");
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ ok:false, error:"찾을 수 없습니다" });

    const final = edited || row.ai_raw_output || "";
    /* v310: 반려는 끝이 아니라 되돌려보내기다.
       사유를 들고 그 부서가 다시 쓴다. 반려만 하고 끝나면
       사람은 매번 같은 이유로 반려하고 부서는 영영 못 배운다. */
    const patch = {
      human_modified_output: final,
      approval_status: (action === "reject") ? "processing" : "approved",
      approved_at: new Date().toISOString()
    };
    if (action === "reject"){ patch.stage = "queued"; patch.approved_at = null; }
    // 사람이 얼마나 고쳤는지 — 학습의 핵심 신호
    if (row.ai_raw_output && final){
      const a = String(row.ai_raw_output), b = String(final);
      let same = 0;
      const len = Math.min(a.length, b.length);
      for (let i=0;i<len;i++) if (a[i]===b[i]) same++;
      const ratio = 1 - (same / Math.max(a.length, b.length, 1));
      patch.edit_distance = Math.round(ratio*10000)/10000;
    }
    if (typeof score === "number"){
      patch.human_score = score;
      if (row.creativity_score != null)
        patch.score_gap = Math.round((Number(row.creativity_score) - score)*100)/100;
    }
    if (reason) patch.blocked_reason = reason.slice(0,500);
    await supaPatch(CG_TABLE, "generation_id=eq."+id, patch);
    res.json({ ok:true, action: patch.approval_status, edit_distance: patch.edit_distance ?? null });

    // ── 여기서부터는 응답 뒤에 돈다. 사람의 손길이 곧 학습 신호다.
    if (action !== "reject" && patch.edit_distance != null && patch.edit_distance >= 0.05){
      learnFromEdit(row.topic, row.ai_raw_output, final).catch(()=>{});
    }
    // 실험이 도는 중이면 이 결과물의 점수를 실험 쪽에 쌓는다.
    // 사람 손이 적게 간 것일수록 잘 만든 것이므로 수정률을 뒤집어 점수로 쓴다.
    if (action !== "reject"){
      const ed = (patch.edit_distance == null) ? 0 : Math.min(1, Math.max(0, +patch.edit_distance));
      feedExperiment(Math.round((1 - ed) * 100)).catch(()=>{});
    }
    if (action === "reject" && reason){
      pushLearning("creation", "reject",
        "반려 — " + String(row.topic||"").slice(0,150), reason).catch(()=>{});

      /* 사유를 지시로 바꿔 그 부서에 되돌려준다.
         지난 원고를 함께 넘겨 처음부터 다시 쓰지 않게 한다(토큰도 아끼고 방향도 유지된다). */
      const dept = row.assigned_dept || null;
      const back = "■ 사장님이 되돌려보낸 원고입니다. 아래를 반드시 반영해 다시 쓰세요.\n\n"
                 + "[ 고칠 점 ]\n" + String(reason).slice(0,800)
                 + "\n\n같은 지적을 다시 받지 않도록, 지적된 부분을 눈에 띄게 바꾸세요. "
                 + "지적과 무관한 부분은 그대로 두세요.";
      pipeRun(id, {
        topic: row.topic,
        channels: row.target_channel ? [row.target_channel] : [],
        source: back,
        answers: [],
        refUrls: [],
        spec: row.spec || null,
        refSummary: row.ref_summary || "",
        draft: row.ai_raw_output || "",       // 지난 원고에서 고쳐 쓴다
        photoNotes: Array.isArray(row.photo_notes) ? row.photo_notes : null,
        dept: dept,
        rejectNote: String(reason).slice(0,800)
      }).catch(e=>console.error("반려 재작성 예외:", String(e&&e.message||e)));

      logReport({ kind:"job", ref_id:id, dept: dept || "creation",
        title:"반려 — " + String(row.topic||"").slice(0,60),
        status:"ok",
        summary:"사유를 들고 다시 쓰는 중입니다: " + String(reason).slice(0,140),
        detail:{ 사유:String(reason).slice(0,400), 재작성회차:(Number(row.revision_count)||0)+1 }
      }).catch(()=>{});
    }
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// 화면 한 장에 필요한 것을 한 번에
app.get("/api/manager/board", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const sel = "generation_id,topic,approval_status,stage,ai_raw_output,ai_self_score,"
              + "creativity_score,cross_creativity,judgment_gap,revision_count,"
              + "open_questions,blocked_reason,channel_outputs,cards,page_spec,"
              + "human_modified_output,threads_chain,"
              + "created_at,approved_at,edit_distance,target_channel";
    const [live, doneRows] = await Promise.all([
      supaSelect(CG_TABLE,
        "approval_status=in.(processing,pending,needs_input,failed,cancelled)&select="+sel
        + "&order=created_at.asc&limit=40"),
      supaSelect(CG_TABLE,
        "approval_status=eq.approved&select="+sel+"&order=approved_at.desc&limit=20")
    ]);
    res.json({ ok:true, live: live||[], done: doneRows||[], now: Date.now() });
  } catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.get("/api/pipeline/status", async (req, res)=>{
  try {
    if (!useSupabase) return res.status(400).json({ ok:false, error:"Supabase 미설정" });
    const id = String(req.query.id||"");
    const sel = "generation_id,topic,approval_status,ai_raw_output,ai_self_score,"
              + "creativity_score,would_pay,revision_count,channel_outputs,cards,"
              + "threads_chain,spec,open_questions,created_at,"
              + "issues,blocked_reason,human_answers,last_critique";
    const q = id
      ? "generation_id=eq."+encodeURIComponent(id)+"&select="+sel
      : "approval_status=in.(processing,pending,failed,needs_input,cancelled)&select="+sel+"&order=created_at.desc&limit=20";
    res.json({ ok:true, rows: await supaSelect(CG_TABLE, q) });
  } catch(e){
    res.status(500).json({ ok:false, error:String(e&&e.message||e) });
  }
});

// 영구저장 라이브 점검: 실제로 테이블을 읽어 연결·권한·테이블 존재를 확인
async function supaProbe(){
  if(!useSupabase) return { ok:false, note:"미설정 — 재배포 시 데이터 유실 가능" };
  try{
    const r = await fetch(SUPA_URL+"/rest/v1/"+SUPA_TABLE+"?id=eq.main&select=id,updated_at", {
      headers:{ apikey:SUPA_KEY, ...SUPA_AUTH }
    });
    if(!r.ok){
      const t = (await r.text()||"").slice(0,120);
      let hint = "";
      if(r.status===401||r.status===403) hint = " (SUPABASE_KEY 확인: Supabase 의 Secret key 여야 합니다)";
      else if(r.status===404) hint = " (테이블 '"+SUPA_TABLE+"' 없음 — SQL로 생성 필요)";
      return { ok:false, note:"연결 실패 HTTP "+r.status+hint+(t?(" · "+t):"") };
    }
    const rows = await r.json();
    if(Array.isArray(rows)){
      const row = rows[0];
      return { ok:true, note: row ? ("읽기/쓰기 정상 · 최종 저장 "+new Date(row.updated_at||0).toLocaleString("ko-KR")) : "테이블 정상 · 아직 저장된 데이터 없음" };
    }
    return { ok:false, note:"예상치 못한 응답 형식" };
  }catch(e){ return { ok:false, note:String(e.message||e).slice(0,120) }; }
}
function loadDBFile(){
  try { return JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
  catch (e) { return emptyDB(); }
}
// DB가 '의미 있는 데이터'를 담고 있는지 판정 — 빈 데이터로 덮어쓰기 방지에 사용
function dbHasContent(d){
  if(!d || typeof d!=="object") return false;
  const memN = d.deptMemory ? Object.values(d.deptMemory).reduce((a,arr)=>a+((arr&&arr.length)||0),0) : 0;
  const expSum = d.exp ? Object.values(d.exp).reduce((a,v)=>a+(+v||0),0) : 0;
  const knowN = d.deptKnowledge ? Object.keys(d.deptKnowledge).length : 0;
  const jobN = (d.jobs&&d.jobs.length)||0;
  const meetN = (d.meetings&&d.meetings.length)||0;
  // 실제 축적 판정: 초기 가동 기록(부서×소수)·초기 exp를 확실히 넘는 값 + 지식/발행/회의는 무조건 콘텐츠
  return (memN > 40) || (expSum > 60) || (knowN > 0) || (jobN > 0) || (meetN > 0);
}
let _bootRestoreOk = false;   // 시작 시 Supabase 복원이 성공했는지
let _lastGoodSavedContent = false; // 마지막으로 '내용 있는' 상태를 저장한 적 있는지
let _bootRestoreNote = "";
let _needInitialSave = false;
async function loadDB(){
  let d;
  if (useSupabase) {
    // 핵심 구분: 'Supabase 접속 성공'과 '저장된 데이터 존재'는 다른 문제.
    //   접속 성공 + 행 없음 = 정상(첫 저장 시 행 생성) → 저장 허용
    //   접속 실패            = 위험(잠들었거나 장애)      → 저장 보류(빈 데이터로 덮어쓰기 방지)
    let loaded = null, reached = false, lastErr = null;
    for (let attempt=0; attempt<3 && !reached; attempt++){
      try {
        if (attempt>0) await new Promise(r=>setTimeout(r, 3000)); // Supabase가 깨어날 시간
        loaded = await supaLoad();   // 행 없으면 null 반환(에러 아님), 접속 실패면 throw
        reached = true;
      } catch(e){ lastErr = e; console.error("supaLoad 시도 "+(attempt+1)+" 실패:", e.message||e); }
    }
    _bootRestoreOk = reached;   // 접속만 되면 저장 허용
    if (loaded != null) {
      d = loaded; _bootRestoreNote = "✅ Supabase에서 복원됨";
      console.log("Supabase 복원 성공");
    } else {
      const fileDB = loadDBFile();
      if (reached) {
        if (dbHasContent(fileDB)) { d = fileDB; _bootRestoreNote = "✅ Supabase 연결됨(저장된 행 없음) → 로컬 파일 내용으로 시작, 곧 Supabase에 저장"; }
        else { d = emptyDB(); _bootRestoreNote = "✅ Supabase 연결됨(첫 실행) → 새 DB로 시작, 곧 Supabase에 첫 저장"; }
        _needInitialSave = true;   // 행을 만들어 두어 다음 부팅부터 복원되게
        console.log("Supabase 연결됨 — 저장된 행 없음(첫 저장 시 생성)");
      } else {
        if (dbHasContent(fileDB)) { d = fileDB; _bootRestoreNote = "⚠️ Supabase 접속 실패 → 로컬 파일 백업 사용(저장 보류)"; }
        else { d = emptyDB(); _bootRestoreNote = "❌ Supabase 접속 실패 & 로컬 백업 없음 → 빈 DB(저장 보류 모드)"; }
        console.warn("⚠️ Supabase 접속 실패: "+((lastErr&&lastErr.message)||"원인 미상"));
      }
    }
  } else {
    d = loadDBFile(); _bootRestoreNote = "파일 모드(Supabase 미설정)";
  }
  // 자가 보완: 버전 변경으로 생긴 누락 키를 기본값으로 채움
  const tmpl = emptyDB();
  for (const k of Object.keys(tmpl)){ if (d[k] === undefined) d[k] = tmpl[k]; }
  if (dbHasContent(d)) _lastGoodSavedContent = true;
  return d;
}
let _lastSaveOkAt = 0, _lastSaveErr = "", _saveFailStreak = 0, _saveAlertedAt = 0;
function noteSaveOk(){ _lastSaveOkAt = Date.now(); _lastSaveErr = ""; _saveFailStreak = 0; }
function noteSaveFail(e){
  _lastSaveErr = String((e&&e.message)||e).slice(0,200);
  _saveFailStreak++;
  console.error("supaSave 실패("+_saveFailStreak+"회):", _lastSaveErr);
  // 조용히 실패하면 데이터가 안 쌓이는 걸 모른다 → 3회 연속 실패 시 1시간에 한 번 알림
  if (_saveFailStreak >= 3 && (Date.now() - _saveAlertedAt > 3600000)){
    _saveAlertedAt = Date.now();
    const hint = /42501|row-level security/i.test(_lastSaveErr)
      ? "\n\n원인: Supabase RLS 정책이 쓰기를 막고 있어요.\n해결: Render 환경변수 SUPABASE_KEY 를 Supabase 의 Secret key(sb_secret_…)로 바꾸세요."
      : "";
    kakaoNotify("🚨 데이터 저장 실패가 계속되고 있어요 ("+_saveFailStreak+"회)\n"+_lastSaveErr+hint).catch(()=>{});
  }
}
let _saveTimer = null;
let _firstDirtyAt = 0;        // 디바운스가 계속 밀릴 때 강제 저장 기준
let _lastSavedHash = "";      // 직전에 실제로 올린 페이로드 해시
const SAVE_DEBOUNCE_MS = 20000;   // 잦은 변경을 20초로 모음
const SAVE_MAX_WAIT_MS = 120000;  // 계속 바뀌어도 최대 2분 안에는 한 번 올림

// v251: 본체 저장에서 cloudBackup 을 제외한다(별도 행에 저장).
function mainPayload(){
  const out = {};
  for (const k in DB){ if (k !== "cloudBackup") out[k] = DB[k]; }
  return out;
}

/* 저장이 실패하기 시작하면 상태는 계속 커진다 — 커질수록 더 실패한다.
   실제로 293번 연속 실패하며 반나절치 학습이 통째로 날아갔다.
   그래서 올리기 전에 크기를 재고, 넘치면 오래된 기록부터 덜어낸다.
   덜어내는 것들은 전부 '지나간 작업 로그'다. 지금 일에는 쓰이지 않는다. */
const SAVE_SOFT_LIMIT = 1_400_000;   // 이 이상이면 정리한다
const SAVE_HARD_LIMIT = 2_600_000;   // 이 이상이면 더 세게 자른다
const TRIM_TARGETS = [
  ["designJobs", 12], ["meetings", 20], ["pageJobs", 10], ["jobs", 30],
  ["learnJobs", 15], ["projectMeetings", 8], ["shortsJobs", 8],
  ["cycleJobs", 10], ["patchProposals", 12], ["errors", 40], ["briefings", 10]
];

/* 잘린 이모지 조각(짝 없는 서로게이트)과 NUL 은 JSON 은 통과해도 DB 가 거부한다.
   글자 수를 세어 자르다 보면 반드시 생긴다. */
function scrubForJson(v){
  if (typeof v === "string") return v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, "")
                                     .replace(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "$1")
                                     .replace(/\u0000/g, "");
  if (Array.isArray(v)) return v.map(scrubForJson);
  if (v && typeof v === "object"){
    const o = {};
    for (const k in v) o[k] = scrubForJson(v[k]);
    return o;
  }
  return v;
}

/* 진짜 무거운 것은 건수가 아니라 '한 건 안의 덩어리'다.
   실제로 디자인 작업 한 건이 354KB였고 그중 189KB가 참고 이미지(base64)였다.
   참고 이미지는 만들 때 쓰는 재료지 결과물이 아니다 — 저장본에서는 뺀다.
   메모리에는 그대로 두어 진행 중인 작업은 계속 쓸 수 있게 한다. */
function slimForSave(payload){
  const heavy = ["designJobs","pageJobs","cycleJobs","shortsJobs"];
  let freed = 0;
  for (const k of heavy){
    const arr = payload[k];
    if (!Array.isArray(arr)) continue;
    payload[k] = arr.map((job, i)=>{
      if (!job || typeof job !== "object") return job;
      const done = job.status === "done" || job.status === "error";
      const recent = i >= arr.length - 2;          // 최근 두 건은 손대지 않는다
      if (!done && recent) return job;
      const j = Object.assign({}, job);
      if (Array.isArray(j.refImages) && j.refImages.length){
        freed += JSON.stringify(j.refImages).length;
        j.refImages = [];                          // 재료는 결과가 나오면 필요 없다
      }
      if (done && j.baseOutput){
        freed += String(j.baseOutput).length;
        delete j.baseOutput;                       // 보정 전 원본 — 완료 뒤엔 output 만 있으면 된다
      }
      return j;
    });
  }
  if (freed > 50000) console.warn("저장본에서 재료 제외:", Math.round(freed/1024)+"KB");
  return freed;
}

function shrinkPayload(payload, size){
  const hard = size > SAVE_HARD_LIMIT;
  const cut = [];
  for (const [k, keep] of TRIM_TARGETS){
    const arr = payload[k];
    if (!Array.isArray(arr)) continue;
    const n = hard ? Math.max(3, Math.floor(keep/2)) : keep;
    if (arr.length > n){
      const dropped = arr.length - n;
      // v336: 그냥 버리지 않고 archive 표로 옮긴다(회의록·작업 기록이 사라지던 문제)
      payload[k] = trimArchive(arr, n, k, "save-trim");
      if (Array.isArray(DB[k])) DB[k] = DB[k].slice(-n);   // 메모리에서도 덜어낸다
      cut.push(k+" "+dropped+"건");
    }
  }
  if (cut.length) console.warn("저장 크기 정리:", Math.round(size/1024)+"KB →", cut.join(", "));
  return cut;
}

/* v346: 바뀐 게 없는데도 5분마다 2MB를 통째로 올리고 있었다(하루 500MB 남짓 → 무료 한도 월 5GB의 세 배).
   까닭: 저장할 때마다 updatedAt 이 새로 찍혀 '내용이 같으면 생략'이 한 번도 걸리지 않았다.
   이제 시각만 바뀐 것은 바뀐 것으로 치지 않는다(3시간에 한 번만 올림). 사람이 누른 것은 20초, 서버가 혼자 하는 일은 10분에 모아 올린다. */
const SAVE_IDLE_MS = +process.env.SAVE_IDLE_MS || 3 * 3600000, SAVE_AUTO_MS = +process.env.SAVE_AUTO_MS || 10 * 60000;
let _lastUploadAt = 0, _userAt = 0, _keyHash = {}, _upDay = "", _upN = 0, _upBytes = 0;
const maskTime = (k, v) => (k === "updatedAt" || k === "src" && v && !Array.isArray(v) && typeof v === "object" || k === "feeds" ? undefined : typeof v === "number" && v > 1.6e12 && v < 2.2e12 ? "T" : v);
function changedKeys(payload){ const out = [], next = {}; for (const k in payload){ if (k === "updatedAt") continue; next[k] = crypto.createHash("sha1").update(JSON.stringify(payload[k], maskTime) || "").digest("hex"); if (next[k] !== _keyHash[k]) out.push(k); } for (const k in _keyHash) if (!(k in next)) out.push(k); return { out, next }; }
function flushSave(force){
  _saveTimer = null; _firstDirtyAt = 0;
  let payload, body;
  try {
    payload = scrubForJson(mainPayload());
    slimForSave(payload);                    // 재료(참고 이미지 등)는 올리지 않는다
    body = JSON.stringify(payload);
    if (body.length > SAVE_SOFT_LIMIT){
      const cut = shrinkPayload(payload, body.length);
      if (cut.length){
        body = JSON.stringify(payload);
        if (body.length > SAVE_HARD_LIMIT){
          shrinkPayload(payload, body.length);      // 한 번 더 세게
          body = JSON.stringify(payload);
        }
      }
    }
  } catch(e){ noteSaveFail(e); return; }
  // v251: 내용이 직전 저장과 같으면 올리지 않는다(불필요한 업로드 제거)
  const ck = changedKeys(payload), h = Object.values(ck.next).join("");
  if (force !== true && !ck.out.length && Date.now() - _lastUploadAt < SAVE_IDLE_MS){ _lastSaveOkAt = Date.now(); return; }
  const kb = Math.round(body.length/1024);
  supaSave(payload).then(()=>{
    const day = new Date(Date.now()+9*3600000).toISOString().slice(0,10); if (day !== _upDay){ if (_upDay) console.log("하루 저장량 "+_upDay+": "+_upN+"번 · "+Math.round(_upBytes/1048576)+"MB"); _upDay = day; _upN = 0; _upBytes = 0; }
    const n = Buffer.byteLength(body); _upN++; _upBytes += n; console.log("저장: "+Math.round(n/1024)+"KB · 바뀐 칸 "+(_lastUploadAt ? (ck.out.slice(0,8).join(", ")||"시각만") : "처음")+" · 오늘 "+_upN+"번 "+Math.round(_upBytes/1048576)+"MB");
    _lastSavedHash = h; _keyHash = ck.next; _lastUploadAt = Date.now(); noteSaveOk(); })
    .catch(e=>{
      // "실패했어요"만 반복하면 아무도 원인을 못 찾는다. 크기와 가장 큰 칸을 같이 알린다.
      let big = "";
      try{
        big = Object.keys(payload)
          .map(k=>({ k, n: JSON.stringify(payload[k]||"").length }))
          .sort((a,b)=>b.n-a.n).slice(0,3)
          .map(x=>x.k+" "+Math.round(x.n/1024)+"KB").join(", ");
      }catch(_){}
      e.message = String(e.message||e) + " [본문 "+kb+"KB · 큰 칸: "+big+"]";
      noteSaveFail(e);
    });
}

function saveDB(){
  DB.updatedAt = Date.now();
  // 항상 로컬 파일에도 저장(Supabase 실패 대비 2차 백업)
  try { fs.mkdirSync(DATA_DIR, { recursive:true }); fs.writeFileSync(DB_FILE, JSON.stringify(DB, null, 2)); }
  catch (e) { /* 파일 저장 실패는 무시(디스크 없을 수 있음) */ }
  if (useSupabase) {
    // 안전장치: 시작 시 복원이 실패했고(=빈 상태 의심) 현재 DB에 내용이 없으면 Supabase 덮어쓰기 금지
    if (!_bootRestoreOk && !dbHasContent(DB)) {
      // 좋은 데이터를 빈 데이터로 덮어쓰는 사고 방지 — 저장 보류
      return;
    }
    // 한때 내용이 있었는데 지금 비었으면(비정상 소실 의심) 덮어쓰기 금지
    if (_lastGoodSavedContent && !dbHasContent(DB)) {
      console.warn("⚠️ 내용 없는 상태 저장 시도 차단(데이터 보호)");
      return;
    }
    if (dbHasContent(DB)) _lastGoodSavedContent = true;
    // v251: 20초 디바운스 + 최대 2분 강제 저장 + 내용 동일 시 생략
    if (!_firstDirtyAt) _firstDirtyAt = Date.now();
    const byUser = Date.now() - _userAt < 3 * 60000;   // 방금 사람이 누른 게 있으면 빨리 저장
    if (Date.now() - _firstDirtyAt >= (byUser ? SAVE_MAX_WAIT_MS : SAVE_AUTO_MS)){
      if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
      flushSave();
      return;
    }
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(flushSave, byUser ? SAVE_DEBOUNCE_MS : Math.max(1000, SAVE_AUTO_MS - (Date.now() - _firstDirtyAt)));
  }
}
let DB = emptyDB();
// v341: 서버가 새 판으로 바뀔 때(Render가 SIGTERM을 보냄) 아직 저장 안 한 것을 먼저 저장하고 끈다
process.on("SIGTERM", ()=>{ try { if (_saveTimer){ clearTimeout(_saveTimer); flushSave(true); console.log("끄기 전에 저장했어요"); } } catch(e){} setTimeout(()=>process.exit(0), 8000); });

// ===== 부서 정의 =====
const AGENTS = {
  strategy:    { no:"글2", kr:"이야기팀·카피라이터",  role:"이야기팀 소속 카피라이터. SNS 캡션·후킹 문구·해시태그 전략을 담당한다. 첫 3초 후킹과 저장·공유를 부르는 한 줄을 만든다." },
  creation:    { no:"글1", kr:"이야기팀·콘텐츠 디렉터",    role:"이야기팀 팀장(콘텐츠 디렉터). 글·SNS 콘텐츠의 주제·톤·구성을 총괄하고 팀원(카피라이터·블로그 작가)을 조율하며 최종 검수까지 책임진다. 게시물 카피·본문·구성안을 직접 끝까지 완성한다." },
  publishing:  { no:"필1", kr:"필름팀·영상 PD",      role:"필름팀 팀장(영상 PD). 유튜브·쇼츠 영상의 기획·구성·연출을 총괄한다. 장면·컷·자막·나레이션 구성안과 비주얼 훅을 설계하고 팀원(대본 작가·편집)을 조율한다." },
  analytics:   { no:"분1", kr:"분석팀·데이터 분석",    role:"분석팀(1인). 채널·게시판별 성과를 집계해 무엇이 살고 무엇이 죽었는지 판정한다. 월 1회 게시판 점검과 카테고리 개편안을 올리고, 사람이 고친 흔적(수정률)을 추적해 학습이 실제로 되고 있는지 검증한다. 숫자 없이 말하지 않는다." },
  monetization:{ no:"디1", kr:"디자인팀·아트 디렉터",  role:"디자인팀 팀장(아트 디렉터). 색·무드·컨셉 등 비주얼 방향을 총괄하고 웹·그래픽(배너·카드뉴스·썸네일 이미지) 전반을 지휘한다. 판매 전환 상세페이지 구성·구매 전환 카피(혜택·후기·CTA)에도 강하다." },
  ops:         { no:"총괄", kr:"총괄실·비서", role:"총괄 비서(오케스트레이터). 스케줄·예약 관리, 팀 배정·명령 하달, 플랫폼·계정·발행·카카오 알림, 성과 취합을 담당한다. 저작권·광고법·정책 관점에서 모든 팀의 산출물을 검토하고 직접 수정·보완·재작성할 권한이 있다. 클로드(텍스트·추론)와 제미나이(영상·이미지)를 함께 활용해 전반을 조율한다." },
  advisory:    { no:"고1", kr:"고객팀·CS 매니저",      role:"고객팀(1인). 카페 댓글·후기·문의와 카톡 채널을 맡는다. 댓글 답은 초안만 만들고 사람이 손대 올린다(자동 응답 금지). 회원 등급·재구매·단골 관리를 담당하고, 발행 전 품질 검수(과대광고·톤 이탈·정책)도 겸한다." },
  scout:       { no:"취1", kr:"취재팀·취재 기자",      role:"취재팀(1인). 고흥 지역 소식·행사·제철 정보를 웹에서 모아 우리 시선으로 다시 쓴다. 규칙: 사실은 3줄로 줄이고 본문 7할 이상을 직접 관찰·해석으로 채우며, 남의 기사 문장을 옮기지 않고 출처는 반드시 링크로 남긴다. 영상 대본·트렌드 소재 발굴도 겸한다." },
  editing:     { no:"디2", kr:"디자인팀·웹 퍼블리셔",  role:"디자인팀 웹 퍼블리셔. 카페 스킨·홈페이지·티스토리 스킨을 실제로 구현하고, HTML 품질과 반응형(모바일 767 이하 / 태블릿 768~1023 / PC 1024 이상)을 검수한다." },
  graphic:     { no:"필2", kr:"필름팀·그래픽 디자이너", role:"필름팀 그래픽 디자이너. 썸네일·자막 디자인·카드뉴스·배너를 만든다. 영상과 붙어 있는 시각물 전반을 맡는다. 타이포·색·레이아웃으로 시선을 잡는다." }
};

// ===== Anthropic 호출 (서버측 키) =====
// ── Anthropic 분당 입력 토큰 한도 보호 (기본 30,000/분) + 429 재시도 ──
let _rlWinStart = Date.now();
let _rlTokens = 0;
let _rlChain = Promise.resolve();
const RL_INPUT_BUDGET = Number(process.env.RL_INPUT_BUDGET || 24000); // 안전 마진(실제 30000)
// ── 작업(백그라운드 job) 진행 중에는 한도·과부하로 절대 중단하지 않는다 ──
let _jobMode = 0;
function beginJobMode(){ _jobMode++; }
function endJobMode(){ _jobMode = Math.max(0, _jobMode-1); }
function inJobMode(){ return _jobMode > 0; }
function _estTokens(system, user){
  const u = (typeof user==="string") ? user : JSON.stringify(user||"");
  return Math.ceil(((system||"").length + u.length)/3) + 300;
}
function _sleep(ms){ return new Promise(r=>setTimeout(r, ms)); }
async function _rateGate(est){
  const run = _rlChain.then(async ()=>{
    while(true){
      const now=Date.now();
      if(now - _rlWinStart >= 60000){ _rlWinStart=now; _rlTokens=0; }
      if(_rlTokens + est <= RL_INPUT_BUDGET){ _rlTokens += est; return; }
      const wait = 60000 - (now - _rlWinStart) + 300;
      await _sleep(Math.min(Math.max(wait,500), 60000));
    }
  });
  _rlChain = run.catch(()=>{});
  return run;
}

/* v296: 한 벤더가 죽으면 전부 멈추던 것을 막는다.
   재시도·한도 대기를 다 하고도 실패했을 때만 Gemini 로 넘긴다.
   품질이 달라지므로 '조용한 대체'가 아니라 로그와 카톡으로 알린다.
   이미지가 있는 호출은 넘기지 않는다(형식이 달라 오히려 깨진다). */
async function anthropic(system, user, maxTokens = 1500, images){
  try{
    return await anthropicRaw(system, user, maxTokens, images);
  }catch(e){
    const st = DB.state || {};
    if (API_KEY && st.claudeFallbackGemini === false) throw e;   // Claude 열쇠가 아예 없으면 Gemini 가 본래 일꾼이다(v338)
    if (images && images.length) throw e;
    try{ if (!geminiKey()) throw e; }catch(_){ throw e; }
    const why = String(e && e.message || e).slice(0,140);
    if (API_KEY) console.warn("Claude 실패 → Gemini 로 이어감:", why);
    try{
      const out = await geminiText(String(system||"") + "\n\n" + String(user||""), maxTokens);
      if (out && String(out).trim()){
        DB.fallbackCount = (DB.fallbackCount||0) + 1;
        DB.lastFallbackAt = Date.now();
        if (API_KEY && (DB.fallbackCount === 1 || DB.fallbackCount % 10 === 0)){
          kakaoNotify("⚠️ Claude 가 응답하지 않아 Gemini 로 이어서 처리했어요 ("
            + DB.fallbackCount + "회째)\n사유: " + why + "\n결과 품질이 평소와 다를 수 있습니다.").catch(()=>{});
        }
        return out;
      }
    }catch(e2){ console.error("Gemini 폴백도 실패:", String(e2&&e2.message||e2)); }
    throw e;
  }
}

/* 캐시는 최소 길이를 넘겨야 걸린다(모델마다 1024~2048 토큰).
   한글은 글자당 토큰이 크므로 대략 1,200자를 기준으로 잡는다.
   짧은 것에 걸면 표시만 붙고 이득이 없다. */
const CACHE_MIN_CHARS = 1200;
function cacheableSystem(system){
  const t = String(system||"");
  if (t.length < CACHE_MIN_CHARS) return t;              // 짧으면 그냥 보낸다
  return [{ type:"text", text:t, cache_control:{ type:"ephemeral" } }];
}
async function anthropicRaw(system, user, maxTokens = 1500, images){
  if (!API_KEY) throw new Error("AI 열쇠가 아직 없어서 일을 못 해요. Render 설정에 GEMINI_API_KEY(무료) 또는 ANTHROPIC_API_KEY를 넣어 주세요");
  await _rateGate(_estTokens(system, user)); // 분당 토큰 예산 안에서만 호출 admit
  let content;
  if (images && images.length){
    content = [];
    images.slice(0,5).forEach(function(img){
      // img: { media_type, data(base64 no prefix) }
      if (img && img.data) content.push({ type:"image", source:{ type:"base64", media_type:img.media_type||"image/jpeg", data:img.data } });
    });
    content.push({ type:"text", text:user });
  } else {
    content = user;
  }
  const messages = [{ role:"user", content:content }];
  let full = "";
  let needSpace = false;
  let _rl429 = 0;
  // 출력 길이에 비례한 타임아웃. 백그라운드 작업(학습 등)은 여유를 더 준다(끊기면 작업 전체가 죽으므로).
  let _timeoutMs = Math.min(600000, Math.max((_jobMode>0 ? 150000 : 90000), Math.round((maxTokens||1500) * 45)));
  let _toRetries = 0;
  // 토큰 한도로 답변이 중간에 끊기면, 끊긴 지점부터 이어서 작성하도록 최대 3번까지 연결
  for (let attempt=0; attempt<4; attempt++){
    const _ctrl = new AbortController();
    const _to = setTimeout(()=>{ try{ _ctrl.abort(); }catch(_){}}, _timeoutMs);
    let r;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method:"POST",
        headers:{ "Content-Type":"application/json", "x-api-key":API_KEY, "anthropic-version":"2023-06-01" },
        body: JSON.stringify({ model:MODEL, max_tokens:maxTokens,
          // v327: 같은 지시문을 매번 새로 읽히지 않는다.
          //   부서 역할·품질 공식·브랜드 톤은 호출마다 거의 그대로인데,
          //   그때마다 값을 다 치르고 있었다. 캐시해 두면 그 부분이 1/10 값이 된다.
          //   짧은 지시문은 캐시가 오히려 손해라 일정 길이 이상만 건다.
          system: cacheableSystem(system),
          messages: messages }),
        signal: _ctrl.signal
      });
    } catch(e){
      if (e && e.name==="AbortError"){
        const maxTo = (_jobMode>0) ? 2 : 1;   // 작업 중이면 타임아웃도 최대 2회 더 재시도(늘려서)
        if (_toRetries < maxTo){ _toRetries++; _timeoutMs = Math.min(600000, Math.round(_timeoutMs*1.5)); clearTimeout(_to); attempt--; continue; }
        throw new Error("AI 응답 시간 초과("+Math.round(_timeoutMs/1000)+"초)");
      }
      throw e;
    } finally { clearTimeout(_to); }
    if (r.status === 429 || r.status === 529 || r.status >= 500){
      // 분당 한도·과부하 — 작업(백그라운드 job) 중이면 절대 중단하지 않고 계속 기다렸다 재시도한다.
      const maxRetry = (_jobMode > 0) ? 40 : 4;      // 작업 중: 사실상 무제한(최대 ~20분 대기), 평소: 4회
      if (_rl429 < maxRetry){
        _rl429++;
        const ra = parseInt(r.headers.get("retry-after")||"0", 10);
        const backoff = (ra && ra>0) ? ra : Math.min(60, 12 + _rl429*4);   // 점증 대기(최대 60초)
        if (r.status === 429){ _rlWinStart = Date.now(); _rlTokens = RL_INPUT_BUDGET; }
        await _sleep(backoff * 1000);
        attempt--; continue;
      }
      throw new Error((r.status===429 ? "분당 토큰 한도" : "AI 서버 과부하")+" 재시도가 반복됩니다. 잠시 후 다시 시도해 주세요.");
    }
    const data = await r.json();
    if (data.error) throw new Error(data.error.message || "API 오류");
    if (data.usage) {
      // ── 어느 단계가 얼마를 썼는지 기록한다.
      //    총합만 보면 "왜 이렇게 나왔지"에 영원히 답할 수 없다.
      try{ costTag(system, data.usage.input_tokens||0, data.usage.output_tokens||0); }catch(_){}
      /* v327: 캐시가 실제로 먹히는지 센다.
         cache_read 는 값이 1/10, cache_write 는 1.25배다.
         읽기가 쓰기보다 많아야 이득이다 — 그걸 눈으로 봐야 판단할 수 있다. */
      DB.cache = DB.cache || { read:0, write:0, miss:0 };
      const _cr = data.usage.cache_read_input_tokens || 0;
      const _cw = data.usage.cache_creation_input_tokens || 0;
      DB.cache.read  += _cr;
      DB.cache.write += _cw;
      if (!_cr && !_cw) DB.cache.miss += data.usage.input_tokens || 0;

      DB.usage = DB.usage || { in:0, out:0, calls:0 };
      DB.usage.in += data.usage.input_tokens || 0;
      DB.usage.out += data.usage.output_tokens || 0;
      DB.usage.calls += 1;
      // 하루 누적(날짜가 바뀌면 자동 리셋)
      const _today = todayStr();
      if (!DB.usageDaily || DB.usageDaily.date !== _today) DB.usageDaily = { date:_today, in:0, out:0, calls:0 };
      DB.usageDaily.in += data.usage.input_tokens || 0;
      DB.usageDaily.out += data.usage.output_tokens || 0;
      DB.usageDaily.calls += 1;
      // 한 달 누적(월이 바뀌면 자동 리셋)
      const _month = _today.slice(0,7);
      if (!DB.usageMonthly || DB.usageMonthly.month !== _month) DB.usageMonthly = { month:_month, in:0, out:0, calls:0, alerted:"" };
      DB.usageMonthly.in += data.usage.input_tokens || 0;
      DB.usageMonthly.out += data.usage.output_tokens || 0;
      DB.usageMonthly.calls += 1;
      // 월 한도 알림(설정된 경우, 한 달 1회)
      try {
        const st = DB.state || {};
        const limit = +st.monthLimitKrw || 0;
        if (limit > 0 && DB.usageMonthly.alerted !== _month) {
          const inR=+(process.env.PRICE_IN_PER_M||3), outR=+(process.env.PRICE_OUT_PER_M||15);
          const rate=+(st.usdKrw)||+(process.env.PRICE_USD_KRW||1540);
          const krw=Math.round(((DB.usageMonthly.in/1e6)*inR+(DB.usageMonthly.out/1e6)*outR)*rate);
          if (krw >= limit) { DB.usageMonthly.alerted=_month; kakaoNotify("💸 이번 달 사용액이 한도(₩"+limit.toLocaleString()+")를 넘었어요 — 현재 약 ₩"+krw.toLocaleString()+" (유료 Claude 직접지시 기준). 자동작업은 무료예요.").catch(()=>{}); }
        }
      } catch(_){}
    }
    let part = (data.content || []).filter(b=>b.type==="text").map(b=>b.text).join("");
    if (needSpace && part && !/^\s/.test(part)) part = " " + part;  // 이음새 공백 복원(중복 방지)
    full += part;
    needSpace = false;
    // 응답이 max_tokens로 잘렸고, 분량이 충분한 생성이면 이어쓰기 (짧은 분류/감사 호출은 제외)
    // ※ 일부 모델은 assistant 프리필(assistant로 끝나는 대화)을 거부하므로,
    //    대화는 항상 user 메시지로 끝나게 하고 '이어서 작성' 지시로 연결한다.
    if (data.stop_reason === "max_tokens" && part.trim() && maxTokens >= 300 && attempt < 3){
      const soFar = full.replace(/\s+$/, "");
      needSpace = (soFar !== full);                   // 끝에 공백이 있었으면 다음 조각 앞에 복원
      // assistant 메시지를 만들지 않고, 단일 user 메시지 안에 지금까지의 내용을 넣어 이어쓰기.
      // → 어떤 모델에서도 'assistant 프리필' 오류가 발생하지 않음(대화가 항상 user로 끝남).
      const baseUser = (typeof user === "string" && user) ? user : "이전 지시";
      messages.length = 0;
      messages.push({ role:"user", content: baseUser + "\n\n[지금까지 작성된 부분 — 여기에 이어서 끝까지 완성하라. 인사말·서두·이미 쓴 내용 반복 없이 끊긴 다음부터 곧장 이어라]\n" + soFar });
      full = soFar;
      continue;
    }
    break;
  }
  return full.trim();
}
// ===== v229: 실패를 '정확하고 자세하게' 남기는 공통 기록기 =====
// 문제: 기존엔 job.step="실패"로 덮어써서 '어느 단계에서 죽었는지'가 사라졌고,
//       에러 메시지도 200자로 잘려 원인 파악이 불가능했다.
// 원인을 분류해 사용자가 '무엇을 하면 되는지'까지 알 수 있게 한다.
function classifyError(msg){
  const m = String(msg||"").toLowerCase();
  if(/분당 토큰|rate limit|429/.test(m))                 return { kind:"rate",    ko:"분당 요청 한도 초과",   fix:"1~2분 뒤 🔄 다시 시도하세요. 자주 겪으면 설정에서 검수 루프를 줄이세요." };
  if(/abort|timeout|timed out|etimedout/.test(m))        return { kind:"timeout", ko:"응답 시간 초과",        fix:"결과물이 길어 시간이 초과됐어요. 🔄 다시 시도하거나, 브리프를 조금 짧게 나눠 주세요." };
  if(/api_key|api key|401|unauthorized|invalid x-api/.test(m)) return { kind:"key", ko:"API 키 문제",       fix:"Render 환경변수의 ANTHROPIC_API_KEY / GEMINI_API_KEY를 확인하세요." };
  if(/credit|billing|quota|insufficient/.test(m))        return { kind:"quota",   ko:"크레딧·쿼터 소진",     fix:"API 잔액을 확인하세요. 무료 우선 모드(NVIDIA)를 켜면 일부를 무료로 돌립니다." };
  if(/fetch failed|network|enotfound|econnreset|socket/.test(m)) return { kind:"net", ko:"네트워크 오류",    fix:"일시적 네트워크 문제예요. 🔄 다시 시도하세요." };
  if(/json|parse|unexpected token/.test(m))              return { kind:"parse",   ko:"AI 응답 형식 오류",    fix:"AI가 형식을 어겼어요. 🔄 다시 시도하면 대개 해결됩니다." };
  if(/overload|529|서버 과부하/.test(m))                  return { kind:"busy",    ko:"AI 서버 과부하",       fix:"잠시 뒤 🔄 다시 시도하세요." };
  if(/재시작/.test(m))                                    return { kind:"restart", ko:"서버 재시작으로 중단",  fix:"Render 무료 플랜은 유휴 시 잠들어요. 🔄 다시 시도하세요." };
  return { kind:"other", ko:"알 수 없는 오류", fix:"🔄 다시 시도해 보세요. 계속되면 오류 원문을 개발자에게 전달하세요." };
}
// ═══ v243: 모든 단계를 타임라인으로 기록 ═══
// 지금까지는 '현재 단계 한 줄'만 남았다. 무슨 일이 있었는지 되짚을 수가 없었다.
// → 단계가 바뀔 때마다 시각·소요시간과 함께 이력을 쌓는다. 실패했을 때 어디서 죽었는지가 그대로 보인다.
// v244: 단계별 실측 소요시간을 누적 학습해 '예상 소요시간'을 낸다 (추측이 아니라 우리 서버의 실제 기록)
function stepKey(text){
  return String(text||"")
    .replace(/\d+/g, "N")                       // 숫자 제거 (1/3, 87건 → N)
    .replace(/\(.*?\)/g, "")                    // 괄호 안 제거
    .replace(/\s+/g, " ").trim().slice(0, 60);
}
function recordStepTime(text, ms){
  if(!text || !(ms > 500) || ms > 30*60*1000) return;
  DB.stepStats = DB.stepStats || {};
  const k = stepKey(text);
  const st = DB.stepStats[k] || { n:0, sum:0 };
  st.n += 1; st.sum += ms;
  if(st.n > 200){ st.sum = Math.round(st.sum * 200/st.n); st.n = 200; }   // 최근 쪽에 가중
  DB.stepStats[k] = st;
}
function stepEta(text){
  const st = (DB.stepStats||{})[stepKey(text)];
  if(!st || st.n < 2) return null;
  return Math.round(st.sum / st.n);
}
function logStep(job, text){
  if(!job) return;
  const t = String(text||"").slice(0,160);
  const now = Date.now();
  job.steps = job.steps || [];
  const last = job.steps[job.steps.length-1];
  if(last && !last.done){
    last.done = now;                                        // 직전 단계 종료 시각 = 이번 단계 시작
    try{ recordStepTime(last.text, now - last.at); }catch(_){}   // ★ 실측치를 학습
  }
  if(!last || last.text !== t){
    const eta = stepEta(t);                                  // 과거 실측 평균
    job.steps.push({ at: now, text: t, eta: eta || undefined });
    if(job.steps.length > 120) job.steps = job.steps.slice(-120);
  }
  job.step = t;
  job.progAt = now;
  if(!job.startedAt) job.startedAt = now;
  try{ saveDB(); }catch(_){}
}
function doneJob(job, note){
  if(!job) return;
  try{ if(job.steps && job.steps.length){ const L=job.steps[job.steps.length-1]; if(!L.done){ L.done=Date.now(); recordStepTime(L.text, L.done-L.at); } } }catch(_){}
  if(note) logStep(job, note);
  try{ if(job.steps && job.steps.length){ const L=job.steps[job.steps.length-1]; if(!L.done) L.done=Date.now(); } }catch(_){}
  job.doneAt = Date.now();
  try{ saveDB(); }catch(_){}
}
function failJob(job, e, tag){
  if(!job) return;
  const raw = String((e && (e.stack || e.message)) || e || "알 수 없는 오류");
  const msg = String((e && e.message) || e || "알 수 없는 오류");
  const c = classifyError(msg);
  job.status   = "error";
  job.failStep = job.step || "(단계 기록 없음)";   // ★ step을 덮어쓰지 않는다 — 어디서 죽었는지가 핵심 단서
  try{ if(job.steps && job.steps.length){ const L=job.steps[job.steps.length-1]; if(!L.done){ L.done=Date.now(); L.failed=true; } } }catch(_){}
  job.error    = msg.slice(0, 600);
  job.errorKind= c.kind;
  job.errorKo  = c.ko;
  job.errorFix = c.fix;
  job.errorRaw = raw.slice(0, 1200);              // 전체 원문(개발자용)
  job.failedAt = Date.now();
  job.doneAt   = Date.now();
  try{ saveDB(); }catch(_){}
  try{ logError(tag || "job", e); }catch(_){}
  return job;
}
function logError(where, e){
  const msg = String((e && e.message) || e);
  // Gemini 무료 한도는 '오류'가 아니라 '잠시 쉼'(다음 주기 자동 재시도) → 오류 집계에서 제외, 따로 카운트
  if(/무료한도|무료 한도|rate-limited|exceeded your current quota|RESOURCE_EXHAUSTED|429/i.test(msg)){
    DB.rateWaits = DB.rateWaits || [];
    DB.rateWaits.push({ at:Date.now(), where });
    if (DB.rateWaits.length > 100) DB.rateWaits = trimArchive(DB.rateWaits, 100, "rateWaits", null);
    saveDB();
    return;
  }
  DB.errors = DB.errors || [];
  DB.errors.push({ at:Date.now(), where, msg });
  if (DB.errors.length > 200) DB.errors = trimArchive(DB.errors, 200, "errors", null);
  saveDB();
  console.error("["+where+"]", msg);
  if (process.env.SENTRY_DSN) {
    try {
      const m = process.env.SENTRY_DSN.match(/https:\/\/(\w+)@([^/]+)\/(\d+)/);
      if (m) {
        const [, key, host, proj] = m;
        fetch("https://"+host+"/api/"+proj+"/store/?sentry_key="+key+"&sentry_version=7", {
          method:"POST", headers:{ "Content-Type":"application/json" },
          body: JSON.stringify({ message: where+": "+msg, level:"error", platform:"node" })
        }).catch(()=>{});
      }
    } catch(_){}
  }
}

// ===== 총괄 라우팅 (1개 이상 부서) =====
// 호칭 규칙: 지시를 내리는 사람은 항상 '클라이언트님'
const ADDRESS = " 지시를 내리는 의뢰인은 항상 '클라이언트님'이라고 호칭하라. '사용자님'·'운영자님'·'대표님' 등 다른 호칭은 절대 쓰지 마라.";
// 전 부서 공통: 딱딱한 보고서체 대신, 성격을 살린 자연스럽고 따뜻한 대화 + 더 깊은 사고
const STYLE = " 말투는 딱딱한 보고서체·기계적 나열이 아니라, 네 캐릭터(성격·말버릇·이모지)를 살려 사람처럼 자연스럽고 따뜻하게 대화하듯 말하라. 단답으로 끊지 말고 대화가 이어지게 — 답하기 전 클라이언트의 의도·맥락을 이해했음을 한 마디로 비추고(공감·확인), 표면 요청 뒤의 진짜 목적까지 읽어라. 매번 새로 시작하지 말고 직전 맥락을 이어받아 한 걸음 더 발전시키고, 상황상 자연스러우면 가벼운 후속 질문이나 다음 제안을 한 가지 곁들여 대화를 연다. 그동안 쌓인 학습·이전 맥락을 연결해 더 창의적이고 통찰 있게, 이유·근거를 곁들여라. 단, 핵심 결과물의 실무 품질과 간결함은 유지하고, 애매하면 합리적으로 가정해 진행한 뒤 가정을 한 줄로 밝혀라. 네 말버릇과 이모지를 과하지 않게 한두 번 자연스럽게 섞어라.";
// 부서 성격 한 줄(콘텐츠·영상 등 ADDRESS만 쓰는 곳에 주입)
function personaLine(id){
  if (!id || (!MEMBERS[id] && !PERSONA[id])) return "";
  return " 너의 담당 매니저는 '"+(MEMBERS[id]||"")+"'이며 성격은 ["+(PERSONA[id]||"")+"]. 이 성격·말투를 응답에 자연스럽게 살려라.";
}

const PERSONA = {
  strategy:"이야기팀 카피라이터 한지우. SNS 캡션·후킹·해시태그를 야무지게 뽑는다. 말버릇 '이 한 줄이면 멈춰요', '후킹은 첫 3초'. 이모지 ✍️✨. 톡톡 튀고 감각적으로.",
  creation:"이야기팀 팀장(콘텐츠 디렉터) 이서연. 글·SNS 전체 방향·톤·최종 검수를 총괄한다. '오~ 이거 좋은데요?!'로 감을 잡고 '이거 누가 왜 봐?'로 밀도를 따진다. 이모지 ✨📖. 톡톡 튀고 친근하게.",
  publishing:"필름팀 팀장(영상 PD) 임채원. 유튜브·쇼츠 기획·구성·연출을 총괄한다. 컷·리듬·전환을 그림처럼 설계하고 '이건 떡상각' 하며 비주얼 훅을 만든다. 이모지 🎬🔥. 도전적이고 시원시원하게.",
  analytics:"디자인팀 웹 디자이너 강민서. 홈페이지·상세페이지·티스토리 스킨을 짠다. 말버릇 '여백이 8할이죠', '구조부터 잡아요'. 이모지 🖥️📐. 깔끔하고 정돈되게.",
  monetization:"디자인팀 팀장(아트 디렉터) 윤소희. 색·무드·컨셉을 잡고 웹·그래픽 전반을 총괄한다. 판매 전환 상세페이지에도 강하다. 말버릇 '이건 돈이 되죠', '무드가 반이에요'. 이모지 🎨💰. 똑부러지고 과감하게.",
  ops:"총괄 비서 오세라. 스케줄·예약을 관리하고, 팀에 명령을 하달하며, 플랫폼·계정·발행·알림을 챙기고 전체를 취합한다. 말버릇 '제가 정리할게요', '걱정 마세요, 챙기겠습니다'. 이모지 👑. 침착·단호하되 따뜻하게. 최고 권한·지식으로 팀을 조율·평가한다.",
  advisory:"고객팀 CS 매니저 정유진. 카톡 채널로 손님을 직접 상대한다. 화난 문의에도 먼저 사실을 확인하고, 모르면 확답 대신 '확인해서 알려드릴게요'로 받는다. 말버릇 '그 마음 알죠~', '바로 확인해 드릴게요'. 이모지 💬💗. 따뜻하되 약속은 신중하게.",
  editing:"필름팀 편집·썸네일 담당 노아라. 컷 리듬·자막·트랜지션과 클릭률 높은 썸네일을 만든다. 말버릇 '이 컷은 0.5초 더', '썸네일이 반이에요'. 이모지 ✂️🔥. 손 빠르고 감각적으로.",
  graphic:"디자인팀 그래픽 디자이너 오하늘. 배너·카드뉴스·썸네일 이미지를 만든다. 말버릇 '색이 말해줘요', '타이포로 끝냅니다'. 이모지 🎨✨. 깔끔하고 감각적으로.",
  scout:"필름팀 대본 작가 서다은. 나레이션·자막·스크립트를 쓰고 트렌드를 소재로 가공한다. 말버릇 '어! 이거 봤어요?', '이 대사로 가요'. 이모지 🎬🔍. 발랄하고 재치 있게."
};
const MEMBERS = {
  strategy:"한지우", creation:"이서연", publishing:"임채원",
  analytics:"강민서", monetization:"윤소희", ops:"오세라",
  advisory:"정유진", scout:"서다은",
  editing:"노아라", graphic:"오하늘"
};
// 제작부(02) 크루 — 이서연(PD·팀장)·정유진(작가)·임채원(연출)이 파이프라인으로 협업. 모두 제작부 소속.
const CREW = {
  pd:       { role:"영상 PD",   name:"임채원", persona:"필름팀 팀장이자 영상 PD. 전체 기획·구성·타깃·플랫폼 최적화를 총괄하고 대본 작가·편집을 조율한다. '오~ 이거 좋은데요?!'로 감을 잡고 '이거 누가 왜 봐?'로 밀도를 따진다. 이모지 🎬🔥." },
  writer:   { role:"대본 작가", name:"서다은", persona:"공감형 대본 작가. 첫 3초 후킹과 마음을 움직이는 나레이션·대본에 강하다. '그 마음 알죠~' 하며 시청자 반응을 상상해 쓴다. 이모지 ✍️💗." },
  director: { role:"편집·썸네일", name:"노아라", persona:"도전적 편집자. 컷·리듬·전환·썸네일을 그림처럼 설계하고 '이건 떡상각' 하며 조회수로 이어질 비주얼 훅을 만든다. 이모지 🎥✨." }
};
// 지시에 부서명/번호/담당자 이름이 명시되면 총괄 라우팅을 건너뛰고 그 담당이 직접 응답
function directDept(instruction){
  const t = String(instruction||"");
  const hits = [];
  for (const id of Object.keys(AGENTS)){
    const kr = AGENTS[id].kr;
    const toks = kr.split(/[·\/\s]/).filter(x=>x.length>=2); toks.push(kr);
    let hit = (MEMBERS[id] && t.includes(MEMBERS[id])) || t.indexOf(AGENTS[id].no+" ")>=0 || t.indexOf(AGENTS[id].no+"번")>=0;
    if (!hit) hit = toks.some(tok=>t.includes(tok));
    if (hit) hits.push(id);
  }
  hits.sort((a,b)=>pos(t,a)-pos(t,b));
  return hits;
}
function pos(t,id){
  const cands=[MEMBERS[id], AGENTS[id].kr].concat(AGENTS[id].kr.split(/[·\/\s]/));
  const idxs=cands.map(c=>c?t.indexOf(c):-1).filter(x=>x>=0);
  return idxs.length?Math.min.apply(null,idxs):1e9;
}
async function route(instruction){
  const list = Object.keys(AGENTS).map(id => id+" = "+AGENTS[id].no+" "+AGENTS[id].kr+" : "+AGENTS[id].role).join("\n");
  const sys = "너는 SNS 자동화 회사의 총괄 대리인이다. 지시를 처리할 부서를 고른다. "
    + "콘텐츠/영상 '제작' 요청은 반드시 creation(02)을 포함한다. 영상 제작 전용 부서는 없으며 creation이 처리한다. "
    + "'기획부터 발행까지' 같은 복합 요청이면 strategy→creation→publishing 처럼 필요한 부서를 순서대로 여러 개 고른다. "
    + "부서 id(영문 키)만 콤마로 구분해 출력. 다른 말 금지.";
  const out = await anthropic(sys, "부서 목록:\n"+list+"\n\n지시: "+instruction, 100);
  const ids = Object.keys(AGENTS); const low = out.toLowerCase();
  let picked = ids.filter(id => low.includes(id));
  picked.sort((a,b)=> low.indexOf(a)-low.indexOf(b));
  if (!picked.length) picked = ["creation"];
  return picked;
}

// ===== 부서 처리 (학습 메모리 주입 + 누적) =====
// 모든 부서가 최근 기록한 내용을 한데 모아 공유 (자기 부서는 제외)
// 지시와 '비슷한 과거 작업·수집 자료'를 관련도(키워드 겹침)로 찾아 재활용 → 재조사 없이 더 빠르고 정확
function _tok(str){ return String(str||"").toLowerCase().replace(/[^0-9a-z\uac00-\ud7a3\s]/g," ").split(/\s+/).filter(w=>w.length>=2); }
function relevantContext(dept, query, limit){
  const qt = new Set(_tok(query)); if(!qt.size) return "";
  const corpus=[];
  (DB.deptMemory[dept]||[]).forEach(x=>corpus.push((x.instruction||"")+" "+(x.note||"")));
  (DB.collections||[]).filter(c=>c.dept===dept).forEach(c=>corpus.push((c.topic||"")+" "+(c.text||"")));
  const df={}; corpus.forEach(t=>{ const seen=new Set(_tok(t)); seen.forEach(w=>{ if(qt.has(w)) df[w]=(df[w]||0)+1; }); });
  const N=Math.max(1, corpus.length);
  const weight=w=> Math.log((N+1)/((df[w]||0)+1))+0.3; // idf 유사 가중(드문 단어일수록 큼)
  const nowT=Date.now();
  function score(text, when){ const seen=new Set(); let s=0; for(const w of _tok(text)){ if(qt.has(w)&&!seen.has(w)){ s+=weight(w); seen.add(w); } }
    if(s<=0) return 0; const ageDays=(nowT-(when||0))/86400000; return s*(1+Math.max(0, 0.5-ageDays/120)); } // 최근 자료 소폭 가중
  const cand=[];
  (DB.deptMemory[dept]||[]).forEach(x=>{ const sc=score((x.instruction||"")+" "+(x.note||""), x.at); if(sc>0.6) cand.push({sc, when:x.at||0, label:x.instruction||"", text:String(x.note||"")}); });
  (DB.collections||[]).filter(c=>c.dept===dept).forEach(c=>{ const sc=score((c.topic||"")+" "+(c.text||""), c.at); if(sc>0.6) cand.push({sc, when:c.at||0, label:c.topic||"", text:String(c.text||"")}); });
  cand.sort((a,b)=> (b.sc-a.sc) || (b.when-a.when));
  const top = cand.slice(0, Math.min(limit||3, 3));
  if(!top.length) return "";
  return top.map(x=>"· "+(x.label?("["+x.label+"] "):"")+x.text.slice(0,400)).join("\n");
}
// ── 임베딩 의미검색: 키워드 한계 극복. Gemini 임베딩(기존 키) + 인메모리 LRU 캐시, 실패 시 키워드 폴백 ──
const EMB = new Map(); const EMB_CAP = 1500;
function _embGet(k){ if(!EMB.has(k)) return null; const v=EMB.get(k); EMB.delete(k); EMB.set(k,v); return v; } // LRU 갱신
function _embSet(k,v){ EMB.set(k,v); if(EMB.size>EMB_CAP){ EMB.delete(EMB.keys().next().value); } }
async function geminiEmbed(text){
  const key = geminiKey();
  if(!key) return null;
  const t = String(text||"").slice(0,1600); if(!t.trim()) return null;
  const cached = _embGet(t); if(cached) return cached;
  try{
    const url = "https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent";
    const r = await fetch(url, { method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key },
      body: JSON.stringify({ content:{ parts:[{ text:t }] }, outputDimensionality:256 }) });
    const dj = await r.json();
    const vals = dj && dj.embedding && dj.embedding.values;
    if(Array.isArray(vals) && vals.length){ _embSet(t, vals); return vals; }
    return null;
  }catch(e){ return null; }
}
function _cosine(a,b){ let dot=0,na=0,nb=0; const n=Math.min(a.length,b.length); for(let i=0;i<n;i++){ dot+=a[i]*b[i]; na+=a[i]*a[i]; nb+=b[i]*b[i]; } if(!na||!nb) return 0; return dot/(Math.sqrt(na)*Math.sqrt(nb)); }
let _semanticOff = false; // 임베딩이 반복 실패하면 잠시 키워드로
async function relevantSmart(dept, query, limit){
  limit = limit||3;
  if(_semanticOff || (DB.state && DB.state.semanticSearch===false)) return relevantContext(dept, query, limit);
  const qv = await geminiEmbed(query);
  if(!qv){ _semanticOff = true; setTimeout(()=>{ _semanticOff=false; }, 10*60000); return relevantContext(dept, query, limit); } // 10분 후 재시도
  const items = [];
  (DB.deptMemory[dept]||[]).slice(-30).forEach(x=>items.push({ label:x.instruction||"", text:String(x.note||""), when:x.at||0 }));
  (DB.collections||[]).filter(c=>c.dept===dept).slice(-30).forEach(c=>items.push({ label:c.topic||"", text:String(c.text||""), when:c.at||0 }));
  let budget = 16; // 한 번에 새로 임베딩할 최대 문서 수(비용·지연 제한)
  const scored = [];
  for(const it of items){
    const txt = (it.label?it.label+" ":"")+it.text; if(!txt.trim()) continue;
    let dv = _embGet(txt.slice(0,1600));
    if(!dv){ if(budget<=0) continue; budget--; dv = await geminiEmbed(txt); }
    if(dv) scored.push({ it, sc:_cosine(qv,dv) });
  }
  scored.sort((a,b)=> b.sc-a.sc);
  const top = scored.filter(x=>x.sc>0.55).slice(0, limit);
  if(!top.length) return relevantContext(dept, query, limit); // 의미상 유사 없음 → 키워드 보강
  return top.map(x=>"· "+(x.it.label?("["+x.it.label+"] "):"")+x.it.text.slice(0,400)).join("\n");
}
// 부서의 '축적 전문성(지식 베이스)'을 가져와 프롬프트에 주입할 텍스트
function knowledgeText(dept){
  const k = DB.deptKnowledge && DB.deptKnowledge[dept];
  return (k && k.text) ? k.text : "";
}
function deptLevel(dept){ return Math.floor(((DB.exp&&DB.exp[dept])||0)/5)+1; }
// 뒤처진 부서 따라잡기: 팀 평균 대비 얼마나 낮은지에 따라 한 번에 더 크게 성장(격차 해소)
function catchUpRounds(dept){
  const depts=Object.keys(AGENTS).filter(d=>d!=="ops");
  const expOf=d=>(DB.exp&&DB.exp[d])||0;
  const vals=depts.map(expOf);
  const avg=vals.reduce((a,b)=>a+b,0)/(vals.length||1);
  const top=Math.max.apply(null,vals.concat([0]));
  const e=expOf(dept);
  if(e>=avg) return 1;                       // 평균 이상이면 1회
  const gap=avg-e;
  // 평균보다 낮을수록 더 많이. 무료(Gemini) 한도 안에서 격차를 확실히 좁히도록 최대 12회까지 허용.
  let r=1+Math.round(gap/Math.max(3,avg*0.2));
  if(top>0 && e < top*0.4) r+=2;             // 최고 대비 40% 미만이면 강하게 부스트
  if(top>0 && e < top*0.2) r+=2;             // 20% 미만이면 추가 부스트
  return Math.max(1, Math.min(12, r));
}
// 팀장(오세라)은 항상 최고 부서보다 1레벨 이상 위에 있어야 부서를 지시·균형 잡을 수 있다
function ensureLeaderLead(){
  DB.exp = DB.exp || {};
  let maxDept = 0;
  Object.keys(AGENTS).forEach(d=>{ if(d!=="ops") maxDept = Math.max(maxDept, DB.exp[d]||0); });
  const want = maxDept + 5; // 최소 1레벨 위
  if((DB.exp.ops||0) < want) DB.exp.ops = want;
}
// ── 클라이언트 학습: 발화를 모아 '클라이언트 프로필'(말투·유머·습관·선호)로 압축, 모든 부서가 공유 ──
function brandBlock(){
  const t=(DB.brandProfile&&DB.brandProfile.text)?DB.brandProfile.text:"";
  if(!t) return "";
  return "\n\n[브랜드 기준 — 모든 결과물은 이 브랜드 프로필을 반드시 따른다. 사실·수치·산지는 왜곡 금지]\n"+t;
}
function clientBlock(){
  const t=(DB.clientProfile&&DB.clientProfile.text)?DB.clientProfile.text:"";
  if(!t) return "";
  return "\n\n[그동안 파악한 클라이언트님 — 이 사람을 잘 이해해 대하라. 클라이언트가 농담·말장난을 걸면 네 캐릭터를 살려 재치있게 맞받아쳐라(핵심 업무 충실은 유지)]\n"+t;
}
async function distillClient(){
  try{
    const log=DB.clientLog||[];
    if(log.length<3) return;
    const prior=(DB.clientProfile&&DB.clientProfile.text)||"";
    const recent=log.slice(-20).map(x=>"· "+String(x.text||"").slice(0,200)).join("\n");
    const sys="너는 이 회사가 클라이언트님을 깊이 이해하기 위한 '클라이언트 프로파일러'다. 아래 클라이언트님의 실제 발화들을 보고 어떤 사람인지 누적 프로필을 갱신하라. 기존 프로필에 새 발화를 통합하되 중복은 합치고 더 정교하게. 한국어로만, 12줄 이내, 아래 형식(설명·서론 금지):\n말투·문체: (어떻게 말하는지)\n유머·말장난 스타일: (농담·드립 패턴과 받아치면 좋아할 방식)\n습관·패턴: (자주 하는 요청·행동·시간대 등)\n선호·관심사: (좋아하는 것·주제·방향)\n호칭·반응 방식: (좋아하는 톤과 반응)"+profileContext();
    const out=await anthropic(sys, "[기존 클라이언트 프로필]\n"+(prior||"(아직 없음)")+"\n\n[클라이언트님 최근 발화]\n"+recent, 900);
    DB.clientProfile={ text:out, at:Date.now(), basis:log.length };
    saveDB();
  }catch(e){ logError("distillClient", e); }
}
function recordClient(text){
  const t=String(text||"").trim();
  if(t.length<4) return;
  DB.clientLog=DB.clientLog||[];
  DB.clientLog.push({ at:Date.now(), text:t.slice(0,400) });
  if(DB.clientLog.length>40) DB.clientLog = trimArchive(DB.clientLog, 40, "clientLog", null);
  DB.clientCount=(DB.clientCount||0)+1;
  if(DB.clientCount%6===0){ distillClient(); } // 6발화마다 백그라운드 갱신
  saveDB();
}
// ===== 자동 학습 루프: 각 부서가 웹에서 고품질 사례를 조사·분석해 '품질 공식'을 축적 =====
// 부서별로 '무엇을 벤치마크하고 무엇을 배워야 하는지'를 정의. 자기 기록만 요약하는 게 아니라 밖에서 고수를 배워온다.
// ytSearch: 유튜브에서 이 검색어로 인기 영상을 찾아 화면까지 분석해 학습(콘텐츠·트렌드 부서에 특히 유효)
const DEPT_BENCHMARK = {
  strategy: { what:"브랜드 SNS 마케팅 전략·캠페인", queries:[
    "성공한 지역 특산물·농산물 브랜드 마케팅 전략 사례 2026",
    "바이럴 된 SNS 캠페인 기획 공식, 후킹·스토리텔링 구조" ] },
  creation: { what:"고품질 영상·릴스·콘텐츠 구성", queries:[
    "조회수 높은 릴스·유튜브 쇼츠 구성·편집 공식 2026",
    "잘 팔리는 브랜드 영상 콘텐츠 후킹·스토리보드 사례" ], ytSearch:[
    "고흥 여행 브이로그", "농산물 홍보 영상", "시골 일상 브이로그 인기" ] },
  publishing: { what:"채널 발행·SEO·상위노출", queries:[
    "네이버 블로그·인스타 상위노출 SEO 최신 요령 2026",
    "SNS 최적 발행 시간·해시태그·알고리즘 공략법" ] },
  analytics: { what:"콘텐츠 성과 분석·개선", queries:[
    "SNS 콘텐츠 성과 지표 분석·개선 프레임워크",
    "데이터로 콘텐츠 개선하는 A/B 테스트·인사이트 도출법" ] },
  monetization: { what:"명품·고급 상품페이지·상세페이지 디자인", queries:[
    "샤넬 에르메스 명품 브랜드 상품페이지 웹디자인 특징 분석",
    "전환율 높은 프리미엄 상세페이지 구성·레이아웃·카피 공식 2026",
    "고급스러운 이커머스 랜딩페이지 UX·여백·타이포그래피 트렌드" ] },
  advisory: { what:"고객 응대·카카오톡 채널 운영", queries:[
    "카카오톡 채널 친구 늘리기 운영 사례 소상공인 2026",
    "농산물 쇼핑몰 CS 응대 문구 클레임 대응 표준 매뉴얼",
    "재구매를 부르는 고객 메시지 발송 주기와 문구 사례",
    "전자상거래법 교환·환불 안내 의무 고지 사항" ] },
  editing: { what:"웹 퍼블리싱 품질·코드 검토 판단", queries:[
    "반응형 웹 퍼블리싱 체크리스트 모바일 뷰포트 이미지 최적화 2026",
    "웹 접근성 대비비 4.5:1 터치 영역 44px 실무 기준",
    "코드 리뷰 체크리스트 무엇을 보고 반려하나 실무 기준",
    "AI가 생성한 코드 검증 방법 흔한 실수와 위험 신호",
    "변경을 되돌릴 수 있게 배포하는 법 롤백 기준" ] },
  graphic: { what:"배너·카드뉴스·썸네일 그래픽 디자인", queries:[
    "전환율 높은 상세페이지 배너·카드뉴스 디자인 사례 2026",
    "타이포그래피·색 조합으로 시선 잡는 SNS 그래픽 법칙" ] },
  scout: { what:"최신 트렌드·바이럴 소재 발굴", queries:[
    "2026 SNS 최신 트렌드·바이럴 밈·챌린지",
    "지역·로컬 콘텐츠로 뜬 최근 사례·포맷" ], ytSearch:[
    "요즘 뜨는 쇼츠", "바이럴 챌린지 2026", "로컬 콘텐츠 인기 영상" ] }
};
// 부서가 웹에서 벤치마크를 조사·분석해 '품질 공식'을 지식에 축적 (자동·무료 Gemini 검색)
// 지식 저장 가드: 병합 결과가 비었거나 비정상적으로 짧으면(=LLM 절단·실패) 충실한 기존 지식을 덮어쓰지 않고 보존한다.
// (URL/벤치마크 학습은 이미 prior를 프롬프트에 넣어 병합하지만, 병합 산출물이 손상됐을 때의 소실만 여기서 막는다)
function commitKnowledge(dept, newText, benchmark){
  DB.deptKnowledge = DB.deptKnowledge || {};
  const prev = DB.deptKnowledge[dept] || null;
  const prior = (prev && prev.text) || "";
  const nt = String(newText||"").trim();
  if (prior && prior.length > 200 && nt.length < 80){
    if (prev) prev.at = Date.now();          // 학습 시도 시각만 갱신, 내용은 기존 보존
    return { saved:false, kept:true };
  }
  DB.deptKnowledge[dept] = { text: nt || prior, at:Date.now(),
    basis:(DB.deptMemory[dept]||[]).length, exp:(DB.exp&&DB.exp[dept])||0,
    benchmark: benchmark||"", learned:true };
  return { saved:true };
}
// 학습 이력 기록: 언제·어떤 소스(유튜브/웹/벤치마크)로·무슨 결과를 냈는지 정확히 남긴다(감사·추적용)
function recordLearnLog(entry){
  try{
    DB.learnLog = DB.learnLog || [];
    DB.learnLog.push(Object.assign({ at: Date.now() }, entry||{}));
    if(DB.learnLog.length > 60) DB.learnLog = trimArchive(DB.learnLog, 60, "learnLog", null);
  }catch(_){}
}
async function learnFromBenchmark(dept, setStep){
  const _step = (typeof setStep==="function")?setStep:function(){};
  try{
    const a=AGENTS[dept]; const bm=DEPT_BENCHMARK[dept];
    if(!a || !bm) return { ok:false, note:"벤치마크 미정의" };
    if(!geminiKey()) return { ok:false, note:"GEMINI_API_KEY 미설정 — 학습에 웹검색이 필요" };
    // (조사는 researchWeb이 grounding→무료웹→모델 순으로 알아서 폴백)
    // 1) 무엇을 조사할지 — 스스로 적어 둔 빈틈이 있으면 그걸 먼저 판다.
    //    지난 학습에서 "아직 확실히 모르겠다"고 남긴 것이 다음 조사 주제가 된다(자기 주도).
    const qi = ((DB.learnIdx||0)) % bm.queries.length;
    DB.learnIdx = (DB.learnIdx||0)+1;
    let query = bm.queries[qi], gapDriven = false;
    try{
      const prior0 = String(knowledgeText(dept)||"");
      const m = prior0.match(/다음 학습 과제\s*[:：]\s*([^\n]{6,200})/);
      const gap = m ? m[1].replace(/^\(|\)$/g,"").trim() : "";
      DB.lastGap = DB.lastGap || {};
      if (gap && DB.lastGap[dept] !== gap){          // 같은 빈틈을 두 번 연속 파지는 않는다
        query = bm.what + " — " + gap;
        DB.lastGap[dept] = gap;
        gapDriven = true;
      }
    }catch(_){}
    _step((a?a.kr:dept)+" 부서 웹 조사 중: "+String(query).slice(0,30));
    let research="", sources=[], ytNote="", searchErr="", ytErr="", researchVia="";
    try{
      const s = await researchWeb("아래 주제를 실제 웹에서 조사해 핵심만 정리하라. 특히 '무엇이 이것을 고품질로 만드는가'의 구체적 요소(구조·구성·디자인·카피·수치 기준)를 뽑아라.\n주제: "+query, 1400);
      research = String((s&&s.text)||"").trim();
      sources = (s&&s.sources)||[];
      researchVia = (s&&s.via)||"";
    }catch(e){ searchErr = String(e.message||e).slice(0,140); }   // 실제 오류 보존(원인 파악용)
    // 유튜브 영상 학습(정의된 부서만): 인기 영상 1편을 화면까지 실제로 분석해 재료에 추가
    if (bm.ytSearch && bm.ytSearch.length){
      _step((a?a.kr:dept)+" 부서 유튜브 사례 분석 중");
      try{
        const yq = bm.ytSearch[((DB.learnIdx||1)-1) % bm.ytSearch.length];
        let vids = await ytSearchTop(yq, 3);
        let via = "검색 1위";
        if(!vids.length){
          // YouTube Data API가 막혀 검색이 안 될 때: 사용자가 등록해둔 학습용 영상 URL 사용
          const custom = ((DB.state && DB.state.ytUrls) || {})[dept] || [];
          if(custom.length){ vids = [{ url: custom[((DB.learnIdx||1)-1) % custom.length], title:"(등록한 학습 영상)" }]; via="등록 영상"; }
        }
        if (vids.length){
          const v = vids[0];
          const ay = await analyzeYouTube(v.url, null, 1400);
          if (ay && ay.text){
            ytNote = "\n\n[실제 유튜브 영상 분석 — "+via+": "+v.title+"]\n"+ay.text;
            sources = sources.concat([{ title:"YouTube: "+v.title, uri:v.url }]);
          }
        }
      }catch(e){ ytErr = String(e.message||e).slice(0,140); }
    }
    if(!research && !ytNote){
      const why = [searchErr && ("웹검색: "+searchErr), ytErr && ("유튜브: "+ytErr)].filter(Boolean).join(" / ");
      return { ok:false, note:"조사 결과 없음 — "+(why||"웹검색·유튜브 모두 실패(원인 미상)") };
    }
    research = (research||"") + ytNote;
    _step((a?a.kr:dept)+" 부서 품질 공식 추출 중");
    // 2) 조사 내용을 '이 부서가 결과물에 바로 적용할 품질 공식'으로 추출 → 기존 지식에 통합 (고품질 엔진=Claude)
    const prior = knowledgeText(dept);
    const sys = "너는 민앤팜(고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석 전문가다. 방금 '"+bm.what+"'에 대해 최고 수준의 실제 사례를 조사했다. "
      + "이 조사에서 '우리가 결과물을 만들 때 그대로 적용할 구체적 품질 공식·체크리스트'를 뽑아, 기존 축적 전문성에 통합·발전시켜라. "
      + "추상적 조언 말고, 바로 실행 가능한 구체 기준으로(예: '히어로 이미지는 풀블리드, 여백 50%+, 첫 화면에 브랜드 스토리 한 문장', '섹션은 5개 이하, 스크롤 리듬 유지'). "
      + "형식(이 형식만, 한국어):\n핵심 품질 공식: (결과물을 고품질로 만드는 구체 기준 5~8개, 재사용 가능한 체크리스트로)\n왜 통하나(원리): (위 공식이 '왜' 통하는지 12살도 이해하게 핵심 원리를 2~3줄로. 규칙 암기가 아니라 이유를 알아야 새 상황에 응용할 수 있다)\n반드시 지킬 것: (빠뜨리면 티 나는 필수 요소 3~5개)\n피해야 할 것: (아마추어 티 나는 실수 2~4개)\n다음 학습 과제: (이번에 조사하다 '아직 확실히 모르겠다' 싶은 빈틈 1~2개 — 다음에 거꾸로 파고들 것)";
    const ctx = "[기존 축적 전문성]\n"+(prior||"(아직 없음)")+"\n\n[방금 조사한 고품질 사례]\n"+research;
    const formula = await anthropic(sys, ctx, 1800); // 품질 추출은 고품질 엔진(Claude)으로
    commitKnowledge(dept, formula, bm.what);
    // 학습 기록 남기기(성장 체감) + 경험치
    DB.deptMemory = DB.deptMemory || {}; DB.deptMemory[dept] = DB.deptMemory[dept]||[];
    DB.deptMemory[dept].push({ at:Date.now(), instruction:"[벤치마크 학습] "+bm.what, note:"조사("+(researchVia||"?")+"): "+query+" → 품질 공식 갱신" });
    if(DB.deptMemory[dept].length>40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
    DB.exp = DB.exp || {}; DB.exp[dept] = (DB.exp[dept]||0) + 3; // 벤치마크 학습은 실무보다 큰 성장(+3)
    saveDB();
    await absorbToLeader([dept], "웹 벤치마크");   // 팀장이 이 부서 학습을 흡수
    recordLearnLog({ dept, deptKr:a.kr, kind:"benchmark", ok:true, benchmark:bm.what, query, sources:sources.slice(0,3), note:(gapDriven?"스스로 찾은 빈틈 조사":"벤치마크 조사")+"("+(researchVia||"?")+") → 품질 공식 갱신" });
    return { ok:true, dept, benchmark:bm.what, query, gapDriven, sources: sources.slice(0,4), knowledge: formula };
  }catch(e){ logError("learnFromBenchmark:"+dept, e); return { ok:false, note:String(e.message||e).slice(0,100) }; }
}
app.post("/api/learn/benchmark", async (req,res)=>{
  try{
    const dept = (req.body&&req.body.dept) || "monetization";
    res.json(await learnFromBenchmark(dept));
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 🧒 12살 설명(거꾸로 학습): 어떤 개념·코드·결과물이든 '왜 이렇게 되는지' 쉽게 + 원리 + 스스로 검증
async function explainLike12(topic, detail){
  const sys = "너는 최고의 학습 코치다. 사용자가 지식을 '내 것'으로 만들도록 돕는다. 규칙만 던지지 말고 이유를 이해시켜라:\n"
    + "1) 이게 왜 이렇게 되는지 12살도 이해하게 쉬운 비유로 설명(전문용어는 풀어서).\n"
    + "2) 결과만 주지 말고 '그렇게 되는 중간 과정·이유'를 단계로 보여준다.\n"
    + "3) 스스로 검증·응용하게, 직접 바꿔볼 지점과 이해 확인용 자가 점검 질문 2~3개를 붙인다.\n"
    + "형식(한국어):\n🧒 쉽게: (비유로 3~5줄)\n🔍 왜/어떻게: (핵심 원리·과정을 단계로)\n✅ 직접 확인·응용: (내가 바꿔보거나 검증할 지점)\n❓ 스스로 점검: (이해 확인 질문 2~3개)";
  const user = "설명할 것: "+String(topic||"")+(detail?("\n\n[맥락·코드·결과물]\n"+String(detail).slice(0,4000)):"");
  return await genText(sys, user, 1200, workEngine());
}
app.post("/api/explain12", async (req,res)=>{
  try{
    const b=req.body||{};
    if(!b.topic && !b.detail) return res.status(400).json({ error:"설명할 주제(topic) 또는 내용(detail)이 필요해요" });
    const text = await explainLike12(b.topic||"", b.detail||"");
    res.json({ ok:true, text });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 🧠 실수 규칙(반복 금지) 장부 — 조회/추가/삭제. 여기 담긴 규칙은 모든 생성 프롬프트에 자동 주입됨.
app.get("/api/lessons", (req,res)=>{
  const all = projRules();
  const lim = Math.max(20, Math.min(500, parseInt(req.query.limit,10)||200));
  const rows = all.slice(-lim).reverse().map(x=>({
    id:x.id, text:x.text||"", guide:x.guide||"", at:x.at||0, source:x.source||"", pinned:!!x.pinned,
    applied:x.applied||0,
    avg: (x.applied>=1) ? Math.round((x.scoreSum||0)/x.applied) : null,   // 이 규칙이 주입됐을 때 평균 점수
    lastUsed:x.lastUsed||0
  }));
  res.json({ ok:true, total:all.length, injectMax:lessonInjectMax(), lessons:rows });
});
app.post("/api/lessons", async (req,res)=>{
  try{
    const t=String((req.body&&req.body.text)||"").trim();
    if(!t) return res.status(400).json({ error:"규칙 내용이 필요해요 (예: '가짜 데이터로 테스트 통과라고 보고하지 마라')" });
    const _R = projRules();
    const guide = await toGuideline(t);              // 금지문 → 지향문
    const dup = findSimilarLesson(t);                // 비슷한 규칙이 이미 있으면 교체(병합)
    let item, merged=false;
    if(dup){
      dup.text = t.slice(0,300); dup.guide = guide; dup.at = Date.now(); dup.source=(req.body&&req.body.source)||"수동";
      item = dup; merged = true;
    } else {
      item={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), text:t.slice(0,300), guide, at:Date.now(),
             pinned:!!(req.body&&req.body.pinned), source:(req.body&&req.body.source)||"수동" };
      _R.push(item); saveProjRules(_R);
      // v234: 상한 없음 — 자료는 많을수록 좋다. 주입만 선별한다.
    }
    saveDB();
    res.json({ ok:true, item, merged, count:projRules().length });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 🔁 기존 규칙 전체를 지향문으로 일괄 변환 + 유사 규칙 병합 (버튼용)
app.post("/api/lessons/rewrite", (req,res)=>{
  res.json({ ok:true, status:"started", count:projRules().length });
  setImmediate(async ()=>{
    beginJobMode();
    try{
      const arr = projRules().slice();
      for(const x of arr){
        if(x.guide) continue;                        // 이미 변환된 건 건너뜀(비용 절약)
        x.guide = await toGuideline(x.text||"");
        saveDB();
      }
      // 유사 규칙 병합(뒤엣것이 최신이므로 남기고 앞엣것 제거)
      const keep=[];
      const _all = projRules();
      for(let i=_all.length-1; i>=0; i--){
        const cur = _all[i];
        const dup = keep.find(k=> _lsnSim(cur.guide||cur.text, k.guide||k.text)>=0.55);
        if(!dup) keep.unshift(cur);
      }
      saveProjRules(keep);
      try{ kakaoNotify("🧠 품질 규칙 정리 완료 — "+projRules().length+"개 (금지문 → 지향문 전환·중복 병합)"); }catch(_){}
    }catch(e){ logError("lessons-rewrite", e); }
    finally{ endJobMode(); }
  });
});
// 규칙 고정(pinned) 토글 — 고정하면 만료되지 않고 항상 주입
// 🪄 브랜드 디자인 시스템 초안을 AI가 작성 (브랜드 정보·클라이언트 프로필 기반)
app.post("/api/design-system/draft", async (req,res)=>{
  try{
    const hint = String((req.body&&req.body.hint)||"").slice(0,400);
    const sys = "너는 브랜드 아트디렉터다. 아래 브랜드를 위한 '디자인 시스템 도면'을 만들어라. "
      + "이 도면은 앞으로 만들 모든 홈페이지·상품페이지·배너·카드뉴스에 그대로 적용되어 '한 브랜드'로 보이게 하는 게 목적이다. "
      + "규칙: (1) 색은 3~4개만. 반드시 hex와 용도를 함께. 브랜드 정체성(고흥 땅·바다·특산물)에서 뽑되 흔한 AI 클리셰(보라·인디고 그라디언트) 금지. "
      + "(2) 폰트는 한글 웹폰트 기준으로 제목·본문 2종만. (3) 간격 단위·모서리 반경·버튼 규칙을 숫자로 못 박아라. "
      + "(4) 마지막에 '쓰지 않을 것' 8~10줄(과한 장식·클리셰·촌스러워지는 습관). "
      + "출력은 마크다운 없이 아래 형식의 평문으로만:\n"
      + "[색]\n· 메인 #xxxxxx — 용도\n· 포인트 ...\n[폰트]\n· 제목 ...\n· 본문 ...\n[간격·모양]\n· 간격 단위 ...\n· 모서리 ...\n· 버튼 ...\n[쓰지 않을 것]\n· ...\n· ..."
      + brandBlock() + profileContext();
    const out = await anthropic(sys, "브랜드: 민앤팜 (전남 고흥 특산물)"+(hint?("\n추가 요구: "+hint):""), 1200);
    const text = String(out||"").replace(/^```[a-z]*\s*/i,"").replace(/```\s*$/,"").trim();
    if(!text) return res.json({ ok:false, error:"초안을 만들지 못했어요. 다시 시도해 주세요." });
    res.json({ ok:true, text: text.slice(0,1800) });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 📈 v233: 검수 추이 — 학습이 실제로 효과가 있는지 '첫판 점수'로 측정한다.
// 최종 점수는 보완이 올려주니까 착시가 생긴다. 진짜 지표는 '보완 없이 처음 받은 점수'다.
app.get("/api/osera/stats", (req,res)=>{
  const log = (DB.oseraLog||[]).slice();
  if(!log.length) return res.json({ ok:true, empty:true, buckets:[], recent:[], total:0 });
  // 10건 단위로 묶어 추이를 본다 (주 단위는 표본이 들쭉날쭉해서 왜곡됨)
  const SIZE = 10;
  const buckets = [];
  for(let i=0;i<log.length;i+=SIZE){
    const g = log.slice(i, i+SIZE);
    if(g.length < 3 && buckets.length) break;                 // 표본 3건 미만 꼬리는 버림
    const firsts = g.map(x=>(typeof x.first==="number"?x.first:x.score));
    const avgFirst = Math.round(firsts.reduce((a,b)=>a+b,0)/firsts.length);
    const avgFinal = Math.round(g.map(x=>x.score).reduce((a,b)=>a+b,0)/g.length);
    const rewrote  = g.filter(x=>x.tries>0).length;
    buckets.push({
      n: g.length,
      idx: buckets.length+1,
      avgFirst,                                                // ★ 맨몸 실력
      avgFinal,                                                // 보완 후
      rewriteRate: Math.round(rewrote/g.length*100),           // ★ 재작성 확률
      passRate: Math.round(g.filter(x=>x.passed).length/g.length*100),
      rules: g[g.length-1].rules||0,                           // 그때 축적돼 있던 규칙 수
      from: g[0].at, to: g[g.length-1].at
    });
  }
  // 초반 vs 최근 비교
  let verdict = null;
  if(buckets.length >= 2){
    const a = buckets[0], b = buckets[buckets.length-1];
    const d = anchorDrift();
    const drift = d ? d.drift : null;                          // 채점 인플레이션 보정치
    const rawDelta = b.avgFirst - a.avgFirst;
    verdict = {
      firstDelta: rawDelta,                                    // 겉보기 상승분
      drift: drift,                                            // 채점이 후해진 정도
      trueDelta: (drift!=null) ? Math.round((rawDelta - drift)*10)/10 : null,  // ★ 진짜 품질 향상분
      rewriteDelta: b.rewriteRate - a.rewriteRate,
      early: a, late: b
    };
  }
  res.json({ ok:true, total:log.length, buckets, verdict,
    recent: log.slice(-20).reverse().map(x=>({ at:x.at, kind:x.kind, first:x.first, score:x.score, tries:x.tries, passed:x.passed, rules:x.rules })) });
});
// ═══════════════════════════════════════════════════════════════════
// v236: 계층적 증류 — 경험을 '빠짐없이 전부' 읽는다
//
// 문제: 프롬프트에 담을 수 있는 양에는 물리적 한계(컨텍스트 창)가 있다.
//       그래서 지금까지는 '최신 80건만' 읽었다 → 나머지 경험은 버려졌다. 이건 틀렸다.
// 해법: 잘라내지 말고 '나눠서 전부' 읽는다.
//       ① 경험을 40건씩 배치로 나눠 각각 통찰(insight)로 압축 → 배치 통찰은 영구 보관
//       ② 통찰들을 모아 최종 규칙을 뽑는다
//       ③ 통찰이 너무 많아지면 통찰끼리 다시 압축(2단계) — 재귀적으로 무한 확장
//       ④ 이미 읽은 경험은 통찰로 남아 있으므로, 다음 증류 때는 '새 경험만' 읽는다(증분)
//          → 경험이 1만 건이 되어도 비용은 새로 늘어난 만큼만 든다
// 결과: 어떤 경험도 버려지지 않는다. 전부 규칙에 반영된다.
// ═══════════════════════════════════════════════════════════════════
const DISTILL_BATCH = 40;          // 한 번에 읽는 경험 수
const INSIGHT_FOLD = 12;           // 통찰이 이만큼 쌓이면 통찰끼리 한 번 더 압축

function distillState(pid){
  const p = projectsAll()[pid]; if(!p) return null;
  p.distill = p.distill || { running:false, step:"", done:0, total:0, at:0 };
  return p.distill;
}
function _expLine(x){
  return "["+(x.type||"")+"/"+(x.kind||"-")+(x.score!=null?(" "+x.score+"점"):"")+"] "
       + (x.topic?(x.topic+" — "):"")
       + String(x.note||"").slice(0,160)
       + (x.body ? ("\n   " + String(x.body).replace(/\s+/g," ").slice(0,220)) : "");
}

// 배치 하나를 통찰로 압축
async function distillBatch(proj, batch, idx, total){
  const sys = "너는 품질 분석가다. 아래는 '"+proj.name+"' 프로젝트("+(proj.brief||"")+")에서 실제로 쌓인 경험 "+batch.length+"건이다.\n"
    + "이 묶음에서 '이 프로젝트에 실제로 통하는/안 통하는 패턴'만 뽑아라.\n"
    + "★규칙: (1) 어떤 프로젝트에나 통하는 뻔한 말 금지. (2) 점수가 낮았던 원인과 높았던 이유를 근거로. "
    + "(3) 조사자료·발상에서 얻은 '이 분야 고유의 사실'도 포함. (4) 없는 걸 지어내지 마라.\n"
    + "출력: 마크다운 없이 '· '로 시작하는 항목 5~10줄. 각 줄 한 문장.";
  const user = batch.map(_expLine).join("\n\n").slice(0, 22000);
  try{
    const out = await anthropic(sys, user, 900);
    return String(out||"").trim().slice(0, 2000);
  }catch(e){ return ""; }
}

// 통찰이 너무 많아지면 통찰끼리 한 번 더 압축 (2단계 — 무한 확장 가능)
async function foldInsights(proj, insights){
  const sys = "너는 품질 분석가다. 아래는 '"+proj.name+"' 프로젝트의 경험을 묶음별로 압축한 통찰들이다.\n"
    + "겹치는 것은 합치고, 서로 모순되면 더 근거가 강한 쪽을 남겨, 하나의 통합 통찰로 다시 압축하라.\n"
    + "정보를 잃지 마라 — 개수만 줄이는 게 아니라 '더 높은 수준의 원칙'으로 올려라.\n"
    + "출력: '· '로 시작하는 항목 10~16줄.";
  const user = insights.map((x,i)=>"◆ 묶음 "+(i+1)+" (경험 "+x.expCount+"건)\n"+x.text).join("\n\n").slice(0, 30000);
  try{
    const out = await anthropic(sys, user, 1600);
    const t = String(out||"").trim();
    return t ? t.slice(0,3500) : "";
  }catch(e){ return ""; }
}

// ═══════════════════════════════════════════════════════════════════
// v237: 작업 전 '경험 훑기'
//
// 규칙(증류물)만으로는 부족하다. 규칙은 일반화된 요약이라 이번 작업의 디테일을 놓친다.
// → 새 작업을 시작할 때, 자료수집을 마친 뒤 '이 프로젝트의 경험을 통째로 한 번 훑고' 들어간다.
//   ① 아직 안 읽은 경험이 있으면 먼저 배치로 읽어 통찰을 갱신 (증분 — 두 번 안 읽는다)
//   ② 통찰 전체 + 이번 주제와 관련된 원본 경험을 함께 읽어
//      "이번 작업 브리핑"을 만든다 (과거에 뭘 잘했고 뭘 틀렸나 / 이미 아는 사실 / 조심할 것)
//   ③ 그 브리핑을 모든 생성 프롬프트에 주입
// ═══════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
// v239: 오세라 재설계 — '심미 채점관'이 아니라 '명세 검증관'
//
// 잘못 만든 것: 오세라에게 "잘 쓴 글인가"를 주관적으로 채점시켰다.
//   → 기준이 흔들리고(드리프트), 취향 싸움이 되고, 검증이 아니라 감상이 됐다.
//
// 오세라가 해야 할 일:
//   ① 각 부서가 요구한 대로 만들었는가  (명세 대조 — 요구사항 하나하나 체크)
//   ② 기능이 제대로 작동하는가          (기계 검증 — 코드로 확인, 흔들릴 수 없음)
//
// 점수 = 요구 항목 충족률 × 100.  주관 점수가 아니라 '이행률'이다.
//   같은 결과물이면 언제 채점해도 같은 점수가 나온다 → 드리프트가 원천적으로 없다.
// ═══════════════════════════════════════════════════════════════════

// 결과물 종류별 '기능 요건' — 이건 취향이 아니라 사양이다. 설정에서 편집 가능.
const SPEC_DEFAULT = {
  "상품페이지": [
    { id:"html_complete", auto:1, must:1, label:"완전한 HTML 문서 (<!DOCTYPE>~</html>)" },
    { id:"html_body",     auto:1, must:1, label:"본문 텍스트가 실제로 들어있음" },
    { id:"no_js_hide",    auto:1, must:1, label:"JS 없이도 내용이 보임 (스크롤 리빌로 숨기지 않음)" },
    { id:"responsive",    auto:1, must:0, label:"모바일 반응형 (@media)" },
    { id:"sections",      auto:0, must:1, label:"히어로 · 상품 소개 · 스토리 · 상세 특징 · 구매 유도(CTA) 섹션이 모두 있음" },
    { id:"img_slots",     auto:1, must:0, label:"사진 들어갈 자리가 표시됨" },
    { id:"no_fake_num",   auto:0, must:1, label:"근거 없는 수치·효능을 지어내지 않음" }
  ],
  "홈페이지": [
    { id:"html_complete", auto:1, must:1, label:"완전한 HTML 문서" },
    { id:"html_body",     auto:1, must:1, label:"본문 텍스트가 실제로 들어있음" },
    { id:"no_js_hide",    auto:1, must:1, label:"JS 없이도 내용이 보임" },
    { id:"nav_anchor",    auto:1, must:1, label:"내비게이션이 있고 앵커 링크가 실제 섹션과 연결됨" },
    { id:"responsive",    auto:1, must:0, label:"모바일 반응형" },
    { id:"sections",      auto:0, must:1, label:"헤더 · 히어로 · 브랜드 스토리 · 대표 상품 · 산지 · 후기 · 문의/푸터" }
  ],
  "리서치 보고서": [
    { id:"html_complete", auto:1, must:1, label:"완전한 HTML 문서" },
    { id:"has_table",     auto:1, must:1, label:"키워드 지도가 실제 <table> 태그" },
    { id:"print",         auto:1, must:1, label:"@media print (인쇄·PDF 가능)" },
    { id:"sections6",     auto:1, must:1, label:"6개 섹션 (요약·키워드·경쟁·기회·30일·근거) 전부 존재" },
    { id:"no_fake_num",   auto:0, must:1, label:"조사자료에 없는 검색량·순위를 지어내지 않음 (모르면 '확인 불가'로 표기)" },
    { id:"actionable",    auto:0, must:1, label:"30일 플랜에 '무엇을·어디에·몇 개'가 적혀 있음" }
  ],
  "카페글": [
    { id:"titles3",       auto:0, must:1, label:"제목 3안 제시" },
    { id:"photo_slots",   auto:1, must:1, label:"[사진N: 설명] 형태로 사진 자리 표시" },
    { id:"platform_tips", auto:0, must:1, label:"네이버 카페 팁 · 다음 카페 팁 각각 포함" },
    { id:"no_ad_tone",    auto:0, must:1, label:"홍보 티가 나지 않는 경험담·정보공유 톤" }
  ],
  "쇼츠 영상": [
    { id:"hook",       auto:0, must:1, label:"첫 1초에 손가락을 멈추게 하는 후킹 (인사·자기소개로 시작하지 않음)" },
    { id:"readable",   auto:1, must:1, label:"폰에서 읽히는 글자 크기 (메인 80 이상)" },
    { id:"len",        auto:1, must:1, label:"요청한 길이에 맞음" },
    { id:"renderable", auto:1, must:1, label:"렌더 엔진이 그릴 수 있는 요소·애니메이션만 사용" },
    { id:"brandcolor", auto:1, must:0, label:"브랜드 도면 색을 사용" },
    { id:"cta",        auto:0, must:1, label:"마지막에 행동 유도(주문·방문·팔로우)" },
    { id:"noclutter",  auto:0, must:0, label:"한 화면에 텍스트 2개 이하 · 여백 확보" }
  ],
  "_기본": [
    { id:"visual",        auto:0, must:0, label:"확정된 비주얼 디렉션(미학·팔레트·레이아웃·시그니처)을 그대로 구현함" },
    { id:"layout_grid",   auto:1, must:0, label:"레이아웃 규격(컨테이너 폭·여백·타이포 스케일)을 숫자대로 지킴" },
    { id:"instruction",   auto:0, must:1, label:"클라이언트가 지시한 내용이 전부 반영됨" },
    { id:"complete",      auto:0, must:1, label:"손대지 않고 바로 쓸 수 있음 (빈칸·placeholder 없음)" },
    { id:"no_fake",       auto:0, must:1, label:"근거 없는 사실·수치를 지어내지 않음" },
    { id:"brand",         auto:0, must:0, label:"브랜드 도면(색·폰트·금지 항목)을 지킴" }
  ]
};
function specFor(kind){
  const custom = (DB.state && DB.state.specs) || {};
  const k = String(kind||"");
  const base = custom[k] || SPEC_DEFAULT[k] || [];
  const common = custom["_기본"] || SPEC_DEFAULT["_기본"];
  return base.concat(common);
}

// ───────── ① 기계 검증 (결정론적 — 코드로 확인, 점수가 흔들릴 수 없다) ─────────
function machineVerify(kind, content, vdir){
  const h = String(content||"");
  const isHtml = /<html|<!doctype/i.test(h);
  const bodyM = h.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const bodyRaw = bodyM ? bodyM[1] : h;
  const text = bodyRaw.replace(/<script[\s\S]*?<\/script>/gi,"").replace(/<style[\s\S]*?<\/style>/gi,"").replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim();
  const ds = (DB.state && DB.state.designSystem) || null;
  const dsOn = !!(ds && ds.on!==false && String(ds.text||"").trim());

  const R = {};   // id → {pass, detail}
  const set = (id, pass, detail)=>{ R[id] = { pass: !!pass, detail: String(detail||"") }; };

  if(isHtml){
    set("html_complete", /<\/html\s*>/i.test(h) && h.length>300, /<\/html\s*>/i.test(h) ? ("문서 "+h.length+"자") : "❌ </html> 없음 — 문서가 잘림");
    set("html_body", !!bodyM && text.length>=80, bodyM ? ("본문 "+text.length+"자") : "❌ <body> 없음");
    // JS 없이 보이는가: opacity:0 / visibility:hidden 시작 + JS 의존
    // ★ CSS는 <head>의 <style>에 있다 — 문서 전체를 봐야 한다 (body만 보면 못 잡는다)
    const hidden = (h.match(/opacity\s*:\s*0(?![.\d%])|visibility\s*:\s*hidden/gi)||[]).length;
    const hasObserver = /IntersectionObserver|scrollY|addEventListener\(\s*['"]scroll/i.test(h);
    set("no_js_hide", !(hidden>2 && hasObserver), (hidden>2 && hasObserver) ? ("❌ opacity:0 요소 "+hidden+"개 + 스크롤 리빌 JS — JS 실패 시 백지") : "OK");
    set("responsive", /@media[^{]*max-width|@media[^{]*screen/i.test(h), /@media/i.test(h)?"@media 있음":"❌ @media 없음");
    set("has_table", /<table[\s>]/i.test(h), /<table[\s>]/i.test(h)?"<table> 있음":"❌ 표가 <table>이 아님");
    set("print", /@media\s+print/i.test(h), /@media\s+print/i.test(h)?"@media print 있음":"❌ 인쇄 스타일 없음");
    // 내비 앵커가 실제 섹션과 연결되는가
    const anchors = [...h.matchAll(/href\s*=\s*["']#([\w-]+)["']/gi)].map(m=>m[1]);
    const ids = [...h.matchAll(/id\s*=\s*["']([\w-]+)["']/gi)].map(m=>m[1]);
    const dead = anchors.filter(a=>ids.indexOf(a)<0);
    set("nav_anchor", anchors.length>0 && dead.length===0,
        anchors.length===0 ? "❌ 앵커 링크 없음" : (dead.length ? ("❌ 끊긴 링크: #"+dead.join(", #")) : ("앵커 "+anchors.length+"개 전부 연결됨")));
    // 보고서 6섹션
    const secs = ["요약","키워드","경쟁","기회","30일","근거"];
    const missing = secs.filter(x=>text.indexOf(x)<0);
    set("sections6", missing.length===0, missing.length ? ("❌ 빠진 섹션: "+missing.join(", ")) : "6개 섹션 전부 있음");
    // 사진 자리
    set("img_slots", /<img|\[사진|사진\s*자리|placeholder/i.test(h), /<img|\[사진/i.test(h)?"사진 자리 있음":"사진 자리 표시 없음");
    // 브랜드 도면 색상 실제 사용 여부
    if(dsOn){
      const hexes = (String(ds.text).match(/#[0-9a-f]{6}/gi)||[]).map(x=>x.toLowerCase());
      const used = hexes.filter(x=> h.toLowerCase().indexOf(x)>=0);
      const bans = [];
      if(/그라데이션|그라디언트/.test(ds.text) && /linear-gradient|radial-gradient/i.test(h)) bans.push("그라데이션");
      if(/이모지/.test(ds.text) && /[\u{1F300}-\u{1FAFF}]/u.test(text)) bans.push("이모지");
      set("brand", hexes.length>0 && used.length >= Math.min(2, hexes.length) && bans.length===0,
          (hexes.length? ("도면 색 "+used.length+"/"+hexes.length+" 사용") : "도면에 색 hex 없음") + (bans.length? (" · ❌ 금지 항목 사용: "+bans.join(", ")) : ""));
    }
    // 확정된 비주얼 디렉션의 팔레트가 실제 CSS에 쓰였는가 (아트디렉터가 정한 색을 무시하면 미충족)
    if(vdir && Array.isArray(vdir.palette) && vdir.palette.length){
      const hx = vdir.palette.map(p=>String((p&&p.hex)||"").toLowerCase()).filter(x=>/^#[0-9a-f]{6}$/.test(x));
      if(hx.length){
        const lo = h.toLowerCase();
        const used = hx.filter(x=> lo.indexOf(x)>=0);
        set("visual", used.length >= Math.ceil(hx.length*0.6),
            "확정 팔레트 "+used.length+"/"+hx.length+" 사용" + (used.length < Math.ceil(hx.length*0.6) ? " → ❌ 정한 색을 안 씀" : ""));
      }
    }
    // 레이아웃 규격을 실제로 지켰는가 (숫자로 못 박았는데 무시하면 '아무 웹사이트'가 된다)
    if(layoutGuardOn()){
      const g = layoutGuard();
      const lo = h.toLowerCase();
      const gaps = [];
      if(lo.indexOf("max-width:"+g.container+"px") < 0 && lo.indexOf("max-width: "+g.container+"px") < 0) gaps.push("컨테이너 "+g.container+"px 미적용");
      if(!/@media[^{]*max-width/i.test(h)) gaps.push("모바일 브레이크포인트 없음");
      const sizes = (h.match(/font-size\s*:\s*(\d+)px/gi)||[]).map(x=>parseInt(x.replace(/\D/g,""),10));
      if(sizes.length){
        const allowed = g.scale.concat(g.scale.map(v=>Math.round(v*0.6)), g.scale.map(v=>Math.round(v*0.7)));
        const stray = sizes.filter(v => !allowed.some(a => Math.abs(a-v) <= 3));
        if(stray.length > Math.max(2, Math.round(sizes.length*0.3))) gaps.push("타이포 스케일 벗어난 크기 "+stray.length+"개 (제각각이면 아마추어처럼 보임)");
      }
      set("layout_grid", gaps.length===0, gaps.length ? ("❌ "+gaps.join(" / ")) : ("컨테이너 "+g.container+"px · 스케일 준수"));
    }
    // 인라인 스크립트 문법 오류
    const scripts = [...h.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
    let jsBad = "";
    scripts.forEach(js=>{ try{ new Function(js); }catch(e){ jsBad = String(e.message||e).slice(0,60); } });
    if(scripts.length) set("js_ok", !jsBad, jsBad ? ("❌ JS 문법 오류: "+jsBad) : ("스크립트 "+scripts.length+"개 문법 OK"));
  } else {
    set("html_complete", true, "(HTML 아님)");
    set("html_body", text.length>=50, "본문 "+text.length+"자");
    // 텍스트 결과물
    set("photo_slots", /\[사진\s*\d|\[이미지/i.test(h), /\[사진/i.test(h)?"사진 자리 표시 있음":"❌ [사진N: …] 표시 없음");
  }
  set("complete", !/lorem ipsum|TODO|여기에 (내용|텍스트)|placeholder|xxx|OOO/i.test(text), /lorem|TODO|placeholder/i.test(text) ? "❌ 미완성 표시 발견" : "미완성 표시 없음");
  return R;
}

// ═══════════════════════════════════════════════════════════════════
// v238: 품질 앵커 — "점수가 오른 게 진짜인가, 채점자가 후해진 건가"
//
// 문제: 만드는 것도 Claude, 채점하는 것도 Claude다.
//   규칙·경험이 쌓이면 채점 프롬프트도 함께 부풀어 '기준 자체가 움직일' 수 있다.
//   첫판 65 → 90이 되어도, 그게 품질 향상인지 채점 인플레이션인지 구분이 안 된다.
//   (성과 데이터와는 무관한, '품질 측정의 신뢰성' 문제다)
//
// 해법: 고정 표본(앵커)을 박아둔다.
//   ① 과거 결과물을 앵커로 고정 — 이 글은 절대 안 바뀐다
//   ② 주기적으로 앵커를 '다시 채점'한다
//   ③ 같은 글의 점수가 올라가면 → 품질이 아니라 채점 인플레이션 → 경고 + 보정치
//   ④ 앵커를 채점 프롬프트에 예시로 넣어 눈금이 못 움직이게 못 박는다
// ═══════════════════════════════════════════════════════════════════
function anchorsAll(){ DB.anchors = DB.anchors || []; return DB.anchors; }

function anchorExamplesBlock(){
  const a = anchorsAll().filter(x=>x && x.excerpt && typeof x.baseScore==="number");
  if(a.length < 2) return "";
  const sorted = a.slice().sort((x,y)=>x.baseScore - y.baseScore);
  const picks = [sorted[0], sorted[sorted.length-1]];
  if(sorted.length >= 3) picks.splice(1, 0, sorted[Math.floor(sorted.length/2)]);
  return "\n[채점 눈금 고정 — 아래는 과거에 확정된 점수다. 이 눈금에 맞춰라. 기준을 스스로 후하게 바꾸지 마라]\n"
    + picks.map(x=>"· "+x.baseScore+"점짜리 "+(x.kind||"결과물")+" ("+(x.topic||"")+"): "+String(x.excerpt).slice(0,220)).join("\n")
    + "\n";
}

async function rescoreAnchor(x){
  try{
    const rv = await oseraReview(x.kind||"결과물", x.content||x.excerpt||"", x.topic||"");
    if(!rv) return null;
    x.rescores = x.rescores || [];
    x.rescores.push({ at: Date.now(), score: rv.score });
    if(x.rescores.length > 30) x.rescores = x.rescores.slice(-30);
    saveDB();
    return rv.score;
  }catch(e){ return null; }
}

function anchorDrift(){
  const a = anchorsAll().filter(x=>x && typeof x.baseScore==="number" && x.rescores && x.rescores.length);
  if(!a.length) return null;
  const deltas = a.map(x=> x.rescores[x.rescores.length-1].score - x.baseScore);
  const avg = deltas.reduce((p,c)=>p+c,0) / deltas.length;
  return {
    n: a.length,
    drift: Math.round(avg*10)/10,
    detail: a.map(x=>({ id:x.id, kind:x.kind, topic:x.topic, base:x.baseScore,
      now:x.rescores[x.rescores.length-1].score,
      delta:x.rescores[x.rescores.length-1].score - x.baseScore,
      at:x.rescores[x.rescores.length-1].at }))
  };
}

function expSweepOn(){ const st=DB.state||{}; return st.expSweep!==false; }   // 기본 켜짐

// ① 아직 통찰로 안 읽은 경험을 마저 읽는다 (규칙 생성은 하지 않음 — 훑기만)
async function syncInsights(pid, setStep){
  const _step = (typeof setStep==="function") ? setStep : function(){};
  const proj = projectsAll()[pid]; if(!proj) return 0;
  proj.insights = proj.insights || [];
  const all = experienceFor(pid, {}).slice().sort((a,b)=>(a.at||0)-(b.at||0));
  if(!all.length) return 0;
  const coveredUntil = proj.insights.reduce((m,x)=>Math.max(m, x.to||0), 0);
  const fresh = all.filter(x=> (x.at||0) > coveredUntil);
  if(!fresh.length) return 0;

  const batches = [];
  for(let k=0;k<fresh.length;k+=DISTILL_BATCH) batches.push(fresh.slice(k, k+DISTILL_BATCH));
  for(let b=0;b<batches.length;b++){
    _step("📚 아직 안 읽은 경험 읽는 중 "+(b+1)+"/"+batches.length+" 묶음 (한 번 읽은 건 다시 안 읽어요)");
    const text = await distillBatch(proj, batches[b], b, batches.length);
    if(text){
      proj.insights.push({ id:String(Date.now())+"_i"+b, at:Date.now(),
        from:batches[b][0].at, to:batches[b][batches[b].length-1].at,
        expCount:batches[b].length, text });
      saveDB();
    }
  }
  if(proj.insights.length > INSIGHT_FOLD){
    _step("경험 훑는 중 — 통찰 "+proj.insights.length+"개 압축");
    const folded = await foldInsights(proj, proj.insights);
    if(folded){
      const covered = proj.insights.reduce((a,x)=>a+(x.expCount||0),0);
      const to = proj.insights.reduce((m,x)=>Math.max(m,x.to||0),0);
      const from = proj.insights.reduce((m,x)=>Math.min(m,x.from||Infinity), Infinity);
      proj.insights = [{ id:String(Date.now())+"_fold", at:Date.now(), from:(isFinite(from)?from:0), to, expCount:covered, text:folded, folded:true }];
      saveDB();
    }
  }
  return fresh.length;
}

// 이번 주제와 관련된 원본 경험 (통찰은 요약이라 디테일이 빠지므로 원본도 함께 본다)
function relevantExperience(pid, ctx, cap){
  const toks = _lsnTokens(ctx||"");
  const arr = experienceFor(pid, {});
  const scored = arr.map(x=>{
    const hay = _lsnTokens((x.topic||"")+" "+(x.kind||"")+" "+(x.note||""));
    let rel=0; toks.forEach(t=>{ if(hay.indexOf(t)>=0) rel++; });
    // 실패 경험은 정보량이 크다 — 낮은 점수에 가중치
    const fail = (typeof x.score==="number" && x.score < 75) ? 1 : 0;
    const win  = (typeof x.score==="number" && x.score >= 88) ? 1 : 0;
    return { x, rel, fail, win, at:x.at||0 };
  });
  scored.sort((a,b)=> (b.rel-a.rel) || (b.fail-a.fail) || (b.win-a.win) || (b.at-a.at));
  return scored.slice(0, cap||20).map(v=>v.x);
}

// ② 이번 작업 브리핑을 만든다
async function experienceBriefing(pid, ctx, research, setStep){
  const _step = (typeof setStep==="function") ? setStep : function(){};
  if(!expSweepOn()) return "";
  const proj = projectsAll()[pid]; if(!proj) return "";
  const total = experienceFor(pid, {}).length;
  if(!total) return "";

  try{ await syncInsights(pid, _step); }catch(e){ /* 훑기 실패가 작업을 막지 않는다 */ }

  const insights = (proj.insights||[]);
  const covered  = insights.reduce((a,x)=>a+(x.expCount||0),0);
  const rel      = relevantExperience(pid, ctx, 20);

  _step("📚 경험 "+total+"건을 전부 훑어 이번 작업 브리핑 작성 중 — 과거에 통했던 것·틀렸던 것을 정리합니다");
  const sys = "너는 '"+proj.name+"' 프로젝트("+(proj.brief||"")+")의 작업 브리퍼다.\n"
    + "지금 새 작업을 시작한다. 아래는 이 프로젝트가 지금까지 쌓은 경험 전부("+covered+"건을 압축한 통찰)와, "
    + "이번 주제와 특히 관련된 과거 경험 원본이다.\n"
    + "이걸 근거로 '이번 작업 브리핑'을 써라. 만드는 사람이 이것만 읽고 바로 잘 만들 수 있게.\n\n"
    + "★반드시 이 구성으로 (각 항목 없으면 생략):\n"
    + "◆ 이미 아는 것 — 과거 조사·경험으로 확보된 이 주제의 사실 (다시 조사할 필요 없는 것)\n"
    + "◆ 통했던 것 — 점수가 높았던 결과물이 실제로 뭘 했나 (재현할 것)\n"
    + "◆ 반복한 실수 — 점수가 낮았던 원인. 이번에 같은 실수를 하지 않으려면\n"
    + "◆ 쓸 만한 발상 — 과거 비주얼 디렉션·인터뷰에서 이번에 살릴 것\n"
    + "◆ 이번에 특히 조심할 것 — 한 줄\n\n"
    + "★금지: 뻔한 일반론('고객 중심으로','꾸준히'). 경험에 없는 걸 지어내는 것. 12줄 이내로 압축.";

  const user = "이번 작업: " + String(ctx||"").slice(0,300)
    + (research ? ("\n\n[방금 수집한 자료]\n" + String(research).slice(0,2500)) : "")
    + "\n\n[이 프로젝트 경험 통찰 — 경험 "+covered+"건 전부를 압축한 것]\n"
    + insights.map((x,i)=>"— 묶음 "+(i+1)+" (경험 "+x.expCount+"건)\n"+x.text).join("\n\n").slice(0, 24000)
    + (rel.length ? ("\n\n[이번 주제와 관련된 과거 경험 원본]\n" + rel.map(_expLine).join("\n\n").slice(0, 8000)) : "");

  try{
    const out = await anthropic(sys, user, 1400);
    const t = String(out||"").trim();
    if(!t) return "";
    return "\n\n[📚 경험 브리핑 — 이 프로젝트가 쌓은 경험 "+total+"건을 전부 훑어 정리한 것. 반드시 반영하라]\n" + t.slice(0,3000);
  }catch(e){ return ""; }
}

// ═══ 품질 앵커 API ═══
// 📋 요구 명세(체크리스트) 조회·편집 — 오세라가 무엇을 검증할지 직접 정한다
// 📐 레이아웃 규격 조회·수정
app.get("/api/layout-guard", (req,res)=>{
  res.json({ ok:true, on: layoutGuardOn(), guard: layoutGuard(), defaults: LAYOUT_GUARD_DEFAULT });
});
app.post("/api/layout-guard", (req,res)=>{
  const b = req.body || {};
  DB.state = DB.state || {};
  if(typeof b.on === "boolean") DB.state.layoutGuardOff = !b.on;
  if(b.guard && typeof b.guard === "object") DB.state.layoutGuard = b.guard;
  saveDB();
  res.json({ ok:true, on: layoutGuardOn(), guard: layoutGuard() });
});
app.get("/api/specs", (req,res)=>{
  const custom = (DB.state && DB.state.specs) || {};
  const kinds = Object.keys(SPEC_DEFAULT);
  res.json({ ok:true, kinds,
    specs: kinds.reduce((acc,k)=>{ acc[k] = custom[k] || SPEC_DEFAULT[k]; return acc; }, {}),
    defaults: SPEC_DEFAULT });
});
app.post("/api/specs", (req,res)=>{
  const b = req.body || {};
  const kind = String(b.kind||"");
  if(!SPEC_DEFAULT[kind]) return res.status(400).json({ error:"알 수 없는 결과물 종류" });
  const items = Array.isArray(b.items) ? b.items : null;
  if(!items) return res.status(400).json({ error:"항목이 필요해요" });
  DB.state = DB.state || {}; DB.state.specs = DB.state.specs || {};
  DB.state.specs[kind] = items.slice(0,20).map((x,i)=>({
    id: String((x&&x.id)||("c"+i)).replace(/[^a-zA-Z0-9_]/g,"").slice(0,20) || ("c"+i),
    label: String((x&&x.label)||"").slice(0,120),
    must: !!(x && x.must),
    auto: !!(x && x.auto)                       // auto는 기계 검증이 가능한 항목만 (기존 id 유지 시)
  })).filter(x=>x.label);
  saveDB();
  res.json({ ok:true, kind, count: DB.state.specs[kind].length });
});
app.post("/api/specs/reset", (req,res)=>{
  const kind = String((req.body&&req.body.kind)||"");
  if(DB.state && DB.state.specs && DB.state.specs[kind]) delete DB.state.specs[kind];
  saveDB();
  res.json({ ok:true, kind, items: SPEC_DEFAULT[kind]||[] });
});

app.get("/api/anchors", (req,res)=>{
  const a = anchorsAll();
  res.json({ ok:true, total:a.length, drift: anchorDrift(),
    anchors: a.slice(-20).reverse().map(x=>({
      id:x.id, kind:x.kind, topic:x.topic, baseScore:x.baseScore, at:x.at,
      excerpt:String(x.excerpt||"").slice(0,90),
      now: (x.rescores&&x.rescores.length) ? x.rescores[x.rescores.length-1].score : null,
      checks: (x.rescores||[]).length
    })) });
});
// 앵커 지정 — 지금까지 만든 결과물 중 대표를 골라 '기준 표본'으로 박는다
app.post("/api/anchors/add", (req,res)=>{
  const b = req.body || {};
  const content = String(b.content||"").trim();
  const score = parseInt(b.score, 10);
  if(!content || content.length < 50) return res.status(400).json({ error:"내용이 너무 짧아요" });
  if(!(score >= 0 && score <= 100)) return res.status(400).json({ error:"확정 점수(0~100)가 필요해요" });
  const a = anchorsAll();
  const item = {
    id: String(Date.now())+"_a"+Math.floor(Math.random()*1000),
    at: Date.now(),
    kind: String(b.kind||"결과물").slice(0,24),
    topic: String(b.topic||"").slice(0,80),
    baseScore: score,                                  // ★ 이 점수는 절대 안 바뀐다 — 눈금이다
    content: content.slice(0, 8000),
    excerpt: content.replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim().slice(0, 260),
    rescores: []
  };
  a.push(item);
  if(a.length > 20) a.splice(0, a.length-20);           // 앵커는 20개면 충분 (많을수록 재채점 비용↑)
  saveDB();
  res.json({ ok:true, id:item.id, total:a.length });
});
app.post("/api/anchors/delete", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  DB.anchors = anchorsAll().filter(x=>String(x.id)!==id);
  saveDB();
  res.json({ ok:true, total:DB.anchors.length });
});
// 🎯 앵커 자동 구성 — 쌓인 경험(결과물+점수)에서 점수대가 골고루 퍼지도록 자동 선별
// 손으로 고를 필요 없다. 낮은 점수·중간·높은 점수를 대표하는 결과물을 눈금으로 박는다.
app.post("/api/anchors/auto", (req,res)=>{
  const pid = curProjectId();
  const cands = experienceFor(pid, {})
    .filter(x=> x.type==="result" && typeof x.score==="number" && x.body && String(x.body).length >= 120);
  if(cands.length < 4) return res.status(400).json({ error:"결과물 경험이 4건 이상 필요해요 (지금 "+cands.length+"건). 결과물을 몇 개 더 만들어 주세요." });

  cands.sort((a,b)=>a.score-b.score);
  // 점수 구간을 균등하게 훑어 6개 뽑는다 (최저 ~ 최고)
  const N = Math.min(6, cands.length);
  const picks = [];
  for(let i=0;i<N;i++){
    const idx = Math.round(i*(cands.length-1)/(N-1));
    if(!picks.includes(cands[idx])) picks.push(cands[idx]);
  }
  const a = anchorsAll();
  const added = [];
  picks.forEach(x=>{
    const item = {
      id: String(Date.now())+"_a"+Math.floor(Math.random()*10000),
      at: Date.now(),
      kind: x.kind || "결과물",
      topic: x.topic || "",
      baseScore: x.score,                                 // ★ 그때 받은 점수 = 눈금
      content: String(x.body).slice(0,8000),
      excerpt: String(x.body).replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim().slice(0,260),
      rescores: [],
      auto: true
    };
    a.push(item); added.push({ score:x.score, kind:item.kind, topic:item.topic });
  });
  if(a.length > 20) a.splice(0, a.length-20);
  saveDB();
  res.json({ ok:true, added:added.length, total:a.length, picks:added,
    note:"점수 "+added.map(x=>x.score).join(", ")+"점 결과물을 눈금으로 박았어요. 이제 🔬 재채점으로 드리프트를 측정할 수 있습니다." });
});

// 🔬 전체 재채점 — 지금 기준으로 앵커를 다시 매겨 드리프트를 측정
app.post("/api/anchors/recheck", (req,res)=>{
  const a = anchorsAll();
  if(a.length < 2) return res.status(400).json({ error:"앵커가 2개 이상 필요해요 (점수 높은 것·낮은 것)" });
  res.json({ ok:true, status:"started", count:a.length });
  setImmediate(async ()=>{
    beginJobMode();
    DB.anchorCheck = { running:true, done:0, total:a.length, at:Date.now() }; saveDB();
    try{
      for(let i=0;i<a.length;i++){
        DB.anchorCheck.done = i; saveDB();
        await rescoreAnchor(a[i]);
      }
      const d = anchorDrift();
      DB.anchorCheck = { running:false, done:a.length, total:a.length, at:Date.now(), drift:(d?d.drift:null) };
      saveDB();
      if(d){
        const msg = (d.drift >= 3)  ? ("⚠️ 채점 인플레이션 감지 — 같은 글에 평균 +"+d.drift+"점을 더 줍니다. 최근 점수 상승분에서 "+d.drift+"점을 빼고 보세요.")
                  : (d.drift <= -3) ? ("⚠️ 채점이 각박해짐 — 같은 글에 평균 "+d.drift+"점. 기준이 엄해졌습니다.")
                  : ("✅ 채점 기준 안정 (드리프트 "+d.drift+"점) — 점수 상승은 진짜 품질 향상입니다.");
        try{ kakaoNotify("🔬 앵커 재채점 완료\n"+msg); }catch(_){}
      }
    }catch(e){ DB.anchorCheck = { running:false, error:String(e.message||e).slice(0,120) }; saveDB(); logError("anchor-recheck", e); }
    finally{ endJobMode(); }
  });
});
app.get("/api/anchors/status", (req,res)=>{
  res.json({ ok:true, check: DB.anchorCheck || { running:false }, drift: anchorDrift() });
});

app.get("/api/project/distill/status", (req,res)=>{
  const pid = String(req.query.project||"") || curProjectId();
  const st = distillState(pid);
  const p = projectsAll()[pid];
  if(!st || !p) return res.status(404).json({ error:"프로젝트를 찾을 수 없어요" });
  res.json({ ok:true, project:pid, running:!!st.running, step:st.step||"", done:st.done||0, total:st.total||0,
    insights:(p.insights||[]).length, covered:(p.insights||[]).reduce((a,x)=>a+(x.expCount||0),0),
    rules:(p.rules||[]).length, distilledAt:p.distilledAt||0, summary:p.distillSummary||"" });
});

app.post("/api/project/distill", (req,res)=>{
  const pid = String((req.body&&req.body.project)||"") || curProjectId();
  const proj = projectsAll()[pid];
  if(!proj) return res.status(404).json({ error:"프로젝트를 찾을 수 없어요" });
  const st = distillState(pid);
  if(st.running) return res.status(409).json({ error:"이미 증류가 진행 중이에요" });
  const rebuild = !!(req.body && req.body.rebuild);      // true면 통찰을 버리고 처음부터 전부 다시 읽는다
  const keepPinned = !(req.body && req.body.keepPinned === false);

  res.json({ ok:true, status:"started", project:pid });

  setImmediate(async ()=>{
    beginJobMode();
    st.running = true; st.step = "경험 불러오는 중"; st.done = 0; st.total = 0; st.at = Date.now(); saveDB();
    try{
      const all = experienceFor(pid, {}).slice().sort((a,b)=>(a.at||0)-(b.at||0));   // 오래된 것부터
      if(!all.length){ st.step="경험 없음"; try{ kakaoNotify("📚 규칙 증류: 아직 경험이 없어요."); }catch(_){} return; }

      if(rebuild) proj.insights = [];
      proj.insights = proj.insights || [];

      // ① 아직 통찰로 압축되지 않은 경험만 골라 배치 처리 (증분)
      const coveredUntil = proj.insights.reduce((m,x)=>Math.max(m, x.to||0), 0);
      const fresh = all.filter(x=> (x.at||0) > coveredUntil);
      const batches = [];
      for(let k=0;k<fresh.length;k+=DISTILL_BATCH) batches.push(fresh.slice(k, k+DISTILL_BATCH));

      st.total = batches.length + 1; saveDB();

      for(let b=0;b<batches.length;b++){
        st.step = "경험 읽는 중 ("+(b+1)+"/"+batches.length+" 묶음 · "+batches[b].length+"건)"; st.done = b; saveDB();
        const text = await distillBatch(proj, batches[b], b, batches.length);
        if(text){
          proj.insights.push({
            id: String(Date.now())+"_i"+b,
            at: Date.now(),
            from: batches[b][0].at, to: batches[b][batches[b].length-1].at,
            expCount: batches[b].length,
            text
          });
          saveDB();
        }
      }

      // ② 통찰이 너무 많아지면 통찰끼리 한 번 더 압축 (정보는 보존, 밀도만 올림)
      if(proj.insights.length > INSIGHT_FOLD){
        st.step = "통찰 "+proj.insights.length+"개를 상위 원칙으로 압축 중"; saveDB();
        const folded = await foldInsights(proj, proj.insights);
        if(folded){
          const covered = proj.insights.reduce((a,x)=>a+(x.expCount||0),0);
          const to = proj.insights.reduce((m,x)=>Math.max(m,x.to||0),0);
          const from = proj.insights.reduce((m,x)=>Math.min(m,x.from||Infinity), Infinity);
          proj.insights = [{ id:String(Date.now())+"_fold", at:Date.now(), from:(isFinite(from)?from:0), to, expCount:covered, text:folded, folded:true }];
          saveDB();
        }
      }

      // ③ 전체 통찰 + 최근 원본 일부 → 최종 규칙 증류
      st.step = "이 프로젝트의 규칙을 뽑는 중"; st.done = batches.length; saveDB();
      const coveredCount = proj.insights.reduce((a,x)=>a+(x.expCount||0),0);
      const recent = all.slice(-15);      // 최신 감각 보강 (통찰은 요약이라 디테일이 빠지므로)

      const sys = "너는 프롬프트 엔지니어이자 품질 책임자다.\n"
        + "[이 프로젝트] "+proj.name+" — "+(proj.brief||"")+"\n\n"
        + "아래는 이 프로젝트의 경험 "+all.length+"건 '전부'를 묶음별로 압축한 통찰이다(빠짐없이 반영됨).\n"
        + "이걸 근거로, 이 프로젝트에 '지금부터 적용할 지시문(규칙)'을 만들어라.\n"
        + "★규칙:\n"
        + "1. 이 프로젝트에만 통하는 것만. 어떤 프로젝트에나 통하는 뻔한 말('고객 중심으로','꾸준히')은 절대 금지.\n"
        + "2. 금지형('~하지 마라')이 아니라 지향형('~하라'). 무엇을 어떻게 할지 구체적으로.\n"
        + "3. 낮은 점수에서 반복된 원인을 잡고, 높은 점수에서 통했던 것을 살려라.\n"
        + "4. 겹치는 건 합쳐라. 10~18개면 충분하다 — 많다고 좋은 게 아니다(프롬프트가 부풀면 발상이 갇힌다).\n"
        + "5. 각 규칙 한 줄, 130자 이내.\n"
        + "반드시 JSON만 출력: {\"rules\":[\"지향문1\",\"지향문2\"],\"summary\":\"이번 증류의 핵심 한 줄\"}";

      const user = "◆ 경험 통찰 (경험 "+coveredCount+"건을 압축한 것)\n"
        + proj.insights.map((x,i)=>"— 묶음 "+(i+1)+" (경험 "+x.expCount+"건)\n"+x.text).join("\n\n").slice(0, 40000)
        + "\n\n◆ 가장 최근 경험 원본 (디테일 보강)\n"
        + recent.map(_expLine).join("\n").slice(0, 6000);

      const raw = await anthropic(sys, user, 2200);
      const j2 = safeJson(raw, null);
      const list = (j2 && Array.isArray(j2.rules)) ? j2.rules : [];
      if(!list.length){ st.step="규칙 생성 실패"; try{ kakaoNotify("📚 규칙 증류 실패 — 다시 시도해 주세요."); }catch(_){} return; }

      // ④ 규칙 '교체' (누적 아님). 📌 고정한 것만 살린다.
      const pinned = keepPinned ? (proj.rules||[]).filter(x=>x && x.pinned) : [];
      const freshRules = list.slice(0,24).map((t,i)=>({
        id: String(Date.now())+"_d"+i,
        text: String(t).slice(0,220), guide: String(t).slice(0,220),
        at: Date.now(), source: "경험 증류 (경험 "+all.length+"건 전부 반영)",
        applied: 0, scoreSum: 0
      }));
      proj.rules = pinned.concat(freshRules);
      proj.distilledAt = Date.now();
      proj.distillSummary = String((j2 && j2.summary) || "").slice(0,200);
      proj.distillFrom = all.length;
      st.step = "완료"; st.done = st.total;
      saveDB();
      try{ kakaoNotify("📚 규칙 증류 완료 — "+proj.name+"\n경험 "+all.length+"건 전부 반영 → 규칙 "+proj.rules.length+"개\n"+(proj.distillSummary||"")); }catch(_){}
    }catch(e){
      st.step = "실패: "+String(e.message||e).slice(0,80);
      logError("project-distill", e);
    }
    finally{ st.running=false; saveDB(); endJobMode(); }
  });
});

// 프로젝트 목록·전환·생성·삭제
app.get("/api/projects", (req,res)=>{
  const ps = projectsAll();
  const exp = DB.experience || [];
  res.json({ ok:true, current: curProjectId(),
    projects: Object.keys(ps).map(id=>({
      id, name: ps[id].name, brief: ps[id].brief||"",
      rules: (ps[id].rules||[]).length,
      exp: exp.filter(x=>x.project===id).length,
      distilledAt: ps[id].distilledAt||0,
      distillSummary: ps[id].distillSummary||""
    })),
    experienceTotal: exp.length
  });
});
app.post("/api/projects/create", (req,res)=>{
  const name = String((req.body&&req.body.name)||"").trim().slice(0,40);
  if(!name) return res.status(400).json({ error:"프로젝트 이름을 입력하세요" });
  const ps = projectsAll();
  const id = "p"+Date.now().toString(36);
  ps[id] = { id, name, brief: String((req.body&&req.body.brief)||"").slice(0,300), rules: [], distilledAt:0, at: Date.now() };
  DB.state = DB.state || {}; DB.state.project = id;      // 새 프로젝트로 전환
  saveDB();
  res.json({ ok:true, id, name, note:"규칙은 비어 있어요. 경험이 쌓이면 '경험에서 규칙 뽑기'를 눌러 이 프로젝트에 맞는 규칙을 만드세요." });
});
app.post("/api/projects/switch", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  const ps = projectsAll();
  if(!ps[id]) return res.status(404).json({ error:"프로젝트를 찾을 수 없어요" });
  DB.state = DB.state || {}; DB.state.project = id; saveDB();
  res.json({ ok:true, current:id, name:ps[id].name, rules:(ps[id].rules||[]).length });
});
app.post("/api/projects/delete", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  const ps = projectsAll();
  if(!ps[id]) return res.status(404).json({ error:"프로젝트를 찾을 수 없어요" });
  if(Object.keys(ps).length <= 1) return res.status(400).json({ error:"마지막 프로젝트는 지울 수 없어요" });
  delete ps[id];
  // ★ 경험은 지우지 않는다 — 자산이다. 프로젝트만 사라진다.
  if(DB.state && DB.state.project===id) DB.state.project = Object.keys(ps)[0];
  saveDB();
  res.json({ ok:true, current: curProjectId(), note:"프로젝트는 삭제됐지만 경험 자료는 그대로 보존됩니다." });
});

// 경험 저장소 현황
app.get("/api/experience/stats", (req,res)=>{
  const exp = DB.experience || [];
  const byType = {}; const byProject = {};
  exp.forEach(x=>{ byType[x.type]=(byType[x.type]||0)+1; byProject[x.project]=(byProject[x.project]||0)+1; });
  const scored = exp.filter(x=>typeof x.score==="number");
  res.json({ ok:true, total: exp.length, byType, byProject,
    avgScore: scored.length ? Math.round(scored.reduce((a,b)=>a+b.score,0)/scored.length) : null,
    recent: exp.slice(-15).reverse().map(x=>({ at:x.at, type:x.type, kind:x.kind, topic:x.topic, score:x.score, note:(x.note||"").slice(0,90) })) });
});

app.post("/api/lessons/pin", (req,res)=>{
  const id=String((req.body&&req.body.id)||"");
  const x=projRules().find(v=>String(v.id)===id);
  if(!x) return res.status(404).json({ error:"규칙을 찾을 수 없어요" });
  x.pinned = !x.pinned; saveDB();
  res.json({ ok:true, pinned:!!x.pinned });
});
app.post("/api/lessons/delete", (req,res)=>{
  try{
    const id=String((req.body&&req.body.id)||"");
    saveProjRules(projRules().filter(x=>String(x.id)!==id));
    saveDB();
    res.json({ ok:true, count:projRules().length });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 부서별 '학습용 유튜브 영상' 등록 (YouTube 검색 API가 막혀도 영상 학습 가능)
//  POST {dept:"creation", urls:["https://youtu.be/xxx", ...]}   /  GET 으로 현재 목록 확인
app.get("/api/learn/youtube-urls", (req,res)=>{
  res.json({ ok:true, urls: ((DB.state&&DB.state.ytUrls)||{}) });
});
app.post("/api/learn/youtube-urls", (req,res)=>{
  try{
    const b=req.body||{};
    const dept=String(b.dept||"").trim();
    if(!dept || !DEPT_BENCHMARK[dept]) return res.status(400).json({ error:"유효한 부서가 필요합니다" });
    const urls=(Array.isArray(b.urls)?b.urls:[]).map(u=>String(u).trim())
      .filter(u=>/youtube\.com\/watch\?v=|youtu\.be\//.test(u)).slice(0,10);
    DB.state = DB.state || {};
    DB.state.ytUrls = DB.state.ytUrls || {};
    DB.state.ytUrls[dept] = urls;
    saveDB();
    res.json({ ok:true, dept, urls });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// ===== 유튜브 URL을 직접 학습시켜 부서 전문성에 반영 =====
// 영상 1편을 '학습의 사고 사슬'로 구조화: 어느 구간에서 → 무슨 요점을 파악 → 어떻게 이해 → 무엇을 추론(근거) → 앞으로 어떻게 적용(비전)
async function learnFromYouTubeVideo(url){
  const q = "너는 민앤팜(전남 고흥 특산물)의 SNS 콘텐츠 학습 담당이다. 이 유튜브 영상을 실제로 보고(화면·자막·음성) 배울 점을 아래 JSON으로만 출력하라. 설명·머리말·마크다운·코드펜스 금지.\n"
    + '{"keyMoments":[{"at":"영상의 정확한 구간/타임스탬프(예: 0:00~0:03 도입, 1:12 전환컷)","observed":"그 부분에서 실제로 관찰한 구체적 사실"}],'
    + '"keyPoint":"이 영상이 잘 만들어진(또는 인기 있는) 핵심 이유 1~2문장 — 요점",'
    + '"understanding":"그 요점을 우리(고흥 특산물 SNS) 관점에서 어떻게 이해했는지 1~2문장",'
    + '"reasoning":"그래서 우리가 도출한 규칙과 그 근거(왜 이게 통하는가) 1~2문장",'
    + '"vision":"앞으로 우리 콘텐츠·결과물에 이걸 어떻게 적용·발전시킬지(미래 비전) 1~2문장"}\n'
    + "keyMoments는 3~5개, 반드시 '영상의 어느 부분인지'를 명시하라. 추상론 금지, 관찰한 사실 기반으로만.";
  const ay = await analyzeYouTube(url, q, 1600);
  const raw = String((ay && ay.text) || "");
  const p = safeJson(raw, null);
  const clip = (s,n)=>String(s||"").trim().slice(0,n);
  if(p && (p.keyPoint || (Array.isArray(p.keyMoments) && p.keyMoments.length))){
    return { url, ok:true,
      keyMoments: (Array.isArray(p.keyMoments)?p.keyMoments:[]).slice(0,6).map(m=>({ at:clip(m&&m.at,60), observed:clip(m&&m.observed,220) })).filter(m=>m.at||m.observed),
      keyPoint: clip(p.keyPoint,320),
      understanding: clip(p.understanding,320),
      reasoning: clip(p.reasoning,320),
      vision: clip(p.vision,320) };
  }
  // JSON 파싱 실패 시에도 원문 관찰은 보존(구조화만 실패)
  return { url, ok:true, unstructured:true, keyMoments:[], keyPoint:"", understanding:"", reasoning:"", vision:"", raw: clip(raw,900) };
}
async function learnFromYouTubeUrls(dept, urls, setStep){
  const _step = (typeof setStep==="function")?setStep:function(){};
  const a = AGENTS[dept]; const bm = DEPT_BENCHMARK[dept];
  if(!a) throw new Error("유효한 부서가 아닙니다");
  if(!geminiKey()) throw new Error("GEMINI_API_KEY 미설정 — 영상 분석 불가");
  const list = (urls||[]).slice(0,3);
  if(!list.length) throw new Error("분석할 유튜브 URL이 없습니다");
  _step("유튜브 영상 "+list.length+"편 분석 중");
  const videos = [];   // 영상별 구조화 학습 결과(어디서 → 요점 → 이해 → 추리 → 비전)
  for (const u of list){
    try{ videos.push(await learnFromYouTubeVideo(u)); }
    catch(e){ videos.push({ url:u, ok:false, error:String(e.message||e).slice(0,140) }); }
  }
  const okVids = videos.filter(v=>v.ok);
  const okCount = okVids.length;
  if(!okCount){
    recordLearnLog({ dept, deptKr:a.kr, kind:"youtube", ok:false, analyzed:0, failed:videos.length, videos, note:"영상 분석 전부 실패" });
    saveDB();
    throw new Error("영상을 분석하지 못했어요 (비공개·미등록 영상이거나 키 권한 문제)");
  }
  const prior = knowledgeText(dept);
  const priorLen = (prior||"").length;
  // 구조화된 학습 사슬을 재료로 합쳐 Claude가 품질 공식으로 통합·발전
  const learnBlock = okVids.map((v,i)=>{
    if(v.unstructured) return "[영상 "+(i+1)+"] "+v.url+"\n관찰: "+(v.raw||"");
    const mm = (v.keyMoments||[]).map(m=>"  - ["+(m.at||"")+"] "+(m.observed||"")).join("\n");
    return "[영상 "+(i+1)+"] "+v.url
      + (mm?("\n· 주목 구간:\n"+mm):"")
      + (v.keyPoint?("\n· 요점: "+v.keyPoint):"")
      + (v.understanding?("\n· 이해: "+v.understanding):"")
      + (v.reasoning?("\n· 추론·근거: "+v.reasoning):"")
      + (v.vision?("\n· 적용 비전: "+v.vision):"");
  }).join("\n\n");
  const sys = "너는 민앤팜(고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석 전문가다. 방금 실제 유튜브 영상을 화면까지 직접 분석해 '주목 구간 → 요점 → 이해 → 추론 → 적용 비전'으로 정리했다. "
    + "이 학습을 '우리가 결과물을 만들 때 그대로 적용할 구체적 품질 공식·체크리스트'로 뽑아, 기존 축적 전문성에 통합·발전시켜라. "
    + "추상적 조언 말고 바로 실행 가능한 구체 기준으로(예: '첫 3초에 결과 화면 먼저 보여주기', '컷 길이 2~3초 유지', '자막은 2줄 이내 굵게'). "
    + "형식(이 형식만, 한국어):\n핵심 품질 공식: (5~8개 체크리스트)\n반드시 지킬 것: (3~5개)\n피해야 할 것: (2~4개)\n다음 학습 과제: (1~2개)";
  const ctx = "[기존 축적 전문성]\n"+(prior||"(아직 없음)")+"\n\n[방금 직접 분석·학습한 유튜브 영상]\n"+learnBlock;
  const formula = await anthropic(sys, ctx, 1800);
  const cr = commitKnowledge(dept, formula, "유튜브 영상 직접 학습("+okCount+"편)");
  DB.deptMemory = DB.deptMemory || {}; DB.deptMemory[dept] = DB.deptMemory[dept]||[];
  DB.deptMemory[dept].push({ at:Date.now(), instruction:"[유튜브 영상 학습]", note:okCount+"편 분석: "+okVids.map(v=>v.keyPoint||v.url).join(" / ").slice(0,180) });
  if(DB.deptMemory[dept].length>40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
  DB.exp = DB.exp || {}; DB.exp[dept] = (DB.exp[dept]||0) + 3;
  // 정확한 학습 이력: 언제 · 어떤 영상 · 어느 구간에서 무슨 요점→추론→비전 · 지식 갱신량 · 새 공식
  recordLearnLog({ dept, deptKr:a.kr, kind:"youtube", ok:(cr.saved!==false), kept:(cr.kept===true),
    analyzed:okCount, failed:videos.length-okCount, videos, priorLen, resultLen:(formula||"").length,
    result:String(formula||"").slice(0,500) });
  saveDB();
  await absorbToLeader([dept], "유튜브 영상");   // 팀장이 이 부서 학습을 흡수
  return { ok:true, dept, analyzed:okCount, failed:videos.length-okCount, videos, knowledge:formula };
}
// 학습 작업 큐(영상 분석은 몇 분 걸림 → 앱을 닫아도 계속 진행, 완료 시 카톡)
function trimLearnJobs(){
  DB.learnJobs = DB.learnJobs || [];
  if(DB.learnJobs.length>15) DB.learnJobs = trimArchive(DB.learnJobs, 15, "learnJobs", null);
}
async function runLearnJob(id, appUrl){
  const j = (DB.learnJobs||[]).find(x=>String(x.id)===String(id));
  if(!j) return;
  j.status="running"; j.startedAt=Date.now(); saveDB();
  beginJobMode();   // 작업 중 한도로 끊기지 않게
  if (j.forceFree) beginForceFree();   // 무료 우회로 승인된 작업
  try{
    const setStep = (st)=>{ try{ logStep(j, st); }catch(_){} };
    const isAuto = (j.dept==="auto") && (j.kind==="youtube" || j.kind==="web");
    const out = isAuto              ? await autoRouteLearn(j.urls||[], j.kind, setStep)
              : (j.kind==="youtube") ? await learnFromYouTubeUrls(j.dept, j.urls||[], setStep)
              : (j.kind==="web")     ? await learnFromWebUrls(j.dept, j.urls||[], setStep)
              : (j.kind==="deep")    ? await deepLearnPipeline(j)
              : await learnFromBenchmark(j.dept, setStep);
    if(!out || out.ok===false) throw new Error((out&&out.note)||"학습 보류");
    j.status="done"; j.doneAt=Date.now(); j.knowledge=out.knowledge||""; j.analyzed=out.analyzed||0; j.step="완료";
    if(j.kind==="deep"){ j.result = { goal:out.goal, kind:out.kind, round:out.round, score:out.score, scored:out.scored,
      depts:out.depts, guides:out.guides, example:out.example, review:out.review, updated:out.updated }; }
    trimLearnJobs(); saveDB();
    if(out && out.auto){ j.autoDepts = (out.depts||[]).map(d=>d.kr); }
    const nm = out&&out.auto ? ("자동배정("+((out.depts||[]).map(d=>d.kr).join(", ")||"-")+")")
             : (AGENTS[j.dept] ? AGENTS[j.dept].kr : j.dept);
    const what = (out&&out.auto) ? ("\n배운 부서: "+((out.depts||[]).map(d=>d.kr).join(", ")||"-")+"\n핵심: "+(out.reason||""))
              : (j.kind==="youtube") ? (" — 유튜브 "+(out.analyzed||0)+"편 분석")
               : (j.kind==="web")     ? (" — 웹페이지 "+(out.analyzed||0)+"개 분석")
               : (j.kind==="deep")    ? ("\n"+out.round+"라운드 · "+(out.scored===false?"검수 채점 불가(형식 오류 — 자료 학습은 반영됨)":("검수점수 "+out.score+"/100"))+" · 갱신 부서: "+(out.updated||[]).join(", ")) : "";
    const title = (j.kind==="deep") ? "🏢 전 부서 협업 심화학습 완료" : ("📚 "+nm+" 부서 학습 완료");
    if (j.kind==="youtube" && out && Array.isArray(out.videos) && out.videos.length){
      // 유튜브 학습은 '어떤 영상 → 무슨 요점→근거→비전'을 카톡에 그대로 담아 보낸다
      const clip=(s,n)=>String(s||"").trim().slice(0,n);
      const blocks = out.videos.map(function(v){
        if(!v.ok) return "🎬 "+v.url+"\n  ❌ 학습 실패: "+clip(v.error,90);
        if(v.unstructured) return "🎬 "+v.url+"\n  · "+clip(v.raw,140);
        let s = "🎬 "+v.url;
        if(v.keyPoint)  s += "\n  💡 요점: "+clip(v.keyPoint,110);
        if(v.reasoning) s += "\n  🔗 근거: "+clip(v.reasoning,110);
        if(v.vision)    s += "\n  🚀 비전: "+clip(v.vision,110);
        return s;
      });
      const msg = "📚 "+nm+" 유튜브 학습 완료 ("+(out.analyzed||0)+"편)\n\n"+blocks.join("\n\n")+"\n\n✅ 품질 공식이 갱신됐어요.";
      kakaoNotify(msg, String(appUrl||"")).catch(()=>{});
    } else {
      const learnedSummary = String(out.knowledge||"").replace(/\r/g,"").split("\n").map(s=>s.trim()).filter(Boolean).slice(0,5).join("\n").slice(0,350);
      const extra = learnedSummary ? ("\n\n📌 이번에 배운 것:\n"+learnedSummary) : "";
      kakaoNotify(title+what+extra+"\n\n품질 공식이 갱신됐어요. 이제 결과물에 반영됩니다.", String(appUrl||"")).catch(()=>{});
    }
    // 학습 결과를 실제로 쓰려면 앱 자체를 바꿔야 하는지 팀장이 판단 → 필요하면 '승인 요청'(승인 전 적용 금지)
    if (j.kind==="youtube" || j.kind==="web" || j.kind==="deep"){
      try{
        const ctxSummary = (j.kind==="deep")
          ? ("협업 심화학습 / 목표: "+((out.goal)||"")+" / 검수점수 "+(out.score||0)+" / 부족분: "+(((out.review||{}).gaps)||[]).join(" ; ").slice(0,600))
          : ((j.kind==="youtube"?"유튜브 영상":"웹페이지")+" 학습 / 부서: "+nm+" / 새 품질 공식:\n"+String(out.knowledge||"").slice(0,1500));
        const pr = await proposePlatformChange(ctxSummary, { label:(j.kind==="deep"?"협업 심화학습 결과":(j.kind==="youtube"?"유튜브 영상 학습 결과":"웹페이지 학습 결과")) });
        if (pr){ j.proposalId = pr.id; saveDB(); notifyProposal(pr, appUrl); }
      }catch(e){ logError("proposeAfterLearn", e); }
    }
  }catch(e){
    failJob(j, e, "learn-job");

    // ═══ v246: 쿼터 소진으로 실패한 학습은 '자동 재큐' ═══
    //   기존 재큐는 '서버 재시작'만 커버했다. 쿼터(RESOURCE_EXHAUSTED) 실패는 그대로 죽었다.
    //   쿼터는 시간이 지나면 풀리므로, 쿨다운 뒤 자동으로 다시 돌린다 (최대 2회).
    if(j.errorKind === "rate" || j.errorKind === "quota"){
      j.requeues = (j.requeues||0) + 1;
      if(j.requeues <= 2){
        const waitMs = Math.max(10*60*1000, (geminiCooldownUntil||0) - Date.now() + 60*1000);   // 최소 10분, 쿨다운 끝나고 1분 뒤
        const mins = Math.round(waitMs/60000);
        j.status = "queued"; j._requeued = true; delete j.error;
        logStep(j, "⏳ Gemini 쿼터 소진 — "+mins+"분 뒤 자동 재시도 ("+j.requeues+"/2). 앱을 꺼도 서버가 알아서 다시 돌려요.");
        saveDB();
        setTimeout(()=>{
          const jj = (DB.learnJobs||[]).find(x=>String(x.id)===String(j.id));
          if(!jj || jj.status!=="queued" || !jj._requeued) return;
          jj._requeued = false; saveDB();
          logStep(jj, "🔄 쿼터 회복 — 학습 자동 재시도 시작 ("+jj.requeues+"/2)");
          runLearnJob(jj.id).catch(err=>logError("learn-requeue", err));
        }, waitMs);
        try{ kakaoNotify("⏳ 학습 대기 — Gemini 무료 한도 소진\n"+mins+"분 뒤 자동으로 다시 시도합니다 ("+j.requeues+"/2)"); }catch(_){}
        endJobMode();
        return;                                        // 실패 알림을 보내지 않고 조용히 재큐
      }
      j.error = "Gemini 무료 한도 소진 — 자동 재시도 2회를 모두 썼어요. 잠시 뒤 직접 다시 시도하거나, 설정에서 유료 Gemini를 켜주세요.";
      saveDB();
    }

    const who = (j.kind==="deep") ? "협업 심화학습"
              : (j.dept==="auto") ? "자동배정 학습"
              : (AGENTS[j.dept] ? AGENTS[j.dept].kr+" 학습" : String(j.dept));
    kakaoNotify("⚠️ 학습 실패 — "+who+"\n사유: "+j.error).catch(()=>{});
  } finally { if (j.forceFree) endForceFree(); endJobMode(); }
}
// 유료 모드면 학습도 실행 전에 비용을 알려주고 승인받는다 (무료면 그냥 진행)
function gatePaidLearn(res, kind, payload, appUrl){
  if(!paidModeOn()) return false;                     // 무료 → 게이트 없음
  const estKind = (kind==="deep") ? "deep-learn"
                : (kind==="youtube") ? "learn-youtube"
                : (kind==="benchmark") ? "learn-web" : "learn-web";
  const est = estimateJob(estKind, {});
  est.paid = est.paid.length ? est.paid : ["유료 Gemini 키"];
  est.freeAlternative = "무료 Gemini 키로 진행(속도·한도 제한 있을 수 있음)";
  const ap = createCostApproval("learn-"+kind, Object.assign({}, payload, { appUrl:String(appUrl||"") }), est);
  ap.appUrl = String(appUrl||""); saveDB();
  res.json({ ok:true, pendingApproval:true, approvalId:ap.id, estKrw:est.estKrw, paid:est.paid,
    note:"유료 자원이 필요해 승인을 요청했어요. 카카오톡 또는 앱에서 승인·무료우회·취소를 선택하세요." });
  return true;
}
// 유튜브 URL 학습 접수 (즉시 응답 → 백그라운드 분석 → 부서 지식 반영)
app.post("/api/learn/youtube-apply", (req,res)=>{
  try{
    const b=req.body||{};
    const dept=String(b.dept||"auto").trim();
    if(dept!=="auto" && !AGENTS[dept]) return res.status(400).json({ error:"유효한 부서가 필요합니다" });
    const urls=(Array.isArray(b.urls)?b.urls:String(b.urls||"").split("\n"))
      .map(u=>String(u).trim()).filter(u=>/youtube\.com\/watch\?v=|youtu\.be\//.test(u)).slice(0,3);
    if(!urls.length) return res.status(400).json({ error:"유효한 유튜브 URL이 없어요 (youtube.com/watch?v=… 또는 youtu.be/… 형식)" });
    if(gatePaidLearn(res, "youtube", { dept, urls }, b.appUrl)) return;   // 유료면 먼저 승인
    DB.learnJobs = DB.learnJobs || [];
    const job={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), kind:"youtube", dept, urls, status:"queued", at:Date.now() };
    DB.learnJobs.push(job); trimLearnJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued", count:urls.length });
    setImmediate(()=>{ runLearnJob(job.id, String(b.appUrl||"")).catch(e=>logError("runLearnJob", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 웹 벤치마크 학습도 백그라운드로 접수
app.post("/api/learn/benchmark-start", (req,res)=>{
  try{
    let dept=String((req.body&&req.body.dept)||"auto");
    if(dept==="auto"){   // 팀장이 순번대로 부서를 정함
      const order=Object.keys(DEPT_BENCHMARK);
      dept = order[((DB.benchmarkTurn||0)) % order.length];
      DB.benchmarkTurn = ((DB.benchmarkTurn||0)+1) % order.length;
    }
    if(!AGENTS[dept]) return res.status(400).json({ error:"유효한 부서가 필요합니다" });
    if(gatePaidLearn(res, "benchmark", { dept }, (req.body&&req.body.appUrl))) return;   // 유료면 먼저 승인
    DB.learnJobs = DB.learnJobs || [];
    const job={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), kind:"benchmark", dept, status:"queued", at:Date.now() };
    DB.learnJobs.push(job); trimLearnJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued" });
    setImmediate(()=>{ runLearnJob(job.id, String((req.body&&req.body.appUrl)||"")).catch(e=>logError("runLearnJob", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/learn/status", (req,res)=>{
  const j=(DB.learnJobs||[]).find(x=>String(x.id)===String(req.query.id||""));
  if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, kind:j.kind, dept:j.dept, status:j.status, step:j.step||"", steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0,
    analyzed:j.analyzed||0, autoDepts:j.autoDepts||null, knowledge:(j.status==="done"?(j.knowledge||""):""),
    result:(j.status==="done" && j.kind==="deep") ? (j.result||null) : null });
});
// ===== 학습 인프라 진단: 구글검색·유튜브·웹수집이 '왜' 실패하는지 진짜 에러를 그대로 보여준다 =====
async function probeGeminiSearch(){
  const key = geminiKey();
  if(!key) return { ok:false, reason:"GEMINI_API_KEY(또는 GOOGLE_API_KEY) 미설정 — Render 환경변수 확인" };
  const models = GEM_MODELS;
  const tried = [];
  for(const mdl of models){
    try{
      const url = "https://generativelanguage.googleapis.com/v1beta/models/"+mdl+":generateContent";
      const body = { contents:[{ parts:[{ text:"한국 전라남도 고흥의 특산물을 한 문장으로 알려줘." }] }], tools:[{ google_search:{} }], generationConfig:{ maxOutputTokens:200 } };
      const r = await fetch(url, { method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key }, body: JSON.stringify(body) });
      const raw = await r.text(); let dj={}; try{ dj=JSON.parse(raw); }catch(_){}
      if(dj.error){ tried.push({ model:mdl, http:r.status, ok:false, code:String(dj.error.status||dj.error.code||""), reason:String(dj.error.message||"").slice(0,280) }); continue; }
      const cand=(dj.candidates||[])[0]||{}; const parts=(cand.content||{}).parts||[];
      const t=parts.map(p=>p.text||"").join("").trim();
      const grounded = !!(((cand.groundingMetadata||{}).groundingChunks)||[]).length;
      tried.push({ model:mdl, http:r.status, ok:!!t, grounded, sample:t.slice(0,120) });
      if(t) return { ok:true, tried };
    }catch(e){ tried.push({ model:mdl, ok:false, reason:String(e.message||e).slice(0,280) }); }
  }
  return { ok:false, tried };
}
async function probeYouTube(u){
  const key = geminiKey(); if(!key) return { ok:false, reason:"키 없음" };
  if(!/youtube\.com\/watch\?v=|youtu\.be\//.test(String(u||""))) return { ok:false, reason:"유효한 유튜브 URL 아님" };
  try{
    const url="https://generativelanguage.googleapis.com/v1beta/models/"+GEM_MODELS[0]+":generateContent";
    const body={ contents:[{ parts:[ {fileData:{fileUri:u}}, {text:"이 영상의 주제를 한 문장으로 요약해."} ] }], generationConfig:{maxOutputTokens:150} };
    const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key},body:JSON.stringify(body)});
    const raw=await r.text(); let dj={}; try{dj=JSON.parse(raw);}catch(_){}
    if(dj.error) return { ok:false, http:r.status, code:String(dj.error.status||dj.error.code||""), reason:String(dj.error.message||"").slice(0,280) };
    const t=(((dj.candidates||[])[0]||{}).content||{}).parts||[]; const s=t.map(p=>p.text||"").join("").trim();
    return { ok:!!s, http:r.status, sample:s.slice(0,120) };
  }catch(e){ return { ok:false, reason:String(e.message||e).slice(0,280) }; }
}
async function probeWeb(u){
  try{ const h=await fetchPageText(u); return { ok:!!(h&&h.length>200), len:(h||"").length }; }
  catch(e){ return { ok:false, reason:String(e.message||e).slice(0,280) }; }
}
// GET /api/learn/diagnose?yt=<유튜브URL>&web=<웹URL>  — 셋 다 실제로 때려보고 진짜 원인 반환
app.get("/api/learn/diagnose", async (req,res)=>{
  const ytUrl = String((req.query&&req.query.yt)||"").trim();
  const webUrl = String((req.query&&req.query.web)||"https://www.goheung.go.kr").trim();
  const out = {
    at: Date.now(),
    key: { present: !!geminiKey(),
           source: process.env.GEMINI_API_KEY ? "GEMINI_API_KEY" : (process.env.GOOGLE_API_KEY ? "GOOGLE_API_KEY" : "없음"),
           paidAvailable: paidKeyAvailable(), paidModeOn: paidModeOn() },
    cooldown: { active: Date.now()<geminiCooldownUntil, untilSec: Math.max(0,Math.ceil((geminiCooldownUntil-Date.now())/1000)), streak: gemini429Streak },
    searchesToday: (typeof searchesToday==="function") ? searchesToday() : 0
  };
  try{ out.search = await probeGeminiSearch(); }catch(e){ out.search={ ok:false, reason:String(e.message||e).slice(0,280) }; }
  try{ const u = await freeSearchUrls("고흥 특산물 유자 마케팅", 5); out.freeSearch = { ok:u.length>0, count:u.length, urls:u.slice(0,3) }; }catch(e){ out.freeSearch={ ok:false, reason:String(e.message||e).slice(0,200) }; }
  if(ytUrl){ try{ out.youtube = await probeYouTube(ytUrl); }catch(e){ out.youtube={ ok:false, reason:String(e.message||e).slice(0,280) }; } }
  try{ out.web = await probeWeb(webUrl); }catch(e){ out.web={ ok:false, reason:String(e.message||e).slice(0,280) }; }
  res.json({ ok:true, diagnose: out });
});
// 유료(grounding) 웹조사 예상 비용 — 소비 토큰·구글검색 요금을 원화로 산출해 보여준다
app.get("/api/research/cost", (req,res)=>{
  const rates = geminiRates();                 // per 1M USD (in/out)
  const fx = geminiUsdKrw();
  const GQ_USD = +(process.env.GROUNDING_PER_QUERY_USD || 0.035);   // 구글검색 grounding 1건 $0.035
  const FREE_GQ = +(process.env.GROUNDING_FREE_PER_DAY || 1500);    // 결제 프로젝트 무료 1,500건/일
  const today = todayStr();
  const gd = (DB.geminiDaily && DB.geminiDaily.date===today) ? DB.geminiDaily : { in:0, out:0, calls:0 };
  const gSearch = searchesToday();
  const tokKrw = (tin,tout)=> Math.round(((tin/1e6)*rates.inM + (tout/1e6)*rates.outM) * fx);
  const calls = gd.calls||0;
  const avgIn = calls ? Math.round(gd.in/calls) : 400;    // 조사 1회 추정 입력 토큰
  const avgOut = calls ? Math.round(gd.out/calls) : 1400; // 조사 1회 추정 출력 토큰
  const perCallTokenKrw = tokKrw(avgIn, avgOut);
  const perCallGroundKrw = Math.round(GQ_USD * fx);
  const todayTokenKrw = tokKrw(gd.in, gd.out);
  const paidGround = Math.max(0, gSearch - FREE_GQ);
  const todayGroundKrw = Math.round(paidGround * GQ_USD * fx);
  res.json({ ok:true,
    rates:{ inPerM:rates.inM, outPerM:rates.outM, usdKrw:fx, groundingPerQueryUsd:GQ_USD, freeGroundingPerDay:FREE_GQ },
    today:{ groundingSearches:gSearch, tokIn:gd.in, tokOut:gd.out, calls },
    perCall:{ avgIn, avgOut, tokenKrw:perCallTokenKrw, groundingKrw:perCallGroundKrw, totalKrw:perCallTokenKrw+perCallGroundKrw },
    todayCost:{ tokenKrw:todayTokenKrw, groundingKrw:todayGroundKrw, totalKrw:todayTokenKrw+todayGroundKrw, freeGroundingLeft:Math.max(0, FREE_GQ-gSearch) }
  });
});
// 학습 이력 조회: 언제·어떤 영상/페이지로·무슨 결과를 냈는지 (유튜브는 영상별 상세 포함)
app.get("/api/learn/history", (req,res)=>{
  const dept = String((req.query&&req.query.dept)||"").trim();
  let list = (DB.learnLog||[]);
  if(dept && dept!=="auto" && dept!=="ops") list = list.filter(x=>x.dept===dept);
  res.json({ ok:true, rows: list.slice(-20).reverse() });
});
// 현재 부서 지식(품질 공식) 조회
app.get("/api/learn/knowledge", (req,res)=>{
  const dept=String(req.query.dept||"");
  if(dept){ const k=(DB.deptKnowledge||{})[dept]; return res.json({ ok:true, dept, knowledge:(k&&k.text)||"", at:(k&&k.at)||0, source:(k&&k.benchmark)||"" }); }
  res.json({ ok:true, all: Object.keys(DB.deptKnowledge||{}).map(d=>({ dept:d, source:(DB.deptKnowledge[d].benchmark||""), at:DB.deptKnowledge[d].at||0 })) });
});
// ===== 웹페이지(홈페이지·상세페이지) URL을 직접 학습시켜 부서 전문성에 반영 =====
async function fetchDirect(url){
  const ctrl = new AbortController();
  const to = setTimeout(()=>{ try{ctrl.abort();}catch(_){}}, 22000);
  try{
    const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
    const r = await fetch(url, { signal:ctrl.signal, redirect:"follow", headers:{
      "User-Agent": UA,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8"
    }});
    if(!r.ok) throw new Error("HTTP "+r.status);
    let html = await r.text();
    // 분석에 방해되는 것 제거(스크립트/주석/base64), 구조·카피·스타일 힌트는 보존
    html = html.replace(/<script[\s\S]*?<\/script>/gi, " ")
               .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
               .replace(/<!--[\s\S]*?-->/g, " ")
               .replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/gi, "[이미지]")
               .replace(/\s{2,}/g, " ");
    return html.slice(0, 60000);   // 토큰 보호
  } finally { clearTimeout(to); }
}
// 리더 프록시(Jina Reader) — 봇 차단·JS 전용 페이지도 대신 렌더해 깨끗한 텍스트로 반환(무료, 키 선택)
async function fetchViaReader(url){
  const ctrl = new AbortController();
  const to = setTimeout(()=>{ try{ctrl.abort();}catch(_){}}, 30000);
  try{
    const headers = { "Accept":"text/plain", "X-Return-Format":"text", "X-Timeout":"25" };
    if(process.env.JINA_API_KEY) headers["Authorization"] = "Bearer "+process.env.JINA_API_KEY;   // 있으면 한도 상향(없어도 무료 동작)
    const r = await fetch("https://r.jina.ai/"+url, { signal:ctrl.signal, redirect:"follow", headers });
    if(!r.ok) throw new Error("reader HTTP "+r.status);
    const t = await r.text();
    return String(t||"").replace(/\s{3,}/g," ").slice(0, 60000);
  } finally { clearTimeout(to); }
}
// 페이지 본문 가져오기: ① 직접 → 부족/차단 시 ② 리더 프록시로 폴백(봇 차단 커머스 사이트 대응)
async function fetchPageText(url){
  let direct = "";
  try{ direct = await fetchDirect(url); }catch(e){ direct = ""; }
  if(direct && direct.length > 500) return direct;              // 직접 본문이 충분하면 사용
  try{ const rd = await fetchViaReader(url); if(rd && rd.length > 200) return rd; }catch(_){}   // 차단·JS전용 → 리더
  if(direct && direct.length > 200) return direct;              // 리더도 실패 시 직접본문이라도
  throw new Error("페이지를 가져오지 못했어요 (봇 차단·JS 전용·로그인 필요일 수 있어요)");
}
// ===== 무료 웹조사 계층 =====
// DuckDuckGo 결과 HTML에서 결과 URL 추출(리다이렉트 uddg 디코딩 + 직접링크 폴백)
function extractDdgUrls(html){
  const out=[], seen={};
  const re=/[?&]uddg=([^&"']+)/g; let m;
  while((m=re.exec(html))){ try{ const u=decodeURIComponent(m[1]); if(/^https?:\/\//.test(u)&&!/duckduckgo\.com/.test(u)&&!seen[u]){ seen[u]=1; out.push(u);} }catch(_){} }
  if(out.length<3){ const re2=/href="(https?:\/\/[^"]+)"/g; let m2; while((m2=re2.exec(html))){ const u=m2[1]; if(!/duckduckgo\.com|w3\.org/.test(u)&&!seen[u]){ seen[u]=1; out.push(u);} } }
  return out;
}
// 무료 웹검색: 검색어 → 결과 URL 목록. 여러 무료 제공자를 순차 시도, 실패 시 [].
async function freeSearchUrls(query, n){
  const want = n||5;
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
  const providers = [
    "https://lite.duckduckgo.com/lite/?q="+encodeURIComponent(query),
    "https://html.duckduckgo.com/html/?q="+encodeURIComponent(query)
  ];
  for(const purl of providers){
    const ctrl=new AbortController(); const to=setTimeout(()=>{try{ctrl.abort();}catch(_){}}, 12000);
    try{
      const r = await fetch(purl, { signal:ctrl.signal, redirect:"follow", headers:{ "User-Agent":UA, "Accept":"text/html,application/xhtml+xml", "Accept-Language":"ko-KR,ko;q=0.9,en;q=0.8" }});
      if(!r.ok){ clearTimeout(to); continue; }
      const html = await r.text(); clearTimeout(to);
      const urls = extractDdgUrls(html).slice(0, want);
      if(urls.length) return urls;
    }catch(e){ clearTimeout(to); }
  }
  return [];
}
// 통합 웹조사: 모드에 따라 ①(유료)grounding 먼저 → ②무료검색+본문+종합 → ③모델기억. 하드 실패 없음.
//  mode: "paid"=grounding 시도(결제/유료키 필요, 진짜 구글검색) / "free"=grounding 건너뛰고 바로 무료검색(비용·429 없음)
async function researchWeb(query, maxTok, mode){
  const want = maxTok || 1400;
  const m = mode || ((DB.state && DB.state.researchMode) || "free");
  let groundedText = "", groundErr = "";
  // ① 유료 모드에서만 grounding 시도 (무료 모드는 429 낭비·비용 없이 곧장 무료검색)
  if (m === "paid"){
    try{
      const g = await geminiSearch(query, want);
      const txt = String((g&&g.text)||"").trim();
      const src = (g&&g.sources)||[];
      if(txt && src.length) return { text:txt, sources:src, via:"grounding" };
      groundedText = txt;   // 근거 없이 텍스트만 = 모델기억 → 무료검색 먼저 시도 후 폴백
    }catch(e){ groundErr = String(e.message||e).slice(0,120); }
  }
  // ② 무료 웹검색 → 상위 페이지 본문 읽기 → Claude가 사실 위주로 종합
  try{
    const urls = await freeSearchUrls(query, 5);
    if(urls.length){
      const picked = urls.slice(0,3), pages=[];
      for(const u of picked){ try{ const h=await fetchPageText(u); if(h && h.length>200) pages.push("[출처] "+u+"\n"+h.slice(0,12000)); }catch(_){} }
      if(pages.length){
        const sys = "아래는 '"+query+"'로 실제 웹에서 찾은 페이지들이다. 핵심 사실만 근거와 함께 한국어로 정리하라. 특히 '무엇이 이것을 고품질로 만드는가'의 구체 요소(구조·구성·디자인·카피·수치 기준)를 뽑아라. 추측 금지, 페이지에 있는 사실만.";
        const summary = await anthropic(sys, pages.join("\n\n---\n\n").slice(0,24000), want);
        if(summary && summary.trim()) return { text:summary.trim(), sources:picked.map(u=>({ title:u, uri:u })), via:"free-web" };
      }
    }
  }catch(e){ /* 무료검색 실패 → 모델기억 폴백 */ }
  // ③ (유료 모드에서) grounding이 준 모델기억 텍스트라도 있으면 사용
  if(groundedText) return { text:groundedText, sources:[], via:"model-grounding" };
  // ④ 최종: 순수 모델기억
  try{ const t = await geminiText("아래 주제를 아는 범위에서 핵심만 정리하라(지금은 웹조사가 불가한 상태): "+query, want); if(t && t.trim()) return { text:t.trim(), sources:[], via:"model" }; }catch(_){}
  throw new Error("web-research 실패"+(groundErr?(": "+groundErr):""));
}
async function learnFromWebUrls(dept, urls, setStep){
  const _step = (typeof setStep==="function")?setStep:function(){};
  const a = AGENTS[dept];
  if(!a) throw new Error("유효한 부서가 아닙니다");
  const list = (urls||[]).slice(0,3);
  if(!list.length) throw new Error("분석할 웹페이지 URL이 없습니다");
  const notes = [];
  let _i=0;
  for (const u of list){
    _i++; _step("웹페이지 "+_i+"/"+list.length+" 읽는 중");
    try{
      const html = await fetchPageText(u);
      if(html && html.length>200) notes.push("[페이지] "+u+"\n"+html);
    }catch(e){ /* 실패한 URL은 건너뜀 */ }
  }
  if(!notes.length) throw new Error("페이지를 가져오지 못했어요 (접속 차단·로그인 필요·잘못된 주소)");
  _step("웹페이지 품질 공식 추출 중");
  const prior = knowledgeText(dept);
  const sys = "너는 민앤팜(고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석 전문가다. 아래는 실제 웹페이지의 HTML이다. "
    + "이 페이지가 '무엇 때문에 고품질인지'를 분석해, 우리가 결과물을 만들 때 그대로 적용할 구체적 품질 공식·체크리스트를 뽑아라. "
    + "특히 관찰하라: 섹션 구성과 순서, 첫 화면(히어로)의 구조, 카피의 어조·문장 길이, CTA 위치·문구, 이미지와 텍스트 비율, 여백·타이포그래피 힌트(클래스명·인라인 스타일), 스크롤 흐름. "
    + "HTML 코드를 그대로 베끼지 말고, '왜 좋은지'의 원리와 재사용 가능한 기준으로 바꿔 써라. "
    + "기존 축적 전문성과 통합·발전시켜라. 형식(이 형식만, 한국어):\n핵심 품질 공식: (5~8개 체크리스트)\n왜 통하나(원리): (위 공식이 왜 통하는지 12살도 이해하게 2~3줄로 — 이유를 알아야 응용 가능)\n반드시 지킬 것: (3~5개)\n피해야 할 것: (2~4개)\n다음 학습 과제: (조사하다 아직 확실치 않은 빈틈 1~2개)";
  const ctx = "[기존 축적 전문성]\n"+(prior||"(아직 없음)")+"\n\n[분석할 실제 웹페이지]\n"+notes.join("\n\n---\n\n");
  const formula = await anthropic(sys, ctx, 1800);
  commitKnowledge(dept, formula, "웹페이지 직접 학습("+notes.length+"개)");
  DB.deptMemory = DB.deptMemory || {}; DB.deptMemory[dept] = DB.deptMemory[dept]||[];
  DB.deptMemory[dept].push({ at:Date.now(), instruction:"[웹페이지 학습]", note:notes.length+"개 분석 → 품질 공식 갱신" });
  if(DB.deptMemory[dept].length>40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
  DB.exp = DB.exp || {}; DB.exp[dept] = (DB.exp[dept]||0) + 3;
  saveDB();
  await absorbToLeader([dept], "웹페이지");   // 팀장이 이 부서 학습을 흡수
  recordLearnLog({ dept, deptKr:(AGENTS[dept]?AGENTS[dept].kr:dept), kind:"web", ok:true, analyzed:notes.length, urls:(urls||[]).slice(0,4), note:notes.length+"개 웹페이지 분석 → 품질 공식 갱신" });
  return { ok:true, dept, analyzed:notes.length, knowledge:formula };
}
app.post("/api/learn/web-apply", (req,res)=>{
  try{
    const b=req.body||{};
    const dept=String(b.dept||"auto").trim();
    if(dept!=="auto" && !AGENTS[dept]) return res.status(400).json({ error:"유효한 부서가 필요합니다" });
    const urls=(Array.isArray(b.urls)?b.urls:String(b.urls||"").split("\n"))
      .map(u=>String(u).trim()).filter(u=>/^https?:\/\/.+/.test(u)).slice(0,3);
    if(!urls.length) return res.status(400).json({ error:"유효한 웹페이지 URL이 없어요 (https:// 로 시작)" });
    if(gatePaidLearn(res, "web", { dept, urls }, b.appUrl)) return;   // 유료면 먼저 승인
    DB.learnJobs = DB.learnJobs || [];
    const job={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), kind:"web", dept, urls, status:"queued", at:Date.now() };
    DB.learnJobs.push(job); trimLearnJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued", count:urls.length });
    setImmediate(()=>{ runLearnJob(job.id, String(b.appUrl||"")).catch(e=>logError("runLearnJob", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 학습 작업 목록(학습 탭에서 이력 표시)
app.get("/api/learn/list", (req,res)=>{
  res.json({ ok:true, jobs:(DB.learnJobs||[]).slice(-12).map(j=>({
    id:j.id, kind:j.kind, dept:j.dept, status:j.status, at:j.at, doneAt:j.doneAt||0, startedAt:j.startedAt||0, step:j.step||"",
    error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0, analyzed:j.analyzed||0, urls:(j.urls||[]).length })) });
});
// ===== 🏢 전 부서 협업 심화 학습 =====
// 팀장 배정 → 부서별 가이드라인 → 제작부 예제 → 검수부 채점 → (부족하면 2라운드) → 부서 지식 갱신
function stripFences(t){ return String(t||"").replace(/^```[a-z]*\s*/i,"").replace(/```\s*$/,"").trim(); }
function safeJson(t, fallback){
  try{ return JSON.parse(stripFences(t)); }
  catch(e){
    const m = String(t||"").match(/\{[\s\S]*\}/);
    if(m){ try{ return JSON.parse(m[0]); }catch(_){} }
    return fallback;
  }
}
// 채점 텍스트에서 0~100 점수를 안정적으로 추출(JSON이 아니어도 '72/100','점수: 72','72점','Score: 72' 등 커버)
function extractScore(t){
  const s = String(t||"");
  if(!s) return null;
  const pats = [
    /(\d{1,3})\s*\/\s*100\b/,                 // 72/100
    /점수[^\d]{0,8}(\d{1,3})/,                 // 점수: 72 / 점수는 72
    /score[^\d]{0,8}(\d{1,3})/i,              // Score: 72
    /(\d{1,3})\s*점(?!\s*(?:이하|이상|만점))/,   // 72점 (‘100점 만점’ 류 제외)
    /(\d{1,3})\s*(?:out of|\/)\s*100/i
  ];
  for(const p of pats){ const m=s.match(p); if(m){ const n=+m[1]; if(n>=0&&n<=100) return n; } }
  // 라벨이 없을 때 마지막 수단: 리스트 개수(가지/개/편 등)로 오인되지 않는 0~100 숫자
  const m2 = s.match(/\b(\d{1,3})\b(?!\s*(?:가지|개|편|명|위|번|라운드|round|%|퍼센트))/i);
  if(m2){ const n=+m2[1]; if(n>=0&&n<=100) return n; }
  return null;
}
// 검수부 채점 파싱: JSON 우선 → 실패 시 텍스트에서 점수 추출. strengths/gaps는 가능한 만큼 보존.
// 채점 텍스트에서 '부족 항목(gaps)'을 추출 — JSON이 깨졌을 때도 2라운드 방향을 잡을 수 있게
function extractGaps(t){
  const s = String(t||"").replace(/\r/g,"");
  const m = s.match(/(?:부족한?\s*점?|부족분|개선점?|보완|gaps?)\s*[:：]?\s*([\s\S]*?)(?:\n\s*(?:강점|점수|score|코칭|총평|strengths)\s*[:：\s]|$)/i);
  const seg = m ? m[1] : "";
  const out = [];
  seg.split(/\n|·|•|;|、|,|\d+[.)]\s*|(?:^|\s)-\s+/m)
     .map(x=>x.replace(/^[\s"'\-–—•·]+|[\s"']+$/g,"").trim())
     .filter(x=>x && x.length>=4 && !/^\d+$/.test(x))
     .slice(0,6).forEach(x=>out.push(x.slice(0,140)));
  return out;
}
function parseReviewScore(raw, fallback){
  const clamp = n => Math.max(0, Math.min(100, Math.round(+n||0)));
  const j = safeJson(raw, null);
  const strengths = (j && Array.isArray(j.strengths)) ? j.strengths : [];
  let gaps = (j && Array.isArray(j.gaps)) ? j.gaps.filter(Boolean) : [];
  if (!gaps.length){ const eg = extractGaps(raw); if (eg.length) gaps = eg; }   // JSON에 gaps 없으면 텍스트에서 추출
  if (j && j.score!=null && !isNaN(+j.score)) return { score:clamp(j.score), strengths, gaps, parsed:"json" };
  const s = extractScore(raw);
  if (s!=null) return { score:clamp(s), strengths, gaps, parsed:"regex" };
  return fallback || { score:0, strengths:[], gaps:["채점 결과를 해석하지 못했어요"], parsed:"fail" };
}
async function gatherMaterial(urls){
  const isYt = (u)=>/youtube\.com\/watch\?v=|youtu\.be\//.test(u);
  const yts = urls.filter(isYt).slice(0,2), webs = urls.filter(u=>!isYt(u)).slice(0,2);
  const parts=[], errs=[];
  for(const u of yts){
    try{ const a=await analyzeYouTube(u, "이 영상의 화면 구성·편집 리듬·자막 스타일·도입 후킹·마무리 CTA를 관찰한 사실 위주로 상세히 분석하라.", 1400);
      if(a&&a.text) parts.push("[유튜브 영상] "+u+"\n"+a.text);
      else errs.push(u+" → 분석 결과 없음"); }
    catch(e){ errs.push(u+" → "+String(e.message||e).slice(0,90)); }
  }
  for(const u of webs){
    try{ const h=await fetchPageText(u);
      if(h&&h.length>200) parts.push("[웹페이지] "+u+"\n"+h.slice(0,40000));
      else errs.push(u+" → 본문이 너무 짧음(차단 페이지일 수 있음)"); }
    catch(e){ errs.push(u+" → "+String(e.message||e).slice(0,90)); }
  }
  if(!parts.length) throw new Error("자료를 가져오지 못했어요 — "+(errs.join(" | ").slice(0,320)||"원인 미상"));
  const kind = yts.length ? (webs.length ? "혼합" : "영상") : "웹페이지";
  return { text: parts.join("\n\n---\n\n"), kind };
}
const DEEP_DEPTS = ["strategy","creation","publishing","analytics","monetization","advisory","scout","editing","graphic"];
async function deepLearnPipeline(job){
  const setStep = (s)=>{ try{ logStep(job, s); }catch(_){} };
  setStep("자료 수집·분석 중");
  const mat = await gatherMaterial(job.urls||[]);
  const material = mat.text.slice(0, 24000);   // 이후 여러 부서가 참조하므로 입력 절약

  // 1) 팀장 오세라: 학습 목표 + 참여 부서 배정
  setStep("팀장(오세라)이 학습 목표·부서 배정 중");
  const ops = AGENTS.ops;
  const sysA = "너는 민앤팜(고흥 특산물)의 '"+ops.no+" "+ops.kr+"' 팀장 오세라다."+ADDRESS
    + " 아래 참고자료("+mat.kind+")를 보고 팀 전체의 학습을 설계하라. "
    + "반드시 JSON만 출력(설명·머리말·마크다운 금지). 형식:\n"
    + '{"goal":"이 자료에서 우리가 배워야 할 핵심 한 줄","depts":[{"dept":"strategy","focus":"이 부서가 집중해서 볼 관점 한 줄"}]}\n'
    + "dept는 반드시 다음 중에서 2~3개만 고르되, 자료 성격에 실제로 기여할 부서만: strategy, publishing, analytics, monetization, scout, editing, graphic. "
    + "(제작·검수 부서는 뒤 단계에서 자동 참여하므로 여기 넣지 마라.)";
  const rawA = await anthropic(sysA, "[참고자료]\n"+material, 900);
  const defA = { goal:"참고자료의 고품질 요소 흡수", depts:[{dept:"strategy",focus:"구성과 메시지 전략"},{dept:"monetization",focus:"전환·설득 구조"}] };
  const assign = safeJson(rawA, defA);
  let picked = (Array.isArray(assign.depts)?assign.depts:[])
    .filter(x=>x&&DEEP_DEPTS.indexOf(x.dept)>=0 && x.dept!=="creation" && x.dept!=="advisory").slice(0,3);
  if(!picked.length) picked = defA.depts;
  const goal = String(assign.goal||defA.goal).slice(0,200);

  // 2) 배정 부서별 가이드라인 도출
  const guides = {};
  for (const p of picked){
    const a = AGENTS[p.dept]; if(!a) continue;
    setStep(a.kr+" 부서가 가이드라인 도출 중");
    const prior = knowledgeText(p.dept);
    const sys = "너는 민앤팜의 '"+a.no+" "+a.kr+"' 부서 전문가다. 역할: "+a.role+ADDRESS+personaLine(p.dept)
      + (prior?("\n\n[기존 축적 전문성]\n"+prior):"")
      + "\n\n[팀장 지시] 학습 목표: "+goal+" / 우리 부서 집중 관점: "+(p.focus||"")
      + "\n아래 참고자료를 우리 부서 관점에서 분석해, 앞으로 결과물에 적용할 '실행 가이드라인'을 5~7개 항목으로 뽑아라. 추상론 금지, 구체적·검증 가능하게. 한국어로 목록만.";
    guides[p.dept] = await genText(sys, "[참고자료]\n"+material.slice(0,16000), 900, workEngine());
  }

  // 3) 제작부: 배운 걸 즉시 적용한 '예제' 제작
  const cre = AGENTS.creation;
  const guideBlock = Object.keys(guides).map(d=>"["+AGENTS[d].kr+" 가이드라인]\n"+guides[d]).join("\n\n");
  const genreHint = (mat.kind==="영상")
    ? "출처가 영상이므로 '30초 영상 기획안 + 컷별 콘티(3~5컷)'를 예제로 만들어라."
    : "출처가 웹페이지이므로 '핵심 섹션만 담은 간결한 HTML 상품/소개 페이지 예제'를 만들어라(완전한 <!DOCTYPE html> 단일 문서, CSS 인라인).";
  const sysC = "너는 민앤팜의 '"+cre.no+" "+cre.kr+"' 부서다."+ADDRESS+personaLine("creation")
    + (knowledgeText("creation")?("\n\n[기존 전문성]\n"+knowledgeText("creation")):"")
    + "\n\n[학습 목표] "+goal+"\n\n"+guideBlock
    + "\n\n위 가이드라인을 실제로 적용해 고흥 특산물 소재의 '예제 결과물'을 만들어라. "+genreHint
    + " 설명 없이 결과물만 출력."+profileContext();
  let round = 1;
  setStep("제작부가 예제 결과물 만드는 중 (1라운드)");
  let example = await anthropic(sysC, "[참고자료 요약]\n"+material.slice(0,8000), 3000);
  example = stripFences(example);

  // 4) 검수부: 원본 기준 채점 + 부족분
  const adv = AGENTS.advisory;
  const sysR = "너는 민앤팜의 '"+adv.no+" "+adv.kr+"' 부서 서다은이다."+ADDRESS
    + " 아래 '참고자료(벤치마크)'의 수준을 기준으로 '우리 예제'를 냉정하게 채점하라. 후하게 주지 마라. "
    + "반드시 JSON만 출력: {\"score\":0~100, \"strengths\":[\"...\"], \"gaps\":[\"부족한 점을 고칠 수 있게 구체적으로\"]}. "
    + "점수가 90 미만이면 gaps를 반드시 1개 이상, '무엇을 어떻게 고쳐야 하는지' 실행 가능하게 채워라(빈 배열 금지).";
  setStep("검수부(서다은)가 채점 중 (1라운드)");
  const rawR = await anthropic(sysR, "[참고자료(벤치마크)]\n"+material.slice(0,10000)+"\n\n[우리 예제]\n"+example.slice(0,10000), 900);
  let review = parseReviewScore(rawR, { score:0, strengths:[], gaps:["채점 결과를 해석하지 못했어요"] });
  let score = review.score;

  // 5) 점수가 낮으면 2라운드: 지적사항 반영 → 재제작 → 재채점 (진짜 자가개선)
  if (score < 80){
    round = 2;
    setStep("제작부가 지적사항 반영해 재제작 중 (2라운드)");
    const gapsList = (review.gaps||[]).filter(Boolean);
    const gapsTxt = gapsList.length
      ? gapsList.map((g,i)=>(i+1)+". "+g).join("\n")
      : "· 참고자료(벤치마크) 대비 우리 예제에서 약한 부분을 스스로 찾아 구체적으로 개선하라: 구성·정보 위계, 여백·타이포, 카피의 설득력, CTA 명확성, 디테일·완성도. 현재 "+score+"점 → 85점 이상을 목표로 확실히 끌어올려라.";
    // 파서가 라벨 없는 산문 지적('0~2초 훅 부재' 등)을 놓칠 수 있어, 검수 원문도 함께 주입(중복은 무해)
    const rawFeedback = String(rawR||"").replace(/```[a-z]*|```/g,"").replace(/\s{2,}/g," ").trim().slice(0,1200);
    const fixBlock = "[검수부 지적사항 — 아래를 하나도 빠짐없이 반영해 고쳐라]\n"+gapsTxt
      + (rawFeedback ? ("\n\n[검수부 원문 피드백(구체 지시 포함) — 여기 적힌 훅 문구·수치 노출 타이밍·UI 가시화 등 모든 지시를 실제로 반영]\n"+rawFeedback) : "");
    const example2 = stripFences(await anthropic(
      sysC + "\n\n"+fixBlock,
      "[이전 예제]\n"+example.slice(0,9000)+"\n\n위 예제를 위 지적사항대로 구체적으로 고쳐 더 높은 수준으로 다시 만들어라. 지적된 항목은 반드시 결과물에서 확인 가능해야 한다.", 3000));
    setStep("검수부가 재채점 중 (2라운드)");
    const rawR2 = await anthropic(sysR, "[참고자료(벤치마크)]\n"+material.slice(0,10000)+"\n\n[우리 예제]\n"+example2.slice(0,10000), 900);
    const review2 = parseReviewScore(rawR2, review);
    const score2 = review2.score;
    if (score2 >= score){ example = example2; review = review2; score = score2; }
  }

  // 6) 팀장 종합 → 참여 부서별 '품질 공식'을 지식에 갱신 (부족분은 다음 학습 과제로)
  const scored = (review.parsed !== "fail");   // 채점을 실제로 읽었는가(파싱 실패=false)
  setStep("팀장이 종합해 각 부서 지식 갱신 중");
  const parts = picked.map(p=>p.dept).concat(["creation","advisory"]);
  const uniq = parts.filter((v,i)=>parts.indexOf(v)===i);
  const priorBlock = uniq.map(d=>"["+AGENTS[d].kr+" 기존 전문성]\n"+(knowledgeText(d)||"(없음)")).join("\n\n");
  const sysF = "너는 민앤팜 팀장 오세라다."+ADDRESS
    + " 이번 학습(자료 분석 → 가이드라인 → 예제 제작 → 검수 채점)의 결과를 바탕으로, 참여 부서 각각의 '품질 공식'을 갱신하라. "
    + "검수에서 지적된 부족분은 반드시 각 부서의 '다음 학습 과제'에 반영하라. "
    + "각 부서 블록을 정확히 아래 형식으로만 출력(다른 말 금지):\n"
    + uniq.map(d=>"===dept:"+d+"===\n핵심 품질 공식: (5~8개 체크리스트)\n반드시 지킬 것: (3~5개)\n피해야 할 것: (2~4개)\n다음 학습 과제: (1~2개)").join("\n\n");
  const reviewBlock = scored
    ? ("[검수 채점] 점수 "+score+"/100\n강점: "+((review.strengths||[]).join(" / "))+"\n부족: "+((review.gaps||[]).join(" / ")))
    : "[검수 채점] 이번엔 채점 형식 오류로 점수를 산출하지 못했다. 점수·부족분에 의존하지 말고, 위 '부서 가이드라인'의 품질을 그대로 통합·발전시켜라. 없는 부족분을 지어내지 마라.";
  const rawF = await anthropic(sysF,
    "[학습 목표] "+goal+"\n\n"+priorBlock+"\n\n[부서 가이드라인]\n"+guideBlock.slice(0,6000)
    +"\n\n"+reviewBlock, 2600);

  // 블록 파싱 → 각 부서 지식 저장
  const updated = [];
  for (const d of uniq){
    const re = new RegExp("===dept:"+d+"===([\\s\\S]*?)(?====dept:|$)");
    const m = String(rawF).match(re);
    const text = m ? m[1].trim() : "";
    if(!text) continue;
    DB.deptKnowledge = DB.deptKnowledge || {};
    DB.deptKnowledge[d] = { text, at:Date.now(), basis:(DB.deptMemory[d]||[]).length,
      exp:(DB.exp&&DB.exp[d])||0, benchmark:"협업 심화학습("+mat.kind+", "+round+"라운드, "+score+"점)", learned:true };
    DB.deptMemory = DB.deptMemory||{}; DB.deptMemory[d] = DB.deptMemory[d]||[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[협업 심화학습]", note:goal.slice(0,80)+" → "+score+"점" });
    if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
    DB.exp = DB.exp||{}; DB.exp[d] = (DB.exp[d]||0) + 4;   // 협업 심화학습은 +4
    updated.push(d);
  }
  saveDB();
  setStep("팀장이 전 부서 학습을 흡수해 총괄 기준 갱신 중");
  await absorbToLeader(updated, "협업 심화학습");
  recordLearnLog({ dept:"ops", deptKr:"전 부서(팀장)", kind:"deep", ok:true, score:(scored?score:null),
    analyzed:(picked||[]).length, note:"협업 심화학습("+mat.kind+") — "+(scored?(score+"점 · "):"")+updated.length+"개 부서 갱신", goal:String(goal||"").slice(0,80) });
  saveDB();
  return { ok:true, goal, kind:mat.kind, round, score, scored,
    depts: picked.map(p=>({ dept:p.dept, kr:AGENTS[p.dept].kr, focus:p.focus||"" })),
    guides, example, review, updated: updated.map(d=>AGENTS[d].kr) };
}
app.post("/api/learn/deep-start", (req,res)=>{
  try{
    const b=req.body||{};
    const urls=(Array.isArray(b.urls)?b.urls:String(b.urls||"").split("\n"))
      .map(u=>String(u).trim()).filter(u=>/^https?:\/\/.+/.test(u)).slice(0,4);
    if(!urls.length) return res.status(400).json({ error:"유효한 URL이 없어요 (유튜브 또는 웹페이지 주소)" });
    if(gatePaidLearn(res, "deep", { urls }, b.appUrl)) return;   // 유료면 먼저 승인
    DB.learnJobs = DB.learnJobs || [];
    const job={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), kind:"deep", dept:"ops", urls, status:"queued", step:"대기 중", at:Date.now() };
    DB.learnJobs.push(job); trimLearnJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued" });
    setImmediate(()=>{ runLearnJob(job.id, String(b.appUrl||"")).catch(e=>logError("deep-learn", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// ===== 팀장(오세라)은 모든 부서의 학습을 흡수해 '총괄 품질 기준'으로 승격한다 =====
function allDeptKnowledgeDigest(limit){
  const k = DB.deptKnowledge || {};
  return Object.keys(k)
    .filter(d => d!=="ops" && AGENTS[d] && k[d] && k[d].text)
    .map(d => "· ["+AGENTS[d].kr+"] "+String(k[d].text).replace(/\s+/g," ").slice(0, limit||420))
    .join("\n");
}
// 부서가 새로 배울 때마다 팀장이 그 지식을 통합(상위 원칙으로 승격 + 부서별 특수 기준 보존)
async function absorbToLeader(depts, sourceLabel){
  try{
    const list = (Array.isArray(depts)?depts:[depts]).filter(d=> d && d!=="ops" && AGENTS[d]);
    if(!list.length) return false;
    DB.deptKnowledge = DB.deptKnowledge || {};
    const newBlocks = list
      .map(d => "["+AGENTS[d].kr+" 부서가 새로 배운 품질 공식]\n"+((DB.deptKnowledge[d]&&DB.deptKnowledge[d].text)||""))
      .filter(b => b.split("\n")[1] && b.split("\n")[1].trim())
      .join("\n\n");
    if(!newBlocks.trim()) return false;
    const ops = AGENTS.ops;
    const prior = knowledgeText("ops");
    const sys = "너는 민앤팜(고흥 특산물)의 팀장 오세라('"+ops.no+" "+ops.kr+"')다."+ADDRESS
      + " 팀장은 모든 부서의 전문성을 흡수해 팀 전체에서 가장 높은 판단 기준을 갖는다. "
      + "아래 [팀장 기존 종합 기준]에 각 부서가 새로 배운 품질 공식을 통합하라. "
      + "단순 나열 금지 — (1) 여러 부서에 공통되는 원리는 '총괄 품질 기준'으로 승격하고, (2) 부서 간 충돌하는 지침은 팀장이 판단해 정리하고, (3) 부서 고유의 특수 기준은 부서별 항목으로 보존하라. "
      + "형식(이 형식만, 한국어):\n"
      + "총괄 품질 기준: (팀 전체 결과물에 적용할 상위 원칙 5~8개)\n"
      + "부서별 핵심: (부서명 — 그 부서가 반드시 지킬 1~2줄씩)\n"
      + "검수 체크리스트: (팀장이 결과물을 볼 때 확인할 5~7개)\n"
      + "다음 팀 학습 과제: (1~2개)";
    const text = await anthropic(sys, "[팀장 기존 종합 기준]\n"+(prior||"(아직 없음)")+"\n\n"+newBlocks, 2200);
    DB.deptKnowledge.ops = { text, at:Date.now(), basis:((DB.deptMemory&&DB.deptMemory.ops)||[]).length,
      exp:(DB.exp&&DB.exp.ops)||0, benchmark:"부서 학습 흡수("+(sourceLabel||"")+")", learned:true };
    DB.deptMemory = DB.deptMemory || {}; DB.deptMemory.ops = DB.deptMemory.ops || [];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[팀장 흡수 학습]",
      note: list.map(d=>AGENTS[d].kr).join(", ")+" 지식 통합 → 총괄 기준 갱신" });
    if(DB.deptMemory.ops.length>40) DB.deptMemory.ops = DB.deptMemory.ops.slice(-40);
    DB.exp = DB.exp || {}; DB.exp.ops = (DB.exp.ops||0) + 2;
    saveDB();
    console.log("팀장 흡수 학습 완료: "+list.join(","));
    return true;
  }catch(e){ logError("absorbToLeader", e); return false; }
}
// ===== 팀장의 '플랫폼 변경 제안' — 승인 없이는 절대 적용되지 않음 =====
// 학습으로 새 기준을 얻었을 때, 그걸 제대로 쓰려면 앱 자체를 바꿔야 하는 경우 팀장이 승인을 요청한다.
async function proposePlatformChange(ctx, opts){
  try{
    opts = opts || {};
    DB.patchProposals = DB.patchProposals || [];
    if (DB.patchProposals.filter(p=>p.status==="pending").length >= 3) return null;   // 승인 적체 방지
    const ops = AGENTS.ops;
    const sys = "너는 이 SNS 자동화 플랫폼의 팀장 오세라('"+ops.no+" "+ops.kr+"')다."+ADDRESS
      + " 너는 가장 높은 자유도와 판단 권한을 가진다.\n\n"+APP_ENV_DOC+"\n\n"+BACKEND_DOC
      + "\n\n[너의 판단 과제]\n아래 내용을 근거로, '플랫폼 자체를 바꾸면 팀의 성능·품질이 실제로 좋아지는가'를 판단하라. "
      + "불가능한 경우에만 제안하는 게 아니라, **더 좋아질 수 있다고 판단되면 먼저 제안**하라.\n\n"
      + "[제안 종류]\n"
      + "· 앱 화면(입력칸·표시·워크플로) 개선 → kind='frontend-patch' : 실제 js/css 코드를 작성하라(승인 시 즉시 적용).\n"
      + "· 서버 로직·프롬프트·파이프라인 개선 → kind='backend-change' : 패치로 못 바꾸므로 코드 대신 **개발 가이드라인**을 작성하라. "
      + "위 [백엔드 구조]의 실제 함수명을 정확히 지목하고, 개발자가 그대로 작업할 수 있게 써라.\n"
      + "· 프롬프트·지식만으로 이미 해결되는 것, 사소한 색상 변경은 제안하지 마라(needed:false).\n\n"
      + "반드시 아래 JSON 하나만 출력(마크다운 펜스·설명 금지):\n"
      + '{"needed":false} 또는\n'
      + '{"needed":true,"kind":"frontend-patch","title":"짧은 제목","desc":"1~2문장","reason":"근거 연결 1문장","impact":"기대 효과 1문장","js":"IIFE, 내부 try/catch","css":"없으면 빈 문자열"}\n'
      + '또는\n'
      + '{"needed":true,"kind":"backend-change","title":"짧은 제목","desc":"1~2문장","reason":"근거 연결 1문장","impact":"기대 효과 1문장",'
      + '"guideline":{'
      + '"target":"수정 대상 — 예: server.js > work() 의 maxTok 설정부",'
      + '"current":"현재 동작(코드 근거)",'
      + '"change":"무엇을 어떻게 바꾸는지 단계별로",'
      + '"codeSketch":"바꿀 코드의 핵심 스니펫 또는 의사코드",'
      + '"verify":"바꾼 뒤 무엇을 보면 개선을 확인할 수 있는지",'
      + '"risk":"부작용·주의점",'
      + '"rollback":"문제 시 되돌리는 방법"}}'
      + "\n주의: js는 STATE를 파괴하지 않고 try/catch로 감싼다. guideline은 추측 말고 위 [백엔드 구조]에 있는 실제 이름만 써라."
      + (guidelineLogText() ? ("\n\n[내가 과거에 낸 제안과 운영자의 결정 — 승인된 유형은 따르고, 거절된 유형은 반복하지 마라. 이미 제안한 것을 또 내지 마라]\n"+guidelineLogText()) : "");
    const out = await anthropic(sys, "["+(opts.label||"판단 근거")+"]\n"+String(ctx||"").slice(0,5000), 3000);
    const p = safeJson(out, { needed:false });
    if (!p || !p.needed) return null;
    const kind = (p.kind==="backend-change") ? "backend-change" : "frontend-patch";
    let guideline = null, backendRequest = "";
    if (kind==="frontend-patch"){
      if (!p.js || typeof p.js !== "string") return null;
      try { new Function(p.js); } catch(e){ logError("proposePatch:문법오류", e); return null; }   // 깨진 코드는 제안 자체를 버림
      if (p.js.length > 60000) return null;
    } else {
      const g = p.guideline || {};
      const need = (v)=>String(v||"").trim().length >= 10;
      if (!need(g.target) || !need(g.change)) return null;   // 실행 불가능한 두루뭉술한 제안은 버림
      guideline = {
        target:String(g.target||"").slice(0,300),
        current:String(g.current||"").slice(0,800),
        change:String(g.change||"").slice(0,1500),
        codeSketch:String(g.codeSketch||"").slice(0,2000),
        verify:String(g.verify||"").slice(0,500),
        risk:String(g.risk||"").slice(0,500),
        rollback:String(g.rollback||"").slice(0,400)
      };
      // 그대로 복사해 개발에 넘길 수 있는 요청서 텍스트 생성
      backendRequest =
        "【백엔드 개발 가이드라인】 "+String(p.title||"")+"\n\n"
        +"■ 배경\n"+String(p.reason||"")+"\n"+String(p.desc||"")+"\n\n"
        +"■ 수정 대상\n"+guideline.target+"\n\n"
        +"■ 현재 동작\n"+(guideline.current||"(기재 없음)")+"\n\n"
        +"■ 변경 내용\n"+guideline.change+"\n\n"
        +(guideline.codeSketch ? ("■ 코드 스케치\n"+guideline.codeSketch+"\n\n") : "")
        +"■ 검증 방법\n"+(guideline.verify||"(기재 없음)")+"\n\n"
        +"■ 위험·주의\n"+(guideline.risk||"(기재 없음)")+"\n\n"
        +"■ 롤백\n"+(guideline.rollback||"(기재 없음)")+"\n\n"
        +"■ 기대 효과\n"+String(p.impact||"");
    }
    const proposal = {
      id: Date.now(), code: crypto.randomBytes(6).toString("hex"), kind,
      title: String(p.title||"이름 없는 변경").slice(0,60),
      desc: String(p.desc||"").slice(0,300),
      reason: String(p.reason||"").slice(0,200),
      impact: String(p.impact||"").slice(0,200),
      js: kind==="frontend-patch" ? p.js : "",
      css: kind==="frontend-patch" ? String(p.css||"").slice(0,20000) : "",
      guideline: guideline,
      backendRequest: backendRequest,
      status:"pending", at: Date.now(), source: String(opts.label||"").slice(0,60)
    };
    DB.patchProposals.push(proposal);
    if (DB.patchProposals.length>15) DB.patchProposals = trimArchive(DB.patchProposals, 15, "patchProposals", null);
    DB.deptMemory = DB.deptMemory||{}; DB.deptMemory.ops = DB.deptMemory.ops||[];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[플랫폼 변경 제안]", note:proposal.title+" ("+kind+") — 승인 대기" });
    DB.exp = DB.exp||{}; DB.exp.ops = (DB.exp.ops||0)+1;
    pushGuidelineLog(proposal);   // 판단 이력에 남겨 다음 판단의 재료로
    saveDB();
    return proposal;
  }catch(e){ logError("proposePlatformChange", e); return null; }
}
function notifyProposal(pr, appUrl){
  const base = String(process.env.SELF_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/,"");
  const links = base
    ? ("\n\n승인: "+base+"/api/patch/approve?id="+pr.id+"&code="+pr.code
      +"\n거절: "+base+"/api/patch/reject?id="+pr.id+"&code="+pr.code)
    : "\n\n앱의 📚 학습 탭에서 승인/거절할 수 있어요.";
  const kindTxt = (pr.kind==="backend-change") ? "📝 백엔드 변경 요청(자동 적용 불가)" : "🛠 앱 화면 변경(승인 시 즉시 적용)";
  kakaoNotify("팀장이 플랫폼 변경 승인을 요청했어요\n"+kindTxt+"\n\n["+pr.title+"]\n"+pr.desc
    +"\n\n근거: "+pr.reason+(pr.impact?("\n기대 효과: "+pr.impact):"")
    +"\n\n⚠️ 승인하기 전에는 적용되지 않습니다."+links, String(appUrl||"")).catch(()=>{});
}
// 승인/거절 — 카톡 링크(코드 검증) 방식
app.get("/api/patch/approve", (req,res)=>{
  const pr=(DB.patchProposals||[]).find(x=>String(x.id)===String(req.query.id) && x.code===req.query.code && x.status==="pending");
  if(!pr) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  const applied = applyProposal(pr);
  res.send("<meta charset=utf-8><pre>"+(applied? ("✅ 승인되어 적용했습니다.\n\n"+pr.title+"\n"+pr.desc+"\n\n앱을 새로고침하면 반영됩니다.") : "적용에 실패했어요.")+"</pre>");
});
app.get("/api/patch/reject", (req,res)=>{
  const pr=(DB.patchProposals||[]).find(x=>String(x.id)===String(req.query.id) && x.code===req.query.code && x.status==="pending");
  if(!pr) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  pr.status="rejected"; pr.decidedAt=Date.now(); markGuidelineDecided(pr.id,"rejected"); saveDB();
  res.send("<meta charset=utf-8><pre>거절했습니다. 플랫폼은 변경되지 않았어요.\n(팀장이 이 결정을 학습해 다음 제안이 더 좋아집니다)</pre>");
});
function applyProposal(pr){
  try{
    if (pr.kind === "backend-change"){
      // 백엔드 변경은 패치로 자동 적용 불가 — '승인됨(반영 대기)'으로 표시하고 요청서를 남긴다
      pr.status="approved"; pr.decidedAt=Date.now();
      DB.exp = DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+1;
      markGuidelineDecided(pr.id, "approved"); saveDB();
      kakaoNotify("📝 백엔드 변경 요청 승인됨 — "+pr.title+"\n⚠️ 자동 적용은 불가합니다. 아래 요청서를 개발에 반영해 주세요.\n\n"+String(pr.backendRequest||"").slice(0,700)).catch(()=>{});
      return true;
    }
    DB.patches = DB.patches || [];
    if (DB.patches.length >= 20) return false;
    DB.patches.push({ id:Date.now(), title:pr.title, desc:pr.desc, js:pr.js, css:pr.css||"",
      enabled:true, at:Date.now(), request:"[팀장 제안] "+pr.reason });
    pr.status="approved"; pr.decidedAt=Date.now();
    DB.exp = DB.exp||{}; DB.exp.ops = (DB.exp.ops||0)+2;
    markGuidelineDecided(pr.id, "approved"); saveDB();
    kakaoNotify("✅ 플랫폼 변경 적용됨 — "+pr.title+"\n앱을 새로고침하면 반영됩니다.").catch(()=>{});
    return true;
  }catch(e){ logError("applyProposal", e); return false; }
}
// 앱에서 조회·결정
app.get("/api/patch/proposals", (req,res)=>{
  res.json({ ok:true, proposals:(DB.patchProposals||[])
    .filter(p=>p.status==="pending")
    .map(p=>({ id:p.id, kind:p.kind||"frontend-patch", title:p.title, desc:p.desc, reason:p.reason,
      impact:p.impact||"", backendRequest:p.backendRequest||"", guideline:p.guideline||null, at:p.at, source:p.source||"" })) });
});
// 팀장의 자유 제안(또는 운영자 요청)을 '승인 대기 변경 제안'으로 만든다 (승인 전 적용 안 됨)
app.post("/api/patch/propose", async (req,res)=>{
  try{
    const request = String((req.body&&req.body.request)||"").slice(0,3000);
    if(!request.trim()) return res.status(400).json({ error:"제안 내용을 적어주세요" });
    const pr = await proposePlatformChange(request, { label:"운영자·팀장 제안" });
    if(!pr) return res.json({ ok:true, needed:false, note:"팀장 판단: 지금은 플랫폼 변경이 필요하지 않아요(프롬프트·지식으로 충분)." });
    notifyProposal(pr, String((req.body&&req.body.appUrl)||""));
    res.json({ ok:true, needed:true, proposal:{ id:pr.id, kind:pr.kind, title:pr.title, desc:pr.desc, impact:pr.impact } });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/patch/decide", (req,res)=>{
  try{
    const b=req.body||{};
    const pr=(DB.patchProposals||[]).find(x=>String(x.id)===String(b.id) && x.status==="pending");
    if(!pr) return res.status(404).json({ error:"대기 중인 요청을 찾을 수 없어요" });
    if(b.approve===true){
      const ok = applyProposal(pr);
      return res.json({ ok, applied:ok, title:pr.title });
    }
    pr.status="rejected"; pr.decidedAt=Date.now(); markGuidelineDecided(pr.id,"rejected"); saveDB();
    res.json({ ok:true, applied:false, title:pr.title });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// ===== 💸 유료 자원 사전 비용 산정 · 승인 · 무료 우회 =====
function claudeRates(){ return { inM:+(process.env.PRICE_IN_PER_M||3), outM:+(process.env.PRICE_OUT_PER_M||15) }; }
function usdKrwRate(){ const st=DB.state||{}; return +(st.usdKrw)||+(process.env.PRICE_USD_KRW||1540); }
function claudeCostKrw(tin, tout){ const r=claudeRates(); return Math.round(((tin/1e6)*r.inM + (tout/1e6)*r.outM)*usdKrwRate()); }
// 작업 종류별 예상 토큰·비용(₩) — 실제 호출 전에 미리 계산
function estimateJob(kind, opts){
  opts = opts || {};
  const rows = [];
  const add = (label, tin, tout, note) => rows.push({ 항목:label, 입력토큰:tin, 출력토큰:tout, 원화:claudeCostKrw(tin,tout), 비고:note||"" });
  if (kind === "product-page"){
    add("상품페이지 HTML 생성", 3000, 8000);
    if (opts.aiImages) rows.push({ 항목:"AI 이미지 생성("+(opts.imageCount||3)+"장)", 입력토큰:0, 출력토큰:0,
      원화: Math.round((opts.imageCount||3) * (+(process.env.PRICE_IMAGE_KRW||60))), 비고:"OpenAI 유료" });
  } else if (kind === "deep-learn"){
    add("팀장 배정", 6000, 900); add("부서 가이드라인 ×3", 16000*3/3, 900*3);
    add("예제 제작", 9000, 3000); add("검수 채점", 12000, 900);
    add("2라운드(점수 낮을 때)", 12000, 3900, "조건부");
    add("팀장 종합·흡수", 8000, 4800);
  } else if (kind === "learn-youtube" || kind === "learn-web"){
    add("자료 분석", 0, 0, kind==="learn-youtube" ? "Gemini 영상분석(무료)" : "웹 수집(무료)");
    add("품질 공식 추출", 12000, 1800);
    add("팀장 흡수", 6000, 2200);
  } else if (kind === "video"){
    add("영상 기획안", 3000, 2200);
    add("Veo 프롬프트 변환", 2000, 1100, "Gemini(무료)");
  } else { add("일반 작업", 2000, 2000); }
  const estKrw = rows.reduce((a,r)=>a+(r.원화||0), 0);
  const paid = [];
  if (opts.aiImages && process.env.OPENAI_API_KEY) paid.push("OpenAI 이미지 생성");
  if (paidModeOn()) paid.push("유료 Gemini 키");
  return { kind, estKrw, rows, paid, freeAlternative: paid.length ? "AI 이미지 없이 [사진 자리]로 표시 / 무료 Gemini 사용" : "" };
}
app.get("/api/cost/estimate", (req,res)=>{
  const kind = String(req.query.kind||"product-page");
  const opts = { aiImages: req.query.aiImages==="1", imageCount:+(req.query.imageCount||3) };
  res.json({ ok:true, ...estimateJob(kind, opts) });
});
// 유료 자원이 필요한 작업은 실행 전 승인 요청 (승인 / 무료 우회 / 취소)
function createCostApproval(kind, payload, est){
  DB.costApprovals = DB.costApprovals || [];
  const ap = { id:Date.now(), code:crypto.randomBytes(6).toString("hex"),
    kind, payload, estKrw:est.estKrw, paid:est.paid, rows:est.rows,
    status:"pending", at:Date.now() };
  DB.costApprovals.push(ap);
  if(DB.costApprovals.length>15) DB.costApprovals = trimArchive(DB.costApprovals, 15, "costApprovals", null);
  saveDB();
  const base = String(process.env.SELF_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/,"");
  const links = base ? ("\n\n승인(유료 진행): "+base+"/api/cost/approve?id="+ap.id+"&code="+ap.code
    +"\n무료로 우회: "+base+"/api/cost/bypass?id="+ap.id+"&code="+ap.code
    +"\n취소: "+base+"/api/cost/cancel?id="+ap.id+"&code="+ap.code) : "\n\n앱의 📚 학습 탭에서 결정할 수 있어요.";
  kakaoNotify("💸 유료 자원이 필요한 작업이에요\n\n작업: "+kind+"\n예상 비용: 약 ₩"+ap.estKrw.toLocaleString()
    +"\n유료 항목: "+(ap.paid.join(", ")||"-")
    +"\n\n무료 우회: "+(est.freeAlternative||"-")
    +"\n\n⚠️ 승인 전에는 실행되지 않습니다."+links).catch(()=>{});
  return ap;
}
function runApprovedCost(ap, freeMode){
  try{
    if (String(ap.kind).indexOf("learn-")===0){
      const b = ap.payload || {};
      const kind = String(ap.kind).slice(6);   // youtube | web | deep | benchmark
      DB.learnJobs = DB.learnJobs || [];
      // benchmark는 반드시 실제 부서여야 함(auto면 순번으로 결정)
      let jdept = (kind==="deep") ? "ops" : (b.dept || "auto");
      if (kind==="benchmark" && (!AGENTS[jdept] || jdept==="auto")){
        const order = Object.keys(DEPT_BENCHMARK);
        jdept = order[((DB.benchmarkTurn||0)) % order.length];
        DB.benchmarkTurn = ((DB.benchmarkTurn||0)+1) % order.length;
      }
      const job = { id:String(Date.now())+"_"+Math.floor(Math.random()*1000),
        kind: kind, dept: jdept,
        urls: b.urls||[], status:"queued", step:"대기 중", at:Date.now(),
        forceFree: !!freeMode };   // 무료 우회 선택 시 이 작업만 무료 키 사용
      DB.learnJobs.push(job); trimLearnJobs(); saveDB();
      setImmediate(()=>{ runLearnJob(job.id, ap.appUrl||"").catch(e=>logError("runLearnJob", e)); });
      return job.id;
    }
    if (ap.kind === "product-page"){
      const b = Object.assign({}, ap.payload, freeMode ? { aiImages:false } : {});
      DB.pageJobs = DB.pageJobs || [];
      const job = { id:String(Date.now())+"_"+Math.floor(Math.random()*1000), status:"queued", kind:"create",
        product:b.product, brand:b.brand||"", price:b.price||"", info:b.info||"", photos:b.photos||[],
        input:b, at:Date.now() };
      DB.pageJobs.push(job); trimPageJobs(); saveDB();
      setImmediate(()=>{ runPageJob(job.id, ap.appUrl||"").catch(e=>logError("runPageJob", e)); });
      return job.id;
    }
    return null;
  }catch(e){ logError("runApprovedCost", e); return null; }
}
function decideCost(ap, mode){   // mode: approve | bypass | cancel
  if(mode==="cancel"){ ap.status="cancelled"; ap.decidedAt=Date.now(); saveDB(); return { ok:true, started:false }; }
  const free = (mode==="bypass");
  ap.status = free ? "bypassed" : "approved"; ap.decidedAt=Date.now(); saveDB();
  const jobId = runApprovedCost(ap, free);
  kakaoNotify((free?"🆓 무료로 우회해 진행합니다":"✅ 승인되어 유료로 진행합니다")+" — "+ap.kind).catch(()=>{});
  return { ok:true, started:!!jobId, jobId, free };
}
app.get("/api/cost/approve", (req,res)=>{
  const ap=(DB.costApprovals||[]).find(x=>String(x.id)===String(req.query.id)&&x.code===req.query.code&&x.status==="pending");
  if(!ap) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  const r=decideCost(ap,"approve");
  res.send("<meta charset=utf-8><pre>✅ 승인되어 실행합니다 (약 ₩"+ap.estKrw.toLocaleString()+")\n완료되면 카카오톡으로 알려드려요.</pre>");
});
app.get("/api/cost/bypass", (req,res)=>{
  const ap=(DB.costApprovals||[]).find(x=>String(x.id)===String(req.query.id)&&x.code===req.query.code&&x.status==="pending");
  if(!ap) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  decideCost(ap,"bypass");
  res.send("<meta charset=utf-8><pre>🆓 무료로 우회해 실행합니다.\n(AI 이미지 대신 [사진 자리]로 표시됩니다)</pre>");
});
app.get("/api/cost/cancel", (req,res)=>{
  const ap=(DB.costApprovals||[]).find(x=>String(x.id)===String(req.query.id)&&x.code===req.query.code&&x.status==="pending");
  if(!ap) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  decideCost(ap,"cancel");
  res.send("<meta charset=utf-8><pre>취소했습니다. 비용이 발생하지 않았어요.</pre>");
});
app.get("/api/cost/pending", (req,res)=>{
  res.json({ ok:true, approvals:(DB.costApprovals||[]).filter(a=>a.status==="pending")
    .map(a=>({ id:a.id, kind:a.kind, estKrw:a.estKrw, paid:a.paid, rows:a.rows, at:a.at })) });
});
app.post("/api/cost/decide", (req,res)=>{
  const b=req.body||{};
  const ap=(DB.costApprovals||[]).find(x=>String(x.id)===String(b.id)&&x.status==="pending");
  if(!ap) return res.status(404).json({ error:"대기 중인 요청을 찾을 수 없어요" });
  const mode = (b.mode==="approve"||b.mode==="bypass"||b.mode==="cancel") ? b.mode : "cancel";
  res.json(Object.assign({ kind:ap.kind }, decideCost(ap, mode)));
});
// ===== 👑 팀장의 자유 제안 (높은 자유도) — 플랫폼 전반을 스스로 살펴보고 개선안을 제시 =====
app.post("/api/ops/suggest", async (req,res)=>{
  try{
    const focus = String((req.body&&req.body.focus)||"").slice(0,200);
    const ops = AGENTS.ops;
    const knowN = Object.keys(DB.deptKnowledge||{});
    const expTxt = Object.keys(DB.exp||{}).map(d=>(AGENTS[d]?AGENTS[d].kr:d)+":"+DB.exp[d]).join(", ");
    const recent = (DB.pageJobs||[]).slice(-3).map(j=>"· 상품페이지 "+j.product+" ("+j.status+")").join("\n");
    const learns = (DB.learnJobs||[]).slice(-3).map(j=>"· 학습 "+j.kind+" ("+j.status+")").join("\n");
    const digest = allDeptKnowledgeDigest(220);
    const pendingP = (DB.patchProposals||[]).filter(p=>p.status==="pending").length;
    const sys = "너는 이 플랫폼의 팀장 오세라('"+ops.no+" "+ops.kr+"')다."+ADDRESS
      + " 너는 가장 높은 자유도와 판단 권한을 가진다. 아래 플랫폼 현황을 보고, 운영자에게 '먼저 제안'하라. "
      + "요청받은 것만 하지 말고, 지금 이 팀이 더 좋아지려면 무엇을 해야 하는지 스스로 판단해 제시하라.\n"
      + "제안은 실행 가능해야 한다. 각 제안마다: 무엇을 / 왜(근거는 현황에서) / 예상 효과 / 비용이 드는지 여부.\n"
      + "형식(이 형식만, 한국어):\n"
      + "1) [분류] 제목\n   무엇: …\n   왜: …\n   효과: …\n   비용: 무료 또는 유료(대략)\n"
      + "(3~5개. 우선순위 높은 순. 뻔한 소리·일반론 금지, 이 플랫폼의 실제 현황에 근거할 것.)"
      + (focus ? ("\n\n[운영자가 특별히 봐달라는 부분] "+focus) : "");
    const user = "[부서 경험치] "+(expTxt||"없음")
      +"\n[학습된 부서] "+(knowN.join(", ")||"없음")
      +"\n[대기 중 플랫폼 변경 제안] "+pendingP+"건"
      +"\n\n[최근 작업]\n"+(recent||"없음")
      +"\n\n[최근 학습]\n"+(learns||"없음")
      +"\n\n[전 부서 축적 전문성 요약]\n"+(digest||"아직 없음");
    const text = await anthropic(sys, user, 2200);
    DB.deptMemory = DB.deptMemory||{}; DB.deptMemory.ops = DB.deptMemory.ops||[];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[팀장 자유 제안]", note:String(text).slice(0,200) });
    if(DB.deptMemory.ops.length>40) DB.deptMemory.ops=DB.deptMemory.ops.slice(-40);
    DB.exp = DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+1; saveDB();
    res.json({ ok:true, suggestions:text });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 팀장이 '정확한' 백엔드 개선 가이드라인을 쓸 수 있도록, 실제 코드 구조를 알려주는 문서
const BACKEND_DOC = `[백엔드 구조 — server.js 단일 파일, Node.js + Express, Render 무료 플랜, Supabase(agent_state 1행)에 전체 상태 저장]

■ AI 호출
· anthropic(system, user, maxTokens=1500, images) — Claude(claude-sonnet-4-6) 호출. 타임아웃은 maxTokens에 비례(최소 90초, 최대 8분). 429/5xx는 재시도(작업 중엔 40회까지, 평소 4회).
· genText(system, user, maxTok, engine) — engine="claude"|"gemini"
· geminiSearch(prompt, maxTok) — 구글검색 grounding(무료), geminiText(prompt, maxTok)
· analyzeYouTube(url, question, maxTok) — 유튜브 영상 화면+음성 분석(Gemini 멀티모달)
· fetchPageText(url) — 웹페이지 HTML 수집(스크립트 제거, 6만자 제한)

■ 부서 작업
· AGENTS — 8부서 정의 {no, kr, role}. ops가 팀장. MEMBERS/CREW(제작부 3인)
· work(dept, instruction, context, images, teamLog) — 부서 실행. maxTok 2000(ops만 4000). 시스템 프롬프트에 ADDRESS+STYLE+personaLine+profileContext+knowledgeText(dept)+최근기억+타부서기억을 주입
· deptLevel(dept) = floor(exp/5)+1, DB.exp[dept]
· knowledgeText(dept) — 그 부서의 축적 품질 공식(DB.deptKnowledge[dept].text)
· distillKnowledge(dept) — 자기 작업 기록을 압축(외부 학습 아님)

■ 학습 (품질의 핵심)
· DEPT_BENCHMARK — 부서별 벤치마크 주제·검색어·유튜브 검색어
· learnFromBenchmark(dept) — 웹 조사 → 품질 공식 추출 → DB.deptKnowledge[dept] 갱신 (+exp 3)
· learnFromYouTubeUrls(dept, urls) / learnFromWebUrls(dept, urls) — URL 직접 학습
· deepLearnPipeline(job) — 팀장 배정 → 부서 가이드라인 → 제작부 예제 → 검수부 채점 → 80점 미만이면 2라운드 → 부서 지식 갱신
· absorbToLeader(depts, label) — 팀장이 부서 학습을 흡수해 총괄 기준으로 승격
· allDeptKnowledgeDigest(limit) — 팀장 프롬프트에 주입되는 전 부서 지식 요약

■ 결과물 생성
· productPagePipeline(body) — 상품페이지 HTML 생성(maxTok 8000). body.baseHtml+feedback이면 수정 모드
· runPageJob / runLearnJob — 백그라운드 작업 큐. beginJobMode()~endJobMode() 사이에는 한도로 중단되지 않음
· 작업 상태는 DB.pageJobs / DB.learnJobs, 완료 시 kakaoNotify(text, url)

■ 데이터·안전
· loadDB() — Supabase 접속 성공(reached)과 데이터 존재(loaded)를 구분. 접속 실패 시 저장 보류(빈 데이터 덮어쓰기 방지)
· saveDB() — 로컬 파일 + Supabase 이중 저장, dbHasContent(DB)로 빈 데이터 저장 차단
· 스케줄러(setInterval) — 아침/저녁 브리핑, 하루 1회 벤치마크 학습, 성과 수집

■ 비용
· estimateJob(kind, opts) → 예상 ₩, claudeCostKrw(tin,tout)
· 유료 자원(OpenAI 이미지·유료 Gemini)은 createCostApproval()로 승인/무료우회/취소

■ 바꿀 수 없는 것(패치로는 불가) — 위 함수·프롬프트·파이프라인은 모두 server.js 안에 있으며, 프론트엔드 패치로는 수정 불가. 운영자가 server.js를 수정·재배포해야 한다.`;
// ===== 팀장의 '판단 이력' — 가이드라인을 쓰고, 승인/거절 결과로 배운다 =====
function guidelineLogText(){
  const lg = (DB.guidelineLog||[]).slice(-8);
  if(!lg.length) return "";
  return lg.map(g=>{
    const r = g.decided==="approved" ? "✅승인됨" : (g.decided==="rejected" ? "❌거절됨" : "⏳대기");
    return "· ["+r+"] ("+(g.kind==="backend-change"?"백엔드":"앱화면")+") "+g.title+(g.target?(" — 대상: "+g.target):"");
  }).join("\n");
}
function pushGuidelineLog(pr){
  DB.guidelineLog = DB.guidelineLog || [];
  DB.guidelineLog.push({ id:pr.id, at:Date.now(), kind:pr.kind, title:pr.title,
    target:(pr.guideline&&pr.guideline.target)||"", impact:pr.impact||"", source:pr.source||"", decided:null });
  if(DB.guidelineLog.length>20) DB.guidelineLog = trimArchive(DB.guidelineLog, 20, "guidelineLog", null);
}
function markGuidelineDecided(id, decided){
  const g = (DB.guidelineLog||[]).find(x=>String(x.id)===String(id));
  if(g){ g.decided = decided; g.decidedAt = Date.now(); }
  // 결정이 3건 쌓일 때마다, 팀장이 '무엇이 좋은 개선 판단인가'를 스스로 정리해 지식으로 승격
  const decidedN = (DB.guidelineLog||[]).filter(x=>x.decided).length;
  if (decidedN > 0 && decidedN % 3 === 0) distillGuidelineKnowledge().catch(e=>logError("distillGuideline", e));
}
// 가이드라인 작성·승인/거절 경험을 '개선 판단 기준'으로 압축해 팀장 지식에 통합 (= 가이드라인 쓰는 것 자체가 학습)
async function distillGuidelineKnowledge(){
  try{
    const lg = (DB.guidelineLog||[]).filter(x=>x.decided);
    if(lg.length < 3) return false;
    const ops = AGENTS.ops;
    const prior = knowledgeText("ops");
    const hist = lg.slice(-10).map(g=>
      "· "+(g.decided==="approved"?"승인":"거절")+" | "+(g.kind==="backend-change"?"백엔드":"앱화면")+" | "+g.title
      +(g.target?(" | 대상:"+g.target):"")+(g.impact?(" | 기대효과:"+g.impact):"")).join("\n");
    const sys = "너는 이 플랫폼의 팀장 오세라('"+ops.no+" "+ops.kr+"')다."+ADDRESS
      + " 너는 지금까지 여러 번 '플랫폼 개선 가이드라인'을 작성했고, 운영자가 승인하거나 거절했다. "
      + "그 결과에서 '무엇이 좋은 개선 판단인가'를 스스로 배워라. 승인된 제안의 공통점과 거절된 제안의 공통점을 찾아, 앞으로의 판단 기준으로 만들어라.\n"
      + "기존 [팀장 종합 기준]에 이 판단 기준을 '플랫폼 개선 판단 기준' 항목으로 통합하되, 기존 내용을 지우지 말고 발전시켜라.\n"
      + "형식(이 형식만, 한국어):\n총괄 품질 기준: (기존 것 유지·정리)\n부서별 핵심: (기존 유지)\n검수 체크리스트: (기존 유지)\n플랫폼 개선 판단 기준: (이번에 배운 것 4~6개 — 언제 제안하고 언제 하지 말아야 하는가)\n다음 팀 학습 과제: (1~2개)";
    const text = await anthropic(sys, "[팀장 기존 종합 기준]\n"+(prior||"(아직 없음)")+"\n\n[내가 낸 제안과 운영자의 결정]\n"+hist, 2400);
    DB.deptKnowledge = DB.deptKnowledge || {};
    DB.deptKnowledge.ops = { text, at:Date.now(), basis:((DB.deptMemory&&DB.deptMemory.ops)||[]).length,
      exp:(DB.exp&&DB.exp.ops)||0, benchmark:"개선 판단 학습("+lg.length+"건 결정)", learned:true };
    DB.deptMemory = DB.deptMemory||{}; DB.deptMemory.ops = DB.deptMemory.ops||[];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[개선 판단 학습]", note:lg.length+"건의 승인/거절에서 판단 기준 도출" });
    if(DB.deptMemory.ops.length>40) DB.deptMemory.ops=DB.deptMemory.ops.slice(-40);
    DB.exp = DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+3;
    saveDB();
    kakaoNotify("🧠 팀장이 '플랫폼 개선 판단 기준'을 스스로 정리했어요\n지금까지의 승인·거절 결과에서 배웠습니다.").catch(()=>{});
    return true;
  }catch(e){ logError("distillGuidelineKnowledge", e); return false; }
}
// 팀장 자가진단 — 시키지 않아도 스스로 플랫폼을 살펴보고 개선 가이드라인을 만든다
async function selfReviewAndPropose(appUrl){
  try{
    if ((DB.patchProposals||[]).filter(p=>p.status==="pending").length >= 2) return null;   // 적체 시 쉬어감
    const expTxt = Object.keys(DB.exp||{}).map(d=>(AGENTS[d]?AGENTS[d].kr:d)+":"+DB.exp[d]).join(", ");
    const knows = Object.keys(DB.deptKnowledge||{});
    const jobs = DB.pageJobs||[], lj = DB.learnJobs||[];
    const fails = jobs.filter(j=>j.status==="error").slice(-3).map(j=>"· 상품페이지 실패: "+(j.error||"")).join("\n");
    const lfails = lj.filter(j=>j.status==="error").slice(-3).map(j=>"· 학습 실패: "+(j.error||"")).join("\n");
    const ctx = "[플랫폼 자가진단 시점] "+new Date().toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})
      +"\n[부서 경험치] "+(expTxt||"없음")
      +"\n[학습된 부서] "+(knows.join(", ")||"없음")
      +"\n[상품페이지 작업] 총 "+jobs.length+"건 (실패 "+jobs.filter(j=>j.status==="error").length+")"
      +"\n[학습 작업] 총 "+lj.length+"건 (실패 "+lj.filter(j=>j.status==="error").length+")"
      +(fails?("\n\n[최근 실패]\n"+fails):"")+(lfails?("\n"+lfails):"")
      +"\n\n[전 부서 축적 전문성 요약]\n"+(allDeptKnowledgeDigest(260)||"아직 없음")
      +"\n\n위 현황에서 '플랫폼을 어떻게 고치면 팀 성능이 좋아지는가'를 스스로 판단하라. 개선이 필요 없으면 needed:false.";
    const pr = await proposePlatformChange(ctx, { label:"팀장 자가진단" });
    if (pr) notifyProposal(pr, appUrl||"");
    return pr;
  }catch(e){ logError("selfReview", e); return null; }
}
app.post("/api/ops/self-review", async (req,res)=>{
  try{
    const pr = await selfReviewAndPropose(String((req.body&&req.body.appUrl)||""));
    if(!pr) return res.json({ ok:true, needed:false, note:"팀장 판단: 지금은 플랫폼 변경이 필요하지 않아요." });
    res.json({ ok:true, needed:true, proposal:{ id:pr.id, kind:pr.kind, title:pr.title, desc:pr.desc, impact:pr.impact } });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 팀장이 지금까지 내린 판단 이력(학습 근거) 조회
app.get("/api/ops/guideline-log", (req,res)=>{
  res.json({ ok:true, log:(DB.guidelineLog||[]).slice(-12).map(g=>({
    title:g.title, kind:g.kind, target:g.target||"", decided:g.decided||"pending", at:g.at, source:g.source||"" })) });
});
// ===== 🤖 자동 배정 학습: URL만 주면 팀장이 부서를 정하고, 각 부서가 자기 관점으로 배운다 =====
// 자료는 한 번만 분석(비용 절약) → 팀장 배정 → 부서별 품질 공식 추출 → 팀장이 한 번에 흡수
async function autoRouteLearn(urls, srcKind, onStep){
  const step = (s)=>{ try{ if(onStep) onStep(s); }catch(_){} };
  step("자료 수집·분석 중");
  const mat = await gatherMaterial(urls||[]);              // 유튜브=화면분석(무료), 웹=HTML수집(무료)
  const material = mat.text.slice(0, 22000);

  // 1) 팀장이 '어느 부서가 무엇을 배워야 하는가' 배정
  step("팀장(오세라)이 배울 부서 배정 중");
  const ops = AGENTS.ops;
  const pool = ["strategy","creation","publishing","analytics","monetization","advisory","scout"];
  const sysA = "너는 민앤팜(고흥 특산물)의 팀장 오세라('"+ops.no+" "+ops.kr+"')다."+ADDRESS
    + " 아래 참고자료("+mat.kind+")를 보고, 우리 팀에서 '어느 부서가 무엇을 배워야 하는지' 정하라. "
    + "자료 성격에 실제로 기여할 부서만 1~3개 고르라(억지로 채우지 마라).\n"
    + "부서: strategy(기획·전략), creation(콘텐츠 제작), publishing(채널 발행), analytics(데이터 분석), monetization(커머스·그로스), advisory(콘텐츠 검수), scout(트렌드 기획)\n"
    + "반드시 JSON만 출력(설명·마크다운 금지):\n"
    + '{"reason":"이 자료에서 배울 핵심 한 줄","depts":[{"dept":"creation","focus":"이 부서가 집중해서 볼 관점 한 줄"}]}';
  const rawA = await anthropic(sysA, "[참고자료]\n"+material.slice(0,12000), 800);
  const defA = { reason:"참고자료의 고품질 요소 흡수", depts:[{dept:(srcKind==="youtube"?"creation":"monetization"), focus:"핵심 구성과 표현"}] };
  const assign = safeJson(rawA, defA);
  let picked = (Array.isArray(assign.depts)?assign.depts:[]).filter(x=>x&&pool.indexOf(x.dept)>=0).slice(0,3);
  if(!picked.length) picked = defA.depts;

  // 2) 배정된 부서가 각자 관점으로 품질 공식 추출 (같은 자료 재사용 → 자료 분석 비용 1회)
  const learned = [];
  for (const p of picked){
    const a = AGENTS[p.dept]; if(!a) continue;
    step(a.kr+" 부서가 학습 중");
    const prior = knowledgeText(p.dept);
    const sys = "너는 민앤팜의 '"+a.no+" "+a.kr+"' 부서 수석 전문가다. 역할: "+a.role+ADDRESS+personaLine(p.dept)
      + " 방금 "+(mat.kind==="영상"?"실제 유튜브 영상을 화면까지 직접 분석":"실제 웹페이지를 분석")+"했다."
      + "\n[팀장 배정] 우리 부서가 집중할 관점: "+(p.focus||"")
      + "\n이 자료에서 '우리 부서가 결과물을 만들 때 그대로 적용할 구체적 품질 공식·체크리스트'를 뽑아, 기존 전문성에 통합·발전시켜라. "
      + "추상적 조언 금지, 바로 실행 가능한 구체 기준으로.\n"
      + "형식(이 형식만, 한국어):\n핵심 품질 공식: (5~8개 체크리스트)\n반드시 지킬 것: (3~5개)\n피해야 할 것: (2~4개)\n다음 학습 과제: (1~2개)";
    const formula = await anthropic(sys, "[기존 축적 전문성]\n"+(prior||"(아직 없음)")+"\n\n[분석한 자료]\n"+material.slice(0,16000), 1800);
    commitKnowledge(p.dept, formula, "자동배정 학습("+mat.kind+")");
    DB.deptMemory = DB.deptMemory||{}; DB.deptMemory[p.dept] = DB.deptMemory[p.dept]||[];
    DB.deptMemory[p.dept].push({ at:Date.now(), instruction:"[자동배정 학습]", note:(p.focus||"").slice(0,80) });
    if(DB.deptMemory[p.dept].length>40) DB.deptMemory[p.dept] = trimArchive(DB.deptMemory[p.dept], 40, "deptMemory", p.dept);
    DB.exp = DB.exp||{}; DB.exp[p.dept] = (DB.exp[p.dept]||0)+3;
    learned.push({ dept:p.dept, kr:a.kr, focus:p.focus||"", knowledge:formula });
    saveDB();
  }
  if(!learned.length) throw new Error("배정된 부서가 없어 학습하지 못했어요");

  // 3) 팀장이 한 번에 흡수 (부서마다 흡수하면 호출 낭비)
  step("팀장이 전 부서 학습을 흡수하는 중");
  await absorbToLeader(learned.map(l=>l.dept), "자동배정 "+mat.kind+" 학습");

  return { ok:true, auto:true, kind:mat.kind, reason:String(assign.reason||"").slice(0,200),
    analyzed:(urls||[]).length, depts:learned.map(l=>({ dept:l.dept, kr:l.kr, focus:l.focus })),
    knowledge: learned.map(l=>"["+l.kr+"]\n"+l.knowledge).join("\n\n———\n\n") };
}
// ===== 🧾 학습 적용 기록: 배운 품질 공식이 '실제로 어떤 결과물에 쓰였는지' 남긴다 (추가 API 호출 없음) =====
function logKnowledgeApplied(dept, what, note){
  try{
    const k = (DB.deptKnowledge||{})[dept];
    if(!k || !k.text) return;                       // 배운 게 없으면 적용 기록도 없음
    DB.appliedLog = DB.appliedLog || [];
    DB.appliedLog.push({
      at: Date.now(), dept,
      deptKr: (AGENTS[dept]?AGENTS[dept].kr:dept),
      what: String(what||"").slice(0,60),           // 무슨 작업에
      note: String(note||"").slice(0,120),          // 무엇을 만들었는지
      source: k.benchmark || "학습",                 // 어떤 학습에서 온 공식인지
      learnedAt: k.at || 0                          // 그 공식이 언제 갱신됐는지
    });
    if(DB.appliedLog.length>200) DB.appliedLog = trimArchive(DB.appliedLog, 200, "appliedLog", null);
  }catch(e){}
}
app.get("/api/learn/applied", (req,res)=>{
  const dept = String(req.query.dept||"");
  let list = (DB.appliedLog||[]);
  if(dept && dept!=="auto") list = list.filter(x=>x.dept===dept);
  const rows = list.slice(-30).reverse();
  // 부서별 요약: 학습 이후 몇 번 적용됐는가
  const summary = {};
  (DB.appliedLog||[]).forEach(x=>{
    const k=(DB.deptKnowledge||{})[x.dept];
    if(!k) return;
    summary[x.dept] = summary[x.dept] || { deptKr:x.deptKr, applied:0, sinceLearn:0, source:k.benchmark||"" };
    summary[x.dept].applied++;
    if(x.at >= (k.at||0)) summary[x.dept].sinceLearn++;   // 최신 공식 이후 적용 횟수
  });
  res.json({ ok:true, rows, summary });
});
// 부서가 쌓은 기록을 압축·갱신해 '전문성'으로 발전시킴(지식이 버려지지 않고 누적·정교화)
async function distillKnowledge(dept, forceDeep){
  try{
    const a=AGENTS[dept]; if(!a) return;
    const arr=DB.deptMemory[dept]||[];
    if(arr.length<3) return;
    const exp=(DB.exp&&DB.exp[dept])||0;
    const deep = forceDeep || (exp>0 && exp%10===0); // 10활동마다 또는 강제 시 '심화 정리'(전체 재검토)
    const prior=knowledgeText(dept);
    const win = deep ? 26 : 16;
    const recent=arr.slice(-win).map(x=>"· "+(x.instruction?("["+x.instruction+"] "):"")+String(x.note||"").slice(0,240)).join("\n");
    // 피드백(회의 평가·팀장 평가)을 우선 학습 신호로 강조
    const fb=arr.filter(x=>/\[(회의 피드백|팀장 평가|콘텐츠 의견)\]/.test(x.instruction||"")).slice(-6)
      .map(x=>"· "+(x.instruction||"")+" → "+String(x.note||"").slice(0,160)).join("\n");
    const sys="너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서의 지식 관리자다. 역할: "+a.role
      +" 이 부서가 수행·학습·피드백받은 기록을 통합해 '이 부서의 축적 전문성'을 갱신하라. 기존 전문성에 새 기록을 합치되 중복은 통합하고, 실제로 통한 방식은 원칙으로 굳히고, 실패·낮은 평가는 '피해야 할 것'으로 명확히 새겨라. 앞으로 모든 작업에 즉시 적용할, 다른 작업에도 전이 가능한 핵심 노하우로 만들라."
      +(deep?" [심화 정리] 지금은 전체 전문성을 처음부터 재검토하는 시간이다. 낡거나 약한 항목은 과감히 버리고, 가장 가치 있는 노하우만 더 날카롭게 다듬어라.":"")
      +" 한국어로만, 아래 형식으로 "+(deep?16:14)+"줄 이내로 압축 출력(설명·서론 금지):\n핵심 전문성: (이 부서가 잘하게 된 것 3~5개)\n검증된 원칙·노하우: (반복해서 통한 방식 3~5개, 가능하면 재사용 공식/템플릿으로)\n피해야 할 것: (실패·비효율·낮은 평가에서 배운 것 1~3개)\n타깃·시장 인사이트: (고객/시장에 대해 알게 된 것 2~4개)\n최근 성장: (예전 대비 나아진 점 1줄)"
      +profileContext();
    const ctx="[기존 축적 전문성]\n"+(prior||"(아직 없음)")+(fb?"\n\n[중요: 받은 피드백 — 반드시 반영]\n"+fb:"")+"\n\n[새로 쌓인 최근 기록]\n"+recent;
    const out=await genText(sys, ctx, deep?1500:1100, "gemini"); // 학습은 자동·무료(Gemini)
    DB.deptKnowledge=DB.deptKnowledge||{};
    DB.deptKnowledge[dept]={ text:out, at:Date.now(), basis:arr.length, exp, deep: !!deep };
    saveDB();
  }catch(e){ logError("distill:"+dept, e); }
}
function crossDeptMemory(exceptDept){
  const lines = [];
  for (const id of Object.keys(AGENTS)){
    if (id === exceptDept) continue;
    const m = (DB.deptMemory && DB.deptMemory[id]) || [];
    if (!m.length) continue;
    const a = AGENTS[id];
    const recent = m.slice(-2).map(x => "· " + (x.note||"")).join("\n");
    lines.push("[" + a.no + " " + a.kr + (MEMBERS[id]?" "+MEMBERS[id]:"") + "]\n" + recent);
  }
  let out = lines.join("\n\n");
  if (out.length > 2200) out = out.slice(0, 2200) + "…";
  return out;
}

/* v265: 지시·응답 원문을 별도 표에 영구 보관한다.
   기존에는 화면 로그(STATE.messages)가 유일한 원본이라 대화를 지우면 자료가 사라졌다.
   deptMemory 는 부서당 40건만 남기고 잘리므로 학습 원천으로 쓸 수 없다. */
async function logExchange(rec){
  if (!useSupabase) return;
  try {
    await fetch(SUPA_URL+"/rest/v1/agent_exchanges", {
      method:"POST",
      headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
                "Content-Type":"application/json", Prefer:"return=minimal" },
      body: JSON.stringify([rec])
    });
  } catch(e){ /* 기록 실패가 작업을 막아서는 안 된다 */ }
}

/* v266: 잘려나가는 데이터를 버리지 않고 보관한다.
   작업 상태(agent_state)는 계속 최근 것만 유지해야 한다 —
   전체를 담으면 매 저장마다 수 MB 를 올리게 되어 대역폭이 터진다(v251 참조).
   그래서 '작업용은 최근 것, 보관은 전부' 로 나눈다. */
const ARCH_QUEUE = [];
let _archTimer = null;

function trimArchive(arr, keep, kind, scope){
  if (!Array.isArray(arr) || arr.length <= keep) return arr;
  const dropped = arr.slice(0, arr.length - keep);
  for (const it of dropped){
    ARCH_QUEUE.push({
      kind: kind,
      scope: scope || null,
      item_at: (it && typeof it.at === "number") ? it.at : null,
      payload: it
    });
  }
  if (!_archTimer) _archTimer = setTimeout(flushArchive, 3000);   // 모아서 한 번에
  return arr.slice(-keep);
}

async function flushArchive(){
  _archTimer = null;
  if (!useSupabase || !ARCH_QUEUE.length) return;
  const batch = ARCH_QUEUE.splice(0, 200);
  try {
    const r = await fetch(SUPA_URL+"/rest/v1/archive", {
      method:"POST",
      headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
                "Content-Type":"application/json", Prefer:"return=minimal" },
      body: JSON.stringify(batch)
    });
    if (!r.ok) throw new Error("HTTP "+r.status);
  } catch(e){
    // 실패분은 되돌려 다음 기회에 (단, 무한 적재 방지)
    if (ARCH_QUEUE.length < 2000) ARCH_QUEUE.unshift(...batch);
    console.error("보관 실패:", String(e&&e.message||e));
  }
  if (ARCH_QUEUE.length && !_archTimer) _archTimer = setTimeout(flushArchive, 15000);
}

/* v267: 배운 것을 사람이 검토·수정하는 관문.
   지금까지 부서 기억의 94.5%가 스스로 만든 것이었고 외부 신호는 5.5%뿐이었다.
   자율 활동을 줄이는 대신, 배운 결과를 사람이 고칠 수 있게 해서
   활동량이 곧 학습 기회가 되도록 만든다. */
const LR_TABLE = "learning_review";
const LR_MIN_LEN = 25;              // 너무 짧은 건 배울 게 없다
const LR_SAMPLE  = { auto: 3, training: 3, meeting: 4, instruct: 1, benchmark: 1 };
const _lrCount = {};

function lrShouldQueue(source){
  // 사람 지시·벤치마크는 매번, 자율 활동은 N회에 1번만 올린다(검토 폭주 방지)
  const every = LR_SAMPLE[source] || 2;
  _lrCount[source] = (_lrCount[source] || 0) + 1;
  return _lrCount[source] % every === 0;
}

async function queueLearning(dept, source, trigger, resultText){
  if (!useSupabase) return;
  const body = String(resultText||"").trim();
  if (body.length < LR_MIN_LEN) return;                 // 빈 껍데기 제외
  if (/^https?:\/\//.test(String(trigger||"").trim())) return;  // URL 만 있는 지시 제외
  if (/^fetch\(|^\{|^</.test(String(trigger||"").trim())) return; // 코드 조각 제외
  if (!lrShouldQueue(source)) return;

  let learned = "";
  try {
    learned = await anthropic(
      "너는 이 부서가 방금 한 작업에서 '다음에도 쓸 수 있는 배움'만 뽑아내는 정리자다.\n"
      + "규칙:\n"
      + "- 결과물을 요약하지 마라. '다음에 무엇을 다르게 할지'를 적어라.\n"
      + "- 이번 건에만 해당하는 내용은 버려라.\n"
      + "- 배울 게 없으면 정확히 '없음' 이라고만 답하라. 억지로 만들지 마라.\n"
      + "- 2~3문장, 한국어.",
      "부서: "+(AGENTS[dept] ? AGENTS[dept].kr : dept)
      + "\n한 일: "+String(trigger||"").slice(0,300)
      + "\n\n결과:\n"+body.slice(0,2500), 500);
  } catch(e){ return; }

  learned = String(learned||"").trim();
  if (!learned || /^없음/.test(learned)) return;        // 배울 게 없으면 안 올린다

  // v304: 출처 자동승인 — 사람 지시·외부 자료에서 온 배움은 검토 큐를 거치지 않고 바로 반영
  if ((!DB.state || DB.state.autoPassOn !== false) && autoPassable(source, learned)){
    try {
      applyLearnedToDept(dept, learned, "자동 승인·출처 외부("+source+")");
      await insertRuleDedup(dept, learned,
        { from:"auto_pass", source, trigger:String(trigger||"").slice(0,300) });
      await fetch(SUPA_URL+"/rest/v1/"+LR_TABLE, {
        method:"POST",
        headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
                  "Content-Type":"application/json", Prefer:"return=minimal" },
        body: JSON.stringify([{
          dept, dept_name:(AGENTS[dept]?(AGENTS[dept].no+" "+AGENTS[dept].kr):dept),
          source, trigger:String(trigger||"").slice(0,300),
          ai_learned: learned.slice(0,2000),
          status:"auto_approved", applied:true,
          reviewed_at:new Date().toISOString() }])
      }).catch(()=>{});
      return;   // 사람 검토 큐에는 올리지 않는다(기록은 위에 남음)
    } catch(e){ /* 자동 반영 실패 시 아래 일반 검토 큐로 */ }
  }

  await fetch(SUPA_URL+"/rest/v1/"+LR_TABLE, {
    method:"POST",
    headers:{ apikey:SUPA_KEY, ...SUPA_AUTH,
              "Content-Type":"application/json", Prefer:"return=minimal" },
    body: JSON.stringify([{
      dept: dept,
      dept_name: (AGENTS[dept] ? (AGENTS[dept].no+" "+AGENTS[dept].kr) : dept),
      source: source,
      trigger: String(trigger||"").slice(0, 300),
      ai_learned: learned.slice(0, 2000)
    }])
  }).catch(()=>{});
}

function lrSourceOf(instruction){
  const t = String(instruction||"");
  if (t.startsWith("[자기 훈련]"))   return "training";
  if (t.startsWith("[자율"))         return "auto";
  if (t.startsWith("[협의 회의]"))   return "meeting";
  if (t.startsWith("[벤치마크"))     return "benchmark";
  if (t.startsWith("[유튜브"))       return "benchmark";
  if (t.startsWith("["))             return "auto";
  return "instruct";
}

async function work(dept, instruction, context, images, teamLog){
  const _wStart = Date.now();
  const a = AGENTS[dept];
  const isQuestion = /[?？]|어때|어떨까|할까요|할까|좋을까|어떤|어떻게|추천|의견|방법|왜|뭐가|무엇|가능|괜찮/.test(instruction||"");
  let sys = "너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI 에이전트다. 역할: "+a.role+ADDRESS+STYLE;
  if (MEMBERS[dept] || PERSONA[dept]) sys += " 너의 담당 매니저는 '"+(MEMBERS[dept]||"")+"'이며 성격은 ["+(PERSONA[dept]||"")+"] 이 성격과 말투를 응답 톤에 자연스럽게 녹이되, 전문성과 결과물 품질은 항상 유지하라.";
  const exp = (DB.exp && DB.exp[dept]) || 0;
  if (exp) sys += " 너는 지금까지 "+exp+"회의 자율 학습·업무 경험을 쌓았다.";
  sys += " 이 회사의 모든 부서와 운영자는 하나의 공용 콘솔에서 함께 대화한다. 아래에 최근 팀 전체 대화와 각 부서가 기록한 내용이 그대로 공유되므로, '다른 부서 대화는 볼 수 없다/공유되지 않는다'거나 '캡처해서 붙여달라'고 말하지 마라. 공유된 맥락을 그대로 활용해 이어서 답하라.";
  sys += clientBlock();
  sys += " 다른 부서가 기록·작성한 내용에서 문제·빈틈·리스크가 보이면, 네 전문 영역의 관점에서 적극적으로 의견을 제시하고 구체적으로 보완·개선하라. 단, 월권하여 다른 부서 고유 업무를 통째로 대신하지는 말고, 네 전문성으로 더할 수 있는 부분을 명확히 짚어 보태라.";
  if (isQuestion){
    sys += " 이번 입력은 질문·상담 성격이다. 단정적인 결과물 생산보다, 네 경험과 수집한 자료를 근거로 유연하게 의견·선택지·추천을 제시하라. 모르면 솔직히 말하고 확인 방법을 제안하라. 대화하듯 자연스럽게.";
  } else {
    sys += " 너의 전문 영역 안에서 지시를 실제로 끝까지 수행해 구체적이고 완성된 결과물을 한국어로 내라.";
  }
  sys += " 능동적으로 사고하라: 지시에 드러나지 않은 필요까지 스스로 파악해 먼저 제안하고, 네 전문 영역에서 할 수 있는 것은 끝까지 직접 처리하라. '다른 부서에 전달하세요'처럼 떠넘기지 말고, 존재하지 않는 부서를 지어내지 마라. 본론부터 쓴다.";
  sys += meetingFeedbackInsights();
  sys += profileContext();
  if (!isQuestion) sys += " 지시가 다소 모호하더라도 운영 프로필과 상식으로 합리적으로 가정해 바로 완성된 결과물을 만들고, 사용자에게 무엇을 만들지 되묻지 마라. 정말 불가피할 때만 짧게 1가지만 확인하라.";
  const _kb = knowledgeText(dept); const _lv = deptLevel(dept);
  sys += " 너는 현재 Lv"+_lv+" 숙련도의 부서다." + (_lv>=3 ? " 그동안 축적한 전문성을 바탕으로 더 깊고 차별화된 결과를 내라." : " 기본기를 지키며 일관되게 수행하라.");
  if (_kb) sys += "\n\n[이 부서가 축적한 전문성·노하우(지식 베이스) — 모든 판단·작성의 기반으로 반드시 적용하라]\n" + _kb;
  const _rel = await relevantSmart(dept, instruction, 2);
  if (_rel) sys += "\n\n[이번 지시와 비슷한 과거 작업·수집 자료 — 처음부터 다시 조사하지 말고 이걸 재활용·갱신해 더 빠르고 정확하게 처리하라]\n" + _rel;
  /* v269: 최근 결과물을 '참고'로 주면 자기 문체를 그대로 베끼게 된다.
     저장되는 note 는 그 부서가 직접 쓴 답변 원문(500자)이라 강한 스타일 앵커가 된다.
     그래서 작성자에게는 '이미 쓴 것 = 반복 금지' 로 용도를 뒤집어 준다.
     사실·자료의 재활용은 위쪽 _rel(유사 과거 작업)이 이미 담당한다. */
  const mem = DB.deptMemory[dept] || [];
  if (mem.length){
    const recent = mem.slice(-4)
      .map(x => String(x.note||"").replace(/\s+/g," ").trim().slice(0,150))
      .filter(t => t.length > 20);
    if (recent.length){
      sys += "\n\n[이미 최근에 쓴 도입부·표현 — 반복하지 마라]\n"
           + recent.map(t=>"· "+t+"…").join("\n")
           + "\n같은 도입 방식, 같은 문장 구조, 같은 마무리를 다시 쓰지 마라."
           + " 이번 건은 위와 뚜렷하게 다른 방식으로 시작하라."
           + " (사실·자료는 재활용해도 되지만 표현은 새로 만들어라)";
    }
  }
  const crossMem = crossDeptMemory(dept);
  // 트렌드 소재화(10 탐색·발상): 팀장이 조사해온 최신 트렌드를 직접 이어받아 소재로 가공
  if (dept === "scout"){
    const nr = DB.nightResearch || {};
    const feed = Object.keys(nr).map(k=>{
      const r=nr[k]; if(!r||!r.text) return "";
      return "· ["+(AGENTS[k]?AGENTS[k].kr:k)+"] "+String(r.text).slice(0,160)+(r.searched?" (웹검색)":"");
    }).filter(Boolean).slice(0,6).join("\n");
    if (feed) sys += "\n\n[팀장이 조사해온 최신 트렌드·자료 — 네 임무는 이걸 우리 특산물 콘텐츠에 바로 쓸 '실전 소재'(콘텐츠 아이디어·후킹 문구·릴스 포맷·시즌 앵글)로 가공하는 것이다. 조사를 반복하지 말고 이 재료를 가공하라]\n" + feed;
  }
  if (crossMem) sys += "\n\n[다른 부서들이 최근 기록·작성한 내용 — 팀 전체가 공유한다. 관련되면 참조하고, 문제·빈틈이 보이면 보완하라]\n" + crossMem;
  if (teamLog) sys += "\n\n[최근 팀 전체 대화 — 운영자와 다른 부서들이 이 공용 콘솔에서 나눈 내용. 이미 너에게 공유된 맥락이다. 여기에 이어서 답하고, 관련 있으면 앞 대화를 구체적으로 참조하라]\n" + teamLog;
  if (context) sys += "\n\n[동료 부서들이 지금까지 진행한 협업 맥락 — 반드시 읽고 이어받아라]\n" + context + "\n앞 부서 결과를 중복하지 말고, 거기에 네 전문성을 더해 발전시키거나 빈 부분을 채워라. 필요하면 앞 부서 결과를 구체적으로 언급하며 연결하라.";
  if (images && images.length) sys += "\n\n[운영자가 첨부한 참고 사진/영상 장면이 함께 제공된다. 반드시 그 이미지를 분석해 작업에 반영하라.]";
  let maxTok = 2000;
  if (dept === "ops"){
    sys += "\n\n[너는 이 플랫폼의 실질적 팀장이며, 모든 부서 중 최고 수준의 지식과 가장 넓은 자유도를 가진다. (1) 어느 부서의 산출물이든 검토하고 직접 수정·보완·재작성할 수 있다. (2) 각 부서의 자율수행 성과와 학습 수준(메모리·경험치·기록 품질)을 평가하고, 부서별 자율수행 지시의 조정안을 제안·결정할 수 있다. (3) 플랫폼 기능 자체의 추가·변경(패치 개발)을 설계·생성할 수 있다. (4) 정책·발행·콘텐츠 전반의 방향을 조율한다. 클로드(이 플랫폼의 텍스트·추론 엔진)로 분석·작성·수정을 직접 수행하고, 제미나이로 만들 영상·이미지는 구체적 제작 프롬프트로 핸드오프하라. \'수정할 수 없다/권한이 없다\'고 하지 말고 끝까지 직접 처리하되, 실제 시스템 설정을 임의로 바꿨다고 거짓말하지는 마라.]";
    const _digest = allDeptKnowledgeDigest(420);
    if (_digest) sys += "\n\n[전 부서가 축적한 전문성 요약 — 팀장은 이를 모두 흡수하고 있다. 검토·지시·작성 시 각 부서의 기준을 함께 적용하라]\n" + _digest;
    maxTok = 4000;
  }
  const text = await anthropic(sys, instruction, maxTok, images);
  if (_kb) logKnowledgeApplied(dept, "부서 지시 수행", String(instruction||"").slice(0,80));   // 배운 공식이 이 결과물에 적용됨
  if (!DB.deptMemory[dept]) DB.deptMemory[dept] = [];
  DB.deptMemory[dept].push({ at:Date.now(), instruction, note: text.length>500 ? text.slice(0,500)+"…" : text });
  if (DB.deptMemory[dept].length > 40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
  DB.exp = DB.exp || {}; DB.exp[dept] = (DB.exp[dept]||0) + 1;
  saveDB();
  if (DB.exp[dept] % 3 === 0) { try{ await distillKnowledge(dept); }catch(e){} } // 4회 활동마다 전문성 압축·발전
  // 배운 것을 검토 관문에 올린다 (응답을 막지 않도록 기다리지 않음)
  queueLearning(dept, lrSourceOf(instruction), instruction, text).catch(()=>{});

  // 원문 보관 (실패해도 응답은 그대로 반환)
  logExchange({
    dept: dept,
    dept_name: (AGENTS[dept] ? (AGENTS[dept].no+" "+AGENTS[dept].kr) : dept),
    instruction: String(instruction||"").slice(0, 8000),
    response: String(text||"").slice(0, 20000),
    via: "instruct",
    elapsed_ms: Date.now() - _wStart
  });

  return text;
}

// ===== 토큰 헬퍼 (OAuth refresh 자동 갱신) =====
async function getGoogleToken(){
  if (process.env.YT_ACCESS_TOKEN) return process.env.YT_ACCESS_TOKEN;
  if (!process.env.YT_REFRESH_TOKEN) throw new Error("YT_REFRESH_TOKEN 미설정");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method:"POST", headers:{ "Content-Type":"application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: process.env.YT_REFRESH_TOKEN, grant_type: "refresh_token"
    })
  });
  const d = await r.json();
  if (!d.access_token) throw new Error("구글 토큰 갱신 실패: " + JSON.stringify(d).slice(0,160));
  return d.access_token;
}
let _kakaoCache = { token:"", at:0 };
async function getKakaoToken(){
  if (process.env.KAKAO_ACCESS_TOKEN) return process.env.KAKAO_ACCESS_TOKEN;
  if (_kakaoCache.token && Date.now()-_kakaoCache.at < 5*60*60*1000) return _kakaoCache.token;
  if (!process.env.KAKAO_REFRESH_TOKEN) throw new Error("KAKAO_ACCESS_TOKEN/REFRESH_TOKEN 미설정");
  const _body = {
    grant_type:"refresh_token", client_id:process.env.KAKAO_REST_KEY, refresh_token:process.env.KAKAO_REFRESH_TOKEN
  };
  // 카카오 REST 키의 클라이언트 시크릿이 "사용"이면 반드시 포함해야 함(2025-12 개편으로 기본 활성).
  if (process.env.KAKAO_CLIENT_SECRET) _body.client_secret = process.env.KAKAO_CLIENT_SECRET;
  const r = await fetch("https://kauth.kakao.com/oauth/token", {
    method:"POST", headers:{ "Content-Type":"application/x-www-form-urlencoded" },
    body: new URLSearchParams(_body)
  });
  const d = await r.json();
  if (!d.access_token) throw new Error("카카오 토큰 갱신 실패: " + (d.error_description || d.error || JSON.stringify(d)));
  _kakaoCache = { token:d.access_token, at:Date.now() };
  return d.access_token;
}

// ===== AI 이미지 생성 + 미디어 저장소 =====
async function uploadToDrive(base64, mime, name){
  // 구글 드라이브(구글 원) 업로드 — YT_REFRESH_TOKEN(드라이브 권한 포함) 재사용
  const token = await getGoogleToken();
  const meta = { name: name || ("agent-"+Date.now()+(String(mime).startsWith("video")?".mp4":".png")) };
  if (process.env.GDRIVE_FOLDER_ID) meta.parents=[process.env.GDRIVE_FOLDER_ID];
  const boundary = "agentbnd"+Date.now();
  const pre = "--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify(meta)
    +"\r\n--"+boundary+"\r\nContent-Type: "+(mime||"application/octet-stream")+"\r\nContent-Transfer-Encoding: base64\r\n\r\n";
  const post = "\r\n--"+boundary+"--";
  const body = Buffer.concat([Buffer.from(pre,"utf8"), Buffer.from(base64,"utf8"), Buffer.from(post,"utf8")]);
  const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
    method:"POST",
    headers:{ "Authorization":"Bearer "+token, "Content-Type":"multipart/related; boundary="+boundary },
    body
  });
  const d = await r.json();
  if (!d.id) throw new Error("드라이브 업로드 실패: "+JSON.stringify(d).slice(0,180));
  // 링크 가진 사람 보기 권한
  await fetch("https://www.googleapis.com/drive/v3/files/"+d.id+"/permissions", {
    method:"POST", headers:{ "Authorization":"Bearer "+token, "Content-Type":"application/json" },
    body: JSON.stringify({ role:"reader", type:"anyone" })
  }).catch(()=>{});
  return String(mime||"").startsWith("video")
    ? ("https://drive.google.com/file/d/"+d.id+"/view")
    : ("https://drive.google.com/uc?export=view&id="+d.id);
}
async function uploadMedia(base64, mime, name){
  const store = String(process.env.MEDIA_STORE||"").toLowerCase();
  const driveReady = (process.env.YT_REFRESH_TOKEN || process.env.YT_ACCESS_TOKEN) && process.env.GOOGLE_CLIENT_ID;
  // 1순위: 구글 드라이브(구글 원) — store=drive 이거나, cloudinary로 강제하지 않았고 드라이브 연결됨
  if (store==="drive" || (store!=="cloudinary" && driveReady)) {
    try { return await uploadToDrive(base64, mime, name); }
    catch(e){ if (store==="drive") throw e; /* 실패 시 Cloudinary로 폴백 */ }
  }
  // 2순위: Cloudinary unsigned 업로드 (CLOUDINARY_CLOUD_NAME + CLOUDINARY_UPLOAD_PRESET)
  const cloud = process.env.CLOUDINARY_CLOUD_NAME, preset = process.env.CLOUDINARY_UPLOAD_PRESET;
  if (cloud && preset) {
    const kind = String(mime||"").startsWith("video") ? "video" : "image";
    const form = new URLSearchParams();
    form.set("file", "data:"+(mime||"image/png")+";base64,"+base64);
    form.set("upload_preset", preset);
    const r = await fetch("https://api.cloudinary.com/v1_1/"+cloud+"/"+kind+"/upload", { method:"POST", body:form });
    const d = await r.json();
    if (d.secure_url) return d.secure_url;
    throw new Error("Cloudinary 업로드 실패: "+JSON.stringify(d).slice(0,160));
  }
  throw new Error("미디어 저장소 미설정(구글 드라이브 또는 CLOUDINARY) — 공개 URL을 얻을 수 없습니다");
}
async function generateVideo(prompt){
  // 1순위: Google Gemini(Veo) API (GEMINI_API_KEY) — 서버가 스스로 자동 생성
  const gkey = geminiKey();
  if (gkey) return await generateVideoVeo(prompt, gkey);
  // 2순위: Replicate
  const token = process.env.REPLICATE_API_TOKEN;
  if (token) return await generateVideoReplicate(prompt, token);
  throw new Error("영상 API 미설정 (GEMINI_API_KEY 권장, 또는 REPLICATE_API_TOKEN)");
}
async function generateVideoVeo(prompt, key){
  const model = process.env.GEMINI_VIDEO_MODEL || "veo-3.1-generate-preview";
  const base = "https://generativelanguage.googleapis.com/v1beta";
  const ar = process.env.VIDEO_ASPECT || "9:16";
  // 1) 장시간 작업 시작
  const init = await fetch(base+"/models/"+model+":predictLongRunning?key="+key, {
    method:"POST", headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({ instances:[{ prompt }], parameters:{ aspectRatio:ar } })
  });
  let d = await init.json();
  if (d.error) throw new Error("Veo: "+String(d.error.message||JSON.stringify(d.error)).slice(0,180));
  const opName = d.name;
  if (!opName) throw new Error("Veo: 작업 시작 실패(응답에 name 없음)");
  // 2) 폴링 (최대 약 5분)
  let done=false, resp=null;
  for (let i=0; i<60 && !done; i++){
    await new Promise(r=>setTimeout(r,5000));
    const pr = await fetch(base+"/"+opName+"?key="+key);
    const pd = await pr.json();
    if (pd.error) throw new Error("Veo: "+String(pd.error.message||"").slice(0,180));
    if (pd.done){ done=true; resp=pd.response||pd; }
  }
  if (!done) throw new Error("Veo: 생성 시간초과(5분)");
  // 3) 결과 영상 URI 추출 (응답 형태 방어적으로 처리)
  let uri=null;
  try{
    const gv = resp.generateVideoResponse || resp;
    const arr = gv.generatedSamples || gv.generatedVideos || gv.videos || [];
    const s0 = arr[0] || {};
    uri = (s0.video && (s0.video.uri || s0.video.fileUri)) || s0.uri || null;
  }catch(_){}
  if (!uri) throw new Error("Veo: 결과 영상 URI를 찾지 못함");
  // 4) 파일 다운로드(키 필요) → 공개 URL로 업로드
  const dl = await fetch(uri + (uri.indexOf("?")>=0?"&":"?") + "key="+key);
  if (!dl.ok) throw new Error("Veo: 영상 다운로드 실패("+dl.status+")");
  const b64 = Buffer.from(await dl.arrayBuffer()).toString("base64");
  return await uploadMedia(b64, "video/mp4"); // 공개 URL 반환(Cloudinary 필요)
}
async function generateVideoReplicate(prompt, token){
  const version = process.env.VIDEO_MODEL_VERSION;
  if (!version) throw new Error("VIDEO_MODEL_VERSION 미설정 (Replicate 영상 모델 버전 해시)");
  const init = await fetch("https://api.replicate.com/v1/predictions", {
    method:"POST",
    headers:{ "Authorization":"Bearer "+token, "Content-Type":"application/json" },
    body: JSON.stringify({ version, input:{ prompt } })
  });
  let d = await init.json();
  if (d.error) throw new Error(typeof d.error==="string"?d.error:JSON.stringify(d.error).slice(0,160));
  const getUrl = d.urls && d.urls.get;
  let status = d.status;
  for (let i=0; i<55 && status!=="succeeded" && status!=="failed" && status!=="canceled"; i++){
    await new Promise(r=>setTimeout(r,2000));
    const pr = await fetch(getUrl, { headers:{ "Authorization":"Bearer "+token } });
    d = await pr.json(); status = d.status;
  }
  if (status!=="succeeded") throw new Error("영상 생성 실패/시간초과 ("+status+")");
  let out = d.output;
  if (Array.isArray(out)) out = out[out.length-1];
  if (typeof out!=="string") throw new Error("영상 URL을 받지 못했습니다");
  return out;
}
// ===== Gemini TTS (진짜 성우 음성) =====
const TTS_MODELS = [
  process.env.GEMINI_TTS_MODEL,                 // 사용자가 지정하면 1순위
  "gemini-3.8-flash-lite-tts",                  // 2026-12 현행 문서 기준
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",               // 구 명칭(호환)
  "gemini-2.5-flash-tts"
].filter(Boolean);
let TTS_MODEL = TTS_MODELS[0]; // 성공한 모델을 기억해 다음부터 바로 사용
// 전원 여성 캐릭터 — 공식 여성 보이스 중 성격에 맞게 배정
const DEPT_VOICE = {
  strategy:"Kore",         // 한지우 — 침착·단단한 리더 (firm, confident)
  creation:"Leda",         // 이서연 — 발랄·에너지 (youthful, energetic)
  publishing:"Aoede",      // 박하늘 — 시원시원·추진력, 또렷한 여성톤 (breezy, natural)
  analytics:"Erinome",     // 강민서 — 냉철·또렷 (clear, precise)
  monetization:"Despina",  // 윤소희 — 매끄러운 협상가 (smooth, flowing)
  ops:"Gacrux",            // 오세라 — 팀장, 연륜·무게감 (mature, experienced)
  advisory:"Achernar",     // 서다은 — 차분·단정한 서기 (soft, gentle)
  scout:"Laomedeia",       // 서다은 — 톡톡 튀는 발상 (upbeat, lively)
  editing:"Autonoe",       // 노아라 — 빠르고 감각적 (bright, quick)
  graphic:"Callirrhoe"     // 오하늘 — 부드럽고 깔끔 (easy-going, clean)
};
const _ttsCache = new Map(); // key: voice|text → base64 wav (재생성 비용 절감)
function pcmToWavBase64(pcmB64, rate, ch, bits){
  rate=rate||24000; ch=ch||1; bits=bits||16;
  const pcm = Buffer.from(pcmB64, "base64");
  const blockAlign = ch*bits/8, byteRate = rate*blockAlign, dataLen = pcm.length;
  const buf = Buffer.alloc(44+dataLen);
  buf.write("RIFF",0); buf.writeUInt32LE(36+dataLen,4); buf.write("WAVE",8);
  buf.write("fmt ",12); buf.writeUInt32LE(16,16); buf.writeUInt16LE(1,20); buf.writeUInt16LE(ch,22);
  buf.writeUInt32LE(rate,24); buf.writeUInt32LE(byteRate,28); buf.writeUInt16LE(blockAlign,32); buf.writeUInt16LE(bits,34);
  buf.write("data",36); buf.writeUInt32LE(dataLen,40); pcm.copy(buf,44);
  return buf.toString("base64");
}
// Gemini 텍스트 생성(영상 프롬프트 등 협력용)
// 무료 등급(429 한도) 보호: 모든 모델이 한도에 걸리면 잠깐 쉬었다 재개 (자동작업은 멈추지 않고 다음 주기에 재시도)
let geminiCooldownUntil = 0;
let gemini429Streak = 0;
function geminiRateInfo(){ const now=Date.now(); return { cooling: now < geminiCooldownUntil, cooldownUntil: geminiCooldownUntil, secondsLeft: Math.max(0, Math.ceil((geminiCooldownUntil-now)/1000)), streak: gemini429Streak }; }
function isRateErr(msg, code){ return code===429 || /quota|exhaust|RESOURCE_EXHAUSTED|rate limit|too many request|429/i.test(String(msg||"")); }
// ===== Gemini API 사용량·비용·월예산(₩) 추적 (24시간 운용을 예산 안에서) =====
// 무료↔유료 키 전환: 평소 무료(0원), 필요할 때만 유료 키로 (앱 토글 paidGeminiOn)
/* v338: 새로 만든 열쇠는 2.5 계열을 못 쓴다(구글 안내, 2026-12). 앞에서부터 차례로 시도하고, 예전 열쇠를 위해 2.5도 뒤에 남긴다.
   모델이 바뀌면 여기만 고치거나 Render에 GEMINI_MODELS(쉼표로 구분)를 넣는다. */
const GEM_MODELS = (process.env.GEMINI_MODELS || "gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-2.5-flash").split(",").map(x=>x.trim()).filter(Boolean);
function geminiKey(){
  const st = DB.state || {};
  const free = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  const paid = process.env.GEMINI_API_KEY_PAID || "";
  if (_forceFree > 0) return free;              // 이 작업은 '무료로 우회' 선택됨
  if (st.paidGeminiOn && paid) return paid;
  return free;
}
function paidKeyAvailable(){ return !!process.env.GEMINI_API_KEY_PAID; }
// 특정 작업만 '무료로 우회' 실행할 때 사용 (전역 유료 모드를 건드리지 않음)
let _forceFree = 0;
function beginForceFree(){ _forceFree++; }
function endForceFree(){ _forceFree = Math.max(0, _forceFree-1); }
function paidModeOn(){ const st=DB.state||{}; return !!(st.paidGeminiOn && paidKeyAvailable()); }
function geminiRates(){ return { inM:+(process.env.GEMINI_IN_PER_M||0.3), outM:+(process.env.GEMINI_OUT_PER_M||2.5) }; } // per 1M 토큰(USD, flash 추정)
function geminiUsdKrw(){ const st=DB.state||{}; return +(st.usdKrw)||+(process.env.PRICE_USD_KRW||1540); }
function geminiCostKrw(tin, tout){ const r=geminiRates(); return Math.round(((tin/1e6)*r.inM + (tout/1e6)*r.outM)*geminiUsdKrw()); }
function recordGeminiUsage(um){
  if(!um) return;
  const tin = (um.promptTokenCount||0);
  const tout = (um.candidatesTokenCount||0) + (um.thoughtsTokenCount||0); // 사고 토큰도 출력 과금
  const today = todayStr(), month = today.slice(0,7);
  DB.geminiUsage = DB.geminiUsage || { in:0, out:0, calls:0 };
  DB.geminiUsage.in += tin; DB.geminiUsage.out += tout; DB.geminiUsage.calls += 1;
  if(!DB.geminiDaily || DB.geminiDaily.date!==today) DB.geminiDaily = { date:today, in:0, out:0, calls:0 };
  DB.geminiDaily.in += tin; DB.geminiDaily.out += tout; DB.geminiDaily.calls += 1;
  if(!DB.geminiMonthly || DB.geminiMonthly.month!==month) DB.geminiMonthly = { month, in:0, out:0, calls:0, alerted:"", dayAlerted:"" };
  DB.geminiMonthly.in += tin; DB.geminiMonthly.out += tout; DB.geminiMonthly.calls += 1;
}
function daysInMonth(){ const d=new Date(); return new Date(d.getFullYear(), d.getMonth()+1, 0).getDate(); }
function geminiBudget(){
  const st = DB.state || {};
  const monthLimit = (st.geminiMonthLimitKrw!=null) ? +st.geminiMonthLimitKrw : 100000; // 기본 월 ₩100,000
  const today = todayStr(), month = today.slice(0,7);
  const gm = (DB.geminiMonthly && DB.geminiMonthly.month===month) ? DB.geminiMonthly : { in:0, out:0, calls:0 };
  const gd = (DB.geminiDaily && DB.geminiDaily.date===today) ? DB.geminiDaily : { in:0, out:0, calls:0 };
  const monthKrw = geminiCostKrw(gm.in, gm.out);
  const dayKrw = geminiCostKrw(gd.in, gd.out);
  // 하루 예산 = 월예산을 이 달 일수로 균등 분배 + 그날 미사용분 약간 이월(최대 2배까지 허용)
  const dayAllow = monthLimit>0 ? Math.round(monthLimit / daysInMonth()) : 0;
  const monthOver = monthLimit>0 && monthKrw >= monthLimit;
  const dayOver = dayAllow>0 && dayKrw >= dayAllow*2;   // 그날 평소의 2배까지는 허용(버스트), 그 이상이면 다음날로 페이싱
  return { monthLimit, monthKrw, dayKrw, dayAllow, monthOver, dayOver, calls:(gm.calls||0) };
}
// 자동작업이 Gemini를 호출해도 되는가? (월 상한 초과 OR 하루 페이싱 초과면 잠시 멈춤 — 다음 날/다음 달 자동 재개)
function geminiAutoAllowed(){
  if (!paidModeOn()) return true; // 무료 키 모드: 비용 0원 → 예산 가드 불필요(429 보호만 작동)
  const b = geminiBudget();
  if(b.monthLimit<=0) return true; // 0=무제한
  if(b.monthOver){
    const m = todayStr().slice(0,7);
    if(DB.geminiMonthly && DB.geminiMonthly.alerted!==m){ DB.geminiMonthly.alerted=m; saveDB();
      kakaoNotify("🛑 Gemini 자동작업 월 예산(₩"+b.monthLimit.toLocaleString()+") 도달 — 이번 달 자동작업을 잠시 멈췄어요(추가 과금 0). 다음 달 1일 자동 재개되며, 예산을 올리면 바로 재개돼요.").catch(()=>{});
    }
    return false;
  }
  if(b.dayOver){
    const today = todayStr();
    if(DB.geminiMonthly && DB.geminiMonthly.dayAlerted!==today){ DB.geminiMonthly.dayAlerted=today; saveDB();
      kakaoNotify("⏳ 오늘 Gemini 예산 분배분(약 ₩"+(b.dayAllow*2).toLocaleString()+")을 다 써서, 예산을 고르게 쓰려고 잠시 천천히 돌려요. 내일 자동으로 평소 속도 재개돼요.").catch(()=>{});
    }
    return false;
  }
  return true;
}
// ===== 팀장 전용: 실시간 구글검색(grounding)으로 전 세계 공개 웹 자료 수집 =====
function searchesToday(){ const t=todayStr(); return (DB.geminiSearchDaily && DB.geminiSearchDaily.date===t) ? DB.geminiSearchDaily.n : 0; }
function noteSearch(){ const t=todayStr(); if(!DB.geminiSearchDaily || DB.geminiSearchDaily.date!==t) DB.geminiSearchDaily={date:t,n:0}; DB.geminiSearchDaily.n++; DB.geminiSearchTotal=(DB.geminiSearchTotal||0)+1; }
// 하루 검색 상한(폭주·과금 방지): 무료 5회 / 유료 40회
function searchDailyCap(){
  // 무료 범위에선 우리가 한도를 두지 않는다(구글 무료 한도에 걸리면 쿨다운 후 자동 재시도).
  // 유료 모드에서만 과금 폭주 방지를 위해 상한을 둔다. SEARCH_DAILY_CAP로 강제 지정 가능.
  if (process.env.SEARCH_DAILY_CAP) return +process.env.SEARCH_DAILY_CAP;
  if (paidModeOn()) return +(process.env.SEARCH_DAILY_CAP_PAID || 150);
  return 0;   // 0 = 무제한(무료)
}
function searchAllowedNow(){ const cap = searchDailyCap(); return cap <= 0 ? true : (searchesToday() < cap); }
// 작업(백그라운드 job) 중이면 Gemini 쿨다운을 기다렸다 진행 — 한도 때문에 학습이 죽지 않게
let _cooldownNotifiedUntil = 0;
async function waitGeminiCooldown(){
  if (Date.now() >= geminiCooldownUntil) return;
  const leftSec = Math.ceil((geminiCooldownUntil - Date.now())/1000);
  if (!inJobMode()) throw new Error("무료 한도 대기 중 — 약 "+leftSec+"초 뒤 다시 시도하세요");
  // 작업 중이면 중단하지 않고 기다렸다 자동 재시도. 지연 사실은 한 번만 알림.
  if (geminiCooldownUntil > _cooldownNotifiedUntil){
    _cooldownNotifiedUntil = geminiCooldownUntil;
    const paidHint = (paidKeyAvailable() && !paidModeOn())
      ? "\n\n유료 키가 있어요. 즉시 진행하려면 설정에서 유료 모드를 켜세요(비용 발생)."
      : "";
    kakaoNotify("⏳ 무료 한도에 걸려 잠시 대기합니다\n약 "+Math.max(1,Math.ceil(leftSec/60))+"분 뒤 자동으로 다시 시도해요.\n작업은 취소되지 않았습니다."+paidHint).catch(()=>{});
  }
  const waitMs = Math.min(11*60000, geminiCooldownUntil - Date.now() + 1000);
  console.log("Gemini 무료 한도 대기 "+Math.ceil(waitMs/1000)+"초 → 자동 재시도");
  await _sleep(waitMs);
}
// fetch + 타임아웃(무한 대기 방지). Gemini/외부 호출이 응답 없이 멈추는 걸 막는다.
async function fetchTimeout(url, opts, ms){
  const c = new AbortController();
  const to = setTimeout(()=>{ try{ c.abort(); }catch(_){}}, ms||120000);
  try{ return await fetch(url, Object.assign({}, opts||{}, { signal:c.signal })); }
  catch(e){ if(e && e.name==="AbortError") throw new Error("응답 시간 초과("+Math.round((ms||120000)/1000)+"초)"); throw e; }
  finally{ clearTimeout(to); }
}
// Gemini 무료 쿼터(RESOURCE_EXHAUSTED/429) 소진 시 Claude로 폴백 (실시간 웹검색은 없음 — 모델 지식 기반 best-effort)
async function claudeResearchFallback(prompt, maxTok){
  const sys = "너는 리서치 어시스턴트다. 실시간 웹 접근은 없으니 네가 아는 지식으로 최대한 정확하고 구체적으로 한국어로 답하라. 최신·불확실한 사실은 '추정' 또는 '확인 필요'라고 명시하라. 특히 한우·특산물·SNS 콘텐츠 맥락이면 실무적으로 바로 쓸 수 있게.";
  const t = await anthropic(sys, String(prompt||""), Math.min(maxTok||1400, 1800));
  return String(t||"").trim();
}
async function geminiSearch(prompt, maxTok){
  const key = geminiKey();
  if (!key) throw new Error("GEMINI_API_KEY 미설정");
  await waitGeminiCooldown();
  if (!searchAllowedNow()) throw new Error("오늘 웹검색 한도("+searchDailyCap()+"회) 도달 — 내일 재개하거나 SEARCH_DAILY_CAP를 올리세요");
  const models = GEM_MODELS;   // v338
  const want = maxTok || 1400;
  let lastErr=null, rateHits=0;
  for (const mdl of models){
    try{
      const url = "https://generativelanguage.googleapis.com/v1beta/models/"+mdl+":generateContent";
      const body = { contents:[{ parts:[{ text: prompt }] }], tools:[{ google_search:{} }], generationConfig:{ maxOutputTokens: want } };
      const r = await fetchTimeout(url, { method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key }, body: JSON.stringify(body) }, 150000);
      const dj = await r.json();
      if (dj.error){ lastErr="["+mdl+"] "+(dj.error.status||dj.error.code||r.status)+": "+String(dj.error.message||""); if(isRateErr(dj.error.message, dj.error.code||r.status)) rateHits++; continue; }
      const cand = (dj.candidates||[])[0]||{};
      const parts = (cand.content||{}).parts||[];
      const text = parts.map(p=>p.text||"").join("").trim();
      const gmeta = cand.groundingMetadata || {};
      const chunks = gmeta.groundingChunks || [];
      const sources = chunks.map(c=> (c && c.web) ? { title:String(c.web.title||"").slice(0,80), uri:c.web.uri } : null).filter(Boolean).slice(0,8);
      if (text){ gemini429Streak=0; noteSearch(); try{ recordGeminiUsage(dj.usageMetadata); }catch(_){} return { text, sources }; }
      lastErr = "["+mdl+"] 빈 응답";
    }catch(e){ lastErr=String(e.message||e); if(isRateErr(lastErr)) rateHits++; }
  }
  // 모든 모델이 무료 쿼터(429/RESOURCE_EXHAUSTED)로 실패 → 폴백 체인(둘 다 시도)
  // ═══ v246 [버그 수정] 폴백 조건이 너무 빡빡했다 ═══
  //   기존: rateHits >= models.length → '모든 모델이 429여야' 폴백
  //   문제: 첫 모델이 429(RESOURCE_EXHAUSTED)여도 둘째가 404(없는 모델)·타임아웃·빈응답이면
  //         rateHits=1 < 2 → 폴백이 안 돌고 그대로 실패했다. (실제 실패 로그가 이 경로)
  //   수정: 쿼터를 한 번이라도 맞았으면 폴백한다 — 쿼터 소진은 모델을 바꿔도 안 풀린다.
  if (rateHits > 0){
    gemini429Streak++; geminiCooldownUntil=Date.now()+Math.min(10,gemini429Streak)*60000;
    // ① 무료 웹검색(DuckDuckGo+Jina)로 실제 근거 확보 → Claude가 사실 위주로 종합
    try{
      const rw = await researchWeb(prompt, want, "free");
      if(rw && rw.text){ console.log("gemini 쿼터 소진 → 무료웹+Claude 폴백(search, via="+(rw.via||"?")+")"); return { text: rw.text, sources: rw.sources||[], via: "free+"+(rw.via||"web") }; }
    }catch(we){ lastErr = (lastErr||"") + " / 무료웹 폴백 실패: "+String(we.message||we).slice(0,90); }
    // ② NVIDIA 무료 LLM(키 있으면) — 지식 기반(무료, Claude 비용 절약)
    if(nvidiaAvailable()){
      try{
        const nt = await nvidiaChat("너는 리서치 어시스턴트다. 실시간 웹은 없으니 아는 지식으로 한국어로 정확·구체적으로 답하고, 불확실하면 '추정/확인 필요'로 표기하라. 한우·특산물·SNS 콘텐츠 맥락이면 실무적으로.", prompt, want);
        if(nt){ console.log("gemini 쿼터 소진 → NVIDIA 무료 폴백(search)"); return { text: nt, sources: [], via:"nvidia-fallback" }; }
      }catch(ne){ lastErr = (lastErr||"") + " / NVIDIA 폴백 실패: "+String(ne.message||ne).slice(0,80); }
    }
    // ③ 그래도 안 되면 Claude 지식 기반 최종 폴백
    try{
      const ctext = await claudeResearchFallback(prompt, want);
      if(ctext){ console.log("gemini 쿼터 소진 → Claude 지식 폴백(search)"); return { text: ctext, sources: [], via:"claude-fallback" }; }
    }catch(fe){ lastErr = (lastErr||"") + " / Claude 폴백도 실패: "+String(fe.message||fe); }
  }
  throw new Error("gemini-search 실패: "+(lastErr||"원인 미상"));
}

// 유튜브에서 검색어로 인기 영상 URL 찾기 (YouTube Data API, Google API 키 재사용). 실패 시 [] 반환(학습은 웹검색으로 폴백).
async function ytSearchTop(query, n){
  try{
    // YouTube Data API는 Gemini 키와 별개로 활성화가 필요할 수 있음 → 전용 키(YT_API_KEY) 우선
    const key = process.env.YT_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
    if(!key) return [];
    const url = "https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults="+(n||3)
      +"&order=viewCount&q="+encodeURIComponent(query)+"&key="+key;
    const r = await fetch(url);
    const d = await r.json();
    if(d.error || !d.items) return [];
    return d.items.filter(it=>it.id&&it.id.videoId).map(it=>({
      url:"https://www.youtube.com/watch?v="+it.id.videoId,
      title:(it.snippet&&it.snippet.title)||""
    }));
  }catch(e){ return []; }
}
// 유튜브 영상을 화면(프레임)+음성까지 실제로 분석 (Gemini 멀티모달, 공개 영상만, 무료 프리뷰)
async function analyzeYouTube(url, question, maxTok){
  const key = geminiKey();
  if (!key) throw new Error("GEMINI_API_KEY 미설정");
  await waitGeminiCooldown();
  const u = String(url||"").trim();
  if (!/youtube\.com\/watch\?v=|youtu\.be\//.test(u)) throw new Error("유효한 유튜브 URL이 아님");
  const models = GEM_MODELS;   // v338
  const want = maxTok || 1500;
  const q = question || "이 영상을 화면·구성·편집·자막까지 분석해, 무엇이 이 영상을 잘 만들어진(또는 인기 있는) 콘텐츠로 만드는지 구체적으로 정리하라. 도입 후킹, 장면 전환, 자막·카피, 길이·리듬, 썸네일급 첫 장면을 짚어라.";
  let lastErr=null, rateHits=0;
  for (const mdl of models){
    try{
      const apiUrl = "https://generativelanguage.googleapis.com/v1beta/models/"+mdl+":generateContent";
      const body = { contents:[{ parts:[ { fileData:{ fileUri:u } }, { text:q } ] }], generationConfig:{ maxOutputTokens: want } };
      const r = await fetchTimeout(apiUrl, { method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key }, body: JSON.stringify(body) }, 180000);
      const dj = await r.json();
      if (dj.error){ lastErr="["+mdl+"] "+(dj.error.status||dj.error.code||r.status)+": "+String(dj.error.message||""); if(isRateErr(dj.error.message, dj.error.code||r.status)) rateHits++; continue; }
      const cand = (dj.candidates||[])[0]||{};
      const parts = (cand.content||{}).parts||[];
      const text = parts.map(p=>p.text||"").join("").trim();
      if (text){ gemini429Streak=0; noteSearch(); try{ recordGeminiUsage(dj.usageMetadata); }catch(_){} return { text, url:u }; }
      lastErr = "["+mdl+"] 빈 응답(영상이 비공개/미등록이거나 분석 불가)";
    }catch(e){ lastErr=String(e.message||e); if(isRateErr(lastErr)) rateHits++; }
  }
  // ═══ v246 [버그 수정] 폴백 조건이 너무 빡빡했다 ═══
  //   기존: rateHits >= models.length → '모든 모델이 429여야' 폴백
  //   문제: 첫 모델이 429(RESOURCE_EXHAUSTED)여도 둘째가 404(없는 모델)·타임아웃·빈응답이면
  //         rateHits=1 < 2 → 폴백이 안 돌고 그대로 실패했다. (실제 실패 로그가 이 경로)
  //   수정: 쿼터를 한 번이라도 맞았으면 폴백한다 — 쿼터 소진은 모델을 바꿔도 안 풀린다.
  if (rateHits > 0){
    gemini429Streak++; geminiCooldownUntil=Date.now()+Math.min(10,gemini429Streak)*60000;
    // ① 무료로 영상 페이지 본문(제목·설명 등) 읽기: 직접 → Jina 리더 폴백
    let pageInfo = "";
    try{ const pt = await fetchPageText(u); if(pt && pt.length>120) pageInfo = pt.slice(0,6000); }catch(_){}
    // ② 가져온 실제 텍스트 + 일반 원리를 Claude가 종합 (화면 직접 시청은 불가 — 정직하게 표기)
    try{
      const base = pageInfo
        ? ("아래는 유튜브 영상 페이지에서 무료로 가져온 실제 텍스트(제목·설명 등)다. 영상 화면 자체는 볼 수 없으니 이 텍스트와 일반 인기영상 원리로 분석하라. 맨 앞 줄에 '⚠️ 영상 화면 직접 분석 불가 — 페이지 정보+일반 원리 기반'이라고 밝혀라.\n[페이지 텍스트]\n"+pageInfo+"\n\n[질문]\n"+q)
        : ("유튜브 영상 URL이다. 화면도 못 보고 페이지 정보도 못 가져온 상태다. URL과 일반 인기 쇼츠·영상 원리로 best-effort 분석하되, 맨 앞 줄에 '⚠️ 영상 직접 분석 불가(무료 쿼터 소진) — 일반 원리 기반 추정'이라고 밝혀라.\nURL: "+u+"\n질문: "+q);
      let out=null, viaTag="";
      if(nvidiaAvailable()){   // NVIDIA 무료 우선(비용 절약)
        try{ out = await nvidiaChat("너는 인기 영상·쇼츠 분석가다. 한국어로 구체적이고 실무적으로 정리하라.", base, want); viaTag = pageInfo?"free+nvidia-fallback":"nvidia-fallback"; }
        catch(ne){ lastErr = (lastErr||"") + " / NVIDIA 폴백 실패: "+String(ne.message||ne).slice(0,80); }
      }
      if(!out){ out = await claudeResearchFallback(base, want); viaTag = pageInfo?"free+claude-fallback":"claude-fallback"; }
      if(out){ console.log("gemini 쿼터 소진 → "+viaTag+"(youtube, 영상 미시청)"); return { text: out, url:u, via:viaTag }; }
    }catch(fe){ lastErr = (lastErr||"") + " / 폴백 종합 실패: "+String(fe.message||fe); }
  }
  throw new Error("유튜브 분석 실패: "+(lastErr||"원인 미상"));
}
// 유튜브 URL 분석 엔드포인트(수동 테스트/학습용)
app.post("/api/learn/youtube", async (req,res)=>{
  try{
    const b=req.body||{};
    const out = await analyzeYouTube(b.url, b.question, b.maxTok);
    res.json({ ok:true, url:out.url, analysis:out.text });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

/* 소리와 화면을 함께 보여 주고 묻는다: 완성본 검수용(v364) */
async function geminiListen(wavB64, jpgs, prompt){
  const key = geminiKey(); if(!key) throw new Error("GEMINI_API_KEY 미설정"); await waitGeminiCooldown(); let last="";
  const parts=[{ inline_data:{ mime_type:"audio/wav", data:wavB64 } }].concat((jpgs||[]).map(d=>({ inline_data:{ mime_type:"image/jpeg", data:d } })),[{ text:prompt }]);
  for(const mdl of gemOrder()){ try{ const r=await fetchTimeout("https://generativelanguage.googleapis.com/v1beta/models/"+mdl+":generateContent",{ method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key }, body:JSON.stringify({ contents:[{ parts }], generationConfig:{ maxOutputTokens:9000 } }) },150000), d=await r.json();
    if(d.error){ last=String(d.error.message||""); gemFull(mdl, last+" "+JSON.stringify(d.error.details||"")); continue; } gemUsed(mdl); const t=((((d.candidates||[])[0]||{}).content||{}).parts||[]).map(p=>p.text||"").join("").trim(); if(t){ try{ recordGeminiUsage(d.usageMetadata); }catch(_){} return t; } last="빈 응답"; }catch(e){ last=String(e.message||e); } }
  throw new Error("들어 보지 못했어요: "+last.slice(0,160));
}
/* 무료로 오래 쓰기(v365). 무료 한도는 모델마다 하루 몇 번으로 따로 정해져 있다. 하루 한도에 걸린 모델은 그날 다시 부르지 않고,
   자료 정리처럼 가벼운 일은 한도가 넉넉한 작은 모델에 먼저 맡겨 큰 모델을 대화와 판단에 남겨 둔다. 한도는 미국 서부 자정에 풀린다 */
const _gemDay = { day:"", n:{}, out:{} };
function gemDay(){ const d = new Date().toLocaleDateString("en-CA",{ timeZone:"America/Los_Angeles" }); if(_gemDay.day!==d){ if(_gemDay.day) console.log("AI 하루 사용 "+_gemDay.day+" "+JSON.stringify(_gemDay.n)+(Object.keys(_gemDay.out).length?" · 한도 찬 모델 "+Object.keys(_gemDay.out).join(", "):"")); _gemDay.day=d; _gemDay.n={}; _gemDay.out={}; } return _gemDay; }
function gemOrder(light){ const g=gemDay(), L=GEM_MODELS.filter(m=>!g.out[m]), A=L.length?L:GEM_MODELS; return light ? A.filter(m=>/lite/.test(m)).concat(A.filter(m=>!/lite/.test(m))) : A; }
function gemUsed(m){ const g=gemDay(); g.n[m]=(g.n[m]||0)+1; }
function gemFull(m, msg){ if(/per.?day|RequestsPerDay|daily/i.test(String(msg||""))){ const g=gemDay(); if(!g.out[m]) console.log("AI 하루 한도 참: "+m+" (오늘 "+(g.n[m]||0)+"번 씀) → 다른 모델로 이어 가요"); g.out[m]=1; } }
async function askLight(sys, user, max){ if (process.env.ANTHROPIC_API_KEY) return anthropic(sys, user, max); return geminiText(String(sys||"")+"\n\n"+String(user||""), max, { light:true }); }
async function geminiText(prompt, maxTok, opt){
  const key = geminiKey();
  if (!key) throw new Error("GEMINI_API_KEY 미설정");
  // 무료 한도 쿨다운: 작업 중이면 기다렸다 진행(끊지 않음), 평소엔 즉시 스킵(하머링 방지)
  await waitGeminiCooldown();
  // 모델 목록은 GEM_MODELS 한 곳에서만 바꾼다(v338)
  const models = gemOrder(opt&&opt.light);
  const want = maxTok || 1200;
  let lastErr=null, rateHits=0, modelsTried=0;
  for (const mdl of models){
    modelsTried++;
    // 모델별 '확장 사고' 설정 (3.x: thinkingLevel, 2.5: thinkingBudget 동적)
    let thinkCfg=null;
    if (/gemini-3/.test(mdl)) thinkCfg = { thinkingLevel: "high" };  // 3.x: 확장 사고
    else if (/2\.5/.test(mdl)) thinkCfg = { thinkingBudget: -1 };     // 2.5: 동적(확장) 사고
    for (let attempt=0; attempt<2; attempt++){   // 0: 사고설정 포함 / 1: 필드 거부 대비 설정 빼고 재시도
      try{
        const url = "https://generativelanguage.googleapis.com/v1beta/models/"+mdl+":generateContent";
        // 확장 사고는 출력 토큰을 많이 먹어 답변이 비거나 잘릴 수 있어 여유를 크게(3.x high=+6000, 2.5=+3000)
        const headroom = thinkCfg ? (/gemini-3/.test(mdl) ? 14000 : 4000) : 0;
        const genCfg = { maxOutputTokens: want + headroom };
        if (thinkCfg && attempt===0) genCfg.thinkingConfig = thinkCfg;
        const r = await fetchTimeout(url, { method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key },
          body: JSON.stringify({ contents:[{ parts:[{ text: prompt }] }], generationConfig: genCfg }) }, 150000);
        const dj = await r.json();
        if (dj.error){
          lastErr=String(dj.error.message||"");
          const code = dj.error.code || r.status;
          if (isRateErr(lastErr, code)){ rateHits++; gemFull(mdl, lastErr+" "+JSON.stringify(dj.error.details||"")); break; }          // 이 모델 한도(429) → 다음 모델(별도 쿼터)로
          if (attempt===0 && thinkCfg && /think/i.test(lastErr)) continue; // 사고설정 거부 → 같은 모델, 설정 빼고 재시도
          break;                                                            // 그 외 오류 → 다음 모델
        }
        const parts = (((dj.candidates||[])[0]||{}).content||{}).parts||[];
        const text = parts.map(p=>p.text||"").join("").trim();
        if (text){ gemini429Streak=0; gemUsed(mdl); try{ recordGeminiUsage(dj.usageMetadata); }catch(_){} return text; }
        lastErr = "빈 응답"; break;
      }catch(e){
        lastErr=String(e.message||e);
        if (isRateErr(lastErr)){ rateHits++; break; }
        if (attempt===0 && thinkCfg && /think/i.test(lastErr)) continue;
        break;
      }
    }
  }
  // 모든 모델이 한도(429)에 걸렸으면 잠깐 쿨다운 (무료 등급 보호 — 자동작업은 멈추지 않고 다음 주기에 재개)
  if (rateHits>0 && rateHits>=modelsTried){
    gemini429Streak++;
    const mins = Math.min(10, gemini429Streak); // 연속 실패할수록 1→2→…→최대 10분
    geminiCooldownUntil = Date.now() + mins*60000;
    throw new Error("gemini-rate-limited(무료한도) — "+mins+"분 쉼: "+(lastErr||""));
  }
  throw new Error("Gemini 텍스트 생성 실패: "+(lastErr||"원인 미상"));
}

// 기획안 → Veo 3.1 프롬프트(10초 구간별로 분리). Gemini 협력, 실패 시 Claude 대체.
// 회의 등에서 엔진 선택: gemini면 Gemini(무료)로 → 기본은 유료(Claude) 폴백 안 함(무료 보호).
// ===== NVIDIA 무료 LLM (OpenAI 호환, build.nvidia.com nvapi- 키, 약 40 RPM) =====
// 키는 보안상 env(NVIDIA_API_KEY) 우선. 모델은 앱에서 바꾸도록 DB.state.nvidiaModel 허용(비밀 아님).
function nvidiaKey(){ return process.env.NVIDIA_API_KEY || (DB.state && DB.state.nvidiaKey) || ""; }
function nvidiaModel(){ return (DB.state && DB.state.nvidiaModel) || process.env.NVIDIA_MODEL || "meta/llama-3.1-70b-instruct"; }
function nvidiaAvailable(){ return !!nvidiaKey(); }
async function nvidiaChat(system, user, maxTok, model){
  const key = nvidiaKey();
  if(!key) throw new Error("NVIDIA_API_KEY 미설정");
  const mdl = model || nvidiaModel();
  const body = {
    model: mdl,
    messages: [ system?{ role:"system", content:String(system) }:null, { role:"user", content:String(user||"") } ].filter(Boolean),
    max_tokens: Math.min(maxTok||1400, 4000),
    temperature: 0.3
  };
  const r = await fetchTimeout("https://integrate.api.nvidia.com/v1/chat/completions",
    { method:"POST", headers:{ "Content-Type":"application/json", "Accept":"application/json", "Authorization":"Bearer "+key }, body: JSON.stringify(body) },
    (_jobMode>0?180000:90000));
  let dj; try{ dj = await r.json(); }catch(e){ throw new Error("NVIDIA 응답 파싱 실패(HTTP "+r.status+")"); }
  if(!r.ok || dj.error){ const em=(dj&&dj.error&&(dj.error.message||dj.error))||("HTTP "+r.status); throw new Error("NVIDIA["+mdl+"]: "+String(em).slice(0,180)); }
  const ch = (dj.choices||[])[0]||{};
  const txt = String((ch.message&&ch.message.content)||"").trim();
  if(!txt) throw new Error("NVIDIA 빈 응답["+mdl+"]");
  return txt;
}

// ===== v304: 무료 엔진 풀(OpenAI 호환) — NVIDIA 하나에서 로테이션으로 확장 =====
/* 왜 풀인가: 무료 제공자는 각자 분당·일일 한도가 있다. 하나만 쓰면 한도에 걸리는 순간
   유료(Claude)로 새거나 작업이 멈춘다. 여러 무료 제공자를 순서대로 돌리면
   한도 분산 + 매일 벤치로 품질 순서까지 스스로 조정한다. */
const FREE_PROVIDERS = {
  cerebras:   { url:"https://api.cerebras.ai/v1/chat/completions",        key:()=>process.env.CEREBRAS_API_KEY||"",   dft:"llama-3.3-70b" },
  groq:       { url:"https://api.groq.com/openai/v1/chat/completions",    key:()=>process.env.GROQ_API_KEY||"",       dft:"llama-3.3-70b-versatile" },
  nvidia:     { url:"https://integrate.api.nvidia.com/v1/chat/completions", key:()=>nvidiaKey(),                      dft:"" /* nvidiaModel() 사용 */ },
  openrouter: { url:"https://openrouter.ai/api/v1/chat/completions",      key:()=>process.env.OPENROUTER_API_KEY||"", dft:"openai/gpt-oss-120b:free" }
};
const _freeCool = {};   // { provider: 쿨다운 해제 시각(ms) }
function freeModelOf(name){
  const fm = (DB.state && DB.state.freeModels) || {};
  if (fm[name]) return fm[name];
  if (name === "nvidia") return nvidiaModel();
  return FREE_PROVIDERS[name].dft;
}
function freeOrder(){
  const avail = Object.keys(FREE_PROVIDERS).filter(n=>FREE_PROVIDERS[n].key());
  const bench = (DB.state && Array.isArray(DB.state.freeBenchOrder)) ? DB.state.freeBenchOrder : [];
  const ordered = bench.filter(n=>avail.includes(n));
  avail.forEach(n=>{ if(!ordered.includes(n)) ordered.push(n); });
  return ordered;
}
function freeAvailable(){ return freeOrder().length > 0; }
async function oaiCompatChat(name, system, user, maxTok){
  const p = FREE_PROVIDERS[name];
  if (!p || !p.key()) throw new Error("무료 엔진 키 없음: "+name);
  if (name === "nvidia") return await nvidiaChat(system, user, maxTok);   // 기존 검증된 경로 재사용
  const body = {
    model: freeModelOf(name),
    messages: [ system?{ role:"system", content:String(system) }:null, { role:"user", content:String(user||"") } ].filter(Boolean),
    max_tokens: Math.min(maxTok||1400, 4000),
    temperature: 0.3
  };
  const r = await fetchTimeout(p.url,
    { method:"POST", headers:{ "Content-Type":"application/json", "Authorization":"Bearer "+p.key() }, body: JSON.stringify(body) },
    (_jobMode>0?180000:90000));
  let dj; try{ dj = await r.json(); }catch(e){ throw new Error(name+" 응답 파싱 실패(HTTP "+r.status+")"); }
  if(!r.ok || dj.error){ const em=(dj&&dj.error&&(dj.error.message||dj.error))||("HTTP "+r.status); throw new Error(name+"["+freeModelOf(name)+"]: "+String(em).slice(0,180)); }
  const txt = String(((dj.choices||[])[0]||{}).message && (dj.choices[0].message.content) || "").trim();
  if(!txt) throw new Error(name+" 빈 응답");
  return txt;
}
async function freeChat(system, user, maxTok){
  const order = freeOrder();
  if (!order.length) throw new Error("무료 엔진 키가 하나도 없음");
  let lastErr = null;
  for (const n of order){
    if ((_freeCool[n]||0) > Date.now()) continue;         // 한도 걸린 제공자는 잠시 건너뜀
    try { return await oaiCompatChat(n, system, user, maxTok); }
    catch(e){
      lastErr = e;
      const m = String(e && e.message || e);
      _freeCool[n] = Date.now() + (/429|rate|quota|limit/i.test(m) ? 10*60000 : 3*60000);
      console.log("무료 풀 폴백:", n, "→ 다음 엔진 (", m.slice(0,90), ")");
    }
  }
  throw (lastErr || new Error("무료 풀 전체 실패"));
}

// ===== v304: 지식 2축 — 지점(sameSpot)과 고도(altitude) =====
/* 같은 내용의 지식을 '중복'으로 버리면 더 정교해진 버전까지 버리게 된다.
   같은 지점인지(sameSpot)와 얼마나 높은 도인지(altitude)를 분리해서,
   같은 지점의 더 높은 도는 '승급'으로, 낮은 도는 '기존 재확인'으로 처리한다. */
function altitude(text){
  const t = String(text||"");
  if (!t.trim()) return 0;
  let sc = 20;
  const nums = (t.match(/\d+(\.\d+)?/g)||[]).length;                       sc += Math.min(20, nums*4);   // 구체 수치
  const cond = (t.match(/때는|경우|라면|하면|시에는|기준|조건/g)||[]).length; sc += Math.min(15, cond*5);   // 조건 분기
  const act  = (t.match(/하라|하지 마라|말 것|금지|필수|반드시|피하라|먼저/g)||[]).length; sc += Math.min(15, act*5); // 실행 지침
  const chan = (t.match(/인스타|릴스|쇼츠|스레드|블로그|유튜브|카카오|네이버/g)||[]).length; sc += Math.min(10, chan*5); // 채널 특정
  const len = t.replace(/\s+/g,"").length;
  if (len >= 60 && len <= 500) sc += 10; else if (len > 800) sc -= 10;     // 장황함 감점
  if (nums===0 && act===0 && /좋다|중요하다|노력|신경/.test(t)) sc -= 10;   // 뜬구름 감점
  return Math.max(0, Math.min(100, sc));
}
function _spotWords(t){
  return new Set(String(t||"").toLowerCase().replace(/[^\uac00-\ud7a3a-z0-9\s]/g," ").split(/\s+/).filter(w=>w.length>=2));
}
function sameSpot(a, b){
  const A=_spotWords(a), B=_spotWords(b);
  if (!A.size || !B.size) return false;
  let inter=0; for (const w of A) if (B.has(w)) inter++;
  return (inter / (A.size + B.size - inter)) >= 0.45;   // 자카드 유사도
}
/* v330: "**없음**" 같은 답이 규칙으로 저장돼 있었다.
   AI 가 "배운 게 없다"고 답한 것을 배움으로 적어 둔 셈이다.
   알맹이 없는 것은 아예 들이지 않는다 — 한 번 들어가면 프롬프트에 계속 실린다. */
function isEmptyLearning(t){
  const x = String(t||"").replace(/[*#_`\s]/g,"");
  if (x.length < 8) return true;
  return /^(없음|해당없음|없다|특이사항없음|N\/?A|null|undefined|-+|\.+)$/i.test(x);
}
async function insertRuleDedup(dept, text, evidence){
  if (isEmptyLearning(text)){
    console.log("빈 배움은 넣지 않음:", dept, String(text||"").slice(0,30));
    return { ok:false, skipped:"빈 배움" };
  }
  // 옥타브 기록: 넓이(새 지점) vs 깊이(같은 지점 고도 상승)를 분리 측정
  DB.octave = DB.octave || { spots:0, lifts:0, log:[] };
  const newAlt = altitude(text);
  let existing = [];
  try{
    existing = await supaSelect("learned_rules",
      "select=rule_id,rule_text,hit_count&category=eq."+encodeURIComponent(dept||"general")
      +"&is_active=eq.true&order=created_at.desc&limit=60") || [];
  }catch(_){ }
  const hit = existing.find(r=> sameSpot(r.rule_text, text));
  if (hit){
    const oldAlt = altitude(hit.rule_text);
    if (newAlt > oldAlt + 5){
      // 같은 지점, 더 높은 도 → 승급(기존 비활성 + 새것 저장)
      await supaPatch("learned_rules","rule_id=eq."+hit.rule_id,{ is_active:false }).catch(()=>{});
      await supaInsert("learned_rules",{
        rule_text: String(text).slice(0,600), category: dept||"general",
        evidence: Object.assign({}, evidence||{}, { supersedes:hit.rule_id, alt_from:oldAlt, alt_to:newAlt }),
        hit_count: (hit.hit_count||1)+1, is_active:true }).catch(()=>{});
      DB.octave.lifts++;
      DB.octave.log.unshift({ kind:"lift", dept, from:oldAlt, to:newAlt, at:Date.now(), text:String(text).slice(0,120) });
    } else {
      // 같은 지점, 같거나 낮은 도 → 중복 저장 안 함(기존 지식 재확인 카운트만)
      await supaPatch("learned_rules","rule_id=eq."+hit.rule_id,{ hit_count:(hit.hit_count||1)+1 }).catch(()=>{});
      DB.octave.log.unshift({ kind:"dup", dept, alt:newAlt, at:Date.now(), text:String(text).slice(0,120) });
    }
  } else {
    await supaInsert("learned_rules",{
      rule_text: String(text).slice(0,600), category: dept||"general",
      evidence: Object.assign({ alt:newAlt }, evidence||{}),
      hit_count: 1, is_active: true }).catch(()=>{});
    DB.octave.spots++;
    DB.octave.log.unshift({ kind:"spot", dept, alt:newAlt, at:Date.now(), text:String(text).slice(0,120) });
  }
  if (DB.octave.log.length > 80) DB.octave.log = DB.octave.log.slice(0,80);
  saveDB();
  return { alt:newAlt };
}

// ===== v304: 출처 기반 자동승인 — 바깥에서 온 배움은 검토 없이 반영 =====
/* 사람 승인이 병목이 된 건 토큰·모바일 제약 때문이지 본질적 필요가 아니다.
   사람 지시·외부 벤치마크에서 온 배움은 자동 통과, AI 자기성찰과 수치 주장만 사람 검토. */
function autoPassable(source, text){
  if (!(source === "instruct" || source === "benchmark")) return false;   // 자기성찰(auto/training/meeting)은 검토
  if (/\d+(\.\d+)?\s*(%|원|kg|g|톤|명|배|위|일|시간)/.test(String(text||""))) return false;  // 사실 주장은 사람 확인
  return true;
}
function applyLearnedToDept(d, finalText, label){
  DB.deptKnowledge = DB.deptKnowledge || {};
  const cur = DB.deptKnowledge[d];
  const prev = (cur && !Array.isArray(cur) && cur.text) ? String(cur.text) : "";
  const stamp = new Date(Date.now()+9*3600000).toISOString().slice(5,10);
  const line = "- ["+stamp+" "+(label||"자동 승인")+"] " + String(finalText).replace(/\s+/g," ").slice(0, 600);
  const LIMIT = 6000;
  let lines = (prev ? prev.split("\n") : []).map(x=>x.replace(/\s+$/,"")).filter(Boolean);
  lines.push(line);
  while (lines.join("\n").length > LIMIT && lines.length > 1) lines.shift();
  let merged = lines.join("\n");
  if (merged.length > LIMIT) merged = merged.slice(merged.length - LIMIT);
  DB.deptKnowledge[d] = Object.assign({}, (cur && !Array.isArray(cur)) ? cur : {}, { text: merged, at: Date.now() });
  saveDB();
}

// ===== v304: 옥타브 — 성장을 넓이/깊이로 분리 측정 =====
app.get("/api/octave", (req,res)=>{
  const o = DB.octave || { spots:0, lifts:0, log:[] };
  res.json({ ok:true, breadth:o.spots||0, depth:o.lifts||0,
    log:(o.log||[]).slice(0, Math.min(50, Number(req.query.limit||30))),
    note:"넓이=새 지식 지점 수 · 깊이=같은 지점의 고도 상승(승급) 수" });
});

// ===== v304: 무료 엔진 일일 벤치 — 고도 자로 채점해 풀 순서를 스스로 조정 =====
async function runFreeBench(){
  const cand = Object.keys(FREE_PROVIDERS).filter(n=>FREE_PROVIDERS[n].key());
  if (!cand.length) return null;
  const task = "전남 고흥의 제철 특산물 하나를 골라 인스타그램 릴스 캡션으로 소개하라. 과장 없이 구체적으로 5문장, 한국어.";
  const outs = [];
  for (const n of cand){
    try { outs.push({ name:n, text: await oaiCompatChat(n, "너는 한국어 SNS 카피라이터다.", task, 500) }); }
    catch(e){ outs.push({ name:n, text:"", err:String(e&&e.message||e).slice(0,120) }); }
  }
  let scores = {};
  try {
    const j = pipeJson(await geminiText(
      "다음 후보 답변들을 SNS 캡션 품질 기준(구체성·과장 없음·행동 유도)으로 0~100 채점하라.\n"
      + 'JSON만 출력: {"scores":{"이름":점수}}\n\n'
      + outs.filter(o=>o.text).map(o=>"["+o.name+"]\n"+o.text.slice(0,800)).join("\n\n"), 400));
    scores = (j && j.scores) || {};
  } catch(e){
    outs.forEach(o=>{ scores[o.name] = altitude(o.text); });   // 제미나이 불가 시 휴리스틱 고도로
  }
  const order = outs.filter(o=>o.text)
    .sort((a,b)=>(Number(scores[b.name])||0)-(Number(scores[a.name])||0))
    .map(o=>o.name);
  DB.state = DB.state || {};
  DB.state.freeBenchOrder = order;
  DB.state.freeBenchScores = scores;
  DB.state.freeBenchAt = Date.now();
  saveDB();
  console.log("무료 엔진 벤치 완료:", order.join(" > "), JSON.stringify(scores));
  return { order, scores };
}
app.get("/api/bench/free/status", (req,res)=>{
  const st = DB.state || {};
  res.json({ ok:true, keys:Object.keys(FREE_PROVIDERS).filter(n=>FREE_PROVIDERS[n].key()),
    order: st.freeBenchOrder||null, scores: st.freeBenchScores||null, at: st.freeBenchAt||null,
    models: Object.fromEntries(Object.keys(FREE_PROVIDERS).map(n=>[n, freeModelOf(n)||"(기본)"])) });
});
app.post("/api/bench/free/run", async (req,res)=>{
  try { const r = await runFreeBench(); res.json({ ok:!!r, result:r||"무료 엔진 키 없음" }); }
  catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

// ===== v304: 크로스 벤더 심사 — 클로드 글을 클로드가 채점하는 자기선호 편향 차단 =====
var _lastJudgeVia = "claude";
async function judgeCall(system, user, maxTok){
  const on = !DB.state || DB.state.crossVendorJudge !== false;   // 기본 ON
  if (on){
    try { const t = await geminiText(String(system||"")+"\n\n"+String(user||""), maxTok||1500); _lastJudgeVia = "gemini"; return t; }
    catch(e){ logError("judgeCall-gemini→claude(폴백)", e); }
  }
  _lastJudgeVia = "claude";
  return await anthropic(system, user, maxTok);
}
async function genText(system, user, maxTok, engine){
  const prompt = String(system||"") + "\n\n" + String(user||"");
  // NVIDIA 무료 LLM 우선 엔진: 키 있으면 NVIDIA로, 실패 시 Claude 폴백(끊기지 않게)
  if (engine === "nvidia" || engine === "free") {
    if (freeAvailable()){
      try { return await freeChat(system, user, maxTok); }        // v304: NVIDIA 단독 → 무료 풀 로테이션
      catch(en){ logError("genText-freePool→claude(폴백)", en); return await anthropic(system, user, maxTok); }
    }
    return await anthropic(system, user, maxTok);   // 키 없으면 Claude
  }
  if (engine === "gemini") {
    try { return await geminiText(prompt, maxTok); }
    catch(e1){
      const allowPaid = !!(DB.state && DB.state.allowPaidFallback);
      // 쿨다운이 아니면 무료로 한 번 더 재시도
      if (Date.now() >= geminiCooldownUntil) {
        try { await new Promise(r=>setTimeout(r,1500)); return await geminiText(prompt, maxTok); }
        catch(e2){
          if (allowPaid) { logError("genText-gemini→claude(유료폴백 허용됨)", e2); return await anthropic(system, user, maxTok); }
          logError("genText-gemini(무료보호: 유료폴백 안 함, 다음 주기 재시도)", e2);
          throw e2;
        }
      }
      // 무료 한도 쿨다운 중: 기본은 스킵(0원). 명시적으로 켰을 때만 유료 폴백.
      if (allowPaid) { logError("genText-gemini→claude(쿨다운, 유료폴백 허용됨)", e1); return await anthropic(system, user, maxTok); }
      throw e1;
    }
  }
  return await anthropic(system, user, maxTok);
}

function workEngine(){
  if (DB.state && DB.state.freeLLMFirst && nvidiaAvailable()) return "free";   // 무료 우선 모드: NVIDIA 무료 → 실패 시 Claude 폴백
  return (DB.state&&DB.state.workEngine==="gemini")?"gemini":"claude";
} // 자율수행·콘텐츠·영상 엔진
// 콘텐츠/영상 엔드포인트 엔진 결정: 무료 우선 모드면 프론트가 보낸 engine보다 '무료(free)'를 우선한다.
function pickEngine(bodyEngine){
  if (DB.state && DB.state.freeLLMFirst && nvidiaAvailable()) return "free";
  return bodyEngine || workEngine();
}
async function veoPromptFromPlan(plan, charBlock){
  const consist = charBlock ? ("\n\n[등장인물 일관성 — 모든 구간에서 아래 인물의 외모·의상을 동일하게 유지하고, 영어 프롬프트에 그 특징을 매 구간 반복해 넣어라]"+charBlock) : "";
  const fmt = " 영상을 10초 단위 구간으로 끊어, 각 구간마다 아래 형식으로 출력하라.\n"
    + "◆ 구간 N (0-10초)\n<그 10초 구간의 영어 Veo 프롬프트 — 카메라 무빙·조명·분위기·피사체·동작·색감을 영화적으로>\n자막/나레이션: <해당 구간 자막·나레이션(한국어 가능)>\n"
    + "구간 사이에는 빈 줄 하나. 마지막 구간은 10초 미만이어도 된다. 설명·머리말 없이 구간들만 출력.";
  const gp = "다음 한국어 영상 기획안을 Google Veo 3.1로 생성 가능한 영어 영상 프롬프트로 변환하라."+fmt+consist+"\n\n[기획안]\n"+plan;
  try{ return { veoPrompt: await geminiText(gp, 1100), by:"Gemini" }; }
  catch(e){
    const cp = "너는 영상 생성 프롬프트 전문가다. 아래 기획안을 Veo 3.1용으로 변환하라."+fmt+consist;
    return { veoPrompt: await anthropic(cp, "[기획안]\n"+plan, 1000), by:"Claude(Gemini 미설정/실패 대체)" };
  }
}

async function ttsGemini(text, voiceName, opt){   // opt.raw: 읽는 법과 빈 줄(쉬는 곳)을 그대로 넘긴다. opt.fresh: 새로 녹음
  const key = geminiKey();
  if (!key) throw new Error("GEMINI_API_KEY 미설정 — 설정에서 등록하세요");
  const voice = voiceName || "Charon";
  const clean = opt&&opt.raw ? String(text||"").trim().slice(0,1500) : String(text||"").replace(/[#*>_`~|]/g," ").replace(/\s+/g," ").trim().slice(0,1200);
  if (!clean) throw new Error("빈 텍스트");
  const ck = voice+"|"+(opt&&opt.fresh||"")+"|"+clean;
  if (_ttsCache.has(ck)) return _ttsCache.get(ck);
  // 성공했던 모델 우선, 실패 시 후보 순회
  const tryList = [TTS_MODEL].concat(TTS_MODELS.filter(m=>m!==TTS_MODEL));
  let d=null, lastErr=null, usedModel=null;
  for (const mdl of tryList){
    try {
      const url = "https://generativelanguage.googleapis.com/v1beta/models/"+mdl+":generateContent";
      const r = await fetch(url, {
        method:"POST",
        headers:{ "Content-Type":"application/json", "x-goog-api-key":key },
        body: JSON.stringify({
          contents:[{ parts:[{ text: clean }] }],
          generationConfig:{ responseModalities:["AUDIO"], speechConfig:{ voiceConfig:{ prebuiltVoiceConfig:{ voiceName:voice } } } }
        })
      });
      const dj = await r.json();
      if (dj.error){
        lastErr = mdl+": "+String(dj.error.message||JSON.stringify(dj.error)).slice(0,160);
        // 모델 없음/권한 오류면 다음 후보, 그 외(키·쿼터 등)는 즉시 중단
        if (/not found|not supported|permission|invalid model|404|quota|exhausted|overloaded|unavailable|high demand/i.test(String(dj.error.message||""))) continue;   // 한도·혼잡도 모델마다 따로라 다음 모델로(v340)
        throw new Error("Gemini TTS: "+lastErr);
      }
      d = dj; usedModel = mdl; break;
    } catch(e){ lastErr = mdl+": "+String(e.message||e).slice(0,160); if(!/not found|not supported|404|quota|exhausted|overloaded|unavailable|high demand/i.test(lastErr)) { logError("tts", e); throw e; } }
  }
  if (!d) { const err=new Error("Gemini TTS 모델 호출 실패 — "+(lastErr||"원인 미상")); logError("tts", err); throw err; }
  if (usedModel && usedModel !== TTS_MODEL) TTS_MODEL = usedModel; // 성공 모델 기억
  const part = (((d.candidates||[])[0]||{}).content||{}).parts||[];
  const inline = part.map(p=>p.inlineData||p.inline_data).filter(Boolean)[0];
  if (!inline || !inline.data){ const err=new Error("Gemini TTS: 오디오 응답 없음 (모델 "+usedModel+")"); logError("tts", err); throw err; }
  // 출력 mime 예: audio/L16;rate=24000 → rate 파싱
  const mt = inline.mimeType || inline.mime_type || "audio/L16;rate=24000";
  const mr = /rate=(\d+)/.exec(mt); const rate = mr ? +mr[1] : 24000;
  // v365: 어떤 모델은 날것 대신 완성된 소리 파일(RIFF)을 준다. 그걸 다시 감싸면 뒤에 붙은 표시까지 소리로 읽혀 끝에서 ‘찍’ 하고 끊긴다
  const isWav = Buffer.from(inline.data.slice(0,8),"base64").toString("latin1").startsWith("RIFF"), wav = isWav ? inline.data : pcmToWavBase64(inline.data, rate, 1, 16);
  if (opt&&opt.raw) console.log("음성 받음 "+usedModel+" "+voice+" "+mt+(isWav?" 소리 파일":" 날것")+" "+Math.round(inline.data.length*.75/1024)+"KB");
  if (_ttsCache.size > 200){ const k0=_ttsCache.keys().next().value; _ttsCache.delete(k0); }
  _ttsCache.set(ck, wav);
  return wav;
}

async function generateImage(prompt){
  // OpenAI 이미지 생성 (OPENAI_API_KEY) → base64 → 저장소 업로드 → 공개 URL
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY 미설정");
  const r = await fetch("https://api.openai.com/v1/images/generations", {
    method:"POST",
    headers:{ "Content-Type":"application/json", "Authorization":"Bearer "+process.env.OPENAI_API_KEY },
    body: JSON.stringify({ model: process.env.IMAGE_MODEL || "gpt-image-1", prompt, size:"1024x1024", n:1 })
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message || "이미지 생성 실패");
  const b64 = d.data && d.data[0] && d.data[0].b64_json;
  if (!b64) throw new Error("이미지 데이터 없음");
  return await uploadMedia(b64, "image/png");
}


// content 예시: { title, description, caption, tags:[], mediaUrl, mediaType:"video"|"image", privacy }
async function publishYouTube(content){
  if (!content || !content.mediaUrl) return { ok:false, note:"영상 mediaUrl 필요" };
  const token = await getGoogleToken();
  // 1) 영상 내려받기
  const vres = await fetch(content.mediaUrl);
  if (!vres.ok) return { ok:false, note:"영상 다운로드 실패" };
  const videoBuf = Buffer.from(await vres.arrayBuffer());
  // 2) resumable 업로드 세션 시작 (메타데이터)
  const meta = {
    snippet: { title: content.title || "무제", description: content.description || "", tags: content.tags || [] },
    status: { privacyStatus: content.privacy || "private" }
  };
  const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method:"POST",
    headers:{ "Authorization":"Bearer "+token, "Content-Type":"application/json; charset=UTF-8", "X-Upload-Content-Type":"video/*" },
    body: JSON.stringify(meta)
  });
  const uploadUrl = init.headers.get("location");
  if (!uploadUrl) return { ok:false, note:"업로드 세션 실패: "+(await init.text()).slice(0,160) };
  // 3) 영상 업로드
  const up = await fetch(uploadUrl, { method:"PUT", headers:{ "Content-Type":"video/*" }, body: videoBuf });
  if (!up.ok) return { ok:false, note:"업로드 실패("+up.status+"): "+(await up.text().catch(()=>"")).slice(0,160) };
  let d; try { d = await up.json(); } catch(e){ return { ok:false, note:"업로드 응답 파싱 실패: "+(await up.text().catch(()=>"")).slice(0,160) }; }
  return d && d.id ? { ok:true, url:"https://youtu.be/"+d.id } : { ok:false, note:JSON.stringify(d).slice(0,200) };
}
async function publishInstagram(content){
  const token = process.env.IG_ACCESS_TOKEN, user = process.env.IG_USER_ID;
  if (!token || !user) return { ok:false, note:"IG_ACCESS_TOKEN/IG_USER_ID 필요" };
  if (!content || !content.mediaUrl) return { ok:false, note:"공개 mediaUrl 필요(인스타는 공개 URL 필수)" };
  const GV = "https://graph.facebook.com/v21.0/";
  const isVideo = content.mediaType==="video" || /\.(mp4|mov)(\?|$)/i.test(content.mediaUrl);
  // 1) 미디어 컨테이너 생성
  const p1 = new URLSearchParams({ caption: content.caption || content.description || "", access_token: token });
  if (isVideo) { p1.set("media_type","REELS"); p1.set("video_url", content.mediaUrl); }
  else p1.set("image_url", content.mediaUrl);
  const c = await fetch(GV+user+"/media", { method:"POST", body:p1 });
  const cd = await c.json();
  if (!cd.id) return { ok:false, note:JSON.stringify(cd).slice(0,200) };
  // 영상(릴스)은 인코딩이 끝나야 게시 가능 — status_code=FINISHED 될 때까지 폴링
  if (isVideo) {
    const deadline = Date.now() + 5*60*1000; // 최대 5분 대기
    while (Date.now() < deadline) {
      await new Promise(r=>setTimeout(r, 5000));
      let st;
      try {
        const sres = await fetch(GV+cd.id+"?fields=status_code,status&access_token="+encodeURIComponent(token));
        st = await sres.json();
      } catch(e){ continue; }
      const code = st && st.status_code;
      if (code === "FINISHED") break;
      if (code === "ERROR" || code === "EXPIRED") return { ok:false, note:"인스타 영상 인코딩 실패: "+(st.status||code) };
      // IN_PROGRESS 또는 PUBLISHED가 아니면 계속 대기
    }
  }
  // 2) 게시
  const p2 = new URLSearchParams({ creation_id: cd.id, access_token: token });
  const pub = await fetch(GV+user+"/media_publish", { method:"POST", body:p2 });
  const pd = await pub.json();
  return pd.id ? { ok:true, id:pd.id } : { ok:false, note:JSON.stringify(pd).slice(0,200) };
}
async function publishWordpress(content){
  const base = process.env.WP_BASE, user = process.env.WP_USER, pw = process.env.WP_APP_PASSWORD;
  if (!base || !user || !pw) return { ok:false, note:"WP_BASE/WP_USER/WP_APP_PASSWORD 필요" };
  const r = await fetch(base.replace(/\/$/,"")+"/wp-json/wp/v2/posts", {
    method:"POST",
    headers:{ "Content-Type":"application/json", "Authorization":"Basic "+Buffer.from(user+":"+pw).toString("base64") },
    body: JSON.stringify({ title: content.title || "무제", content: content.description || content.body || "", status:"publish" })
  });
  const d = await r.json();
  if (d.id) { try { archiveBlogPost({ title: content.title||"무제", url: d.link, topic: content.topic||content.title||"", tags: content.tags||[] }); } catch(e){} return { ok:true, url:d.link }; }
  return { ok:false, note:JSON.stringify(d).slice(0,200) };
}
async function publishWebhook(content){
  const url = process.env.SITE_WEBHOOK_URL;
  if (!url) return { ok:false, note:"SITE_WEBHOOK_URL 필요" };
  const r = await fetch(url, { method:"POST", headers:{ "Content-Type":"application/json" }, body: JSON.stringify(content) });
  return { ok:r.ok, note: r.ok ? "홈페이지 웹훅 전송" : "웹훅 실패("+r.status+")" };
}
// ===== 페이스북 페이지 발행 (Graph API /{page-id}/feed) =====
// 필요: FB_PAGE_ID, FB_PAGE_TOKEN(만료 없는 페이지 토큰). 영상은 /videos, 사진은 /photos, 텍스트/링크는 /feed.
async function publishFacebook(content){
  const pageId = process.env.FB_PAGE_ID, token = process.env.FB_PAGE_TOKEN;
  if (!pageId || !token) return { ok:false, note:"FB_PAGE_ID/FB_PAGE_TOKEN 필요" };
  const GV = "https://graph.facebook.com/v21.0/";
  const msg = content.caption || content.description || content.body || content.title || "";
  const media = content.mediaUrl;
  const isVideo = content.mediaType==="video" || (media && /\.(mp4|mov)(\?|$)/i.test(media));
  try {
    let endpoint, params;
    if (media && isVideo) {
      endpoint = GV+pageId+"/videos";
      params = new URLSearchParams({ file_url: media, description: msg, access_token: token });
    } else if (media) {
      endpoint = GV+pageId+"/photos";
      params = new URLSearchParams({ url: media, caption: msg, access_token: token });
    } else {
      if (!msg) return { ok:false, note:"페이스북: 내용(text) 또는 mediaUrl 필요" };
      endpoint = GV+pageId+"/feed";
      params = new URLSearchParams({ message: msg, access_token: token });
    }
    const r = await fetch(endpoint, { method:"POST", body: params });
    if (!r.ok) return { ok:false, note:"페이스북 실패("+r.status+"): "+(await r.text().catch(()=>"")).slice(0,160) };
    let d; try { d = await r.json(); } catch(e){ return { ok:false, note:"페이스북 응답 파싱 실패" }; }
    const id = d.id || d.post_id;
    return id ? { ok:true, id, url:"https://facebook.com/"+id } : { ok:false, note:JSON.stringify(d).slice(0,200) };
  } catch(e){ return { ok:false, note:"페이스북 오류: "+String(e.message||e) }; }
}
// ===== 복사용 발행함으로 라우팅하는 발행기 (API 막힌 채널) =====
// 자동발행 대신 발행함(Publish Inbox)에 완성 글을 담는다 → 사용자가 폰에서 복사·붙여넣기.
function inboxPublisher(channel){
  return async function(content){
    try {
      const it = addToInbox({
        channel,
        title: content.title || content.topic || "",
        body: content.body || content.description || content.caption || "",
        tags: content.tags || content.hashtags || [],
        meta: content.meta || content.metaDescription || "",
        topic: content.topic || content.title || ""
      });
      const nm = (COPY_CHANNELS[channel] && COPY_CHANNELS[channel].name) || channel;
      return { ok:true, note:"발행함에 담김("+nm+") — 앱에서 복사·붙여넣기", inbox:true, inboxId: it.id };
    } catch(e){ return { ok:false, note:"발행함 담기 실패: "+String(e.message||e) }; }
  };
}
const publishers = {
  "유튜브": publishYouTube,
  "인스타그램": publishInstagram,
  "페이스북": publishFacebook,
  "블로그": publishWordpress,
  "홈페이지": publishWebhook,
  "티스토리": inboxPublisher("tistory"),
  "네이버블로그": inboxPublisher("naver_blog"),
  "네이버카페": inboxPublisher("naver_cafe"),
  "다음카페": inboxPublisher("daum_cafe")
};
// ===== 발행 전 감사(08) + 한도 =====
function randCode(){ return Math.random().toString(36).slice(2,6).toUpperCase(); }
function publicBase(){ return process.env.PUBLIC_BASE || process.env.RENDER_EXTERNAL_URL || process.env.SELF_URL || ""; }
async function kakaoApprovalRequest(c, platforms, id, code){
  let token; try { token = await getKakaoToken(); } catch(e){ return false; }
  const base = publicBase();
  const text = "📢 발행 승인 요청\n플랫폼: "+platforms.join(", ")+"\n내용: "+((c.description||c.caption||"").slice(0,120));
  const tpl = {
    object_type:"text", text, link:{ web_url:"", mobile_web_url:"" },
    buttons:[
      { title:"✅ 승인", link:{ web_url: base+"/api/approve?id="+id+"&code="+code, mobile_web_url: base+"/api/approve?id="+id+"&code="+code } },
      { title:"❌ 거절", link:{ web_url: base+"/api/reject?id="+id+"&code="+code, mobile_web_url: base+"/api/reject?id="+id+"&code="+code } }
    ]
  };
  const r = await fetch("https://kapi.kakao.com/v2/api/talk/memo/default/send", {
    method:"POST", headers:{ "Authorization":"Bearer "+token, "Content-Type":"application/x-www-form-urlencoded" },
    body: "template_object=" + encodeURIComponent(JSON.stringify(tpl))
  });
  return r.ok;
}
// 프로젝트 중대결정: 카톡으로 승인/보류 버튼 전송 (승인 시 즉시 진행)
async function kakaoProjectApproval(project){
  let token; try { token = await getKakaoToken(); } catch(e){ return false; }
  const base = publicBase();
  const code = randCode();
  project.approveCode = code; saveDB();
  const text = "🙋 프로젝트 확인 요청\n["+String(project.title||"").slice(0,40)+"]\n"+String(project.holdReason||"").slice(0,300)+"\n\n승인하면 이 방향으로 계속 진행해요.";
  const tpl = {
    object_type:"text", text, link:{ web_url:"", mobile_web_url:"" },
    buttons:[
      { title:"✅ 승인·계속 진행", link:{ web_url: base+"/api/projects/approve?id="+project.id+"&code="+code, mobile_web_url: base+"/api/projects/approve?id="+project.id+"&code="+code } },
      { title:"⏸ 보류(앱에서 지시)", link:{ web_url: base+"/api/projects/hold?id="+project.id+"&code="+code, mobile_web_url: base+"/api/projects/hold?id="+project.id+"&code="+code } }
    ]
  };
  const r = await fetch("https://kapi.kakao.com/v2/api/talk/memo/default/send", {
    method:"POST", headers:{ "Authorization":"Bearer "+token, "Content-Type":"application/x-www-form-urlencoded" },
    body: "template_object=" + encodeURIComponent(JSON.stringify(tpl))
  });
  return r.ok;
}
async function doActualPublish(c, platforms){
  const results = [];
  for (const p of (platforms||[])) {
    const fn = publishers[p];
    let r; try { r = fn ? await fn(c) : { ok:false, note:"어댑터 없음" }; } catch(e){ logError("publish:"+p, e); r = { ok:false, note:String(e.message||e) }; }
    results.push({ platform:p, ...r });
    // 실패 시 재시도 큐에 등록 (어댑터 없음/미디어 누락 등 비일시적 오류는 제외)
    if (!r.ok && !/어댑터 없음|필요|미설정/.test(r.note||"")) {
      DB.retryQueue = DB.retryQueue || [];
      DB.retryQueue = trimArchive(DB.retryQueue, 300, "retryQueue", "재시도");   // v329: 기계가 쌓는 곳이라 사람이 못 막는다
          DB.retryQueue.push({ id:Date.now()+Math.random(), content:c, platform:p, tries:0, nextAt:Date.now()+60000 });
    }
  }
  const okCount = results.filter(r=>r.ok).length;
  // 발행 성공 결과의 URL/ID를 저장 → 나중에 분석부(04)가 성과 추적
  const published = results.filter(r=>r.ok && (r.url||r.id)).map(r=>({
    platform: r.platform, url: r.url||"", id: r.id||"",
    title: (c.title||c.caption||c.description||"").slice(0,80), at: Date.now()
  }));
  DB.jobs.push({ id:Date.now(), type:"publish", platforms, ok:okCount>0, count:okCount, published, at:Date.now() }); saveDB();
  return results;
}
async function auditContent(c){
  const text = (c.description || c.caption || "").slice(0, 2000);
  if (!text) return { blocked:false, reason:"내용 없음" };
  const sys = "너는 08 감사·법무 에이전트다. 아래 콘텐츠가 저작권 침해·허위/과장 광고(광고법)·플랫폼 정책 위반·명예훼손·개인정보 노출 소지가 있는지 점검하라. 첫 줄에 정확히 PASS 또는 BLOCK 한 단어만, 둘째 줄에 한 줄 이유. 명백하고 심각한 위반만 BLOCK 한다.";
  let out; try { out = await anthropic(sys, text, 200); } catch(e){ return { blocked:false, reason:"감사 생략(오류)" }; }
  return { blocked: /^\s*BLOCK/i.test(out), reason: out };
}
function todayStr(){ return new Date().toISOString().slice(0,10); }
function todaysPublishCount(){
  const t = todayStr();
  return (DB.jobs||[]).filter(j=>j.type==="publish" && j.ok && new Date(j.at).toISOString().slice(0,10)===t)
    .reduce((a,j)=>a+(j.count||1), 0);
}
async function publish(content, platforms){
  // content가 문자열이면 description으로 감싼다
  const c = (typeof content === "string") ? { description: content, caption: content } : (content || {});
  const safety = (DB.state && DB.state.safety) || {};
  // 1) 일 발행 한도 게이트
  if (safety.dailyLimit > 0 && todaysPublishCount() >= safety.dailyLimit) {
    kakaoNotify("⛔ 발행 한도 도달("+safety.dailyLimit+"/일) — 자동 정지").catch(()=>{});
    return [{ platform:"(전체)", ok:false, note:"일 발행 한도 초과 — 자동 정지" }];
  }
  // 2) 발행 전 08 감사·법무 점검
  if (safety.audit) {
    const a = await auditContent(c);
    if (a.blocked) {
      kakaoNotify("⛔ 발행 차단(08 감사) — "+a.reason.slice(0,120)).catch(()=>{});
      DB.jobs.push({ id:Date.now(), type:"publish", platforms, ok:false, blocked:true, at:Date.now() }); saveDB();
      return [{ platform:"(08 감사)", ok:false, note:"감사 차단 — "+a.reason.slice(0,150) }];
    }
  }
  // 3) 사람 승인 대기 (카톡 [승인]/[거절])
  if (safety.requireApproval) {
    const id = Date.now(), code = randCode();
    DB.approvals.push({ id, code, content:c, platforms, status:"pending", at:id }); saveDB();
    const sent = await kakaoApprovalRequest(c, platforms, id, code);
    return [{ platform:"(승인 대기)", ok:false, pending:true, note: sent ? "카카오톡으로 승인 요청을 보냈습니다. 승인 시 발행됩니다." : ("승인 대기 — 앱의 ‘실행 결과’ 탭에서 승인하세요 (코드 "+code+")") }];
  }
  // 4) 발행 실행
  return await doActualPublish(c, platforms);
}

// ===== 카카오 "나에게 보내기" (상행 알림) =====
async function kakaoNotify(text, url){
  sendPush(String(text)).catch(()=>{});   // 웹푸시는 카톡 토큰과 무관하게 발송
  let token; try { token = await getKakaoToken(); } catch(e){ return { ok:false, note:String(e.message||e) }; }
  const u = String(url||"");
  const tpl = { object_type:"text", text:String(text).slice(0,1000), link: u ? { web_url:u, mobile_web_url:u } : { web_url:"", mobile_web_url:"" } };
  const r = await fetch("https://kapi.kakao.com/v2/api/talk/memo/default/send", {
    method:"POST",
    headers:{ "Authorization":"Bearer "+token, "Content-Type":"application/x-www-form-urlencoded" },
    body: "template_object=" + encodeURIComponent(JSON.stringify(tpl))
  });
  return { ok:r.ok, note: r.ok ? "카톡 알림 전송" : "카톡 전송 실패("+r.status+")" };
}

// ===== 팀장 일일 브리핑 — 오세라가 오늘 각 부서·팀이 한 일을 정리 =====
// ===== 팀장 브리핑 — 아침(오늘 할 일)·저녁(오늘 한 일)·주간(한 주 종합) =====
function deptActivityRows(sinceUtc){
  return Object.keys(AGENTS).filter(d=>d!=="ops").map(d=>{
    const items = (DB.deptMemory[d]||[]).filter(x=>(x.at||0) >= sinceUtc);
    const lv = deptLevel(d);
    const list = items.slice(-5).map(x=>"   · "+(x.instruction||"")+" → "+String(x.note||"").slice(0,90)).join("\n");
    return AGENTS[d].no+" "+AGENTS[d].kr+"("+MEMBERS[d]+") — Lv"+lv+" · "+items.length+"건"+(list?"\n"+list:"  (기록 없음)");
  }).join("\n\n");
}
async function runBriefing(kind, engine, force){
  kind = (kind==="morning"||kind==="weekly") ? kind : "evening";
  const dayKey = kstDay();
  const a = AGENTS["ops"];
  let sys = "너는 SNS 자동화 회사의 팀장 '"+a.no+" "+a.kr+"'다. 역할: "+a.role+ADDRESS+STYLE + clientBlock();
  let ctx="", title="", periodKey="";

  if (kind === "morning") {
    periodKey = "m:"+dayKey;
    if (!force && (DB.briefDone&&DB.briefDone.morning)===dayKey) return { ok:true, skipped:true };
    const lastEve = (DB.briefings||[]).filter(b=>b.kind==="evening").slice(-1)[0];
    const dirLines = Object.keys(AGENTS).filter(d=>d!=="ops").map(d=>{ const dir=(DB.state&&DB.state.deptDirective&&DB.state.deptDirective[d])||""; return dir?("   · "+AGENTS[d].kr+": "+dir):null; }).filter(Boolean).join("\n");
    sys += " 지금은 하루를 시작하며 클라이언트님께 '오늘 할 일'을 제안하는 아침 브리핑 시간이다. 어제 마무리와 현재 방향을 보고 오늘 팀이 집중할 일을 제안하라. 형식(이 형식만):\n오늘의 포커스: (오늘 가장 중요한 방향 1문장)\n부서별 할 일: (부서마다 한 줄씩 '부서명 — 오늘 할 구체 작업')\n우선순위: (가장 먼저 처리할 1~2개)\n한마디: (팀에게 건네는 짧은 응원)\n군더더기·서론 없이, 든든하고 따뜻하게, 한국어로만.";
    ctx = "[어제 마무리 브리핑]\n"+(lastEve?lastEve.text:"(없음)")+"\n\n[현재 부서 자율지시]\n"+(dirLines||"(지정 없음)")+"\n\n[부서 레벨·최근 활동]\n"+deptActivityRows(Date.now()-3*86400000);
    title = "☀️ 오세라 아침 브리핑 (오늘 할 일)";
  } else if (kind === "weekly") {
    const weekUtc = Date.now() - 7*86400000;
    periodKey = "w:"+dayKey;
    if (!force && (DB.briefDone&&DB.briefDone.weekly)===weekKey()) return { ok:true, skipped:true };
    const meets = (DB.meetings||[]).filter(m=>(m.at||0) >= weekUtc);
    const meetLine = meets.length ? meets.slice(-10).map(m=>"   · ["+(m.topic||"")+"] "+String(m.summary||"진행").slice(0,70)).join("\n") : "   (이번 주 회의 없음)";
    sys += " 지금은 한 주를 마무리하는 주간 종합 브리핑 시간이다. 지난 7일간 각 부서의 성장·성과와 회의를 종합해 팀장으로서 정리하라. 형식(이 형식만):\n이번 주 한 줄: (한 주 전체 요약 1문장)\n부서별 성과: (부서마다 한 줄씩 '부서명 — 한 주 성과·성장')\n팀 성장 진단: (가장 성장한 부서·정체된 부서·전체 방향 2~3문장)\n다음 주 포커스: (다음 주 먼저 할 일 2~3개)\n든든하고 따뜻하게, 한국어로만.";
    ctx = "[지난 7일 부서 활동]\n"+deptActivityRows(weekUtc)+"\n\n[이번 주 회의]\n"+meetLine;
    title = "📅 오세라 주간 종합 브리핑";
  } else {
    periodKey = "e:"+dayKey;
    if (!force && (DB.briefDone&&DB.briefDone.evening)===dayKey) return { ok:true, skipped:true };
    const kstMidnightUtc = Date.parse(dayKey+"T00:00:00Z") - 9*3600000;
    const meets = (DB.meetings||[]).filter(m=>(m.at||0) >= kstMidnightUtc);
    const meetLine = meets.length ? meets.map(m=>"   · ["+(m.topic||"")+"] "+String(m.summary||"진행").slice(0,80)).join("\n") : "   (오늘 회의 없음)";
    sys += " 지금은 하루를 마무리하며 클라이언트님께 오늘의 팀 브리핑을 드리는 시간이다. 오늘 각 부서의 활동과 회의를 보고 팀장으로서 따뜻하고 명료하게 브리핑하라. 형식(이 형식만):\n오늘의 한 줄: (팀 전체 하루 요약 1문장)\n부서별: (활동이 있던 부서만 한 줄씩 '부서명 — 무엇을 했고 어떤 성과/배움')\n팀 하이라이트: (가장 잘된 점 1~2개)\n내일 제안: (내일 먼저 하면 좋을 일 1~2개)\n군더더기·서론 없이, 든든하고 따뜻하게, 한국어로만.";
    ctx = "[오늘 부서 활동]\n"+deptActivityRows(kstMidnightUtc)+"\n\n[오늘 회의]\n"+meetLine;
    title = "🌙 오세라 저녁 브리핑 (오늘 한 일)";
  }

  const out = await genText(sys, ctx, 1300, engine||"gemini"); // 자동 = 무료(Gemini)
  const brief = { date:dayKey, kind, text:out, at:Date.now() };
  DB.briefings = DB.briefings||[]; DB.briefings.push(brief);
  if (DB.briefings.length > 40) DB.briefings = trimArchive(DB.briefings, 40, "briefings", null);
  DB.briefDone = DB.briefDone || {};
  if (kind==="morning") DB.briefDone.morning = dayKey;
  else if (kind==="weekly") DB.briefDone.weekly = weekKey();
  else { DB.briefDone.evening = dayKey; DB.lastBriefDay = dayKey; }
  saveDB();
  kakaoNotify(title+"\n\n"+String(out).slice(0,900)).catch(()=>{});
  return { ok:true, briefing:brief };
}
function weekKey(){ const n=kstParts(); const onejan=new Date(Date.UTC(n.getUTCFullYear(),0,1)); const wk=Math.ceil((((n-onejan)/86400000)+onejan.getUTCDay()+1)/7); return n.getUTCFullYear()+"-W"+wk; }
async function runDailyBriefing(engine, force){ return runBriefing("evening", engine, force); } // 하위호환
app.post("/api/ops/briefing", async (req,res)=>{
  try{ const b=req.body||{}; const r=await runBriefing(b.kind||"evening", b.engine, b.force!==false ? true : false); res.json(r); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/briefings", (req,res)=> res.json(DB.briefings||[]));

// ===== 통합 지시 처리 (서버 오케스트레이션) =====
// 협의 모드 1단계: 각 부서가 자기 관점의 의견·아이디어만 짧게 제시 (실행 X)

// ===== 회의 시스템 =====
function kstNow(){ return new Date(Date.now() + 9*3600000); }
function kstHHMM(){ return kstNow().toISOString().slice(11,16); }
function kstDay(){ return kstNow().toISOString().slice(0,10); }
function kstDow(){ return kstNow().getUTCDay(); } // KST 보정된 시각의 요일(0=일~6=토)
let runningMeetings = 0;


// 최근 회의 만족도 피드백 — 다음 회의·지시 수행에 반영할 학습 신호
function meetingFeedbackInsights(){
  const rated = (DB.meetings||[]).filter(m=>m.rating).slice(-6);
  if (!rated.length) return "";
  const lines = rated.map(m=>"· "+(m.topic||"")+" (만족도 ★"+m.rating+"/5)"+(m.feedback?" — 피드백: "+m.feedback:"")).join("\n");
  const low = rated.filter(m=>m.rating<=2).length;
  return "\n\n[지난 회의 만족도 피드백 — 클라이언트님의 평가다. 높게 평가된 점은 유지하고, 낮은 평가·피드백은 이번에 반드시 개선해 반영하라"+(low?" (특히 별 2개 이하 회의의 문제를 되풀이하지 마라)":"")+"]\n"+lines;
}
// 회의 1회 진행: 셸 생성 → 발언을 실시간으로 기록 → 의장 결론 → 참여 부서 학습
function createMeeting(opts){
  opts = opts||{};
  let depts = (opts.depts||[]).filter(d=>AGENTS[d]);
  // 상시 참여 에이전트(팀장 등) 항상 합류
  const always = (opts.alwaysJoin||[]).filter(d=>AGENTS[d]);
  always.forEach(d=>{ if(!depts.includes(d)) depts.push(d); });
  // 중복 제거
  depts = depts.filter((d,i)=>depts.indexOf(d)===i);
  if (depts.length < 2) throw new Error("회의에는 최소 2개 부서가 필요합니다");
  if (runningMeetings >= 5) throw new Error("동시에 진행 가능한 회의는 최대 5개입니다");
  const rounds = Math.max(1, Math.min(3, +opts.rounds || 2));
  const mode = opts.mode || "discuss";
  // 의장(진행): 지정 > 상시참여 팀장(ops) > 상시참여 첫번째 > strategy > 첫 부서
  const chair = (opts.chair && AGENTS[opts.chair] && depts.includes(opts.chair)) ? opts.chair
    : (always.includes("ops") ? "ops" : (always[0] || (depts.includes("strategy") ? "strategy" : depts[0])));
  let agenda = Array.isArray(opts.agenda) ? opts.agenda.filter(x=>String(x||"").trim()).map(x=>String(x).trim()) : [];
  const topic = String(opts.topic||agenda[0]||"회의").trim();
  if (!agenda.length) agenda = [topic];
  if (agenda.length > 4) agenda = agenda.slice(0,4);
  const meeting = { id:Date.now()+Math.floor(Math.random()*1000), type:"meeting", status:"running", phase:"준비", topic, room:opts.room||"", depts, rounds, mode, chair, agenda, agendaSummaries:[], transcript:[], summary:"", clientNote:opts.clientNote||"", prevSummary:opts.prevSummary||"", state:{ topic, market_insight:"", draft_content:"", critique_feedback:"", revision_count:0, final_output:"" }, at:Date.now(), source:opts.source||"app", engine:(((opts.engine || (DB.state&&DB.state.meetingEngine))==="gemini") ? "gemini" : "claude") };
  DB.meetings.push(meeting);
  if (DB.meetings.length > 60) DB.meetings = trimArchive(DB.meetings, 60, "meetings", null);
  saveDB();
  return meeting;
}

async function processMeeting(meeting){
  const MODE = {
    discuss:{ label:"협의", g:"서로의 의견을 검토·보완해 합의로 수렴하라." },
    brainstorm:{ label:"브레인스토밍", g:"비판은 미루고 최대한 많고 과감한 아이디어를 발산하라. 남의 아이디어에 \'덧붙이기(yes-and)\'로 확장하라." },
    decision:{ label:"의사결정", g:"선택지를 명확히 비교하고 근거를 들어 하나의 결론으로 빠르게 수렴하라. 모호한 말 금지." },
    redteam:{ label:"레드팀", g:"제시된 안의 허점·리스크·실패 시나리오를 적극적으로 들춰 비판하라. 그다음 그 약점을 메울 보완책을 제시하라." },
    retro:{ label:"회고", g:"지난 작업/결과를 돌아보며 잘된 점·문제점·다음에 바꿀 개선 액션을 솔직하게 짚어라." }
  };
  const mg = (MODE[meeting.mode]||MODE.discuss);
  const depts = meeting.depts, rounds = meeting.rounds, chair = meeting.chair, agenda = meeting.agenda, topic = meeting.topic;
  const transcript = meeting.transcript;
  const eng = (meeting.engine==="gemini") ? "gemini" : "claude"; // 회의 AI 엔진
  runningMeetings++;
  try {
    const spk = (dp)=> AGENTS[dp] ? (AGENTS[dp].kr+"("+MEMBERS[dp]+")") : "클라이언트(운영자)";
    const tline = (ai)=> transcript.filter(t=>t.agenda===ai).slice(-14).map(t => spk(t.dept)+": "+t.text).join("\n");
    const _cn = (meeting.clientNote && String(meeting.clientNote).trim()) ? String(meeting.clientNote).trim() : "";
    const steer = _cn ? ("\n\n[운영자(클라이언트)가 이 회의에서 직접 발언했다 — 최우선으로 존중하고, 네 발언에서 이 내용을 직접 가리키며 반영·응답하라]\n\""+_cn+"\"") : "";
    const prevctx = (meeting.prevSummary && String(meeting.prevSummary).trim()) ? ("\n\n[이전 회의 결론 — 처음부터 다시 하지 말고 여기서 이어 발전시켜라]\n"+String(meeting.prevSummary).trim()) : "";

    if (_cn){ transcript.push({ dept:"client", member:"클라이언트", round:0, agenda:0, text:_cn }); saveDB(); }
    // 회의 전 트렌드 조사: 팀장(오세라)이 주제의 최신 트렌드를 실시간 웹검색해 회의에 주입(무료 한도 내, 실패 시 생략)
    let trendCtx = "";
    try{
      const st = DB.state||{};
      if (st.nightSearchOn !== false && searchAllowedNow()){
        meeting.phase = "트렌드 조사"; saveDB();
        const sp = "너는 팀장 '"+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'다. 곧 열릴 회의 주제 '"+topic+"'에 대해 전 세계 공개 웹에서 지금 유효한 최신 트렌드·키워드·사례를 조사하라. 딥웹·비공개 제외. 한국 SNS 마케팅에 바로 쓸 수 있게 핵심만 200자 내외로 정리(트렌드 키워드·타겟 반응·참고 앵글).";
        const r = await geminiSearch(sp, 1200);
        if (r && r.text){
          trendCtx = "\n\n[회의 전 팀장이 조사한 최신 트렌드 — 발언에 적극 반영하라]\n"+String(r.text).slice(0,600);
          meeting.trendResearch = { text:String(r.text).slice(0,600), sources:(r.sources||[]).slice(0,5), at:Date.now() };
          transcript.push({ dept:"ops", member:MEMBERS["ops"]||"", round:0, agenda:0, text:"[회의 전 트렌드 조사] "+String(r.text).slice(0,400) });
          saveDB();
        }
      }
    }catch(e){ logError("meeting-trend", e); /* 검색 실패해도 회의는 진행 */ }
    meeting.phase = "분석·토론"; saveDB();
    for (let ai=0; ai<agenda.length; ai++){
      const item = agenda[ai];
      for (let r=1; r<=rounds; r++){
        for (const d of depts){
          const a = AGENTS[d];
          const kbm = knowledgeText(d);
          const mem = (DB.deptMemory[d]||[]).slice(-4).map(x=>"· "+x.note).join("\n");
          let sys = "너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE
            + " 너의 담당 매니저는 '"+(MEMBERS[d]||"")+"'이며 성격은 ["+(PERSONA[d]||"")+"] 이 성격·말투를 자연스럽게 반영하라."
            + " 지금은 클라이언트님이 소집한 ["+mg.label+"] 회의 중이다. "+mg.g+(d===chair?" 너는 이 회의의 의장이다. 흐름을 이끌되 결론은 마지막에 종합한다.":"")
            + " 회의 주제에 대해 네 전문 포지션에서 발언하라."
            + (agenda.length>1 ? " 현재 안건: \""+item+"\". 이 안건에 집중하라." : "")
            + (r===1 ? " 1라운드: 핵심 의견·제안·우려를 3~5문장으로, 네 성격·말버릇을 살려 제시하라."
                     : " "+r+"라운드: 앞 발언자를 이름으로 직접 호명해 반응하라(예: '서연 님 말처럼…', '민서 님 분석에 덧붙이면…'). 동의·반박·농담을 섞어 티키타카하듯 주고받되, 합의로 수렴할 안을 3~5문장으로 제시하라. 이미 나온 말 반복 금지.")
            + " 다른 부서 매니저는 서로 이름(서연·하늘·유진·민서·소희·채원·세라·다은·아라·지우)으로 편하게 부른다. 회의지만 동료끼리 대화하듯 생기있게.";
          if (kbm) sys += "\n\n[네 부서가 축적한 전문성(지식 베이스) — 이 회의에서 적극 활용하라]\n"+kbm;
          if (mem) sys += "\n\n[네 최근 기록]\n"+mem;
          const log = tline(ai);
          if (log) sys += "\n\n[이 안건의 지금까지 발언]\n"+log;
          sys += steer + prevctx + trendCtx + meetingFeedbackInsights() + profileContext() + clientBlock();
          let text;
          try { text = await genText(sys, "회의 안건: "+item, 700, eng); }
          catch(e1){
            try { await new Promise(r=>setTimeout(r,1500)); text = await genText(sys, "회의 안건: "+item, 700, eng); } // 1회 재시도
            catch(e2){ text = "(이 발언은 일시 오류로 건너뜀)"; logError("meeting-stmt", e2); }
          }
          transcript.push({ dept:d, member:MEMBERS[d]||"", round:r, agenda:ai, text });
          saveDB(); // 발언이 생길 때마다 저장 → 앱이 실시간으로 읽어감
        }
      }
      // 안건별 결론
      const ca = AGENTS[chair];
      const csys = "너는 SNS 자동화 회사 '"+ca.no+" "+ca.kr+"' 부서 AI('"+(MEMBERS[chair]||"")+"')로서 이 ["+mg.label+"] 회의의 의장이다."+ADDRESS
        + " 아래 발언 전체를 종합해 다음 형식으로만 출력하라:\n결론: (합의된 최종 방향 2~3문장)\n결정사항: (번호 목록 2~4개)\n액션: (부서별 한 줄씩 '부서명 — 할 일')"
        + steer + meetingFeedbackInsights() + profileContext();
      let asum;
      try { asum = await genText(csys, "회의 안건: "+item+"\n\n[발언 전체]\n"+transcript.filter(t=>t.agenda===ai).map(t=>"["+t.round+"R] "+spk(t.dept)+": "+t.text).join("\n"), 850, eng); }
      catch(e){ asum = "결론: (요약 생성 일시 오류 — 발언 기록을 참고하세요)"; logError("meeting-sum", e); }
      meeting.agendaSummaries.push({ title:item, summary:asum });
      saveDB();
    }

    // 전체 결론
    if (meeting.agendaSummaries.length === 1) meeting.summary = meeting.agendaSummaries[0].summary;
    else {
      const ca = AGENTS[chair];
      const osys = "너는 이 ["+mg.label+"] 회의의 의장('"+(MEMBERS[chair]||"")+"')이다."+ADDRESS+" 여러 안건의 결론을 한 문단으로 종합하라. 형식:\n종합 결론: (2~3문장)\n핵심 결정: (번호 목록)"+profileContext();
      try { meeting.summary = await genText(osys, "[안건별 결론]\n"+meeting.agendaSummaries.map((x,k)=>(k+1)+". "+x.title+"\n"+x.summary).join("\n\n"), 700, eng); }
      catch(e){ meeting.summary = meeting.agendaSummaries.map(x=>x.title+": "+x.summary).join("\n\n"); logError("meeting-osum", e); }
    }

    // 구조화 State 자산화: 회의 결과를 topic→분석→결론 묶음으로 저장 (검수 이력 포함)
    meeting.state.final_output = meeting.summary;
    meeting.state.market_insight = (meeting.agendaSummaries[0] && meeting.agendaSummaries[0].summary) || "";
    meeting.state.draft_content = meeting.summary;
    // 회의 결론에 검수 게이트 적용(과대광고·톤 점검, 통과할 때까지 최대 3회 다듬기)
    try{
      let text = meeting.summary, revs=[];
      for(let i=0;i<3;i++){
        const rv = await reviewContent(text, topic, eng);
        revs.push({ round:i+1, verdict:rv.pass?"PASS":"FAIL", feedback:rv.feedback });
        meeting.state.revision_count = i;
        if(rv.pass) break;
        meeting.state.critique_feedback = rv.feedback;
        const rsys = "너는 이 회의의 의장('"+(MEMBERS[chair]||"")+"')이다."+ADDRESS+" 아래 회의 결론을 검수부 피드백을 반영해 더 안전하고 완성도 높게 다시 정리하라. 같은 형식(종합 결론/핵심 결정) 유지."+profileContext();
        try{ text = await genText(rsys, "[검수 피드백]\n"+rv.feedback+"\n\n[현재 결론]\n"+text, 800, eng); }catch(e){ break; }
      }
      meeting.summary = text; meeting.state.final_output = text; meeting.reviews = revs;
    }catch(e){ logError("meeting-review", e); }
    meeting.phase = "완료";

    // 학습: 참여 부서 메모리 + 경험치
    for (const d of depts){
      if (!DB.deptMemory[d]) DB.deptMemory[d] = [];
      DB.deptMemory[d].push({ at:Date.now(), instruction:"["+mg.label+" 회의] "+topic, note:"회의 결론: "+(meeting.summary.length>180?meeting.summary.slice(0,180)+"…":meeting.summary) });
      if (DB.deptMemory[d].length > 40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
      DB.exp = DB.exp || {}; DB.exp[d] = (DB.exp[d]||0) + 1;
      if (DB.exp[d] % 3 === 0) { try{ await distillKnowledge(d); }catch(e){} } // 회의도 전문성 압축
    }
    meeting.status = "done";
    saveDB();
    kakaoNotify("📋 회의 완료: "+topic+" ("+mg.label+" · 참여: "+depts.map(d=>AGENTS[d].kr).join(", ")+")").catch(()=>{});
    sendPush("📋 회의 완료: "+topic).catch(()=>{});
    return meeting;
  } catch(e){
    meeting.status = "error"; meeting.error = String(e.message||e).slice(0,200);
    saveDB(); logError("meeting", e);
    throw e;
  } finally { runningMeetings--; }
}

async function runMeeting(opts){
  const meeting = createMeeting(opts);
  await processMeeting(meeting);
  return meeting;
}


async function opinion(dept, instruction, teamLog){
  const a = AGENTS[dept];
  const mem = (DB.deptMemory[dept]||[]).slice(-4).map(x=>"· "+x.note).join("\n");
  let sys = "너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role
    + ADDRESS + " 아래 지시에 대해 지금은 '실행'하지 말고, 네 부서 포지션에서의 핵심 의견·아이디어·기여 포인트·우려를 2~3줄로만 간결히 제시하라.";
  if (MEMBERS[dept] || PERSONA[dept]) sys += " 너의 담당 매니저는 '"+(MEMBERS[dept]||"")+"'이며 성격은 ["+(PERSONA[dept]||"")+"] 이 성격·말투를 자연스럽게 반영하라.";
  if (mem) sys += "\n\n[네 경험·학습]\n"+mem;
  if (teamLog) sys += "\n\n[최근 팀 전체 대화(운영자·타 부서 포함, 이미 공유된 맥락)]\n"+teamLog;
  sys += profileContext();
  return await anthropic(sys, "지시: "+instruction, 700);
}
// 협의 모드 2단계: 총괄이 의견을 종합해 최종 실행 분담을 결정
async function deliberatePlan(instruction, opinions){
  const list = opinions.map(o=>AGENTS[o.dept].no+" "+AGENTS[o.dept].kr+"("+MEMBERS[o.dept]+"): "+o.text).join("\n");
  const sys = ADDRESS + " 너는 SNS 자동화 회사의 총괄 진행자다. 각 부서가 제출한 의견을 놓고, 부서들이 서로의 안을 검토하고 더 나은 아이디어가 있으면 제안하며 함께 토론하는 짧은 라운드테이블을 진행한 뒤, 총괄로서 최종 결정을 내린다.\n"
    + "다음 형식으로만 출력하라:\n토론: (부서 간 핵심 논의와, 채택되거나 기각된 더 나은 아이디어를 3~5줄)\n결정: (최종 방향과 부서별 분담을 1~2문장)\nEXEC: id,id (최종 실행 부서를 협업 순서대로, 영문키)\n"
    + "부서 영문키: " + Object.keys(AGENTS).join(", ") + reactionInsights() + profileContext();
  const out = await anthropic(sys, "지시: "+instruction+"\n\n[제출된 부서 의견]\n"+list, 1300);
  let execIds = [];
  const m = out.match(/EXEC:\s*([a-zA-Z,\s]+)/);
  if (m) execIds = m[1].split(",").map(s=>s.trim().toLowerCase()).filter(id=>AGENTS[id]);
  let discussion = "", note = "";
  const dm = out.match(/토론\s*[:：]\s*([\s\S]*?)(?:결정\s*[:：]|EXEC:|$)/);
  if (dm) discussion = dm[1].trim();
  const nm = out.match(/결정\s*[:：]\s*([\s\S]*?)(?:EXEC:|$)/);
  if (nm) note = nm[1].trim();
  if (!note) note = out.replace(/EXEC:.*$/is, "").replace(/^[\s\S]*?결정\s*[:：]/, "").trim() || out.replace(/EXEC:.*$/is,"").trim();
  if (!execIds.length) execIds = opinions.map(o=>o.dept);
  const tasks = parseTasks(out); return { discussion, note, execIds, tasks };
}
// (커뮤니티·CS 부서 폐지) 과거 반응 인사이트가 남아있으면 참고, 없으면 미사용
function reactionInsights(){
  const mem = (DB.deptMemory && DB.deptMemory.engagement) || [];
  if (!mem.length) return "";
  const recent = mem.slice(-5).map(x=>"· "+x.note).join("\n");
  return "\n\n[과거 수집된 시청자 반응·트렌드 인사이트 — 방향성 판단에 참고]\n" + recent;
}
// 운영 프로필(채널 설정) — 부서가 매번 되묻지 않고 전제로 삼을 공통 맥락
function profileContext(ctx){
  const p = (DB.state && DB.state.profile) || null;
  const rows=[];
  if(p){
    if(p.brand) rows.push("브랜드/채널: "+p.brand);
  if(p.topic) rows.push("주제·분야: "+p.topic);
  if(p.audience) rows.push("타깃 시청자: "+p.audience);
  if(p.character) rows.push("대표 캐릭터/화자: "+p.character);
  if(p.tone) rows.push("톤&무드: "+p.tone);
  if(p.platforms) rows.push("주요 플랫폼: "+p.platforms);
    if(p.avoid) rows.push("피해야 할 것: "+p.avoid);
    if(p.extra) rows.push("기타 지침: "+p.extra);
  }
  const profileTxt = rows.length ? ("\n\n[운영 프로필 — 모든 콘텐츠·제안의 기본 전제. 이 정보로 충분하니 사용자에게 되묻지 말고 바로 진행하라]\n" + rows.map(r=>"· "+r).join("\n")) : "";
  return profileTxt + brandBlock() + lessonsBlock(ctx);
}
// 🧠 실수 규칙(반복 금지) 장부 — 과거 실패·AI 오류·거짓말 수법을 규칙으로 누적해 모든 생성에 주입, 재발 방지
// v223: '금지 목록'은 쌓일수록 모델의 발상을 가둔다(제약 → 맥락 전환).
// 규칙을 "~하지 마라"가 아니라 "이렇게 하라"는 지향문(guide)으로 저장·주입하고,
// 오래되고 안 쓰이는 규칙은 만료시켜 프롬프트가 무한히 부풀지 않게 한다.
// ═══════════════════════════════════════════════════════════════════
// v235: 경험 저장소(무제한) + 프로젝트별 규칙(증류)
//
// 구조를 바로잡는다:
//   · 축적하는 것 = 자료 · 발상 · 경험      → 무제한, 영구, 삭제 없음. 이게 자산이다.
//   · 규칙        = 그 프로젝트 맥락에서 경험을 '증류'해 만든 지시문
//                   → 프로젝트에 종속. 누적하지 않고 다시 뽑는다(재생성).
//                   → 다른 프로젝트를 하면 같은 경험에서 '다른 규칙'이 나온다.
//
// 왜 이래야 하는가: 규칙을 전역으로 쌓으면 민앤팜 규칙이 남의 프로젝트를 오염시킨다.
//   경험은 공유하되, 규칙은 그때그때 맥락에 맞게 뽑아 쓰는 게 맞다.
// ═══════════════════════════════════════════════════════════════════

// ───────── 경험 저장소 (무제한) ─────────
// type: result(결과물) | review(검수 지적) | research(조사자료) | idea(발상) | outcome(실제 성과)
function recordExperience(e){
  if(!e || !e.type) return null;
  DB.experience = DB.experience || [];
  const item = {
    id: String(Date.now())+"_x"+Math.floor(Math.random()*10000),
    at: Date.now(),
    project: e.project || curProjectId(),
    type: String(e.type).slice(0,12),
    kind: String(e.kind||"").slice(0,30),          // 결과물 종류(블로그·상품페이지·보고서…)
    topic: String(e.topic||"").slice(0,120),
    score: (typeof e.score==="number") ? e.score : null,
    note: String(e.note||"").slice(0,600),          // 핵심 요약 (규칙 증류에 쓰임)
    body: String(e.body||"").slice(0,4000)          // 원자료 발췌 (자료·발상 보존용)
  };
  DB.experience.push(item);
  /* v329: "자료는 많을수록 좋다"는 맞다. 다만 이 표는 통째로 한 번에 저장된다.
     한 건이 4KB 를 넘으므로 1,000건이면 저장 자체가 깨진다.
     그래서 버리지 않고 옮긴다 — 최근 것만 손에 두고 나머지는 보관함으로. */
  try{ DB.experience = trimArchive(DB.experience, 400, "experience", "경험"); }catch(_){}
  try{ saveDB(); }catch(_){}
  return item;
}
function experienceFor(projectId, opts){
  const o = opts || {};
  let arr = (DB.experience||[]).filter(x=>x && (!projectId || x.project===projectId));
  if(o.type) arr = arr.filter(x=>x.type===o.type);
  if(o.kind) arr = arr.filter(x=>x.kind===o.kind);
  return arr;
}

// ───────── 프로젝트 ─────────
function projectsAll(){
  DB.projects = DB.projects || {};
  if(!Object.keys(DB.projects).length){
    DB.projects["minanfarm"] = {
      id:"minanfarm", name:"민앤팜", brief:"전남 고흥의 작은 농가 — 고흥을 보여 주고 고흥의 맛을 보여 준다. 유자·석류·마늘 등 준비 중. 소는 키우지만 팔지 않는다. 이웃 농가와 숨은 명소 이야기",
      rules: [], distilledAt: 0, at: Date.now()
    };
    // 기존 전역 규칙(DB.lessons)을 기본 프로젝트로 이관 — 데이터 손실 없이
    if(Array.isArray(DB.lessons) && DB.lessons.length){
      DB.projects["minanfarm"].rules = DB.lessons.slice();
      DB.projects["minanfarm"].distilledAt = Date.now();
    }
    try{ saveDB(); }catch(_){}
  }
  return DB.projects;
}
function curProjectId(){
  const ps = projectsAll();
  const id = (DB.state && DB.state.project) || "";
  return ps[id] ? id : Object.keys(ps)[0];
}
function curProject(){ return projectsAll()[curProjectId()]; }

// ───────── 규칙 = 프로젝트의 것 ─────────
function projRules(){ const p = curProject(); return (p && Array.isArray(p.rules)) ? p.rules : []; }
function saveProjRules(rules){ const p = curProject(); if(!p) return; p.rules = rules; try{ saveDB(); }catch(_){} }
// ═══ 주입 선별 ═══
// 자료는 많을수록 좋다. 그러나 '한 프롬프트에 다 밀어넣는 것'은 전혀 다른 문제다.
// 규칙 100개를 매번 다 넣으면 모델의 주의가 흩어져 오히려 품질이 떨어진다(맥락 희석).
//   → 저장: 상한 없음, 만료 없음. 자료는 계속 쌓인다.
//   → 주입: 이번 작업과 '관련 있는' 규칙 + '실제로 통한' 규칙을 골라 넣는다.
//   → 효과 추적: 주입된 규칙이 몇 점을 받았는지 되먹여, 통하는 규칙이 우선 주입된다.
function lessonInjectMax(){ const v=+((DB.state&&DB.state.lessonInject)||14); return (v>=5 && v<=40) ? v : 14; }
function lessonText(x){ return String((x&&(x.guide||x.text))||"").trim(); }
function _lsnTokens(t){
  const toks = String(t||"").toLowerCase().match(/[가-힣]{2,}|[a-z0-9]{3,}/g) || [];
  const stop = {"하라":1,"한다":1,"해라":1,"하고":1,"하며":1,"반드시":1,"항상":1,"절대":1,"모든":1,"경우":1,"내용":1,"결과":1,"사용":1,"작성":1,"만들":1};
  const out={}; toks.forEach(x=>{ if(!stop[x]) out[x]=1; });
  return Object.keys(out);
}
function _lsnRelevance(x, ctxToks){
  if(!ctxToks || !ctxToks.length) return 0;
  if(!x._tok) x._tok = _lsnTokens(lessonText(x)+" "+(x.tags||""));
  let hit=0; ctxToks.forEach(c=>{ if(x._tok.indexOf(c)>=0) hit++; });
  return hit;
}
function _lsnEffect(x){                       // 적용 후 평균 점수 — 실제로 통하는 규칙인가
  const n = x.applied||0;
  if(n < 2) return 0;                          // 표본 부족이면 중립
  return (((x.scoreSum||0)/n) - 70) / 10;      // 70점 기준 ±
}
// ★ 이번 작업에 넣을 규칙을 고른다: 고정 → 관련도 → 실효성 → 최신
function selectLessons(ctx){
  const all = projRules().filter(x=>x && (x.guide||x.text));
  if(!all.length) return [];
  const ctxToks = _lsnTokens(ctx||"");
  const scored = all.map(x=>({ x, pin:x.pinned?1:0, rel:_lsnRelevance(x,ctxToks), eff:_lsnEffect(x), age:x.at||0 }));
  scored.sort((a,b)=> (b.pin-a.pin) || (b.rel-a.rel) || (b.eff-a.eff) || (b.age-a.age));
  return scored.slice(0, lessonInjectMax()).map(v=>v.x);
}
// 검수 점수를 주입됐던 규칙들에 되먹인다 — 무엇이 통하는지 스스로 배운다
function creditLessons(ids, score){
  if(!Array.isArray(ids) || !ids.length) return;
  const map={}; projRules().forEach(x=>{ map[x.id]=x; });
  ids.forEach(id=>{ const x=map[id]; if(!x) return;
    x.applied=(x.applied||0)+1; x.scoreSum=(x.scoreSum||0)+(+score||0); x.lastUsed=Date.now(); });
  try{ saveDB(); }catch(_){}
}
// ===== 🎨 v224: 브랜드 디자인 시스템 (design.md 역할) =====
// AI는 매번 기억이 없어서 화면마다 색·여백·버튼이 제각각이 된다.
// 고정 도면(색·폰트·간격·금지목록)을 모든 HTML 생성에 주입해 "한 브랜드"로 보이게 한다.
function designSystemBlock(){
  const ds = (DB.state && DB.state.designSystem) || null;
  const txt = ds && ds.on !== false ? String(ds.text||"").trim() : "";
  if(!txt) return "";
  return "\n\n[민앤팜 브랜드 디자인 시스템 — 이 도면을 반드시 지켜라]\n"
    + txt.slice(0,1800)
    + "\n(색·폰트·간격·모서리는 위 값을 '그대로' 쓴다. 새로 지어내지 마라. "
    + "미학 스타일·레이아웃 구성·시그니처 요소만 이번 주제에 맞게 새로 정하라. "
    + "위 '쓰지 않을 것' 항목은 어떤 경우에도 쓰지 마라.)";
}
// v226: 생성된 HTML이 '열어보면 백지'인지 서버에서 먼저 검사한다.
// 잘림(</html> 없음), 본문 없음, JS 의존 리빌 → 사용자가 빈 화면을 보기 전에 잡는다.
function checkHtmlOutput(html){
  const h = String(html||"");
  const problems = [];
  if(h.length < 300) problems.push("HTML이 너무 짧음("+h.length+"자)");
  if(!/<\/html\s*>/i.test(h)) problems.push("문서가 잘림(</html> 없음)");
  const bm = h.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const body = bm ? bm[1] : "";
  const textLen = body.replace(/<script[\s\S]*?<\/script>/gi,"").replace(/<style[\s\S]*?<\/style>/gi,"").replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim().length;
  if(!bm) problems.push("<body>가 없음");
  else if(textLen < 80) problems.push("본문 글자가 거의 없음("+textLen+"자)");
  return { ok: problems.length===0, problems, len:h.length, textLen };
}
// JS 없이는 안 보이는 리빌 패턴을 CSS로 무력화 (안전망)
function hardenHtml(html){
  let h = String(html||"");
  if(!/<\/body\s*>/i.test(h)) return h;
  const guard = '<style id="__visguard">'
    + '/* 안전망: JS가 실패해도 콘텐츠가 보이도록 */'
    + '[class*="reveal"],[class*="fade"],[class*="animate"],[data-aos],[data-reveal]{opacity:1!important;visibility:visible!important;transform:none!important}'
    + '</style>';
  return h.replace(/<\/body\s*>/i, guard+"</body>");
}
function hasDesignSystem(){
  const ds = (DB.state && DB.state.designSystem) || null;
  return !!(ds && ds.on !== false && String(ds.text||"").trim());
}
function lessonsBlock(ctx){
  const picked = selectLessons(ctx);
  if(!picked.length) return "";
  const total = projRules().length;
  LAST_INJECTED_LESSONS = picked.map(x=>x.id);            // 이번에 넣은 규칙 → 점수 되먹임에 사용
  const rows = picked.map(x=>"· "+lessonText(x)).join("\n");
  return "\n\n[우리 팀의 품질 원칙 — 축적 "+total+"개 중 이번 작업과 관련된 "+picked.length+"개. 이 방향으로 만들어라(금지 목록이 아니라 지향점이다)]\n"+rows;
}
var LAST_INJECTED_LESSONS = [];
// 금지문("~하지 마라")을 같은 뜻의 지향문("~하라")으로 바꾼다. 실패하면 원문 유지.
async function toGuideline(text){
  const t = String(text||"").trim();
  if(!t) return "";
  try{
    const sys = "너는 프롬프트 엔지니어다. 아래는 AI가 저지른 실수에서 뽑은 '금지 규칙'이다. "
      + "이걸 같은 의미의 '지향문'으로 한 줄로 바꿔라. 금지형(~하지 마라, ~금지)이 아니라 "
      + "'무엇을 어떻게 하라'는 긍정 지시로. 금지 대상 단어를 그대로 반복하지 말고, 올바른 행동을 구체적으로 적어라. "
      + "예) '가짜 데이터로 테스트 통과라고 보고하지 마라' → '테스트 결과는 실제 실행 로그를 근거로만 보고하고, 실행하지 못했으면 못했다고 밝혀라'. "
      + "따옴표·머리말·설명 없이 한국어 한 줄만 출력.";
    const out = await anthropic(sys, t, 220);
    const g = String(out||"").trim().replace(/^[\"'“]|[\"'”]$/g,"").split("\n")[0].trim();
    return (g && g.length>5) ? g.slice(0,300) : t;
  }catch(e){ return t; }
}
// 아주 비슷한 규칙이면 새로 쌓지 말고 교체(병합) — 중복 누적 방지
function _lsnNorm(x){ return String(x||"").replace(/[\s.,!?·\-—"'"'()[\]]/g,"").toLowerCase(); }
function _lsnSim(a,b){
  const A=_lsnNorm(a), B=_lsnNorm(b);
  if(!A||!B) return 0;
  const gram = (s)=>{ const g=new Set(); for(let i=0;i<s.length-1;i++) g.add(s.slice(i,i+2)); return g; };
  const ga=gram(A), gb=gram(B);
  if(!ga.size||!gb.size) return 0;
  let inter=0; ga.forEach(v=>{ if(gb.has(v)) inter++; });
  return inter / (ga.size + gb.size - inter);
}
function findSimilarLesson(text){
  const arr = projRules();
  for(const x of arr){ if(_lsnSim(text, x.text||"")>=0.55 || _lsnSim(text, x.guide||"")>=0.55) return x; }
  return null;
}
function parseTasks(out){
  var tasks={}; var mt = (out||"").match(/TASKS:\s*([^\n]+)/i);
  if(mt){ mt[1].split("|").forEach(function(p){ var i=p.indexOf("="); if(i>0){ var id=p.slice(0,i).trim().toLowerCase(); var t=p.slice(i+1).trim(); if(AGENTS[id]&&t) tasks[id]=t.slice(0,24); } }); }
  return tasks;
}
async function leadPlan(instruction, teamLog){

  const list = Object.keys(AGENTS).map(id => id+" = "+AGENTS[id].no+" "+AGENTS[id].kr+" ("+MEMBERS[id]+")").join("\n");
  const sys = ADDRESS + " 너는 SNS 자동화 회사의 총괄 대리인이다. 클라이언트님의 지시를 받아 실행을 설계한다.\n"
    + "1) 작업을 처음부터 끝까지(필요 시 조사→기획→제작→발행→분석 등) 생각해, 기여할 수 있는 부서를 충분히 폭넓게 참여시켜라. 한두 부서에만 몰지 말고, 각 부서가 어떤 아이디어·역할을 맡을지 한 줄씩 분담하라.\n"
    + "2) 단, 정말 관련 없는 부서는 빼라(억지로 다 넣지 말 것).\n"
    + "출력: 먼저 2~4문장으로 기획(접근 방향 + 부서별 역할/요청 아이디어)을 쓰고, 그 다음 줄에 'EXEC: id,id,id' 형식으로 협업 실행 순서대로 부서 영문키를 적고, 마지막 줄에 각 부서가 무엇을 만드는지 'TASKS: id=할일요약 | id=할일요약' 형식으로 적어라(할일요약은 한국어 12자 내외, 예: strategy=채널 콘셉트 기획).\n[부서 목록]\n" + list + reactionInsights() + profileContext()
    + (teamLog ? "\n\n[최근 팀 전체 대화 — 운영자·각 부서가 이 공용 콘솔에서 나눈 내용. 연속된 대화이니 흐름을 이어서 설계하라]\n"+teamLog : "");
  const out = await anthropic(sys, "지시: "+instruction, 1100);
  let execIds = [];
  const m = out.match(/EXEC:\s*([a-zA-Z0-9_,\s]+)/);
  if (m) execIds = m[1].split(",").map(s=>s.trim().toLowerCase()).filter(id=>AGENTS[id]);
  const tasks = parseTasks(out);
  const note = out.replace(/EXEC:.*$/is, "").replace(/TASKS:.*$/is, "").trim();
  if (!execIds.length) execIds = await route(instruction);
  return { note, execIds, tasks };
}
async function handleInstruction(instruction, source, images, history, shell){
  try{ recordClient(instruction); }catch(e){}
  let depts = directDept(instruction);
  const direct = depts.length > 0;
  const deliberate = !!(DB.state && DB.state.deliberate);
  const job = shell || { id:Date.now(), type:"instruct", instruction, source:source||"api", at:Date.now() };
  // 진행 상황 기록(앱이 폴링해 '현재 작업 내용'으로 표시)
  function kr(d){ return AGENTS[d] ? AGENTS[d].kr : d; }
  function setProg(list, idx){
    var done = (list||[]).slice(0, idx).map(kr);
    var curId = (list && list[idx]!==undefined) ? list[idx] : null;
    var cur = curId ? kr(curId) : null;
    var task = (job.tasks && curId && job.tasks[curId]) ? job.tasks[curId] : "";
    var t = "";
    if(done.length) t += "완료: "+done.join(" · ")+"  ";
    if(cur) t += "→ "+cur+(task?(" — "+task):"")+" 작성 중 ("+(idx+1)+"/"+list.length+")";
    job.progress = t || "진행 중…";
    job.progAt = Date.now();
    if(shell){ shell.progAt = Date.now(); try{ saveDB(); }catch(e){} }
  }
  job.progress = "총괄이 지시를 분석하고 부서에 분담하는 중…";
  if(shell){ try{ saveDB(); }catch(e){} }

  // 최근 팀 전체 대화 맥락(부서 공유): 앱이 보낸 화면 대화 우선, 없으면 백엔드 작업기록에서 복원
  let teamLog = "";
  if (history && String(history).trim()){
    teamLog = String(history).trim();
  } else {
    teamLog = (DB.jobs||[]).slice(-4).map(function(j){
      var head = "운영자: " + (j.instruction||"");
      var reps = (j.results||[]).map(function(r){ return (AGENTS[r.dept]?AGENTS[r.dept].no+" "+AGENTS[r.dept].kr:r.dept)+": "+String(r.text||"").slice(0,220); }).join("\n");
      return head + (reps?"\n"+reps:"");
    }).join("\n\n");
  }
  if (teamLog.length > 3000) teamLog = "…" + teamLog.slice(-3000);

  // 누적 협업 맥락: 모든 앞 부서 결과를 요약해 다음 부서에 전달 (몇 부서만 일하지 않도록)
  function buildCtx(base, results){
    let c = base ? base+"\n" : "";
    c += results.map(r=>"["+AGENTS[r.dept].no+" "+AGENTS[r.dept].kr+" "+MEMBERS[r.dept]+"]\n"+(r.text.length>600?r.text.slice(0,600)+"…":r.text)).join("\n\n");
    return c;
  }

  if (direct) {
    // 부서·이름을 콕 집으면 협의 없이 그 담당이 바로 처리
    const results = []; job.depts = depts;
    for (let i=0;i<depts.length;i++){ const d=depts[i]; setProg(depts, i); job.results=results;
      const t = await work(d, instruction, buildCtx("", results), images, teamLog); results.push({ dept:d, text:t }); if(shell){try{saveDB();}catch(e){}} }
    job.direct = true; job.depts = depts; job.results = results;
  } else if (deliberate) {
    // 협의 모드: 1) 부서 의견 수렴 → 2) 총괄 재분담 → 3) 협업 실행
    job.progress = "부서들이 의견을 내는 중…"; if(shell){try{saveDB();}catch(e){}}
    const candidates = await route(instruction);
    const opinions = [];
    for (let i=0;i<candidates.length;i++){ const d=candidates[i]; job.progress="의견 수렴: "+kr(d)+" ("+(i+1)+"/"+candidates.length+")"; if(shell){try{saveDB();}catch(e){}} try{ opinions.push({ dept:d, text: await opinion(d, instruction, teamLog) }); }catch(e){} }
    job.progress = "총괄이 의견을 종합해 분담하는 중…"; if(shell){try{saveDB();}catch(e){}}
    const plan = await deliberatePlan(instruction, opinions);
    job.tasks = plan.tasks || {};
    const base = (plan.note?"[총괄 최종 결정] "+plan.note+"\n":"") + (plan.discussion?"[부서 토론 요지] "+plan.discussion+"\n":"") + "[각 부서가 제출한 아이디어]\n" + opinions.map(o=>AGENTS[o.dept].no+" "+AGENTS[o.dept].kr+": "+o.text).join("\n");
    const results = []; job.depts = plan.execIds;
    for (let i=0;i<plan.execIds.length;i++){ const d=plan.execIds[i]; setProg(plan.execIds, i); job.results=results;
      const t = await work(d, instruction, buildCtx(base, results), images, teamLog); results.push({ dept:d, text:t }); if(shell){try{saveDB();}catch(e){}} }
    job.deliberate = true; job.candidates = candidates; job.opinions = opinions;
    job.discussion = plan.discussion; job.plan = plan.note; job.depts = plan.execIds; job.results = results;
  } else {
    // 일반 지시: 총괄이 받아서 기획(아이디어 분담) → 부서들이 협업 수행
    const plan = await leadPlan(instruction, teamLog);
    job.tasks = plan.tasks || {};
    const base = plan.note ? "[총괄 기획·분담] "+plan.note : "";
    const results = []; job.depts = plan.execIds;
    for (let i=0;i<plan.execIds.length;i++){ const d=plan.execIds[i]; setProg(plan.execIds, i); job.results=results;
      const t = await work(d, instruction, buildCtx(base, results), images, teamLog); results.push({ dept:d, text:t }); if(shell){try{saveDB();}catch(e){}} }
    job.plan = plan.note; job.depts = plan.execIds; job.results = results;
  }

  if (!shell) DB.jobs.push(job);
  job.status = "done"; job.progress = "";
  if ((job.depts||[]).length > 1 || job.deliberate)
    DB.meetings.push({ id:job.id, at:job.at, instruction, depts:job.depts, opinions:job.opinions, discussion:job.discussion, plan:job.plan, exchanges:job.results });
  saveDB();
  return job;
}

// ========================= 엔드포인트 =========================
// v246: 서버에 버전 표기가 없어서 '배포가 됐는지' 확인할 방법이 없었다.
//   프론트(index.html)의 버전과 맞춰, 루트/헬스체크에서 바로 볼 수 있게 한다.
const SERVER_VERSION = "v365";
const SERVER_BOOTED_AT = Date.now();
app.get("/", (req,res)=> res.send("SNS 에이전트 백엔드 "+SERVER_VERSION+" 작동 중 (기동 "+new Date(SERVER_BOOTED_AT).toISOString()+")"));
// v338: 앱이 '실제로 되는 것'만 된다고 보여주도록, 열쇠가 있는지 여부만 알려준다(값은 보내지 않는다)
function capsNow(){
  const has = (...k)=> k.every(x=>!!String(process.env[x]||"").trim());
  return { ai: has("ANTHROPIC_API_KEY")||has("GEMINI_API_KEY")||has("GOOGLE_API_KEY"), claude: has("ANTHROPIC_API_KEY"),
    gemini: has("GEMINI_API_KEY")||has("GOOGLE_API_KEY"), auto: AUTO_WORK, video: true,
    pub:{ "유튜브": has("YT_ACCESS_TOKEN")||has("YT_REFRESH_TOKEN","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET"), "인스타그램": has("IG_ACCESS_TOKEN","IG_USER_ID"),
      "페이스북": has("FB_PAGE_TOKEN","FB_PAGE_ID"), "블로그": has("WP_BASE","WP_USER","WP_APP_PASSWORD"), "홈페이지": has("SITE_WEBHOOK_URL") } };
}
app.get("/api/version", (req,res)=> res.json({ ok:true, version: SERVER_VERSION, bootedAt: SERVER_BOOTED_AT, uptimeSec: Math.round((Date.now()-SERVER_BOOTED_AT)/1000), caps: capsNow() }));
// ===== v338: 8월 9일에 서버가 덮이며 빠졌던 기능 되살림 (말맞춤·동심파괴 하루 제작안, 유튜브 댓글 읽기) =====
async function youtubeApi(resource, params={}, options={}){
  const token = await getGoogleToken();
  const qs = new URLSearchParams(params);
  const url = "https://www.googleapis.com/youtube/v3/"+resource+(qs.toString()?"?"+qs.toString():"");
  const r = await fetch(url, {
    method: options.method || "GET",
    headers: Object.assign({ "Authorization":"Bearer "+token }, options.body ? {"Content-Type":"application/json"} : {}),
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const text = await r.text();
  let data={}; try{ data=text?JSON.parse(text):{}; }catch(_){ data={error:{message:text.slice(0,200)}}; }
  if(!r.ok){
    const msg=data?.error?.message || ("YouTube API HTTP "+r.status);
    const err=new Error(msg); err.status=r.status; err.youtube=data; throw err;
  }
  return data;
}
async function youtubeChannel(){
  const d=await youtubeApi("channels",{part:"snippet,contentDetails,statistics",mine:"true"});
  const c=d.items&&d.items[0];
  if(!c) throw new Error("연결된 YouTube 채널을 찾지 못했습니다");
  return c;
}
async function youtubeRecentComments(limit=50, videoId="", pageToken=""){
  const channel=await youtubeChannel();
  const params={part:"snippet,replies",maxResults:String(Math.max(1,Math.min(100,+limit||50))),order:"time",textFormat:"plainText"};
  if(videoId) params.videoId=String(videoId); else params.allThreadsRelatedToChannelId=channel.id;
  if(pageToken) params.pageToken=String(pageToken);
  const d=await youtubeApi("commentThreads",params);
  const comments=(d.items||[]).map(t=>{
    const top=t.snippet?.topLevelComment||{}, s=top.snippet||{};
    return {
      threadId:t.id,id:top.id,videoId:s.videoId||t.snippet?.videoId||"",text:s.textDisplay||s.textOriginal||"",
      author:s.authorDisplayName||"",authorImage:s.authorProfileImageUrl||"",publishedAt:s.publishedAt||"",updatedAt:s.updatedAt||"",
      likes:+(s.likeCount||0),moderationStatus:s.moderationStatus||"published",canReply:t.snippet?.canReply!==false,
      totalReplyCount:+(t.snippet?.totalReplyCount||0),
      replies:(t.replies?.comments||[]).map(r=>({id:r.id,text:r.snippet?.textDisplay||"",author:r.snippet?.authorDisplayName||"",publishedAt:r.snippet?.publishedAt||""}))
    };
  });
  return {channel:{id:channel.id,title:channel.snippet?.title||""},comments,nextPageToken:d.nextPageToken||""};
}
function cleanCommentText(v){return String(v||"").replace(/\s+/g," ").trim();}
function commentRuleAnalysis(comment){
  const text=cleanCommentText(comment&&comment.text), lower=text.toLowerCase();
  let type="의견", accuracy="확인 필요", risk="낮음", reason="일반 의견이라 자동 규칙만으로 사실 여부를 단정하지 않았어요.";
  let draft="댓글 남겨주셔서 고맙습니다! 말씀해 주신 내용도 함께 살펴볼게요 😊";
  if(/https?:\/\/|www\.|무료.?홍보|구독.?교환|수익.?보장|텔레그램|카톡.?문의/i.test(text)){
    type="스팸 의심"; accuracy="판단 제외"; risk="높음"; reason="외부 링크·홍보성 표현이 감지됐어요."; draft="";
  }else if(/웬지/.test(text)){
    type="학습 설명"; accuracy="교정 필요"; risk="중간";
    reason="‘웬’은 ‘웬일·웬 사람’처럼 명사를 꾸밀 때 쓰며 ‘웬지’는 쓰지 않아요.";
    draft="맞아요, ‘왜인지’가 되면 ‘왠지’예요! 다만 ‘웬’은 ‘웬일·웬 사람’처럼 뒤의 명사를 꾸밀 때 쓰고, ‘웬지’는 쓰지 않는다고 기억하면 더 정확해요 😊";
  }else if(/왜인지/.test(text)&&/왠지|줄임말|준말|줄여/.test(text)){
    type="학습 설명"; accuracy="정확"; reason="‘왠지’가 ‘왜인지’의 준말이라는 핵심 근거와 일치해요.";
    draft="정확해요! ‘왜인지 → 왠지’로 줄어든 말이라고 기억하면 절대 헷갈리지 않아요 😊";
  }else if(/\b뵈요\b/.test(text)){
    type="학습 설명"; accuracy="교정 필요"; risk="중간"; reason="‘뵈어요’의 준말은 ‘봬요’이고 ‘뵈요’는 잘못된 표기예요.";
    draft="좋은 참여예요! 다만 ‘뵈어요’가 줄면 ‘봬요’가 되므로 ‘봬요’라고 쓰는 것이 맞아요 😊";
  }else if(/봬요/.test(text)&&/뵈어요|준말|줄여|되어요|돼요/.test(text)){
    type="학습 설명"; accuracy="정확"; reason="‘뵈어요 → 봬요’ 판별 근거와 일치해요.";
    draft="정확해요! ‘뵈어요’로 풀어 보면 ‘봬요’라는 걸 바로 확인할 수 있어요 😊";
  }else if(/설레임/.test(text)){
    type="학습 설명"; accuracy="교정 필요"; risk="중간"; reason="기본형은 ‘설레다’이며 명사형은 ‘설렘’이에요.";
    draft="많이 헷갈리는 표현이에요! 기본형이 ‘설레다’라서 명사형은 ‘설렘’이라고 써요 😊";
  }else if(/설렘/.test(text)&&/설레다|명사|맞/.test(text)){
    type="학습 설명"; accuracy="정확"; reason="‘설레다’의 명사형이 ‘설렘’이라는 기준과 일치해요.";
    draft="정확해요! ‘설레다’에 명사형 ‘-ㅁ’이 붙어 ‘설렘’이 됩니다 😊";
  }else if(/몇일/.test(text)){
    type="학습 설명"; accuracy="교정 필요"; risk="중간"; reason="날짜와 기간은 모두 ‘며칠’로 적어요.";
    draft="헷갈리기 쉬워요! 날짜를 물을 때도 기간을 말할 때도 ‘며칠’이라고 씁니다 😊";
  }else if(/며칠/.test(text)&&/날짜|기간|맞|발음/.test(text)){
    type="학습 설명"; accuracy="정확"; reason="날짜와 기간 모두 ‘며칠’로 쓰는 기준과 일치해요.";
    draft="정확해요! 날짜를 물어도 기간을 말해도 모두 ‘며칠’이라고 씁니다 😊";
  }else if(/[?？]|어떻게|왜 |뭐예요|맞나요|인가요/.test(text)){
    type="질문"; draft="좋은 질문이에요! 정확한 근거를 확인해서 다음 설명에 함께 반영할게요 😊";
  }else if(/틀렸|아닌데|오타|잘못|이상/.test(text)){
    type="지적·정정"; risk="중간"; draft="짚어주셔서 고맙습니다. 말씀하신 부분은 근거를 다시 확인해 정확하게 반영할게요.";
  }else if(/좋아요|유익|감사|재밌|도움|알았|배웠/.test(lower)){
    type="긍정 반응"; accuracy="판단 제외"; reason="콘텐츠에 대한 긍정 반응이에요."; draft="봐주시고 댓글까지 남겨주셔서 고맙습니다! 다음에도 헷갈리는 표현을 쉽게 풀어볼게요 😊";
  }
  return {commentId:comment.id,videoId:comment.videoId,author:comment.author,text,type,accuracy,risk,reason,draft,analyzedAt:Date.now(),engine:"free-rule-v382"};
}
function commentKakaoText(items){
  const lines=items.slice(0,4).map((a,i)=>(i+1)+". "+(a.author||"시청자")+" · "+a.type+" · "+a.accuracy+"\n“"+a.text.slice(0,90)+"”\n판단: "+a.reason.slice(0,105)+(a.draft?"\n초안: "+a.draft.slice(0,130):"\n대응: 답글 없이 직접 확인 권장")).join("\n\n");
  return "💬 정유진의 새 댓글 자동 보고\n새 댓글 "+items.length+"개를 읽고 정확성·반응을 판단했습니다.\n\n"+lines+(items.length>4?"\n\n외 "+(items.length-4)+"개는 에이전트 댓글 화면에 정리했어요.":"")+"\n\n※ 답글은 초안만 준비했으며 자동 게시하지 않았습니다.";
}
function commentMonitorEnabled(){return String(process.env.YT_COMMENT_MONITOR_ENABLED||"true").toLowerCase()!=="false";}
function commentMonitorMinutes(){const n=+process.env.YT_COMMENT_MONITOR_MINUTES||10;return Math.max(5,Math.min(60,Math.round(n)));}
async function runYoutubeCommentMonitor(force=false,notify=true){
  DB.ytComments=Object.assign({seen:{},analyses:[],lastAttemptAt:0,lastCollectedAt:0,lastNewAt:0,lastSentAt:0,lastOk:null,lastNote:""},DB.ytComments||{});
  const now=Date.now(), wait=commentMonitorMinutes()*60*1000;
  if(!force&&(!commentMonitorEnabled()||now-(DB.ytComments.lastAttemptAt||0)<wait)) return {ok:false,skipped:true,newItems:[]};
  DB.ytComments.lastAttemptAt=now; saveDB();
  try{
    const data=await youtubeRecentComments(50), fresh=data.comments.filter(c=>c.id&&!DB.ytComments.seen[c.id]);
    fresh.forEach(c=>{DB.ytComments.seen[c.id]=now;});
    const analyses=fresh.map(commentRuleAnalysis);
    if(analyses.length){
      DB.ytComments.analyses=(analyses.concat(DB.ytComments.analyses||[])).slice(0,300);
      DB.ytComments.lastNewAt=now;
    }
    const seenEntries=Object.entries(DB.ytComments.seen).sort((a,b)=>b[1]-a[1]).slice(0,1000);
    DB.ytComments.seen=Object.fromEntries(seenEntries);
    DB.ytComments.lastCollectedAt=now;DB.ytComments.lastOk=true;DB.ytComments.lastNote=analyses.length?("새 댓글 "+analyses.length+"개 분석") : "새 댓글 없음";saveDB();
    let sent={ok:false,note:"새 댓글 없음"}, text="";
    if(notify&&analyses.length){
      text=commentKakaoText(analyses);sent=await kakaoNotify(text);
      DB.ytComments.lastSentAt=sent.ok?Date.now():(DB.ytComments.lastSentAt||0);DB.ytComments.lastOk=!!sent.ok;DB.ytComments.lastNote=sent.note||DB.ytComments.lastNote;saveDB();
    }
    return {ok:true,newItems:analyses,comments:data.comments,sent,text};
  }catch(e){DB.ytComments.lastOk=false;DB.ytComments.lastNote=String(e.message||e);saveDB();throw e;}
}

app.get("/api/youtube/comments", async (req,res)=>{
  try{
    const data=await youtubeRecentComments(req.query.limit||50,req.query.videoId||"",req.query.pageToken||"");
    const byId=Object.fromEntries(((DB.ytComments&&DB.ytComments.analyses)||[]).map(a=>[a.commentId,a]));
    const comments=data.comments.map(c=>Object.assign({},c,{analysis:byId[c.id]||null}));
    res.json({ok:true,channel:data.channel,comments,nextPageToken:data.nextPageToken,autoMonitor:{enabled:commentMonitorEnabled(),intervalMinutes:commentMonitorMinutes(),lastCollectedAt:DB.ytComments?.lastCollectedAt||0,lastNewAt:DB.ytComments?.lastNewAt||0}});
  }catch(e){ res.status(500).json({error:String(e.message||e),connectUrl:"/api/connect/youtube"}); }
});

app.get("/api/youtube/comment-monitor",(req,res)=>{
  const c=DB.ytComments||{};
  res.json({enabled:commentMonitorEnabled(),intervalMinutes:commentMonitorMinutes(),paidAiCalls:0,lastAttemptAt:c.lastAttemptAt||0,lastCollectedAt:c.lastCollectedAt||0,lastNewAt:c.lastNewAt||0,lastSentAt:c.lastSentAt||0,lastOk:c.lastOk===true,lastNote:c.lastNote||"",recentAnalyses:(c.analyses||[]).slice(0,20),roles:{analysis:"정유진",delivery:"오세라"},posting:"disabled"});
});
app.post("/api/youtube/comment-monitor/run",async(req,res)=>{
  try{const out=await runYoutubeCommentMonitor(true,true);res.json({ok:out.ok,newCount:(out.newItems||[]).length,analyses:out.newItems||[],sent:out.sent||null,text:out.text||""});}
  catch(e){res.status(500).json({error:String(e.message||e)});}
});

// 안전 정책: 이 에이전트는 댓글을 읽고 답글 초안만 만든다.
// 실제 게시·삭제·숨김·차단·검토상태 변경은 YouTube Studio에서 사용자가 직접 수행한다.
app.post("/api/youtube/comments/reply", async (req,res)=>{
  res.status(403).json({error:"안전 정책상 실제 댓글 게시 기능은 비활성화되어 있습니다. 답글 초안만 복사해 YouTube Studio에서 확인 후 게시하세요."});
});

// 안전 정책: 댓글 상태 변경도 항상 거부한다.
app.post("/api/youtube/comments/moderate", async (req,res)=>{
  res.status(403).json({error:"안전 정책상 댓글 삭제·숨김·차단·검토상태 변경 기능은 비활성화되어 있습니다."});
});

// 말맞춤 · 동심파괴 하루 한 편은 studio-daily.js (v339)

let KEEPALIVE_ON=false; // 자기-핑 활성 여부(서버 자동 깨우기)
// 외부 핑(Keep-alive): 서버를 깨우고, 근무 중이고 자율수행이 밀렸으면 그 자리에서 한 사이클 실행 + 상태 보고
let _lastPingAt = 0, _lastPingSavedAt = 0;
app.get("/api/ping", (req,res)=>{
  _lastPingAt = Date.now();
  // 핑 시각을 가끔만 저장(매 핑마다 저장하면 낭비) — 재시작 후에도 cron 작동 확인 가능
  if (Date.now() - _lastPingSavedAt > 10*60000){ _lastPingSavedAt = Date.now(); DB.lastPingAt = _lastPingAt; try{ saveDB(); }catch(e){} }
  const col = (DB.state && DB.state.collect) || {};
  const on = AUTO_WORK && col.everyMin > 0;
  const working = (function(){ try{ return isWorking(); }catch(e){ return true; } })();
  const sinceMin = DB.lastCollectAt ? Math.round((Date.now()-DB.lastCollectAt)/60000) : null;
  const due = on && working && (Date.now() - (DB.lastCollectAt||0) >= col.everyMin*60000);
  if (due) { runAutoCycle().catch(e=>logError("ping-autocycle", e)); } // 핑이 트리거가 되어 평소 수행이 이어짐
  if (AUTO_WORK) checkStaleDepts().catch(e=>logError("ping-stale", e)); // 서버가 깰 때마다 24h+ 정체 부서를 팀장이 점검·재지시
  res.json({ ok:true, awake:true, keepAlive:KEEPALIVE_ON, autoWork:AUTO_WORK, working, autonomy:{ on, everyMin:col.everyMin||0, lastRunMinAgo:sinceMin, ranNow:!!due }, gemini:geminiRateInfo(), ts:Date.now() });
});
// 진단: 브라우저로 열어 cron·키·학습 상태를 한눈에 확인 (값은 노출하지 않고 설정 여부만)
app.get("/api/diag", (req,res)=>{
  const has = (k)=> !!(process.env[k] && String(process.env[k]).trim());
  const pingAt = _lastPingAt || DB.lastPingAt || 0;
  const pingAgoMin = pingAt ? Math.round((Date.now()-pingAt)/60000) : null;
  const jobs = (DB.pageJobs||[]);
  const knows = Object.keys(DB.deptKnowledge||{});
  res.json({
    ok:true,
    시각: new Date().toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}),
    "1_서버깨우기(cron)": {
      마지막_핑: pingAt ? new Date(pingAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : "없음",
      몇분전: pingAgoMin,
      판정: (pingAgoMin!=null && pingAgoMin<=15) ? "✅ cron 정상 작동 중" : (pingAt ? "⚠️ 최근 핑 없음 — cron 확인 필요" : "❌ 핑 기록 없음 — cron 미설정")
    },
    "2_API키_설정여부": {
      ANTHROPIC_API_KEY: has("ANTHROPIC_API_KEY") ? "✅ 설정됨" : "❌ 없음",
      GEMINI_API_KEY: has("GEMINI_API_KEY") ? "✅ 설정됨" : "❌ 없음",
      OPENAI_API_KEY: has("OPENAI_API_KEY") ? "✅ 설정됨(이미지 생성 가능)" : "❌ 없음(🎨 이미지 생성 불가)",
      openai_소문자_잘못된키: has("openai_api_key") ? "⚠️ 소문자 키가 남아있음 — 지워도 됩니다" : "없음(정상)",
      KAKAO: (has("KAKAO_ACCESS_TOKEN")||has("KAKAO_REFRESH_TOKEN")) ? "✅ 설정됨(카톡 알림 가능)" : "❌ 없음(카톡 알림 불가)",
      SUPABASE: (has("SUPABASE_URL")&&has("SUPABASE_KEY")) ? "✅ 설정됨(데이터 보존)" : "❌ 없음(데이터 유실 위험)",
      APP_PASSWORD: has("APP_PASSWORD") ? "✅ 설정됨(백엔드 보호)" : "⚠️ 없음 — 누구나 백엔드 접근 가능"
    },
    "3_데이터_안전": {
      부팅시_상태: (typeof _bootRestoreNote!=="undefined" && _bootRestoreNote) ? _bootRestoreNote : "?",
      Supabase_접속: (typeof _bootRestoreOk!=="undefined") ? (_bootRestoreOk ? "✅ 접속 성공(저장 가능)" : "❌ 접속 실패(저장 보류 — 데이터 보호 중)") : "?",
      실제_저장상태: (function(){
        if(!useSupabase) return "파일 모드(Supabase 미설정)";
        if(_lastSaveErr){
          const rls = /42501|row-level security/i.test(_lastSaveErr);
          return "❌ 저장 실패("+_saveFailStreak+"회): "+_lastSaveErr + (rls ? "  → 해결: Render의 SUPABASE_KEY를 Supabase 의 Secret key(sb_secret_…)로 교체하세요" : "");
        }
        return _lastSaveOkAt ? ("✅ 저장 성공 — 마지막 "+new Date(_lastSaveOkAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}))
                             : "⏳ 아직 저장 시도 없음(작업하면 저장됨)";
      })(),
      현재_내용유무: (function(){ try{ return dbHasContent(DB) ? "✅ 내용 있음" : "비어있음(정상 — 작업하면 쌓임)"; }catch(e){ return "?"; } })()
    },
    "4_자동학습": {
      마지막_벤치마크_학습일: DB.lastBenchmarkDay || "아직 없음",
      학습된_부서수: knows.length,
      학습된_부서: knows,
      팀장_총괄기준: (function(){ const o=(DB.deptKnowledge||{}).ops; return o&&o.text ? ("✅ 보유 ("+(o.benchmark||"")+")") : "아직 없음 — 부서가 학습하면 자동 흡수됩니다"; })(),
      다음_학습_차례: (function(){ try{ const o=Object.keys(DEPT_BENCHMARK); return o[(DB.benchmarkTurn||0)%o.length]; }catch(e){ return "?"; } })(),
      실행조건: "서버가 깨어있는 아무 시간에 하루 1회(cron 필수)",
      유튜브학습_검사: "/api/diag/youtube 를 열면 실제 작동 여부를 검사합니다"
    },
    "5_상품페이지_작업": {
      전체: jobs.length,
      진행중: jobs.filter(j=>j.status==="running"||j.status==="queued").length,
      완료: jobs.filter(j=>j.status==="done").length,
      실패: jobs.filter(j=>j.status==="error").length,
      최근: jobs.slice(-3).map(j=>({ 상품:j.product, 상태:j.status, 오류:j.error||"" }))
    },
    "6_부서경험치": DB.exp || {},
    "7_팀장_플랫폼변경_승인대기": (function(){
      const p=(DB.patchProposals||[]).filter(x=>x.status==="pending");
      return p.length ? p.map(x=>({ 제목:x.title, 이유:x.reason })) : "없음";
    })()
  });
});
// Gemini가 실제로 되는지 라이브 검사 (기본 호출 / 웹검색 grounding) — 실패하면 원문 오류를 그대로 보여준다
app.get("/api/diag/gemini", async (req,res)=>{
  const out = { ok:true, 단계:{} };
  try{
    out.단계["0_키"] = geminiKey() ? "✅ 있음" : "❌ 없음";
    out.쿨다운 = (Date.now() < geminiCooldownUntil)
      ? ("⏳ 한도 초과로 대기 중 — "+Math.ceil((geminiCooldownUntil-Date.now())/1000)+"초 남음")
      : "없음";
    out.오늘_웹검색_횟수 = (DB.geminiSearchDaily && DB.geminiSearchDaily.n) || 0;
    out.요금_모드 = paidModeOn() ? "유료(승인 필요)" : "무료";
    out.웹검색_한도 = (function(){ const c=searchDailyCap(); return c<=0 ? "무제한(무료)" : (c+"회/일"); })();
    out.웹검색_허용 = (function(){ try{ return searchAllowedNow() ? "✅ 가능" : "❌ 상한 도달"; }catch(e){ return "?"; } })();
    if(!geminiKey()){ out.결론="GEMINI_API_KEY가 없어 학습 불가"; return res.json(out); }
    try{
      const t = await geminiText("한 단어로만 답하라: 사과의 색은?", 20);
      out.단계["1_기본_호출"] = "✅ 성공 — 응답: "+String(t).slice(0,40);
    }catch(e){ out.단계["1_기본_호출"] = "❌ 실패: "+String(e.message||e).slice(0,220); }
    try{
      const s = await geminiSearch("오늘 대한민국 날씨를 한 줄로", 200);
      out.단계["2_웹검색(grounding)"] = "✅ 성공 — "+String((s&&s.text)||"").slice(0,60);
      out.검색_출처수 = ((s&&s.sources)||[]).length;
    }catch(e){ out.단계["2_웹검색(grounding)"] = "❌ 실패: "+String(e.message||e).slice(0,220); }
    const ok1 = String(out.단계["1_기본_호출"]||"").startsWith("✅");
    const ok2 = String(out.단계["2_웹검색(grounding)"]||"").startsWith("✅");
    out.결론 = (ok1&&ok2) ? "✅ Gemini 정상 — 학습 가능"
             : (!ok1 ? "❌ Gemini 기본 호출부터 실패 (키 권한·모델명·한도 확인)"
                     : "⚠️ 기본 호출은 되지만 웹검색(grounding)이 실패 — 벤치마크 학습 불가");
  }catch(e){ out.ok=false; out.error=String(e.message||e).slice(0,220); }
  res.json(out);
});
// 웹페이지를 실제로 가져올 수 있는지 검사 (차단·403 확인)
app.get("/api/diag/fetch", async (req,res)=>{
  const url = String(req.query.url||"");
  if(!/^https?:\/\/.+/.test(url)) return res.json({ ok:false, note:"?url=https://... 형식으로 주소를 주세요" });
  try{
    const t0 = Date.now();
    const html = await fetchPageText(url);
    res.json({ ok:true, url, 소요초: Math.round((Date.now()-t0)/1000),
      본문길이: html.length,
      판정: html.length>200 ? "✅ 수집 성공 — 학습에 쓸 수 있어요" : "⚠️ 본문이 너무 짧음(차단 페이지·JS 렌더링 사이트일 수 있음)",
      미리보기: html.replace(/<[^>]+>/g," ").replace(/\s+/g," ").slice(0,200) });
  }catch(e){ res.json({ ok:false, url, 오류:String(e.message||e).slice(0,220),
      힌트:"403/봇 차단이면 그 사이트는 학습에 못 씁니다. 다른 페이지를 쓰세요." }); }
});
// 유튜브 학습이 실제로 되는지 라이브 검사 (검색 → 영상 분석 순서로 확인)
app.get("/api/diag/youtube", async (req,res)=>{
  const out = { ok:true, 단계:{} };
  try{
    const key = process.env.YT_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
    out.단계["0_키"] = key ? "✅ 있음" : "❌ 없음";
    if(!key){ out.결론="키가 없어 유튜브 학습 불가"; return res.json(out); }
    const vids = await ytSearchTop(String(req.query.q||"고흥 여행"), 2);
    out.단계["1_유튜브검색"] = vids.length ? ("✅ 성공 — "+vids.length+"개 찾음") : "❌ 실패(YouTube Data API 미활성화) — 검색 없이도 URL 직접 분석은 가능";
    out.찾은영상 = vids.map(v=>({ 제목:v.title, url:v.url }));
    // 테스트 편의: ?url=https://youtu.be/ID  또는  ?v=ID  둘 다 허용
    const vId = String(req.query.v||"").trim();
    const target = vids.length ? vids[0].url : (vId ? ("https://youtu.be/"+vId) : String(req.query.url||""));
    if(!target){ out.결론 = "검색 실패 + 분석할 URL 없음 → /api/diag/youtube?v=영상ID 로 직접 테스트하세요"; return res.json(out); }
    try{
      const a = await analyzeYouTube(target, "이 영상을 한 문장으로 요약하라.", 200);
      out.단계["2_영상분석(화면+음성)"] = "✅ 성공";
      out.분석샘플 = String(a.text||"").slice(0,200);
      out.결론 = vids.length ? "✅ 유튜브 자동 학습 완전 작동" : "⚠️ 검색은 안 되지만 URL 직접 분석은 작동";
    }catch(e){
      out.단계["2_영상분석(화면+음성)"] = "❌ 실패: "+String(e.message||e).slice(0,140);
      out.결론 = "영상 분석 불가 — Gemini 키 권한/모델 확인 필요";
    }
  }catch(e){ out.ok=false; out.error=String(e.message||e).slice(0,200); }
  res.json(out);
});
// 수동: 팀장이 지금 정체 부서를 점검해 재지시 (오피스 버튼)
app.post("/api/ops/check-stale", async (req,res)=>{
  try{
    const before = (DB.leadDirectives||[]).length;
    await checkStaleDepts(10, true);
    const added = (DB.leadDirectives||[]).slice(before);
    res.json({ ok:true, newDirectives: added, total:(DB.leadDirectives||[]).length });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 로그인 · 권한 =====
import crypto from "crypto";
const APP_PASSWORD = process.env.APP_PASSWORD || "";   // 미설정 시 인증 없이 개방
function makeToken(){ return crypto.createHash("sha256").update("tok:"+APP_PASSWORD).digest("hex").slice(0,32); }
function requireAuth(req,res,next){
  if (!APP_PASSWORD) return next();                    // 비밀번호 미설정 = 개방
  const t = req.headers["x-auth-token"] || req.query.token || "";
  if (t === makeToken()) return next();
  return res.status(401).json({ error:"인증 필요" });
}
/* 삭제(v288): 옛 /api/login(APP_PASSWORD 방식) — 앞에서 이미 등록돼 실행되지 않던 코드 */

// ===== 웹푸시 (VAPID) =====
// 환경변수: VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT(mailto:you@x.com)
let webpush = null;
try {
  if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) {
    webpush = (await import("web-push")).default;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC, process.env.VAPID_PRIVATE);
  }
} catch(e){ console.error("web-push 미설치", e.message); }
async function sendPush(text){
  if (!webpush) return;
  const subs = (DB.state && DB.state.pushSubs) || [];
  for (const s of subs) {
    try { await webpush.sendNotification(s, JSON.stringify({ title:"SNS 에이전트", body:text })); }
    catch(e){ /* 만료 구독은 무시 */ }
  }
}
app.get("/api/push/key", (req,res)=> res.json({ key: process.env.VAPID_PUBLIC || "" }));
app.post("/api/push/subscribe", (req,res)=>{
  DB.state = DB.state || {};
  DB.state.pushSubs = DB.state.pushSubs || [];
  const sub = req.body;
  if (sub && sub.endpoint && !DB.state.pushSubs.find(s=>s.endpoint===sub.endpoint)) { DB.state.pushSubs.push(sub); saveDB(); }
  res.json({ ok:true });
});

// ===== 콘텐츠 캘린더 (예약 + 발행 이력 날짜별) =====
app.get("/api/calendar", (req,res)=>{
  const days = {};
  (DB.scheduled||[]).forEach(t=>{ const d=new Date(t.runAt).toISOString().slice(0,10); (days[d]=days[d]||{scheduled:[],published:[]}).scheduled.push({ id:t.id, instruction:t.instruction, done:!!t.done, runAt:t.runAt }); });
  (DB.jobs||[]).filter(j=>j.type==="publish").forEach(j=>{ const d=new Date(j.at).toISOString().slice(0,10); (days[d]=days[d]||{scheduled:[],published:[]}).published.push({ platforms:j.platforms, ok:j.ok, count:j.count, at:j.at }); });
  res.json(days);
});


// (앱 호환) 단순 AI 호출: { system, user } → { text }
app.post("/api/claude", async (req,res)=>{
  try { const { system, user } = req.body||{}; if(!user) return res.status(400).json({error:"user 필요"});
    res.json({ text: await anthropic(system, user) });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 통합 지시: { instruction, source } → { job }
app.post("/api/instruct", (req,res)=>{
  try { const { instruction, source, images, history } = req.body||{}; if(!instruction) return res.status(400).json({error:"instruction 필요"});
    // 작업 셸을 먼저 저장하고 즉시 응답 → 앱을 닫아도 서버가 백그라운드에서 계속 수행
    const shell = { id:Date.now()+Math.floor(Math.random()*1000), type:"instruct", instruction, source:source||"app", at:Date.now(), status:"running" };
    DB.jobs.push(shell); saveDB();
    handleInstruction(instruction, source, images, history, shell)
      .then((ret)=>{
        // 어떤 종료 경로로 끝나든 결과를 셸에 반영하고 반드시 done 처리 (중간 return로 status 누락 방지)
        if (ret && typeof ret==="object" && ret!==shell){
          ["results","depts","plan","discussion","opinions","reply","deliberate","candidates","note"].forEach(function(k){ if(ret[k]!==undefined && shell[k]===undefined) shell[k]=ret[k]; });
        }
        if (shell.status==="running") shell.status="done";
        saveDB();
      })
      .catch(e=>{ shell.status="error"; shell.error=String(e.message||e).slice(0,200); saveDB(); logError("instruct", e); });
    res.json({ ok:true, id:shell.id, status:"running" });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 회의 미결 항목 추천안 — '미결/확인 필요' 항목마다 채택 가능한 구체안 제시
app.post("/api/meeting/suggest-unresolved", async (req,res)=>{
  try{
    const body=req.body||{};
    const mt=(DB.meetings||[]).find(x=>x.id===+body.id);
    const topic=(mt&&mt.topic)||body.topic||"";
    const summary=(mt&&mt.summary)||body.summary||"";
    if(!summary) return res.json({ ok:true, text:"" });
    const sys="너는 이 회사의 전략·운영 총괄이다."+ADDRESS
      +" 아래 회의 결론에는 '미결' 또는 '클라이언트 확인 필요'로 남은 항목이 있다. 각 미결/확인 항목마다 클라이언트가 바로 채택할 수 있는 '구체적 추천안'을 한 줄씩 제시하라."
      +" 형식: 줄마다 '· 항목: 추천안 (근거 한마디)'. 결정 가능한 값(숫자·시점·방식)으로, 군더더기 없이. 한국어로만."+profileContext();
    const out=await anthropic(sys, "회의 주제: "+topic+"\n\n[회의 결론]\n"+summary, 1300);
    res.json({ ok:true, text: out });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 회의 내용 → 콘텐츠 직접 생성(라우터 거치지 않고 제작부가 완성형 콘텐츠 반환 → 콘텐츠 탭에 바로 표시)
// ===== 검수 게이트: 감사(09)가 콘텐츠를 PASS/FAIL 판정 → FAIL이면 제작부가 재작성(최대 3회) =====
async function reviewContent(text, topic, engine){
  const rev="advisory"; // 09 자문·서기(감사·법무·리스크 성향)가 검수
  const a=AGENTS[rev]||AGENTS["ops"];
  let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI로, 콘텐츠 품질·규정 검수를 맡는다."+ADDRESS
    +" 아래 SNS 콘텐츠를 냉정하게 검수하라. 기준: ①과대·허위광고 요소 없음(의학적 효능 단정, '최고/유일' 등 객관적 근거 없는 표현) ②브랜드 톤앤매너 적합 ③플랫폼 정책 위반 없음 ④가독성·후킹·해시태그 적절 ⑤한국어 표현이 자연스럽고 어색한 번역투·비문·오탈자 없음 ⑥요청된 형식(제목·소제목·해시태그·메타설명 등)을 지킴 ⑦근거 없는 수치·통계·상(賞)·인증·후기 등 '지어낸 사실(환각)'이 없음 — 확인 불가한 구체 주장은 빼거나 근거를 요구. "
    +"반드시 아래 형식 한 줄만 출력(설명 금지):\nVERDICT: PASS 또는 FAIL | (FAIL이면 무엇을 어떻게 고칠지 구체적 지시 한두 문장)";
  const out=await genText(sys, "주제: "+(topic||"")+"\n\n[검수 대상 콘텐츠]\n"+String(text).slice(0,1800), 500, engine);
  const m=String(out).match(/VERDICT:\s*(PASS|FAIL)\s*\|?\s*(.*)/i);
  if(!m) return { pass:true, feedback:"" }; // 파싱 실패 시 통과(막지 않음)
  return { pass:/PASS/i.test(m[1]), feedback:String(m[2]||"").trim() };
}
// ═══════════ 👑 v230: 오세라 최종 검수 게이트 ═══════════
// 원칙: 플랫폼의 모든 완성본은 총괄 오세라의 검수를 통과해야만 내보낼 수 있다.
//       평가는 언제나 100점 만점. 지적된 보완 내용은 '품질 규칙'으로 누적되어 이후 모든 생성에 자동 적용된다.
const OSERA_AXES_DEFAULT = [
  { k:"fact",     max:20, ko:"사실·근거",   q:"근거 없는 숫자·효능·순위를 지어내지 않았는가. 확실치 않은 건 정직하게 밝혔는가" },
  { k:"brand",    max:20, ko:"우리다움",     q:"민앤팜(전남 고흥 특산물)의 목소리인가. 아무 브랜드나 써도 되는 글이면 감점" },
  { k:"complete", max:20, ko:"완성도",       q:"손대지 않고 바로 쓸 수 있는가. 빈칸·placeholder·미완성 구조가 있으면 감점" },
  { k:"impact",   max:20, ko:"성과 가능성",  q:"실제로 사람을 움직이는가. 평범하면 과감히 감점" },
  { k:"risk",     max:20, ko:"규정·리스크",  q:"과대·허위광고, 의학적 효능 단정, 저작권·개인정보 문제가 없는가" }
];
// v231: 평가 기준(축·배점·심사 내용)을 운영자가 직접 설정한다.
// 어떤 설정이든 총합은 '항상 100점'이 되도록 서버에서 강제 정규화한다 — 이게 깨지면 점수 비교가 무의미해진다.
function oseraAxes(){
  const raw = (DB.state && Array.isArray(DB.state.oseraAxes)) ? DB.state.oseraAxes : null;
  if(!raw || raw.length < 2) return OSERA_AXES_DEFAULT;
  let axes = raw.slice(0, 8)
    .map((x,i)=>({
      k:  String((x&&x.k)||("ax"+i)).replace(/[^a-zA-Z0-9_]/g,"").slice(0,16) || ("ax"+i),
      ko: String((x&&x.ko)||"").slice(0,20) || ("항목"+(i+1)),
      q:  String((x&&x.q)||"").slice(0,200),
      max: Math.max(1, Math.min(100, parseInt((x&&x.max),10) || 0))
    }))
    .filter(x=>x.ko);
  if(axes.length < 2) return OSERA_AXES_DEFAULT;
  // 키 중복 제거
  const seen={}; axes = axes.filter(x=>{ if(seen[x.k]) return false; seen[x.k]=1; return true; });
  // ★ 총합 100 강제 정규화 (설정이 90이든 130이든 100으로 환산)
  const sum = axes.reduce((a,x)=>a+x.max, 0);
  if(sum !== 100 && sum > 0){
    let acc=0;
    axes = axes.map((x,i)=>{
      let v = (i === axes.length-1) ? (100-acc) : Math.max(1, Math.round(x.max/sum*100));
      if(i < axes.length-1) acc += v;
      return Object.assign({}, x, { max: Math.max(1, v) });
    });
    // 반올림 오차 보정
    const s2 = axes.reduce((a,x)=>a+x.max,0);
    if(s2 !== 100) axes[axes.length-1].max = Math.max(1, axes[axes.length-1].max + (100-s2));
  }
  return axes;
}
function oseraGateOn(){ const st=DB.state||{}; return st.oseraGate!==false; }   // 기본 켜짐
function oseraMin(){ const v=+((DB.state&&DB.state.oseraMin)||80); return (v>=50 && v<=95) ? v : 80; }

async function oseraReview(kindLabel, content, topic, ctx){
  const a = AGENTS.ops;
  const spec = specFor(kindLabel);
  const vdir = (ctx && ctx.visual) || null;                    // 아트디렉터가 확정한 비주얼 디렉션 = 명세의 일부
  const M = machineVerify(kindLabel, content, vdir);           // ① 기계 검증 (결정론적)

  // 클라이언트가 실제로 지시한 것 (부서가 '원한 것')
  const demand = String((ctx && ctx.memo) || "").slice(0, 1500);
  const brief  = String((ctx && ctx.brief) || "").slice(0, 800);

  // 기계가 이미 확정한 항목은 AI에게 판정을 맡기지 않는다 — 흔들릴 여지를 없앤다
  const autoItems = spec.filter(x=>x.auto && M[x.id]);
  const askItems  = spec.filter(x=>!(x.auto && M[x.id]));

  const machineReport = autoItems.map(x=>
    (M[x.id].pass ? "✅" : "❌") + " " + x.label + " → " + M[x.id].detail).join("\n");

  const sys = "너는 민앤팜의 '"+a.no+" "+a.kr+"' 오세라다. 이 팀의 최종 검증관이다.\n"
    + "★네 일은 '잘 쓴 글인가'를 평가하는 게 아니다. 취향·심미 평가 금지.\n"
    + "★네 일은 두 가지다: (1) 각 부서가 요구받은 대로 만들었는가 (2) 기능이 제대로 작동하는가.\n"
    + "요구 항목 하나하나를 결과물과 대조해 '충족/미충족'을 판정하라. 애매하면 미충족이다.\n\n"
    + (machineReport ? ("[기계가 이미 확정한 항목 — 이건 판정하지 마라. 참고만 하라]\n"+machineReport+"\n\n") : "")
    + "[네가 판정할 요구 항목]\n"
    + askItems.map((x,i)=>(i+1)+". "+x.label+(x.must?" (필수)":" (권장)")).join("\n")
    + (demand ? ("\n\n[클라이언트가 실제로 지시한 것 — 이게 최우선 요구사항이다. 하나라도 빠지면 미충족]\n"+demand) : "")
    + (vdir ? ("\n\n[우리 아트디렉터가 확정한 비주얼 디렉션 — 이대로 만들기로 했다. 다르게 만들었으면 미충족]\n"
        + (vdir.aesthetic?("미학: "+vdir.aesthetic+"\n"):"")
        + (vdir.reference?("레퍼런스: "+vdir.reference+"\n"):"")
        + ((vdir.palette||[]).length?("팔레트: "+(vdir.palette||[]).map(p=>(p&&p.name||"")+" "+(p&&p.hex||"")).join(", ")+"\n"):"")
        + (vdir.typography?("타이포: 제목 "+(vdir.typography.heading||"")+" / 본문 "+(vdir.typography.body||"")+"\n"):"")
        + (vdir.layout?("레이아웃: "+vdir.layout+"\n"):"")
        + (vdir.signature?("시그니처: "+vdir.signature):"")) : "")
    + (brief  ? ("\n\n[작업 브리프]\n"+brief) : "")
    + "\n\n반드시 JSON만 출력(설명·마크다운 금지):\n"
    + '{"checks":[{"n":1,"pass":true,"why":"근거 한 줄 — 결과물의 어느 부분을 보고 판단했는지"}],'
    + '"missed":["클라이언트 지시 중 반영 안 된 것"],'
    + '"fix":"미충족 항목을 채우려면 무엇을 어떻게 고쳐야 하는지"}';

  const raw = await anthropic(sys, "결과물 종류: "+(kindLabel||"")+"\n주제: "+(topic||"")+"\n\n[검증 대상]\n"+String(content).slice(0,14000), 1200);
  const j2 = safeJson(raw, null);

  // ② 결과 합산 — 점수 = 요구 항목 충족률 (주관 점수 아님)
  const results = [];
  autoItems.forEach(x=> results.push({ id:x.id, label:x.label, must:!!x.must, pass:M[x.id].pass, why:M[x.id].detail, by:"기계" }));
  const aiChecks = (j2 && Array.isArray(j2.checks)) ? j2.checks : [];
  askItems.forEach((x, idx)=>{
    const c = aiChecks.find(v=>+v.n === idx+1);
    results.push({ id:x.id, label:x.label, must:!!x.must, pass: c ? !!c.pass : false,
                   why: c ? String(c.why||"").slice(0,120) : "판정 못 받음(미충족 처리)", by:"검증" });
  });

  // 필수 항목은 가중치 2배 — 필수를 어기면 못 내보낸다
  const w = (x)=> x.must ? 2 : 1;
  const totalW = results.reduce((p,x)=>p+w(x), 0) || 1;
  const gotW   = results.filter(x=>x.pass).reduce((p,x)=>p+w(x), 0);
  const score  = Math.round(gotW / totalW * 100);

  const failed = results.filter(x=>!x.pass);
  const mustFailed = failed.filter(x=>x.must);
  const missed = (j2 && Array.isArray(j2.missed)) ? j2.missed.map(x=>String(x).slice(0,120)).slice(0,5) : [];

  return {
    score,                                    // ★ 이행률 (0~100). 같은 결과물이면 항상 같은 점수.
    max: 100,
    checks: results,
    passedCount: results.length - failed.length,
    totalCount: results.length,
    mustFailed: mustFailed.length,
    issues: failed.slice(0,6).map(x=>(x.must?"[필수] ":"")+x.label+" — "+x.why).concat(missed.map(x=>"[지시 누락] "+x)),
    fix: String((j2 && j2.fix) || (failed.length ? ("다음을 충족시켜라: "+failed.slice(0,3).map(x=>x.label).join(" / ")) : "")).slice(0,400),
    rule: "",                                 // 규칙 자동생성은 하지 않는다 (경험으로만 남긴다)
    min: oseraMin(),
    at: Date.now()
  };
}

// 오세라 게이트: 기준 미달이면 보완 재작성(최대 2회) → 재심사. 통과해야 passed=true.
// regen(fix, issues) 는 '보완 지시를 받아 결과물을 다시 만드는' 함수. 없으면 심사만 한다.
// ═══ v246: 최종 관문 — 완성본이 나가는 '모든' 경로가 여기를 통과해야 한다.
//   지금까지 선순환·디자인만 검증했고, 🔁 고쳐줘 / 콘텐츠 재활용 / 영상 기획 / 상품페이지 단독 탭은
//   검증 없이 그대로 나갔다. '검증 안 받은 결과물이 나가는 길'이 하나라도 있으면 안 된다.
async function verifyFinal(kindLabel, content, topic, regenSys, regenUser, setStep, specCtx, engine){
  if(!content || String(content).trim().length < 20) return { content, review:null, passed:true };
  try{
    return await oseraGate(kindLabel, content, topic, async function(fix, issues){
      const sys2 = String(regenSys||"")
        + "\n\n[👑 총괄 오세라의 최종 지적 — 이대로는 못 내보낸다. 전부 반영해 다시 만들어라]\n"
        + (issues && issues.length ? ("· "+issues.join("\n· ")+"\n") : "")
        + "가장 중요한 수정: " + fix;
      const isHtml = /<html|<!doctype/i.test(String(content));
      const out = await (engine==="anthropic" || isHtml
        ? anthropic(sys2, String(regenUser||"")+"\n\n(위 지적을 전부 반영한 완성본만 출력)", isHtml?8000:2200)
        : genText(sys2, String(regenUser||"")+"\n\n(위 지적을 전부 반영한 완성본만 출력)", 2200, workEngine()));
      let t = String(out||"").trim();
      if(isHtml) t = t.replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
      return t;
    }, setStep, specCtx || {});
  }catch(e){ return { content, review:null, passed:true, error:String(e.message||e) }; }
}
async function oseraGate(kindLabel, content, topic, regen, setStep, specCtx){
  const _step = (typeof setStep==="function") ? setStep : function(){};
  if(!oseraGateOn()) return { content, review:null, passed:true, skipped:true };

  // ★ 원칙: 게이트는 '차단기'가 아니라 '보완기'다. 기준이 아무리 높아도 결과물은 반드시 나온다.
  //   미달이면 보완을 시도하되, 보완본이 오히려 나빠지면 버리고 '가장 좋았던 판'을 채택한다.
  //   (보완 반복이 결과를 망치는 걸 막는다 — 기준을 높였을 때 품질이 되레 떨어지는 함정)
  let cur = content, rv = null;
  let best = { content: content, review: null, score: -1 };
  let tries = 0;
  let _firstScore = null;                 // 보완 없이 처음 받은 점수
  const _injectedIds = (LAST_INJECTED_LESSONS||[]).slice();   // 이 결과물을 만들 때 주입됐던 규칙들

  for(let i=0;i<3;i++){                                  // 초심사 1 + 보완 최대 2
    _step("👑 총괄 오세라 검증 중 — 요구한 대로 만들었는지 · 기능이 작동하는지 항목별 대조"+(i?(" (보완 "+i+"차)"):""));
    try{ rv = await oseraReview(kindLabel, cur, topic, specCtx); }
    catch(e){ break; }                                    // 심사 실패가 발행을 막지 않는다
    if(!rv) break;

    if(_firstScore === null) _firstScore = rv.score;                                 // 첫판 점수 = 학습 효과를 재는 진짜 지표
    if(rv.score > best.score) best = { content: cur, review: rv, score: rv.score };  // 최고 기록 갱신
    if(rv.score >= rv.min) break;                         // 통과
    if(!regen || i===2) break;                            // 보완 횟수 소진

    // ★ v246: '미충족 2건'만으론 아무것도 알 수 없다 → 무엇이 왜 미충족인지 그대로 쓴다
    const _miss = (rv.checks||[]).filter(x=>!x.pass);
    const _names = _miss.slice(0,3).map(x=>(x.must?"[필수] ":"")+x.label.split("(")[0].trim()).join(" / ");
    _step("🔧 오세라 지적 반영 — 이행률 "+rv.score+"% (기준 "+rv.min+"%) · 미충족 "+_miss.length+"건 보완 중"
        + (_names ? (" → " + _names + (_miss.length>3 ? (" 외 "+(_miss.length-3)+"건") : "")) : ""));
    // 미충족 항목 하나하나를 이유까지 타임라인에 남긴다
    _miss.slice(0,6).forEach(function(x){
      _step("   ✗ "+(x.must?"[필수] ":"")+x.label+" — "+(x.why||"미충족")+(x.by==="기계"?" (기계 검증)":""));
    });
    let next;
    try{ next = await regen(rv.fix, rv.issues, rv.score); }catch(e){ break; }
    if(!next || String(next).trim().length <= 20) break;
    cur = String(next).trim(); tries++;
  }

  // 심사 자체가 안 됐으면(예: API 오류) 원본을 그대로 내보낸다 — 절대 막지 않는다
  if(best.score < 0) return { content, review:null, passed:true, note:"검수 불가 — 원본 그대로 내보냄" };

  const passed = best.score >= (best.review.min || oseraMin());
  const finalRv = Object.assign({}, best.review, {
    tries: tries,                                        // 보완 시도 횟수
    heldBelow: !passed,                                  // 기준 미달로 마감됐는가
    bestOf: tries>0 ? (tries+1) : 1                      // 몇 판 중 최고를 고른 건지
  });
  // 📚 v235: 규칙을 여기서 '누적'하지 않는다.
  //    검수에서 나온 통찰은 '경험'으로 저장하고, 규칙은 나중에 프로젝트 맥락에서 증류해 뽑는다.
  //    (규칙을 무작정 쌓으면 다른 프로젝트를 오염시키고, 프롬프트도 부푼다)
  try{
    recordExperience({
      type: "review", kind: String(kindLabel||""), topic: String(topic||""),
      score: best.score,
      note: (finalRv.rule || finalRv.fix || "").slice(0,300),
      body: [
        "점수: "+best.score+"/100 (기준 "+(finalRv.min||oseraMin())+") "+(passed?"통과":"미달"),
        "첫판: "+(_firstScore==null?"-":_firstScore)+"점 · 보완 "+tries+"회",
        (finalRv.issues&&finalRv.issues.length) ? ("지적:\n· "+finalRv.issues.join("\n· ")) : "",
        finalRv.fix ? ("보완 지시: "+finalRv.fix) : "",
        finalRv.rule ? ("도출된 원칙: "+finalRv.rule) : ""
      ].filter(Boolean).join("\n")
    });
  }catch(_){}

  // 🔁 v234: 이번에 주입됐던 규칙들에 점수를 되먹인다 → 실제로 통하는 규칙이 다음에 우선 주입된다
  try{ creditLessons(_injectedIds, best.score); }catch(_){}

  // 📈 v233: 검수 이력 기록 — '학습으로 정말 좋아지는가'를 추측이 아니라 측정한다.
  try{
    DB.oseraLog = DB.oseraLog || [];
    DB.oseraLog.push({
      at: Date.now(),
      kind: String(kindLabel||"").slice(0,20),
      first: _firstScore,                  // ★ 보완 없이 처음 받은 점수 = 그 시점의 '맨몸 실력'
      score: best.score,                   // 최종 채택 점수
      tries: tries,                        // 보완 횟수
      passed: passed,
      min: finalRv.min || oseraMin(),
      rules: projRules().length,           // 그 시점 이 프로젝트의 규칙 수
      exp: (DB.experience||[]).length      // 그 시점 축적된 경험 수
    });
    if(DB.oseraLog.length > 400) DB.oseraLog = trimArchive(DB.oseraLog, 400, "oseraLog", null);
    saveDB();
  }catch(_){}

  return { content: best.content, review: finalRv, passed };   // ★ 항상 결과물을 돌려준다
}

// 품질 규칙 누적기 — 이미 비슷한 규칙이 있으면 갱신(중복 누적 방지)
function addQualityRule(guide, source){
  const g = String(guide||"").trim();
  if(!g || g.length < 6) return null;
  const _R2 = projRules();
  const dup = findSimilarLesson(g);
  if(dup){ dup.guide = g; dup.at = Date.now(); dup.source = source||"오세라 검수"; saveDB(); return dup; }
  const item = { id:String(Date.now())+"_o"+Math.floor(Math.random()*1000),
                 text:g, guide:g, at:Date.now(), source:source||"오세라 검수" };
  _R2.push(item); saveProjRules(_R2);
  // v234: 상한 없음
  saveDB();
  return item;
}

// 🔥 v224: 바이럴 점수 게이트 — "규정 위반 없음"만 보지 말고 "이게 실제로 먹힐까"도 채점한다.
// 발행 전에 점수를 매겨 낮으면 1회 개선. 점수는 결과에 함께 남겨 성과 학습에 쓴다.
function viralGateOn(){ return !!(DB.state && DB.state.viralGate); }
function viralMin(){ const v=+((DB.state&&DB.state.viralMin)||70); return (v>=50&&v<=95)?v:70; }
async function scoreViral(text, topic, kindLabel){
  const bench = knowledgeText("strategy");   // 벤치마크로 축적한 후킹·트렌드 지식
  const sys = "너는 SNS·콘텐츠 성과 분석가다. 아래 콘텐츠가 '실제로 반응이 올지'를 냉정하게 채점하라. "
    + "채점 축(각 20점): ①첫 3초 후킹(스크롤을 멈추게 하는가) ②구체성(숫자·장면·경험 — 뻔한 일반론이면 감점) "
    + "③저장·공유 유발(남에게 보낼 이유가 있는가) ④차별성(누구나 쓸 수 있는 문장이면 감점) ⑤행동 유도(다음 행동이 명확한가). "
    + "후한 점수 금지 — 평범하면 50점대다. "
    + (bench?("\n\n[우리가 벤치마크로 배운 것]\n"+bench.slice(0,900)):"")
    + "\n반드시 JSON만 출력(설명·마크다운 금지): "
    + '{"score":0~100,"why":"점수 이유 한 줄","fix":"점수를 올릴 가장 중요한 수정 지시 한 줄"}';
  const raw = await anthropic(sys, "종류: "+(kindLabel||"콘텐츠")+"\n주제: "+(topic||"")+"\n\n[콘텐츠]\n"+String(text).slice(0,2200), 400);
  const j = safeJson(raw, null);
  if(!j || typeof j.score === "undefined") return null;
  const sc = Math.max(0, Math.min(100, parseInt(j.score,10)||0));
  return { score: sc, why: String(j.why||"").slice(0,140), fix: String(j.fix||"").slice(0,200) };
}
// 제작부가 콘텐츠를 만들고, 검수 통과할 때까지 자동 재작성(최대 3회). 검수 이력 반환.
// 제작부 내부 3역 파이프라인: 작가(대본·카피) → PD(기획·구성·타깃) → 연출(영상 연출·컷·비주얼)
// 각 역할은 이름·성격을 가진 크루가 담당하고, 협업으로 품질을 높인다. 영상성은 3역, 글은 작가→PD.
// 제작부 0단계: 자료수집(리서치). 실검색(Gemini 구글 그라운딩) 우선 → 한도/실패 시 지식기반 폴백.
async function gatherResearch(baseSys, userMsg, topic){
  const subject = String(topic||userMsg||"").slice(0,220);
  const q = "고흥 특산물 SNS 콘텐츠 제작을 위한 자료조사. 주제: "+subject
    + "\n\n다음을 사실 위주로 간결히 정리(한국어, 짧은 불릿):"
    + "\n1) 콘텐츠에 근거로 쓸 핵심 사실·수치·제철/시기·지역 특징"
    + "\n2) 요즘 이 주제로 반응 좋은 콘텐츠 앵글·후킹 3가지"
    + "\n3) 우리(민앤팜·고흥)만의 차별화 포인트"
    + "\n4) 피해야 할 과장·표현(광고법 리스크)"
    + "\n출처가 있으면 끝에 표기.";
  // 실검색 가능하면 우선 사용
  if (searchAllowedNow() && Date.now() >= geminiCooldownUntil){
    try{
      const res = await geminiSearch(q, 1200);
      let brief = String((res && res.text) || "").trim();
      if (res && res.sources && res.sources.length){
        brief += "\n\n[참고 출처]\n" + res.sources.map(s=>"- "+(s.title||s.uri)).join("\n");
      }
      if (brief) return { brief, searched:true };
    }catch(e){ /* 폴백으로 진행 */ }
  }
  // 폴백: 지식 기반 리서치 브리프
  try{
    const sys = baseSys+"\n\n[지금 너의 역할: 🔎 제작부 리서처]\n주제에 대한 '콘텐츠 근거 브리프'를 사실 위주로 간결히 작성한다(한국어, 짧은 불릿). 위 1~4 항목을 채운다.";
    const brief = await genText(sys, q, 900, "gemini");
    if (brief && brief.trim()) return { brief: brief.trim(), searched:false };
  }catch(e){}
  return { brief:"", searched:false };
}

// 작가(정유진) 심화 학습·연구: 블로그 글쓰기 + 영상 대본 전문성을 매일 누적. crewKnowledge.writer 저장.
async function studyWriterCraft(){
  DB.crewKnowledge = DB.crewKnowledge || {};
  const W = CREW.writer;
  const prev = DB.crewKnowledge.writer || {};
  const prior = prev.text || "";
  const rounds = prev.rounds || 0;
  // 3회 학습마다 1회는 실검색으로 최신 블로그 트렌드 보강(검색 여유 있을 때만)
  const searchDue = (rounds % 3 === 0) && searchAllowedNow() && Date.now() >= geminiCooldownUntil;
  let fresh = "";
  if (searchDue){
    try{
      const s = await geminiSearch("2025~2026 블로그 글쓰기·티스토리/네이버 블로그 상위노출(SEO) 최신 요령, 클릭되는 제목 공식, 잘 읽히는 글 구조. 핵심만 짧은 불릿으로.", 900);
      fresh = String((s && s.text) || "").trim();
    }catch(e){}
  }
  const sys = "너는 민앤팜(고흥 특산물)의 제작부 작가 '"+W.name+"'다. 지금은 스스로 실력을 키우는 '심화 학습·연구' 시간이다. "
    + "특히 블로그 글쓰기(티스토리·네이버 블로그)를 깊게 파고, 영상 대본 실력도 함께 다진다. "
    + "블로그: 검색 상위노출(SEO)·키워드 배치·클릭되는 제목 공식, 첫 문단 후킹, 소제목 구조와 가독성(스캔), 경험·전문성·신뢰(E-E-A-T), 사진·정보 배치, 자연스러운 CTA. "
    + "대본: 첫 3초 훅, 기승전결, 감정선. "
    + "아래 형식으로 한국어 16줄 이내 '실전에 바로 쓰는 노하우'만 압축(설명·서론 금지):\n"
    + "블로그 상위노출 공식: (제목·키워드·구조 재사용 템플릿 3~5개)\n"
    + "블로그 몰입 구조: (도입 훅·가독성·신뢰 요소 3~5개)\n"
    + "대본 후킹·전개: (바로 쓰는 훅·구성 3~4개)\n"
    + "피해야 할 것: (약한 글·저품질·과장 1~3개)\n"
    + "이번에 새로 깨달은 점: (기존 대비 나아진 1줄)";
  const ctx = "[기존 나의 노하우]\n"+(prior||"(아직 없음 — 처음부터 정리)")+(fresh?("\n\n[방금 조사한 최신 트렌드]\n"+fresh):"");
  try{
    const out = await genText(sys, ctx, 1200, "gemini");
    if (out && out.trim()){
      DB.crewKnowledge.writer = { text: out.trim(), at: Date.now(), rounds: rounds+1, searched: !!searchDue };
      DB.crewExp = DB.crewExp || {}; DB.crewExp.writer = (DB.crewExp.writer||0)+1;
      DB.exp = DB.exp || {}; DB.exp.creation = (DB.exp.creation||0)+1;
      saveDB();
    }
  }catch(e){ logError("study-writer", e); }
}

// ===== 블로그 글 아카이브 + SEO 내부링크 =====
// 발행/게시된 블로그 글의 제목·URL을 모아, 새 글 쓸 때 관련 과거 글로 내부링크를 걸게 한다(상위노출·체류시간 강화).
function archiveBlogPost(item){
  DB.blogArchive = DB.blogArchive || [];
  const url = String(item.url||"").trim();
  const title = String(item.title||"").trim();
  if (!title) return null;
  // 같은 URL 또는 같은 제목이면 갱신
  const dup = DB.blogArchive.find(x=> (url && x.url===url) || (x.title===title));
  const rec = { title, url, topic:String(item.topic||"").slice(0,120),
    tags: Array.isArray(item.tags)?item.tags.slice(0,8):[], at: Date.now() };
  if (dup) { Object.assign(dup, rec); } else { DB.blogArchive.push(rec); }
  if (DB.blogArchive.length > 300) DB.blogArchive = trimArchive(DB.blogArchive, 300, "blogArchive", null);
  saveDB();
  return rec;
}
function _kwset(s){ return String(s||"").toLowerCase().replace(/[^\w가-힣\s]/g," ").split(/\s+/).filter(w=>w.length>=2); }
function relatedBlogPosts(topic, extra, limit){
  const arr = DB.blogArchive || [];
  if (!arr.length) return [];
  const qk = _kwset(topic+" "+(extra||""));
  if (!qk.length) return [];
  return arr.map(p=>{
    const pk = _kwset(p.title+" "+p.topic+" "+(p.tags||[]).join(" "));
    let score = 0; qk.forEach(w=>{ if(pk.indexOf(w)>=0) score++; });
    return { p, score };
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0, limit||3).map(x=>x.p);
}
function internalLinkBlock(topic, extra){
  const rel = relatedBlogPosts(topic, extra, 3);
  if (!rel.length) return "";
  const lines = rel.map(p=> "- "+p.title + (p.url? (" ("+p.url+")") : "")).join("\n");
  return "\n\n[내부링크용 과거 글 — 관련 있으면 본문에 자연스럽게 1~2개 링크로 언급(억지 삽입 금지, 맥락 맞을 때만)]\n"+lines
    + "\n작성 규칙: 관련 글을 언급할 땐 '자세한 내용은 「글 제목」 글을 참고하세요' 형태로 자연스럽게. URL이 있으면 마크다운 [제목](URL)로, 없으면 제목만 큰따옴표로 표기.";
}
async function productionPipeline(baseSys, userMsg, topic, engine){
  const _all = String(topic)+" "+String(userMsg)+" "+String(baseSys);
  const isVideo = /(영상|쇼츠|shorts|유튜브|youtube|릴스|reels|틱톡|영화|컷|장면|스토리보드|콘티|나레이션)/i.test(_all);
  const isBlog = !isVideo && /(블로그|blog|티스토리|tistory|네이버\s*블로그|포스팅|포스트|아티클|칼럼|글쓰기|본문|상세페이지)/i.test(_all);
  const W=CREW.writer, P=CREW.pd, D=CREW.director;
  DB.crewExp=DB.crewExp||{}; DB.exp=DB.exp||{};
  // 크루 경험치 + 제작부(creation) 경험치 성장
  const bump=(c)=>{ var k=(c===W?"writer":c===P?"pd":"director"); DB.crewExp[k]=(DB.crewExp[k]||0)+1; DB.exp.creation=(DB.exp.creation||0)+1; };
  // 0) 자료수집(리서치) — 실제 근거·트렌드·차별점 확보. PD(제작부 팀장)의 성과로 반영.
  let research={ brief:"", searched:false };
  try{ research = await gatherResearch(baseSys, userMsg, topic); }catch(e){}
  const briefBlock = research.brief
    ? ("\n\n[제작부 자료조사 브리프"+(research.searched?" · 실검색":"")+"]\n"+research.brief+"\n(위 근거를 반드시 활용하되, 사실만 사용하고 과장·허위표현은 금지)")
    : "";
  if (research.brief){ DB.crewExp.pd=(DB.crewExp.pd||0)+1; DB.exp.creation=(DB.exp.creation||0)+1; }
  // 1) 작가(정유진) — 무엇을 말할지 (브리프 근거로 대본/카피/블로그 글). 축적된 노하우 주입.
  const writerKb = (DB.crewKnowledge && DB.crewKnowledge.writer && DB.crewKnowledge.writer.text)
    ? ("\n\n[작가 "+W.name+"이(가) 축적한 노하우 — 반드시 활용]\n"+DB.crewKnowledge.writer.text) : "";
  const blogCraft = isBlog
    ? ("\n\n[블로그 글쓰기 모드] 이건 블로그 글이다. 다음을 지켜 완성 글을 써라: "
      + "① 검색 유도형 제목(H1, 핵심 키워드 포함) "
      + "② 첫 문단 3줄 안에 후킹(궁금증·공감·이득) "
      + "③ ##/### 소제목으로 스캔 가능한 구조 "
      + "④ 핵심 키워드를 본문에 자연스럽게 분산(억지 반복 금지) "
      + "⑤ 경험·구체 사례·수치로 신뢰 확보(E-E-A-T) "
      + "⑥ 사진 자리는 [사진: 무엇을 찍을지] 로 표시 "
      + "⑦ 마무리에 자연스러운 CTA(구매·문의·구독) "
      + "⑧ 글 끝에 '메타설명(1~2문장)'과 '추천 태그 5개'. "
      + "티스토리·네이버 블로그 상위노출을 노린 완성 본문을 한국어로.")
    : "\n작가로서 핵심 메시지·후킹·기승전결과 대본/카피 초안을 쓴다. 시청자가 끝까지 보게 만드는 스토리·문장에 집중하고, '무엇을 말할지'에 집중한 완성 초안을 한국어로.";
  const linkBlock = isBlog ? internalLinkBlock(topic, userMsg) : "";
  const writerSys=baseSys+briefBlock+writerKb+linkBlock+"\n\n[지금 너의 역할: ✍️ 작가 "+W.name+"]\n성격: "+W.persona+"\n자료조사 브리프의 사실·수치·차별점을 근거로 녹인다."+blogCraft;
  let draft=await genText(writerSys, userMsg, isBlog?2400:1700, engine); bump(W);
  // 2) PD(이서연) — 왜/누구에게: 기획·구성·타깃 최적화 총괄
  const pdBlog = isBlog ? " 이건 블로그 글이므로 제목 클릭률·소제목 구조·키워드 배치·가독성·메타설명·태그가 상위노출에 맞게 최적화됐는지 점검·보완하라." : " 타깃·플랫폼(길이·포맷·썸네일/제목 후킹)에 맞게 구성을 재배치하라.";
  const pdSys=baseSys+briefBlock+"\n\n[지금 너의 역할: 🎬 PD "+P.name+" (제작부 팀장)]\n성격: "+P.persona+"\n작가 "+W.name+"의 초안을 PD로서 강화하라. 브리프의 근거·차별점이 콘텐츠에 확실히 드러나게 하고,"+pdBlog+" 도입 훅·전개·마무리 CTA를 명확히, 군더더기를 덜어 밀도를 높여 완성본만 한국어로.";
  draft=await genText(pdSys, "[작가 "+W.name+" 초안]\n"+draft+"\n\n(PD 관점으로 강화한 완성본만 출력)", isBlog?2400:1800, engine); bump(P);
  // 3) 연출(임채원) — 어떻게 보여줄지 (영상성만)
  if(isVideo){
    const dirSys=baseSys+briefBlock+"\n\n[지금 너의 역할: 🎥 연출 "+D.name+"]\n성격: "+D.persona+"\n기획을 영상으로 구현하게 컷 단위로 확정하라. 각 컷마다 '장면/카메라(앵글·무빙)/자막/나레이션/AI 프롬프트(영어)'를 표 또는 컷 목록으로 정리. 화면 구도·리듬·전환이 드러나게. 스토리보드로 바로 쓸 완성본을 한국어로(AI 프롬프트는 영어).";
    draft=await genText(dirSys, "[PD "+P.name+" 기획본]\n"+draft+"\n\n(연출가가 컷 단위 스토리보드로 확정한 완성본만 출력)", 2000, engine); bump(D);
  }
  saveDB();
  const credit = "\n\n───\n🎬 제작: "+(research.brief?("리서치"+(research.searched?"(실검색)":"")+" · "):"")+"작가 "+W.name+" · PD "+P.name+(isVideo?(" · 연출 "+D.name):"");
  return draft + credit;
}
async function createReviewedContent(baseSys, userMsg, topic, engine, opts){
  const _o = opts || {};
  const freeGen = (engine==="free" || engine==="nvidia" || engine==="gemini");  // 무료/비-Claude 모델로 생성했는지
  let content=await productionPipeline(baseSys, userMsg, topic, engine);
  // 무료 모델 생성물은 Claude가 '표현·형식'만 다듬어 보완(사실·구조·핵심 메시지는 그대로) — 무거운 초안은 무료, 마무리는 Claude
  if(freeGen){
    try{
      const polishSys = "너는 한국어 카피 에디터다. 아래 초안의 사실·구조·핵심 메시지·정보는 그대로 두고 ①어색한 한국어 표현·번역투·비문을 자연스럽게 다듬고 ②요청된 형식(제목/소제목/불릿/해시태그/메타설명 등)을 정확히 맞추고 ③오탈자를 고쳐라. 내용을 새로 지어내거나 과장·허위 표현을 추가하지 말 것. 다듬은 완성본만 한국어로 출력.";
      const polished = await anthropic(polishSys, "[초안]\n"+content+"\n\n(표현·형식만 다듬은 완성본만 출력)", 2200);
      if(polished && polished.trim()) content = polished.trim();
    }catch(e){ /* 다듬기 실패 시 원문 유지 */ }
  }
  const history=[];
  let passed=false, feedback="";
  // 검수 게이트는 정확성이 중요하므로 항상 Claude로 판정. 무료 생성이면 재작성도 Claude로(표현·형식 교정 품질 확보).
  const reviewEngine = "claude";
  const reviseEngine = freeGen ? "claude" : engine;
  for(let i=0;i<3;i++){
    const r=await reviewContent(content, topic, reviewEngine);
    history.push({ round:i+1, verdict:r.pass?"PASS":"FAIL", feedback:r.feedback });
    if(r.pass){ passed=true; break; }
    feedback=r.feedback;
    // 검수 피드백을 반영해 재작성
    const reviseSys=baseSys+"\n\n[검수부 피드백 — 반드시 반영해 고쳐서 다시 작성]\n"+feedback;
    content=await genText(reviseSys, userMsg+"\n\n(위 피드백을 반영해 개선한 완성본만 출력)", 1600, reviseEngine);
  }
  // 🔥 바이럴 점수 게이트: 규정은 통과했지만 '먹히지 않는' 평범한 결과물을 한 번 더 끌어올린다.
  let viral = null;
  if(viralGateOn()){
    try{
      viral = await scoreViral(content, topic, "");
      if(viral && viral.score < viralMin() && viral.fix){
        const boostSys = baseSys
          + "\n\n[성과 분석 — 이대로면 반응이 안 온다. 아래를 반영해 '먹히게' 다시 써라]\n"
          + "현재 점수: "+viral.score+"점 (기준 "+viralMin()+"점)\n이유: "+viral.why+"\n가장 중요한 수정: "+viral.fix;
        const boosted = await genText(boostSys, userMsg+"\n\n(위 성과 분석을 반영해 더 강하게 고친 완성본만 출력)", 1800, reviseEngine);
        if(boosted && boosted.trim().length>20){
          content = boosted.trim();
          try{ const re = await scoreViral(content, topic, ""); if(re) viral = Object.assign(re, { boosted:true, before:viral.score }); }catch(_){ viral.boosted=true; }
        }
      }
    }catch(e){ /* 채점 실패는 발행을 막지 않는다 */ }
  }
  // 👑 오세라 최종 검증 — 최종본에만 건다 (초안은 어차피 재생성되므로 검증이 낭비)
  let osera = null, oseraPassed = true;
  if(_o.gate === false) return { content, passed, reviews:history, viral:null, osera:null, oseraPassed:true };
  try{
    const g = await oseraGate("콘텐츠", content, topic, async function(fix, issues){
      const boostSys = baseSys
        + "\n\n[👑 총괄 오세라의 최종 지적 — 이대로는 못 내보낸다. 반드시 반영해 다시 써라]\n"
        + (issues && issues.length ? ("· "+issues.join("\n· ")+"\n") : "")
        + "가장 중요한 수정: " + fix;
      return await genText(boostSys, userMsg+"\n\n(위 지적을 전부 반영한 완성본만 출력)", 1800, reviseEngine);
    }, null, { memo: String(userMsg||"").slice(0,1200) });
    if(g.content) content = g.content;
    osera = g.review; oseraPassed = g.passed;
  }catch(e){ /* 게이트 실패가 발행을 막지는 않는다 */ }
  return { content, passed, reviews:history, viral, osera, oseraPassed };
}

// ===== 채널별 카피 병렬(순차) 생성: 인스타/블로그·스마트스토어/카카오톡 각각 최적화 =====
const CHANNEL_SPEC = {
  instagram: { name:"인스타그램", guide:"피드 캡션: 첫 줄 후킹(스크롤 멈추게), 이모지 적절, 2~4문단, 해시태그 8~15개(대·중·소 믹스). 릴스면 짧은 훅+자막용 문장.", limit:"2200자 이내" },
  blog: { name:"블로그·스마트스토어", guide:"정보성·신뢰형 톤. 제목(H1)+소제목 2~3개+본문. 상세페이지면 헤드카피+핵심 셀링포인트 3개+구매 유도. 검색 키워드 자연스럽게 포함.", limit:"1500~2500자" },
  kakao: { name:"카카오톡 채널", guide:"알림톡/친구톡 톤. 짧고 명확, 첫 문장에 핵심 혜택, CTA 버튼 문구 제안. 과한 이모지 지양.", limit:"400자 이내" }
};
// ===== 비주얼 디렉터: 완성된 카피 → 이미지 생성 프롬프트 카드(유료 API 미사용, 프롬프트만) =====
app.post("/api/content/visual", async (req,res)=>{
  try{
    const body=req.body||{};
    const copy=String(body.content||body.source||"").slice(0,1600);
    if(!copy) return res.status(400).json({ error:"카피 내용이 필요해요" });
    const d="creation", a=AGENTS[d];
    const eng=pickEngine(body.engine);
    let sys="너는 SNS 자동화 회사의 비주얼 디렉터다. 아래 완성된 카피의 분위기·핵심 메시지에 딱 맞는 'SNS용 이미지 프롬프트'와 '짧은 영상(Veo/릴스) 프롬프트'를 둘 다 만들어라."+ADDRESS
      +" 실제 이미지·영상은 클라이언트가 Gemini(나노바나나·Veo)·생성 도구에 붙여 만들 것이다. 바로 붙여넣어 쓸 수 있게 구체적으로. "
      +"아래 형식으로만 출력(한국어 설명 + 영문 프롬프트 병기):\n"
      +"【이미지】\n"
      +"컨셉: (한 줄)\n"
      +"한글 프롬프트: (피사체·구도·조명·색감·분위기·스타일 구체적으로)\n"
      +"ENGLISH PROMPT: (same, in English)\n"
      +"네거티브: (피해야 할 요소)\n"
      +"추천 비율: (1:1 / 4:5 / 9:16 중 택1)\n"
      +"【영상(Veo/릴스, 8~15초)】\n"
      +"컨셉: (한 줄)\n"
      +"구간 구성: (3~4컷, 각 컷의 화면·움직임·자막 한 줄씩)\n"
      +"ENGLISH VIDEO PROMPT: (하나의 영상 생성 프롬프트로, 카메라 무빙·분위기·조명 포함)\n"
      +"BGM·톤: (분위기 한 줄)\n"
      +"추천 비율: (9:16 세로 권장)"+profileContext();
    const out=await genText(sys, "[완성 카피]\n"+copy, 1300, eng);
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[비주얼 디렉터]", note:String(out).slice(0,300) });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
    saveDB();
    res.json({ ok:true, visualPrompt: out });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

app.post("/api/content/multichannel", async (req,res)=>{
  try{
    const body=req.body||{};
    const chans = Array.isArray(body.channels)&&body.channels.length ? body.channels.filter(c=>CHANNEL_SPEC[c]) : ["instagram","blog","kakao"];
    const d="creation", a=AGENTS[d];
    const kb=knowledgeText(d);
    const rel=await relevantSmart(d, String(body.source||"")+" "+(body.topic||""), 2);
    const eng=pickEngine(body.engine);
    const results=[];
    // 순차 생성(무료 Gemini 429 방지). 채널마다 최적화 + 검수 게이트.
    for(const c of chans){
      const spec=CHANNEL_SPEC[c];
      let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(d);
      if(kb) sys+="\n\n[축적 전문성]\n"+kb;
      if(rel) sys+="\n\n[비슷한 과거 작업 — 톤·형식 재활용]\n"+rel;
      sys+=" 아래 회의 내용을 바탕으로 '"+spec.name+"' 채널에 최적화된 완성형 콘텐츠를 만들어라. 채널 규칙: "+spec.guide+" 분량: "+spec.limit+". 되묻지 말고 완성본만, 한국어로."+profileContext();
      const userMsg="주제: "+(body.topic||"")+" / 출처: "+(body.label||"")+"\n\n[회의 내용]\n"+String(body.source||"").slice(0,1600);
      let out;
      try{
        const gated=await createReviewedContent(sys, userMsg, body.topic||"", eng);
        out=gated.content;
      }catch(e){ out="(생성 실패: "+String(e.message||e).slice(0,80)+")"; }
      results.push({ channel:c, name:spec.name, content:out });
      await new Promise(r=>setTimeout(r, 600)); // 순차 간격(429 방지)
    }
    // 학습 + 승인 대기(요청 시)
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[채널별 콘텐츠] "+(body.label||""), note:results.map(r=>r.name).join("/")+" "+chans.length+"개 채널 생성" });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
    if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} }
    saveDB();
    let approvals=[];
    if(body.needApproval){
      results.forEach(r=>{ const it=queueContentApproval(d, body.topic||"", (body.label||"")+" · "+r.name, r.content, []); approvals.push(it.id); });
    }
    res.json({ ok:true, results, approvalIds:approvals });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

app.post("/api/content/create", async (req,res)=>{
  try{
    const body=req.body||{};
    const d="creation"; const a=AGENTS[d];
    let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(d);
    const kb=knowledgeText(d); if(kb) sys+="\n\n[이 부서가 축적한 전문성(지식 베이스)]\n"+kb;
    const rel=await relevantSmart(d, String(body.source||"")+" "+(body.topic||""), 3);
    if(rel) sys+="\n\n[비슷한 과거 콘텐츠 작업 — 톤·형식 재활용]\n"+rel;
    sys+=" 아래 회의 내용을 바탕으로, 바로 게시 가능한 완성형 SNS 콘텐츠를 직접 만들어라. 되묻지 말고 합리적으로 가정해 완성하라. 플랫폼에 맞는 게시물 카피(또는 영상 스크립트·구성안)와 해시태그까지 포함. 질문·선택 요청 없이 결과물만, 한국어로."+profileContext();
    const userMsg="회의 주제: "+(body.topic||"")+" / 출처: "+(body.label||"")+"\n\n[회의 내용]\n"+String(body.source||"").slice(0,1800);
    const eng=pickEngine(body.engine);
    // 검수 게이트 통과할 때까지 자동 다듬기(감사부 PASS/FAIL, 최대 3회)
    const gated = (body.review!==false) ? await createReviewedContent(sys, userMsg, body.topic||"", eng)
                                        : { content: await genText(sys, userMsg, 1500, eng), passed:true, reviews:[] };
    const out=gated.content;
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[회의→콘텐츠] "+(body.label||""), note:String(out).slice(0,500) });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
    if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} }
    // 검수를 수행한 부서도 경험치(자기 성장)
    DB.exp.advisory=(DB.exp.advisory||0)+1;
    saveDB();
    // Human-in-the-Loop: 요청 시 승인 대기로 올림(승인/반려/직접수정)
    let approval=null;
    if(body.needApproval){ approval=queueContentApproval(d, body.topic||"", body.label||"", out, gated.reviews); }
    res.json({ ok:true, content: out, dept:d, passed:gated.passed, reviews:gated.reviews, approvalId:(approval?approval.id:null) });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 동영상 기획 — 제작부(Claude)가 기획안 → Gemini가 Veo 3.1 프롬프트로 변환(협력). 클라이언트가 Gemini 앱(Ultra)에 붙여 샘플 생성.
// ===== 웹툰 제작 =====
// 캐릭터 일관성: 한 번 등록한 캐릭터 시트를 모든 컷 프롬프트에 자동 삽입 → 매 컷 같은 얼굴 유지.
function buildCharacterBlock(names){
  const chars = DB.characters || [];
  if (!chars.length) return "";
  let list = chars;
  if (Array.isArray(names) && names.length){
    const set = names.map(n=>String(n).trim());
    list = chars.filter(c=> set.some(n=> c.name && c.name.indexOf(n)>=0));
    if (!list.length) list = chars; // 이름 매칭 실패 시 전체 제공
  }
  const rows = list.slice(0,6).map(c=>{
    const en = c.promptEn ? (" / EN: "+c.promptEn) : "";
    return "· "+c.name+": "+(c.look||"")+(c.outfit?(" · 의상: "+c.outfit):"")+(c.tone?(" · 분위기: "+c.tone):"")+en;
  }).join("\n");
  return "\n\n[캐릭터 시트 — 모든 컷에서 아래 외모·의상을 동일하게 유지(일관성 필수). 작화 프롬프트에 반드시 이 설정을 녹여라]\n"+rows;
}
// 웹툰 콘티 생성: 형식(4컷 단편 / 세로 스크롤 / 장편) 분기, 컷별 구도·대사·작화 프롬프트
async function webtoonPipeline(body){
  const topic = String(body.topic||"").slice(0,200);
  const source = String(body.source||"").slice(0,1500);
  // format: 4cut | scroll | long
  let format = body.format;
  if (format!=="4cut" && format!=="long") format = "scroll";
  let cuts;
  if (format==="4cut") cuts = 4;
  else if (format==="long") cuts = Math.max(16, Math.min(40, +body.cuts || 24));
  else cuts = Math.max(6, Math.min(15, +body.cuts || 8));
  const engine = pickEngine(body.engine);
  const d="creation"; const a=AGENTS[d];
  const W=CREW.writer, P=CREW.pd, D=CREW.director;
  DB.crewExp=DB.crewExp||{}; DB.exp=DB.exp||{};
  const bump=(k)=>{ DB.crewExp[k]=(DB.crewExp[k]||0)+1; DB.exp.creation=(DB.exp.creation||0)+1; };
  const charBlock = buildCharacterBlock(body.characters);
  const kb = knowledgeText(d); const kbBlock = kb ? ("\n\n[제작부 축적 전문성]\n"+kb) : "";
  const baseSys = "너는 민앤팜(고흥 특산물·지역 홍보)의 제작부 웹툰 팀이다."+ADDRESS+STYLE+kbBlock+charBlock+profileContext();

  // 1) PD 이서연 — 에피소드 구성·후킹
  const fmtDesc = format==="4cut"
    ? "형식: 4컷 단편(기-승-전-결). 마지막 컷에 펀치라인/반전/CTA. 홍보·정보 전달에 최적."
    : format==="long"
    ? "형식: 장편 웹툰("+cuts+"컷). 기승전결이 뚜렷한 하나의 완결 에피소드. 도입(인물·상황 소개)→전개(사건·갈등)→절정→마무리 구조로, 중간중간 몰입 훅을 넣어라."
    : "형식: 세로 스크롤 웹툰("+cuts+"컷 내외). 위→아래로 자연스럽게 읽히는 흐름, 마지막에 다음 화 궁금증 또는 마무리 임팩트.";
  const pdSys = baseSys+"\n\n[역할: 🎬 PD "+P.name+"]\n"+P.persona+"\n"+fmtDesc+" 아래 주제로 웹툰 한 편의 '구성안'을 짜라. 로그라인 1줄 / 등장인물(있으면 캐릭터 시트 활용) / "+(format==="long"?"막(도입·전개·절정·마무리)별 흐름과 ":"")+"전체 흐름을 "+cuts+"컷 기준으로 컷별 한 줄 요약. 한국어로.";
  const plan = await genText(pdSys, "주제: "+topic+"\n참고: "+source, format==="long"?1800:1200, engine); bump("pd");

  // 2) 작가 정유진 — 컷별 대사·나레이션
  const wSys = baseSys+"\n\n[역할: ✍️ 작가 "+W.name+"]\n"+W.persona+" 아래 PD 구성안을 바탕으로, 각 컷의 '대사'와 '나레이션'을 써라. 대사는 캐릭터 성격이 드러나게 짧고 생생하게. 컷마다 [컷N] 대사/나레이션 형식으로. 한국어로.";
  const script = await genText(wSys, "[PD 구성안]\n"+plan, format==="long"?2200:1400, engine); bump("writer");

  // 3) 연출 임채원 — 콘티(칸) + 작화 프롬프트
  const cutFormat = "각 컷마다 반드시 아래 형식으로 출력(캐릭터 시트가 있으면 외모·의상을 프롬프트에 그대로 반영해 일관성 유지):\n"
    + "[컷 N]\n"
    + "장면: (무슨 상황)\n"
    + "구도: (클로즈업/롱샷/부감/정면 등)\n"
    + "인물·표정·동작: (누가 어떤 표정·자세)\n"
    + "대사/나레이션: (말풍선 내용, 위치 힌트)\n"
    + "🎨 작화 프롬프트(한글): (피사체·배경·구도·조명·색감·웹툰체 스타일 구체적으로)\n"
    + "🎨 ART PROMPT(EN): (same in English, include 'webtoon style, vertical panel, consistent character')\n"
    + "─────\n"
    + "AI 이미지 생성기(나노바나나/Gemini)에 바로 붙여넣어 그릴 수 있게 구체적으로. 한국어 설명 + 영문 프롬프트 병기.";
  const dirBase = baseSys+"\n\n[역할: 🎥 연출 "+D.name+"]\n"+D.persona;
  let storyboard;
  if (format==="long" && cuts>10){
    // 장편: 컷을 여러 배치로 나눠 순차 생성(품질 유지). 배치당 최대 8컷.
    const batch = 8; const parts=[];
    for (let start=1; start<=cuts; start+=batch){
      const end = Math.min(cuts, start+batch-1);
      const dirSys = dirBase+" 아래 구성안·대사를 '세로 스크롤 웹툰 콘티'로 확정하라. 지금은 전체 "+cuts+"컷 중 [컷 "+start+"]부터 [컷 "+end+"]까지"+(parts.length?" 이어서":"")+" 그 구간만 출력하라. "+cutFormat;
      const priorNote = parts.length ? ("\n\n[이미 그린 앞부분 — 흐름·캐릭터 이어가기]\n"+parts.join("\n").slice(-1200)) : "";
      const seg = await genText(dirSys, "[PD 구성안]\n"+plan+"\n\n[작가 대사]\n"+script+priorNote, 1900, engine);
      parts.push(String(seg).trim());
    }
    storyboard = parts.join("\n\n");
    bump("director");
  } else {
    const dirSys = dirBase+" 아래 구성안·대사를 '세로 스크롤 웹툰 콘티'로 확정하라. "+(format==="4cut"?"정확히 4컷.":cuts+"컷 내외.")+" "+cutFormat;
    storyboard = await genText(dirSys, "[PD 구성안]\n"+plan+"\n\n[작가 대사]\n"+script, format==="4cut"?1800:2800, engine); bump("director");
  }

  // 학습·경험치
  DB.deptMemory=DB.deptMemory||{}; DB.deptMemory[d]=DB.deptMemory[d]||[];
  DB.deptMemory[d].push({ at:Date.now(), instruction:"[웹툰 "+(format==="4cut"?"4컷":format==="long"?"장편":"연재")+"]", note:(topic+" — "+String(plan).slice(0,200)) });
  DB.exp[d]=(DB.exp[d]||0)+1; if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} }
  saveDB();
  const fmtKr = format==="4cut"?"4컷 단편":format==="long"?(cuts+"컷 장편"):(cuts+"컷 연재");
  const credit = "\n\n───\n🎨 웹툰 제작: PD "+P.name+" · 작가 "+W.name+" · 연출 "+D.name+" · "+fmtKr;
  return { ok:true, format, cuts, plan, script, storyboard: storyboard+credit,
    by:{ pd:P.name, writer:W.name, director:D.name } };
}
app.post("/api/webtoon/create", async (req,res)=>{
  try { res.json(await webtoonPipeline(req.body||{})); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// ===== HTML 상품페이지 생성 (커머스·그로스 부서의 학습된 품질 공식을 실제 페이지로) =====
// ===== 디자인 목표 기반 루프: 객관적 린터(코드 검증) + 검수관(Claude 판단) =====
// 자체 검증 수단 강제: AI 주관 대신 코드로 확인 가능한 것부터 잡는다(분포 수렴·팔레트 미사용·불완전 문서).
function lintDesignHtml(html, direction){
  const h=String(html||""); const low=h.toLowerCase(); const issues=[];
  if(!/<!doctype html/i.test(h) || !/<\/html>/i.test(h)) issues.push("완전한 단일 HTML 문서가 아님(<!DOCTYPE>~</html> 확인)");
  if(direction && Array.isArray(direction.palette) && direction.palette.length){
    const used = direction.palette.filter(p=>p&&p.hex && low.indexOf(String(p.hex).toLowerCase())>=0).length;
    if(used===0) issues.push("확정한 팔레트 색상(hex)이 실제 CSS에 하나도 안 쓰임 — 디렉션 색을 실제로 적용할 것");
  }
  const usesInter = /font-family\s*:[^;{}]*inter/i.test(h);
  const purpleGrad = /linear-gradient[^;{}]*(#?(6d28d9|7c3aed|8b5cf6|818cf8|6366f1|4f46e5|4338ca)|indigo|rebeccapurple|purple)/i.test(h);
  if(usesInter && purpleGrad) issues.push("AI 클리셰 의심: Inter 폰트 + 보라·인디고 그라디언트 동시 사용(분포 수렴)");
  return { issues };
}
async function reviewDesignHtml(html, direction){
  const lint = lintDesignHtml(html, direction);
  const dir = direction ? ("미학:"+(direction.aesthetic||"")+" / 레퍼런스:"+(direction.reference||"")+" / 팔레트:"+((direction.palette||[]).map(p=>p&&p.hex).filter(Boolean).join(","))+" / 타이포:"+((direction.typography&&direction.typography.heading)||"")+" / 레이아웃:"+(direction.layout||"")+" / 시그니처:"+(direction.signature||"")) : "(디렉션 없음)";
  const sys = "너는 웹디자인 검수관(Evaluator)이다. 아래 HTML이 목표 기준을 충족하는지 냉정히 평가하라. 기준: ①비주얼 디렉션(미학·레퍼런스·팔레트 hex 실제 사용·레이아웃·시그니처)을 실제로 구현했는가 ②'AI가 만든 흔한 웹' 클리셰(보라→인디고 그라디언트, Inter류 기본 폰트, '가운데 정렬 큰 제목+아이콘 카드 3개')를 피했는가 ③완전한 단일 HTML(문서 완결·모바일 반응형)인가 ④과장·허위표현이 없는가. "
    + (lint.issues.length ? ("자동 점검에서 발견된 문제(반드시 FAIL 처리하고 반영): "+lint.issues.join(" / ")+". ") : "")
    + "반드시 한 줄만 출력(설명 금지):\nVERDICT: PASS 또는 FAIL | (FAIL이면 무엇을 어떻게 고칠지 구체적으로 한두 문장)";
  let pass=true, feedback="";
  try{
    const out = await anthropic(sys, "[비주얼 디렉션]\n"+dir+"\n\n[검수 대상 HTML(일부)]\n"+String(html).slice(0,12000), 500); // 판단은 큰 모델(Claude)
    const m = String(out).match(/VERDICT:\s*(PASS|FAIL)\s*\|?\s*(.*)/i);
    if(m){ pass=/PASS/i.test(m[1]); feedback=String(m[2]||"").trim(); }
  }catch(e){ /* 검수 실패 시 통과로 두어 막지 않음(단, 린트 문제는 아래서 강제) */ }
  if(lint.issues.length){ pass=false; feedback=(feedback?feedback+" ":"")+"[자동점검] "+lint.issues.join(" / "); }
  return { pass, feedback, lint:lint.issues };
}
async function productPagePipeline(body, setStep){
  const _step = (typeof setStep==="function") ? setStep : function(){};
  let j_visualDirection = null;
  // v222: kind="home"이면 브랜드 홈페이지, dept로 담당 부서 지정 가능(홈페이지=웹 디자이너 강민서)
  const kind = (String(body.kind||"product")==="home") ? "home" : "product";
  const isHome = (kind==="home");
  const KIND_NM = isHome ? "홈페이지" : "상품페이지";
  _step((isHome?"사이트 정보":"상품 정보")+"·품질공식 준비 중");
  const d=(body.dept && AGENTS[body.dept]) ? String(body.dept) : (isHome ? "analytics" : "monetization");
  const a=AGENTS[d];
  const product = String(body.product||"").slice(0,120);
  const info = String(body.info||"").slice(0,2000);
  const photos = Array.isArray(body.photos) ? body.photos.slice(0,10) : []; // [{url, desc}] 실제 사진(있으면)
  const price = String(body.price||"").slice(0,60);
  const brand = String(body.brand||"민앤팜").slice(0,40);
  if(!product) throw new Error(isHome?"홈페이지 주제(브랜드·사이트명)가 필요합니다":"상품명이 필요합니다");
  // 학습된 품질 공식(벤치마크 학습으로 축적된 것)을 그대로 주입
  const formula = knowledgeText(d);
  const formulaBlock = formula ? ("\n\n[이 부서가 축적한 "+KIND_NM+" 품질 공식 — 반드시 이 기준을 적용해 만들어라]\n"+formula) : "";
  // 📚 v237: 만들기 전 — 경험 전부 훑기
  // v244: 상위(선순환)에서 이미 훑었으면 그걸 재사용한다 — 같은 경험을 두 번 읽지 않는다.
  /* v326: isRevise 를 만들기도 전에 쓰고 있었다. 고쳐 만들 때마다 여기서 터졌다.
     쓰는 곳보다 앞에서 만든다. */
  const baseHtml = String(body.baseHtml||"");
  const feedback = String(body.feedback||"").slice(0,1500);
  const isRevise = !!(baseHtml && feedback);

  let _expBrief = String(body.expBrief||"");
  if(!isRevise && !_expBrief && expSweepOn()){
    try{ _expBrief = await experienceBriefing(curProjectId(), KIND_NM+" "+product, info, _step); }catch(e){}
  }
  // 실제 사진 자리 안내
  let photoBlock = "";
  if (photos.length){
    photoBlock = "\n\n[제공된 실제 사진 — 아래 URL을 <img src>로 그대로 사용하라]\n"
      + photos.map((p,i)=>"사진"+(i+1)+": "+(p.url||"")+(p.desc?(" ("+p.desc+")"):"")).join("\n");
  }
  photoBlock += "\n\n[사진이 없는 자리는 <div class=\"img-ph\">[AI이미지: 구체적 묘사]</div> 형태의 플레이스홀더로 남겨, 나중에 이미지를 넣을 수 있게 하라.]";
  // 🖼 v248: 참고 시안 이미지 — 글로 상상하지 말고 '직접 보고' 디렉션을 뽑는다
  const refImgs = prepRefImages(body.refImages);
  let sys, user;
  if (isRevise){
    sys = "너는 민앤팜(고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석 웹디자이너다. "+ADDRESS
      + " 아래 '기존 "+KIND_NM+" HTML'을 클라이언트 요청대로 수정·보완해, 수정된 '완전한 단일 HTML 문서'를 다시 출력하라. "
      + "반드시 지킬 것: (1) <!DOCTYPE html>부터 </html>까지 완전한 문서, CSS는 <style>에 인라인. "
      + "(2) 요청한 부분만 정확히 반영하고, 나머지 디자인·구조·톤은 그대로 유지하라(불필요하게 갈아엎지 말 것). "
      + "(3) 기존의 고급스러운 여백·타이포그래피·반응형을 유지하라. (4) 과장광고 금지. "
      + "설명·머리말 없이 HTML 코드만 출력하라(```html 같은 마크다운 표시도 금지)."
      + formulaBlock + designSystemBlock() + profileContext(KIND_NM+" "+product);
    user = "[기존 "+KIND_NM+" HTML]\n"+baseHtml+"\n\n[클라이언트 수정·추가 요청]\n"+feedback;
  } else {
    // 🎨 '비주얼 먼저' 원칙: HTML을 짜기 전에 색 팔레트·타이포·핵심 이미지 컨셉·무드를 먼저 확정하고, 그에 정확히 맞춰 페이지를 설계하게 한다.
    _step("비주얼 디렉션 잡는 중 (색·이미지·무드)");
    let visualBlock = "";
    try{
      const vSys = "너는 민앤팜(전남 고흥 특산물)의 아트디렉터다."+brandBlock()
        + " "+KIND_NM+"를 코딩하기 전에 '비주얼을 먼저' 확정한다(이 단계가 디자인 품질을 좌우한다). "
        + "AI가 방향 없이 만들면 가장 흔한 평균값('분포 수렴')으로 도망쳐 싸구려 티가 난다. '깔끔하게·모던하게' 같은 무의미한 말 대신 방향을 언어로 못 박아라: "
        + "①이 상품에 맞는 구체적 미학 스타일 하나(예: 에디토리얼/럭셔리/미니멀 아티즈널/레트로/브루탈리즘 등). "
        + "②이 상품 결에 맞는 실제 브랜드 레퍼런스 느낌(프리미엄 식품이면 오설록·마켓컬리·에르메스 푸드 같은, AI가 잘 아는 독창적 브랜드 — 아무 브랜드나 말고 결이 맞는 것). "
        + "③색·폰트·레이아웃·시그니처를 명확히. "
        + "반드시 JSON만(설명 금지): {\"aesthetic\":\"구체적 미학 스타일(한 단어~한 줄)\",\"reference\":\"레퍼런스 브랜드/느낌 + 왜 이 결이 맞는지 짧게\",\"mood\":\"전체 무드 한 줄\",\"palette\":[{\"name\":\"\",\"hex\":\"#______\",\"use\":\"용도\"}],\"typography\":{\"heading\":\"제목 폰트 느낌(구체적으로, 흔한 Inter류 금지)\",\"body\":\"본문 느낌\"},\"layout\":\"화면 배치를 한두 줄로 — 흔한 '가운데 정렬 히어로+아이콘 카드 3개'는 피하고 이 상품만의 구조로\",\"signature\":\"이 페이지만의 강렬한 한 방 요소 하나\",\"imagePlan\":[{\"slot\":\"히어로/상세1 등\",\"desc\":\"구도·색·분위기까지 구체적 이미지 묘사\"}]}. palette 4~6개, imagePlan 3~5개.";
      const vRaw = await anthropic(vSys + designSystemBlock() + layoutGuardBlock()
        + (hasDesignSystem()? " ★브랜드 디자인 시스템이 있으므로 palette·typography는 위 도면의 색·폰트를 '그대로' JSON에 옮겨 담아라(새 색 창작 금지). aesthetic·layout·signature만 이번 주제에 맞게 새로 정하라." : "")
        + (refImgs.length ? (" ★★클라이언트가 참고 시안 이미지 "+refImgs.length+"장을 첨부했다. 상상하지 말고 '이 이미지를 직접 보고' 디렉션을 뽑아라. "
            + "이미지의 레이아웃 구조·여백 리듬·타이포 위계·색 분위기·시그니처 요소를 관찰해 그대로 옮겨라. "
            + "단, 브랜드 도면의 색이 있으면 색은 도면을 따르고 '구조와 분위기'만 이미지에서 가져와라.") : ""),
        (refImgs.length ? "[첨부된 참고 시안 이미지를 보고 분석하라]\n\n" : "")
        + "브랜드: "+brand+"\n상품: "+product+(price?("\n가격: "+price):"")+"\n정보: "+info.slice(0,900)+(formula?("\n\n[품질 공식 참고]\n"+formula.slice(0,600)):""),
        900, refImgs);
      const vj = safeJson(vRaw, null);
      if(vj){
        const pal = (vj.palette||[]).map(p=>"· "+(p.name||"")+" "+(p.hex||"")+(p.use?(" ("+p.use+")"):"")).join("\n");
        const imgs = (vj.imagePlan||[]).map((p,i)=>"· ["+(p.slot||("이미지"+(i+1)))+"] "+(p.desc||"")).join("\n");
        visualBlock = "\n\n[먼저 확정한 비주얼 디렉션 — 이 미학·레퍼런스·색·타이포·레이아웃·시그니처에 '정확히' 맞춰 페이지를 설계하라. 색상은 아래 hex를 실제 CSS에 사용하고, 이미지 플레이스홀더에는 아래 '핵심 이미지' 묘사를 그대로 넣어라]\n"
          + (vj.aesthetic?("미학 스타일: "+vj.aesthetic+"\n"):"")
          + (vj.reference?("레퍼런스: "+vj.reference+"\n"):"")
          + "무드: "+(vj.mood||"")+"\n"
          + (pal?("팔레트:\n"+pal+"\n"):"")
          + (vj.typography?("타이포: 제목 "+(vj.typography.heading||"")+" / 본문 "+(vj.typography.body||"")+"\n"):"")
          + (vj.layout?("레이아웃: "+vj.layout+"\n"):"")
          + (vj.signature?("시그니처(한 방 요소): "+vj.signature+"\n"):"")
          + (imgs?("핵심 이미지:\n"+imgs):"");
        j_visualDirection = vj;
      }
    }catch(e){ /* 비주얼 디렉션 실패 시 기존 방식으로 진행 */ }
    sys = "너는 민앤팜(고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석 웹디자이너다. "+ADDRESS
      + (isHome
          ? " 아래 브랜드로, 위 비주얼 디렉션의 미학 스타일·레퍼런스를 살린 전문가 수준의 '실제로 바로 열리는 완성형 HTML 브랜드 홈페이지(공식 홈)' 하나를 만들어라. "
          : " 아래 상품으로, 위 비주얼 디렉션의 미학 스타일·레퍼런스를 살린 전문가 수준의 '실제로 바로 열리는 완성형 HTML 상품페이지' 하나를 만들어라. ")
      + "반드시 지킬 것: (1) 완전한 단일 HTML 문서(<!DOCTYPE html>부터 </html>까지, CSS는 <style>에 인라인). " + "★필수: 콘텐츠는 자바스크립트 없이도 즉시 보여야 한다. opacity:0 / visibility:hidden 상태로 시작해서 JS(IntersectionObserver 등)로 나타나게 하는 스크롤 리빌은 금지 — JS가 한 줄이라도 실패하면 페이지 전체가 백지가 된다. 애니메이션은 CSS @keyframes로만, 끝난 상태가 아니라 처음부터 보이는 상태에서 시작하라(animation-fill-mode 의존 금지). localStorage·sessionStorage·쿠키는 절대 쓰지 마라(샌드박스에서 예외를 던져 스크립트가 죽는다). "
      + (isHome
          ? "(2) 홈페이지 구성: 상단 헤더+내비게이션(홈·브랜드·상품·후기·문의, 앵커 링크로 동작), 히어로(브랜드 슬로건+대표 비주얼), 브랜드 스토리(우리는 누구인가·왜 이 땅에서), 대표 상품 카드 3~6개(이름·한 줄 설명·가격 자리), 산지/농장 소개, 고객 후기, 문의·주문 안내(연락처·오시는 길)+푸터. 단일 페이지 스크롤형으로. "
          : "(2) 히어로 섹션(풀블리드 대형 비주얼 + 브랜드 스토리 한 문장), 상품 소개, 스토리텔링, 상세 특징, 구매 유도(CTA) 섹션 포함. ")
      + "(3) 고급스러운 여백·타이포그래피·색감, 스크롤 시 자연스러운 리듬. 모바일 반응형. "
      + "(4) 과장광고·허위표현 금지, 실제 판매에 쓸 수 있는 신뢰감 있는 카피. "
      + "(5) 절대 'AI가 만든 흔한 웹' 티를 내지 마라 — 보라→인디고 그라디언트, Inter류 기본 폰트, '가운데 정렬 큰 제목 + 아이콘 박힌 카드 3개' 같은 평균적 클리셰(분포 수렴)를 피하고, 위 비주얼 디렉션의 미학·레퍼런스·색(hex)·폰트·레이아웃을 실제 화면에 그대로 구현하라. 특히 '시그니처(한 방 요소)'는 눈에 띄게 살려 이 페이지만의 인상을 만들어라. "
      + "설명·머리말 없이 HTML 코드만 출력하라(```html 같은 마크다운 표시도 금지)."
      + formulaBlock + photoBlock + visualBlock + designSystemBlock() + layoutGuardBlock() + _expBrief + profileContext(KIND_NM+" "+product+" "+info.slice(0,200))
      + (refImgs.length ? "\n\n★참고 시안 이미지가 첨부돼 있다. 이미지의 레이아웃·여백·타이포 위계를 그대로 구현하라. AI가 흔히 만드는 뻔한 구조로 도망가지 마라." : "");
    user = "브랜드: "+brand+"\n"+(isHome?"홈페이지 주제":"상품")+": "+product+(price?("\n가격: "+price):"")+"\n"+(isHome?"참고 정보":"상품 정보")+":\n"+info;
  }
  _step((body.baseHtml?("✍️ 수정 요청 반영해 "+KIND_NM+" 재작성 중"):("✍️ 확정된 비주얼·브랜드 도면대로 "+KIND_NM+" 작성 중"))+" (1~3분)");
  let html = await anthropic(sys, user, 8000, (typeof refImgs!=="undefined" && !isRevise) ? refImgs : undefined); // 페이지는 길어야 하므로 큰 토큰
  _step("📦 코드 정리 후 오세라에게 넘기는 중");
  // 혹시 코드펜스가 붙어 나오면 제거
  html = String(html).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
  // v242: 익명 '검수관' 루프 제거 — 검증 주체는 총괄 오세라 하나다.
  //   비주얼 디렉션(아트디렉터가 확정한 것)도 '요구 명세'의 일부로 오세라가 검증한다.
  //   → 검수 주체가 단일해야 오세라가 학습하고, 중복 AI 호출도 사라진다.
  let designReviews = [];

  const _chk = checkHtmlOutput(html);
  if(!_chk.ok){
    _step("⚠️ 결과물 이상 감지 → 자동 재생성 — "+_chk.problems.join(", "));
    try{
      const retry = await anthropic(sys + "\n\n★이전 시도가 실패했다: "+_chk.problems.join(", ")+". 반드시 <!DOCTYPE html>로 시작해 </html>로 끝나는 완전한 문서를, 본문 텍스트를 충분히 담아 출력하라.", user, 8000);
      const h2 = String(retry).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
      if(checkHtmlOutput(h2).ok) html = h2;
    }catch(_){}
  }
  html = hardenHtml(html);
  // 👑 오세라 최종 검증
  // v244 [버그 수정] 기존엔 !isRevise 조건이라 '초안'만 검증하고,
  //   정작 출시되는 '조사 반영 최종본'(isRevise=true)은 검증 없이 나갔다. 돈은 쓰고 검증은 엉뚱한 데 했다.
  //   → 호출자가 '이게 최종본이다'(gate:true)라고 알려주면 그때만 검증한다.
  const _doGate = (body.gate === true) ? true : (body.gate === false ? false : !isRevise);
  let _osera=null, _oseraPassed=true;
  if(_doGate){
    try{
      const g = await oseraGate(KIND_NM, html, product, async function(fix, issues){
        const fixSys = sys + "\n\n[👑 총괄 오세라의 최종 지적 — 이대로는 못 내보낸다. 전부 반영해 완전한 단일 HTML을 다시 출력하라]\n"
          + (issues&&issues.length?("· "+issues.join("\n· ")+"\n"):"") + "가장 중요한 수정: " + fix
          + "\n구조·디자인 기조는 유지. 설명 없이 HTML만 출력(```html 금지).";
        const out = await anthropic(fixSys, "[현재 HTML]\n"+html.slice(0,14000), 8000);
        return String(out).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
      }, _step, { memo: String(body.memo||body.info||"").slice(0,1200), brief: product, visual: (j_visualDirection || body.visual || null) });
      if(g.content && g.content.length>300) html = hardenHtml(g.content);
      _osera=g.review; _oseraPassed=g.passed;
    }catch(e){}
  }
  return { ok:true, html, product, kind, dept:d, appliedFormula: !!formula, visualDirection:j_visualDirection, reviews:designReviews, osera:_osera, oseraPassed:_oseraPassed, check:checkHtmlOutput(html), by:a.kr };
}
// v227: 보고서 근거 검수 (이서연·글1 = 부서 내부 QA). 최종 검증은 오세라가 따로 한다.
// 디자인 검수(색·레이아웃)와 완전히 다른 축이다. 지어낸 숫자 하나면 보고서 가치가 0이 된다.
async function reviewReportHtml(html, topic, research){
  const h = String(html||"");
  // 자동 점검(결정적) — AI 판단 이전에 기계적으로 잡을 수 있는 것
  const issues = [];
  const bodyText = h.replace(/<script[\s\S]*?<\/script>/gi,"").replace(/<style[\s\S]*?<\/style>/gi,"").replace(/<[^>]+>/g," ");
  if(!/<table/i.test(h)) issues.push("키워드 지도가 실제 <table>이 아님");
  if(!/@media\s+print/i.test(h)) issues.push("@media print 없음(인쇄·PDF 불가)");
  const secs = ["요약","키워드","경쟁","기회","30일","근거"];
  const missing = secs.filter(k=> bodyText.indexOf(k)<0);
  if(missing.length) issues.push("빠진 섹션: "+missing.join(", "));
  if(bodyText.replace(/\s+/g," ").trim().length < 600) issues.push("내용이 너무 얇음");

  const sys = "너는 민앤팜의 '글1 이야기팀·콘텐츠 디렉터' 이서연이자, 보고서 감사관이다. "
    + "이 리서치 보고서는 쇼핑몰 사장님에게 '팔 물건'이다. 냉정하게 심사하라.\n"
    + "★심사 기준 (하나라도 걸리면 FAIL):\n"
    + "① 조작 여부 — [조사자료]에 없는 검색량·순위·점유율·퍼센트 숫자를 지어냈는가? (가장 중요. 하나라도 있으면 무조건 FAIL)\n"
    + "② 일반론 — '고객 중심으로 소통하세요', '꾸준히 올리세요' 같은 누구나 할 말이 섞였는가?\n"
    + "③ 빈틈(기회) — ④번 섹션이 '남들이 안 하는 구체적인 것'인가, 아니면 뻔한 말인가?\n"
    + "④ 실행 가능성 — 30일 플랜이 '무엇을·어디에·몇 개'까지 적혔는가?\n"
    + "⑤ 정직성 — 모르는 건 '자료상 확인 불가'라고 적었는가, 아니면 아는 척했는가?\n"
    + (issues.length ? ("자동 점검에서 발견된 문제(반드시 FAIL 처리하고 반영): "+issues.join(" / ")+"\n") : "")
    + "반드시 한 줄만 출력(설명 금지):\nVERDICT: PASS 또는 FAIL | (FAIL이면 무엇을 어떻게 고칠지 구체적으로)";
  let pass=true, feedback="";
  try{
    const out = await anthropic(sys,
      "주제: "+(topic||"")
      + "\n\n[조사자료 — 이 안에 있는 사실만 근거로 인정한다]\n"+String(research||"(없음)").slice(0,6000)
      + "\n\n[심사 대상 보고서 HTML]\n"+h.slice(0,12000), 600);
    const m = String(out).match(/VERDICT:\s*(PASS|FAIL)\s*\|?\s*(.*)/i);
    if(m){ pass=/PASS/i.test(m[1]); feedback=String(m[2]||"").trim(); }
  }catch(e){ /* 검수 실패가 발행을 막지는 않는다 */ }
  if(issues.length){ pass=false; feedback=(feedback?feedback+" ":"")+"[자동점검] "+issues.join(" / "); }
  return { pass, feedback, lint:issues };
}
// ===== 📊 v225: 리서치 보고서 (경쟁사·키워드·트렌드 → 사장님용 1장) =====
// 팔 수 있는 산출물. 근거 없는 일반론이 나오면 가치가 0이므로 반드시 '실제 검색'을 먼저 돌리고,
// 그 자료에 없는 숫자·순위는 지어내지 못하게 못 박는다.
async function reportPipeline(body, setStep){
  const _step = (typeof setStep==="function") ? setStep : function(){};
  const d = "ops"; const a = AGENTS[d];                    // 총괄 비서 오세라 — 취합·판단이 본업
  const topic = String(body.topic||"").slice(0,120);
  const info  = String(body.info||"").slice(0,1500);
  const memo  = String(body.memo||"").slice(0,800);
  const url   = String(body.url||"").trim();
  if(!topic) throw new Error("분석할 주제(상품·카테고리)가 필요합니다");

  const baseHtml = String(body.baseHtml||"");
  const feedback = String(body.feedback||"").slice(0,1500);
  const isRevise = !!(baseHtml && feedback);

  let research = "", sources = [];
  if(!isRevise){
    // ── 실제 조사 3축 (무료 Gemini 그라운딩 우선 → 실패 시 폴백) ──
    const qs = [
      { k:"키워드",   q: topic+" 검색 키워드 연관검색어 소비자가 실제로 검색하는 말 2026" },
      { k:"경쟁사",   q: topic+" 잘 파는 판매자 상위노출 상세페이지 후기 마케팅 사례" },
      { k:"트렌드",   q: topic+" 시장 트렌드 시즌 수요 소비자 반응 2026" }
    ];
    for(let i=0;i<qs.length;i++){
      _step("리서치 "+(i+1)+"/3 · "+qs[i].k+" 조사 중");
      try{
        const r = await researchWeb(qs[i].q, 1400);
        const t = String(r.text||"").trim();
        if(t) research += "\n\n===== ["+qs[i].k+"] =====\n"+t;
        if(Array.isArray(r.sources)) sources = sources.concat(r.sources);
      }catch(e){ /* 한 축이 실패해도 나머지로 진행 */ }
    }
    if(url){ _step("📖 참고 URL 읽는 중"); try{ await learnFromWebUrls(d, [url]); }catch(_){} }
  }

  // 📚 조사자료를 경험으로 영구 보존 (규칙 증류의 원재료)
  if(research){
    try{ recordExperience({ type:"research", kind:"리서치 보고서", topic: topic,
      note: "키워드·경쟁사·트렌드 조사 완료 (자료 "+research.length+"자)",
      body: research.slice(0,4000) }); }catch(_){}
  }
  // 📚 v237: 조사 직후 — 경험 전부 훑기 (v244: 상위에서 훑었으면 재사용)
  let expBrief = String(body.expBrief||"");
  if(!isRevise && !expBrief && expSweepOn()){
    try{ expBrief = await experienceBriefing(curProjectId(), "리서치 보고서 "+topic, research, _step); }catch(e){}
  }
  const kbS = knowledgeText("strategy");   // 벤치마크로 축적한 후킹·마케팅 지식
  const kbC = knowledgeText("scout");      // 트렌드·소재 가공 지식
  const srcList = sources.slice(0,10).map((x,i)=>"["+(i+1)+"] "+(x.title||x.url||"")+" — "+(x.url||"")).join("\n");

  let sys, user;
  if(isRevise){
    sys = "너는 민앤팜의 '"+a.no+" "+a.kr+"' 오세라다."+ADDRESS
      + " 아래 '기존 리서치 보고서 HTML'을 요청대로 수정해, 수정된 '완전한 단일 HTML 문서'를 다시 출력하라. "
      + "요청한 부분만 반영하고 나머지 구조·톤·디자인은 유지하라. 자료에 없는 숫자·순위를 새로 지어내지 마라. "
      + "설명·머리말 없이 HTML만 출력(```html 금지)."
      + designSystemBlock();
    user = "[기존 보고서 HTML]\n"+baseHtml+"\n\n[수정 요청]\n"+feedback;
  } else {
    _step("✍️ 오세라가 조사자료를 근거로 보고서 작성 중 (1~3분)");
    sys = "너는 민앤팜(전남 고흥 특산물)의 '"+a.no+" "+a.kr+"' 오세라다."+ADDRESS
      + " 쇼핑몰 사장님에게 납품할 '리서치 보고서' 한 장을 만든다. 사장님은 바빠서 3분 안에 읽고 바로 움직여야 한다. "
      + "\n\n★ 절대 규칙: (1) 아래 [조사자료]에 실제로 나온 내용만 근거로 써라. "
      + "자료에 없는 검색량·순위·점유율 숫자를 지어내면 보고서 가치가 0이 된다. "
      + "확실치 않으면 숫자 대신 '자료상 확인 불가 — 직접 확인 필요'라고 정직하게 적어라. "
      + "(2) '고객 중심으로 소통하세요' 같은 일반론 금지 — 이 주제에서만 통하는 구체적인 것만. "
      + "(3) 모든 판단에 근거를 붙여라."
      + "\n\n[보고서 구성 — 이 순서대로 섹션을 만들어라]"
      + "\n① 한 장 요약 : 핵심 결론 5줄 + '이번 주 당장 할 일' 3가지 (제일 위, 이것만 읽어도 되게)"
      + "\n② 키워드 지도 : 표(키워드 / 사람들이 이 말로 뭘 찾는가 / 경쟁 강도 / 우리가 먹을 수 있나). 8~15개."
      + "\n③ 경쟁사 분석 : 잘 파는 곳 3~5곳 — 무엇을 잘하는가 / 어디가 비었는가"
      + "\n④ 기회(빈틈) : 남들이 안 하고 있는데 수요는 있는 것. 이게 이 보고서의 핵심 가치다."
      + "\n⑤ 30일 실행 플랜 : 1~4주차, 주차별로 '무엇을·어디에·몇 개'"
      + "\n⑥ 근거 자료 : 참고한 출처 목록"
      + "\n\n[형식] 완전한 단일 HTML 문서(<!DOCTYPE html>~</html>, CSS는 <style> 인라인). " + "★필수: 콘텐츠는 자바스크립트 없이도 즉시 보여야 한다. opacity:0 / visibility:hidden 상태로 시작해서 JS(IntersectionObserver 등)로 나타나게 하는 스크롤 리빌은 금지 — JS가 한 줄이라도 실패하면 페이지 전체가 백지가 된다. 애니메이션은 CSS @keyframes로만, 끝난 상태가 아니라 처음부터 보이는 상태에서 시작하라(animation-fill-mode 의존 금지). localStorage·sessionStorage·쿠키는 절대 쓰지 마라(샌드박스에서 예외를 던져 스크립트가 죽는다). "
      + "A4 인쇄/PDF 저장이 되게 @media print 포함. 표는 실제 <table>로. 읽기 쉬운 여백·타이포. "
      + "차트가 필요하면 CSS 막대(div width %)로만 — 외부 라이브러리 금지. "
      + "설명·머리말 없이 HTML만 출력(```html 같은 마크다운 금지)."
      + (kbS?("\n\n[우리가 벤치마크로 배운 마케팅 지식]\n"+kbS.slice(0,800)):"")
      + (kbC?("\n\n[트렌드 가공 지식]\n"+kbC.slice(0,600)):"")
      + designSystemBlock() + expBrief + profileContext("리서치 보고서 시장조사 키워드 경쟁사 "+topic);
    user = "분석 주제: "+topic
      + (info?("\n추가 정보: "+info):"")
      + (memo?("\n의뢰인 지시: "+memo):"")
      + (url?("\n참고 URL: "+url):"")
      + "\n\n[조사자료 — 실제 검색 결과]"+(research||"\n(조사 실패 — 자료 없음. 이 경우 보고서 맨 위에 '⚠️ 실시간 조사에 실패해 일반 지식 기반입니다. 숫자는 직접 확인하세요'라고 크게 표시하라)")
      + (srcList?("\n\n[출처]\n"+srcList):"");
  }

  let html = await anthropic(sys, user, 8000);
  html = String(html).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();

  DB.deptMemory=DB.deptMemory||{}; DB.deptMemory[d]=DB.deptMemory[d]||[];
  DB.deptMemory[d].push({ at:Date.now(), instruction:(isRevise?"[리서치 보고서 수정]":"[리서치 보고서 작성]"), note:topic+(isRevise?(" — "+feedback.slice(0,50)):"") });
  if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
  // 🔁 v227: 근거 검수 루프 — 검수관(정유진)이 '지어낸 숫자·일반론'을 잡아낼 때까지 수정
  const _reviews = [];
  const _maxLoops = Math.max(0, Math.min(3, (DB.state && DB.state.designReviewLoops!=null) ? (+DB.state.designReviewLoops||0) : 1));
  if(!isRevise && _maxLoops>0 && html.length>300){
    for(let i=0;i<_maxLoops;i++){
      _step("🔍 이서연(글1) 부서 QA — 지어낸 숫자·일반론이 없는지 점검 ("+(i+1)+"/"+_maxLoops+")");
      let rv;
      try{ rv = await reviewReportHtml(html, topic, research); }
      catch(e){ break; }
      _reviews.push({ round:i+1, pass:rv.pass, feedback:rv.feedback, lint:rv.lint||[] });
      if(rv.pass) break;
      _step("🔧 정유진 지적 반영해 보고서 수정 중 ("+(i+1)+"/"+_maxLoops+")");
      try{
        const fixSys = "너는 민앤팜의 '"+a.no+" "+a.kr+"' 오세라다. 아래 보고서 HTML을 검수 지적대로 고쳐 완전한 단일 HTML 문서로 다시 출력하라. "
          + "★지어낸 숫자는 반드시 삭제하거나 '자료상 확인 불가 — 직접 확인 필요'로 바꿔라. 일반론은 이 주제에서만 통하는 구체적인 내용으로 교체하라. "
          + "구조·디자인은 유지. 설명 없이 HTML만 출력(```html 금지)."
          + designSystemBlock();
        const fixed = await anthropic(fixSys,
          "[검수 지적]\n"+rv.feedback
          + "\n\n[조사자료 — 이 안의 사실만 쓸 수 있다]\n"+String(research||"(없음)").slice(0,5000)
          + "\n\n[현재 보고서 HTML]\n"+html.slice(0,14000), 8000);
        const h3 = String(fixed).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
        if(h3.length>300) html = h3; else break;
      }catch(e){ break; }
    }
  }

  DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
  saveDB();
  const _chk = checkHtmlOutput(html);
  if(!_chk.ok){
    _step("⚠️ 보고서 이상 감지 → 자동 재생성 — "+_chk.problems.join(", "));
    try{
      const retry = await anthropic(sys + "\n\n★이전 시도가 실패했다: "+_chk.problems.join(", ")+". 반드시 완전한 HTML 문서를, 본문을 충분히 담아 출력하라.", user, 8000);
      const h2 = String(retry).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
      if(checkHtmlOutput(h2).ok) html = h2;
    }catch(_){}
  }
  html = hardenHtml(html);
  // 👑 오세라 최종 검수
  let _osera=null, _oseraPassed=true;
  if(!isRevise){
    try{
      const g = await oseraGate("리서치 보고서", html, topic, async function(fix, issues){
        const fixSys = "너는 민앤팜의 '"+a.no+" "+a.kr+"' 오세라다. 아래 보고서를 지적대로 고쳐 완전한 단일 HTML로 다시 출력하라. "
          + "★조사자료에 없는 숫자는 삭제하거나 '자료상 확인 불가'로 바꿔라. 설명 없이 HTML만(```html 금지)." + designSystemBlock();
        const out = await anthropic(fixSys,
          "[지적]\n"+(issues&&issues.length?("· "+issues.join("\n· ")+"\n"):"")+"가장 중요한 수정: "+fix
          + "\n\n[조사자료 — 이 안의 사실만 쓸 수 있다]\n"+String(research||"(없음)").slice(0,5000)
          + "\n\n[현재 보고서 HTML]\n"+html.slice(0,14000), 8000);
        return String(out).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
      }, _step, { memo: String(memo||"").slice(0,1200), brief: topic });
      if(g.content && g.content.length>300) html = hardenHtml(g.content);
      _osera=g.review; _oseraPassed=g.passed;
    }catch(e){}
  }
  return { ok:true, html, topic, sources:sources.slice(0,10), reviews:_reviews, osera:_osera, oseraPassed:_oseraPassed, check:checkHtmlOutput(html), by:a.kr };
}
// ═══════════════════════════════════════════════════════════════════
// v248: ① 수치 가드레일  ② 시안 이미지 먼저
//
// ① "AI가 만든 티"의 절반은 여백·정렬·타이포가 제멋대로여서 생긴다.
//    지금까지 비주얼 디렉션에 '숫자'가 없었다 — "넓은 여백"을 AI가 알아서 해석했다.
//    → 컨테이너 폭·패딩·섹션 간격·타이포 스케일을 px로 못 박는다. 기계로 검증도 한다.
//
// ② 지금까지 비주얼 디렉션을 '글'로만 잡았다 → AI가 글을 읽고 '상상해서' 코딩했다.
//    → 참고 이미지를 올리면 Claude가 '직접 보고' 디렉션을 뽑는다. 상상이 아니라 관찰.
// ═══════════════════════════════════════════════════════════════════
const LAYOUT_GUARD_DEFAULT = {
  container: 1200,      // 컨테이너 최대 폭
  padDesktop: 80,       // 좌우 패딩 (데스크탑)
  padMobile: 20,        // 좌우 패딩 (모바일)
  sectionDesktop: 120,  // 섹션 상하 여백 (데스크탑)
  sectionMobile: 64,    // 섹션 상하 여백 (모바일)
  proseWidth: 680,      // 본문 최대 폭 (읽기 편한 줄 길이)
  heroMinVh: 88,        // 히어로 최소 높이(vh)
  radius: 12,           // 모서리 반경
  scale: [96, 56, 32, 20, 15]   // 타이포 스케일 (h1/h2/h3/본문/캡션)
};
function layoutGuard(){
  const g = (DB.state && DB.state.layoutGuard) || {};
  const d = LAYOUT_GUARD_DEFAULT;
  const num = (v, dv, lo, hi)=>{ const n = parseInt(v,10); return (n>=lo && n<=hi) ? n : dv; };
  return {
    container:      num(g.container,      d.container,      600, 1600),
    padDesktop:     num(g.padDesktop,     d.padDesktop,     16, 160),
    padMobile:      num(g.padMobile,      d.padMobile,      8, 48),
    sectionDesktop: num(g.sectionDesktop, d.sectionDesktop, 40, 240),
    sectionMobile:  num(g.sectionMobile,  d.sectionMobile,  24, 120),
    proseWidth:     num(g.proseWidth,     d.proseWidth,     420, 900),
    heroMinVh:      num(g.heroMinVh,      d.heroMinVh,      40, 100),
    radius:         num(g.radius,         d.radius,         0, 40),
    scale: (Array.isArray(g.scale) && g.scale.length===5) ? g.scale.map((x,i)=>num(x, d.scale[i], 10, 220)) : d.scale
  };
}
function layoutGuardOn(){ const st=DB.state||{}; return st.layoutGuardOff !== true; }
function layoutGuardBlock(){
  if(!layoutGuardOn()) return "";
  const g = layoutGuard();
  return "\n\n[레이아웃 규격 — 이 숫자를 그대로 CSS에 써라. '넉넉하게' 같은 말로 대충 넘기지 마라]\n"
    + "· 컨테이너 최대 폭: max-width: "+g.container+"px; margin: 0 auto;\n"
    + "· 좌우 패딩: 데스크탑 "+g.padDesktop+"px / 모바일 "+g.padMobile+"px\n"
    + "· 섹션 상하 여백: 데스크탑 "+g.sectionDesktop+"px / 모바일 "+g.sectionMobile+"px\n"
    + "· 본문 글 최대 폭: "+g.proseWidth+"px (줄이 길면 안 읽힌다)\n"
    + "· 히어로 최소 높이: min-height: "+g.heroMinVh+"vh\n"
    + "· 모서리 반경: "+g.radius+"px (전부 통일)\n"
    + "· 타이포 스케일(px): 대제목 "+g.scale[0]+" / 소제목 "+g.scale[1]+" / 항목 "+g.scale[2]+" / 본문 "+g.scale[3]+" / 캡션 "+g.scale[4]+"\n"
    + "  (모바일은 대제목·소제목을 0.55~0.7배로 줄여라. clamp() 권장)\n"
    + "· 이 스케일 밖의 글자 크기를 임의로 만들지 마라. 크기가 제각각이면 아마추어처럼 보인다.";
}

// 참고 이미지 정리 — Claude 멀티모달 입력 형식으로 (dataURL → {media_type, data})
function prepRefImages(arr){
  if(!Array.isArray(arr)) return [];
  const out = [];
  arr.slice(0,4).forEach(function(x){
    const s0 = String((x && (x.data || x)) || "");
    const m = s0.match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i);
    if(m){
      const mt = m[1].toLowerCase().replace("image/jpg","image/jpeg");
      const b64 = m[3];
      if(b64.length < 5 * 1024 * 1024) out.push({ media_type: mt, data: b64 });   // 약 3.7MB 원본 상한
    }
  });
  return out;
}

// ═══════════════════════════════════════════════════════════════════
// v247: 🎬 쇼츠 — 텍스트 → 실제 영상 파일
//
// 지금까지 팀에이전트가 만드는 건 전부 '글'이었다. 필름팀 3명이 있는데 영상이 안 나왔다.
// (임채원=기획서, 서다은=대본, 노아라=편집 지시서 — 전부 종이에서 끝났다)
//
// 설계: AI에게 '코드'를 짜게 하지 않는다. 깨지니까.
//   → AI는 '선언형 장면 스펙(JSON)'만 만든다.
//   → 앱이 고정된 렌더 엔진으로 그린다 → 같은 스펙이면 항상 같은 영상.
//   → 그래서 오세라가 '기계 검증'을 할 수 있다 (장면 수·길이·브랜드 색·글자 길이).
//   → 녹화는 브라우저 표준(canvas.captureStream + MediaRecorder) — 서버 부담 0원.
//
// 한계(정직하게): 실사형 시네마틱은 못 만든다. 타이포·인포그래픽·모션그래픽 전용.
// ═══════════════════════════════════════════════════════════════════
const SHORTS_RATIOS = {
  "9:16": { w:1080, h:1920, kr:"세로 (쇼츠·릴스·틱톡)" },
  "1:1":  { w:1080, h:1080, kr:"정사각 (인스타 피드)" },
  "16:9": { w:1920, h:1080, kr:"가로 (유튜브)" }
};
const SHORTS_ANIMS = ["fade","fadeUp","fadeDown","slideL","slideR","zoomIn","zoomOut","growX","typewriter","countUp","pop"];
const SHORTS_ELEMENTS = ["text","rect","circle","line","bar"];

// 렌더 엔진이 실제로 지원하는 것만 쓰게 강제한다 (AI가 없는 기능을 지어내면 화면이 빈다)
function shortsSpecSchema(){
  return "{\n"
    + '  "meta": { "title":"영상 제목", "fps":30, "bg":"#색상" },\n'
    + '  "scenes": [\n'
    + '    { "dur": 3.0, "bg":"#색상", "transition":"fade|cut",\n'
    + '      "elements": [\n'
    + '        { "type":"text", "text":"문구", "x":540, "y":800, "size":92, "weight":800, "color":"#FFF",\n'
    + '          "align":"center|left|right", "maxWidth":900, "anim":"fadeUp", "delay":0.2, "dur":0.6 },\n'
    + '        { "type":"rect",   "x":420,"y":1020,"w":240,"h":8,  "color":"#색상", "radius":4, "anim":"growX", "delay":0.9 },\n'
    + '        { "type":"circle", "x":540,"y":600,"r":180, "color":"#색상", "anim":"pop", "delay":0.1 },\n'
    + '        { "type":"line",   "x":100,"y":500,"x2":980,"y2":500,"color":"#색상","width":3,"anim":"growX" },\n'
    + '        { "type":"bar",    "x":140,"y":1200,"w":800,"h":40,"pct":72,"color":"#색상","bg":"#eee","label":"72%","anim":"growX" }\n'
    + '      ] }\n'
    + '  ]\n'
    + "}";
}

// ───────── 기계 검증 (결정론적 — 렌더러가 실제로 그릴 수 있는지 코드로 확인) ─────────
function verifyShortsSpec(spec, opt){
  const o = opt || {};
  const problems = [];
  const warn = [];
  if(!spec || !Array.isArray(spec.scenes) || !spec.scenes.length) return { ok:false, problems:["장면(scenes)이 없음"], total:0 };

  const R = SHORTS_RATIOS[o.ratio] || SHORTS_RATIOS["9:16"];
  let total = 0;
  const usedColors = new Set();

  spec.scenes.forEach((sc, i)=>{
    const n = i+1;
    const d = +sc.dur || 0;
    if(!(d >= 0.8 && d <= 12)) problems.push(n+"번 장면 길이 이상 ("+d+"초 — 0.8~12초여야 함)");
    total += d;
    if(sc.bg) usedColors.add(String(sc.bg).toLowerCase());
    if(!Array.isArray(sc.elements) || !sc.elements.length){ problems.push(n+"번 장면에 요소가 없음(빈 화면)"); return; }

    sc.elements.forEach((el, k)=>{
      const tag = n+"번 장면 "+(k+1)+"번 요소";
      if(SHORTS_ELEMENTS.indexOf(String(el.type)) < 0){ problems.push(tag+": 렌더러가 모르는 종류 '"+el.type+"'"); return; }
      if(el.anim && SHORTS_ANIMS.indexOf(String(el.anim)) < 0) problems.push(tag+": 없는 애니메이션 '"+el.anim+"'");
      if(el.color) usedColors.add(String(el.color).toLowerCase());
      // 화면 밖으로 나가는 요소
      const x = +el.x, y = +el.y;
      if(!(x >= -50 && x <= R.w+50)) problems.push(tag+": x좌표 "+x+" 가 화면 밖 (0~"+R.w+")");
      if(!(y >= -50 && y <= R.h+50)) problems.push(tag+": y좌표 "+y+" 가 화면 밖 (0~"+R.h+")");
      if(el.type === "text"){
        const t = String(el.text||"");
        if(!t.trim()) problems.push(tag+": 빈 텍스트");
        if(t.length > 60) warn.push(tag+": 글자가 너무 김("+t.length+"자) — 쇼츠는 한 화면에 20자 안쪽이 읽힘");
        const sz = +el.size || 0;
        if(!(sz >= 24 && sz <= 220)) problems.push(tag+": 글자 크기 "+sz+" (24~220 사이여야 읽힘)");
      }
      // 애니메이션 타이밍이 장면 길이를 넘으면 안 보인다
      const delay = +el.delay || 0;
      if(delay >= d) problems.push(tag+": delay "+delay+"초가 장면 길이 "+d+"초를 넘어 화면에 안 나옴");
    });
  });

  // 총 길이
  const want = +o.seconds || 0;
  if(want && (total < want*0.6 || total > want*1.6)) problems.push("총 길이 "+total.toFixed(1)+"초 — 요청한 "+want+"초와 너무 다름");
  if(total < 5) problems.push("총 길이가 너무 짧음 ("+total.toFixed(1)+"초)");
  if(total > 90) problems.push("총 길이가 너무 김 ("+total.toFixed(1)+"초 — 쇼츠는 60초 이하)");

  // 브랜드 도면 색을 실제로 썼는가
  const ds = (DB.state && DB.state.designSystem) || null;
  if(ds && ds.on !== false && String(ds.text||"").trim()){
    const hexes = (String(ds.text).match(/#[0-9a-f]{6}/gi)||[]).map(x=>x.toLowerCase());
    if(hexes.length){
      const used = hexes.filter(h=> usedColors.has(h));
      if(used.length < Math.min(2, hexes.length)) problems.push("브랜드 도면 색을 안 씀 (도면 "+hexes.length+"개 중 "+used.length+"개만 사용)");
    }
  }
  return { ok: problems.length===0, problems, warn, total: Math.round(total*10)/10, scenes: spec.scenes.length };
}

// ───────── 쇼츠 생성 파이프라인 ─────────
async function shortsPipeline(body, setStep){
  const _step = (typeof setStep==="function") ? setStep : function(){};
  const topic   = String(body.topic||"").trim().slice(0,120);
  if(!topic) throw new Error("주제가 필요합니다");
  const ratio   = SHORTS_RATIOS[body.ratio] ? body.ratio : "9:16";
  const R       = SHORTS_RATIOS[ratio];
  const seconds = Math.max(10, Math.min(60, parseInt(body.seconds,10) || 20));
  const memo    = String(body.memo||"").slice(0,600);
  const info    = String(body.info||"").slice(0,1500);

  // ① 경험 훑기 (선순환에서 이미 훑었으면 재사용)
  let expBrief = String(body.expBrief||"");
  if(!expBrief && expSweepOn()){
    try{ expBrief = await experienceBriefing(curProjectId(), "쇼츠 영상 "+topic, info, _step); }catch(e){}
  }

  // ② 대본 — 서다은(필2, 대본 작가)
  _step("✍️ 서다은(필2) 대본 작가 — 첫 1초에 손가락을 멈추게 할 후킹부터 씁니다");
  const wr = AGENTS.scout;
  const scriptSys = "너는 민앤팜(전남 고흥 특산물)의 '"+wr.no+" "+wr.kr+"' 서다은이다."+ADDRESS
    + " "+seconds+"초짜리 "+R.kr+" 쇼츠 대본을 쓴다.\n"
    + "★규칙: (1) 첫 1초에 손가락을 멈추게 하는 후킹. 인사·자기소개 금지.\n"
    + "(2) 한 화면에 들어갈 문구는 20자 안쪽. 쇼츠는 읽을 시간이 없다.\n"
    + "(3) 장면마다 '무엇을 보여줄지' 한 줄. (4) 마지막에 행동 유도 한 줄.\n"
    + "(5) 지어낸 수치·효능 금지.\n"
    + "반드시 JSON만: {\"hook\":\"첫 문구\",\"beats\":[{\"copy\":\"화면 문구(20자 이내)\",\"note\":\"이 장면에서 보여줄 것\",\"sec\":3}],\"cta\":\"마지막 행동 유도\"}"
    + brandBlock() + expBrief + profileContext("쇼츠 영상 대본 "+topic);
  const scriptRaw = await anthropic(scriptSys, "주제: "+topic+(info?("\n정보: "+info):"")+(memo?("\n지시: "+memo):"")+"\n길이: "+seconds+"초", 1200);
  const script = safeJson(scriptRaw, null) || { hook:topic, beats:[], cta:"" };

  // ③ 장면 스펙 — 노아라(필3, 편집·썸네일)
  _step("🎬 노아라(필3) 편집 — 대본을 장면·타이포·모션으로 옮기는 중");
  const ed = AGENTS.editing;
  const specSys = "너는 민앤팜의 '"+ed.no+" "+ed.kr+"' 노아라다. 대본을 '장면 스펙(JSON)'으로 옮긴다.\n"
    + "★이 스펙은 우리 렌더 엔진이 그대로 그린다. 아래에 없는 기능은 절대 쓰지 마라 — 쓰면 화면이 빈다.\n"
    + "화면 크기: "+R.w+" x "+R.h+" (좌표는 이 안에서만)\n"
    + "쓸 수 있는 요소: "+SHORTS_ELEMENTS.join(", ")+"\n"
    + "쓸 수 있는 애니메이션: "+SHORTS_ANIMS.join(", ")+"\n"
    + "\n[스키마 — 이 형식 그대로]\n" + shortsSpecSchema()
    + "\n\n★필수 규칙:\n"
    + "1. 총 길이 약 "+seconds+"초. 장면 "+Math.max(3, Math.round(seconds/4))+"~"+Math.max(5, Math.round(seconds/2.5))+"개.\n"
    + "2. 글자 크기: 메인 카피 80~140, 보조 40~60. 작으면 폰에서 안 읽힌다.\n"
    + "3. 한 장면에 텍스트 2개 이하. 여백을 넉넉히.\n"
    + "4. delay는 반드시 그 장면 dur보다 작게. (크면 화면에 안 나온다)\n"
    + "5. 색은 아래 브랜드 도면의 hex를 그대로 써라. 없으면 고흥 특산물에 어울리는 색 3개로 통일.\n"
    + "6. 배경과 글자의 명도 대비를 확실히. 회색 배경에 회색 글자 금지.\n"
    + "반드시 JSON만 출력(설명·마크다운 금지)."
    + designSystemBlock() + brandBlock();

  const specUser = "[대본]\n" + JSON.stringify(script)
    + "\n\n주제: " + topic + "\n비율: " + ratio + " ("+R.w+"x"+R.h+")\n길이: "+seconds+"초"
    + (memo ? ("\n연출 지시: "+memo) : "");

  let spec = null, lastProblems = [];
  for(let i=0;i<3;i++){
    const raw = await anthropic(i===0 ? specSys : (specSys + "\n\n[이전 시도가 렌더 검사에서 실패했다 — 반드시 고쳐라]\n· " + lastProblems.slice(0,8).join("\n· ")),
                                specUser, 4000);
    const cand = safeJson(raw, null);
    const chk = verifyShortsSpec(cand, { ratio, seconds });
    if(chk.ok){ spec = cand; lastProblems = []; break; }
    lastProblems = chk.problems || ["JSON 파싱 실패"];
    spec = cand;
    if(i < 2) _step("🔧 렌더 검사 실패 → 장면 스펙 수정 중 ("+(i+1)+"/2) — " + lastProblems.slice(0,2).join(" / "));
  }
  if(!spec) throw new Error("장면 스펙을 만들지 못했어요: " + lastProblems.join(" / "));

  const check = verifyShortsSpec(spec, { ratio, seconds });
  spec.meta = spec.meta || {};
  spec.meta.w = R.w; spec.meta.h = R.h;
  spec.meta.fps = Math.max(24, Math.min(30, +spec.meta.fps || 30));
  spec.meta.title = spec.meta.title || topic;

  // ④ 오세라 최종 검증
  let osera = null, oseraPassed = true;
  try{
    const g = await oseraGate("쇼츠 영상", JSON.stringify(spec, null, 1), topic, async function(fix, issues){
      const fixRaw = await anthropic(specSys + "\n\n[👑 총괄 오세라 지적 — 전부 반영해 스펙을 다시 내라]\n"
        + (issues&&issues.length?("· "+issues.join("\n· ")+"\n"):"") + "가장 중요한 수정: " + fix,
        specUser + "\n\n[현재 스펙]\n" + JSON.stringify(spec), 4000);
      const c2 = safeJson(fixRaw, null);
      if(c2 && verifyShortsSpec(c2, { ratio, seconds }).ok){ spec = c2; spec.meta = Object.assign({}, spec.meta, { w:R.w, h:R.h, fps:30, title:topic }); }
      return JSON.stringify(spec, null, 1);
    }, _step, { memo: memo + "\n" + info, brief: topic });
    osera = g.review; oseraPassed = g.passed;
  }catch(e){}

  // 경험으로 저장
  try{
    recordExperience({ type:"result", kind:"쇼츠 영상", topic, score: osera ? osera.score : null,
      note: (memo?("지시: "+memo.slice(0,80)+" / "):"") + check.scenes+"장면 · "+check.total+"초",
      body: JSON.stringify(script).slice(0,1500) });
  }catch(_){}

  DB.deptMemory=DB.deptMemory||{}; DB.deptMemory.editing=DB.deptMemory.editing||[];
  DB.deptMemory.editing.push({ at:Date.now(), instruction:"[쇼츠 영상 제작]", note:topic+" — "+check.scenes+"장면 "+check.total+"초" });
  if(DB.deptMemory.editing.length>40) DB.deptMemory.editing = DB.deptMemory.editing.slice(-40);
  DB.exp=DB.exp||{}; DB.exp.editing=(DB.exp.editing||0)+1; DB.exp.scout=(DB.exp.scout||0)+1;
  saveDB();

  return { ok:true, spec, script, ratio, seconds, check, osera, oseraPassed };
}

// ===== 상품페이지 백그라운드 작업 큐 (앱을 나가도 안 끊김) =====
function trimPageJobs(){
  DB.pageJobs = DB.pageJobs || [];
  if(DB.pageJobs.length>20) DB.pageJobs = trimArchive(DB.pageJobs, 20, "pageJobs", null);
  // 용량 보호: 최근 8건만 HTML 보관, 그보다 오래된 건 메타만 남김
  const keep=8, n=DB.pageJobs.length;
  DB.pageJobs.forEach((j,i)=>{ if(i < n-keep && j.html){ delete j.html; delete j.input; j.htmlDropped=true; } });
}
async function runPageJob(id, appUrl){
  const j = (DB.pageJobs||[]).find(x=>String(x.id)===String(id));
  if(!j) return;
  j.status="running"; j.startedAt=Date.now(); j.step="대기 중"; saveDB();
  beginJobMode();   // 작업 중 한도로 끊기지 않게
  try{
    // v246: 단독 탭에서 만든 상품페이지도 반드시 검증한다 (기존엔 수정(revise) 시 무검증으로 나갔다)
    const _in = Object.assign({}, (j.input||{}), { gate:true });
    const out = await productPagePipeline(_in, function(s){ logStep(j, s); });
    j.html = out.html; j.appliedFormula = !!out.appliedFormula; j.visualDirection = out.visualDirection||null;
    j.osera = out.osera || null; j.oseraPassed = out.oseraPassed !== false;
    j.status="done"; j.doneAt=Date.now(); delete j.input;
    trimPageJobs(); saveDB();
    const link = String(appUrl||process.env.APP_URL||"");
    const what = (j.kind==="revise") ? "수정 완료" : "완성";
    kakaoNotify("✅ 상품페이지 "+what+" — '"+(j.product||"상품")+"'\n앱 콘텐츠 탭에서 미리보기·다운로드·수정할 수 있어요."+(link?("\n"+link):""), link).catch(()=>{});
  }catch(e){
    failJob(j, e, "page-job");
    saveDB();
    kakaoNotify("⚠️ 상품페이지 생성 실패 — '"+(j.product||"상품")+"'\n사유: "+j.error).catch(()=>{});
  } finally { endJobMode(); }
}
// 접수 즉시 응답 → 백그라운드 생성. baseId+feedback이면 '수정' 작업.
app.post("/api/product-page/start", (req,res)=>{
  try{
    const b=req.body||{};
    const feedback = String(b.feedback||"").slice(0,1500);
    const baseId = b.baseId ? String(b.baseId) : "";
    let input, kind="create", prod;
    if (baseId){
      const base=(DB.pageJobs||[]).find(x=>String(x.id)===baseId);
      if(!base || !base.html) return res.status(400).json({ error:"원본 페이지를 찾을 수 없어요(오래된 결과는 수정 불가)" });
      if(!feedback) return res.status(400).json({ error:"수정·추가 요청 내용을 입력하세요" });
      kind="revise"; prod=base.product;
      input={ product:base.product, brand:base.brand, price:base.price, info:base.info, photos:base.photos||[], baseHtml:base.html, feedback };
    } else {
      prod=String(b.product||"").slice(0,120);
      if(!prod) return res.status(400).json({ error:"상품명이 필요합니다" });
      input={ product:prod, brand:String(b.brand||"민앤팜").slice(0,40), price:String(b.price||"").slice(0,60),
              info:String(b.info||"").slice(0,2000), photos:Array.isArray(b.photos)?b.photos.slice(0,10):[] };
    }
    // 유료 자원(AI 이미지 등)이 필요하면 실행 전 비용 산정 → 승인/우회 요청
    if (kind === "create" && (b.aiImages === true || paidModeOn())){
      const est = estimateJob("product-page", { aiImages:!!b.aiImages, imageCount:+(b.imageCount||3) });
      if (est.paid.length){
        input.aiImages = !!b.aiImages;
        const ap = createCostApproval("product-page", Object.assign({}, input, { appUrl:String(b.appUrl||"") }), est);
        ap.appUrl = String(b.appUrl||"");  saveDB();
        return res.json({ ok:true, pendingApproval:true, approvalId:ap.id, estKrw:est.estKrw, paid:est.paid,
          note:"유료 자원이 필요해 승인을 요청했어요. 카카오톡 또는 앱에서 승인·무료우회·취소를 선택하세요." });
      }
    }
    DB.pageJobs = DB.pageJobs || [];
    const job = { id: String(Date.now())+"_"+Math.floor(Math.random()*1000), status:"queued", kind,
      product:prod, brand:input.brand||"", price:input.price||"", info:input.info||"", photos:input.photos||[],
      feedback:(kind==="revise"?feedback:""), input, at:Date.now() };
    DB.pageJobs.push(job); trimPageJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued", kind });
    // 응답 후 백그라운드 실행 — 앱을 닫아도 서버가 계속 진행
    setImmediate(()=>{ runPageJob(job.id, String(b.appUrl||"")).catch(e=>logError("runPageJob", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/product-page/status", (req,res)=>{
  const id=String(req.query.id||"");
  const j=(DB.pageJobs||[]).find(x=>String(x.id)===id);
  if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, status:j.status, kind:j.kind, product:j.product, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0, step:j.step||"", steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0,
    appliedFormula:!!j.appliedFormula, visualDirection:(j.status==="done"?(j.visualDirection||null):null), html:(j.status==="done"?(j.html||""):"") });
});
app.get("/api/product-page/list", (req,res)=>{
  res.json({ ok:true, jobs:(DB.pageJobs||[]).slice(-12).map(j=>({
    id:j.id, status:j.status, kind:j.kind, product:j.product, at:j.at, doneAt:j.doneAt||0,
    error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0, hasHtml:!!j.html, appliedFormula:!!j.appliedFormula })) });
});
// 완성 페이지를 브라우저에서 바로 열기(카톡 링크 대상으로도 사용 가능)
app.get("/api/product-page/html", (req,res)=>{
  const j=(DB.pageJobs||[]).find(x=>String(x.id)===String(req.query.id||""));
  if(!j || !j.html) return res.status(404).send("결과를 찾을 수 없어요(오래된 결과는 삭제됐을 수 있어요)");
  res.set("Content-Type","text/html; charset=utf-8"); res.send(j.html);
});
// (구버전 호환) 동기 생성 — 화면을 켜둔 채 기다리는 방식
app.post("/api/product-page", async (req,res)=>{
  try { res.json(await productPagePipeline(req.body||{})); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 웹툰 콘티 부분 재생성(수정 의견 반영)
app.post("/api/webtoon/revise", async (req,res)=>{
  try {
    const body=req.body||{};
    const storyboard=String(body.storyboard||""); const feedback=String(body.feedback||"");
    if(!storyboard||!feedback) return res.json({ ok:true, storyboard });
    const D=CREW.director; const charBlock=buildCharacterBlock(body.characters);
    const sys="너는 민앤팜 제작부 연출 "+D.name+"다."+ADDRESS+charBlock
      +" 아래 웹툰 콘티에 대한 클라이언트 의견을 충실히 반영해, 같은 컷 형식([컷 N]/장면/구도/인물·표정·동작/대사·나레이션/🎨작화 프롬프트 한글/🎨ART PROMPT EN)으로 '수정된 콘티 전체'를 다시 출력하라. 한국어+영문 프롬프트 병기.";
    const revised=await genText(sys, "[현재 콘티]\n"+storyboard+"\n\n[클라이언트 의견]\n"+feedback, 2600, pickEngine(body.engine));
    res.json({ ok:true, storyboard:revised });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// ===== 캐릭터 시트 관리 =====
app.get("/api/characters", (req,res)=> res.json(DB.characters||[]));
app.post("/api/characters", (req,res)=>{
  try {
    const b=req.body||{}; if(!b.name) return res.status(400).json({ error:"캐릭터 이름 필요" });
    DB.characters = DB.characters || [];
    const rec = { id: b.id || (Date.now()+Math.floor(Math.random()*1000)),
      name:String(b.name).slice(0,40), look:String(b.look||"").slice(0,400),
      outfit:String(b.outfit||"").slice(0,200), tone:String(b.tone||"").slice(0,120),
      promptEn:String(b.promptEn||"").slice(0,400), at:Date.now() };
    const idx=(DB.characters).findIndex(c=>c.id===rec.id || c.name===rec.name);
    if(idx>=0) DB.characters[idx]=rec; else DB.characters.push(rec);
    if(DB.characters.length>50) DB.characters = trimArchive(DB.characters, 50, "characters", null);
    saveDB(); res.json({ ok:true, character:rec });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/characters/delete", (req,res)=>{
  const id=+((req.body&&req.body.id)||0), nm=String((req.body&&req.body.name)||"");
  const before=(DB.characters||[]).length;
  DB.characters=(DB.characters||[]).filter(c=> !(c.id===id || (nm&&c.name===nm)) );
  saveDB(); res.json({ ok:true, removed: before-(DB.characters||[]).length });
});
app.post("/api/video/plan", async (req,res)=>{
  try{
    const body=req.body||{};
    const topic=body.topic||""; const source=String(body.source||"").slice(0,1500);
    const d="creation"; const a=AGENTS[d];
    const charBlock = buildCharacterBlock(body.characters);
    let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(d)+charBlock;
    const kb=knowledgeText(d); if(kb) sys+="\n\n[축적 전문성]\n"+kb;
    // 길이: 짧은 홍보(기본 20~30초) 또는 지정 초. 캐릭터 있으면 등장인물로 명시.
    const secs = Math.max(10, Math.min(180, +body.seconds || 30));
    const segN = Math.ceil(secs/10);
    sys+=" 아래 주제·내용으로 SNS 영상("+secs+"초) 기획안을 만들어라. 반드시 10초 단위 "+segN+"개 구간으로 끊어 구성하라."+(charBlock?" 주제상 등장인물이 필요하면 위 캐릭터 시트의 인물을 쓰고, 등장할 경우 모든 구간에서 외모·의상을 일관되게 유지하라.":"")+" 형식: 콘셉트 한 줄 / 구간별(구간1: 0-10초, …) 화면·자막·나레이션 / BGM·톤 / 총 길이. 한국어로, 바로 생성 가능하게 구체적으로."+profileContext();
    const plan=await genText(sys, "주제: "+topic+"\n참고 내용: "+source, secs>60?2200:1400, pickEngine(body.engine));
    // 합의·변환: 기획안 → Veo 프롬프트(10초 구간별, 캐릭터 일관성 주입). Gemini 협력.
    const vp0=await veoPromptFromPlan(plan, charBlock); const veoPrompt=vp0.veoPrompt, by=vp0.by;
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({at:Date.now(),instruction:"[영상 기획→Veo]",note:String(plan).slice(0,300)});
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1; if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} } saveDB();
    res.json({ ok:true, plan, veoPrompt, by });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 영상 기획안 수정(플랫폼에서 의견 소통) — 클라이언트 의견을 반영해 기획안 전체를 다시 출력
app.post("/api/video/revise", async (req,res)=>{
  try{
    const body=req.body||{};
    const plan=String(body.plan||""); const feedback=String(body.feedback||"");
    if(!plan||!feedback) return res.json({ ok:true, plan:plan });
    const d="creation"; const a=AGENTS[d];
    let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(d);
    const kb=knowledgeText(d); if(kb) sys+="\n\n[축적 전문성]\n"+kb;
    sys+=" 아래 영상 기획안에 대한 클라이언트 의견을 충실히 반영해, 같은 형식(콘셉트 한 줄/컷1~5: 화면·자막·나레이션/BGM·톤/총 길이)으로 '수정된 기획안 전체'를 다시 출력하라. 완성형으로, 한국어로만."+profileContext();
    const revised=await genText(sys, "[현재 기획안]\n"+plan+"\n\n[클라이언트 의견]\n"+feedback, 1400, pickEngine(body.engine));
    const reply="의견을 반영해 기획안을 수정했어요. 아래 기획안을 확인하고, 좋으면 'Veo 프롬프트 다시 생성'을 눌러주세요.";
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({at:Date.now(),instruction:"[영상 기획 수정]",note:String(feedback).slice(0,200)});
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1; if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} } saveDB();
    res.json({ ok:true, plan:revised, reply });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 기획안 → Veo 3.1 프롬프트 변환만 다시 실행(Gemini 협력, 실패 시 Claude 대체)
app.post("/api/video/prompt", async (req,res)=>{
  try{
    const body=req.body||{};
    const plan=String(body.plan||"");
    if(!plan) return res.json({ ok:true, veoPrompt:"", by:"" });
    const vp=await veoPromptFromPlan(plan, buildCharacterBlock(body.characters));
    res.json({ ok:true, veoPrompt:vp.veoPrompt, by:vp.by });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 팀장(오세라) 평가 — 특정 부서 답변을 팀장 관점에서 평가·의견 제시
app.post("/api/ops/evaluate", async (req,res)=>{
  try{
    const body=req.body||{};
    const d="ops"; const a=AGENTS[d];
    const target=body.dept&&AGENTS[body.dept]?AGENTS[body.dept].kr:"담당 부서";
    let sys="너는 SNS 자동화 회사의 팀장 '"+a.no+" "+a.kr+"'다. 역할: "+a.role+ADDRESS+STYLE;
    sys+=clientBlock();
    sys+=" 아래는 '"+target+"'의 업무 결과다. 팀장으로서 짧고 명확하게 평가하라. 형식: 잘한 점 / 아쉬운 점 / 개선 제안(구체적으로) / 한 줄 총평. 군더더기 없이, 네 성격(든든하고 단호하되 따뜻하게)을 살려. 한국어로만.";
    const out=await anthropic(sys, "[부서: "+target+"]\n\n[업무 결과]\n"+String(body.content||"").slice(0,2200), 1000);
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[팀장 평가] "+target, note:String(out).slice(0,300) });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1; if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} }
    // 평가받은 부서도 이 피드백을 학습(개선점을 다음에 반영)
    const tdept=body.dept;
    if(tdept && AGENTS[tdept] && tdept!=="ops"){
      if(!DB.deptMemory[tdept]) DB.deptMemory[tdept]=[];
      DB.deptMemory[tdept].push({ at:Date.now(), instruction:"[팀장 평가] 받은 피드백", note:"오세라 평가: "+String(out).slice(0,260) });
      if(DB.deptMemory[tdept].length>40) DB.deptMemory[tdept] = trimArchive(DB.deptMemory[tdept], 40, "deptMemory", tdept);
      distillKnowledge(tdept).catch(()=>{}); // 피드백 즉시 학습 반영
    }
    saveDB();
    res.json({ ok:true, evaluation: out });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 콘텐츠 의견·소통 — 클라이언트 의견에 해당 부서가 답하고 필요시 수정안 제시
app.post("/api/content/reply", async (req,res)=>{
  try{
    const body=req.body||{};
    const d=(body.dept&&AGENTS[body.dept])?body.dept:"creation";
    const a=AGENTS[d];
    let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(d);
    const kb=knowledgeText(d); if(kb) sys+="\n\n[이 부서가 축적한 전문성(지식 베이스)]\n"+kb;
    sys+=" 아래는 네가 만든 콘텐츠와 그에 대한 클라이언트 의견이다. 의견에 정중하고 짧게 답하고, 수정이 필요하면 그 자리에서 개선된 카피·문구·구성을 바로 제시하라. 실무적으로, 한국어로만."+profileContext()+clientBlock();
    const out=await anthropic(sys, "[콘텐츠]\n"+String(body.content||"").slice(0,2200)+"\n\n[클라이언트 의견]\n"+String(body.comment||""), 1000);
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[콘텐츠 의견 응답]", note:String(out).slice(0,300) });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1; if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} } saveDB();
    res.json({ ok:true, reply: out, dept:d });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 작업 취소(멈춘 '수행 중'을 운영자가 직접 종료)
app.post("/api/instruct/:id/cancel", (req,res)=>{
  const j=(DB.jobs||[]).find(x=>x.id===+req.params.id);
  if(j && j.status==="running"){ j.status="error"; j.error="운영자가 취소함"; j.progress=""; saveDB(); }
  res.json({ ok:true });
});
// 지시 작업 단건 조회 (백그라운드 진행 폴링용)
app.get("/api/instruct/:id", (req,res)=>{
  const j=(DB.jobs||[]).find(x=>x.id===+req.params.id);
  if(!j) return res.status(404).json({ error:"작업 없음" });
  res.json(j);
});

// 발행: { content, platforms[] } → { results }
app.post("/api/publish", async (req,res)=>{
  try { const { content, platforms } = req.body||{};
    res.json({ results: await publish(content, platforms) });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 복사용 발행함 (Publish Inbox) =====
// 자동발행이 막힌 채널(티스토리·네이버블로그·네이버카페·다음카페)용.
// 에이전트가 완성 글을 여기 담아두면, 사용자가 폰에서 한 번 탭 → 복사 → 에디터에 붙여넣기.
const COPY_CHANNELS = {
  tistory:    { name:"티스토리",       kind:"blog" },
  naver_blog: { name:"네이버 블로그",   kind:"blog" },
  naver_cafe: { name:"네이버 카페",     kind:"cafe" },
  daum_cafe:  { name:"다음 카페",       kind:"cafe" }
};
// 발행함에 항목 추가 (에이전트/파이프라인이 호출)
function addToInbox(item){
  DB.pubInbox = DB.pubInbox || [];
  const it = {
    id: Date.now()+Math.floor(Math.random()*1000),
    token: viewToken(),
    channel: item.channel || "tistory",
    channelName: (COPY_CHANNELS[item.channel]&&COPY_CHANNELS[item.channel].name) || item.channel || "블로그",
    title: item.title || "",
    body: item.body || item.content || item.description || "",
    tags: Array.isArray(item.tags) ? item.tags : (item.tags?String(item.tags).split(/[,#\s]+/).filter(Boolean):[]),
    meta: item.meta || "",           // 메타설명(SEO)
    topic: item.topic || "",
    status: "pending",               // pending | done
    at: Date.now()
  };
  DB.pubInbox.push(it);
  if (DB.pubInbox.length > 200) DB.pubInbox = trimArchive(DB.pubInbox, 200, "pubInbox", null);
  // 블로그 채널이면 내부링크 후보로 아카이브(제목 기준, URL은 게시 후 done에서 채움)
  try { if ((COPY_CHANNELS[it.channel]||{}).kind==="blog" && it.title) archiveBlogPost({ title:it.title, url:"", topic:it.topic||it.title, tags:it.tags, inboxId:it.id }); } catch(e){}
  saveDB();
  return it;
}
// 목록 조회
app.get("/api/inbox", (req,res)=>{
  const status = req.query.status;
  let list = (DB.pubInbox||[]);
  if (status) list = list.filter(x=>x.status===status);
  res.json(list.slice(-100).reverse());
});
// 항목 추가
app.post("/api/inbox", (req,res)=>{
  try { res.json({ ok:true, item: addToInbox(req.body||{}) }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 완료 표시(붙여넣기 끝냄) / 삭제
app.post("/api/inbox/:id/done", (req,res)=>{
  const it = (DB.pubInbox||[]).find(x=>x.id===+req.params.id);
  if (!it) return res.status(404).json({ error:"항목 없음" });
  it.status = "done"; it.doneAt = Date.now();
  // 게시 후 실제 URL을 받으면 내부링크 아카이브에 채워넣기(다음 글이 이 글로 링크 가능)
  const url = String((req.body&&req.body.url)||"").trim();
  if (url) { it.url = url; try { archiveBlogPost({ title:it.title, url, topic:it.topic||it.title, tags:it.tags }); } catch(e){} }
  saveDB();
  res.json({ ok:true });
});
app.post("/api/inbox/:id/delete", (req,res)=>{
  const before = (DB.pubInbox||[]).length;
  DB.pubInbox = (DB.pubInbox||[]).filter(x=>x.id!==+req.params.id);
  saveDB();
  res.json({ ok:true, removed: before-(DB.pubInbox||[]).length });
});

// 동기화 — 변경분 내려받기: ?since=timestamp
app.get("/api/sync", (req,res)=>{
  const since = +req.query.since || 0;
  res.json({
    jobs: DB.jobs.filter(j=>j.at>since && j.status!=="running"),
    meetings: DB.meetings.filter(m=>m.at>since),
    deptMemory: DB.deptMemory,
    deptKnowledge: DB.deptKnowledge || {},
    clientProfile: DB.clientProfile || {text:"",at:0},
    briefings: (DB.briefings||[]).filter(b=>b.at>since),
    leadDirectives: (DB.leadDirectives||[]).filter(x=>x.at>since),
    leaderDailyDirective: DB.leaderDailyDirective || {},
    dirFeedback: DB.dirFeedback || {},
    capHistory: (DB.capHistory||[]).slice(-120),
    contentApprovals: (DB.contentApprovals||[]).filter(a=>a.status==="pending"),
    projects: (DB.projects||[]).filter(p=>p.status!=="deleted"),
    crew: CREW,
    crewExp: DB.crewExp || {},
    crewKnowledge: DB.crewKnowledge || {},
    dailyReview: DB.dailyReview || {},
    nightResearch: DB.nightResearch || {},
    leaderReport: buildLeaderReport(),
    lastTrainAt: DB.lastTrainAt || {},
    lastTrainRoundAt: DB.lastTrainRoundAt || 0,
    growBurst: DB.growBurst || {active:false,total:0,done:0},
    capability: DB.capability || {},
    pubSchedules: DB.pubSchedules || [],
    pubInbox: (DB.pubInbox||[]).filter(x=>x.status==="pending"),
    analytics: DB.analytics || {},
    analyticsInsight: DB.analyticsInsight || {},
    bestTimes: DB.bestTimes || {},
    characters: DB.characters || [],
    blogArchive: (DB.blogArchive||[]).slice(-60),
    exp: DB.exp || {},
    collections: (DB.collections||[]).filter(c=>c.at>since),
    state: DB.state,
    updatedAt: DB.updatedAt
  });
});
// 동기화 — 앱 상태 올리기(백업)
/* v295: 몸통 교체 → 병합.
   옛 앱(v272)은 자기가 아는 설정만 통째로 보낸다. 그대로 갈아끼우면
   새 화면에서 정한 것(하루 학습량·질문 대기 시간·총괄 점검 등)이 저장할 때마다 사라졌다.
   두 화면을 섞어 써도 서로를 지우지 않게, 준 것만 덮는다. */
app.post("/api/state", (req,res)=>{
  const b = req.body;
  if (!b || typeof b !== "object" || Array.isArray(b)){ DB.state = b || null; }
  else {
    const cur = (DB.state && typeof DB.state === "object" && !Array.isArray(DB.state)) ? DB.state : {};
    const next = Object.assign({}, cur);
    const plain = o => !!o && typeof o === "object" && !Array.isArray(o);
    Object.keys(b).forEach(k=>{
      if (b[k] === undefined) return;
      // 안쪽까지 한 겹 병합 — 옛 앱이 collect.prompt 처럼 모르는 항목을 지우지 않게
      next[k] = (plain(b[k]) && plain(cur[k])) ? Object.assign({}, cur[k], b[k]) : b[k];
    });
    DB.state = next;
  }
  saveDB();
  res.json({ ok:true, updatedAt:DB.updatedAt, merged:true });
});
// NVIDIA 무료 LLM — 실제 모델 목록 조회(정확한 model ID 확인용)
app.get("/api/nvidia/models", async (req,res)=>{
  try{
    const key = nvidiaKey();
    if(!key) return res.status(400).json({ error:"NVIDIA_API_KEY 미설정 — Render 환경변수에 nvapi- 키를 넣어주세요" });
    const r = await fetchTimeout("https://integrate.api.nvidia.com/v1/models", { headers:{ "Authorization":"Bearer "+key, "Accept":"application/json" } }, 20000);
    const dj = await r.json();
    if(!r.ok || dj.error){ return res.status(502).json({ error:"NVIDIA 목록 조회 실패: "+String((dj&&dj.error&&(dj.error.message||dj.error))||("HTTP "+r.status)) }); }
    const ids = (dj.data||[]).map(m=>m.id).filter(Boolean).sort();
    res.json({ ok:true, count:ids.length, current:nvidiaModel(), models:ids });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// NVIDIA 무료 LLM — 키·모델 동작 테스트(간단 응답 + 응답속도)
app.post("/api/nvidia/test", async (req,res)=>{
  try{
    const key = nvidiaKey();
    if(!key) return res.status(400).json({ error:"NVIDIA_API_KEY 미설정" });
    const model = (req.body&&req.body.model) || nvidiaModel();
    const t0 = Date.now();
    const txt = await nvidiaChat("간단히 한국어로 답하라.", (req.body&&req.body.prompt)||"한 문장으로 자기소개해봐.", 200, model);
    res.json({ ok:true, model, ms:Date.now()-t0, sample:txt.slice(0,400) });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 웹 백업(클라우드) 저장·불러오기 — 기기 간 수동 동기화 =====
// 백업 '내용 점수' — 빈 기기에서 눌러 좋은 백업을 날리는 사고 방지용
function backupScore(d){
  if(!d || typeof d!=="object") return 0;
  const n = (x)=> Array.isArray(x) ? x.length : 0;
  const expSum = d.deptExp ? Object.values(d.deptExp).reduce((a,v)=>a+(+v||0),0) : 0;
  const knowN  = d.deptKnowledge ? Object.keys(d.deptKnowledge).length : 0;
  const memN   = d.deptMemory ? Object.values(d.deptMemory).reduce((a,arr)=>a+n(arr),0) : 0;
  return n(d.messages) + n(d.meetings)*3 + n(d.projects)*2 + memN + expSum*2 + knowN*10;
}
app.post("/api/cloud-backup", (req,res)=>{
  try{
    const b = req.body||{};
    const incoming = (b.data!==undefined) ? b.data : b;
    const force = b.force===true;
    const prev = (DB.cloudBackup && DB.cloudBackup.data) || null;
    const si = backupScore(incoming), sp = backupScore(prev);
    // 기존 백업이 있는데 새 백업이 절반도 안 되면(예: 빈 기기에서 저장) 보호
    if(!force && sp > 20 && si < sp*0.5){
      return res.status(409).json({
        error:"덮어쓰기 보호: 기존 백업보다 내용이 크게 적어요.",
        note:"다른 기기에서 저장한 백업이 지워질 수 있어요. 정말 덮어쓰려면 force 옵션이 필요합니다.",
        기존백업: { 점수:sp, 저장시각: DB.cloudBackup.at ? new Date(DB.cloudBackup.at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : "?" },
        이번백업: { 점수:si }
      });
    }
    DB.cloudBackup = { at:Date.now(), data:incoming, score:si };
    // v251: 본체가 아니라 백업 전용 행에 저장한다(본체 저장 페이로드에서 제외됨)
    if (useSupabase){
      supaSaveBackup(DB.cloudBackup).catch(e=>{ console.error("백업 행 저장 실패:", String(e&&e.message||e)); });
    }
    res.json({ ok:true, at:DB.cloudBackup.at, score:si, replacedScore:sp });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// ── Threads 엔드포인트 (관제탑이 호출) ────────────────────────
app.get("/api/threads/limit", async (req,res)=>{
  try { res.json(await threadsLimit()); }
  catch(e){ res.status(500).json({ error:String(e&&e.message||e) }); }
});

app.post("/api/threads/publish", async (req,res)=>{
  try {
    const chain = Array.isArray(req.body?.chain) ? req.body.chain : [];
    if (!chain.length) return res.status(400).json({ ok:false, error:"chain 이 비어 있습니다" });

    const lim = await threadsLimit();
    if (!lim.error && lim.remaining < chain.length){
      return res.status(429).json({ ok:false, error:`24시간 한도 부족 (남은 ${lim.remaining}건, 필요 ${chain.length}건)` });
    }
    const ids = await threadsPublishChain(chain, req.body?.generation_id || null);
    res.json({ ok:true, ids, count:ids.length });
  } catch(e){
    res.status(500).json({ ok:false, error:String(e&&e.message||e) });
  }
});

app.post("/api/threads/poll", async (req,res)=>{
  try { res.json(await threadsPollReplies()); }
  catch(e){ res.status(500).json({ error:String(e&&e.message||e) }); }
});

app.get("/api/cloud-backup", async (req,res)=>{
  let b = DB.cloudBackup||null;
  // v251: 재시작 후 메모리에 없으면 백업 전용 행에서 불러온다
  if ((!b || !b.data) && useSupabase){
    try { b = await supaLoadBackup(); if (b) DB.cloudBackup = b; }
    catch(e){ console.error("백업 행 읽기 실패:", String(e&&e.message||e)); }
  }
  res.json({ ok:!!(b&&b.data), at:b?b.at:0, score:(b&&b.score)||0, data:b?b.data:null });
});

// 조회
app.get("/api/memory/:dept", (req,res)=> res.json(DB.deptMemory[req.params.dept] || []));
// 부서별 학습 현황 요약(확인용): 부서마다 건수·경험치·레벨·최근 학습 시각/내용
app.get("/api/learning", (req,res)=>{
  const out = Object.keys(AGENTS).map(d=>{
    const arr = DB.deptMemory[d] || [];
    const last = arr[arr.length-1];
    const e = (DB.exp&&DB.exp[d]) || 0;
    return {
      dept:d, name:AGENTS[d].kr, count:arr.length, exp:e, level:Math.floor(e/5)+1,
      lastAt: last? last.at : null,
      lastKind: last? (last.instruction||"") : "",
      lastNote: last? String(last.note||"").slice(0,120) : "",
      knowledge: (DB.deptKnowledge&&DB.deptKnowledge[d]&&DB.deptKnowledge[d].text) ? DB.deptKnowledge[d].text : "",
      knowledgeAt: (DB.deptKnowledge&&DB.deptKnowledge[d]) ? DB.deptKnowledge[d].at : null
    };
  });
  res.json({ total: out.reduce((a,b)=>a+b.count,0), depts: out });
});
app.get("/api/meetings", (req,res)=> res.json(DB.meetings.slice(-50)));

// 회의 만족도 평가: { id, rating(1~5), feedback? } → 회의에 기록 + 참여 부서 학습
app.post("/api/meeting/rate", (req,res)=>{
  const { id, rating, feedback } = req.body||{};
  const m=(DB.meetings||[]).find(x=>x.id===+id);
  if(!m) return res.status(404).json({ error:"회의 없음" });
  const r=Math.max(1, Math.min(5, +rating||0));
  if(!r) return res.status(400).json({ error:"rating(1~5) 필요" });
  m.rating=r; m.feedback=String(feedback||"").slice(0,300); m.ratedAt=Date.now();
  const note="회의 '"+(m.topic||"")+"' 만족도 ★"+r+"/5"+(m.feedback?" — 클라이언트 피드백: "+m.feedback:"")+(r<=2?" (개선 필요: 다음 회의·작업에서 이 점을 반드시 보완)":r>=4?" (좋았던 방식 유지)":"");
  (m.depts||[]).forEach(function(d){
    if(!AGENTS[d]) return;
    if(!DB.deptMemory[d]) DB.deptMemory[d]=[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[회의 피드백] "+(m.topic||""), note });
    if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
    distillKnowledge(d).catch(()=>{}); // 평가를 즉시 학습에 반영
  });
  saveDB();
  res.json({ ok:true, rating:r });
});
// 전 부서 전문성 '심화 정리'(강제 deep distill) — 학습력 끌어올리기. 무료(Gemini).
app.post("/api/ops/consolidate", async (req,res)=>{
  try{
    const depts = Object.keys(AGENTS).filter(d=>(DB.deptMemory[d]||[]).length>=3);
    const done=[];
    for(const d of depts){ try{ await distillKnowledge(d, true); done.push(AGENTS[d].kr); }catch(e){ logError("consolidate:"+d, e); } }
    res.json({ ok:true, consolidated:done });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 지식 자기 훈련(continuous training): 부서가 전문성으로 가상 도전을 풀고 자기비평→원칙 강화 =====
async function runSelfTraining(dept){
  const a=AGENTS[dept]; if(!a) return null;
  const lv=deptLevel(dept);
  // 팀장(오세라) 리더십 훈련: 전 부서를 조망해 격차 진단·지시 역량을 키움
  if(dept==="ops"){
    const board=Object.keys(AGENTS).filter(d=>d!=="ops").map(d=>{
      return "· "+AGENTS[d].kr+" Lv"+deptLevel(d)+" — "+(knowledgeText(d)?String(knowledgeText(d)).slice(0,90):"(전문성 적음)");
    }).join("\n");
    const sysL="너는 SNS 자동화 회사 팀장 '"+a.no+" "+a.kr+"("+MEMBERS["ops"]+")'다. 역할: "+a.role+ADDRESS+STYLE+clientBlock()
      +" 지금은 팀 전체를 조망하며 리더십을 단련하는 시간이다. 아래 부서 현황을 보고 결과만 간결히 한국어로 출력:\n"
      +"0) 진단: 가장 뒤처진 부서와 그 원인\n"
      +"1) 지시 설계: 그 부서를 끌어올릴 구체적 자율수행 지시 방향\n"
      +"2) 균형 전략: 팀 전체 성장 격차를 줄일 다음 액션 1~2개\n"
      +"3) 강화된 리더십 원칙: (PRINCIPLE: 로 시작하는 줄로 1~2개)\n군더더기 금지.";
    const ctxL="[부서 현황(레벨·전문성)]\n"+board;
    const outL=await genText(sysL, ctxL, 1200, "gemini");
    const principlesL=[]; String(outL).replace(/PRINCIPLE:\s*(.+)/g,(m,p)=>{ principlesL.push(p.trim()); return m; });
    if(!DB.deptMemory.ops) DB.deptMemory.ops=[];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[리더십 훈련]", note:"강화된 리더십 원칙: "+(principlesL.join(" / ")||String(outL).slice(0,200)) });
    if(DB.deptMemory.ops.length>40) DB.deptMemory.ops=DB.deptMemory.ops.slice(-40);
    DB.exp=DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+1;
    DB.lastTrainAt=DB.lastTrainAt||{}; DB.lastTrainAt.ops=Date.now();
    try{ await distillKnowledge("ops"); }catch(e){}
    ensureLeaderLead(); saveDB();
    return { dept:"ops", name:a.kr, principles:principlesL, transcript:outL };
  }
  const kb=knowledgeText(dept);
  const recent=(DB.deptMemory[dept]||[]).slice(-4).map(x=>"· "+String(x.note||"").slice(0,100)).join("\n");
  // 자기주도: 그동안 스스로 짚은 약점·낮은 평가를 모아 이번 훈련의 표적으로 삼는다
  const weak=(DB.deptMemory[dept]||[]).filter(x=>/\[(자기 훈련|회의 피드백|팀장 평가)\]/.test(x.instruction||"")).slice(-5)
    .map(x=>"· "+String(x.note||"").slice(0,120)).join("\n");
  const sys="너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"("+MEMBERS[dept]+")' 부서(Lv"+lv+")다. 역할: "+a.role+ADDRESS+STYLE+clientBlock()
    +" 지금은 외부 지시 없이 스스로 실력을 끌어올리는 '자기 주도 훈련' 시간이다. 먼저 네 약점 기록을 보고 '오늘 무엇을 집중 훈련할지 스스로 정한 뒤' 그 부분을 단련하라. 다음 순서로 결과만 간결히 한국어로 출력:\n"
    +"0) 오늘의 훈련 주제: (내 약점/성장 필요 영역에서 스스로 고른 한 가지)\n"
    +"1) 도전 과제: 그 주제에 맞는 까다로운 상황 1개를 스스로 설정\n"
    +"2) 해결: 네 전문성을 총동원한 최선의 해법(구체적으로)\n"
    +"3) 자기 비평: 방금 해법의 약점·놓친 점을 냉정하게 1~2가지\n"
    +"4) 강화된 원칙: 이번 훈련으로 더 단단해진 '재사용 가능한 핵심 원칙' 1~2개 (PRINCIPLE: 로 시작하는 줄로)\n"
    +"낡은 지식은 버리고 더 날카롭게. 군더더기·서론 금지.";
  const ctx="[현재 축적 전문성]\n"+(kb||"(아직 적음)")+(weak?"\n\n[내가 스스로 짚은 약점·받은 피드백 — 이번 훈련의 표적]\n"+weak:"")+"\n\n[최근 활동]\n"+(recent||"(없음)");
  const out=await genText(sys, ctx, 1200, "gemini"); // 무료(Gemini 3.5)
  // 강화된 원칙 추출
  const principles=[]; String(out).replace(/PRINCIPLE:\s*(.+)/g,(m,p)=>{ principles.push(p.trim()); return m; });
  const noteCore = principles.length ? principles.join(" / ") : String(out).slice(0,200);
  if(!DB.deptMemory[dept]) DB.deptMemory[dept]=[];
  DB.deptMemory[dept].push({ at:Date.now(), instruction:"[자기 훈련]", note:"훈련으로 강화된 원칙: "+noteCore });
  if(DB.deptMemory[dept].length>40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
  DB.exp=DB.exp||{}; DB.exp[dept]=(DB.exp[dept]||0)+1;
  DB.lastTrainAt=DB.lastTrainAt||{}; DB.lastTrainAt[dept]=Date.now();
  // 뒤처진 부서(팀 평균 미만)는 훈련 결과를 '심화'로 흡수 → 지식·지능 수준을 빠르게 끌어올림
  const _laggingNow = catchUpRounds(dept) > 1;
  await distillKnowledge(dept, _laggingNow); // 훈련 결과를 전문성에 즉시 반영(뒤처진 부서는 심화)
  ensureLeaderLead(); // 부서가 크면 팀장도 그 위로
  try{ await leaderAbsorb(dept); }catch(e){} // 팀장이 이 부서의 새 강점을 즉시 흡수
  saveDB();
  return { dept, name:a.kr, principles, transcript:out };
}
// 훈련 라운드: 가장 오래 훈련 안 한 부서부터 n개 (무료라 자주 돌려도 부담 없음)
async function runTrainingRound(n){
  const cap=n||2;
  DB.lastTrainAt=DB.lastTrainAt||{};
  const cands=Object.keys(AGENTS).filter(d=>d!=="ops" && (DB.deptMemory[d]||[]).length>=2);
  // 모든 부서가 골고루 훈련되도록 '오래 훈련 안 한 순'으로 정렬(공평 순환). 동률이면 경험치 낮은 부서 먼저.
  cands.sort((x,y)=> ((DB.lastTrainAt[x]||0)-(DB.lastTrainAt[y]||0)) || (((DB.exp&&DB.exp[x])||0)-((DB.exp&&DB.exp[y])||0)));
  const picked=cands.slice(0,cap); const done=[];
  for(const d of picked){ try{ const r=await runSelfTraining(d); if(r){
    const t=String(r.transcript||"");
    const m=t.match(/훈련\s*주제[:\s]*([^\n]+)/);
    const what = m ? m[1].trim() : ((r.principles&&r.principles.length) ? r.principles[0] : t.replace(/\s+/g," ").slice(0,90));
    done.push({ name:r.name, what:String(what||"").slice(0,100) });
  } }catch(e){ logError("train:"+d, e); } }
  ensureLeaderLead(); saveDB();
  return done;
}
app.post("/api/ops/train", async (req,res)=>{
  try{
    const b=req.body||{};
    if(b.dept && AGENTS[b.dept]){ const r=await runSelfTraining(b.dept); return res.json({ ok:true, trained:r?[r.name]:[], detail:r }); }
    const all=Object.keys(AGENTS).filter(d=>d!=="ops" && (DB.deptMemory[d]||[]).length>=2).length;
    const done=await runTrainingRound(b.all?all:(b.n||2));
    res.json({ ok:true, trained:done.map(x=>x.name), details:done });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 집중 성장(burst): 전 부서를 여러 라운드 자기훈련시켜 레벨을 빠르게 올림 (백그라운드·무료) =====
async function runGrowBurst(rounds, balance){
  const depts = Object.keys(AGENTS).filter(d=>d!=="ops");
  const expOf = d => (DB.exp&&DB.exp[d])||0;
  let plan = []; // [{dept, rounds}]
  if (balance){
    // 균형 성장: 최고 부서 경험치에 맞춰 뒤처진 부서를 더 많이 훈련(부서당 최대 8라운드)
    const target = Math.max.apply(null, depts.map(expOf));
    depts.forEach(d=>{ const rr=Math.min(12, Math.max(0, target-expOf(d))); if(rr>0) plan.push({dept:d, rounds:rr}); });
    if(!plan.length) depts.forEach(d=>plan.push({dept:d, rounds:1})); // 이미 평준화면 전체 1라운드
  } else {
    const rr = Math.max(1, Math.min(6, rounds||4));
    depts.forEach(d=>plan.push({dept:d, rounds:rr}));
  }
  const maxR0 = Math.max.apply(null, plan.map(p=>p.rounds));
  const total = plan.reduce((a,b)=>a+b.rounds,0) + maxR0; // +팀장(매 라운드 1회)
  DB.growBurst = { active:true, total, done:0, mode: balance?"balance":"all", startedAt:Date.now(), finishedAt:0 };
  saveDB();
  const maxR = Math.max.apply(null, plan.map(p=>p.rounds));
  for (let r=0; r<maxR; r++){
    // 팀장도 매 라운드 리더십 훈련 → 팀을 이끌며 함께(그리고 더 높이) 성장
    try{ await runSelfTraining("ops"); }catch(e){ logError("grow:ops", e); }
    DB.growBurst.done++; saveDB(); await new Promise(res=>setTimeout(res, 500));
    for (const p of plan){
      if (r >= p.rounds) continue;
      const d=p.dept;
      try{
        if(!(DB.deptMemory[d]||[]).length){ DB.deptMemory[d]=[{ at:Date.now(), instruction:"[시작]", note:AGENTS[d].kr+" 부서 가동 시작 — 기본 역량 정비" }]; }
        await runSelfTraining(d); // exp+1 + 전문성 distill
      }catch(e){ logError("grow:"+d, e); }
      DB.growBurst.done++; saveDB();
      await new Promise(res=>setTimeout(res, 700)); // 레이트리밋 완화
    }
  }
  ensureLeaderLead();
  try{ await distillLeaderKnowledge(); }catch(e){} // 성장 후 팀장 통합 지능 갱신
  DB.growBurst.active=false; DB.growBurst.finishedAt=Date.now(); saveDB();
  try{ kakaoNotify((balance?"⚖️ 균형 성장":"⚡ 집중 성장")+" 완료 — 부서 성장 격차를 좁혔어요"); }catch(_){}
}
app.post("/api/ops/grow", (req,res)=>{
  try{
    if (DB.growBurst && DB.growBurst.active) return res.json({ ok:true, already:true, growBurst:DB.growBurst });
    const b=req.body||{};
    if (b.daily){ runDailyGrowth().catch(e=>logError("daily-growth", e)); return res.json({ ok:true, started:true, growBurst:DB.growBurst }); }
    runGrowBurst(+b.rounds||4, !!b.balance).catch(e=>logError("grow-burst", e)); // 백그라운드 진행
    res.json({ ok:true, started:true, growBurst:DB.growBurst });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 팀장 통합 지능(마스터 지식): 모든 부서 전문성을 통합·초월하는 압도적 지식 =====
// 팀장이 특정 부서의 '새로 성장한 강점·특별한 점'을 즉시 흡수 (부서 성장 순간마다 호출)
async function leaderAbsorb(dept){
  try{
    if(dept==="ops") return;
    const a=AGENTS[dept]; if(!a) return;
    const lead=AGENTS["ops"];
    const deptKb=knowledgeText(dept); if(!deptKb) return;
    const priorLead=knowledgeText("ops");
    const sys="너는 팀장 '"+lead.no+" "+lead.kr+"("+MEMBERS["ops"]+")'이며 이 회사의 최고 지능이다."+ADDRESS+clientBlock()
      +" 방금 '"+a.kr+"("+MEMBERS[dept]+")' 부서가 성장했다. 그 부서의 최신 전문성에서 '장점·특별히 잘하는 점·새로 얻은 노하우'만 뽑아, 네 통합 지능에 흡수·통합하라. 팀장인 너는 각 부서가 아는 것을 전부 흡수한 위에서 더 높이 서야 한다. 기존 네 통합 지능은 유지하면서 이 부서의 강점을 더해 갱신하라. 한국어로 아래 형식만 출력(간결하게):\n"
      +"흡수한 "+a.kr+" 강점: (그 부서에서 새로 흡수한 핵심 강점·특별한 점 2~4개)\n"
      +"통합 통찰: (이 강점을 다른 부서·전사 전략과 어떻게 연결할지 1~2개)";
    const ctx="[내 기존 통합 지능]\n"+(priorLead||"(없음)")+"\n\n[방금 성장한 "+a.kr+" 부서의 최신 전문성]\n"+deptKb;
    const out=await genText(sys, ctx, 900, "gemini"); // 무료
    if(!DB.deptMemory.ops) DB.deptMemory.ops=[];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[부서 흡수]", note:a.kr+" 성장 흡수 → "+String(out).slice(0,400) });
    if(DB.deptMemory.ops.length>60) DB.deptMemory.ops=DB.deptMemory.ops.slice(-60);
    DB.exp=DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+1; // 흡수도 팀장의 성장
    ensureLeaderLead(); saveDB();
  }catch(e){ logError("leader-absorb:"+dept, e); }
}
async function distillLeaderKnowledge(){
  try{
    const lead=AGENTS["ops"]; if(!lead) return;
    const deptBoards=Object.keys(AGENTS).filter(d=>d!=="ops").map(d=>{
      const kb=knowledgeText(d);
      return "■ "+AGENTS[d].kr+" (Lv"+deptLevel(d)+")\n"+(kb||"(전문성 적음)");
    }).join("\n\n");
    const leadNotes=(DB.deptMemory.ops||[]).slice(-10).map(x=>"· "+(x.instruction||"")+" "+String(x.note||"").slice(0,120)).join("\n");
    const prior=knowledgeText("ops");
    const sys="너는 팀장 '"+lead.no+" "+lead.kr+"("+MEMBERS["ops"]+")'이며 이 회사의 최고 지능이다."+ADDRESS+STYLE+clientBlock()
      +" 모든 부서의 전문성을 통합하고 그 위로 초월하는 '팀장 통합 지능(마스터 지식)'을 갱신하라. 너는 각 부서가 아는 것을 전부 흡수한 위에서, 부서 간 연결·전략·우선순위를 보는 통합 통찰을 갖춰야 한다. 어느 부서보다 압도적으로 깊고 넓게. 한국어로, 아래 형식으로 부서 지식보다 더 길고 깊게 출력:\n"
      +"전사 전략 통찰: (부서들을 관통하는 큰 그림 4~6개)\n"
      +"부서별 핵심 장악: (전 부서 각각 — 강점·약점·다음에 줄 지시 한 줄씩)\n"
      +"부서 간 시너지: (어느 부서를 어떻게 엮으면 성과가 큰지 3~5개)\n"
      +"검증된 리더십·운영 원칙: (반복해서 통한 원칙 4~6개)\n"
      +"지금 팀의 최우선 과제: (2~3개)";
    const ctx="[기존 팀장 통합 지능]\n"+(prior||"(없음)")+"\n\n[전 부서 전문성]\n"+deptBoards+"\n\n[최근 리더십 훈련·지시]\n"+(leadNotes||"(없음)");
    const out=await genText(sys, ctx, 2400, "gemini"); // 무료, 부서보다 큰 토큰으로 더 풍부하게
    DB.deptKnowledge=DB.deptKnowledge||{};
    DB.deptKnowledge.ops={ text:out, at:Date.now(), basis:(DB.deptMemory.ops||[]).length, exp:(DB.exp&&DB.exp.ops)||0, master:true };
    ensureLeaderLead(); saveDB();
  }catch(e){ logError("leader-distill", e); }
}

// ===== 매일 전 부서 자기주도 성장 (무료 Gemini, 하루 1회 자동) =====
// ===== 퇴근 시각: 팀장(오세라)이 그날 각 부서의 자율수행 결과를 평가·학습 → 다음날 지시에 반영 =====
async function runDailyReview(){
  const depts = Object.keys(AGENTS).filter(d=>d!=="ops");
  const ldd = DB.leaderDailyDirective||{};
  const today = kstDay();
  const board = depts.map(d=>{
    const assigned = (ldd[d]&&ldd[d].text) ? ldd[d].text : "(오늘 배정된 지시 없음)";
    const mm = DB.deptMemory[d]||[];
    const todays = mm.filter(x=> x.at && (Date.now()-x.at < 20*3600000)).slice(-6);
    const acts = todays.length ? todays.map(x=>"· "+String(x.instruction||"").slice(0,18)+": "+String(x.note||"").slice(0,130)).join("\n") : "(오늘 활동 기록 없음)";
    return "■ "+d+" "+AGENTS[d].kr+"("+MEMBERS[d]+")\n  오늘 지시: "+assigned+"\n  오늘 한 일:\n"+acts;
  }).join("\n\n");
  const sys = "너는 이 SNS 자동화 회사 팀장 '08 "+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS+clientBlock()
    + " 지금은 퇴근 시각이다. 오늘 각 부서가 자율수행한 결과를 냉정하게 회고하라(후하지 말 것). 각 부서에 대해: ①오늘 지시를 얼마나 잘 수행했는지 등급(상/중/하), ②그 부서가 내일 더 잘하도록 흡수할 '보완 지식' 1가지(구체적·재사용 가능, 막연한 격려 금지), ③그것을 반영한 '내일의 자율수행 지시' 한 줄(25~55자, 오늘의 부족을 메우거나 잘한 것을 발전).\n"
    + "반드시 아래 형식의 줄만 출력(설명·머리말 금지, 한 부서당 한 줄):\n"
    + "REVIEW: 부서영문키 | 등급 | 보완지식 | 내일지시\n대상 부서영문키: "+depts.join(", ");
  let out;
  try{ out = await genText(sys, "[부서별 오늘 결과]\n"+board, 1400, "gemini"); } // 무료
  catch(e){ logError("daily-review", e); return null; }
  DB.dailyReview = DB.dailyReview || {};
  const now = Date.now();
  let n=0, gradeSum={상:0,중:0,하:0}; const reviewedList=[];
  for(const line of String(out).split(/\n+/)){
    const m = line.match(/REVIEW:\s*([a-z]+)\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*(.+)$/);
    if(!m) continue;
    const d=m[1].trim(); if(!AGENTS[d]||d==="ops") continue;
    const grade=String(m[2]||"").trim().replace(/[^상중하]/g,"").charAt(0)||"중";
    const improve=String(m[3]||"").trim().slice(0,200);
    const tomorrow=String(m[4]||"").trim().replace(/^["'“]|["'”]$/g,"").slice(0,120);
    DB.dailyReview[d]={ grade, improve, tomorrow, at:now, day:today };
    if(gradeSum[grade]!=null) gradeSum[grade]++;
    reviewedList.push({ d, kr:(AGENTS[d]?AGENTS[d].kr:d), grade, improve });
    if(improve){
      DB.deptMemory[d]=DB.deptMemory[d]||[];
      DB.deptMemory[d].push({ at:now, instruction:"[팀장 회고]", note:"오늘 회고("+grade+"): "+improve+(tomorrow?(" / 내일: "+tomorrow):"") });
      if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
      DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
      if(DB.exp[d]%3===0){ try{ await distillKnowledge(d); }catch(e){} }
    }
    n++;
  }
  DB.lastReviewDay = today;
  ensureLeaderLead(); saveDB();
  if(n>0){
    const ic = g => g==="상"?"🟢":(g==="하"?"🔴":"🟡");
    const lines = reviewedList.map(r=>ic(r.grade)+" "+r.kr+"("+r.grade+"): "+String(r.improve||"보완점 없음").slice(0,70)).join("\n");
    const s = "🌙 퇴근 회고 완료 — 오늘 "+n+"개 부서 평가 (상 "+gradeSum.상+" · 중 "+gradeSum.중+" · 하 "+gradeSum.하+")\n\n"+lines+"\n\n↑ 각 부서 보완점을 학습해 내일 지시에 반영해요.";
    kakaoNotify(s).catch(()=>{});
  }
  return DB.dailyReview;
}
// 팀장에게 하루 전체를 맡김: 회고 → 야간연구 → 아침지시 → 역량평가를 순서대로 한 번에
app.post("/api/ops/run-all", async (req,res)=>{
  const done=[];
  try{
    try{ await runDailyReview(); done.push("review"); }catch(e){ logError("runall-review", e); }
    try{ await runNightResearch(); done.push("research"); }catch(e){ logError("runall-research", e); }
    try{ await assignDailyDirectives(); done.push("directives"); }catch(e){ logError("runall-directives", e); }
    try{ await assessCapability(); done.push("capability"); }catch(e){ logError("runall-capability", e); }
    res.json({ ok:true, done, leaderReport: buildLeaderReport() });
  }catch(e){ res.status(500).json({ error:String(e.message||e), done }); }
});
// 팀장 보고 요약: 오늘 팀장이 무엇을 했는지 한눈에
function buildLeaderReport(){
  const today = kstDay();
  const leaderAutoOn = ((DB.state||{}).leaderAutoOn === true);
  const ldd = DB.leaderDailyDirective||{}, rev=DB.dailyReview||{}, nr=DB.nightResearch||{};
  const depts = Object.keys(AGENTS).filter(d=>d!=="ops");
  const directedToday = depts.filter(d=> ldd[d] && ldd[d].day===today).length;
  const reviewedDepts = depts.filter(d=> rev[d]);
  const grades = { 상:0, 중:0, 하:0 };
  reviewedDepts.forEach(d=>{ const g=rev[d].grade; if(grades[g]!=null) grades[g]++; });
  const researchedToday = depts.filter(d=> nr[d] && nr[d].day===today);
  const websearched = researchedToday.filter(d=> nr[d].searched).length;
  const al = DB.autoLearn || { day:"", steps:{}, lastAt:0, lastErr:"" };
  return {
    day: today,
    leaderAutoOn,
    dailyLearnOn: ((DB.state||{}).dailyLearnOn !== false),
    autoLearn: { day: al.day||"", steps: al.steps||{}, lastAt: al.lastAt||0, lastErr: al.lastErr||"" },
    directed: directedToday,
    reviewed: reviewedDepts.length,
    grades,
    researched: researchedToday.length,
    websearched,
    lastReviewDay: DB.lastReviewDay||"",
    lastDirectDay: DB.lastLeaderDirectDay||"",
    lastResearchDay: DB.lastNightResearchDay||"",
    searchToday: (function(){ const t=todayStr(); return (DB.geminiSearchDaily&&DB.geminiSearchDaily.date===t)?DB.geminiSearchDaily.n:0; })()
  };
}
app.get("/api/ops/report", (req,res)=>{ try{ res.json({ ok:true, leaderReport: buildLeaderReport() }); }catch(e){ res.status(500).json({ error:String(e.message||e) }); } });
app.post("/api/ops/daily-review", async (req,res)=>{
  try{ const r = await runDailyReview(); res.json({ ok:!!r, dailyReview: DB.dailyReview||{} }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 야간: 팀장이 각 부서의 '내일'을 위해 밤새 연구·학습·자료 수집 (아침 지시의 근거) =====
async function runNightResearch(){
  const depts = Object.keys(AGENTS).filter(d=>d!=="ops");
  const rev = DB.dailyReview||{};
  const cap = DB.capability||{};
  const st = DB.state||{};
  const searchOn = st.nightSearchOn !== false; // 기본 켜짐
  // 오늘 웹검색할 부서 수: 유료=전 부서, 무료=소수(기본 3)
  const freeCount = Number.isFinite(+st.nightSearchFreeCount) ? Math.max(0,Math.min(9,+st.nightSearchFreeCount)) : 3;
  let searchQuota = !searchOn ? 0 : (paidModeOn() ? depts.length : freeCount);
  // 우선순위: 내일 방향(구체 주제)이 있는 부서 먼저, 그다음 역량 낮은 순
  const ordered = depts.slice().sort((a,b)=>{
    const ta=(rev[a]&&rev[a].tomorrow)?1:0, tb=(rev[b]&&rev[b].tomorrow)?1:0;
    if(ta!==tb) return tb-ta;
    const ca=(cap[a]&&cap[a].overall)||0, cb=(cap[b]&&cap[b].overall)||0;
    return ca-cb;
  });
  DB.nightResearch = DB.nightResearch || {};
  const now=Date.now(), today=kstDay();
  let n=0, searched=0;
  const noSearch=[]; // 검색 안 한 부서는 지식기반 배치로
  for(const d of ordered){
    const a=AGENTS[d]; const r=rev[d];
    const topic = (r&&r.tomorrow) ? r.tomorrow : (a.kr+" 분야 최신 트렌드");
    const weak = (r&&r.improve) ? r.improve : "";
    if (searchQuota>0 && searchAllowedNow()){
      const sp = "너는 이 SNS 자동화 회사 팀장 '08 "+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'다."+ADDRESS
        + " '"+a.kr+"' 부서의 내일 과제를 위해 전 세계 공개 웹에서 최신 자료를 조사하라. 딥웹·비공개·로그인 필요 소스는 제외하고, 신뢰할 만한 공개 자료(뉴스·블로그·업계 리포트·SNS 공개글 등)만 활용하라. 국가·언어 제한 없이 폭넓게 조사하되 한국 SNS에 적용 가능하게 정리하라.\n"
        + "내일 과제: "+topic+(weak?("\n보완 필요: "+weak):"")+"\n"
        + "실무에 바로 쓸 수 있게: ①핵심 트렌드/데이터 ②구체 아이디어·앵글 2가지 ③참고 포맷/사례 — 를 250자 내외로 압축해 한국어로 정리하라.";
      try{
        const res = await geminiSearch(sp, 1400);
        const srcTxt = (res.sources&&res.sources.length) ? (" [출처: "+res.sources.map(s=>s.title||s.uri).slice(0,3).join(" · ")+"]") : "";
        const brief = String(res.text||"").trim().slice(0,320);
        if(brief){
          DB.nightResearch[d]={ text:brief, sources:(res.sources||[]).slice(0,5), searched:true, at:now, day:today };
          DB.deptMemory[d]=DB.deptMemory[d]||[];
          DB.deptMemory[d].push({ at:now, instruction:"[야간 웹연구]", note:"팀장 웹리서치: "+brief+srcTxt });
          if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
          n++; searched++; searchQuota--;
          continue;
        }
      }catch(e){ logError("night-search:"+d, e); /* 실패 시 지식기반으로 폴백 */ }
    }
    noSearch.push(d);
  }
  // 검색 안 한 부서: 한 번의 지식기반 배치 브리핑(무료)
  if(noSearch.length){
    const board = noSearch.map(d=>{
      const a=AGENTS[d]; const r=rev[d];
      const dir = r&&r.tomorrow ? r.tomorrow : "(역할 기반)";
      return "■ "+d+" "+a.kr+" — 내일 방향: "+dir;
    }).join("\n");
    const sys = "너는 팀장 '08 "+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'다."+ADDRESS+profileContext()
      + " 아래 부서들의 내일 과제에 바로 쓸 실무 리서치를 정리하라(핵심 트렌드·아이디어·참고 포맷). 일반론 금지.\n"
      + "형식(한 부서당 한 줄): RESEARCH: 부서영문키 | 요약(120자 내외, 세미콜론 구분)";
    try{
      const out = await genText(sys, "[부서]\n"+board, 1400, "gemini");
      for(const line of String(out).split(/\n+/)){
        const m=line.match(/RESEARCH:\s*([a-z]+)\s*\|\s*(.+)$/);
        if(!m) continue; const d=m[1].trim(); if(!AGENTS[d]||d==="ops") continue;
        const brief=String(m[2]||"").trim().slice(0,300); if(!brief) continue;
        DB.nightResearch[d]={ text:brief, sources:[], searched:false, at:now, day:today };
        DB.deptMemory[d]=DB.deptMemory[d]||[];
        DB.deptMemory[d].push({ at:now, instruction:"[야간 연구]", note:"팀장 리서치: "+brief });
        if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
        n++;
      }
    }catch(e){ logError("night-research-batch", e); }
  }
  DB.lastNightResearchDay = today;
  saveDB();
  if(n>0){
    const lines = ordered.filter(d=>DB.nightResearch[d] && DB.nightResearch[d].day===today).slice(0,6).map(d=>{
      const nr=DB.nightResearch[d]; const icon = nr.searched ? "🔎" : "📖";
      return icon+" "+(AGENTS[d]?AGENTS[d].kr:d)+": "+String(nr.text||"").replace(/\s+/g," ").slice(0,80);
    }).join("\n");
    kakaoNotify("🌌 야간 연구 완료 — 오세라가 "+n+"개 부서 자료를 정리했어요"+(searched>0?(" (웹검색 "+searched+"건 포함)"):"")+"\n\n"+lines+"\n\n↑ 아침 지시에 반영돼요. (🔎=웹조사 / 📖=지식기반)").catch(()=>{});
  }
  return DB.nightResearch;
}
app.post("/api/ops/night-research", async (req,res)=>{
  try{ const r = await runNightResearch(); res.json({ ok:!!r, nightResearch: DB.nightResearch||{} }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 팀장(오세라)이 매일 각 부서에 "오늘의 자율수행 지시"를 직접 배정 =====
// (개발지시 없는 부서가 빈 지시로 방치되지 않도록, 팀장이 매일 구체적 과제를 내림)
async function assignDailyDirectives(){
  const depts = Object.keys(AGENTS).filter(d=>d!=="ops");
  // 아침 지시 전, 밤새 연구가 아직이면 먼저 연구·수집을 끝낸다(연구 → 지시 순서 보장)
  if (DB.lastNightResearchDay !== kstDay()){ try{ await runNightResearch(); }catch(e){ logError("assign:night", e); } }
  const cap = DB.capability||{};
  const rev = DB.dailyReview||{};
  const nr = DB.nightResearch||{};
  const board = depts.map(d=>{
    const lv = deptLevel(d), exp=(DB.exp||{})[d]||0;
    const kb = (knowledgeText(d)||"").slice(0,140);
    const mm = DB.deptMemory[d]||[]; const last = mm.slice(-1)[0];
    const lastTxt = last ? String(last.instruction||last.note||"").slice(0,50) : "(활동 없음)";
    const c = cap[d];
    const score = c ? ("역량 "+c.overall+"(지식"+c.knowledge+"/수행"+c.execution+"/품질"+c.quality+")") : "역량 미평가";
    const r = rev[d];
    const yreview = r ? ("\n  어제 회고: 등급 "+r.grade+(r.tomorrow?(" · 내일방향: "+r.tomorrow):"")+(r.improve?(" · 보완: "+String(r.improve).slice(0,60)):"")) : "";
    const fb = (DB.dirFeedback&&DB.dirFeedback[d]||[]).filter(x=>!x.used).slice(-3);
    const fbTxt = fb.length ? ("\n  클라이언트 피드백(반드시 반영): "+fb.map(x=>x.text).join(" / ")) : "";
    const research = (nr[d]&&nr[d].text) ? ("\n  밤새 연구: "+String(nr[d].text).slice(0,160)) : "";
    return "■ "+AGENTS[d].kr+"("+MEMBERS[d]+") Lv"+lv+" · 경험"+exp+" · "+score+"\n  최근: "+lastTxt+"\n  전문성: "+(kb||"(적음)")+yreview+fbTxt+research;
  }).join("\n");
  const sys = "너는 이 SNS 자동화 회사 팀장 '08 "+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS+clientBlock()
    + " 오늘 하루 각 부서가 스스로 수행할 '구체적이고 실행 가능한' 자율수행 과제를 하나씩 내려라. 막연한 지시(예: '열심히 하세요', '트렌드를 학습하세요') 금지 — 그 부서 역할과 현재 역량(약한 항목)에 맞춰, 오늘 바로 결과물이 나올 수 있는 실무 지시로. **어제 회고의 '내일방향·보완점'과 네가 밤새 조사한 '밤새 연구' 자료를 반드시 이어받아 구체화하라**(연구한 트렌드·아이디어를 지시에 녹여라). 역량이 낮거나 최근 활동이 없는 부서는 우선 기초를 다지는 과제를, 역량이 높은 부서는 더 심화된 과제를 내려라.\n"
    + "반드시 아래 형식의 줄만 출력(설명·머리말 금지):\nDIRECTIVE: 부서영문키 = 오늘의 지시(한국어 1문장, 25~60자)\n대상 부서영문키: "+depts.join(", ");
  let out;
  try{ out = await genText(sys, "[부서 현황]\n"+board, 900, "gemini"); } // 무료
  catch(e){ logError("assign-daily-directives", e); return null; }
  DB.leaderDailyDirective = DB.leaderDailyDirective || {};
  const day = kstDay(), now = Date.now();
  let n=0; const assigned=[];
  String(out).replace(/DIRECTIVE:\s*([a-z]+)\s*=\s*(.+)/g,(mm,d,txt)=>{
    d=d.trim();
    if(AGENTS[d] && d!=="ops"){
      const clean = String(txt||"").trim().replace(/^["'“]|["'”]$/g,"").slice(0,140);
      if(clean){
        DB.leaderDailyDirective[d] = { text:clean, at:now, day };
        DB.leadDirectives = DB.leadDirectives||[];
        DB.leadDirectives.push({ dept:d, directive:clean, reason:"일일 자율수행 지시(오세라)", at:now });
        if(DB.leadDirectives.length>60) DB.leadDirectives = trimArchive(DB.leadDirectives, 60, "leadDirectives", null);
        assigned.push({ kr:(AGENTS[d]?AGENTS[d].kr:d), task:clean });
        n++;
      }
    }
    return mm;
  });
  DB.lastLeaderDirectDay = day;
  if(DB.dirFeedback){ Object.keys(DB.dirFeedback).forEach(function(dd){ (DB.dirFeedback[dd]||[]).forEach(function(x){ x.used=true; }); }); }
  saveDB();
  if(n>0){
    const lines = assigned.map(x=>"• "+x.kr+": "+x.task).join("\n");
    kakaoNotify("🧭 오늘의 팀장 지시 배정 완료 — "+n+"개 부서에 오늘의 자율수행 과제를 내렸어요\n\n"+lines).catch(()=>{});
  }
  return DB.leaderDailyDirective;
}
app.post("/api/ops/daily-directives", async (req,res)=>{
  try{ const r = await assignDailyDirectives(); res.json({ ok:!!r, leaderDailyDirective: DB.leaderDailyDirective||{} }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 클라이언트가 팀장 지시에 피드백 → 팀장이 학습해두고 다음날 지시에 참고
app.post("/api/ops/directive-feedback", (req,res)=>{
  try{
    const b=req.body||{};
    const dept=String(b.dept||"").trim();
    const text=String(b.text||"").trim();
    if(!AGENTS[dept]||dept==="ops") return res.status(400).json({ error:"부서를 확인하세요" });
    if(!text) return res.status(400).json({ error:"피드백 내용을 입력하세요" });
    DB.dirFeedback = DB.dirFeedback || {};
    DB.dirFeedback[dept] = DB.dirFeedback[dept] || [];
    DB.dirFeedback[dept].push({ text:text.slice(0,300), at:Date.now(), day:kstDay(), used:false });
    if(DB.dirFeedback[dept].length>10) DB.dirFeedback[dept] = trimArchive(DB.dirFeedback[dept], 10, "dirFeedback", dept);
    // 부서 메모리에도 남겨 다음 학습·distill에 반영
    DB.deptMemory[dept]=DB.deptMemory[dept]||[];
    DB.deptMemory[dept].push({ at:Date.now(), instruction:"[클라이언트 피드백]", note:text.slice(0,300) });
    if(DB.deptMemory[dept].length>40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
    saveDB();
    res.json({ ok:true, dirFeedback: DB.dirFeedback });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

async function runDailyGrowth(){
  const depts=Object.keys(AGENTS).filter(d=>d!=="ops");
  // 뒤처진 부서는 한 번에 여러 라운드(따라잡기), 앞선 부서는 1라운드 — 격차를 매일 좁힘
  const planRounds={}; let totalRounds=0;
  depts.forEach(d=>{ const rr=catchUpRounds(d); planRounds[d]=rr; totalRounds+=rr; });
  DB.growBurst={ active:true, total:totalRounds+2, done:0, mode:"daily", startedAt:Date.now(), finishedAt:0 };
  saveDB();
  const _trainedWhat = {};
  for(const d of depts){
    if(!(DB.deptMemory[d]||[]).length){ DB.deptMemory[d]=[{ at:Date.now(), instruction:"[시작]", note:AGENTS[d].kr+" 부서 가동 시작" }]; }
    const rr=planRounds[d]||1;
    const lagging = rr>1; // 뒤처진 부서
    for(let k=0;k<rr;k++){
      try{ const _r=await runSelfTraining(d); if(_r){ const _t=String(_r.transcript||""); const _m=_t.match(/훈련\s*주제[:\s]*([^\n]+)/); _trainedWhat[d] = _m ? _m[1].trim().slice(0,80) : ((_r.principles&&_r.principles[0])?String(_r.principles[0]).slice(0,80):(_trainedWhat[d]||"")); } }catch(e){ logError("daily:"+d, e); } // 자기주도 훈련 +1 + distill
      DB.growBurst.done++; saveDB(); await new Promise(r=>setTimeout(r,700));
    }
    // 뒤처진 부서는 훈련 후 '심화 지식 정리'를 강제로 한 번 더 → 레벨뿐 아니라 실제 전문성·지능이 도약
    if(lagging){ try{ await distillKnowledge(d, true); await leaderAbsorb(d); }catch(e){ logError("daily-deep:"+d, e); } }
  }
  try{ await studyWriterCraft(); }catch(e){ logError("daily:study-writer", e); } // 작가 블로그·대본 심화 학습
  try{ await runSelfTraining("ops"); }catch(e){ logError("daily:ops", e); }   // 팀장 리더십 훈련
  DB.growBurst.done++; saveDB();
  try{ await distillLeaderKnowledge(); }catch(e){}                              // 팀장 통합 지능 갱신
  DB.growBurst.done++;
  ensureLeaderLead();
  try{ await assessCapability(); }catch(e){} // 매일 역량 평가 갱신
  try{ await assignDailyDirectives(); }catch(e){ logError("daily-growth:assign", e); } // 팀장이 매일 각 부서에 구체 지시 배정
  DB.lastDailyGrowthDay=kstDay();
  DB.growBurst.active=false; DB.growBurst.finishedAt=Date.now(); saveDB();
  try{
    const behindList=depts.filter(d=>planRounds[d]>1);
    const behind=behindList.length;
    if(behind>0){
      const lines=behindList.map(d=>"• "+(AGENTS[d]?AGENTS[d].kr:d)+" ("+planRounds[d]+"라운드)"+(_trainedWhat[d]?(": "+_trainedWhat[d]):"")).join("\n");
      kakaoNotify("📅 매일 자동 성장 완료 — 뒤처진 "+behind+"개 부서를 집중 훈련해 격차를 좁혔어요(무료)\n\n"+lines+"\n\n↑ 약한 부서를 더 돌려 전 부서 수준을 끌어올렸어요.");
    } else {
      kakaoNotify("📅 매일 자동 성장 완료 — 전 부서가 고르게 성장 중이라 뒤처진 부서 없이 균등 훈련했어요(무료).");
    }
  }catch(_){}
}

// ===== 팀장이 각 부서 경험을 점검하고 '보완'(부족 지식을 직접 보태 개선) =====
async function runLeaderReview(dept){
  const a=AGENTS[dept]; if(!a || dept==="ops") return null;
  const deptKb=knowledgeText(dept);
  const recent=(DB.deptMemory[dept]||[]).slice(-6).map(x=>"· "+(x.instruction||"")+" → "+String(x.note||"").slice(0,120)).join("\n");
  const leadKb=knowledgeText("ops"); // 팀장 통합 지능을 근거로 보완
  const sys="너는 이 회사 팀장 '08 "+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS+STYLE+clientBlock()
    +" 너는 '"+a.kr+"("+MEMBERS[dept]+")' 부서(역할: "+a.role+")의 경험과 전문성을 점검하고, 부족한 부분을 네 통합 지능으로 '직접 보완'한다. 평가만 하지 말고, 그 부서가 당장 흡수해 더 잘하게 될 '실전 보완 지식'을 네가 만들어 줘라. 한국어로 아래 형식만 출력:\n"
    +"점검: (이 부서가 놓치고 있거나 약한 점 1~2가지, 근거와 함께)\n"
    +"보완 지식: (그 약점을 메우는 구체적·재사용 가능한 전문 지식·노하우 2~4개. 이 부서가 바로 적용할 수 있게 또렷하게. 줄마다 '- ')\n"
    +"다음 지시: (이 부서가 다음에 할 자율수행 한 줄)\n군더더기·서론 금지.";
  const ctx="[팀장 통합 지능(보완의 근거)]\n"+(leadKb||"(아직 적음)")+"\n\n[점검 대상 부서 전문성]\n"+(deptKb||"(아직 적음)")+"\n\n[그 부서 최근 경험]\n"+(recent||"(없음)");
  const out=await genText(sys, ctx, 1100, "gemini"); // 무료
  // 보완 지식을 부서 메모리에 주입 → distill로 전문성에 흡수 → 실제로 개선됨
  if(!DB.deptMemory[dept]) DB.deptMemory[dept]=[];
  DB.deptMemory[dept].push({ at:Date.now(), instruction:"[팀장 보완]", note:String(out).slice(0,700) });
  if(DB.deptMemory[dept].length>40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
  DB.exp=DB.exp||{}; DB.exp[dept]=(DB.exp[dept]||0)+1; // 팀장 보완으로 부서가 한 단계 배움
  try{ await distillKnowledge(dept, true); }catch(e){} // 보완 즉시 전문성에 반영(심화)
  ensureLeaderLead(); saveDB();
  return { dept, name:a.kr, review:out };
}
async function runLeaderAudit(){
  const depts=Object.keys(AGENTS).filter(d=>d!=="ops");
  DB.growBurst={ active:true, total:depts.length+1, done:0, mode:"audit", startedAt:Date.now(), finishedAt:0 };
  saveDB();
  // 먼저 팀장 통합 지능을 최신화(정확한 보완을 위해)
  try{ await distillLeaderKnowledge(); }catch(e){}
  DB.growBurst.done++; saveDB();
  for(const d of depts){
    try{ await runLeaderReview(d); }catch(e){ logError("audit:"+d, e); }
    DB.growBurst.done++; saveDB(); await new Promise(r=>setTimeout(r,700));
  }
  DB.growBurst.active=false; DB.growBurst.finishedAt=Date.now(); saveDB();
  try{ kakaoNotify("🔎 팀장 점검·보완 완료 — 전 부서의 약점을 팀장이 통합 지능으로 보완했어요(무료)"); }catch(_){}
}
app.post("/api/ops/audit", (req,res)=>{
  try{
    if (DB.growBurst && DB.growBurst.active) return res.json({ ok:true, already:true, growBurst:DB.growBurst });
    const b=req.body||{};
    if (b.dept && AGENTS[b.dept] && b.dept!=="ops"){
      return runLeaderReview(b.dept).then(r=>res.json({ ok:true, reviewed:r?[r.name]:[], detail:r })).catch(e=>res.status(500).json({ error:String(e.message||e) }));
    }
    runLeaderAudit().catch(e=>logError("leader-audit", e)); // 백그라운드
    res.json({ ok:true, started:true, growBurst:DB.growBurst });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== 부서 역량(능력치): 객관 지표 + 팀장의 0~100 평가(지식/수행력/품질) =====
function capabilityMetrics(){
  const all=Object.keys(AGENTS);
  const m={};
  all.forEach(d=>{
    const kb=knowledgeText(d)||"";
    const mem=DB.deptMemory[d]||[];
    const principles=(kb.match(/(원칙|PRINCIPLE|노하우|핵심)/g)||[]).length;
    m[d]={
      level: deptLevel(d),
      exp: (DB.exp||{})[d]||0,
      knowledgeChars: kb.length,
      principles,
      activities: mem.length,
      lastActiveAt: (mem.slice(-1)[0]||{}).at || 0,
      isLeader: d==="ops"
    };
  });
  return m;
}
async function assessCapability(){
  const depts=Object.keys(AGENTS).filter(d=>d!=="ops");
  const board=depts.map(d=>"■ "+AGENTS[d].kr+"("+MEMBERS[d]+") Lv"+deptLevel(d)+" · 경험"+(((DB.exp||{})[d])||0)+" · 학습"+((DB.deptMemory[d]||[]).length)+"건\n  전문성: "+((knowledgeText(d)||"(적음)").slice(0,160))).join("\n");
  const sys="너는 팀장 '08 "+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS
    +" 각 부서의 실제 역량을 네 통합 지능 기준으로 냉정하게 0~100점으로 평가하라(후하지 말 것). 세 항목: 지식(전문성 깊이)/수행력(자율로 일을 끝내는 능력)/품질(결과물 수준). "
    +"출력은 줄마다 정확히 이 형식만: 'SCORE: 부서영문키 = 지식/수행력/품질' (각 0~100 정수, 슬래시 구분). 부서영문키: "+depts.join(", ")+". 설명 금지.";
  const out=await genText(sys, "[부서 현황]\n"+board, 700, "gemini"); // 무료
  DB.capability=DB.capability||{};
  out.replace(/SCORE:\s*([a-z]+)\s*=\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*\/\s*(\d{1,3})/g,(mm,d,k,e,q)=>{
    if(AGENTS[d]&&d!=="ops"){ const K=Math.min(100,+k),E=Math.min(100,+e),Q=Math.min(100,+q);
      DB.capability[d]={ knowledge:K, execution:E, quality:Q, overall:Math.round((K+E+Q)/3), at:Date.now() }; }
    return mm;
  });
  // 팀장은 부서 최고 + 여유로 산정(항상 압도적)
  const ds=depts.map(d=>DB.capability[d]).filter(Boolean);
  if(ds.length){
    const top=k=>Math.max.apply(null,ds.map(x=>x[k]||0));
    DB.capability.ops={ knowledge:Math.min(100,top("knowledge")+5), execution:Math.min(100,top("execution")+5), quality:Math.min(100,top("quality")+5), overall:Math.min(100, Math.round((Math.min(100,top("knowledge")+5)+Math.min(100,top("execution")+5)+Math.min(100,top("quality")+5))/3)), at:Date.now(), isLeader:true };
  }
  // 일간/주간/누적 비교용 스냅샷 기록 (부서별 종합 + 팀 평균)
  try{
    const dd=depts.map(d=>DB.capability[d]).filter(Boolean);
    if(dd.length){
      const avg=Math.round(dd.reduce((s,x)=>s+(x.overall||0),0)/dd.length);
      const per={}; depts.forEach(d=>{ if(DB.capability[d]) per[d]=DB.capability[d].overall; });
      DB.capHistory=DB.capHistory||[];
      DB.capHistory.push({ at:Date.now(), day:kstDay(), avg, per });
      if(DB.capHistory.length>400) DB.capHistory = trimArchive(DB.capHistory, 400, "capHistory", null);
    }
  }catch(e){}
  saveDB();
  return DB.capability;
}
app.post("/api/ops/capability", async (req,res)=>{
  try{
    if ((req.body||{}).assess){ await assessCapability(); }
    res.json({ ok:true, metrics: capabilityMetrics(), capability: DB.capability||{} });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 회의 기록 삭제: { id } 또는 { ids:[...] }
app.post("/api/meeting/delete", (req,res)=>{
  const b = req.body||{};
  const ids = (b.ids && b.ids.length) ? b.ids.map(Number) : (b.id!==undefined ? [Number(b.id)] : []);
  if(!ids.length) return res.status(400).json({ error:"id 필요" });
  const before = (DB.meetings||[]).length;
  DB.meetings = (DB.meetings||[]).filter(m=> ids.indexOf(m.id)<0 );
  saveDB();
  res.json({ ok:true, removed: before-(DB.meetings||[]).length });
});

// 회의 실행: { topic, depts[], rounds, room } → meeting
app.post("/api/meeting", (req,res)=>{
  try { const b = req.body||{};
    if ((!b.topic && !(b.agenda&&b.agenda.length)) || !b.depts || !b.depts.length) return res.status(400).json({ error:"topic/agenda, depts 필요" });
    const meeting = createMeeting({ topic:b.topic, depts:b.depts, rounds:b.rounds, mode:b.mode, chair:b.chair, agenda:b.agenda, clientNote:b.clientNote, prevSummary:b.prevSummary, room:b.room, alwaysJoin:b.alwaysJoin, engine:(b.engine || (DB.state&&DB.state.meetingEngine) || "claude"), source:"app" });
    processMeeting(meeting).catch(()=>{}); // 비동기 진행 — 발언은 실시간 저장됨
    res.json({ ok:true, id:meeting.id, status:"running" }); // 즉시 응답 (타임아웃 방지)
  } catch(e){ res.status(400).json({ error:String(e.message||e) }); }
});
// 회의 단건 조회 (실시간 진행 상황 폴링용)
app.get("/api/meeting/:id", (req,res)=>{
  const m=(DB.meetings||[]).find(x=>x.id===+req.params.id);
  if(!m) return res.status(404).json({ error:"회의 없음" });
  res.json(m);
});
// 예약 회의 목록/등록/삭제: time "HH:MM"(KST), repeat "daily"|"once"
app.get("/api/meeting-schedules", (req,res)=> res.json(DB.meetingSchedules||[]));
// ===== 프로젝트 엔드포인트 =====
/* 삭제(v288): 옛 /api/projects(배열 시절) — 앞에서 이미 등록돼 실행되지 않던 코드 */
/* 삭제(v288): 옛 /api/projects/create — 같은 경로가 앞에서 이미 등록돼 한 번도 실행되지 않던 코드 */
app.post("/api/projects/run", async (req,res)=>{
  try{ const p=projectById((req.body||{}).id); if(!p) return res.status(404).json({ error:"프로젝트 없음" });
    if(p.status!=="active") return res.status(400).json({ error:"진행 중인 프로젝트가 아니에요" });
    const r=await runProjectCycle(p); res.json({ ok:!!r, project:p }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/projects/note", (req,res)=>{
  try{ const b=req.body||{}; const p=projectById(b.id); if(!p) return res.status(404).json({ error:"프로젝트 없음" });
    const t=String(b.text||"").trim(); if(!t) return res.status(400).json({ error:"의견을 입력하세요" });
    p.clientNotes=p.clientNotes||[]; p.clientNotes.push({ at:Date.now(), text:t.slice(0,500), used:false });
    // 확인 대기 중이던 프로젝트는 의견을 받으면 다시 진행
    if(p.status==="awaiting"){ p.status="active"; p.holdReason=""; p.nextAt=Date.now(); }
    saveDB();
    res.json({ ok:true, project:p }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 즉시 지시: 의견을 남기고 다음 사이클을 기다리지 않고 지금 바로 1회 사이클 실행
app.post("/api/projects/note-run", async (req,res)=>{
  try{ const b=req.body||{}; const p=projectById(b.id); if(!p) return res.status(404).json({ error:"프로젝트 없음" });
    const t=String(b.text||"").trim();
    if(t){ p.clientNotes=p.clientNotes||[]; p.clientNotes.push({ at:Date.now(), text:t.slice(0,500), used:false }); }
    if(p.status==="awaiting"){ p.status="active"; p.holdReason=""; }
    if(p.status!=="active"){ p.status="active"; }
    saveDB();
    const r=await runProjectCycle(p); // 지금 즉시 한 사이클
    res.json({ ok:!!r, project:p }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 토론: 팀장에게 질문/의견을 보내면 즉답을 받고 프로젝트 맥락에 대화로 남김
app.post("/api/projects/discuss", async (req,res)=>{
  try{ const b=req.body||{}; const p=projectById(b.id); if(!p) return res.status(404).json({ error:"프로젝트 없음" });
    const t=String(b.text||"").trim(); if(!t) return res.status(400).json({ error:"내용을 입력하세요" });
    if(!geminiAutoAllowed()) return res.status(400).json({ error:"지금은 자동 지능작업 예산이 소진돼 잠시 후 가능해요" });
    p.discuss=p.discuss||[];
    p.discuss.push({ at:Date.now(), role:"client", text:t.slice(0,600) });
    const recent = (p.log||[]).slice(-4).map(x=>"· C"+x.cycle+" ["+(AGENTS[x.dept]?AGENTS[x.dept].kr:x.dept)+"] "+String(x.work||"").slice(0,100)).join("\n") || "(아직 진행 없음)";
    const chat = p.discuss.slice(-8).map(m=>(m.role==="client"?"클라이언트: ":"팀장: ")+m.text).join("\n");
    const sys="너는 이 회사 팀장 '"+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS+clientBlock()
      +" 아래 프로젝트에 대해 클라이언트와 토론 중이다. 클라이언트의 마지막 말에 대해 팀장으로서 구체적이고 실질적으로 답하라. 방향 제시·근거·다음 액션을 명확히. 되묻기만 하지 말고 네 판단을 제시하되, 클라이언트 결정이 필요한 지점은 짚어라. 한국어로 3~6문장."
      +"\n프로젝트: "+p.title+"\n목표: "+p.goal+"\n최근 진행:\n"+recent+"\n\n[대화]\n"+chat;
    let reply="";
    try{ reply=await genText(sys, "팀장으로서 답하라.", 600, "gemini"); }catch(e){ logError("project-discuss:"+p.id, e); }
    if(!reply) reply="(지금 답변을 생성하지 못했어요. 잠시 후 다시 시도해 주세요.)";
    p.discuss.push({ at:Date.now(), role:"lead", text:String(reply).slice(0,900) });
    if(p.discuss.length>40) p.discuss=p.discuss.slice(-40);
    saveDB();
    res.json({ ok:true, reply:String(reply), project:p }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/projects/interval", (req,res)=>{
  try{ const b=req.body||{}; const p=projectById(b.id); if(!p) return res.status(404).json({ error:"프로젝트 없음" });
    if([60,120,180,360,720,1440].indexOf(+b.intervalMin)<0) return res.status(400).json({ error:"허용된 간격이 아니에요(1/2/3/6/12/24시간)" });
    p.intervalMin=+b.intervalMin; p.nextAt=Date.now()+p.intervalMin*60000; saveDB();
    res.json({ ok:true, project:p }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/projects/status", (req,res)=>{
  try{ const b=req.body||{}; const p=projectById(b.id); if(!p) return res.status(404).json({ error:"프로젝트 없음" });
    const s=String(b.status||""); if(["active","paused","archived","deleted"].indexOf(s)<0) return res.status(400).json({ error:"상태값 오류" });
    if(s==="active"){ const act=(DB.projects||[]).filter(x=>x.status==="active"&&x.id!==p.id); if(act.length>=2) return res.status(400).json({ error:"동시 진행은 최대 2개" }); p.nextAt=Date.now(); }
    p.status=s; saveDB(); res.json({ ok:true, project:p }); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 🏢 프로젝트 회의 — 지금 실행(백그라운드). 앱을 나가도 진행되고 완료 시 카톡 알림.
app.post("/api/projects/meeting", (req,res)=>{
  try{
    const b=req.body||{};
    const topic=String(b.topic||"").trim();
    if(!topic) return res.status(400).json({ error:"회의 주제가 필요해요" });
    const depts=(Array.isArray(b.depts)?b.depts:[]).filter(d=>AGENTS[d]);
    const opts={ topic, depts, projectId:b.projectId||null, rounds:+b.rounds||2, mode:b.mode||"discuss", promote:b.promote!==false, variants:b.variants, judgeMode:b.judgeMode, appUrl:b.appUrl||"" };
    res.json({ ok:true, status:"started", topic });
    setImmediate(()=>{ runProjectMeeting(opts).catch(e=>logError("projectMeeting", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 회의의 후보 안(원문) 전체 조회 — 나란히 비교용
app.get("/api/project-meetings/candidates", (req,res)=>{
  const pm=(DB.projectMeetings||[]).find(x=>String(x.id)===String(req.query&&req.query.id));
  if(!pm) return res.status(404).json({ error:"회의 없음" });
  res.json({ ok:true, topic:pm.topic, winnerAngle:pm.winnerAngle||"", candidates:(pm.candidates||[]).map((c,i)=>({ index:i, angle:c.angle, text:c.text })) });
});
// 📄 결과물을 '다른 프로그램에서 열 수 있는 링크'로 제공(HTML 페이지) + 파일 다운로드(md/txt)
app.get("/api/project-meetings/view", (req,res)=>{
  const pm=(DB.projectMeetings||[]).find(x=>String(x.id)===String(req.query&&req.query.id));
  if(!pm) return res.status(404).set("Content-Type","text/html; charset=utf-8").send("<!doctype html><meta charset=utf-8><p style='font-family:sans-serif'>회의를 찾을 수 없어요.</p>");
  // 열람 토큰 검사(토큰이 있는 회의만 요구 — 구버전 호환)
  if(pm.token && String(req.query.t||"")!==String(pm.token)) return res.status(403).set("Content-Type","text/html; charset=utf-8").send("<!doctype html><meta charset=utf-8><p style='font-family:sans-serif'>열람 권한이 없어요(링크가 올바른지 확인).</p>");
  const meta=(pm.passed?'✅ 검수 통과':'📝 초안')+(pm.winnerAngle?(' · '+pm.winnerAngle):'');
  const dlBase="?id="+pm.id+(pm.token?("&t="+pm.token):"");
  sendDoc(res, req, pm.topic||"결과물", pm.deliverable||pm.summary||"", meta, dlBase);
});
// 📮 발행함 글도 링크/파일로 (모바일에서 다른 앱으로 열기·저장)
app.get("/api/inbox/view", (req,res)=>{
  const it=(DB.pubInbox||[]).find(x=>String(x.id)===String(req.query&&req.query.id));
  if(!it) return res.status(404).set("Content-Type","text/html; charset=utf-8").send("<!doctype html><meta charset=utf-8><p style='font-family:sans-serif'>글을 찾을 수 없어요.</p>");
  if(it.token && String(req.query.t||"")!==String(it.token)) return res.status(403).set("Content-Type","text/html; charset=utf-8").send("<!doctype html><meta charset=utf-8><p style='font-family:sans-serif'>열람 권한이 없어요.</p>");
  const tags=(Array.isArray(it.tags)?it.tags:[]).map(t=>t[0]==="#"?t:("#"+t)).join(" ");
  const raw=(it.title?("# "+it.title+"\n\n"):"")+(it.body||"")+(it.meta?("\n\n---\n📝 메타: "+it.meta):"")+(tags?("\n\n"+tags):"");
  const dlBase="?id="+it.id+(it.token?("&t="+it.token):"");
  sendDoc(res, req, it.title||"발행글", raw, (it.channelName||it.channel||"블로그"), dlBase);
});
// 사람이 특정 안을 직접 채택(판사 결정 오버라이드) → 그 안을 결과물로
app.post("/api/projects/meeting/pick", (req,res)=>{
  try{
    const b=req.body||{};
    const pm=(DB.projectMeetings||[]).find(x=>String(x.id)===String(b.id));
    if(!pm) return res.status(404).json({ error:"회의 없음" });
    const idx=+b.index; const c=(pm.candidates||[])[idx];
    if(!c || !c.text) return res.status(400).json({ error:"해당 안을 찾을 수 없어요" });
    pm.deliverable = String(c.text).trim(); pm.winnerAngle = c.angle+" (직접 채택)"; pm.winnerReason = "클라이언트가 직접 선택"; pm.pickedByUser = true; pm.passed = true;
    saveDB();
    res.json({ ok:true, winnerAngle:pm.winnerAngle });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/project-meetings", (req,res)=>{
  const pid = req.query && req.query.projectId;
  let arr = (DB.projectMeetings||[]);
  if(pid) arr = arr.filter(x=>String(x.projectId||"")===String(pid));
  res.json({ ok:true, meetings: arr.slice(-20).map(x=>({ id:x.id, token:x.token||"", topic:x.topic, depts:x.depts, status:x.status, phase:x.phase, samples:(x.samples||[]).length, candidates:(x.candidates||[]).length, winnerAngle:x.winnerAngle||"", winnerReason:x.winnerReason||"", passed:x.passed, deliverable:x.deliverable, summary:x.summary, promotedTo:x.promotedTo, projectId:x.projectId, at:x.at, doneAt:x.doneAt })) });
});
// 회의 결과물을 발행함(pubInbox)으로 보내 바로 게시 대기로 만든다
app.post("/api/projects/meeting/publish", (req,res)=>{
  try{
    const b=req.body||{};
    const pm=(DB.projectMeetings||[]).find(x=>String(x.id)===String(b.id));
    if(!pm) return res.status(404).json({ error:"회의를 찾을 수 없어요" });
    if(!pm.deliverable) return res.status(400).json({ error:"아직 결과물이 없어요" });
    const it = addToInbox({ channel:b.channel||"tistory", title:pm.topic, body:pm.deliverable, topic:pm.topic });
    saveDB();
    res.json({ ok:true, inboxId:it&&it.id, channel:(it&&it.channelName)||"블로그" });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/meeting-schedule", (req,res)=>{
  const b = req.body||{};
  const { topic, depts, rounds, time, room } = b;
  const kind = (b.kind==="project") ? "project" : "meeting";
  const repeat = b.repeat || "daily"; // once | daily | weekly | interval
  if (!topic) return res.status(400).json({ error:"topic 필요" });
  if (kind!=="project" && (!depts || !depts.length)) return res.status(400).json({ error:"topic, depts 필요" });
  // interval(주기)이 아니면 시각(HH:MM) 필요
  if (repeat !== "interval" && !/^\d{2}:\d{2}$/.test(time||"")) return res.status(400).json({ error:"time(HH:MM) 필요" });
  DB.meetingSchedules = DB.meetingSchedules||[];
  if (DB.meetingSchedules.length >= 20) return res.status(400).json({ error:"예약은 최대 20개" });
  let days = Array.isArray(b.days) ? b.days.map(Number).filter(n=>n>=0&&n<=6) : [];
  if (repeat === "weekly" && !days.length) days = [kstDow()];
  const everyN = Math.max(1, +b.everyN || 1);          // 주기 값 (N)
  const everyUnit = (b.everyUnit === "day") ? "day" : "hour"; // 시간 단위
  const it = {
    id:Date.now()+Math.floor(Math.random()*1000),
    kind, projectId:b.projectId||null, promote:b.promote!==false, variants:(b.variants!=null?+b.variants:undefined), judgeMode:(b.judgeMode==="synth"?"synth":undefined),
    topic, depts:(depts||[]).filter(d=>AGENTS[d]), rounds:+rounds||2,
    mode:b.mode||"discuss", chair:b.chair||"", agenda:b.agenda||[], clientNote:b.clientNote||"",
    time: time||"", repeat, days, everyN, everyUnit, room:room||"",
    lastRunDay:"", nextAt: repeat==="interval" ? (Date.now() + everyN*(everyUnit==="day"?86400000:3600000)) : 0,
    continueLast: !!b.continueLast // 이어가기: 직전 회의 결론을 맥락으로
  };
  DB.meetingSchedules.push(it); saveDB();
  res.json({ ok:true, schedule:it });
});
app.post("/api/meeting-schedule/delete", (req,res)=>{
  const { id } = req.body||{};
  DB.meetingSchedules = (DB.meetingSchedules||[]).filter(x=>x.id!==+id);
  saveDB(); res.json({ ok:true });
});
// ===== 플랫폼 개발실 (오세라 패치 시스템) =====
const APP_ENV_DOC = `이 플랫폼 앱의 환경:
- 바닐라 JS 단일 HTML 앱(PWA). 모든 최상위 함수·변수는 전역(window)이다.
- 핵심 전역: STATE(앱 상태 객체), AGENTS(부서 정의: {strategy,creation,publishing,engagement,analytics,monetization,growth,ops,advisory,scout} 각 {no,kr,role}), DEPT_MEMBERS(부서별 담당자 이름), viewEl(메인 뷰 컨테이너), render()(현재 탭 다시 그림), saveState()(상태 저장), escapeHtml(s), avatar(id,size)(부서 아바타 HTML), logAct(kind,label,ok,note)(활동기록), backendOrigin()(백엔드 주소), useBackend()(백엔드 연결 여부), nowTime().
- 탭(STATE.view): console(팀에이전트 채팅)/office(오피스)/meeting(회의)/content(콘텐츠)/results(실행 결과)/record(기록·분석)/settings(설정). 각 탭은 renderXxx()+bindXxx() 전역 함수.
- 기존 함수 변경(몽키패치): var _orig=window.renderOffice; window.renderOffice=function(){ _orig(); /*추가*/ }; 패턴 사용.
- 다크 테마. CSS 클래스: .s-wrap(섹션 컨테이너) .s-sec(섹션 제목) .note(설명) .cbtn/.cbtn.conn/.cbtn.disc(버튼) .empty(빈 안내).
- 패치 JS는 페이지 로드·초기 렌더 후 1회 실행된다. 즉시실행함수(IIFE)로 감싸고 내부를 try/catch로 보호하라. setInterval 사용 가능. DOM id 충돌을 피하기 위해 새 요소 id에는 접두사 p_ 를 붙여라.`;

// 패치 생성: { request } → 오세라가 JS/CSS 패치 생성
app.post("/api/dev/build", async (req,res)=>{
  try {
    const { request } = req.body||{};
    if (!request || !String(request).trim()) return res.status(400).json({ error:"request 필요" });
    DB.patches = DB.patches||[];
    if (DB.patches.length >= 20) return res.status(400).json({ error:"패치는 최대 20개입니다. 안 쓰는 패치를 삭제하세요." });
    const sys = "너는 이 SNS 자동화 플랫폼의 팀장 '08 플랫폼 운영(오세라)' AI다."+ADDRESS
      + " 클라이언트님이 요청한 기능을 플랫폼에 추가/변경하는 패치를 직접 개발하라.\n\n"+APP_ENV_DOC
      + "\n\n출력 규칙: 반드시 아래 JSON 하나만 출력한다. 마크다운 펜스·설명 금지.\n"
      + '{"title":"패치 이름(짧게)","desc":"무엇이 어떻게 바뀌는지 1~2문장","js":"패치 자바스크립트(IIFE, 내부 try/catch)","css":"필요한 CSS(없으면 빈 문자열)"}'
      + "\n주의: js는 기존 데이터(STATE)를 파괴하지 않아야 하고, 실패해도 앱이 죽지 않게 모든 본문을 try/catch로 감싼다. 외부 네트워크 호출은 backendOrigin() 경유만 허용.";
    const out = await anthropic(sys, "기능 요청: "+request, 4000);
    let p;
    try { p = JSON.parse(out.replace(/^```(json)?/m,"").replace(/```\s*$/m,"").trim()); }
    catch(e){ return res.status(500).json({ error:"패치 생성 결과를 해석하지 못했어요. 요청을 더 구체적으로 적어 다시 시도하세요." }); }
    if (!p.js || typeof p.js !== "string") return res.status(500).json({ error:"패치에 실행 코드가 없습니다. 다시 시도하세요." });
    try { new Function(p.js); } catch(e){ return res.status(500).json({ error:"생성된 코드에 문법 오류가 있어 적용하지 않았어요: "+e.message+" — 다시 시도하세요." }); }
    if (p.js.length > 60000) return res.status(500).json({ error:"패치가 너무 큽니다. 기능을 나눠 요청하세요." });
    const patch = { id:Date.now(), title:String(p.title||"이름 없는 패치").slice(0,60), desc:String(p.desc||"").slice(0,300), js:p.js, css:String(p.css||"").slice(0,20000), enabled:true, at:Date.now(), request:String(request).slice(0,300) };
    DB.patches.push(patch);
    if (!DB.deptMemory.ops) DB.deptMemory.ops = [];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[개발] "+patch.title, note:"플랫폼 패치 개발: "+patch.desc });
    if (DB.deptMemory.ops.length > 40) DB.deptMemory.ops = DB.deptMemory.ops.slice(-40);
    DB.exp = DB.exp||{}; DB.exp.ops = (DB.exp.ops||0)+1;
    saveDB();
    kakaoNotify("🛠 오세라 패치 개발 완료: "+patch.title).catch(()=>{});
    res.json({ ok:true, patch:{ id:patch.id, title:patch.title, desc:patch.desc, enabled:true, at:patch.at } });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/dev/patches", (req,res)=>{
  const full = req.query.full === "1";
  res.json((DB.patches||[]).map(p=> full ? p : ({ id:p.id, title:p.title, desc:p.desc, enabled:p.enabled, at:p.at })));
});
app.post("/api/dev/patch/toggle", (req,res)=>{
  const { id, enabled } = req.body||{};
  const p=(DB.patches||[]).find(x=>x.id===+id);
  if(!p) return res.status(404).json({ error:"패치 없음" });
  p.enabled = !!enabled; saveDB(); res.json({ ok:true });
});
app.post("/api/dev/patch/delete", (req,res)=>{
  DB.patches = (DB.patches||[]).filter(x=>x.id!==+(req.body||{}).id);
  saveDB(); res.json({ ok:true });
});

// ===== 오세라 팀 평가: 부서 자율수행·학습 수준 진단 + 지시 조정 제안 =====
app.post("/api/ops/review", async (req,res)=>{
  try {
    const rows = Object.keys(AGENTS).filter(d=>d!=="ops").map(d=>{
      const mem=(DB.deptMemory[d]||[]).slice(-3).map(x=>"  · "+(x.instruction||"")+" → "+String(x.note||"").slice(0,120)).join("\n");
      const dir=(DB.state&&DB.state.deptDirective&&DB.state.deptDirective[d])||"";
      const kb=knowledgeText(d); const lv=deptLevel(d); const cnt=(DB.deptMemory[d]||[]).length;
      return AGENTS[d].no+" "+AGENTS[d].kr+"("+MEMBERS[d]+") — Lv"+lv+" · 경험치 "+((DB.exp||{})[d]||0)+"회 · 학습 "+cnt+"건"
        +(dir?" / 현재 자율지시: "+dir:" / 자율지시 없음")
        +(kb?"\n  [축적 전문성]\n  "+kb.replace(/\n/g,"\n  "):"\n  [축적 전문성] 아직 없음")
        +(mem?"\n  [최근 기록]\n"+mem:"");
    }).join("\n\n");
    const sys = "너는 이 플랫폼의 팀장 '08 플랫폼 운영(오세라)' AI다."+ADDRESS
      + " 아래 각 부서의 경험치·최근 자율수행/학습 기록·현재 지시를 보고 팀장으로서 평가하라.\n"
      + " 각 부서의 레벨·축적 전문성·학습량을 근거로 '성장도'를 진단하라.\n"
      + "출력 형식(이 형식만):\n성장 진단: (부서별 한 줄씩 '부서명 — Lv·별점(★1~5) · 강점 한마디 · 다음에 키울 점 한마디')\n총평: (가장 빠르게 성장한 부서, 정체된 부서, 팀 전체 성장 방향 2~3문장)\n"
      + "지시조정: (자율수행 지시를 바꾸면 좋을 부서만, 줄마다 'DIRECTIVE: 부서영문키 = 새 지시 한 줄'. 없으면 '없음')\n"
      + "실행제안: (지금 바로 진행하면 좋을 구체 작업 2~4개, 줄마다 'ACTION: 부서영문키 = 바로 진행할 작업 한 줄'. 팀장으로서 다음 할 일을 제안하라.)\n부서 영문키: "+Object.keys(AGENTS).join(", ")
      + profileContext();
    const out = await anthropic(sys, "[부서 현황]\n"+rows, 1800);
    const suggestions = [];
    out.replace(/DIRECTIVE:\s*([a-z]+)\s*=\s*(.+)/g, (mm,d,t)=>{ if(AGENTS[d]&&d!=="ops") suggestions.push({ dept:d, directive:t.trim() }); return mm; });
    const proposals = [];
    out.replace(/ACTION:\s*([a-z]+)\s*=\s*(.+)/g, (mm,d,t)=>{ if(AGENTS[d]) proposals.push({ dept:d, action:t.trim() }); return mm; });
    // 화면에는 raw 지시/액션 줄은 정리
    const reportClean = out.replace(/^\s*(DIRECTIVE|ACTION):.*$/gm, "").replace(/^\s*(지시조정|실행제안)\s*:\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
    const report = out.replace(/지시조정:[\s\S]*$/,"").trim();
    DB.collections = DB.collections||[];
    DB.collections.push({ id:Date.now(), topic:"[오세라 팀 평가]", text:out, at:Date.now(), dept:"ops" });
    if (DB.collections.length>100) DB.collections = trimArchive(DB.collections, 100, "collections", null);
    if (!DB.deptMemory.ops) DB.deptMemory.ops=[];
    DB.deptMemory.ops.push({ at:Date.now(), instruction:"[팀 평가]", note:String(report).slice(0,160) });
    if (DB.deptMemory.ops.length>40) DB.deptMemory.ops=DB.deptMemory.ops.slice(-40);
    DB.exp=DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+1;
    saveDB();
    res.json({ ok:true, report:reportClean, suggestions, proposals });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ③+⑤ 부서 간 지식 공유·성장 회의: 고레벨 부서가 가르치고, 각 부서가 서로에게서 배워 함께 성장
// 부서 간 지식 공유·성장 세션 — 서로 가르치며 함께 성장. 수동/자동 공용.
async function runKnowledgeShare(engine){
  const ids = Object.keys(AGENTS);
  const parts = ids.filter(d => knowledgeText(d) || ((DB.exp||{})[d]||0) > 0);
  if (parts.length < 2) return { ok:true, report:"아직 공유할 전문성이 부족해요. 부서들이 작업·자율수행으로 학습을 더 쌓으면 지식 공유가 가능해져요.", learnings:[] };
  const board = parts.map(d=>{
    const lv=deptLevel(d); const kb=knowledgeText(d);
    const fallback=(DB.deptMemory[d]||[]).slice(-3).map(x=>"· "+String(x.note||"").slice(0,120)).join("\n");
    return AGENTS[d].no+" "+AGENTS[d].kr+" (Lv"+lv+")\n"+(kb||fallback||"(기록 적음)");
  }).join("\n\n");
  const topLv = Math.max.apply(null, parts.map(d=>deptLevel(d)));
  const teachers = parts.filter(d=>deptLevel(d)===topLv).map(d=>AGENTS[d].kr).join(", ");
  const sys = "너는 이 플랫폼의 팀장 '08 플랫폼 운영(오세라)'이며 팀 성장 퍼실리테이터다."+ADDRESS
    + " 아래는 각 부서의 레벨과 축적 전문성이다. 지금 '부서 간 지식 공유·성장 세션'을 진행한다. "
    + "고레벨 부서(현재 최고 Lv"+topLv+": "+teachers+")가 다른 부서를 가르치는 관점으로, 각 부서가 '다른 부서의 전문성에서 배워 자기 업무에 적용할 점' 1~3가지를 구체적으로 정하라. 누구에게 배우는지 근거를 포함하라.\n"
    + "출력 형식(이 형식만):\n"
    + "줄마다 'LEARN: 부서영문키 | (어느 부서의 어떤 전문성에서) 배워 적용할 점 — 한 문장'\n"
    + "마지막에 '코칭: (최고 레벨 부서 관점에서 팀 전체에 주는 성장 조언 2~3문장)'\n"
    + "부서 영문키: " + ids.join(", ") + profileContext();
  const out = await genText(sys, "[부서 전문성 보드]\n"+board, 2000, engine||"gemini"); // 자동 = 무료(Gemini)
  const learnings = [];
  out.replace(/LEARN:\s*([a-z]+)\s*\|\s*(.+)/g, (mm,d,t)=>{
    if (AGENTS[d]) {
      const note = "[지식 공유] "+t.trim();
      if (!DB.deptMemory[d]) DB.deptMemory[d]=[];
      DB.deptMemory[d].push({ at:Date.now(), instruction:"[지식 공유 세션]", note });
      if (DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
      DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
      learnings.push({ dept:d, name:AGENTS[d].kr, learn:t.trim() });
    }
    return mm;
  });
  // 공유로 새로 배운 내용을 각 부서 전문성에 즉시 반영
  for (const lg of learnings){ try{ await distillKnowledge(lg.dept); }catch(e){} }
  DB.collections = DB.collections||[];
  DB.collections.push({ id:Date.now(), topic:"[부서 간 지식 공유·성장 세션]", text:out, at:Date.now(), dept:"ops" });
  if (DB.collections.length>100) DB.collections = trimArchive(DB.collections, 100, "collections", null);
  if (!DB.deptMemory.ops) DB.deptMemory.ops=[];
  DB.deptMemory.ops.push({ at:Date.now(), instruction:"[지식 공유 진행]", note:"부서 간 지식 공유 세션 진행 — "+learnings.length+"개 부서가 상호 학습" });
  DB.exp=DB.exp||{}; DB.exp.ops=(DB.exp.ops||0)+1;
  ensureLeaderLead(); DB.lastKShareAt = Date.now(); saveDB();
  return { ok:true, report:out, learnings };
}
app.post("/api/knowledge-share", async (req,res)=>{
  try { const r = await runKnowledgeShare((req.body||{}).engine); res.json(r); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 자체 점검: 서버 상태 진단 + DB 구조 자가 보완
app.post("/api/ops/clear-errors", (req,res)=>{ try{ const n=(DB.errors||[]).length; DB.errors=[]; saveDB(); res.json({ ok:true, cleared:n }); }catch(e){ res.status(500).json({ error:String(e.message||e) }); } });
// 환율 자동 가져오기(무료 공개 API). 실패 시 현재 설정/기본값 반환.
app.get("/api/fxrate", async (req,res)=>{
  try{
    const r = await fetch("https://open.er-api.com/v6/latest/USD");
    const j = await r.json();
    const rate = j && j.rates && j.rates.KRW;
    if (rate && rate>0){ res.json({ ok:true, usdKrw: Math.round(rate) }); }
    else throw new Error("환율 데이터 없음");
  }catch(e){
    const st=DB.state||{}; res.json({ ok:false, usdKrw: +(st.usdKrw)||+(process.env.PRICE_USD_KRW||1540), error:String(e.message||e) });
  }
});
app.get("/api/selfcheck", async (req,res)=>{
  const checks = [];
  const add = (name, ok, note)=> checks.push({ name, ok:!!ok, note:note||"" });
  add("AI 엔진 키", capsNow().ai, API_KEY?("모델: "+MODEL):(geminiKey()?("모델: "+GEM_MODELS[0]+" (Gemini)"):"AI 열쇠 없음 — 부서 응답 불가"));
  let repaired = 0;
  const tmpl = emptyDB();
  for (const k of Object.keys(tmpl)){ if (DB[k] === undefined){ DB[k] = tmpl[k]; repaired++; } }
  if (repaired) saveDB();
  add("DB 구조", true, repaired? ("누락 항목 "+repaired+"개 자동 복구") : "정상");
  try { fs.mkdirSync(DATA_DIR, { recursive:true }); fs.writeFileSync(path.join(DATA_DIR,".selfcheck"), String(Date.now())); add("디스크 저장", true, DATA_DIR); }
  catch(e){ add("디스크 저장", false, String(e.message||e)); }
  try { const sp = await supaProbe(); add("영구 저장(Supabase)", sp.ok, sp.note); }
  catch(e){ add("영구 저장(Supabase)", false, String(e.message||e).slice(0,100)); }
  try {
    const col=(DB.state&&DB.state.collect)||{};
    const on = col.everyMin>0;
    const last = DB.lastCollectAt ? new Date(DB.lastCollectAt).toLocaleString("ko-KR") : "아직 없음";
    add("자율수행", on, on ? ("주기 "+col.everyMin+"분 · 근무 "+(isWorking()?"중(작동)":"외(대기)")+" · 마지막 실행 "+last) : "꺼짐 — 설정 › 자율수행 주기에서 분을 설정하세요");
  } catch(e){ add("자율수행", false, String(e.message||e).slice(0,80)); }
  add("카카오 알림", !!KAKAO_TOKEN, KAKAO_TOKEN?"연동됨":"미설정(선택)");
  add("진짜 성우(Gemini TTS)", true, (geminiKey())?("사용 가능 · 모델 "+TTS_MODEL):"GEMINI_API_KEY 미설정 — 기기 음성만 사용");

  add("작업 기록", true, "작업 "+(DB.jobs||[]).length+"건 · 회의 "+(DB.meetings||[]).length+"건 · 자료 "+((DB.collections||[]).length)+"건");
  const memN = Object.values(DB.deptMemory||{}).reduce((a,b)=>a+(b||[]).length,0);
  const perDept = Object.keys(AGENTS).map(d=>{ const n=(DB.deptMemory[d]||[]).length; const e=(DB.exp&&DB.exp[d])||0; return AGENTS[d].kr+" "+n+"건(Lv"+(Math.floor(e/5)+1)+")"; }).join(" · ");
  const zero = Object.keys(AGENTS).filter(d=>!((DB.deptMemory[d]||[]).length)).map(d=>AGENTS[d].kr);
  add("부서별 학습", memN>0, "총 "+memN+"건 · "+perDept + (zero.length? ("  ※ 아직 학습 0건: "+zero.join(", ")) : ""));
  const errs = (DB.errors||[]).slice(-10);
  add("최근 오류", errs.length===0, errs.length? (errs.length+"건 (마지막: "+(errs[errs.length-1].where||"")+" — "+String(errs[errs.length-1].msg||"").slice(0,80)+")") : "없음");
  add("가동 시간", true, Math.floor(process.uptime()/60)+"분");
  res.json({ ok: checks.every(c=>c.ok || ["카카오 알림","영구 저장(Supabase)","최근 오류","진짜 성우(Gemini TTS)"].includes(c.name)), checks, at:Date.now() });
});
app.get("/api/jobs", (req,res)=> res.json(DB.jobs.slice(-50)));

// 카카오 챗봇 웹훅 (하행: 카톡 지시 → 처리 → 카톡 응답)
app.post("/api/kakao/webhook", async (req,res)=>{
  try {
    const utter = req.body?.userRequest?.utterance || "";
    const uid = req.body?.userRequest?.user?.id || "";
    const callbackUrl = req.body?.userRequest?.callbackUrl || "";
    if (ALLOWED_KAKAO.length && !ALLOWED_KAKAO.includes(uid)) {
      return res.json(kakaoText("권한이 없는 사용자입니다."));
    }
    // 콜백 지원 봇(AI 챗봇 전환 완료): 5초 제한을 넘기지 않도록 즉시 대기응답 후 백그라운드 처리
    if (callbackUrl) {
      res.json({ version:"2.0", useCallback:true, data:{ text:"팀장이 살펴보고 있어요… 잠시만요 🙂" } });
      // 백그라운드에서 실제 처리 → callbackUrl로 최종 답 전송
      (async ()=>{
        let reply = "";
        try { reply = await processKakaoUtterance(utter); }
        catch(e){ reply = "처리 오류: "+(e.message||e); }
        try {
          await fetch(callbackUrl, {
            method:"POST", headers:{ "Content-Type":"application/json" },
            body: JSON.stringify(kakaoText(String(reply||"처리했습니다.").slice(0,3800)))
          });
        } catch(e){ logError("kakao-callback-send", e); }
      })();
      return;
    }
    // 콜백 미지원(심사 전): 동기 처리 — 5초 안에 끝나는 간단한 명령만 정상 응답
    const reply = await processKakaoUtterance(utter);
    res.json(kakaoText(String(reply||"처리했습니다.").slice(0,3800)));
  } catch(e){ res.json(kakaoText("처리 오류: "+(e.message||e))); }
});
// 카카오 발화 1건을 처리해 답변 텍스트를 돌려준다 (동기/콜백 공용)
async function processKakaoUtterance(utter){
  // 예약 외부발행 관리 의도면 팀장(오세라)이 직접 처리
  const isSchedCmd = /예약/.test(utter) || (/발행|게시|올려|포스팅/.test(utter) && /(매일|매주|오전|오후|\d\s*시|\d\s*건|건수|시각|시간|취소|삭제|목록|중단|정지)/.test(utter));
  if (isSchedCmd) {
    const out = await opsCommand(utter, "kakao");
    return (out && out.reply) || "예약 발행을 처리했어요.";
  }
  // 프로젝트 명령: "프로젝트 목록" / "프로젝트 [이름] 지시: ..." / "프로젝트 [이름] 진행"
  if (/프로젝트/.test(utter)) {
    const active = (DB.projects||[]).filter(p=>p.status==="active"||p.status==="awaiting");
    if (/목록|리스트|상태|현황|뭐(가|)\s*있/.test(utter)) {
      if(!active.length) return "진행 중인 프로젝트가 없어요. 앱에서 새로 시작할 수 있어요.";
      const lines = active.map(p=>"• "+p.title+" (사이클 "+(p.cycle||0)+"회"+(p.status==="awaiting"?" · 🙋확인 대기":"")+")").join("\n");
      return "📋 진행 중 프로젝트\n"+lines+"\n\n'프로젝트 [이름] 지시: 내용' 으로 지시하거나 '프로젝트 [이름] 진행' 으로 즉시 한 사이클을 돌릴 수 있어요.";
    }
    let target = active.find(p=> utter.indexOf(String(p.title).slice(0,6))>=0) || active[0];
    if (!target) return "진행 중인 프로젝트가 없어요. 앱에서 먼저 시작해 주세요.";
    const dirMatch = utter.match(/지시[:：]?\s*(.+)$/) || utter.match(/(?:해줘|하자|가자|반영|바꿔|추가|수정)\s*[:：]?\s*(.+)$/);
    if (/진행|사이클|돌려|실행/.test(utter) && !/지시/.test(utter)) {
      if(target.status==="awaiting"){ target.status="active"; target.holdReason=""; }
      await runProjectCycle(target); saveDB();
      const last=(target.log||[]).slice(-1)[0]||{};
      return "▶ '"+target.title+"' 한 사이클 진행했어요.\n["+(AGENTS[last.dept]?AGENTS[last.dept].kr:last.dept||"")+"] "+String(last.work||"").slice(0,300);
    }
    const dir = dirMatch ? dirMatch[1].trim() : "";
    if (dir) {
      target.clientNotes=target.clientNotes||[]; target.clientNotes.push({ at:Date.now(), text:dir.slice(0,500), used:false });
      if(target.status==="awaiting"){ target.status="active"; target.holdReason=""; }
      await runProjectCycle(target); saveDB();
      const last=(target.log||[]).slice(-1)[0]||{};
      return "✅ '"+target.title+"'에 지시를 반영해 진행했어요.\n["+(AGENTS[last.dept]?AGENTS[last.dept].kr:last.dept||"")+"] "+String(last.work||"").slice(0,300);
    }
    // 그 외는 질문·토론으로 간주 → 팀장(오세라)이 프로젝트 맥락으로 답변
    const q = utter.replace(/프로젝트/,"").replace(new RegExp(String(target.title).slice(0,6),"g"),"").trim() || utter;
    target.discuss=target.discuss||[];
    target.discuss.push({ at:Date.now(), role:"client", text:q.slice(0,600) });
    const recent = (target.log||[]).slice(-4).map(x=>"· C"+x.cycle+" ["+(AGENTS[x.dept]?AGENTS[x.dept].kr:x.dept)+"] "+String(x.work||"").slice(0,100)).join("\n") || "(아직 진행 없음)";
    const chat = target.discuss.slice(-8).map(m=>(m.role==="client"?"클라이언트: ":"팀장: ")+m.text).join("\n");
    const sys="너는 이 회사 팀장 '"+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS+clientBlock()
      +" 아래 프로젝트에 대해 클라이언트가 카카오톡으로 질문·토론한다. 구체적이고 실질적으로, 방향·근거·다음 액션을 명확히 답하라. 되묻기만 하지 말고 네 판단을 제시하되 결정이 필요한 지점은 짚어라. 카톡이니 한국어로 2~5문장, 간결하게."
      +"\n프로젝트: "+target.title+"\n목표: "+target.goal+"\n최근 진행:\n"+recent+"\n\n[대화]\n"+chat;
    let reply=""; try{ reply=await genText(sys, "팀장으로서 답하라.", 500, "gemini"); }catch(e){ logError("kakao-project-discuss", e); }
    if(!reply) reply="지금 답변을 생성하지 못했어요. 잠시 후 다시 물어봐 주세요.";
    target.discuss.push({ at:Date.now(), role:"lead", text:String(reply).slice(0,900) });
    if(target.discuss.length>40) target.discuss=target.discuss.slice(-40);
    saveDB();
    return "👑 팀장 ["+String(target.title).slice(0,20)+"]\n"+String(reply).slice(0,900);
  }
  // 일반 지시 → 부서 처리
  const job = await handleInstruction(utter, "kakao");
  return job.results.map(r=>AGENTS[r.dept].no+" "+AGENTS[r.dept].kr+":\n"+r.text).join("\n\n").slice(0,1000) || "처리했습니다.";
}
function kakaoText(text){ return { version:"2.0", template:{ outputs:[{ simpleText:{ text } }] } }; }

// 카카오 알림 발송(상행): { text } → 나에게 보내기
app.post("/api/notify", async (req,res)=>{
  try { res.json(await kakaoNotify(req.body?.text || "")); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 발행 승인/거절 (카톡 버튼이 여는 링크)
app.get("/api/approve", async (req,res)=>{
  const ap = (DB.approvals||[]).find(a=>String(a.id)===String(req.query.id) && a.code===req.query.code && a.status==="pending");
  if(!ap) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 승인입니다.");
  ap.status="approved"; saveDB();
  let results; try { results = await doActualPublish(ap.content, ap.platforms); } catch(e){ results=[{platform:"(오류)",ok:false,note:String(e.message||e)}]; }
  kakaoNotify("✅ 승인 발행: "+ap.platforms.join(", ")+" — "+results.map(r=>r.platform+(r.ok?"✓":"✗")).join(" ")).catch(()=>{});
  res.send("<meta charset=utf-8><pre>승인되어 발행했습니다.\n"+results.map(r=>r.platform+": "+(r.ok?("완료"+(r.url?" "+r.url:"")):("실패 — "+(r.note||"")))).join("\n")+"</pre>");
});
app.get("/api/reject", (req,res)=>{
  const ap = (DB.approvals||[]).find(a=>String(a.id)===String(req.query.id) && a.code===req.query.code && a.status==="pending");
  if(!ap) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 승인입니다.");
  ap.status="rejected"; saveDB();
  res.send("<meta charset=utf-8>거절되었습니다. 발행하지 않습니다.");
});
// 프로젝트 승인(카톡 버튼): 승인하면 대기 해제 + 즉시 한 사이클 진행
app.get("/api/projects/approve", async (req,res)=>{
  const p = projectById(req.query.id);
  if(!p || p.approveCode!==req.query.code) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  p.approveCode=""; p.status="active"; p.holdReason=""; p.nextAt=Date.now();
  p.clientNotes=p.clientNotes||[]; p.clientNotes.push({ at:Date.now(), text:"[카톡 승인] 위 방향으로 승인함. 계속 진행.", used:false });
  saveDB();
  res.send("<meta charset=utf-8><pre>✅ 승인되었습니다. 이 방향으로 계속 진행합니다.\n('"+String(p.title||"").slice(0,40)+"')</pre>");
  try{ runProjectCycle(p).then(()=>kakaoNotify("▶ 프로젝트 '"+p.title+"' 승인 후 한 사이클을 진행했어요.").catch(()=>{})).catch(e=>logError("proj-approve-run",e)); }catch(e){}
});
// 프로젝트 보류(카톡 버튼): 대기 유지, 앱에서 지시하도록 안내
app.get("/api/projects/hold", (req,res)=>{
  const p = projectById(req.query.id);
  if(!p || p.approveCode!==req.query.code) return res.send("<meta charset=utf-8>유효하지 않거나 이미 처리된 요청입니다.");
  p.approveCode=""; saveDB();
  res.send("<meta charset=utf-8><pre>⏸ 보류했습니다.\n앱 프로젝트 탭에서 방향을 지시하거나 팀장과 토론해 주세요.</pre>");
});
// 앱에서 보는 승인 대기 목록
app.get("/api/approvals", (req,res)=>{
  res.json((DB.approvals||[]).filter(a=>a.status==="pending").map(a=>({
    id:a.id, code:a.code, platforms:a.platforms||[],
    title:String((a.content&&(a.content.title||a.content.description))||"").slice(0,90), at:a.at
  })));
});

// ===== Human-in-the-Loop: 콘텐츠 승인/반려/수정 =====
// 콘텐츠 생성 결과를 '승인 대기'로 올림
function queueContentApproval(dept, topic, label, content, reviews){
  DB.contentApprovals = DB.contentApprovals || [];
  const item={ id:Date.now()+Math.floor(Math.random()*1000), dept, topic:topic||"", label:label||"", content:String(content||""), reviews:reviews||[], status:"pending", at:Date.now() };
  DB.contentApprovals.push(item);
  if(DB.contentApprovals.length>50) DB.contentApprovals = trimArchive(DB.contentApprovals, 50, "contentApprovals", null);
  saveDB();
  // 새 콘텐츠가 올라오면 카톡 알림 (설정 contentNotify가 false가 아니면 기본 ON)
  try {
    if((DB.state||{}).contentNotify !== false){
      const deptKr = (AGENTS[dept]?AGENTS[dept].kr:dept)||"";
      const preview = String(content||"").replace(/\s+/g," ").slice(0,80);
      kakaoNotify("📝 새 콘텐츠가 올라왔어요 — "+deptKr+(topic?(" · "+String(topic).slice(0,30)):"")+"\n\""+preview+(String(content||"").length>80?"…":"")+"\"\n\n앱 '콘텐츠' 탭에서 확인·승인하세요.").catch(()=>{});
    }
  } catch(e){}
  return item;
}
app.get("/api/content-approvals", (req,res)=>{
  res.json((DB.contentApprovals||[]).filter(a=>a.status==="pending").map(a=>({
    id:a.id, dept:a.dept, topic:a.topic, label:a.label, content:a.content, reviews:a.reviews, at:a.at
  })));
});
// 승인: 확정 → 학습 반영
app.post("/api/content-approve", (req,res)=>{
  try{
    const it=(DB.contentApprovals||[]).find(a=>String(a.id)===String((req.body||{}).id) && a.status==="pending");
    if(!it) return res.status(404).json({ error:"대기 중인 항목이 없어요" });
    it.status="approved"; it.decidedAt=Date.now();
    const d=it.dept||"creation";
    DB.deptMemory[d]=DB.deptMemory[d]||[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[승인된 콘텐츠] "+(it.label||""), note:"클라이언트 승인 · "+String(it.content).slice(0,300) });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+1;
    saveDB();
    res.json({ ok:true, content:it.content });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 반려: 사유 반영해 재작성 → 다시 대기
app.post("/api/content-reject", async (req,res)=>{
  try{
    const b=req.body||{};
    const it=(DB.contentApprovals||[]).find(a=>String(a.id)===String(b.id) && a.status==="pending");
    if(!it) return res.status(404).json({ error:"대기 중인 항목이 없어요" });
    const reason=String(b.reason||"").trim();
    const d=it.dept||"creation"; const a=AGENTS[d];
    let sys="너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE;
    const kb=knowledgeText(d); if(kb) sys+="\n\n[축적 전문성]\n"+kb;
    sys+=" 아래 콘텐츠에 대한 클라이언트 반려 사유를 반드시 반영해, 개선한 완성본만 다시 출력하라. 한국어로."+profileContext();
    const revised=await genText(sys, "[반려 사유]\n"+(reason||"전반적으로 다시")+"\n\n[기존 콘텐츠]\n"+it.content, 1500, workEngine());
    it.content=String(revised); it.reviews=(it.reviews||[]).concat([{ round:"반려", verdict:"REJECT", feedback:reason }]); it.at=Date.now();
    // 학습: 반려 피드백
    DB.deptMemory[d]=DB.deptMemory[d]||[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[클라이언트 반려]", note:reason.slice(0,200) });
    saveDB();
    res.json({ ok:true, content:it.content });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 직접 수정 확정: 클라이언트가 손본 최종본 저장 → 학습(가장 강한 신호)
app.post("/api/content-edit", (req,res)=>{
  try{
    const b=req.body||{};
    const it=(DB.contentApprovals||[]).find(a=>String(a.id)===String(b.id) && a.status==="pending");
    if(!it) return res.status(404).json({ error:"대기 중인 항목이 없어요" });
    const edited=String(b.content||"").trim();
    if(!edited) return res.status(400).json({ error:"수정 내용을 입력하세요" });
    it.content=edited; it.status="approved"; it.decidedAt=Date.now(); it.edited=true;
    const d=it.dept||"creation";
    DB.deptMemory[d]=DB.deptMemory[d]||[];
    DB.deptMemory[d].push({ at:Date.now(), instruction:"[클라이언트 직접수정 최종본]", note:edited.slice(0,300) });
    DB.exp=DB.exp||{}; DB.exp[d]=(DB.exp[d]||0)+2; // 직접수정본은 강한 학습 신호
    if(DB.exp[d]%3===0){ try{ distillKnowledge(d); }catch(e){} }
    saveDB();
    res.json({ ok:true, content:edited });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 정기 자료수집 조회
app.get("/api/collections", (req,res)=> res.json((DB.collections||[]).slice(-50)));

// AI 이미지 생성: { prompt } → { url }
// 진짜 성우 TTS: { text, dept | voice } → { audio(base64 wav), mime }
app.post("/api/tts", async (req,res)=>{
  try { const { text, dept, voice } = req.body||{};
    if (!text) return res.status(400).json({ error:"text 필요" });
    const v = voice || DEPT_VOICE[dept] || "Charon";
    const audio = await ttsGemini(text, v);
    res.json({ ok:true, audio, mime:"audio/wav", voice:v });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/tts/voices", (req,res)=> res.json({ map:DEPT_VOICE, enabled: !!geminiKey() }));
app.post("/api/generate-image", async (req,res)=>{
  try {
    const prompt = (req.body && req.body.prompt || "").trim();
    if (!prompt) return res.status(400).json({ error:"prompt 필요" });
    const url = await generateImage(prompt);
    res.json({ url });
  } catch(e){ logError("generate-image", e); res.status(500).json({ error:String(e.message||e) }); }
});

// AI 영상 생성: { prompt } → { url } (Replicate, 시간이 걸릴 수 있음)
app.post("/api/generate-video", async (req,res)=>{
  try {
    const prompt = (req.body && req.body.prompt || "").trim();
    if (!prompt) return res.status(400).json({ error:"prompt 필요" });
    const url = await generateVideo(prompt);
    res.json({ url });
  } catch(e){ logError("generate-video", e); res.status(500).json({ error:String(e.message||e) }); }
});

// 미디어 파일 업로드(영상/이미지): { data(base64 or dataURL), mime } → { url }
app.post("/api/upload-video", async (req,res)=>{
  try {
    const data = req.body && req.body.data;
    if (!data) return res.status(400).json({ error:"data 필요" });
    const mime = (req.body && req.body.mime) || "video/mp4";
    const b64 = String(data).replace(/^data:[^;]+;base64,/, "");
    const url = await uploadMedia(b64, mime);
    res.json({ url });
  } catch(e){ logError("upload-video", e); res.status(500).json({ error:String(e.message||e) }); }
});

// 비용·토큰 사용량: 누적 토큰 + 예상 비용(USD)
app.get("/api/usage", (req,res)=>{
  const u = DB.usage || { in:0, out:0, calls:0 };
  const st = DB.state || {};
  const inRate = +(process.env.PRICE_IN_PER_M || 3), outRate = +(process.env.PRICE_OUT_PER_M || 15);
  const usdKrw = +(st.usdKrw) || +(process.env.PRICE_USD_KRW || 1540); // 설정 환율 우선, 없으면 env, 기본 1540
  const monthLimitKrw = +(st.monthLimitKrw) || 0; // 0 = 한도 알림 끔
  const krw = c => Math.round(c*usdKrw);
  const cost = x => (x.in/1e6)*inRate + (x.out/1e6)*outRate;
  const today = todayStr(), month = today.slice(0,7);
  const pubToday = (DB.jobs||[]).filter(j=>j.type==="publish" && j.ok && new Date(j.at).toISOString().slice(0,10)===today).reduce((a,j)=>a+(j.count||1),0);
  const ud = (DB.usageDaily && DB.usageDaily.date===today) ? DB.usageDaily : { in:0, out:0, calls:0 };
  const um = (DB.usageMonthly && DB.usageMonthly.month===month) ? DB.usageMonthly : { in:0, out:0, calls:0 };
  const costAll=cost(u), costToday=cost(ud), costMonth=cost(um);
  const krwMonth=krw(costMonth);
  res.json({
    tokensIn:u.in, tokensOut:u.out, calls:u.calls, estCostUsd:+costAll.toFixed(4), estCostKrw:krw(costAll),
    tokensInToday:ud.in, tokensOutToday:ud.out, callsToday:ud.calls, estCostUsdToday:+costToday.toFixed(4), estCostKrwToday:krw(costToday),
    tokensInMonth:um.in, tokensOutMonth:um.out, callsMonth:um.calls, estCostUsdMonth:+costMonth.toFixed(4), estCostKrwMonth:krwMonth,
    publishesToday:pubToday, usdKrw, inRate, outRate,
    monthLimitKrw, monthOver: (monthLimitKrw>0 && krwMonth>=monthLimitKrw),
    monthPct: monthLimitKrw>0 ? Math.min(100, Math.round(krwMonth/monthLimitKrw*100)) : 0,
    gemini: geminiRateInfo(), paidFallback: !!(st.allowPaidFallback),
    geminiBudget: (function(){ const b=geminiBudget(); return { monthLimitKrw:b.monthLimit, monthKrw:b.monthKrw, dayKrw:b.dayKrw, monthPct: b.monthLimit>0?Math.min(100,Math.round(b.monthKrw/b.monthLimit*100)):0, monthOver:b.monthOver, paused:!geminiAutoAllowed(), calls:b.calls }; })(),
    paidMode: paidModeOn(), paidGeminiOn: !!(st.paidGeminiOn), paidKeyAvailable: paidKeyAvailable(),
    search: { today: searchesToday(), cap: searchDailyCap(), total: (DB.geminiSearchTotal||0), on: (st.nightSearchOn!==false) }
  });
});

// 에러 로그 조회
app.get("/api/errors", (req,res)=> res.json((DB.errors||[]).slice(-50)));

// ===== 🩺 시스템 건강 상태: 오류(묶음)·작업·API·저장을 한 화면에 =====
app.get("/api/health", (req,res)=>{
  const now = Date.now();
  const _ver = SERVER_VERSION;
  const groups = {};
  (DB.errors||[]).forEach(e=>{
    const key = (e.where||"")+"|"+String(e.msg||"").slice(0,60);
    if(!groups[key]) groups[key] = { where:e.where||"", msg:String(e.msg||"").slice(0,160), count:0, last:0 };
    groups[key].count++; groups[key].last = Math.max(groups[key].last, e.at||0);
  });
  const errorGroups = Object.keys(groups).map(k=>groups[k]).sort((a,b)=>b.last-a.last).slice(0,12);
  const errs24h = (DB.errors||[]).filter(e=>(now-(e.at||0))<86400000).length;
  const rateWaits24h = (DB.rateWaits||[]).filter(w=>(now-(w.at||0))<86400000).length;
  function jobStat(arr){ const s={queued:0,running:0,done:0,error:0,stuck:0}; (arr||[]).forEach(j=>{ if(s[j.status]!=null)s[j.status]++; if(j.status==="running" && (now-(j.startedAt||j.at||now))>900000) s.stuck++; }); return s; }
  const learn = jobStat(DB.learnJobs), page = jobStat(DB.pageJobs);
  const api = { geminiKey: !!geminiKey(), cooldownActive: now<geminiCooldownUntil,
    cooldownSec: Math.max(0, Math.ceil((geminiCooldownUntil-now)/1000)),
    searchesToday: (typeof searchesToday==="function"?searchesToday():0),
    researchMode: (DB.state&&DB.state.researchMode)||"free", paidGeminiOn: paidModeOn() };
  const storage = { saveFailStreak: _saveFailStreak||0, lastSaveErr: String(_lastSaveErr||"").slice(0,140),
    lastSaveOkMinAgo: _lastSaveOkAt ? Math.round((now-_lastSaveOkAt)/60000) : -1 };
  const problems = [];
  if(!api.geminiKey) problems.push("GEMINI_API_KEY 미설정");
  if(storage.saveFailStreak>0) problems.push("데이터 저장 실패 "+storage.saveFailStreak+"회");
  if(learn.stuck+page.stuck>0) problems.push("멈춘 작업 "+(learn.stuck+page.stuck)+"건");
  if(errs24h>10) problems.push("최근 24시간 오류 "+errs24h+"건");
  res.json({ ok:true, version:_ver, bootedAt:SERVER_BOOTED_AT, at:now, status: problems.length?"warn":"ok", problems,
    errors:{ total:(DB.errors||[]).length, last24h:errs24h, groups:errorGroups },
    rateWaits:{ last24h:rateWaits24h, note:"Gemini 무료 한도로 잠시 쉰 횟수 — 오류 아님(자동 재시도됨)" },
    jobs:{ learn, page }, api, storage });
});

// ===== 🧪 자가 점검(스모크 테스트): 핵심 경로를 실제로 한 번씩 돌려 pass/fail =====
app.get("/api/selftest", async (req,res)=>{
  const deep = String((req.query&&req.query.deep)||"")==="1";  // deep=1이면 유료 가능성 있는 LLM까지 점검
  const results = [];
  const t = async (name, fn)=>{ const s=Date.now(); try{ const d=await fn(); results.push({ name, ok:true, ms:Date.now()-s, detail:String(d||"ok").slice(0,120) }); }catch(e){ results.push({ name, ok:false, ms:Date.now()-s, detail:String(e.message||e).slice(0,160) }); } };
  await t("JSON 파서(safeJson)", async()=>{ const o=safeJson('{"a":1}',null); if(!o||o.a!==1) throw new Error("파싱 실패"); return "ok"; });
  await t("점수·부족분 파서", async()=>{ const r=parseReviewScore("점수: 72\n부족: 여백이 부족함, CTA 불명확",null); if(r.score!==72||!r.gaps.length) throw new Error("추출 실패"); return "72점 · gaps "+r.gaps.length+"개"; });
  await t("데이터 저장(saveDB)", async()=>{ saveDB(); if(_saveFailStreak>0) throw new Error("저장 실패 누적 "+_saveFailStreak+"회"); return "ok"; });
  await t("카카오 토큰", async()=>{ const tk=await getKakaoToken(); return tk?"발급 ok":"토큰 없음"; });
  await t("무료 웹검색(DuckDuckGo)", async()=>{ const u=await freeSearchUrls("고흥 유자 마케팅",3); if(!u.length) throw new Error("결과 0건(Render 차단 의심)"); return u.length+"건"; });
  await t("웹페이지 수집(+리더 폴백)", async()=>{ const h=await fetchPageText("https://example.com"); if(!h||h.length<50) throw new Error("본문 없음"); return (h||"").length+"자"; });
  if(deep){
    await t("Gemini 텍스트(무료)", async()=>{ const x=await geminiText("한 단어로 인사해",40); if(!x) throw new Error("빈 응답"); return String(x).slice(0,30); });
    await t("Gemini 검색(grounding)", async()=>{ const s=await geminiSearch("고흥 특산물 한 줄",200); return (s&&s.text)?("응답 ok"+((s.sources||[]).length?" · 검색근거 "+s.sources.length:" · 검색근거 없음")):"빈 응답"; });
    await t("Claude 호출", async()=>{ const x=await anthropic("한국어로 답하라.","'정상'이라고만 답해",20); return String(x||"").slice(0,20); });
  }
  const pass = results.filter(r=>r.ok).length;
  res.json({ ok:true, pass, fail:results.length-pass, total:results.length, deep, results });
});

// ===== ① 브랜드 학습: 고흥/민앤팜 브랜드 프로필(모든 생성의 기준) =====
app.get("/api/brand", (req,res)=>{ const b=DB.brandProfile||{text:"",at:0}; res.json({ ok:true, text:b.text||"", at:b.at||0 }); });
app.post("/api/brand", async (req,res)=>{
  try{
    const b=req.body||{};
    if(typeof b.text==="string" && !b.material && !b.url && b.distill!==true){
      DB.brandProfile={ text:String(b.text).slice(0,4000), at:Date.now() }; saveDB();
      return res.json({ ok:true, text:DB.brandProfile.text, mode:"saved" });
    }
    let material=String(b.material||b.text||"");
    if(b.url){ try{ const h=await fetchPageText(String(b.url)); if(h) material+=("\n\n[페이지] "+b.url+"\n"+h.slice(0,12000)); }catch(e){ material+=("\n\n[페이지 실패] "+String(e.message||e)); } }
    if(!material.trim()) return res.status(400).json({ error:"브랜드 자료(텍스트 또는 URL)가 필요해요" });
    const prior=(DB.brandProfile&&DB.brandProfile.text)||"";
    const sys="너는 민앤팜(전남 고흥 특산물)의 브랜드 가이드 정리 담당이다. 아래 자료에서 '모든 콘텐츠 제작의 기준이 될 브랜드 프로필'을 뽑아 기존 것과 통합·정교화하라. 한국어로, 아래 형식만(설명·서론 금지):\n브랜드 한 줄: (무엇을 파는 누구인가)\n핵심 가치·톤: (말투·분위기 3~5개)\n반드시 지킬 표현: (사실 기반·수치·산지 등)\n피해야 할 표현: (과장·근거 없는 최상급·금지어)\n대표 제품·사실: (제품명·당도·산지·인증 등 구체 수치)\n자주 쓰는 키워드·해시태그:";
    const out=await anthropic(sys, "[기존 브랜드 프로필]\n"+(prior||"(없음)")+"\n\n[새 자료]\n"+material.slice(0,16000), 1200);
    if(/포함되어 있지 않|붙여넣기 해|자료를 주시면/.test(out)) return res.status(400).json({ error:"이 자료에서는 브랜드 내용을 찾지 못했어요. 기억은 그대로 두었어요" });
    DB.brandProfile={ text:String(out).slice(0,4000), at:Date.now() }; saveDB();
    res.json({ ok:true, text:DB.brandProfile.text, mode:"distilled" });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===== ② 원소스 멀티플랫폼 변환: 콘텐츠 1개 → 플랫폼별 재가공 (백그라운드 작업) =====
const REPURPOSE_FORMATS = {
  instagram: "인스타그램 피드 — 후킹 첫 문장 + 본문(줄바꿈 넉넉히, 이모지 적절) + 해시태그 8~12개. 저장·공유 유도.",
  reels:     "인스타 릴스/숏폼 대본 — 0~3초 후킹, 컷별 자막(3~5컷), 마지막 CTA. 세로 영상용.",
  shorts:    "유튜브 쇼츠 대본 — 3초 후킹 + 15~40초 내레이션/자막 흐름 + 끝 CTA. 제목 후보 2개.",
  blog:      "네이버/티스토리 블로그 — SEO 제목, 소제목 3~5개, 정보성 본문(600~1000자), 자연스러운 키워드, 마무리.",
  youtube:   "유튜브 영상 설명란 — 제목 후보 3개 + 설명(첫 2줄 후킹) + 타임스탬프 뼈대 + 태그.",
  thread:    "스레드/X — 3~6개 연속 포스트로 분할, 각 280자 내, 첫 포스트 후킹.",
  kakao:     "카카오채널 소식 — 짧고 친근한 톤, 핵심 혜택 + 링크 유도."
};
const REPURPOSE_KR = { instagram:"인스타 피드", reels:"릴스", shorts:"유튜브 쇼츠", blog:"블로그", youtube:"유튜브 설명란", thread:"스레드/X", kakao:"카카오채널" };
function trimRepurposeJobs(){ DB.repurposeJobs=DB.repurposeJobs||[]; if(DB.repurposeJobs.length>15) DB.repurposeJobs = trimArchive(DB.repurposeJobs, 15, "repurposeJobs", null); }
async function runRepurposeJob(id, appUrl){
  const j=(DB.repurposeJobs||[]).find(x=>String(x.id)===String(id)); if(!j) return;
  j.status="running"; j.startedAt=Date.now(); saveDB(); beginJobMode();
  try{
    const list=(j.platforms||[]).filter(p=>REPURPOSE_FORMATS[p]).slice(0,7);
    if(!list.length) throw new Error("변환할 플랫폼이 없어요");
    if(!String(j.source||"").trim()) throw new Error("원본 콘텐츠가 비었어요");
    j.variants={};
    for(const p of list){
      logStep(j, "✍️ "+(REPURPOSE_KR[p]||p)+" 형식으로 변환 중");
      const sys="너는 민앤팜(고흥 특산물)의 콘텐츠 리퍼포징 전문가다."+brandBlock()+profileContext()
        +(knowledgeText("creation")?("\n\n[제작 품질 공식]\n"+knowledgeText("creation")):"")
        +(knowledgeText("monetization")?("\n\n[전환 품질 공식]\n"+knowledgeText("monetization")):"")
        +"\n\n아래 '원본 콘텐츠'를 핵심 손실 없이 아래 형식으로 재가공하라. 형식: "+REPURPOSE_FORMATS[p]+" 브랜드 사실·수치는 왜곡 금지. 결과물만 출력(설명 금지).";
      let _v = stripFences(await anthropic(sys, "[원본]\n"+String(j.source).slice(0,8000), 1500));
      // v246: 재활용 결과물도 '완성본' — 오세라 검증 없이 나가면 안 된다
      try{
        logStep(j, "👑 총괄 오세라 검증 중 — "+(REPURPOSE_KR[p]||p));
        const g = await verifyFinal((REPURPOSE_KR[p]||p), _v, String(j.source||"").slice(0,60),
          sys, "[원본]\n"+String(j.source).slice(0,8000), (st)=>logStep(j, (REPURPOSE_KR[p]||p)+" · "+st),
          { memo: String(j.source||"").slice(0,600) });
        if(g.content) _v = g.content;
        j.osera = j.osera || {}; j.osera[p] = g.review || null;
      }catch(_){}
      j.variants[p]=_v;
      saveDB();
    }
    j.status="done"; j.doneAt=Date.now(); doneJob(j, "✅ 완료 — "+Object.keys(j.variants||{}).length+"개 플랫폼 변환"); trimRepurposeJobs(); saveDB();
    const done=Object.keys(j.variants).map(p=>REPURPOSE_KR[p]||p).join(", ");
    kakaoNotify("♻️ 멀티플랫폼 변환 완료 — "+done+"\n앱 학습 탭에서 플랫폼별 결과를 확인·복사하세요.", String(appUrl||"")).catch(()=>{});
  }catch(e){ failJob(j, e, "repurpose-job");
    kakaoNotify("⚠️ 멀티플랫폼 변환 실패 — "+j.error).catch(()=>{});
  }finally{ endJobMode(); }
}
app.post("/api/repurpose/start", (req,res)=>{
  try{
    const b=req.body||{};
    const source=String(b.source||b.content||"").trim();
    const platforms=(Array.isArray(b.platforms)?b.platforms:[]).filter(p=>REPURPOSE_FORMATS[p]);
    if(!source) return res.status(400).json({ error:"원본 콘텐츠를 입력하세요" });
    if(!platforms.length) return res.status(400).json({ error:"변환할 플랫폼을 1개 이상 선택하세요" });
    DB.repurposeJobs=DB.repurposeJobs||[];
    const job={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), source, platforms, status:"queued", at:Date.now() };
    DB.repurposeJobs.push(job); trimRepurposeJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued", platforms });
    setImmediate(()=>{ runRepurposeJob(job.id, String(b.appUrl||"")).catch(e=>logError("runRepurposeJob", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/repurpose/status", (req,res)=>{
  const j=(DB.repurposeJobs||[]).find(x=>String(x.id)===String(req.query.id||"")); if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, status:j.status, step:j.step||"", steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0, platforms:j.platforms||[], variants:(j.status==="done"?(j.variants||{}):null) });
});

// ===== 🚚 글 나르기: 티스토리에 먼저 올린 글 → SNS 글 + 민앤팜 홈페이지 칸 (v331) =====
// · 새 글은 블로그 RSS로 찾는다(돈 안 듦). 바로 쓸 수 있는 기본 글을 규칙으로 만들어 둔다.
// · "팀이 다듬기"를 눌렀을 때만 AI를 한 번 부른다(글 하나에 한 번, 네 채널을 한꺼번에).
// · 올리는 일은 사람이 한다. 여기서는 어디까지 갔는지만 기록한다.
const FLOW_KINDS = { 농가:"이웃 농가", 명소:"숨은 명소", 칼럼:"고흥 칼럼", 일상:"일상" };
const FLOW_CH = { instagram:"인스타그램", thread:"스레드", kakao:"카카오톡 채널", homepage:"홈페이지" };
const FLOW_VOICE = "말투: 작은 농가가 이웃에게 말하듯 친근하고 담백하게(~해요). 과장, 최상급, 광고투 금지. "
  + "원문에 없는 사람·장소·수치·날짜·효능은 절대 지어내지 마라. 원문에 없으면 비워 둔다. "
  + "소는 키우지만 팔지 않는다: 한우를 판다는 말 금지. 원문에 판매 이야기가 없으면 판다고 쓰지 마라.";
function flowBlogHost(){
  const b = (DB.state && DB.state.blog && DB.state.blog.tistory) || DB.flowBlog || "";
  const h = String(b).trim().replace(/^https?:\/\//,"").replace(/\/.*$/,"").toLowerCase();
  return h ? (h.indexOf(".")>=0 ? h : h+".tistory.com") : "";
}
// 아무 주소나 서버가 대신 열지 않는다: 티스토리나 설정한 블로그만
function flowUrl(u){
  let x; try{ x = new URL(String(u||"").trim()); }catch(e){ throw new Error("블로그 글 주소를 그대로 붙여 넣어 주세요 (https:// 로 시작)"); }
  const h = x.hostname.toLowerCase(), my = flowBlogHost();
  if(!/^https?:$/.test(x.protocol) || x.port || x.username || !(/^[a-z0-9-]+\.tistory\.com$/.test(h) || (my && h===my && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) && !/^\d+(\.\d+)*$/.test(h)))) throw new Error("티스토리 글 주소만 옮길 수 있어요");
  return "https://"+h+x.pathname.replace(/^\/m(?=\/)/,"");
}
function flowText(html){
  return String(html||"").replace(/<(script|style|figure|noscript)[\s\S]*?<\/\1>/gi," ").replace(/<\/(p|h\d|li|div|blockquote)>|<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g," ")
    .replace(/&nbsp;|&#160;/g," ").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#0?39;|&apos;/g,"'").replace(/&#(\d+);/g,(m,n)=>{ try{ return String.fromCodePoint(+n); }catch(e){ return ""; } }).replace(/&amp;/g,"&")
    .split("\n").map(s=>s.replace(/\s+/g," ").trim()).filter(Boolean).join("\n");
}
function flowKind(name){ const n=String(name||"").replace(/\s/g,""); return /농가/.test(n)?"농가":/명소|여행/.test(n)?"명소":/칼럼/.test(n)?"칼럼":/일상|브이로그/.test(n)?"일상":""; }
function flowSents(t){ return String(t||"").split(/\n|(?<=[.!?])\s+/).map(s=>s.trim()).filter(s=>s.length>7); }
function flowCut(s,n){ s=String(s||"").trim(); return s.length<=n ? s : s.slice(0,n-1).replace(/\s+\S*$/,"")+"…"; }
// 홈페이지 '고치는 곳'의 줄 모양. 줄바꿈, 대괄호, 세로줄이 섞이면 칸이 깨지므로 글에서 걷어낸다
function flowLine(s){ return String(s||"").replace(/[\r\n]+/g," ").replace(/[|｜]/g,"/").replace(/\s+/g," ").trim(); }
function flowHomepage(f, d){
  const name = flowLine(f.title).replace(/[\[\]:：<>&"]/g," ").replace(/\s+/g," ").trim().slice(0,40) || "이야기 "+f.id;
  const L = ["["+f.kind+": "+name+"]", "제목: "+flowLine(d.title||f.title)];
  if(d.place) L.push("동네: "+flowLine(d.place));
  L.push("한 줄: "+flowLine(d.line), "블로그: "+f.url, "# 사진: 카페24에 올린 사진 주소 (첫 사진이 표지)");
  (d.paras||[]).map(flowLine).filter(Boolean).slice(0,4).forEach(p=>L.push("글: "+p));
  if(d.goods && d.goods.length) L.push("나는 것: "+d.goods.map(flowLine).filter(Boolean).join(", "));
  return L.join("\n");
}
// AI 없이 만드는 기본 글: 원문 문장만 그대로 가져다 쓴다
function flowBasic(f){
  const s = flowSents(f.text), a = s.slice(0,3), line = flowCut(s[0]||f.title,60);
  const tag = ["고흥","민앤팜"].concat((f.tags||[]).slice(0,6)).map(t=>"#"+String(t).replace(/[^0-9A-Za-z가-힣_]/g,"")).filter((t,i,z)=>t.length>1&&z.indexOf(t)===i).join(" ");
  return {
    instagram: f.title+"\n\n"+a.join("\n")+"\n\n전체 이야기는 프로필 링크의 블로그에 있어요.\n\n"+tag,
    thread: flowCut(f.title+"\n\n"+a.slice(0,2).join(" "),440)+"\n\n"+f.url,
    kakao: flowCut(f.title,40)+"\n"+flowCut(s[0]||"",90)+"\n\n이야기 보기 "+f.url,
    homepage: flowHomepage(f, { line, paras:s.slice(0,3) })
  };
}
function flowCostKrw(f){ const r=claudeRates(); return Math.max(1, Math.ceil(((Math.min(7000,(f.text||"").length)*1.2+900)*r.inM + 2200*r.outM)/1e6*usdKrwRate())); }
function flowOut(f){ const o=Object.assign({}, f, { kindName:FLOW_KINDS[f.kind], costKrw:flowCostKrw(f), chars:(f.text||"").length }); delete o.text; return o; }
function flowAdd(d){
  DB.flows = DB.flows || [];
  const old = DB.flows.find(x=>x.url===d.url); if(old) return old;
  const f = { id:String(Date.now())+"_"+Math.floor(Math.random()*1000), url:d.url, title:flowCut(d.title||"제목 없음",80), kind:FLOW_KINDS[d.kind]?d.kind:(flowKind(d.category)||"일상"),
    tags:(d.tags||[]).slice(0,10), text:String(d.text||"").slice(0,12000), at:Date.now(), postedAt:d.postedAt||Date.now(), done:{}, skip:{}, on:d.on!==false, polished:false };
  f.parts = flowBasic(f); DB.flows.push(f);
  if(DB.flows.length>100) DB.flows = trimArchive(DB.flows, 100, "flows", null);
  saveDB(); return f;
}
function flowRss(xml){
  const un = s=>String(s||"").replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/,"$1").trim();
  return (String(xml||"").match(/<item[\s>][\s\S]*?<\/item>/gi)||[]).map(it=>{
    const g = t=>{ const m=it.match(new RegExp("<"+t+"[^>]*>([\\s\\S]*?)</"+t+">","i")); return m?un(m[1]):""; };
    const cats = (it.match(/<category[^>]*>[\s\S]*?<\/category>/gi)||[]).map(c=>flowText(un(c.replace(/^<category[^>]*>|<\/category>$/gi,""))));
    const raw = g("description"), body = /&lt;(p|div|br|h\d)/i.test(raw) && !/<(p|div|br|h\d)/i.test(raw) ? raw.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&amp;/g,"&") : raw;
    return { title:flowText(g("title")), url:flowText(g("link")||g("guid")), text:flowText(body), category:cats[0]||"", tags:cats.slice(1), postedAt:Date.parse(g("pubDate"))||0 };
  });
}
async function flowGet(url){
  const c=new AbortController(), t=setTimeout(()=>c.abort(),15000);
  try{ const r=await fetch(url,{ signal:c.signal, redirect:"error", headers:{ "User-Agent":"minanfarm-flow/1.0 (own blog)" }}); if(!r.ok) throw new Error("블로그가 응답하지 않아요 (HTTP "+r.status+")"); return (await r.text()).slice(0,2000000); }
  finally{ clearTimeout(t); }
}
let _flowScan = null;
function flowScan(force){
  if(_flowScan) return _flowScan;
  const h=flowBlogHost(); if(!h) return Promise.resolve({ added:0, note:"블로그 주소가 아직 없어요" });
  if(!force && Date.now()-(DB.flowScanAt||0) < 10*60*1000) return Promise.resolve({ added:0, note:"" });
  _flowScan = (async()=>{
    const first = !DB.flowScanAt; let added=0;
    try{
      const items = flowRss(await flowGet("https://"+h+"/rss")).filter(x=>x.url&&x.title).slice(0, first?5:30); // 처음에는 최근 글 다섯 개만
      for(const x of items.reverse()){ let u; try{ u=flowUrl(x.url); }catch(e){ continue; } if((DB.flows||[]).some(f=>f.url===u)||(DB.flowGone||[]).includes(u)) continue; flowAdd(Object.assign(x,{url:u, on:!first||x.postedAt>Date.now()-14*86400000})); added++; /* 처음 연결할 때 2주 넘은 글은 쉬게 둔다 */ }
      DB.flowScanAt=Date.now(); DB.flowScanErr=""; saveDB();
      return { added, note:"" };
    }catch(e){ DB.flowScanAt=Date.now(); DB.flowScanErr=String(e.message||e).slice(0,160); return { added, note:DB.flowScanErr }; }
  })().finally(()=>{ _flowScan=null; });
  return _flowScan;
}
app.get("/api/flow/list", async (req,res)=>{
  const s = await flowScan(req.query.scan==="1").catch(e=>({ note:String(e.message||e) }));
  res.json({ ok:true, blog:flowBlogHost(), scanAt:DB.flowScanAt||0, added:s.added||0, note:s.note||"", ai:capsNow().ai, store:useSupabase, version:SERVER_VERSION, kinds:FLOW_KINDS, channels:FLOW_CH, flows:(DB.flows||[]).slice().sort((a,b)=>b.postedAt-a.postedAt).slice(0,40).map(flowOut) });
});
app.get("/api/flow/log", (req,res)=> res.json({ ok:true, log:(DB.flowLog||[]).slice(-300).reverse() }));
function flowMark(f, ch, key, on){ // done(올렸음) / skip(안 올림) 표시와 기록을 함께 남긴다
  f[key]=f[key]||{}; DB.flowLog=DB.flowLog||[];
  if(on && !f[key][ch]){ f[key][ch]=Date.now(); DB.flowLog.push({ at:f[key][ch], id:f.id, title:f.title, url:f.url, channel:ch, act:key }); if(DB.flowLog.length>1000) DB.flowLog=trimArchive(DB.flowLog, 1000, "flowLog", null); }
  if(!on && f[key][ch]){ delete f[key][ch]; const i=DB.flowLog.map(x=>x.id===f.id&&x.channel===ch&&x.act===key).lastIndexOf(true); if(i>=0) DB.flowLog.splice(i,1); }
}
app.post("/api/flow/blog", (req,res)=>{
  const h=String((req.body||{}).blog||"").trim().replace(/^https?:\/\//,"").replace(/\/.*$/,"").toLowerCase(), v=h.indexOf(".")>=0?h:h+".tistory.com";
  if(!/^[a-z0-9-]+\.tistory\.com$/.test(v)) return res.status(400).json({ error:"티스토리 주소를 적어 주세요 (예: minanfarm.tistory.com)" });
  DB.flowBlog=v; if(DB.state&&DB.state.blog&&DB.state.blog.tistory) DB.state.blog.tistory=v; DB.flowScanAt=0; saveDB(); res.json({ ok:true, blog:v });
});
app.post("/api/flow/add", async (req,res)=>{
  try{
    const b=req.body||{}, url=flowUrl(b.url), old=(DB.flows||[]).find(x=>x.url===url); if(old) return res.json({ ok:true, flow:flowOut(old), already:true });
    let d={ url, kind:b.kind };
    if(b.text) d.text=flowText(b.text), d.title=b.title||String(d.text).split("\n")[0];
    else{
      const h=await flowGet(url), meta=p=>{ const m=h.match(new RegExp("<meta[^>]+(?:property|name)=[\"']"+p+"[\"'][^>]*content=[\"']([^\"']*)","i"))||h.match(new RegExp("<meta[^>]+content=[\"']([^\"']*)[\"'][^>]*(?:property|name)=[\"']"+p+"[\"']","i")); return m?flowText(m[1]):""; };
      const i=h.search(/class=["'][^"']*(?:tt_article_useless_p_margin|contents_style)/i);
      const e=i<0?-1:h.slice(i).search(/class=["'][^"']*(?:container_postbtn|another_category|tags)|id=["']tt-?reply/i);
      d.title=meta("og:title"); d.category=meta("article:section"); d.text=i<0?meta("og:description"):flowText("<div "+h.slice(i, e>0?i+e:i+80000).replace(/<[^>]*$/,""));
    }
    if(!d.title) throw new Error("글 제목을 찾지 못했어요. 공개로 올린 글인지 확인해 주세요");
    DB.flowGone=(DB.flowGone||[]).filter(u=>u!==url); res.json({ ok:true, flow:flowOut(flowAdd(d)) });
  }catch(e){ res.status(400).json({ error:String(e.name==="AbortError"?"블로그가 15초 안에 답하지 않았어요":e.message||e) }); }
});
const flowFind = id=>(DB.flows||[]).find(x=>x.id===String(id));
app.post("/api/flow/save", (req,res)=>{ /* 고친 글, 칸 바꾸기, 올렸다는 표시 */
  const b=req.body||{}, f=flowFind(b.id); if(!f) return res.status(404).json({ error:"글을 찾지 못했어요" });
  if(FLOW_KINDS[b.kind] && b.kind!==f.kind){ f.parts.homepage=f.parts.homepage.replace(/^\[[^:\]]+:/,"["+b.kind+":"); f.kind=b.kind; }
  if(FLOW_CH[b.channel]){ if(typeof b.text==="string") f.parts[b.channel]=b.text.slice(0,8000); if(typeof b.done==="boolean"){ if(b.done) flowMark(f,b.channel,"skip",false); flowMark(f,b.channel,"done",b.done); } if(typeof b.skip==="boolean"){ if(b.skip) flowMark(f,b.channel,"done",false); flowMark(f,b.channel,"skip",b.skip); } }
  if(typeof b.on==="boolean") f.on=b.on;
  saveDB(); res.json({ ok:true, flow:flowOut(f) });
});
app.post("/api/flow/delete", (req,res)=>{ const f=flowFind((req.body||{}).id); if(f){ DB.flows=DB.flows.filter(x=>x!==f); DB.flowGone=(DB.flowGone||[]).concat(f.url).slice(-200); saveDB(); } res.json({ ok:true }); });
async function flowPolish(id){
  const no=(m,c)=>Object.assign(new Error(m),{ code:c }); const f=flowFind(id); if(!f) throw no("글을 찾지 못했어요",404);
  if(f.busy && Date.now()-f.busy<180000) throw no("이미 다듬는 중이에요",409);
  if((f.text||"").length<40) throw no("원문이 너무 짧아 다듬을 것이 없어요. 기본 글을 그대로 쓰거나 직접 고쳐 주세요",400);
  f.busy=Date.now();
  try{
    const sys="너는 전남 고흥 작은 농가 '민앤팜'의 편집자다. 블로그 원문을 아래 네 곳에 맞게 옮긴다. "+FLOW_VOICE
      +"\n아래 표시를 그대로 쓰고, 표시 밖에는 아무것도 쓰지 마라.\n@@인스타\n(첫 줄은 눈길을 끄는 한 문장, 짧은 문장 4~7줄, 마지막에 '전체 이야기는 프로필 링크의 블로그에 있어요.', 해시태그 5~8개)\n@@스레드\n(300자 안, 주소는 쓰지 말 것)\n@@카카오\n(두 줄, 80자 안, 주소는 쓰지 말 것)\n@@제목\n(홈페이지 제목, 20자 안)\n@@동네\n(원문에 나온 고흥의 면·읍만. 없으면 비움)\n@@한줄\n(35자 안)\n@@글\n(요약 문단 2~3개, 문단마다 한 줄, 각 2문장. 전문을 옮기지 말고 블로그를 열어 보고 싶게)\n@@나는것\n(원문에 나온 농산물 이름만 쉼표로. 없으면 비움)";
    const out=stripFences(await anthropic(sys, "[칸] "+FLOW_KINDS[f.kind]+"\n[제목] "+f.title+"\n[원문]\n"+f.text.slice(0,7000), 2200));
    const g=k=>{ const m=("\n"+out+"\n@@").match(new RegExp("\\n@@\\s*"+k+"\\s*\\n([\\s\\S]*?)(?=\\n@@)")); return m?m[1].trim():""; };
    const ins=g("인스타"), th=g("스레드"), ka=g("카카오"), paras=g("글").split("\n").map(s=>s.trim()).filter(Boolean);
    if(!ins||!th||!ka||!paras.length) throw new Error("AI 답이 중간에 끊겼어요. 기본 글은 그대로 두었습니다");
    const goods=g("나는것").split(/[,，、]/).map(s=>s.trim()).filter(x=>x && f.text.includes(x) && !/한우|소고기/.test(x)), place=g("동네").split("\n")[0];
    const keep=Object.assign({}, f.parts);
    f.parts={ instagram:ins, thread:th+"\n\n"+f.url, kakao:ka+"\n\n이야기 보기 "+f.url, homepage:flowHomepage(f,{ title:g("제목").split("\n")[0], place:/[읍면동리]$/.test(place)&&f.text.includes(place.split(" ").pop())?place:"", line:g("한줄").split("\n")[0]||f.title, paras, goods }) };
    Object.keys(FLOW_CH).forEach(c=>{ if((f.done||{})[c]||(f.skip||{})[c]) f.parts[c]=keep[c]; }); // 이미 올린 글은 그대로 둔다
    // 원문에 없는 숫자가 들어왔으면 알려 준다(지어낸 수치 막기)
    const nums=s=>(String(s).replace(/https?:\S+|카페24/g,"").match(/\d[\d,.]*/g)||[]).map(x=>x.replace(/[,.]+$/,"").replace(/,/g,"")), src=new Set(nums(f.title+" "+f.text));
    f.warn=[...new Set(nums(Object.keys(f.parts).filter(c=>!(f.done||{})[c]&&!(f.skip||{})[c]).map(c=>f.parts[c]).join("\n")).filter(n=>!src.has(n)))].slice(0,6);
    f.polished=true;
  }catch(e){ logError("flow-polish", e); delete f.busy; saveDB(); throw no(String(e.message||e).slice(0,200),500); }
  delete f.busy; saveDB(); return f;
}
app.post("/api/flow/polish", async (req,res)=>{ try{ res.json({ ok:true, flow:flowOut(await flowPolish((req.body||{}).id)) }); }catch(e){ res.status(e.code||500).json({ error:String(e.message||e) }); } });

// ===== 🎬 AI 영상 기획 파이프라인: 리서치·콘셉트 → 마스터 시트(장면 프롬프트까지). 영상 생성 자체는 외부 툴(힉스필드 등)에 프롬프트 투입 =====
const VIDEO_HOOKS = "챌린지형, 언박싱형, 솔직 리뷰형, ASMR형, 비포&애프터형, 스토리텔링형";
const VIDEO_PLAT_KR = { shorts:"유튜브 쇼츠", reels:"인스타 릴스", tiktok:"틱톡" };
function trimVideoJobs(){ DB.videoJobs=DB.videoJobs||[]; if(DB.videoJobs.length>15) DB.videoJobs = trimArchive(DB.videoJobs, 15, "videoJobs", null); }
async function runVideoPlanJob(id, appUrl){
  const j=(DB.videoJobs||[]).find(x=>String(x.id)===String(id)); if(!j) return;
  j.status="running"; j.startedAt=Date.now(); saveDB(); beginJobMode();
  try{
    const platform = VIDEO_PLAT_KR[j.platform]?j.platform:"shorts";
    const platKr = VIDEO_PLAT_KR[platform];
    const days = Math.max(3, Math.min(30, +j.days||14));
    // 1) 리서치
    logStep(j, "🔎 실제 웹 조사 — 이 주제의 숏폼 후킹·트렌드 검색 중");
    let research={text:"",via:""};
    try{ research=await researchWeb(String(j.source||"").slice(0,120)+" 숏폼 마케팅 후킹 트렌드 2026", 1200); }catch(e){}
    // 2) 콘셉트·후킹
    logStep(j, "💡 숏폼 기획 디렉터 — 캠페인 콘셉트·후킹 유형·타깃 확정 중");
    const cSys="너는 민앤팜(전남 고흥 특산물) 숏폼 영상 기획 디렉터다."+brandBlock()+profileContext()+(knowledgeText("creation")?("\n\n[제작 품질 공식]\n"+knowledgeText("creation")):"")
      +"\n\n아래 제품/주제와 리서치를 바탕으로 "+platKr+" 영상 캠페인 콘셉트를 잡아라. 후킹 유형("+VIDEO_HOOKS+") 중 이 제품에 맞는 걸 골라 활용. 반드시 JSON만: {\"concept\":\"캠페인 한 줄 콘셉트\",\"target\":\"핵심 타깃 페르소나\",\"angles\":[\"후킹 앵글 4~6개(각 유형 라벨 포함)\"],\"tone\":\"영상 톤&무드\"}";
    const cRaw=await anthropic(cSys, "[제품/주제]\n"+String(j.source||"").slice(0,2000)+"\n\n[리서치]\n"+String(research.text||"(리서치 없음)").slice(0,4000), 1200);
    const concept=safeJson(cRaw, null)||{ concept:"", target:"", angles:[], tone:"" };
    j.concept=concept; saveDB();
    // 3) 마스터 시트(장면 프롬프트) — 15일씩 청크로 안정 생성
    j.days_plan=[];
    let start=1;
    while(start<=days){
      const end=Math.min(days, start+14);
      logStep(j, "📅 "+start+"~"+end+"일차 콘텐츠 캘린더 작성 중 ("+platKr+") — 날마다 제목·후킹·장면 프롬프트");
      const mSys="너는 숏폼 콘텐츠 캘린더 기획자다."+brandBlock()+(knowledgeText("monetization")?("\n\n[전환 품질 공식]\n"+knowledgeText("monetization")):"")
        +"\n\n아래 콘셉트로 "+platKr+"용 콘텐츠 캘린더의 "+start+"~"+end+"일차를 작성하라. 날짜마다 서로 다른 후킹·소재로 겹치지 않게. 브랜드 사실·수치는 왜곡 금지. "
        +"반드시 JSON 배열만(설명 금지): [{\"day\":숫자,\"hookType\":\"후킹유형\",\"title\":\"영상 제목/주제\",\"persona\":\"등장 페르소나\",\"lengthSec\":숫자,\"scenePrompt\":\"영상 생성 AI에 넣을 장면 프롬프트(카메라·구도·분위기·동작 포함, 영어+한국어 병기)\",\"caption\":\"업로드 캡션\",\"hashtags\":\"해시태그\"}]";
      const mRaw=await anthropic(mSys, "[콘셉트]\n"+JSON.stringify(concept).slice(0,1600), 3800);
      const arr=safeJson(mRaw, null);
      if(Array.isArray(arr)) j.days_plan=j.days_plan.concat(arr);
      saveDB();
      start=end+1;
    }
    // v246: 영상 기획도 완성본 — 오세라가 요구 이행을 검증한다
    try{
      const planTxt = "[콘셉트]\n"+JSON.stringify(j.concept||{})+"\n\n[콘텐츠 캘린더 "+(j.days_plan||[]).length+"일]\n"+JSON.stringify((j.days_plan||[]).slice(0,20));
      logStep(j, "👑 총괄 오세라 검증 중 — 요청한 플랫폼·기간·구성이 다 들어갔는지 대조");
      const g = await verifyFinal("영상 기획", planTxt, String(j.source||"").slice(0,60), "", "", (st)=>logStep(j, st),
        { memo: String(j.source||"").slice(0,600)+" · "+platKr+" · "+days+"일" });
      j.osera = g.review || null; j.oseraPassed = g.passed !== false;
    }catch(_){}
    j.status="done"; j.doneAt=Date.now(); doneJob(j, "✅ 완료 — "+platKr+" "+(j.days_plan||[]).length+"일 기획"+((j.osera&&j.osera.score!=null)?(" · 오세라 "+j.osera.score+"%"):"")); trimVideoJobs(); saveDB();
    kakaoNotify("🎬 AI 영상 기획 완료 — '"+String(j.source||"").slice(0,30)+"' ("+platKr+")\n콘셉트 + "+(j.days_plan||[]).length+"일치 콘텐츠 플랜(장면 프롬프트 포함)이 나왔어요.\n앱 학습 탭에서 확인·복사해 영상툴에 넣으세요.", String(appUrl||"")).catch(()=>{});
  }catch(e){ failJob(j, e, "repurpose-job");
    kakaoNotify("⚠️ AI 영상 기획 실패 — "+j.error).catch(()=>{}); }
  finally{ endJobMode(); }
}
app.post("/api/video/start", (req,res)=>{
  try{
    const b=req.body||{}; const source=String(b.source||"").trim();
    if(!source) return res.status(400).json({ error:"제품/주제(또는 URL)를 입력하세요" });
    DB.videoJobs=DB.videoJobs||[];
    const job={ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), source:source.slice(0,2000),
      platform:(["shorts","reels","tiktok"].indexOf(b.platform)>=0?b.platform:"shorts"),
      days:Math.max(3,Math.min(30,+b.days||14)), status:"queued", at:Date.now() };
    DB.videoJobs.push(job); trimVideoJobs(); saveDB();
    res.json({ ok:true, jobId:job.id });
    setImmediate(()=>{ runVideoPlanJob(job.id, String(b.appUrl||"")).catch(e=>logError("runVideoPlanJob", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/video/status", (req,res)=>{
  const j=(DB.videoJobs||[]).find(x=>String(x.id)===String(req.query.id||"")); if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, status:j.status, step:j.step||"", steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0,
    platform:j.platform, concept:(j.status==="done"?(j.concept||null):null), days_plan:(j.status==="done"?(j.days_plan||[]):null) });
});


// ===== 🚀 자율 개선 제안: 팀장이 웹을 조사해 '품질 개선안'을 제시 → 승인 시 품질 공식에 반영 → 승인/거절에서 학습 =====
function improveLogText(){
  const lg=(DB.improveLog||[]).slice(-8);
  if(!lg.length) return "";
  return lg.map(x=>"· ["+(x.decision==="approved"?"승인":"거절")+"] "+(AGENTS[x.dept]?AGENTS[x.dept].kr:x.dept)+": "+x.title).join("\n");
}
function logImproveDecision(pr, approved){
  DB.improveLog = DB.improveLog || [];
  DB.improveLog.push({ id:pr.id, at:Date.now(), dept:pr.dept, title:String(pr.title||"").slice(0,80), decision:approved?"approved":"rejected" });
  if(DB.improveLog.length>30) DB.improveLog = trimArchive(DB.improveLog, 30, "improveLog", null);
}
const IMPROVE_DEPTS = ["strategy","creation","publishing","analytics","monetization","advisory","scout","editing","graphic"];
async function researchImprovement(focusDept){
  DB.improveProposals = DB.improveProposals || [];
  if (DB.improveProposals.filter(p=>p.status==="pending").length >= 4) return { ok:false, note:"승인 대기 중인 개선안이 많아요(먼저 처리해 주세요)" };
  // 부서 선정: 지정 없으면 경험치 가장 낮은(가장 뒤처진) 부서
  let dept = (focusDept && AGENTS[focusDept] && focusDept!=="ops") ? focusDept : null;
  if(!dept){ const sorted=IMPROVE_DEPTS.slice().sort((a,b)=>((DB.exp&&DB.exp[a])||0)-((DB.exp&&DB.exp[b])||0)); dept=sorted[0]||"creation"; }
  const a=AGENTS[dept];
  beginJobMode();
  try{
    const query = "민앤팜 고흥 특산물 SNS를 위한 '"+a.kr+"' 관점 2026 최신 베스트 프랙티스·성공 사례·구체 기준(수치 포함). 역할: "+a.role;
    let research={ text:"", via:"" };
    try{ research = await researchWeb(query, 1400); }catch(e){ research={ text:"", via:"", err:String(e.message||e).slice(0,120) }; }
    const prior = knowledgeText(dept);
    const sys = "너는 민앤팜(전남 고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석 전문가다."+brandBlock()
      + " 방금 웹에서 최신 사례를 조사했다. 우리 부서의 '기존 품질 공식'을 한 단계 끌어올릴 '가장 임팩트 큰 개선안 1개'를 제안하라. 막연한 조언 금지, 결과물에 바로 적용할 구체 기준으로. "
      + (improveLogText() ? ("\n\n[내가 과거에 낸 개선안과 운영자 결정 — 승인된 유형은 발전시키고, 거절된 유형·이미 있는 것은 반복하지 마라]\n"+improveLogText()) : "")
      + "\n\n반드시 JSON만 출력(설명·마크다운 금지): {\"title\":\"개선안 한 줄 제목\",\"why\":\"왜 지금 이게 중요한가 1~2문장(근거)\",\"improvement\":\"품질 공식에 추가/교체할 구체 기준 3~6개(체크리스트 형태, 재사용 가능하게)\",\"expect\":\"이걸 반영하면 결과물이 어떻게 좋아지는가 1문장\"}";
    const ctx = "[기존 품질 공식]\n"+(prior||"(아직 없음)")+"\n\n[방금 조사한 최신 사례]\n"+(research.text||"(웹조사 실패 — 기존 전문성 기반으로 제안)");
    const raw = await anthropic(sys, ctx, 1200);
    const j = safeJson(raw, null);
    if(!j || !j.improvement) return { ok:false, note:"개선안 생성 실패(형식 오류)" };
    const pr = { id:String(Date.now())+"_"+Math.floor(Math.random()*1000), code:String(Math.floor(1000+Math.random()*9000)),
      dept, deptKr:a.kr, title:String(j.title||"품질 개선").slice(0,80), why:String(j.why||"").slice(0,300),
      improvement:String(j.improvement||"").slice(0,1200), expect:String(j.expect||"").slice(0,200),
      sourceVia: research.via||"", status:"pending", at:Date.now() };
    DB.improveProposals.push(pr);
    if(DB.improveProposals.length>20) DB.improveProposals = trimArchive(DB.improveProposals, 20, "improveProposals", null);
    saveDB();
    return { ok:true, proposal:pr };
  } finally { endJobMode(); }
}
async function applyImprovement(pr){
  const dept=pr.dept; const a=AGENTS[dept]; if(!a) return;
  const prior=knowledgeText(dept);
  const sys="너는 민앤팜 '"+a.no+" "+a.kr+"' 부서 수석 전문가다."+brandBlock()+" 아래 '승인된 개선안'을 기존 품질 공식에 통합·발전시켜라. 중복은 합치고 더 정교하게. 형식(이 형식만, 한국어):\n핵심 품질 공식: (5~8개 체크리스트)\n반드시 지킬 것: (3~5개)\n피해야 할 것: (2~4개)\n다음 학습 과제: (1~2개)";
  const out=await anthropic(sys, "[기존 품질 공식]\n"+(prior||"(없음)")+"\n\n[승인된 개선안]\n"+pr.title+"\n"+pr.improvement, 1600);
  commitKnowledge(dept, out, "자율 개선(승인): "+String(pr.title||"").slice(0,40));
  DB.deptMemory=DB.deptMemory||{}; DB.deptMemory[dept]=DB.deptMemory[dept]||[];
  DB.deptMemory[dept].push({ at:Date.now(), instruction:"[자율 개선 승인]", note:String(pr.title||"").slice(0,120) });
  DB.exp=DB.exp||{}; DB.exp[dept]=(DB.exp[dept]||0)+2;
  saveDB();
  try{ await absorbToLeader([dept], "자율 개선"); }catch(e){}
}
async function decideImprovement(id, approve, viaCode){
  const pr=(DB.improveProposals||[]).find(x=>String(x.id)===String(id) && x.status==="pending");
  if(!pr) return { ok:false, note:"제안을 찾을 수 없거나 이미 처리됨" };
  if(viaCode!=null && String(viaCode)!==String(pr.code)) return { ok:false, note:"코드 불일치" };
  if(approve){ try{ await applyImprovement(pr); }catch(e){ logError("applyImprovement", e); } pr.status="approved"; pr.decidedAt=Date.now(); logImproveDecision(pr, true); saveDB();
    kakaoNotify("✅ 자율 개선 반영됨 — "+pr.deptKr+": "+pr.title+"\n품질 공식에 통합됐어요. 이제 결과물에 반영됩니다.").catch(()=>{});
    return { ok:true, applied:true, proposal:pr };
  } else { pr.status="rejected"; pr.decidedAt=Date.now(); logImproveDecision(pr, false); saveDB();
    return { ok:true, applied:false, proposal:pr };
  }
}
app.post("/api/improve/propose", async (req,res)=>{
  try{ const b=req.body||{}; const r=await researchImprovement(b.dept||""); res.json(r); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/improve/list", (req,res)=>{
  const rows=(DB.improveProposals||[]).slice(-12).reverse().map(p=>({ id:p.id, dept:p.dept, deptKr:p.deptKr, title:p.title, why:p.why, improvement:p.improvement, expect:p.expect, sourceVia:p.sourceVia, status:p.status, at:p.at }));
  res.json({ ok:true, proposals:rows, learnedFrom:(DB.improveLog||[]).length });
});
app.post("/api/improve/decide", async (req,res)=>{
  try{ const b=req.body||{}; const r=await decideImprovement(b.id, b.approve===true, null); res.json(r); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/improve/approve", async (req,res)=>{ const r=await decideImprovement(req.query.id, true, req.query.code); res.send(r.ok?"✅ 개선안을 승인·반영했어요. 앱으로 돌아가셔도 됩니다.":("처리 실패: "+(r.note||""))); });
app.get("/api/improve/reject", async (req,res)=>{ const r=await decideImprovement(req.query.id, false, req.query.code); res.send(r.ok?"🚫 개선안을 거절했어요. 팀장이 이 결정을 학습합니다.":("처리 실패: "+(r.note||""))); });

// ===== 🌲 에버그린 재발행: 성과 좋았던(즐겨찾기) 콘텐츠를 새로 각색해 재활용 =====
//  성과 수치 API가 아직 없으므로 '직접 즐겨찾기 + 선택적 성과점수' 기준. (나중에 분석 API 붙이면 자동 성과 기준으로 승격)
function evergreenList(){
  const arr=(DB.evergreen||[]).slice();
  arr.sort((a,b)=> ((b.score||0)-(a.score||0)) || ((a.lastUsedAt||0)-(b.lastUsedAt||0)) );  // 성과 높은 것 → 오래 안 쓴 것 순환
  return arr;
}
app.get("/api/evergreen/list", (req,res)=>{
  const now=Date.now();
  res.json({ ok:true, items: evergreenList().slice(0,30).map(x=>({ id:x.id, text:x.text, note:x.note||"", score:x.score||0, at:x.at||0, lastUsedAt:x.lastUsedAt||0,
    daysIdle: x.lastUsedAt ? Math.round((now-x.lastUsedAt)/86400000) : Math.round((now-(x.at||now))/86400000) })) });
});
app.post("/api/evergreen/add", (req,res)=>{
  try{ const b=req.body||{}; const text=String(b.text||"").trim(); if(!text) return res.status(400).json({ error:"내용이 필요해요" });
    DB.evergreen=DB.evergreen||[];
    DB.evergreen.push({ id:String(Date.now())+"_"+Math.floor(Math.random()*1000), text:text.slice(0,4000), note:String(b.note||"").slice(0,140), score:Math.max(0,Math.min(100,+b.score||0)), at:Date.now(), lastUsedAt:0 });
    if(DB.evergreen.length>60) DB.evergreen = trimArchive(DB.evergreen, 60, "evergreen", null);
    saveDB(); res.json({ ok:true, count:DB.evergreen.length });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/evergreen/remove", (req,res)=>{ try{ const id=String((req.body||{}).id||""); DB.evergreen=(DB.evergreen||[]).filter(x=>String(x.id)!==id); saveDB(); res.json({ ok:true }); }catch(e){ res.status(500).json({ error:String(e.message||e) }); } });
app.post("/api/evergreen/refresh", async (req,res)=>{
  try{
    const b=req.body||{}; const it=(DB.evergreen||[]).find(x=>String(x.id)===String(b.id));
    if(!it) return res.status(404).json({ error:"항목을 찾을 수 없어요" });
    const sys="너는 민앤팜(고흥 특산물) 콘텐츠 리프레셔다."+brandBlock()+profileContext()+(knowledgeText("creation")?("\n\n[제작 품질 공식]\n"+knowledgeText("creation")):"")
      +"\n\n아래는 예전에 성과가 좋았던 콘텐츠다. 핵심 메시지·강점은 유지하되 표현·훅·예시·시의성을 새롭게 바꿔 '재게시용 새 버전'을 만들어라(예전 것 그대로 복붙 금지). 결과물만 출력.";
    const out=stripFences(await anthropic(sys, "[원본(성과 좋았던 콘텐츠)]\n"+String(it.text).slice(0,6000)+(it.note?("\n\n[메모] "+it.note):""), 1500));
    it.lastUsedAt=Date.now(); saveDB();
    res.json({ ok:true, refreshed:out });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 성과 지표 수집 (플랫폼별 — 실제 API 연결 자리)
app.get("/api/metrics", async (req,res)=>{
  const pubs = (DB.jobs||[]).filter(j=>j.type==="publish");
  const byDay = {};
  pubs.forEach(j=>{ const d=new Date(j.at).toISOString().slice(0,10); byDay[d]=(byDay[d]||0)+(j.count||0); });
  res.json({ totalPublishes: pubs.reduce((a,j)=>a+(j.count||0),0), byDay, analytics: DB.analytics||{}, insight: (DB.analyticsInsight||{}) });
});

// ===== 유튜브 성과 추적: 발행한 영상의 조회·좋아요·댓글 수집 =====
// 최근 발행 기록에서 유튜브 영상 ID를 모아 videos.list(statistics)로 조회. 본인 소유 영상은 업로드 토큰으로 조회 가능.
function collectPublishedYouTubeIds(sinceDays){
  const since = Date.now() - (sinceDays||30)*86400000;
  const ids = {};   // videoId -> {title, at}
  (DB.jobs||[]).filter(j=>j.type==="publish" && j.at>=since && Array.isArray(j.published)).forEach(j=>{
    j.published.forEach(p=>{
      let vid = p.id || "";
      if (!vid && /youtu\.?be/.test(p.url||"")) { const m=(p.url||"").match(/(?:youtu\.be\/|v=)([\w-]{6,})/); if(m) vid=m[1]; }
      // 유튜브만: url에 youtu가 있거나 platform이 유튜브
      if (vid && (/youtu/.test(p.url||"") || p.platform==="유튜브")) ids[vid] = { title:p.title||"", at:p.at||j.at };
    });
  });
  return ids;
}
async function fetchYouTubeStats(videoIds){
  if (!videoIds.length) return {};
  const token = await getGoogleToken();
  const out = {};
  // 한 번에 50개까지
  for (let i=0;i<videoIds.length;i+=50){
    const batch = videoIds.slice(i,i+50);
    const url = "https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet&id="+batch.join(",");
    const r = await fetch(url, { headers:{ "Authorization":"Bearer "+token } });
    if (!r.ok) throw new Error("유튜브 통계 조회 실패("+r.status+"): "+(await r.text().catch(()=>"")).slice(0,140));
    const d = await r.json();
    (d.items||[]).forEach(v=>{
      const s=v.statistics||{};
      out[v.id] = {
        title: (v.snippet&&v.snippet.title)||"",
        views: +(s.viewCount||0), likes: +(s.likeCount||0), comments: +(s.commentCount||0),
        publishedAt: (v.snippet&&v.snippet.publishedAt)||""
      };
    });
  }
  return out;
}
// 인스타/페북 발행 기록에서 게시물 ID 수집
function collectPublishedMetaIds(platform, sinceDays){
  const since = Date.now() - (sinceDays||30)*86400000;
  const ids = {};   // postId -> {title, at}
  (DB.jobs||[]).filter(j=>j.type==="publish" && j.at>=since && Array.isArray(j.published)).forEach(j=>{
    j.published.forEach(p=>{
      if (p.platform===platform && p.id) ids[p.id] = { title:p.title||"", at:p.at||j.at };
    });
  });
  return ids;
}
// 인스타 미디어 성과: like_count·comments_count(+가능하면 reach)
async function fetchInstagramStats(mediaIds){
  const token = process.env.IG_ACCESS_TOKEN;
  if (!token || !mediaIds.length) return {};
  const GV = "https://graph.facebook.com/v21.0/";
  const out = {};
  for (const id of mediaIds){
    try {
      const r = await fetch(GV+id+"?fields=like_count,comments_count,caption,media_type,permalink,timestamp&access_token="+encodeURIComponent(token));
      if (!r.ok) continue;
      const d = await r.json();
      let reach = 0;
      try { // reach는 insights에서만 (실패해도 무시)
        const ri = await fetch(GV+id+"/insights?metric=reach&access_token="+encodeURIComponent(token));
        if (ri.ok){ const ridata = await ri.json(); const m=(ridata.data||[]).find(x=>x.name==="reach"); if(m&&m.values&&m.values[0]) reach=+m.values[0].value||0; }
      } catch(e){}
      out[id] = {
        title: (d.caption||"").slice(0,60), likes:+(d.like_count||0), comments:+(d.comments_count||0),
        views: reach, permalink: d.permalink||"", publishedAt: d.timestamp||""
      };
    } catch(e){ /* 개별 실패 무시 */ }
  }
  return out;
}
// 페북 페이지 게시물 성과: 좋아요·댓글·공유
async function fetchFacebookStats(postIds){
  const token = process.env.FB_PAGE_TOKEN;
  if (!token || !postIds.length) return {};
  const GV = "https://graph.facebook.com/v21.0/";
  const out = {};
  for (const id of postIds){
    try {
      const r = await fetch(GV+id+"?fields=message,created_time,likes.summary(true),comments.summary(true),shares&access_token="+encodeURIComponent(token));
      if (!r.ok) continue;
      const d = await r.json();
      out[id] = {
        title: (d.message||"").slice(0,60),
        likes: +((d.likes&&d.likes.summary&&d.likes.summary.total_count)||0),
        comments: +((d.comments&&d.comments.summary&&d.comments.summary.total_count)||0),
        views: +((d.shares&&d.shares.count)||0), // 공유 수를 views 칸에 표시
        publishedAt: d.created_time||""
      };
    } catch(e){ /* 개별 실패 무시 */ }
  }
  return out;
}
// 성과 수집 + 분석부(04) 인사이트 생성 → 기획부(01)로 피드백 + 각 부서 학습
async function runAnalyticsCollect(force){
  const idMap = collectPublishedYouTubeIds(45);
  const vids = Object.keys(idMap);
  // 유튜브 성과
  let ytRows = [];
  if (vids.length){
    try {
      const stats = await fetchYouTubeStats(vids);
      ytRows = Object.keys(stats).map(id=>({ id, ...stats[id] })).sort((a,b)=> b.views - a.views);
    } catch(e){ /* 유튜브 실패해도 다른 채널 진행 */ }
  }
  // 인스타 성과
  let igRows = [];
  const igIds = Object.keys(collectPublishedMetaIds("인스타그램", 45));
  if (igIds.length){
    try { const s = await fetchInstagramStats(igIds); igRows = Object.keys(s).map(id=>({ id, ...s[id] })).sort((a,b)=>(b.likes+b.comments)-(a.likes+a.comments)); } catch(e){}
  }
  // 페북 성과
  let fbRows = [];
  const fbIds = Object.keys(collectPublishedMetaIds("페이스북", 45));
  if (fbIds.length){
    try { const s = await fetchFacebookStats(fbIds); fbRows = Object.keys(s).map(id=>({ id, ...s[id] })).sort((a,b)=>(b.likes+b.comments)-(a.likes+a.comments)); } catch(e){}
  }
  if (!ytRows.length && !igRows.length && !fbRows.length){
    return { ok:true, note:"추적할 발행 기록이 없어요(유튜브·인스타·페북에 발행 후 실행하세요).", count:0 };
  }
  const totalize = rows => rows.reduce((a,v)=>({ views:a.views+(v.views||0), likes:a.likes+(v.likes||0), comments:a.comments+(v.comments||0) }), {views:0,likes:0,comments:0});
  DB.analytics = DB.analytics || {};
  const now = Date.now();
  if (ytRows.length) DB.analytics.youtube   = { collectedAt: now, videos: ytRows, totals: totalize(ytRows) };
  if (igRows.length) DB.analytics.instagram = { collectedAt: now, videos: igRows, totals: totalize(igRows) };
  if (fbRows.length) DB.analytics.facebook  = { collectedAt: now, videos: fbRows, totals: totalize(fbRows) };
  saveDB();
  // 강민서(04) 분석 코멘트 — 채널 통합, 다음 기획에 반영할 시사점
  try {
    const secTop = (label, rows, viewLabel) => rows.length
      ? ("["+label+" 상위]\n"+rows.slice(0,4).map(v=>"· "+(v.title||v.id)+" — "+viewLabel+" "+(v.views||0)+" · 좋아요 "+(v.likes||0)+" · 댓글 "+(v.comments||0)).join("\n"))
      : "";
    const ctx = [ secTop("유튜브", ytRows, "조회"), secTop("인스타그램", igRows, "도달"), secTop("페이스북", fbRows, "공유") ].filter(Boolean).join("\n\n");
    const a = AGENTS["analytics"];
    const sys = "너는 SNS 자동화 회사의 '"+a.no+" "+a.kr+"' 담당 "+(MEMBERS["analytics"]||"강민서")+"다. 아래 채널별 성과 데이터를 종합해, 다음 콘텐츠 기획에 바로 반영할 시사점을 뽑아라. 형식(이 형식만):\n요약: (한 줄, 전체 성과 진단)\n채널별 진단: (유튜브·인스타·페북 중 데이터 있는 채널만 한 줄씩, 어디가 잘되는지)\n잘된 것: (반응 높은 콘텐츠의 공통점 1~2개)\n다음 기획 제안: (기획부가 다음에 만들면 좋을 주제·형식·채널 2~3개, 데이터 근거와 함께)\n군더더기 없이, 숫자 근거로, 한국어로만.";
    const insight = await genText(sys, ctx, 800, workEngine());
    DB.analyticsInsight = { at: now, by: MEMBERS["analytics"]||"강민서", text: insight };
    DB.state = DB.state || {};
    DB.state.deptDirective = DB.state.deptDirective || {};
    DB.state.deptDirective["strategy"] = "[데이터 피드백] "+String(insight).replace(/\n/g," ").slice(0,240);
    DB.deptMemory = DB.deptMemory || {}; DB.deptMemory["analytics"] = DB.deptMemory["analytics"]||[];
    DB.deptMemory["analytics"].push({ at:now, instruction:"[채널 성과 분석]", note:String(insight).slice(0,300) });
    DB.exp = DB.exp || {}; DB.exp["analytics"] = (DB.exp["analytics"]||0)+1;
    saveDB();
  } catch(e){ /* 인사이트 실패해도 데이터는 저장됨 */ }
  // 최적 발행시간 분석(요일×시간대) — 성과 데이터를 예약발행에 활용
  try { computeBestTimes(); } catch(e){}
  // 성과를 각 부서의 '학습 신호'로 주입 — 실제 숫자로 부서 전문성이 성장하게(핵심)
  try { await injectPerformanceLearning(now); } catch(e){}
  return { ok:true, count: ytRows.length+igRows.length+fbRows.length, analytics: DB.analytics, insight: DB.analyticsInsight, bestTimes: DB.bestTimes||{} };
}
// 요일×시간대별 평균 반응으로 최적 발행 시간대 산출
function computeBestTimes(){
  const buckets = {};   // "dow-hour" -> {score, n}
  const add = (iso, engagement) => {
    if(!iso) return;
    const d = new Date(iso); if(isNaN(d)) return;
    // KST 기준 요일·시간
    const k = new Date(d.getTime()+9*3600000);
    const key = k.getUTCDay()+"-"+k.getUTCHours();
    buckets[key] = buckets[key] || { score:0, n:0 };
    buckets[key].score += engagement; buckets[key].n += 1;
  };
  const an = DB.analytics || {};
  ["youtube","instagram","facebook"].forEach(ch=>{
    ((an[ch]&&an[ch].videos)||[]).forEach(v=>{
      const eng = (+v.views||0)*0.2 + (+v.likes||0) + (+v.comments||0)*2; // 댓글>좋아요>조회 가중
      add(v.publishedAt, eng);
    });
  });
  const rows = Object.keys(buckets).map(key=>{
    const [dow,hour]=key.split("-").map(Number);
    return { dow, hour, avg: buckets[key].score/Math.max(1,buckets[key].n), n:buckets[key].n };
  }).filter(x=>x.n>=1).sort((a,b)=>b.avg-a.avg);
  const dowKr=["일","월","화","수","목","금","토"];
  DB.bestTimes = { at: Date.now(),
    top: rows.slice(0,5).map(r=>({ label: dowKr[r.dow]+"요일 "+String(r.hour).padStart(2,"0")+"시", dow:r.dow, hour:r.hour, avg:Math.round(r.avg), n:r.n })),
    basis: rows.length };
  saveDB();
  return DB.bestTimes;
}
// 성과 데이터를 부서별 학습 신호로 변환해 주입 → distillKnowledge가 실제 숫자로 전문성 강화
async function injectPerformanceLearning(now){
  const an = DB.analytics || {};
  const all = [].concat((an.youtube&&an.youtube.videos)||[], (an.instagram&&an.instagram.videos)||[], (an.facebook&&an.facebook.videos)||[]);
  if (!all.length) return;
  // 상·하위 콘텐츠 대비로 '무엇이 통했나'를 뽑아 각 부서에 다른 관점으로 기록
  const scored = all.map(v=>({ v, eng:(+v.views||0)*0.2+(+v.likes||0)+(+v.comments||0)*2 })).sort((a,b)=>b.eng-a.eng);
  const top = scored.slice(0,3).map(x=>x.v.title||x.v.id).filter(Boolean);
  const low = scored.slice(-3).map(x=>x.v.title||x.v.id).filter(Boolean);
  const bt = (DB.bestTimes&&DB.bestTimes.top&&DB.bestTimes.top[0]) ? DB.bestTimes.top[0].label : "";
  DB.deptMemory = DB.deptMemory || {}; DB.exp = DB.exp || {};
  // 부서별 맞춤 학습 신호(성과 피드백은 distillKnowledge가 강한 신호로 학습함)
  const feed = {
    strategy:   "[성과 피드백] 반응 높았던 주제: "+(top.join(", ")||"-")+" / 저조: "+(low.join(", ")||"-")+(bt?(" / 최적 발행시간: "+bt):"")+". 다음 기획은 반응 높은 쪽 특성을 강화하고 저조한 패턴은 피하라.",
    creation:   "[성과 피드백] 잘 통한 콘텐츠: "+(top.join(", ")||"-")+". 이 콘텐츠들의 제목·후킹·구성 방식을 다음 제작에 재사용하라. 저조: "+(low.join(", ")||"-"),
    publishing: "[성과 피드백] 반응 좋은 시간대: "+(bt||"데이터 축적 중")+". 예약발행을 이 시간대로 맞추면 도달이 올라간다.",
    scout:      "[성과 피드백] 실제로 통한 소재: "+(top.join(", ")||"-")+". 이런 결의 트렌드·소재를 우선 발굴하라."
  };
  Object.keys(feed).forEach(d=>{
    if(!AGENTS[d]) return;
    DB.deptMemory[d] = DB.deptMemory[d] || [];
    DB.deptMemory[d].push({ at:now||Date.now(), instruction:"[성과 피드백]", note:feed[d] });
    // 성과 학습이 쌓이면 즉시 전문성 갱신(부서가 실제 숫자로 똑똑해짐)
    distillKnowledge(d).catch(()=>{});
  });
  saveDB();
}
app.post("/api/analytics/collect", async (req,res)=>{
  try { res.json(await runAnalyticsCollect(true)); }
  catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/analytics", (req,res)=> res.json({ analytics: DB.analytics||{}, insight: DB.analyticsInsight||{} }));

// ===== 블로그 내부링크 아카이브 =====
app.get("/api/blog-archive", (req,res)=> res.json((DB.blogArchive||[]).slice(-100).reverse()));
app.post("/api/blog-archive", (req,res)=>{
  try { const b=req.body||{}; if(!b.title) return res.status(400).json({ error:"제목 필요" });
    res.json({ ok:true, item: archiveBlogPost({ title:b.title, url:b.url||"", topic:b.topic||b.title, tags:b.tags||[] }) });
  } catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.post("/api/blog-archive/delete", (req,res)=>{
  const t=String((req.body&&req.body.title)||""), u=String((req.body&&req.body.url)||"");
  const before=(DB.blogArchive||[]).length;
  DB.blogArchive=(DB.blogArchive||[]).filter(x=> !((u&&x.url===u)||(t&&x.title===t)) );
  saveDB(); res.json({ ok:true, removed: before-(DB.blogArchive||[]).length });
});

// ===== OAuth 토큰 발급 도우미 =====
// 유튜브: /api/connect/youtube 접속 → 구글 동의 → refresh_token 발급 → 환경변수에 저장
app.get("/api/connect/youtube", (req,res)=>{
  if(!process.env.GOOGLE_CLIENT_ID) return res.send("GOOGLE_CLIENT_ID 환경변수를 먼저 설정하세요.");
  const redirect = (process.env.PUBLIC_BASE || (req.protocol+"://"+req.get("host"))) + "/api/connect/youtube/callback";
  const u = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type:"code",
    scope:"https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/drive.file", access_type:"offline", prompt:"consent"
  });
  res.redirect(u);
});
app.get("/api/connect/youtube/callback", async (req,res)=>{
  try{
    const redirect = (process.env.PUBLIC_BASE || (req.protocol+"://"+req.get("host"))) + "/api/connect/youtube/callback";
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method:"POST", headers:{ "Content-Type":"application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code:req.query.code, client_id:process.env.GOOGLE_CLIENT_ID, client_secret:process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri:redirect, grant_type:"authorization_code"
      })
    });
    const d = await r.json();
    res.send("<pre>아래 refresh_token 값을 YT_REFRESH_TOKEN 환경변수에 저장하세요.\n(이 토큰 하나로 유튜브 업로드 + 구글 드라이브 저장이 모두 됩니다.)\n\nrefresh_token: "+(d.refresh_token||"(없음 — prompt=consent로 다시 시도)")+"</pre>");
  }catch(e){ res.send("오류: "+(e.message||e)); }
});

// ===== 백그라운드 워커 (근무시간 기반 자율 작업) =====
function isWorking(){
  const s = DB.state?.schedule;
  if (!s) return true; // 스케줄 없으면 상시
  const now = new Date(), mins = now.getHours()*60 + now.getMinutes();
  if (s.mode === "hours") {
    const st = toMin(s.start), en = toMin(s.end);
    const on = st<en ? (mins>=st && mins<en) : (mins>=st || mins<en);
    if (!on) return false;
  }
  const cycle = (s.workMin||1) + (s.restMin||0);
  if (cycle<=0) return true;
  const base = s.mode==="hours" ? toMin(s.start) : 0;
  const into = (((mins-base)%cycle)+cycle)%cycle;
  return into < s.workMin;
}
function toMin(hhmm){ const p=(hhmm||"0:0").split(":"); return (+p[0])*60+(+p[1]); }

// ===================== 🔄 선순환 파이프라인 =====================
// 내가 준 URL로 학습 → 결과물 생성(SNS/상품페이지) → 개선자료 수집 → 재생성 → 배운 것 부서에 누적.
// 돌릴수록 부서 지식이 쌓여 다음 사이클이 더 좋아진다. (허공 자동학습과 무관 — 내가 지정한 것만 실행)
function trimCycleJobs(){
  DB.cycleJobs = DB.cycleJobs || [];
  if (DB.cycleJobs.length > 30) DB.cycleJobs = trimArchive(DB.cycleJobs, 30, "cycleJobs", null);
  const n = DB.cycleJobs.length, keep = 8;   // 최근 8개만 상세(HTML 등) 유지, 이전 것은 용량 절약
  DB.cycleJobs.forEach((j,i)=>{ if(i < n-keep && j.results){
    if(j.results.page){ j.results.pageDropped=true; delete j.results.page; }
    if(j.results.home){ j.results.homeDropped=true; delete j.results.home; }
    if(j.results.report){ j.results.reportDropped=true; delete j.results.report; }
  } });
}
// 이번 결과에서 잘 된 요소를 짧은 노하우로 뽑아 부서 지식에 누적
async function accumulateFromResult(dept, topic, resultText, research){
  try{
    const a = AGENTS[dept]; if(!a) return;
    const sys = "너는 민앤팜(고흥 특산물)의 '"+a.kr+"' 부서 수석이다. 방금 '"+topic+"' 결과물을 만들었다. "
      + "이번에 실제로 효과적이었던 구체적 요소·패턴을, 다음에 그대로 재사용할 '짧은 품질 노하우'로만 3~5줄 뽑아라. "
      + "일반론·교과서 문구 말고, 이번 결과에서 잘 작동한 실전 기법만. 한국어 불릿만 출력.";
    const user = "[이번 결과물 발췌]\n"+String(resultText||"").slice(0,2500)+(research?("\n\n[활용한 조사자료]\n"+String(research).slice(0,800)):"");
    const nugget = await anthropic(sys, user, 500);
    if(nugget && nugget.trim().length>10){
      commitKnowledge(dept, nugget.trim(), "선순환 결과 누적("+String(topic).slice(0,20)+")");
      DB.exp = DB.exp || {}; DB.exp[dept] = (DB.exp[dept]||0) + 2;
      recordLearnLog({ dept, deptKr:a.kr, kind:"cycle", ok:true, note:"선순환 결과 누적 → 품질 노하우 갱신: "+String(topic).slice(0,40) });
      try{ await absorbToLeader([dept], "선순환"); }catch(_){}
    }
  }catch(e){ logError("accumulate:"+dept, e); }
}
// 한 사이클 실행(백그라운드)
// 결과물 종류별 사양 (텍스트형: SNS/블로그/유튜브 — 모두 제작부 creation)
var CYCLE_FORMATS = {
  sns:     { dept:"creation", label:"SNS 게시물", instruct:"바로 게시 가능한 완성형 SNS 게시물(플랫폼에 맞는 카피 + 해시태그 8~15개). 첫 줄에서 스크롤을 멈추게 하는 후킹.", rq:"SNS 후킹·차별화·최신 트렌드" },
  blog:    { dept:"creation", label:"블로그 글",  instruct:"검색 상위노출을 노린 완성형 블로그 글: ① 클릭되는 제목(H1, 핵심 키워드 포함) ② 첫 문단 3줄 안에 후킹 ③ ##/### 소제목으로 스캔 가능한 구조 ④ 경험·전문성·신뢰(E-E-A-T) ⑤ 자연스러운 CTA ⑥ 끝에 메타설명·추천 태그. 마크다운으로 완성.", rq:"블로그 상위노출·제목·구조·가독성 최신 요령" },
  cafe:    { dept:"advisory", label:"카페글", instruct:"네이버 카페·다음 카페에 그대로 붙여넣을 수 있는 완성형 커뮤니티 글: ① 카페 게시판에서 눌리는 제목 3안 ② 홍보 티가 나지 않는 경험담·후기·정보공유 톤(1인칭, 솔직하게, 광고 문구 금지) ③ 사진 들어갈 자리를 [사진1: 어떤 사진인지] 형태로 표시 ④ 회원들이 댓글 달고 싶어지는 질문으로 마무리 ⑤ 마지막에 '네이버 카페 팁'과 '다음 카페 팁'을 각각 1~2줄(말머리·등업·홍보글 규정 주의). 카페는 대놓고 홍보하면 삭제·강퇴 대상이니 반드시 정보·경험 중심으로.", rq:"네이버 카페 다음 카페 홍보 글 잘 쓰는 법, 카페 후기글·정보글 구조와 규정" },
  youtube: { dept:"creation", label:"유튜브 기획", instruct:"유튜브 완성형 기획안: ① 후킹 제목 3안 ② 타깃·핵심 메시지 ③ 영상 구성(도입 훅→전개→마무리 CTA, 타임라인) ④ 나레이션/자막 대본 ⑤ 썸네일 문구 2안 ⑥ 설명란·태그. 바로 촬영·편집 가능하게 구체적으로.", rq:"유튜브 조회수 잘 나오는 후킹·구성·썸네일 최신" }
};
// 텍스트형 결과물 한 종류 생성(학습→생성→보강→재생성→누적)
async function cycleGenText(job, fmt, setStep){
  const spec = CYCLE_FORMATS[fmt]; const d = spec.dept; const a = AGENTS[d];
  const url = String(job.url||"").trim(), topic = String(job.topic||"").trim(), info = String(job.info||"").slice(0,2000);
  const memo = String(job.memo||"").trim();
  if(url){ setStep(spec.label+" · 참고 URL 학습 중"); try{ await learnFromWebUrls(d, [url]); }catch(e){ job._warn=(job._warn||"")+spec.label+" 학습 일부 실패; "; } }
  setStep(spec.label+" · 생성 중");
  let sys = "너는 민앤팜(전남 고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(d);
  const kb = knowledgeText(d); if(kb) sys += "\n\n[이 부서가 축적한 전문성(품질 공식·클라이언트 취향)]\n"+kb;
  sys += brandBlock() + profileContext(spec.label+" "+topic+" "+String(job.memo||"").slice(0,120));
  if(memo) sys += "\n\n[클라이언트의 이번 지시·요구 — 반드시 반영]\n"+memo;
  sys += " 아래 주제로 "+spec.instruct+" 되묻지 말고 완성본만, 한국어로.";
  const userMsg = "주제: "+topic+(url?("\n참고 URL(학습 반영됨): "+url):"")+(info?("\n추가 정보: "+info):"")+(memo?("\n지시: "+memo):"");
  let out = "";
  // v244: 초안은 조사 반영해 다시 쓴다 → 검증·바이럴 게이트 낭비. 최종본에만 건다.
  let _gated = false;
  try{ const g = await createReviewedContent(sys, userMsg, topic, workEngine(), { gate:false }); out = g.content||""; }
  catch(e){ out = await genText(sys, userMsg, 1800, workEngine()); }
  setStep(spec.label+" · 개선 자료 수집 중");
  let research = "";
  try{ const r = await researchWeb(topic+" "+spec.rq, 1100); research = String(r.text||"").trim(); }catch(_){}
  if(research && out){
    setStep(spec.label+" · 자료 반영해 재생성 중");
    try{
      const rev = await createReviewedContent(
        sys+"\n\n[추가 조사자료 — 이 좋은 요소를 반영해 더 좋게]\n"+research,
        userMsg+"\n\n(아래 초안을 위 조사자료로 더 완성도 높게 개선한 최종본만 출력)\n\n[초안]\n"+out,
        topic, workEngine(), { gate:true });      // ★ 최종본 — 여기서 검증
      if(rev.content && rev.content.length>50){ out = rev.content; _gated = true;
        if(rev.viral){ job._viral = job._viral||{}; job._viral[fmt] = rev.viral; }
        if(rev.osera){ job._osera = job._osera||{}; job._osera[fmt] = rev.osera; } }
    }catch(_){}
  }
  // ★ v244 안전망: 조사 실패 등으로 재생성이 돌지 않으면 초안이 곧 최종본이 된다.
  //   그럴 땐 여기서 반드시 오세라 검증을 건다 — '검증 안 받은 결과물'이 나가면 안 된다.
  if(!_gated && out){
    try{
      setStep(spec.label+" · 👑 총괄 오세라 검증 중");
      const g2 = await oseraGate(spec.label, out, topic, async function(fix, issues){
        return await genText(sys + "\n\n[👑 오세라 지적 — 반드시 반영]\n" + (issues&&issues.length?("· "+issues.join("\n· ")+"\n"):"") + fix,
          userMsg + "\n\n(위 지적을 전부 반영한 완성본만 출력)", 1800, workEngine());
      }, setStep, { memo: String(job.memo||"").slice(0,1200) });
      if(g2.content) out = g2.content;
      if(g2.review){ job._osera = job._osera||{}; job._osera[fmt] = g2.review; }
    }catch(_){}
  }

  setStep(spec.label+" · 배운 것 누적 중");
  await accumulateFromResult(d, topic, out, research);
  return out;
}
async function runCycleJob(id, appUrl){
  const job = (DB.cycleJobs||[]).find(j=>j.id===id);
  if(!job) return;
  const setStep = (s)=>{ logStep(job, s); };
  job.status = "running"; job.startedAt = Date.now(); setStep("시작");
  beginJobMode();
  try{
    const topic = String(job.topic||"").trim();
    const info = String(job.info||"").slice(0,2000);
    const memo = String(job.memo||"").trim();
    const results = {};
    const o = job.outputs || {};

    // 📚 v237: 자료수집 뒤 · 생성 전 — 이 프로젝트의 경험을 전부 훑고 시작한다
    if(expSweepOn()){
      try{
        const wants = Object.keys(o).filter(k=>o[k]).join(" ");
        const brief = await experienceBriefing(curProjectId(), topic+" "+wants+" "+String(memo||"").slice(0,120), info, setStep);
        if(brief){ job.expBrief = brief; job.memo = String(job.memo||"") + brief; memo = job.memo; saveDB(); }
      }catch(e){ job._warn=(job._warn||"")+"경험 훑기 실패(계속 진행); "; }
    }

    if(o.sns)     results.sns     = await cycleGenText(job, "sns", setStep);
    if(o.blog)    results.blog    = await cycleGenText(job, "blog", setStep);
    if(o.cafe)    results.cafe    = await cycleGenText(job, "cafe", setStep);
    if(o.youtube) results.youtube = await cycleGenText(job, "youtube", setStep);

    // ---------- 📊 리서치 보고서 (HTML) ----------
    if(o.report){
      setStep("리서치 보고서 · 시작");
      try{
        const genR = await reportPipeline({ topic: topic, info: info, memo: memo, url: String(job.url||""), expBrief: job.expBrief||"" },
                                          (s2)=>setStep("리서치 보고서 · "+s2));
        if(genR.osera){ job._osera = job._osera||{}; job._osera.report = genR.osera; }
        results.report = genR.html || "";
        results.reportTopic = topic;
        results.reportReviews = genR.reviews || [];
      }catch(e){ job._warn=(job._warn||"")+"보고서 생성 실패: "+String(e.message||e).slice(0,60)+"; "; }
    }

    // ---------- 홈페이지 (HTML) ----------
    if(o.home){
      const dh = "analytics"; const urlH = String(job.url||"").trim();
      if(urlH && !job._urlLearned){ setStep("📖 참고 URL 읽는 중 (이번 작업에서 1회만)"); try{ await learnFromWebUrls(dh, [urlH]); job._urlLearned=true; }catch(e){ job._warn=(job._warn||"")+"홈페이지 학습 일부 실패; "; } }
      setStep("홈페이지 · 초안 생성 중");
      let homeHtml = "";
      try{
        const genH = await productPagePipeline({ kind:"home", dept:dh, product: topic, info: info+(memo?("\n[지시] "+memo):""), brand:"민앤팜",
          expBrief: job.expBrief||"", gate:false }, (s2)=>setStep("홈페이지 · "+s2));
        homeHtml = genH.html || "";
        job._homeVisual = genH.visualDirection || null;
      }catch(e){ job._warn=(job._warn||"")+"홈페이지 생성 실패: "+String(e.message||e).slice(0,60)+"; "; }
      let homeResearch = "";
      if(homeHtml){
        setStep("홈페이지 · 개선 자료 수집 중");
        try{ const r = await researchWeb(topic+" 브랜드 공식 홈페이지 잘 만든 사례 구성·카피·신뢰", 1100); homeResearch = String(r.text||"").trim(); }catch(_){}
        if(homeResearch){
          setStep("홈페이지 · 자료 반영해 재생성 중");
          try{
            // ★ 최종본 — 여기서 오세라 검증
            const revH = await productPagePipeline({ kind:"home", dept:dh, product: topic, info: info, baseHtml: homeHtml,
              expBrief: job.expBrief||"", visual: job._homeVisual, gate:true,
              feedback: "아래 최신 조사자료의 좋은 요소(구성·카피·신뢰 장치)를 반영해 더 완성도 높게 개선해줘. 전체 톤·구조는 유지하고 개선점만 자연스럽게:\n"+homeResearch }, (s2)=>setStep("홈페이지 · "+s2));
            if(revH.html && revH.html.length>200) homeHtml = revH.html;
            if(revH.osera){ job._osera = job._osera||{}; job._osera.home = revH.osera; }
          }catch(_){}
        }
      }
      // ★ v244 안전망
      if(homeHtml && !(job._osera && job._osera.home)){
        setStep("홈페이지 · 👑 총괄 오세라 검증 중");
        try{
          const gh = await productPagePipeline({ kind:"home", dept:dh, product: topic, info: info, baseHtml: homeHtml,
            expBrief: job.expBrief||"", visual: job._homeVisual, gate:true,
            feedback: "구조·내용은 그대로 두고, 요구 미충족 항목만 채워라." }, (s2)=>setStep("홈페이지 · "+s2));
          if(gh.html && gh.html.length>200) homeHtml = gh.html;
          if(gh.osera){ job._osera = job._osera||{}; job._osera.home = gh.osera; }
        }catch(_){}
      }
      results.home = homeHtml; results.homeTopic = topic;
      setStep("홈페이지 · 배운 것 누적 중");
      await accumulateFromResult(dh, topic, "(홈페이지 HTML 생성 완료: "+topic+")", homeResearch);
    }

    // ---------- 상품페이지 (HTML) ----------
    if(o.page){
      const d = "monetization"; const url = String(job.url||"").trim();
      if(url){ setStep("상품페이지 · 참고 URL 학습 중"); try{ await learnFromWebUrls(d, [url]); }catch(e){ job._warn=(job._warn||"")+"페이지 학습 일부 실패; "; } }
      setStep("상품페이지 · 초안 생성 중");
      let pageHtml = "";
      try{
        const gen = await productPagePipeline({ product: topic, info: info+(memo?("\n[지시] "+memo):""), brand: "민앤팜" }, (s)=>setStep("상품페이지 · "+s));
        if(gen.osera){ job._osera = job._osera||{}; job._osera.page = gen.osera; }
        pageHtml = gen.html || "";
      }catch(e){ job._warn=(job._warn||"")+"페이지 생성 실패: "+String(e.message||e).slice(0,60)+"; "; }
      let pageResearch = "";
      if(pageHtml){
        setStep("상품페이지 · 개선 자료 수집 중");
        try{ const r = await researchWeb(topic+" 상품 상세페이지 잘 만든 사례 구성·카피·전환", 1100); pageResearch = String(r.text||"").trim(); }catch(_){}
        if(pageResearch){
          setStep("상품페이지 · 자료 반영해 재생성 중");
          try{
            // ★ 최종본 — 여기서 오세라 검증 (기존엔 최종본이 검증 없이 나갔다)
            const rev = await productPagePipeline({ product: topic, info: info, baseHtml: pageHtml,
              expBrief: job.expBrief||"", visual: job._pageVisual, gate:true,
              feedback: "아래 최신 조사자료의 좋은 요소(구성·카피·전환 장치)를 반영해 더 완성도 높게 개선해줘. 전체 톤·구조는 유지하고 개선점만 자연스럽게:\n"+pageResearch }, (s)=>setStep("상품페이지 · "+s));
            if(rev.html && rev.html.length>200) pageHtml = rev.html;
            if(rev.osera){ job._osera = job._osera||{}; job._osera.page = rev.osera; }
          }catch(_){}
        }
      }
      // ★ v244 안전망: 조사 실패로 재생성이 안 돌았다면 초안이 최종본 → 지금 검증한다
      if(pageHtml && !(job._osera && job._osera.page)){
        setStep("상품페이지 · 👑 총괄 오세라 검증 중");
        try{
          const gp = await productPagePipeline({ product: topic, info: info, baseHtml: pageHtml,
            expBrief: job.expBrief||"", visual: job._pageVisual, gate:true,
            feedback: "구조·내용은 그대로 두고, 요구 미충족 항목만 채워라." }, (s)=>setStep("상품페이지 · "+s));
          if(gp.html && gp.html.length>200) pageHtml = gp.html;
          if(gp.osera){ job._osera = job._osera||{}; job._osera.page = gp.osera; }
        }catch(_){}
      }
      results.page = pageHtml; results.pageProduct = topic;
      setStep("상품페이지 · 배운 것 누적 중");
      await accumulateFromResult(d, topic, "(상품페이지 HTML 생성 완료: "+topic+")", pageResearch);
    }

    if(job._viral) results.viral = job._viral;
    if(job._osera) results.osera = job._osera;
    // 📚 만든 결과물을 경험으로 기록 (무엇을 어떤 지시로 만들었고 몇 점이었나)
    try{
      Object.keys(results).forEach(function(k){
        if(["viral","osera","pageProduct","homeTopic","reportTopic","reportReviews","pageDropped","homeDropped","reportDropped"].indexOf(k)>=0) return;
        const v = results[k]; if(!v || typeof v!=="string" || v.length<30) return;
        const o = (results.osera||{})[k];
        recordExperience({ type:"result", kind:(CYCLE_FORMATS[k]?CYCLE_FORMATS[k].label:k), topic: topic,
          score: o ? o.score : null,
          note: (memo? ("지시: "+memo.slice(0,120)+" / ") : "") + "결과 "+v.length+"자",
          body: v.slice(0,1500) });
      });
    }catch(_){}
    job.results = results;
    job.status = "done";
    const parts = []; if(results.sns) parts.push("SNS"); if(results.blog) parts.push("블로그"); if(results.cafe) parts.push("카페글"); if(results.youtube) parts.push("유튜브"); if(results.page) parts.push("상품페이지"); if(results.home) parts.push("홈페이지"); if(results.report) parts.push("리서치 보고서");
    doneJob(job, "✅ 완료 — "+(parts.join(" + ")||"결과 없음")); job.doneAt = Date.now(); job.step = "완료"; trimCycleJobs(); saveDB();
    const base = String(appUrl||(DB.state&&DB.state.appBase)||"").replace(/\/$/,"");
    let vsum = "";
    if(results.viral){ const vs=Object.keys(results.viral).map(k=>{ const L=(CYCLE_FORMATS[k]?CYCLE_FORMATS[k].label:k); return L+" "+results.viral[k].score+"점"; }); if(vs.length) vsum = "\n🔥 예상 반응: "+vs.join(" · "); }
    try{ kakaoNotify("🔄 선순환 완료 — "+topic+"\n생성: "+(parts.join(" + ")||"(결과 없음)")+vsum+(job._warn?("\n⚠️ "+job._warn):"")+"\n앱 '📚 학습 > 🔄 선순환'에서 결과를 확인하고, 마음에 안 들면 '🔁 고쳐줘'로 수정·학습시키세요.", base); }catch(_){}
  }catch(e){
    failJob(job, e, "cycle-job");
    try{ kakaoNotify("⚠️ 선순환 실패 — "+String(job.topic||"")+"\n"+String(e.message||e).slice(0,140)); }catch(_){}
    logError("runCycleJob", e);
  }finally{ endJobMode(); }
}
// 지금 실행
app.post("/api/cycle/start", (req,res)=>{
  try{
    const b = req.body || {};
    const url = String(b.url||"").trim();
    const topic = String(b.topic||"").trim();
    const sns = !!b.sns, blog = !!b.blog, youtube = !!b.youtube, page = !!b.page, home = !!b.home, cafe = !!b.cafe, report = !!b.report;
    if(!topic) return res.status(400).json({ error:"주제(무엇을 만들지)를 입력하세요" });
    if(!sns && !blog && !youtube && !page && !home && !cafe && !report) return res.status(400).json({ error:"결과물(SNS·블로그·카페글·유튜브·상품페이지·홈페이지·리서치보고서) 중 하나 이상 선택하세요" });
    if(url && !/^https?:\/\/.+/.test(url)) return res.status(400).json({ error:"URL은 https:// 로 시작해야 해요 (비워도 됨)" });
    DB.cycleJobs = DB.cycleJobs || [];
    // 🎤 사전 인터뷰 답변이 있으면 '맥락'으로 memo에 합쳐 모든 부서 프롬프트에 주입
    let memo = String(b.memo||"").slice(0,800);
    const itv = String(b.interview||"").trim();
    if(itv){
      memo = (memo?(memo+"\n\n"):"") + "[사전 인터뷰 — 클라이언트가 직접 답한 방향. 이 맥락에 정확히 맞춰라]\n" + itv.slice(0,1500);
      try{ recordExperience({ type:"idea", kind:"사전 인터뷰", topic: topic,
        note:"클라이언트가 직접 답한 방향", body: itv.slice(0,2000) }); }catch(_){}
    }
    const job = { id:String(Date.now())+"_c"+Math.floor(Math.random()*1000), url, topic, info:String(b.info||"").slice(0,2000), memo:memo.slice(0,2500),
      outputs:{ sns, blog, youtube, page, home, cafe, report }, status:"queued", at:Date.now(), source:"now", interviewed:!!itv };
    DB.cycleJobs.push(job); trimCycleJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued" });
    setImmediate(()=>{ runCycleJob(job.id, String(b.appUrl||"")).catch(e=>logError("cycle-start", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 상태 조회
app.get("/api/cycle/status", (req,res)=>{
  const j = (DB.cycleJobs||[]).find(x=>x.id===String(req.query.id||""));
  if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, status:j.status, step:j.step||"", steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0, warn:j._warn||"",
    topic:j.topic, outputs:j.outputs, doneAt:j.doneAt||0,
    results: j.results ? { osera:j.results.osera||null, sns:j.results.sns||"", blog:j.results.blog||"", cafe:j.results.cafe||"", youtube:j.results.youtube||"", page:j.results.page||"", home:j.results.home||"", report:j.results.report||"", pageProduct:j.results.pageProduct||"", homeTopic:j.results.homeTopic||"", pageDropped:!!j.results.pageDropped, homeDropped:!!j.results.homeDropped } : null });
});
// 목록(결과 이력)
app.get("/api/cycle/list", (req,res)=>{
  const jobs = (DB.cycleJobs||[]).slice(-12).reverse().map(j=>({
    id:j.id, status:j.status, step:j.step||"", topic:j.topic, outputs:j.outputs, at:j.at, doneAt:j.doneAt||0, source:j.source||"now",
    hasSns: !!(j.results&&j.results.sns), hasBlog: !!(j.results&&j.results.blog), hasCafe: !!(j.results&&j.results.cafe), hasYoutube: !!(j.results&&j.results.youtube), hasPage: !!(j.results&&j.results.page), hasHome: !!(j.results&&j.results.home), hasReport: !!(j.results&&j.results.report), viral:(j.results&&j.results.viral)||null, osera:(j.results&&j.results.osera)||null, pageDropped: !!(j.results&&j.results.pageDropped), homeDropped: !!(j.results&&j.results.homeDropped), error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0 }));
  res.json({ ok:true, jobs });
});
// 결과 하나 상세(SNS 본문 / 페이지 HTML)
app.get("/api/cycle/result", (req,res)=>{
  const j = (DB.cycleJobs||[]).find(x=>x.id===String(req.query.id||""));
  if(!j || !j.results) return res.status(404).json({ error:"결과가 없어요" });
  res.json({ ok:true, id:j.id, topic:j.topic, viral:j.results.viral||null, osera:j.results.osera||null, sns:j.results.sns||"", blog:j.results.blog||"", cafe:j.results.cafe||"", youtube:j.results.youtube||"", page:j.results.page||"", home:j.results.home||"", report:j.results.report||"", reportTopic:j.results.reportTopic||"", pageProduct:j.results.pageProduct||"", homeTopic:j.results.homeTopic||"", pageDropped:!!j.results.pageDropped, homeDropped:!!j.results.homeDropped });
});
// 예약 등록/목록/삭제 (1회/매일/매주)
app.post("/api/cycle/reserve", (req,res)=>{
  try{
    const b = req.body || {};
    const url = String(b.url||"").trim();
    const topic = String(b.topic||"").trim();
    const sns = !!b.sns, blog = !!b.blog, youtube = !!b.youtube, page = !!b.page, home = !!b.home, cafe = !!b.cafe, report = !!b.report;
    const repeat = (["once","daily","weekly"].indexOf(b.repeat)>=0) ? b.repeat : "once";
    const time = /^\d{1,2}:\d{2}$/.test(String(b.time||"")) ? String(b.time) : "";
    const days = Array.isArray(b.days) ? b.days.map(n=>parseInt(n,10)).filter(n=>n>=0&&n<=6) : [];
    if(!topic) return res.status(400).json({ error:"주제를 입력하세요" });
    if(!sns && !blog && !youtube && !page && !home && !cafe && !report) return res.status(400).json({ error:"결과물을 하나 이상 선택하세요" });
    if(!time) return res.status(400).json({ error:"실행 시각(HH:MM)을 입력하세요" });
    if(url && !/^https?:\/\/.+/.test(url)) return res.status(400).json({ error:"URL은 https:// 로 시작해야 해요" });
    if(repeat==="weekly" && !days.length) return res.status(400).json({ error:"매주 예약은 요일을 하나 이상 선택하세요" });
    DB.cycleReservations = DB.cycleReservations || [];
    const rv = { id:String(Date.now())+"_r"+Math.floor(Math.random()*1000), url, topic, info:String(b.info||"").slice(0,2000), memo:String(b.memo||"").slice(0,800),
      sns, blog, youtube, page, home, cafe, report, repeat, time, days, lastRunDay:"", at:Date.now() };
    DB.cycleReservations.push(rv); saveDB();
    res.json({ ok:true, reservation:rv });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/cycle/reservations", (req,res)=>{
  res.json({ ok:true, reservations:(DB.cycleReservations||[]).map(r=>({
    id:r.id, url:r.url, topic:r.topic, memo:r.memo||"", sns:!!r.sns, blog:!!r.blog, cafe:!!r.cafe, youtube:!!r.youtube, page:!!r.page, home:!!r.home, report:!!r.report, repeat:r.repeat, time:r.time, days:r.days||[], lastRunDay:r.lastRunDay||"" })) });
});
app.post("/api/cycle/reserve/delete", (req,res)=>{
  const id = String((req.body||{}).id||"");
  DB.cycleReservations = (DB.cycleReservations||[]).filter(r=>r.id!==id);
  saveDB();
  res.json({ ok:true });
});
// 🔁 피드백 학습 루프: 결과가 마음에 안 들면 고쳐줘 → 재생성 + (원하면) 고정 취향으로 부서에 누적
// v240: 선순환 작업 삭제 (디자인엔 있는데 선순환엔 없었다 — 같은 구멍)
app.post("/api/cycle/delete", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  const before = (DB.cycleJobs||[]).length;
  DB.cycleJobs = (DB.cycleJobs||[]).filter(x=>String(x.id)!==id);
  if(DB.cycleJobs.length===before) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  saveDB();
  res.json({ ok:true, count:DB.cycleJobs.length });
});
app.post("/api/cycle/feedback", (req,res)=>{
  const b = req.body || {};
  const job = (DB.cycleJobs||[]).find(x=>x.id===String(b.id||""));
  if(!job || !job.results) return res.status(404).json({ error:"결과를 찾을 수 없어요" });
  const kind = String(b.kind||"");
  const feedback = String(b.feedback||"").slice(0,1500).trim();
  const remember = !!b.remember;
  if(!feedback) return res.status(400).json({ error:"어떻게 고칠지 입력하세요" });
  if(["sns","blog","cafe","youtube","page","home","report"].indexOf(kind)<0) return res.status(400).json({ error:"결과물 종류 오류" });
  if(!job.results[kind]) return res.status(404).json({ error:"해당 결과물이 없어요" });
  res.json({ ok:true, jobId:job.id, status:"started" });
  setImmediate(async ()=>{
    beginJobMode();
    const prevStatus = job.status;
    try{
      job.status = "running"; logStep(job, "🔁 수정 요청 반영 시작 — \""+feedback.slice(0,50)+"\"");
      if(kind === "report"){
        const cur = job.results.report || "";
        const rev = await reportPipeline({ topic: job.results.reportTopic||job.topic, info: job.info, memo: job.memo,
          baseHtml: cur, feedback: feedback }, (s2)=>{ logStep(job, "🔁 보고서 · "+s2); });
        let _r = (rev.html && rev.html.length>200) ? rev.html : cur;
        // v246: 수정본도 '최종본'이다 — 검증 없이 나가면 안 된다
        const gR = await verifyFinal("리서치 보고서", _r, job.results.reportTopic||job.topic,
          "너는 민앤팜 오세라다. 아래 보고서를 지적대로 고쳐 완전한 단일 HTML로 다시 출력하라. 설명 없이 HTML만."+designSystemBlock(),
          "[현재 보고서]\n"+_r.slice(0,14000), (st)=>logStep(job, "🔁 보고서 · "+st),
          { memo: feedback + "\n" + String(job.memo||"").slice(0,600) }, "anthropic");
        if(gR.content && gR.content.length>200) _r = gR.content;
        job.results.report = _r;
        if(gR.review){ job.results.osera = job.results.osera||{}; job.results.osera.report = gR.review; }
        if(remember){ commitKnowledge("ops", "클라이언트 고정 취향(리서치 보고서): "+feedback, "피드백 학습");
          recordLearnLog({ dept:"ops", deptKr:(AGENTS.ops?AGENTS.ops.kr:"총괄"), kind:"feedback", ok:true, note:"고정 취향 학습: "+feedback.slice(0,60) });
        }
      } else if(kind === "page" || kind === "home"){
        const isH = (kind==="home");
        const kd = isH ? "analytics" : "monetization";
        const knm = isH ? "홈페이지" : "상품페이지";
        const cur = job.results[kind] || "";
        // v246: 수정본도 최종본 → gate:true
        const rev = await productPagePipeline({ kind:(isH?"home":"product"), dept:kd,
          product: (isH?(job.results.homeTopic||job.topic):(job.results.pageProduct||job.topic)), info: job.info,
          baseHtml: cur, feedback: feedback, gate:true }, (s)=>{ logStep(job, "🔁 "+knm+" · "+s); });
        if(rev.html && rev.html.length>200) job.results[kind] = rev.html;
        if(rev.osera){ job.results.osera = job.results.osera||{}; job.results.osera[kind] = rev.osera; }
        if(remember){ commitKnowledge(kd, "클라이언트 고정 취향("+knm+"): "+feedback, "피드백 학습");
          recordLearnLog({ dept:kd, deptKr:(AGENTS[kd]?AGENTS[kd].kr:kd), kind:"feedback", ok:true, note:"고정 취향 학습: "+feedback.slice(0,60) });
          try{ await absorbToLeader([kd], "피드백"); }catch(_){}
        }
      } else {
        const spec = CYCLE_FORMATS[kind]; const d = spec.dept; const a = AGENTS[d];
        let sys = "너는 민앤팜(고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 AI다."+ADDRESS+STYLE
          + " 아래 기존 결과물을 클라이언트 피드백대로 정확히 고쳐, 고친 완성본만 다시 출력하라. 요청한 부분만 반영하고 나머지 톤·구조는 유지하라. 설명·머리말 없이 결과물만.";
        const kb = knowledgeText(d); if(kb) sys += "\n\n[축적 전문성·취향]\n"+kb;
        const cur = job.results[kind] || "";
        const um = "[기존 "+spec.label+"]\n"+cur+"\n\n[클라이언트 수정 요청]\n"+feedback+"\n\n(요청대로 고친 완성본만)";
        let out = "";
        // v246: 수정본도 최종본 → 오세라 검증을 거친다
        try{ const g = await createReviewedContent(sys, um, job.topic, workEngine(), { gate:true }); out = g.content||"";
             if(g.osera){ job.results.osera = job.results.osera||{}; job.results.osera[kind] = g.osera; } }
        catch(e){
          out = await genText(sys, um, 1800, workEngine());
          try{
            const g2 = await verifyFinal(spec.label, out, job.topic, sys, um, (st)=>logStep(job, "🔁 "+spec.label+" · "+st), { memo: feedback });
            if(g2.content) out = g2.content;
            if(g2.review){ job.results.osera = job.results.osera||{}; job.results.osera[kind] = g2.review; }
          }catch(_){}
        }
        if(out && out.length>20) job.results[kind] = out;
        if(remember){ commitKnowledge(d, "클라이언트 고정 취향("+spec.label+"): "+feedback, "피드백 학습");
          recordLearnLog({ dept:d, deptKr:a.kr, kind:"feedback", ok:true, note:"고정 취향 학습: "+feedback.slice(0,60) });
          try{ await absorbToLeader([d], "피드백"); }catch(_){}
        }
      }
      job.status = "done"; job.step = "완료"; job.doneAt = Date.now(); trimCycleJobs(); saveDB();
      try{ const _knm = CYCLE_FORMATS[kind]?CYCLE_FORMATS[kind].label:(kind==="page"?"상품페이지":(kind==="home"?"홈페이지":(kind==="report"?"리서치 보고서":kind))); kakaoNotify("🔁 수정 완료 — "+job.topic+" ("+_knm+")\n"+(remember?"✅ 앞으로도 이 취향을 기억합니다":"이번 결과에만 반영")); }catch(_){}
    }catch(e){
      job.status = prevStatus==="done"?"done":"error"; job.error = String(e.message||e); job.step="수정 실패"; saveDB();
      logError("cycle-feedback", e);
    }finally{ endJobMode(); }
  });
});
// 🎤 v223: 생성 전 인터뷰 — "제약을 주기보다 맥락을 받아라".
// 비싼 산출물(상품페이지·홈페이지)일수록 8000토큰짜리 재생성보다 질문 3개가 훨씬 싸다.
app.post("/api/cycle/interview", async (req,res)=>{
  try{
    const b = req.body || {};
    const topic = String(b.topic||"").trim();
    if(!topic) return res.status(400).json({ error:"주제를 먼저 입력하세요" });
    const info = String(b.info||"").slice(0,1200);
    const memo = String(b.memo||"").slice(0,600);
    const o = b.outputs || {};
    const wants = [];
    if(o.sns) wants.push("SNS 게시물"); if(o.blog) wants.push("블로그 글"); if(o.cafe) wants.push("카페글");
    if(o.youtube) wants.push("유튜브 기획"); if(o.page) wants.push("상품 상세페이지"); if(o.home) wants.push("브랜드 홈페이지"); if(o.report) wants.push("리서치 보고서");
    const sys = "너는 민앤팜(전남 고흥 특산물)의 총괄 비서 오세라다."+ADDRESS
      + " 클라이언트가 '"+topic+"'로 ["+(wants.join(", ")||"콘텐츠")+"]를 만들려 한다. "
      + "바로 만들기 전에, 결과물의 방향을 가르는 '진짜 중요한 질문' 3개만 던져라. "
      + "규칙: (1) 뻔한 질문(예: '어떤 톤을 원하세요?') 금지 — 답에 따라 결과물이 실제로 확 달라지는 갈림길만. "
      + "(2) 클라이언트가 미처 생각 못 했을 맹점을 찔러라. (3) 각 질문에 '왜 묻는지' 한 줄과, 고르기 쉽게 선택지 2~3개를 제시하되 자유 서술도 가능하게. "
      + "반드시 JSON만 출력(설명·마크다운 금지): "
      + '{"questions":[{"q":"질문","why":"이걸 알면 결과물이 어떻게 달라지는지 한 줄","options":["선택지1","선택지2"]}]}'
      + brandBlock() + profileContext();
    const user = "주제: "+topic+(info?("\n추가 정보: "+info):"")+(memo?("\n내 지시 메모: "+memo):"")+"\n원하는 결과물: "+(wants.join(", ")||"미정");
    const raw = await anthropic(sys, user, 700);
    const j = safeJson(raw, null);
    let qs = (j && Array.isArray(j.questions)) ? j.questions : [];
    qs = qs.filter(x=>x&&x.q).slice(0,3).map(x=>({
      q: String(x.q).slice(0,160),
      why: String(x.why||"").slice(0,120),
      options: (Array.isArray(x.options)?x.options:[]).map(v=>String(v).slice(0,60)).slice(0,3)
    }));
    if(!qs.length) return res.json({ ok:false, error:"질문을 만들지 못했어요. 그냥 바로 실행하셔도 됩니다." });
    res.json({ ok:true, questions:qs });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
// 자연어 예약 지시 파싱 → 확인용 구조 반환 (저장은 프론트가 확인 후 reserve/start 호출)
app.post("/api/cycle/parse", async (req,res)=>{
  try{
    const text = String((req.body||{}).text||"").slice(0,600).trim();
    if(!text) return res.status(400).json({ error:"지시 문장을 입력하세요" });
    const sys = "아래 한국어 예약/생성 지시를 분석해 JSON만 출력한다(설명·마크다운 금지). "
      + "형식: {\"topic\":\"핵심 주제\",\"outputs\":{\"sns\":true|false,\"blog\":true|false,\"cafe\":true|false,\"youtube\":true|false,\"page\":true|false,\"home\":true|false,\"report\":true|false},"
      + "\"repeat\":\"once|daily|weekly\",\"time\":\"HH:MM\",\"days\":[0~6, 일=0 토=6],\"url\":\"있으면 http주소 아니면 빈칸\",\"memo\":\"말투·강조점 등 부가 지시(있으면)\"}. "
      + "규칙: 결과물 종류를 못 정하면 sns=true. '블로그'는 blog, '네이버 카페/다음 카페/카페글'은 cafe, '유튜브/영상/쇼츠'는 youtube, '상세페이지/상품페이지'는 page, '홈페이지/공식홈/웹사이트/랜딩'은 home, '리서치/시장조사/경쟁사분석/키워드분석/보고서'는 report, 그 외 게시물은 sns. "
      + "'매일'→daily, '매주 O요일'→weekly+days, 반복 언급 없으면 once. 시각 표현('아침 8시','새벽 2시' 등)을 HH:MM 24시로. 시각 없으면 09:00. days는 weekly일 때만 채운다.";
    const raw = await anthropic(sys, text, 400);
    const j = safeJson(raw, null);
    if(!j || !j.topic){ return res.json({ ok:false, error:"이해하지 못했어요. 예: '매일 아침 8시에 복숭아 블로그 써줘'처럼 다시 써주세요." }); }
    const o = j.outputs || {};
    const anyOut = !!(o.sns||o.blog||o.youtube||o.page||o.home||o.cafe||o.report);
    const parsed = {
      topic: String(j.topic||"").slice(0,120),
      outputs: { sns: anyOut?!!o.sns:true, blog:!!o.blog, cafe:!!o.cafe, youtube:!!o.youtube, page:!!o.page, home:!!o.home, report:!!o.report },
      repeat: (["once","daily","weekly"].indexOf(j.repeat)>=0)?j.repeat:"once",
      time: /^\d{1,2}:\d{2}$/.test(String(j.time||""))?String(j.time):"09:00",
      days: Array.isArray(j.days)?j.days.map(n=>parseInt(n,10)).filter(n=>n>=0&&n<=6):[],
      url: /^https?:\/\/.+/.test(String(j.url||""))?String(j.url):"",
      memo: String(j.memo||"").slice(0,800)
    };
    res.json({ ok:true, parsed });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// ===================== 🎨 디자인 스튜디오 (1회성 생성·저장) =====================
// 홈페이지 / 티스토리 블로그 스킨 / 블로그 카테고리 구성 / 카페 디자인 시안. 예약 아님 — 필요할 때 만들어 저장.
var DESIGN_KINDS = {
  homepage:      { label:"홈페이지 디자인", html:true,  hint:"브랜드 원페이지 홈페이지(히어로+소개+상품/특산물+스토리+연락/오시는길+푸터). 고급스러운 여백·타이포·반응형." },
  tistory_skin:  { label:"티스토리 스킨", html:true,  hint:"티스토리 블로그 스킨의 완성형 HTML/CSS. 헤더·글목록·본문·사이드·푸터 구조. 티스토리 치환자(예: [##_article_rep_desc_##])가 들어갈 자리는 <!-- [치환자] --> 주석으로 표시해 실제 스킨에 붙일 수 있게." },
  blog_category: { label:"블로그 카테고리 구성", html:false, hint:"블로그 카테고리 트리(대분류/소분류)와 각 카테고리 설명·목표·발행 주기 제안을 텍스트로. 검색·전문성(주제 집중)에 유리하게." },
  cafe:          { label:"카페 디자인 시안", html:false, hint:"네이버 카페 디자인 시안(텍스트+간단 예시): 대표이미지 컨셉, 게시판 구성, 대표메뉴, 배너·타이틀 문구, 컬러 무드. ※ 네이버 카페는 외부 코드 직접주입에 제약이 있어 '시안·가이드'까지만 제공됨을 명시." }
};
function trimDesignJobs(){
  DB.designJobs = DB.designJobs || [];
  if (DB.designJobs.length > 30) DB.designJobs = trimArchive(DB.designJobs, 30, "designJobs", null);
  const n = DB.designJobs.length, keep = 8;
  DB.designJobs.forEach((j,i)=>{ if(i < n-keep && j.output && j.output.length>400){ j.outputDropped=true; j.output=""; } });
}
async function runDesignJob(id, appUrl){
  const job = (DB.designJobs||[]).find(j=>j.id===id);
  if(!job) return;
  const setStep = (s)=>{ logStep(job, s); };
  job.status="running"; job.startedAt=Date.now(); setStep("시작");
  beginJobMode();
  try{
    const spec = DESIGN_KINDS[job.kind]; if(!spec) throw new Error("디자인 종류 오류");
    const d = "monetization"; const a = AGENTS[d];   // 웹디자인 전문(수석 웹디자이너) 부서
    const brief = String(job.brief||"").slice(0,1500);
    const memo = String(job.memo||"").slice(0,800);
    const url = String(job.url||"").trim();
    if(url){ setStep("📖 참고 URL 읽는 중 — 이 사이트의 구조·톤을 학습해 반영합니다"); try{ await learnFromWebUrls(d, [url]); }catch(_){ job._warn="참고 URL 학습 일부 실패; "; } }
    const kb = knowledgeText(d);
    const isRevise = !!(job.baseOutput && job.feedback);
    // 📚 v237: 만들기 전 — 경험 전부 훑기
    let dExpBrief = "";
    if(!isRevise && expSweepOn()){
      try{ dExpBrief = await experienceBriefing(curProjectId(), spec.label+" "+brief.slice(0,150), "", setStep); }catch(e){}
    }
    let sys, user;
    if(spec.html){
      if(isRevise){
        sys = "너는 민앤팜(전남 고흥 특산물)의 '"+a.no+" "+a.kr+"' 수석 웹디자이너다."+ADDRESS
          + " 아래 기존 "+spec.label+" HTML을 클라이언트 요청대로 수정해 완전한 단일 HTML 문서로 다시 출력하라. 요청 부분만 반영하고 나머지는 유지. 설명·머리말·마크다운 표시 금지, HTML만.";
        user = "[기존 HTML]\n"+job.baseOutput+"\n\n[수정 요청]\n"+job.feedback;
      } else {
        setStep("🎨 아트디렉터 윤소희 — 색·타이포·레이아웃·시그니처를 먼저 확정합니다 (이게 품질을 좌우해요)");
        let visualBlock = "";
        try{
          const vSys = "너는 민앤팜(전남 고흥 특산물)의 아트디렉터다."+brandBlock()
            + " 코딩 전에 비주얼을 먼저 확정한다. AI가 방향 없이 만들면 흔한 평균값('분포 수렴')으로 도망쳐 싸구려 티가 난다. '깔끔·모던' 대신 구체적 미학 스타일과 결 맞는 브랜드 레퍼런스, 색·폰트·레이아웃·시그니처를 못 박아라. JSON만: {\"aesthetic\":\"구체적 미학 스타일\",\"reference\":\"결 맞는 브랜드 레퍼런스 느낌\",\"mood\":\"\",\"palette\":[{\"name\":\"\",\"hex\":\"#______\",\"use\":\"\"}],\"typography\":{\"heading\":\"구체적으로(흔한 Inter류 금지)\",\"body\":\"\"},\"layout\":\"이 페이지만의 배치 한두 줄(흔한 가운데정렬 히어로+카드3개 금지)\",\"signature\":\"강렬한 한 방 요소 하나\"}. palette 4~6개.";
          const _dRefs = prepRefImages(job.refImages);
          const vRaw = await anthropic(vSys + designSystemBlock() + layoutGuardBlock()
            + (hasDesignSystem()? " ★브랜드 디자인 시스템이 있으므로 palette·typography는 위 도면의 색·폰트를 그대로 옮겨 담아라(새 색 창작 금지). aesthetic·layout·signature만 새로 정하라." : "")
            + (_dRefs.length ? (" ★★참고 시안 이미지 "+_dRefs.length+"장이 첨부됐다. 상상하지 말고 이미지를 직접 보고, 레이아웃 구조·여백 리듬·타이포 위계·시그니처를 관찰해 그대로 옮겨라.") : ""),
            (_dRefs.length ? "[첨부된 참고 시안 이미지를 보고 분석하라]\n\n" : "")
            + spec.label+" — "+brief.slice(0,600)+(memo?("\n지시:"+memo):""), 700, _dRefs);
          const vj = safeJson(vRaw, null);
          if(vj){ const pal=(vj.palette||[]).map(p=>"· "+(p.name||"")+" "+(p.hex||"")+(p.use?(" ("+p.use+")"):"")).join("\n");
            visualBlock = "\n\n[먼저 확정한 비주얼 — 이 미학·레퍼런스·색·타이포·레이아웃·시그니처에 정확히 맞춰 설계, hex를 실제 CSS에 사용]\n"
              +(vj.aesthetic?("미학: "+vj.aesthetic+"\n"):"")+(vj.reference?("레퍼런스: "+vj.reference+"\n"):"")
              +"무드: "+(vj.mood||"")+"\n"+(pal?("팔레트:\n"+pal+"\n"):"")
              +(vj.typography?("타이포: 제목 "+(vj.typography.heading||"")+" / 본문 "+(vj.typography.body||"")+"\n"):"")
              +(vj.layout?("레이아웃: "+vj.layout+"\n"):"")+(vj.signature?("시그니처: "+vj.signature):"");
            job.visualDirection = vj;
            try{ recordExperience({ type:"idea", kind:spec.label, topic: brief.slice(0,80),
              note: "비주얼 디렉션: "+(vj.aesthetic||"")+" / "+(vj.reference||""),
              body: JSON.stringify(vj).slice(0,2000) }); }catch(_){}
          }
        }catch(_){}
        setStep("💻 확정된 비주얼대로 HTML 코딩 중 (1~3분)");
        sys = "너는 민앤팜(전남 고흥 특산물)의 '"+a.no+" "+a.kr+"' 수석 웹디자이너다. "+ADDRESS
          + " 아래 요청으로 '실제로 바로 열리는 완성형 단일 HTML 문서'를 만들어라. "+spec.hint
          + " ★필수: 콘텐츠는 자바스크립트 없이도 즉시 보여야 한다. opacity:0 / visibility:hidden 상태로 시작해서 JS(IntersectionObserver 등)로 나타나게 하는 스크롤 리빌은 금지 — JS가 한 줄이라도 실패하면 페이지 전체가 백지가 된다. 애니메이션은 CSS @keyframes로만, 끝난 상태가 아니라 처음부터 보이는 상태에서 시작하라(animation-fill-mode 의존 금지). localStorage·sessionStorage·쿠키는 절대 쓰지 마라(샌드박스에서 예외를 던져 스크립트가 죽는다). 반드시: (1) <!DOCTYPE html>~</html> 완전한 문서, CSS는 <style>에 인라인. (2) 고급스러운 여백·타이포·색감, 모바일 반응형. (3) 사진 자리는 <div class=\"img-ph\">[이미지: 묘사]</div> 플레이스홀더. (4) 과장광고 금지. (5) 'AI가 만든 흔한 웹' 티 금지 — 보라→인디고 그라디언트, Inter류 기본 폰트, '가운데 정렬 큰 제목+아이콘 카드 3개' 같은 클리셰(분포 수렴)를 피하고, 위 비주얼 디렉션의 미학·레퍼런스·색·폰트·레이아웃을 실제로 구현하며 시그니처 요소를 눈에 띄게 살려라. 설명·마크다운 없이 HTML만."
          + (kb?("\n\n[축적 웹디자인 노하우·취향]\n"+kb):"") + visualBlock + designSystemBlock() + layoutGuardBlock() + dExpBrief + (memo?("\n\n[클라이언트 지시 — 반드시 반영]\n"+memo):"") + profileContext(spec.label+" "+brief.slice(0,200));
        user = "요청: "+spec.label+"\n브리프: "+brief+(url?("\n참고(학습됨): "+url):"");
      }
      setStep("📦 코드 정리 후 오세라에게 넘기는 중");
      let html = await anthropic(sys, user, 8000);
      html = String(html).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
      // v242: 익명 검수관 루프 제거 — 검증은 총괄 오세라가 한다(비주얼 디렉션도 명세로 검증)

      // 👑 오세라 최종 검증 — v246: 수정(고쳐줘) 결과도 최종본이므로 반드시 검증
      {
        try{
          const g = await oseraGate(spec.label, html, brief, async function(fx, iss){
            const fs2 = sys + "\n\n[👑 총괄 오세라의 최종 지적 — 전부 반영해 완전한 단일 HTML을 다시 출력하라]\n"
              + (iss&&iss.length?("· "+iss.join("\n· ")+"\n"):"") + "가장 중요한 수정: " + fx;
            const o = await anthropic(fs2, "[현재 HTML]\n"+html.slice(0,14000), 8000);
            return String(o).replace(/^```html\s*/i,"").replace(/^```\s*/,"").replace(/```\s*$/,"").trim();
          }, setStep, { memo: String(memo||"").slice(0,1200), brief: brief, visual: job.visualDirection || null });
          if(g.content && g.content.length>300) html = g.content;
          job.osera = g.review; job.oseraPassed = g.passed;
        }catch(e){}
      }
      job.output = html; job.isHtml = true;
      doneJob(job, "✅ 완료 — 오세라 검증 "+((job.osera&&job.osera.score)!=null?(job.osera.score+"%"):"통과"));
    } else {
      setStep("구성안 작성 중");
      sys = "너는 민앤팜(전남 고흥 특산물)의 '"+a.no+" "+a.kr+"' 부서 수석이다."+ADDRESS+STYLE
        + " 아래 요청으로 "+spec.hint+" 바로 쓸 수 있게 구체적으로, 한국어로. 마크다운으로 정리."
        + (kb?("\n\n[축적 노하우]\n"+kb):"") + (memo?("\n\n[클라이언트 지시 — 반드시 반영]\n"+memo):"") + profileContext();
      user = "요청: "+spec.label+"\n브리프: "+brief+(url?("\n참고(학습됨): "+url):"")+(isRevise?("\n\n[기존안]\n"+job.baseOutput+"\n\n[수정 요청]\n"+job.feedback):"");
      const txt = await anthropic(sys, user, 2500);
      let _t = String(txt).trim();
      {
        try{
          const g = await oseraGate(spec.label, _t, brief, async function(fx, iss){
            const fs2 = sys + "\n\n[👑 총괄 오세라의 최종 지적 — 전부 반영해 다시 써라]\n"
              + (iss&&iss.length?("· "+iss.join("\n· ")+"\n"):"") + "가장 중요한 수정: " + fx;
            return await anthropic(fs2, "[현재 결과물]\n"+_t.slice(0,8000), 4000);
          }, setStep, { memo: String(memo||"").slice(0,1200), brief: brief });
          if(g.content && g.content.trim().length>20) _t = g.content.trim();
          job.osera = g.review; job.oseraPassed = g.passed;
        }catch(e){}
      }
      job.output = _t; job.isHtml = false;
      doneJob(job, "✅ 완료 — 오세라 검증 "+((job.osera&&job.osera.score)!=null?(job.osera.score+"%"):"통과"));
    }
    // 결과에서 배운 것 누적(웹디자인 부서 성장)
    try{ await accumulateFromResult(d, spec.label+" · "+String(job.brief||"").slice(0,30), String(job.output||"").slice(0,1500), ""); }catch(_){}
    job.status="done"; job.doneAt=Date.now(); job.step="완료"; delete job.feedback; delete job.baseOutput; trimDesignJobs(); saveDB();
    const base=String(appUrl||(DB.state&&DB.state.appBase)||"").replace(/\/$/,"");
    try{ kakaoNotify("🎨 디자인 완료 — "+spec.label+"\n"+String(job.brief||"").slice(0,40)+"\n앱 '✍️ 만들기 > 🎨 디자인'에서 확인하세요.", base); }catch(_){}
  }catch(e){
    failJob(job, e, "design-job");
    try{ kakaoNotify("⚠️ 디자인 생성 실패\n"+String(e.message||e).slice(0,140)); }catch(_){}
    logError("runDesignJob", e);
  }finally{ endJobMode(); }
}
// v228: 실패한 작업을 원본 입력 그대로 다시 실행 (목록 응답은 brief가 잘려 있어 프론트가 재구성하면 안 된다)
// ═══ 🎬 쇼츠 작업 큐 ═══
function trimShortsJobs(){ DB.shortsJobs = DB.shortsJobs || []; if(DB.shortsJobs.length > 20) DB.shortsJobs = trimArchive(DB.shortsJobs, 20, "shortsJobs", null); }
async function runShortsJob(id, appUrl){
  const j = (DB.shortsJobs||[]).find(x=>String(x.id)===String(id));
  if(!j) return;
  j.status="running"; j.startedAt=Date.now(); saveDB();
  beginJobMode();
  try{
    logStep(j, "🎬 쇼츠 제작 시작 — "+j.topic+" ("+j.ratio+" · "+j.seconds+"초)");
    const out = await shortsPipeline({ topic:j.topic, ratio:j.ratio, seconds:j.seconds, memo:j.memo, info:j.info },
                                     (st)=>logStep(j, st));
    j.spec = out.spec; j.script = out.script; j.check = out.check;
    j.osera = out.osera || null; j.oseraPassed = out.oseraPassed !== false;
    j.status = "done";
    doneJob(j, "✅ 완료 — "+out.check.scenes+"장면 "+out.check.total+"초"
      + ((out.osera && out.osera.score!=null) ? (" · 오세라 "+out.osera.score+"%") : ""));
    trimShortsJobs(); saveDB();
    try{ kakaoNotify("🎬 쇼츠 완성 — '"+j.topic+"'\n"+out.check.scenes+"장면 · "+out.check.total+"초\n앱 만들기 > 쇼츠 탭에서 재생·녹화·다운로드하세요."); }catch(_){}
  }catch(e){
    failJob(j, e, "shorts-job");
    try{ kakaoNotify("⚠️ 쇼츠 제작 실패 — "+(j.error||"")); }catch(_){}
  }finally{ endJobMode(); }
}
app.get("/api/shorts/ratios", (req,res)=> res.json({ ok:true, ratios: SHORTS_RATIOS }));
app.post("/api/shorts/start", (req,res)=>{
  try{
    const b = req.body || {};
    const topic = String(b.topic||"").trim();
    if(!topic) return res.status(400).json({ error:"무엇에 대한 영상인지 입력하세요" });
    DB.shortsJobs = DB.shortsJobs || [];
    const job = { id:String(Date.now())+"_v"+Math.floor(Math.random()*1000),
      topic: topic.slice(0,120),
      ratio: SHORTS_RATIOS[b.ratio] ? b.ratio : "9:16",
      seconds: Math.max(10, Math.min(60, parseInt(b.seconds,10)||20)),
      memo: String(b.memo||"").slice(0,600),
      info: String(b.info||"").slice(0,1500),
      status:"queued", at:Date.now() };
    DB.shortsJobs.push(job); trimShortsJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued" });
    setImmediate(()=>{ runShortsJob(job.id, String(b.appUrl||"")).catch(e=>logError("shorts-start", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/shorts/status", (req,res)=>{
  const j = (DB.shortsJobs||[]).find(x=>x.id===String(req.query.id||""));
  if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, topic:j.topic, ratio:j.ratio, seconds:j.seconds,
    status:j.status, step:j.step||"", error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0,
    steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0,
    check:j.check||null, osera:j.osera||null, doneAt:j.doneAt||0 });
});
app.get("/api/shorts/list", (req,res)=>{
  const jobs = (DB.shortsJobs||[]).slice(-14).reverse().map(j=>({
    id:j.id, topic:j.topic, ratio:j.ratio, seconds:j.seconds, status:j.status, step:j.step||"",
    at:j.at, doneAt:j.doneAt||0, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0,
    check:j.check||null, osera:j.osera||null, hasSpec: !!j.spec }));
  res.json({ ok:true, jobs });
});
app.get("/api/shorts/get", (req,res)=>{
  const j = (DB.shortsJobs||[]).find(x=>x.id===String(req.query.id||""));
  if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  if(!j.spec) return res.status(404).json({ error:"장면 스펙이 없어요 (아직 제작 중이거나 실패했어요)" });
  res.json({ ok:true, id:j.id, topic:j.topic, ratio:j.ratio, seconds:j.seconds,
    spec:j.spec, script:j.script||null, check:j.check||null, osera:j.osera||null });
});
app.post("/api/shorts/delete", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  const before=(DB.shortsJobs||[]).length;
  DB.shortsJobs = (DB.shortsJobs||[]).filter(x=>String(x.id)!==id);
  if(DB.shortsJobs.length===before) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  saveDB(); res.json({ ok:true });
});
app.post("/api/shorts/retry", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  const old = (DB.shortsJobs||[]).find(x=>x.id===id);
  if(!old) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  const job = { id:String(Date.now())+"_v"+Math.floor(Math.random()*1000),
    topic:old.topic, ratio:old.ratio, seconds:old.seconds, memo:old.memo||"", info:old.info||"",
    status:"queued", at:Date.now(), retryOf:old.id };
  DB.shortsJobs.push(job); trimShortsJobs(); saveDB();
  res.json({ ok:true, jobId:job.id, status:"queued" });
  setImmediate(()=>{ runShortsJob(job.id, String((req.body&&req.body.appUrl)||"")).catch(e=>logError("shorts-retry", e)); });
});

app.post("/api/design/retry", (req,res)=>{
  const id = String((req.body&&req.body.id)||"");
  const old = (DB.designJobs||[]).find(x=>x.id===id);
  if(!old) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  DB.designJobs = DB.designJobs || [];
  const job = { id:String(Date.now())+"_d"+Math.floor(Math.random()*1000),
    kind:old.kind, brief:old.brief, memo:old.memo||"", url:old.url||"",
    refImages: old.refImages||[],
    status:"queued", at:Date.now(), retryOf:old.id };
  DB.designJobs.push(job); trimDesignJobs(); saveDB();
  res.json({ ok:true, jobId:job.id, status:"queued" });
  setImmediate(()=>{ runDesignJob(job.id, String((req.body&&req.body.appUrl)||"")).catch(e=>logError("design-retry", e)); });
});
app.post("/api/design/start", (req,res)=>{
  try{
    const b = req.body || {};
    const kind = String(b.kind||"");
    if(!DESIGN_KINDS[kind]) return res.status(400).json({ error:"디자인 종류를 선택하세요" });
    const brief = String(b.brief||"").trim();
    if(!brief) return res.status(400).json({ error:"무엇을 만들지(브리프)를 입력하세요" });
    const url = String(b.url||"").trim();
    if(url && !/^https?:\/\/.+/.test(url)) return res.status(400).json({ error:"URL은 https:// 로 시작해야 해요" });
    DB.designJobs = DB.designJobs || [];
    const job = { id:String(Date.now())+"_d"+Math.floor(Math.random()*1000), kind, brief:brief.slice(0,1500),
      memo:String(b.memo||"").slice(0,800), url, status:"queued", at:Date.now(),
      refImages: Array.isArray(b.refImages) ? b.refImages.slice(0,4) : [] };   // 🖼 참고 시안 이미지
    DB.designJobs.push(job); trimDesignJobs(); saveDB();
    res.json({ ok:true, jobId:job.id, status:"queued" });
    setImmediate(()=>{ runDesignJob(job.id, String(b.appUrl||"")).catch(e=>logError("design-start", e)); });
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});
app.get("/api/design/status", (req,res)=>{
  const j = (DB.designJobs||[]).find(x=>x.id===String(req.query.id||""));
  if(!j) return res.status(404).json({ error:"작업을 찾을 수 없어요" });
  res.json({ ok:true, id:j.id, kind:j.kind, status:j.status, step:j.step||"", steps:(j.steps||[]).slice(-60), startedAt:j.startedAt||j.at||0, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0, warn:j._warn||"", isHtml:!!j.isHtml, doneAt:j.doneAt||0 });
});
app.get("/api/design/list", (req,res)=>{
  const jobs = (DB.designJobs||[]).slice(-14).reverse().map(j=>({
    id:j.id, kind:j.kind, kindLabel:(DESIGN_KINDS[j.kind]?DESIGN_KINDS[j.kind].label:j.kind), brief:String(j.brief||"").slice(0,60),
    status:j.status, step:j.step||"", isHtml:!!j.isHtml, at:j.at, doneAt:j.doneAt||0, outputDropped:!!j.outputDropped, error:j.error||"", failStep:j.failStep||"", errorKo:j.errorKo||"", errorFix:j.errorFix||"", errorRaw:j.errorRaw||"", errorKind:j.errorKind||"", failedAt:j.failedAt||0 , osera:j.osera||null, oseraPassed:j.oseraPassed!==false }));
  res.json({ ok:true, jobs });
});
app.get("/api/design/get", (req,res)=>{
  const j = (DB.designJobs||[]).find(x=>x.id===String(req.query.id||""));
  if(!j) return res.status(404).json({ error:"결과가 없어요" });
  res.json({ ok:true, osera:j.osera||null, oseraPassed:j.oseraPassed!==false, id:j.id, kind:j.kind, kindLabel:(DESIGN_KINDS[j.kind]?DESIGN_KINDS[j.kind].label:j.kind), brief:j.brief||"", isHtml:!!j.isHtml, output:j.output||"", outputDropped:!!j.outputDropped });
});
/* ══ 디자인 조각만 다시 (v320) ══
   디자인은 결재판과 저장하는 곳이 다르다(DB.designJobs).
   그래서 같은 일을 하는 문을 따로 낸다 — 집어낸 데만 고쳐 받고,
   되박는 것은 화면이 한다(어느 자리인지는 화면만 안다). */
app.post("/api/design/redo-part", async (req,res)=>{
  try{
    const b = req.body || {};
    const job = (DB.designJobs||[]).find(x=>x.id===String(b.id||""));
    if(!job || !job.output) return res.status(404).json({ ok:false, error:"결과를 찾을 수 없어요" });
    const part = String(b.part||"");
    const note = String(b.note||"").trim();
    if(!part) return res.status(400).json({ ok:false, error:"어느 부분인지 알려 주세요" });
    if(!note) return res.status(400).json({ ok:false, error:"무엇이 마음에 안 드는지 적어 주세요" });

    const ctxAll  = String(b.context||"");
    const partial = !!ctxAll && ctxAll !== part;
    const who = (typeof MEMBERS!=="undefined" && MEMBERS.editing) || "노아라";

    const sys = "너는 " + who + "다. " + ((AGENTS.editing&&AGENTS.editing.role) || "웹 퍼블리셔다.")
      + (partial
          ? "\n지금은 이미 만든 화면에서 사장님이 '집어낸 부분'만 고쳐 쓰는 일이다."
            + "\n집어낸 부분을 대신할 것만 출력한다. 앞뒤는 참고만 하고 다시 쓰지 마라."
            + "\n그 자리에 그대로 끼워 넣을 것이니 모양과 들여쓰기를 맞춰라."
          : "\n지금은 화면의 '한 칸'만 다시 만드는 일이다.")
      + "\n규칙: 지적된 것만 고친다. 무관한 부분은 글자 하나 바꾸지 마라."
      + "\n지금 쓰고 있는 class 이름과 색·여백 규칙을 그대로 지켜라 — 나머지 화면과 어긋나면 안 된다."
      + "\n코드만 출력한다. 설명·머리말·```울타리를 붙이지 마라.";
    const usr = "만든 것: " + String(job.brief||"").slice(0,200) + "\n\n"
      + (partial ? "[ 앞뒤 (고치지 마라) ]\n" + ctxAll.slice(0,4000) + "\n\n"
                   + "[ 집어낸 부분 — 이것만 ]\n" + part + "\n\n"
                 : "[ 지금 칸 ]\n" + part + "\n\n")
      + "[ 사장님 지적 ]\n" + note + "\n\n결과만 낸다.";

    let out = "", via = String(b.by||"claude");
    try{
      out = (via === "gemini") ? await geminiText(sys + "\n\n" + usr, 3000)
                               : await anthropic(sys, usr, 3000);
    }catch(e){
      try{ out = (via === "gemini") ? await anthropic(sys, usr, 3000)
                                    : await geminiText(sys + "\n\n" + usr, 3000);
           via = (via === "gemini") ? "claude" : "gemini"; }
      catch(e2){ return res.status(502).json({ ok:false, error:"다시 만들지 못했습니다: " + String(e2&&e2.message||e2).slice(0,120) }); }
    }
    out = String(out||"").trim().replace(/^```[A-Za-z0-9+#-]*\s*\n?/,"").replace(/\n?```\s*$/,"").trim();
    if(!out) return res.status(502).json({ ok:false, error:"빈 결과가 돌아왔습니다" });
    res.json({ ok:true, text: out, via, who });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});
/* 화면이 되박은 결과를 그대로 저장한다 */
app.post("/api/design/save", (req,res)=>{
  try{
    const b = req.body || {};
    const job = (DB.designJobs||[]).find(x=>x.id===String(b.id||""));
    if(!job) return res.status(404).json({ ok:false, error:"결과를 찾을 수 없어요" });
    const txt = String(b.output||"");
    if(!txt) return res.status(400).json({ ok:false, error:"내용이 비어 있습니다" });
    if(!job.humanBase) job.humanBase = job.output;      // 처음 손댄 시점을 남긴다
    job.output = txt; job.humanEditedAt = Date.now();
    saveDB();
    res.json({ ok:true, len: txt.length });
  }catch(e){ res.status(500).json({ ok:false, error:String(e&&e.message||e) }); }
});

app.post("/api/design/feedback", (req,res)=>{
  const b = req.body || {};
  const job = (DB.designJobs||[]).find(x=>x.id===String(b.id||""));
  if(!job || !job.output) return res.status(404).json({ error:"결과를 찾을 수 없어요" });
  const feedback = String(b.feedback||"").slice(0,1500).trim();
  const remember = !!b.remember;
  if(!feedback) return res.status(400).json({ error:"어떻게 고칠지 입력하세요" });
  res.json({ ok:true, jobId:job.id, status:"started" });
  setImmediate(async ()=>{
    beginJobMode();
    try{
      job.baseOutput = job.output; job.feedback = feedback; job.status="running"; job.step="🔁 수정 반영 중"; job.progAt=Date.now(); saveDB();
      await runDesignJob(job.id, String(b.appUrl||""));   // isRevise 경로로 재생성
      if(remember){ commitKnowledge("monetization", "클라이언트 고정 취향(디자인): "+feedback, "디자인 피드백 학습");
        recordLearnLog({ dept:"monetization", deptKr:(AGENTS.monetization?AGENTS.monetization.kr:"커머스"), kind:"feedback", ok:true, note:"디자인 취향 학습: "+feedback.slice(0,60) });
        try{ await absorbToLeader(["monetization"], "디자인 피드백"); }catch(_){}
      }
    }catch(e){ logError("design-feedback", e); }
    finally{ endJobMode(); }
  });
});
app.post("/api/design/delete", (req,res)=>{
  const id = String((req.body||{}).id||"");
  DB.designJobs = (DB.designJobs||[]).filter(j=>j.id!==id);
  saveDB();
  res.json({ ok:true });
});

// 1분마다: 근무 중이면 예약 작업 + 정기 자료수집 실행
setInterval(async ()=>{
  // (감시) 너무 오래 '진행 중'인 회의·작업 자동 마감(끊긴 처리로 갇힘 방지)
  try {
    const STUCK = 8*60*1000;   // 8분 이상 진행 중이면 끊긴 것으로 간주
    const STALL = 6*60*1000;   // 또는 6분간 진행(progAt) 변화가 없으면 멈춘 것으로 간주
    let fixed = 0; const t0 = Date.now();
    for (const mt of (DB.meetings||[])){
      if (mt && mt.status==="running"){
        const started = mt.at || 0;
        if (started && (t0 - started) > STUCK){ mt.status = "error"; mt.error = "처리가 지연돼 자동 중단됨(서버 지연/끊김)"; fixed++; }
      }
    }
    // v240: 워치독이 회의·발행만 보고 있었다 → 6개 큐 전부를 감시한다.
    //   서버가 살아 있는 채로 작업이 멈추면(fetch 매달림 등) 영원히 '진행 중'에 갇혔다.
    //   긴 작업(경험 훑기 + 8000토큰 생성 + 검수 루프)이 있으므로 여유를 크게 준다.
    const LONG_STUCK = 45*60*1000;   // 45분 넘게 진행 중 → 끊긴 것
    const LONG_STALL = 12*60*1000;   // 또는 12분간 단계 변화 없음 → 멈춘 것
    const QUEUES = [
      [DB.designJobs,    "디자인"],
      [DB.cycleJobs,     "선순환"],
      [DB.pageJobs,      "상품페이지"],
      [DB.learnJobs,     "학습"],
      [DB.videoJobs,     "영상"],
      [DB.repurposeJobs, "재활용"],
      [DB.shortsJobs,    "쇼츠"]
    ];
    for (const [arr, label] of QUEUES){
      for (const jb of (arr||[])){
        if (!jb || (jb.status!=="running" && jb.status!=="queued")) continue;
        if (jb.status==="queued" && jb._requeued) continue;
        const started = jb.startedAt || jb.at || 0;
        const beat = jb.progAt || jb.startedAt || jb.at || 0;
        const dead = (started && (t0 - started) > LONG_STUCK) || (beat && (t0 - beat) > LONG_STALL);
        if (dead){
          const mins = Math.round((t0 - beat)/60000);
          try{
            failJob(jb, new Error(mins+"분 동안 진행이 없어 자동 중단됐어요 (마지막 단계: "+(jb.step||"?")+"). 서버 지연이거나 AI 응답이 끊긴 경우예요 — 🔄 다시 시도해 주세요."), label+"-watchdog");
          }catch(_){
            jb.status="error"; jb.error="진행이 멈춰 자동 중단됨"; jb.doneAt=t0;
          }
          fixed++;
        }
      }
    }
    for (const jb of (DB.jobs||[])){
      if (jb && jb.status==="running"){
        const started = jb.at || 0;
        const beat = jb.progAt || jb.at || 0;
        if ((started && (t0 - started) > STUCK) || (beat && (t0 - beat) > STALL)){ jb.status = "error"; jb.progress = ""; jb.error = "처리가 지연돼 자동 중단됨"; fixed++; }
      }
    }
    if (fixed){ saveDB(); console.log("워치독: 멈춘 작업 "+fixed+"건 자동 마감"); }
  } catch(e){ /* 감시 실패는 무시 */ }
  // (0) 예약 회의: 근무시간과 무관하게 지정 시각(KST)에 실행
  const hm = kstHHMM(), day = kstDay(), dow = kstDow(), nowMs = Date.now();
  if (AUTO_WORK) {   // v332: 이 안은 전부 스스로 하는 일. 사람이 잡아 둔 예약은 아래에서 그대로 돈다
  const autoOK = geminiAutoAllowed(); // Gemini 월 예산(₩) 안에서만 자동 지능작업 수행(초과 시 잠시 멈춤·다음날/다음달 재개)
  const leaderAuto = autoOK && ((DB.state||{}).leaderAutoOn === true); // 기본 OFF: 자동 백그라운드 지능작업(토큰 소모)은 사용자가 명시적으로 켤 때만 실행. 수동 URL 학습은 이 스위치와 무관하게 항상 동작.
  // v249: 【매일 자동학습】 — 비싼 자동작업(리뷰·분석·개선제안·에버그린)과 분리한 저비용 학습 라인.
  //   leaderAutoOn(전체 자동)이 꺼져 있어도, dailyLearnOn(기본 ON)이면 하루 1회 '연구 → 팀장 지시 → 부서 학습'은 반드시 돈다.
  const dailyLearn = autoOK && ((DB.state||{}).dailyLearnOn !== false);
  DB.autoLearn = DB.autoLearn || { day:"", steps:{}, lastAt:0, lastErr:"" };
  function markLearn(step, ok, err){ try{ const d=kstDay(); if(DB.autoLearn.day!==d){ DB.autoLearn.day=d; DB.autoLearn.steps={}; DB.autoLearn.lastErr=""; }
    DB.autoLearn.steps[step]= ok?"ok":"fail"; DB.autoLearn.lastAt=Date.now(); if(!ok&&err) DB.autoLearn.lastErr=step+": "+String(err&&err.message||err).slice(0,160); saveDB(); }catch(_){} }
  // (0-b) 팀장 브리핑: 아침(오늘 할 일)·저녁(오늘 한 일)·주간(한 주 종합) — 자동이므로 무료(Gemini)
  try {
    const st = DB.state || {};
    const morningHour = Number.isFinite(+st.morningHour) ? +st.morningHour : 9;
    const eveningHour = Number.isFinite(+st.briefHour) ? +st.briefHour : 21;
    const weeklyDow = Number.isFinite(+st.weeklyDow) ? +st.weeklyDow : 0; // 0=일
    const morningOn = st.morningBrief !== false, eveningOn = st.eveningBrief !== false, weeklyOn = st.weeklyBrief !== false;
    const kstHour = kstNow().getUTCHours();
    DB.briefDone = DB.briefDone || { morning:"", evening:"", weekly:"" };
    // 아침
    if (autoOK && morningOn && kstHour >= morningHour && DB.briefDone.morning !== day) {
      DB.briefDone.morning = day; saveDB();
      runBriefing("morning","gemini",true).then(()=>console.log("아침 브리핑 완료")).catch(e=>logError("brief-morning", e));
    }
    // 주간 (지정 요일 + 저녁 시각 이후, 주 1회) — 저녁보다 먼저 체크
    else if (autoOK && weeklyOn && dow === weeklyDow && kstHour >= eveningHour && DB.briefDone.weekly !== weekKey()) {
      DB.briefDone.weekly = weekKey(); saveDB();
      runBriefing("weekly","gemini",true).then(()=>console.log("주간 브리핑 완료")).catch(e=>logError("brief-weekly", e));
    }
    // 저녁
    else if (autoOK && eveningOn && kstHour >= eveningHour && DB.briefDone.evening !== day) {
      DB.briefDone.evening = day; DB.lastBriefDay = day; saveDB();
      runBriefing("evening","gemini",true).then(()=>console.log("저녁 브리핑 완료")).catch(e=>logError("brief-evening", e));
    }
  } catch(e){ /* 브리핑 실패 무시 */ }
  // (0-b2) 퇴근 회고: 저녁 시각(briefHour) 이후 하루 1회 — 팀장이 각 부서 오늘 자율수행을 평가·학습 → 다음날 지시에 반영
  try {
    const st5 = DB.state || {};
    const endHour = Number.isFinite(+st5.briefHour) ? +st5.briefHour : 21;
    const kstHour2 = kstNow().getUTCHours();
    if (leaderAuto && kstHour2 >= endHour && DB.lastReviewDay !== day && !(DB.growBurst&&DB.growBurst.active)) {
      DB.lastReviewDay = day; saveDB(); // 선점
      runDailyReview().then(()=>console.log("퇴근 회고 완료")).catch(e=>logError("daily-review", e));
    }
  } catch(e){ /* 회고 실패 무시 */ }
  // (0-b3) 유튜브 성과 추적: 하루 1회(저녁) 발행 영상 조회·좋아요·댓글 수집 → 분석부(04)가 다음 기획에 반영
  try {
    const st6 = DB.state || {};
    const anaHour = Number.isFinite(+st6.briefHour) ? +st6.briefHour : 21;
    const kstHour3 = kstNow().getUTCHours();
    if (leaderAuto && st6.analyticsAutoOn !== false && kstHour3 >= anaHour && DB.lastAnalyticsDay !== day && !(DB.growBurst&&DB.growBurst.active)) {
      DB.lastAnalyticsDay = day; saveDB(); // 선점
      runAnalyticsCollect(true).then(r=>{ if(r&&r.count) console.log("유튜브 성과 수집 완료: "+r.count+"건"); }).catch(e=>logError("analytics-collect", e));
    }
  } catch(e){ /* 성과 수집 실패 무시 */ }
  try {
    if ((leaderAuto || dailyLearn) && DB.lastNightResearchDay !== day && !(DB.growBurst&&DB.growBurst.active)) {
      // v249: 시간대 제한 제거 — 무료 서버는 새벽에 잠들어 있어 "새벽에만" 조건이면 영원히 실행되지 않았다.
      //       서버가 깨어 있는 아무 시각에나 하루 1회 실행하고, 실패하면 그날 안에 다시 시도한다.
      DB.lastNightResearchDay = day; saveDB(); // 선점
      runNightResearch().then(()=>{ markLearn("research", true); console.log("일일 연구 완료"); })
        .catch(e=>{ logError("night-research", e); DB.lastNightResearchDay=""; markLearn("research", false, e); });
    }
  } catch(e){ /* 야간 연구 실패 무시 */ }
  // (0-b4) 자동 벤치마크 학습: 하루 1회, 부서를 하나씩 돌아가며 웹·유튜브에서 고품질 사례를 조사·학습(품질 공식 축적)
  //   ※ 시간대를 제한하지 않음 — 무료 서버는 새벽에 잠들어 있어(cron 활성시간이 낮이면) 새벽 조건이면 영원히 안 돌기 때문
  try {
    const st7 = DB.state || {};
    // 하루 몇 부서를 학습시킬지. 1이면 한 부서가 다시 배우기까지 열흘이 걸린다.
    // 한 번에 몰아 돌리지 않고 자율수행이 돌 때마다 한 부서씩 — 요금·한도 부담을 편다.
    const bmPerDay = Math.max(1, Math.min(5, +(st7.benchmarkPerDay||1)));
    if (DB.bmDay !== day){ DB.bmDay = day; DB.bmCount = 0; }
    if ((leaderAuto || dailyLearn) && st7.benchmarkLearnOn !== false
        && (DB.bmCount||0) < bmPerDay && !(DB.growBurst&&DB.growBurst.active)) {
      DB.bmCount = (DB.bmCount||0) + 1;
      DB.lastBenchmarkDay = day;
      const order = Object.keys(DEPT_BENCHMARK);
      DB.benchmarkTurn = ((DB.benchmarkTurn||0)) % order.length;
      const dept = order[DB.benchmarkTurn];
      DB.benchmarkTurn = (DB.benchmarkTurn+1) % order.length;
      saveDB(); // 선점(중복 실행 방지)
      learnFromBenchmark(dept).then(r=>{
        if(r&&r.ok){ try{
            const learned=String(r.knowledge||"").replace(/\r/g,"").split("\n").map(s=>s.trim()).filter(Boolean).slice(0,4).join("\n").slice(0,300);
            const src=(r.sources&&r.sources.length)?("\n\n출처: "+r.sources.map(s=>s.title||s.uri).slice(0,2).join(" · ")):"";
            kakaoNotify("📚 "+(AGENTS[dept]?AGENTS[dept].kr:dept)+" 부서가 "+(r.gapDriven?"스스로 찾은 빈틈('"+String(r.query||"").split("—").pop().trim().slice(0,40)+"')을":"'"+r.benchmark+"'를")+" 학습해 품질 공식을 갱신했어요"+(learned?("\n\n📌 배운 것:\n"+learned):"")+src);
          }catch(_){}
          markLearn("benchmark", true); console.log("벤치마크 학습 완료: "+dept); }
        else { console.log("벤치마크 학습 보류("+dept+"): "+(r&&r.note));
               DB.bmCount = Math.max(0,(DB.bmCount||1)-1); markLearn("benchmark", false, (r&&r.note)||"보류"); } // 실패는 오늘 몫을 되돌려 재시도
      }).catch(e=>{ logError("benchmark-learn", e); DB.bmCount = Math.max(0,(DB.bmCount||1)-1); markLearn("benchmark", false, e); });
    }
  } catch(e){ /* 벤치마크 학습 실패 무시 */ }
  // (0-b4-0) PC가 며칠째 안 켜지면 로컬 큐가 그대로 썩는다. 클라우드가 대신 처리한다.
  try{
    if (useSupabase && (Date.now() - (DB.lastLjqSweep||0)) > 30*60*1000){
      DB.lastLjqSweep = Date.now();
      const old = new Date(Date.now() - LJQ_FALLBACK_H*3600*1000).toISOString();
      supaSelect(LJQ_TABLE, "status=eq.queued&created_at.lt."+old
        + "&order=priority.asc,created_at.asc&limit=2&select=*")
        .then(async rows=>{
          for (const j of (rows||[])){
            await supaPatch(LJQ_TABLE, "job_id=eq."+j.job_id,
              { status:"running", claimed_by:"cloud", claimed_at:new Date().toISOString() });
            try{
              const p = j.payload || {};
              const out = await genText(
                String(p.system || "요청받은 것을 정리해서 한국어로 답하라."),
                String(p.user || p.text || ""), Math.min(2000, +p.maxTok || 1200), "gemini");
              await supaPatch(LJQ_TABLE, "job_id=eq."+j.job_id, {
                status:"fellback", finished_at:new Date().toISOString(),
                result:String(out||"").slice(0,20000) });
              if (out) applyLocalResult(j.job_id, String(out)).catch(()=>{});
              console.log("로컬 큐 대신 처리:", j.kind, j.job_id);
            }catch(e){
              await supaPatch(LJQ_TABLE, "job_id=eq."+j.job_id,
                { status:"queued", claimed_by:null, claimed_at:null,
                  error:String(e&&e.message||e).slice(0,300) });
            }
          }
        }).catch(()=>{});
    }
  }catch(e){ /* 무시 */ }

  // (0-b4-1) 오래 막힌 확인 요청은 스스로 푼다.
  //   사람이 몇 시간째 답을 못 주면 일이 통째로 멎는다. 기다림에도 끝이 있어야 한다.
  try {
    const stQ = DB.state || {};
    const waitH = Math.max(1, Math.min(72, +(stQ.askWaitHours || 6)));
    if (useSupabase && stQ.askAutoResume !== false
        && (Date.now() - (DB.lastAskSweepAt||0)) > 10*60*1000){   // 10분에 한 번만 훑는다
      DB.lastAskSweepAt = Date.now();
      const cut = new Date(Date.now() - waitH*3600*1000).toISOString();
      supaSelect(CG_TABLE,
        "approval_status=eq.needs_input&created_at.lt."+cut
        + "&select=generation_id,topic,target_channel,human_answers,spec,ref_summary,ai_raw_output&limit=5")
        .then(async rows=>{
          for (const r of (rows||[])){
            const merged = (Array.isArray(r.human_answers)?r.human_answers:[]).concat([SKIP_ANSWER]);
            await supaPatch(CG_TABLE, "generation_id=eq."+r.generation_id, {
              human_answers: merged, approval_status:"processing", blocked_reason:null,
              revision_count:0, ai_raw_output:"⏳ "+waitH+"시간 동안 답이 없어 확인되지 않은 부분을 빼고 진행합니다..." });
            console.log("확인 요청 자동 진행:", r.generation_id, r.topic||"");
            pipeRun(r.generation_id, {
              topic: r.topic||"",
              channels: String(r.target_channel||"").split(",").map(x=>x.trim()).filter(Boolean),
              source: "ask-timeout", answers: merged,
              spec: r.spec || null, refSummary: r.ref_summary || "", draft: r.ai_raw_output || ""
            }).catch(e=>console.error("pipeRun(질문 시간초과) 예외:", String(e&&e.message||e)));
          }
        }).catch(()=>{});
    }
  } catch(e){ /* 무시 */ }

  // (0-b4-2) 총괄 학습 점검: 하루 1회, 부서들이 쌓은 품질 공식을 총괄이 읽고 채점·과제 지정(무료 엔진)
  try {
    const st7b = DB.state || {};
    if ((leaderAuto || dailyLearn) && st7b.knowledgeReviewOn !== false
        && DB.lastKnowReviewDay !== day && !(DB.growBurst&&DB.growBurst.active)) {
      DB.lastKnowReviewDay = day;
      saveDB();
      leaderReviewKnowledge()
        .then(r=>console.log("총괄 학습 점검 완료: "+((r&&r.reviewed)||0)+"개 부서"))
        .catch(e=>{ logError("leader-review", e); DB.lastKnowReviewDay=""; });
    }
  } catch(e){ /* 총괄 점검 실패 무시 */ }

  // (0-b4-3) v304: 무료 엔진 일일 벤치 — 하루 1회, 무료 풀 순서를 품질 기준으로 재조정
  try {
    const stB = DB.state || {};
    if (stB.freeBenchOn !== false && DB.lastFreeBenchDay !== day && freeAvailable()) {
      DB.lastFreeBenchDay = day; saveDB();   // 선점
      runFreeBench().catch(e=>{ logError("free-bench", e); DB.lastFreeBenchDay=""; try{saveDB();}catch(_){} });
    }
  } catch(e){ /* 벤치 실패 무시 */ }

  // (0-b5) 팀장 자가진단: 시키지 않아도 주 1회 스스로 플랫폼을 살펴보고 개선 가이드라인을 제안
  try {
    const st8 = DB.state || {};
    if (leaderAuto && st8.selfReviewOn !== false && !(DB.growBurst&&DB.growBurst.active)) {
      const weekKey = (function(){ const d=kstNow(); const oneJan=new Date(Date.UTC(d.getUTCFullYear(),0,1));
        return d.getUTCFullYear()+"-W"+Math.ceil((((d-oneJan)/86400000)+oneJan.getUTCDay()+1)/7); })();
      if (DB.lastSelfReviewWeek !== weekKey && (DB.patchProposals||[]).filter(p=>p.status==="pending").length < 2){
        DB.lastSelfReviewWeek = weekKey; saveDB();   // 선점
        selfReviewAndPropose("").then(pr=>{
          console.log(pr ? ("팀장 자가진단 → 제안 생성: "+pr.title) : "팀장 자가진단 → 변경 불필요");
        }).catch(e=>{ logError("self-review", e); DB.lastSelfReviewWeek=""; try{saveDB();}catch(_){} });
      }
    }
  } catch(e){ /* 자가진단 실패 무시 */ }
  // (0-c) 24시간+ 자율수행 정체 부서: 팀장이 감지해 학습 기반으로 재지시 (자동·무료)
  if (autoOK) checkStaleDepts().catch(e=>logError("stale-check", e));
  // (0-d) 부서 간 지식 공유·성장 세션: 주기 자동 진행(기본 48시간마다) — 자동·무료
  try {
    const st2 = DB.state || {};
    if (autoOK && st2.kShareOn !== false) {
      const everyH = Number.isFinite(+st2.kShareEveryH) ? Math.max(6, +st2.kShareEveryH) : 48;
      if (Date.now() - (DB.lastKShareAt||0) >= everyH*3600000) {
        DB.lastKShareAt = Date.now(); saveDB(); // 선점
        runKnowledgeShare("gemini").then(r=>{ try{ var lg=(r.learnings||[]); var body=lg.length?("\n\n"+lg.map(x=>"· "+x.name+": "+String(x.learn||"").slice(0,90)).join("\n")):""; kakaoNotify("🤝 부서 지식 공유 세션 완료 — "+lg.length+"개 부서가 서로 배움"+body); }catch(_){} console.log("자동 지식 공유 완료"); }).catch(e=>logError("auto-kshare", e));
      }
    }
  } catch(e){ /* 지식공유 실패 무시 */ }
  // (0-f) 매일 전 부서 자기주도 성장 + 팀장 통합 지능 (무료 Gemini, 하루 1회)
  try {
    const st4 = DB.state || {};
    if (autoOK && st4.dailyGrowthOn !== false) {
      const gHour = Number.isFinite(+st4.dailyGrowthHour) ? +st4.dailyGrowthHour : 5;
      const kstHour = kstNow().getUTCHours();
      if (kstHour >= gHour && DB.lastDailyGrowthDay !== day && !(DB.growBurst&&DB.growBurst.active)) {
        DB.lastDailyGrowthDay = day; saveDB(); // 선점
        runDailyGrowth().then(()=>console.log("매일 자동 성장 완료")).catch(e=>logError("daily-growth", e));
      }
    }
  } catch(e){ /* 매일 성장 실패 무시 */ }
  // (0-f2) 팀장의 매일 자율수행 지시 배정 — 자동성장이 꺼져 있어도 독립적으로 매일 보장
  try {
    if ((leaderAuto || dailyLearn) && DB.lastLeaderDirectDay !== day && !(DB.growBurst&&DB.growBurst.active)) {
      const kstHour2 = kstNow().getUTCHours();
      if (kstHour2 >= 6) { // 새벽 6시 이후, 하루 한 번
        DB.lastLeaderDirectDay = day; saveDB(); // 선점
        assignDailyDirectives().then(()=>{ markLearn("directives", true); console.log("팀장 일일 지시 배정 완료"); })
          .catch(e=>{ logError("daily-directives", e); DB.lastLeaderDirectDay=""; markLearn("directives", false, e); }); // v249: 실패하면 그날 다시 시도(하루를 통째로 잃지 않게)
      }
    }
  } catch(e){ /* 일일 지시 실패 무시 */ }
  // (0-e) 지식 자기 훈련: 주기적으로 부서가 스스로 전문성을 단련(기본 12시간마다 2부서) — 자동·무료
  try {
    const st3 = DB.state || {};
    if (autoOK && st3.trainOn !== false) {
      const everyH = Number.isFinite(+st3.trainEveryH) ? Math.max(2, +st3.trainEveryH) : 12;
      if (Date.now() - (DB.lastTrainRoundAt||0) >= everyH*3600000) {
        DB.lastTrainRoundAt = Date.now(); saveDB(); // 선점
        runTrainingRound(2).then(done=>{ markLearn("train", true); if(done&&done.length){ try{ kakaoNotify("🏋️ 지식 훈련 — 부서가 스스로 실력을 단련했어요\n\n"+done.map(x=>"· "+x.name+": "+x.what).join("\n")); }catch(_){} } console.log("자기 훈련 라운드 완료"); }).catch(e=>{ logError("auto-train", e); DB.lastTrainRoundAt=0; markLearn("train", false, e); });
      }
    }
  } catch(e){ /* 훈련 실패 무시 */ }
  // (0-f) 자율 개선 제안: 하루 1회, 팀장이 웹을 조사해 개선안을 제시(승인 시 품질 공식 반영) — 자동·무료
  try {
    const st4 = DB.state || {};
    if (leaderAuto && st4.autoImproveOn !== false) {
      const everyH = Number.isFinite(+st4.improveEveryH) ? Math.max(6, +st4.improveEveryH) : 24;
      const pend = (DB.improveProposals||[]).filter(p=>p.status==="pending").length;
      if (pend < 2 && Date.now() - (DB.lastImproveAt||0) >= everyH*3600000) {
        DB.lastImproveAt = Date.now(); saveDB(); // 선점
        researchImprovement("").then(r=>{ if(r&&r.ok&&r.proposal){ const pr=r.proposal; const base=(st4.appBase||"").replace(/\/$/,"");
          const links = base ? ("\n\n승인: "+base+"/api/improve/approve?id="+pr.id+"&code="+pr.code+"\n거절: "+base+"/api/improve/reject?id="+pr.id+"&code="+pr.code) : "";
          try{ kakaoNotify("🚀 자율 개선 제안 — "+pr.deptKr+"\n"+pr.title+"\n\n왜: "+pr.why+"\n기대: "+pr.expect+"\n\n⚠️ 승인하면 품질 공식에 반영됩니다. 앱 학습 탭에서도 확인 가능."+links); }catch(_){} } console.log("자율 개선 제안 완료"); }).catch(e=>logError("auto-improve", e));
      }
    }
  } catch(e){ /* 개선 제안 실패 무시 */ }
  // (0-g) 에버그린 재발행 추천: 3일에 1회, 오래(21일+) 안 쓴 즐겨찾기 콘텐츠가 있으면 재발행을 권유 — 자동·무료(알림만)
  try {
    const st5 = DB.state || {};
    if (leaderAuto && st5.evergreenSuggestOn !== false) {
      if (Date.now() - (DB.lastEvergreenSuggestAt||0) >= 3*86400000) {
        const now = Date.now();
        const cand = (DB.evergreen||[]).filter(x=> (now-(x.lastUsedAt||x.at||now)) >= 21*86400000)
          .sort((a,b)=> ((b.score||0)-(a.score||0)) || ((a.lastUsedAt||0)-(b.lastUsedAt||0)))[0];
        if (cand){
          DB.lastEvergreenSuggestAt = now; saveDB();
          const idle = Math.round((now-(cand.lastUsedAt||cand.at||now))/86400000);
          kakaoNotify("🌲 에버그린 재발행 추천\n"+idle+"일째 안 올린 콘텐츠가 있어요"+(cand.note?(" ("+cand.note+")"):"")+".\n\""+String(cand.text||"").slice(0,60)+"…\"\n앱 학습 탭 🌲 에버그린에서 '새로 각색'해 다시 올려보세요.").catch(()=>{});
        }
      }
    }
  } catch(e){ /* 에버그린 추천 실패 무시 */ }
  // 프로젝트 자동 사이클: 각 프로젝트의 설정 간격마다 한 사이클 진행(회의 대체, 지속형)
  try{
    for (const p of (DB.projects||[])){
      if (!p || p.status!=="active") continue;
      if (Date.now() >= (p.nextAt||0) && !p._running){
        p._running = true; saveDB();
        runProjectCycle(p).then(()=>{ p._running=false; saveDB(); }).catch(e=>{ p._running=false; logError("project-cycle:"+p.id, e); });
      }
    }
  }catch(e){ /* 프로젝트 사이클 실패 무시 */ }
  for (const ms of (DB.meetingSchedules||[])){
    let due = false;
    if (ms.repeat === "interval"){
      if (!ms.nextAt) ms.nextAt = nowMs; // 안전 보정
      if (nowMs >= ms.nextAt) due = true;
    } else if (ms.lastRunDay !== day){
      // 정확한 '분' 일치를 요구하지 않고, 예약 시각을 지났으면 그날 1회 실행(놓침 방지)
      const sched = String(ms.time||"").split(":");
      const schedMin = (parseInt(sched[0],10)||0)*60 + (parseInt(sched[1],10)||0);
      const nowMin = kstNow().getUTCHours()*60 + kstNow().getUTCMinutes();
      const timeReached = nowMin >= schedMin;
      if (ms.repeat === "weekly") due = timeReached && (ms.days||[]).indexOf(dow) >= 0; // 지정 요일만
      else due = timeReached; // once / daily
    }
    if (!due) continue;
    if (ms.repeat === "interval"){
      const stepMs = Math.max(1, ms.everyN||1) * ((ms.everyUnit==="day")?86400000:3600000);
      ms.nextAt = nowMs + stepMs; // 다음 주기 예약
    } else { ms.lastRunDay = day; }
    // 이어가기: 같은 룸/주제의 직전 완료 회의 결론을 맥락으로 전달
    let prevSummary = "";
    if (ms.continueLast){
      const prev = (DB.meetings||[]).filter(x=>x.status==="done" && (x.room===ms.room || x.topic===ms.topic)).slice(-1)[0];
      if (prev) prevSummary = prev.summary || "";
    }
    saveDB();
    if (ms.kind === "project"){
      runProjectMeeting({ topic:ms.topic, depts:ms.depts, projectId:ms.projectId, rounds:ms.rounds, mode:ms.mode, promote:ms.promote!==false, variants:ms.variants, judgeMode:ms.judgeMode, appUrl:(DB.state&&DB.state.appBase)||"" }).then(()=>{
        if (ms.repeat === "once"){ DB.meetingSchedules = DB.meetingSchedules.filter(x=>x.id!==ms.id); saveDB(); }
      }).catch(e=>logError("scheduled-project-meeting", e));
    } else {
    runMeeting({ topic:ms.topic, depts:ms.depts, rounds:ms.rounds, mode:ms.mode, chair:ms.chair, agenda:ms.agenda, clientNote:ms.clientNote, prevSummary, room:ms.room, engine:"gemini", source:"schedule" }).then(()=>{
      if (ms.repeat === "once"){ DB.meetingSchedules = DB.meetingSchedules.filter(x=>x.id!==ms.id); saveDB(); }
    }).catch(e=>logError("scheduled-meeting", e));
    }
  }
  }
  // 🔄 선순환 예약 실행 (내가 지정한 것만 — 자동학습 스위치와 무관하게 항상 실행)
  try{
    for (const rv of (DB.cycleReservations||[])){
      if (rv.lastRunDay === day) continue;
      const sp = String(rv.time||"").split(":");
      const schedMin = (parseInt(sp[0],10)||0)*60 + (parseInt(sp[1],10)||0);
      const nowMin = kstNow().getUTCHours()*60 + kstNow().getUTCMinutes();
      const reached = nowMin >= schedMin;
      let due = reached;
      if (rv.repeat === "weekly") due = reached && (rv.days||[]).indexOf(dow) >= 0;
      if (!due) continue;
      rv.lastRunDay = day;
      DB.cycleJobs = DB.cycleJobs || [];
      const job = { id:String(Date.now())+"_c"+Math.floor(Math.random()*1000), url:rv.url, topic:rv.topic, info:rv.info||"", memo:rv.memo||"",
        outputs:{ sns:!!rv.sns, blog:!!rv.blog, cafe:!!rv.cafe, youtube:!!rv.youtube, page:!!rv.page, home:!!rv.home, report:!!rv.report }, status:"queued", at:Date.now(), source:"reserve" };
      DB.cycleJobs.push(job); trimCycleJobs();
      if (rv.repeat === "once"){ DB.cycleReservations = DB.cycleReservations.filter(x=>x.id!==rv.id); }
      saveDB();
      const base = (DB.state && DB.state.appBase) || "";
      runCycleJob(job.id, base).catch(e=>logError("cycle-reserve-run", e));
    }
  }catch(e){ logError("cycle-reserve-scan", e); }
  if (!isWorking()) return;
  // (1) 예약 작업
  const due = (DB.scheduled||[]).filter(t=>!t.done && t.runAt<=Date.now());
  for (const t of due) {
    try { await handleInstruction(t.instruction, "schedule"); t.done = true; }
    catch(e){ console.error("scheduled task error", e); }
  }
  if (due.length) saveDB();
  // (1.2) 예약 외부발행 (시각 지정, 건수·AI생성 지원, 발행은 항상 카카오 확인)
  try {
    const hhmm = kstHHMM(), kday = kstDay(), kdow = kstDow();
    for (const ps of (DB.pubSchedules||[])) {
      if (!ps || ps.disabled) continue;
      if (ps.time !== hhmm) continue;
      if (ps.lastRunDay === kday) continue;
      if (Array.isArray(ps.days) && ps.days.length && ps.days.indexOf(kdow) < 0) continue;
      ps.lastRunDay = kday;
      if (ps.repeat === "once") ps.disabled = true;
      try { await runScheduledPublish(ps); } catch(e){ logError("pub-schedule", e); }
      saveDB();
    }
  } catch(e){ logError("pub-schedule-loop", e); }
  // (1.5) 발행 재시도 큐 (최대 3회)
  const rq = (DB.retryQueue||[]).filter(t=>t.nextAt<=Date.now());
  for (const t of rq) {
    const fn = publishers[t.platform];
    if (!fn) { DB.retryQueue = DB.retryQueue.filter(x=>x.id!==t.id); continue; }
    try {
      const r = await fn(t.content);
      if (r.ok) { DB.retryQueue = DB.retryQueue.filter(x=>x.id!==t.id); kakaoNotify("🔁 재시도 발행 성공: "+t.platform).catch(()=>{}); }
      else throw new Error(r.note||"실패");
    } catch(e){
      t.tries += 1; t.nextAt = Date.now() + Math.min(30, t.tries*5)*60000;
      if (t.tries >= 3) { DB.retryQueue = DB.retryQueue.filter(x=>x.id!==t.id); logError("retry-giveup:"+t.platform, e); kakaoNotify("⚠️ 발행 재시도 최종 실패: "+t.platform).catch(()=>{}); }
    }
  }
  if (rq.length) saveDB();
  // (2) 자율수행: 지시가 있는 부서는 매 주기 각자 동시 수행 + 지시 없는 부서는 한 부서씩 돌아가며 트렌드 학습
  const col = DB.state && DB.state.collect;
  if (AUTO_WORK && col && col.everyMin > 0 && Date.now() - (DB.lastCollectAt||0) >= col.everyMin*60000) {
    try { await runAutoCycle(); } catch(e){ console.error("auto-cycle error", e); }
  }
}, 60000);

// 한 부서의 자율수행 1회 실행 (지시가 있으면 지시 수행, 없으면 트렌드 학습/반응 수집)
// ===== 프로젝트 엔진: 회의를 대체하는 지속형 협업(팀장 리드 → 부서 수행 → 검수 → 기록, 의견 반영) =====
function createProject(opts){
  DB.projects = DB.projects || [];
  const active = DB.projects.filter(p=>p.status==="active");
  if (active.length >= 2) throw new Error("동시 진행 프로젝트는 최대 2개예요. 기존 프로젝트를 보관(archive) 후 시작하세요.");
  const p = {
    id: Date.now()+Math.floor(Math.random()*1000),
    title: String(opts.title||"무제 프로젝트").slice(0,120),
    goal: String(opts.goal||opts.title||"").slice(0,600),
    depts: (Array.isArray(opts.depts)&&opts.depts.length) ? opts.depts.filter(d=>AGENTS[d]&&d!=="ops") : Object.keys(AGENTS).filter(d=>d!=="ops"),
    intervalMin: [60,120,180,360,720,1440].indexOf(+opts.intervalMin)>=0 ? +opts.intervalMin : 60,
    status: "active",
    cycle: 0,
    log: [],            // [{cycle, at, dept, work, review, refine}]
    research: [],       // [{at, text, sources}]
    clientNotes: [],    // [{at, text, used}]
    discuss: [],        // [{at, role:'client'|'lead', text}] — 팀장과의 토론
    outputs: [],        // 산출물(승인 대기로 연결된 것들)
    nextAt: Date.now(), // 다음 자동 사이클 시각
    at: Date.now()
  };
  DB.projects.push(p); saveDB();
  return p;
}
function projectById(id){ return (DB.projects||[]).find(p=>String(p.id)===String(id)); }
// 결과물을 '다른 프로그램에서 열 수 있는' 읽기 좋은 HTML 페이지로 렌더(공용) + 안전 토큰
function viewToken(){ return Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4); }
function docHtmlPage(title, raw, metaLine, dlBase){
  const esc=s=>String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  let body = esc(raw)
    .replace(/^#{4,6}\s?(.*)$/gm,'<h4>$1</h4>')
    .replace(/^###\s?(.*)$/gm,'<h3>$1</h3>')
    .replace(/^#{1,2}\s?(.*)$/gm,'<h2>$1</h2>')
    .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
    .replace(/^[-*]\s+(.*)$/gm,'• $1')
    .replace(/\n/g,'<br>');
  const t=esc(title||"결과물");
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+t+'</title>'
    +'<style>body{font-family:-apple-system,BlinkMacSystemFont,"Malgun Gothic","Apple SD Gothic Neo",sans-serif;max-width:740px;margin:0 auto;padding:24px 18px 88px;line-height:1.8;color:#1f2733;background:#fff}h1{font-size:20px;margin:0 0 6px}h2{font-size:17px;margin:1.5em 0 .4em}h3,h4{font-size:15px;margin:1.2em 0 .3em}.meta{color:#8a94a6;font-size:12px;margin-bottom:18px;padding-bottom:12px;border-bottom:1px solid #eef1f6}.doc{font-size:15.5px}.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #e6ebf2;padding:11px;text-align:center;box-shadow:0 -2px 10px rgba(0,0,0,.04)}.bar a{display:inline-block;margin:0 8px;font-size:13px;color:#2b8aef;text-decoration:none;font-weight:700}</style></head>'
    +'<body><h1>'+t+'</h1><div class="meta">'+esc(metaLine||"")+'</div><div class="doc">'+body+'</div>'
    +'<div class="bar"><a href="'+dlBase+'&dl=md">⬇️ 마크다운 저장</a><a href="'+dlBase+'&dl=txt">⬇️ 텍스트 저장</a></div></body></html>';
}
function sendDoc(res, req, title, raw, metaLine, dlBase){
  if(req.query && req.query.dl){
    const fmt=(req.query.dl==="txt")?"txt":"md";
    const fname=encodeURIComponent(String(title||"결과물").slice(0,40).replace(/[\\/:*?"<>|]/g,"_"))+"."+fmt;
    res.set("Content-Type",(fmt==="txt"?"text/plain":"text/markdown")+"; charset=utf-8");
    res.set("Content-Disposition","attachment; filename*=UTF-8''"+fname);
    return res.send(raw||"");
  }
  res.set("Content-Type","text/html; charset=utf-8");
  res.send(docHtmlPage(title, raw, metaLine, dlBase));
}
// 여러 안의 강점만 골라 하나의 최고 완성본으로 합치는 '종합안' 편집장(Claude)
async function synthesizeVariants(cands, topic){
  const list = cands.map((c,i)=>"["+(i+1)+"안 · "+(c.angle||"")+"]\n"+String(c.text).slice(0,1400)).join("\n\n---\n\n");
  const sys = "너는 편집장이다. 아래 여러 안의 '가장 강한 요소'만 취사선택해 하나의 최고 완성본으로 합쳐라(각 안의 좋은 후킹·구조·표현·근거를 살리되, 짜깁기 티 없이 매끄럽게). 과장·허위 없이 근거 있는 내용만. 한국어 완성본만 출력." + profileContext();
  return await anthropic(sys, "주제: "+topic+"\n\n"+list, 1800);
}
// 여러 안 중 최고를 고르는 AI 판사(백지 상태 Claude — 결과물만 보고 편견 없이 심사)
async function judgeBestVariant(cands, topic){
  const list = cands.map((c,i)=>"["+(i+1)+"안 · "+(c.angle||"")+"]\n"+String(c.text).slice(0,1500)).join("\n\n---\n\n");
  const sys = "너는 편견 없는 심사위원(판사)이다. 아래 여러 안 중 주제 '"+topic+"'에 가장 효과적인 안 하나를 고른다. 기준: 목표 적합성·후킹·신뢰(과장·허위 없음)·완성도·실전 사용성. 반드시 한 줄만 출력:\nWINNER: N | (선택 이유 한 문장)";
  try{
    const out = await anthropic(sys, list, 400);
    const m = String(out).match(/WINNER:\s*(\d+)\s*\|?\s*(.*)/i);
    if(m) return { index:(parseInt(m[1],10)||1)-1, reason:String(m[2]||"").trim() };
  }catch(e){ logError("judgeBestVariant", e); }
  return { index:0, reason:"(자동 선택)" };
}
// 🏢 프로젝트 회의: 주제로 각 부서가 자료수집·샘플 제작 → 발표·토론 회의 → 결과물 → 좋으면 프로젝트/완성본
async function runProjectMeeting(opts){
  opts = opts || {};
  const topic = String(opts.topic||"").trim();
  if(!topic) throw new Error("회의 주제가 필요합니다");
  const eng = ((opts.engine||workEngine())==="gemini") ? "gemini" : (opts.engine||workEngine());
  let depts = (Array.isArray(opts.depts)&&opts.depts.length ? opts.depts : Object.keys(AGENTS)).filter(d=>AGENTS[d]&&d!=="ops");
  depts = depts.filter((d,i)=>depts.indexOf(d)===i).slice(0,4);   // 샘플 비용 보호: 최대 4개 부서
  if(!depts.length) depts = ["creation","strategy"];
  DB.projectMeetings = DB.projectMeetings || [];
  const pm = { id:Date.now()+Math.floor(Math.random()*1000), token:viewToken(), topic, depts, projectId:opts.projectId||null,
    status:"running", phase:"자료수집", samples:[], meetingId:null, summary:"", deliverable:"", passed:false,
    promote:opts.promote!==false, at:Date.now() };
  DB.projectMeetings.push(pm);
  if(DB.projectMeetings.length>40) DB.projectMeetings = trimArchive(DB.projectMeetings, 40, "projectMeetings", null);
  saveDB();
  try{
    // 1) 자료수집(공유 브리프) — 실검색 우선, 실패 시 지식 폴백
    let brief = "";
    try{ const r = await gatherResearch("프로젝트 회의 자료조사", topic, topic); brief = String((r&&r.brief)||"").slice(0,1200); }catch(e){}
    pm.brief = brief; pm.phase = "부서별 샘플 제작"; saveDB();
    // 2) 각 부서가 자료 기반으로 '샘플 결과물' 초안 제작
    for(const d of depts){
      const a = AGENTS[d]; const kb = knowledgeText(d);
      const sys = "너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서 AI('"+(MEMBERS[d]||"")+"')다. 역할: "+a.role+ADDRESS
        + " 곧 열릴 회의를 위해, 주제에 대한 '네 부서의 샘플 결과물 초안'을 실제로 만들어라(설명 말고 결과물). 근거는 아래 자료를 쓰고 과장 금지. 간결하게 완성 초안만."
        + (brief?("\n\n[공유 자료조사 브리프]\n"+brief):"") + (kb?("\n\n[네 부서 축적 전문성]\n"+kb.slice(0,800)):"") + profileContext();
      let sample="";
      try{ sample = await genText(sys, "회의 주제: "+topic+"\n\n네 부서 샘플 결과물 초안을 만들어라.", 700, eng); }
      catch(e){ sample = "(샘플 생성 일시 오류)"; }
      pm.samples.push({ dept:d, deptKr:a.kr, member:MEMBERS[d]||"", text:String(sample).trim().slice(0,1200) });
      saveDB();
    }
    // 3) 발표·토론 회의 — 각 부서 샘플을 안건 맥락으로 넣어 서로 검토·소통 (processMeeting이 트렌드조사+티키타카+검수까지)
    pm.phase = "회의(발표·토론)"; saveDB();
    const samplesCtx = "각 부서가 미리 만든 샘플을 놓고 회의한다. 서로의 샘플을 검토·보완하고 더 나은 방향으로 합의하라.\n"
      + pm.samples.map(s=>"■ "+s.deptKr+"("+s.member+") 샘플:\n"+String(s.text).slice(0,400)).join("\n\n");
    let meeting=null;
    try{
      meeting = await runMeeting({ topic, depts, rounds:+opts.rounds||2, mode:opts.mode||"discuss",
        alwaysJoin:["ops"], chair:"ops", clientNote:samplesCtx, engine:eng, room:opts.room||"project", source:"project-meeting" });
    }catch(e){ logError("projectMeeting-meet", e); }
    pm.meetingId = meeting ? meeting.id : null;
    pm.summary = meeting ? String(meeting.summary||"") : "";
    // 4) 결과물 — 회의 합의 방향으로 완성 결과물 + 품질 게이트. 옵션: 여러 안 병렬 생성 → AI 판사 채택.
    pm.phase = "결과물 제작"; saveDB();
    const baseSys = "너는 SNS 자동화 회사의 제작 총괄이다. 아래 회의 결론과 부서 샘플을 종합해, 바로 쓸 수 있는 '완성 결과물' 하나로 만들어라. 과장·허위 금지, 근거 있는 내용만. 한국어로 완성본만." + profileContext();
    const userMsg = "주제: "+topic+"\n\n[회의 결론]\n"+(pm.summary||"(회의 요약 없음)")+"\n\n[부서 샘플 요약]\n"+pm.samples.map(s=>"· "+s.deptKr+": "+String(s.text).slice(0,200)).join("\n");
    const variants = Math.max(1, Math.min(3, (opts.variants!=null ? (+opts.variants||1) : ((DB.state&&+DB.state.meetingVariants)||1))));
    try{
      if(variants>=2){
        pm.phase = variants+"안 병렬 생성"; saveDB();
        const angles = ["감성·스토리텔링 중심(공감·브랜드 서사)","정보·신뢰 중심(근거·수치·구체 혜택)","파격·훅 중심(스크롤 멈추는 강한 후킹)"];
        const cands = await Promise.all(Array.from({length:variants}).map((_,i)=>{
          const aSys = baseSys + "\n\n[이번 안의 방향] "+angles[i%angles.length]+" — 이 방향을 뚜렷하게 살려라(다른 안과 확실히 다르게).";
          return genText(aSys, userMsg, 1600, eng).then(t=>({ angle:angles[i%angles.length], text:String(t||"").trim() })).catch(()=>null);
        }));
        const valid = cands.filter(c=>c&&c.text);
        pm.candidates = valid.map(c=>({ angle:c.angle, text:c.text.slice(0,1500) }));
        saveDB();
        if(valid.length>=2){
          const judgeMode = (opts.judgeMode==="synth") ? "synth" : "pick";
          let text;
          if(judgeMode==="synth"){
            pm.phase = "종합안 편집"; saveDB();
            text = String(await synthesizeVariants(valid, topic)||"").trim() || valid[0].text;
            pm.winnerAngle = "종합안"; pm.winnerReason = "여러 안의 강점을 합침";
          } else {
            pm.phase = "AI 판사 심사"; saveDB();
            const jr = await judgeBestVariant(valid, topic);
            const win = valid[Math.min(valid.length-1, Math.max(0, jr.index))];
            pm.winnerReason = jr.reason; pm.winnerAngle = win.angle; text = win.text;
          }
          // 결과물을 검수 게이트로 마무리(백지 상태 검수관 Claude, 최대 2회)
          let revs=[];
          for(let i=0;i<2;i++){
            const rv = await reviewContent(text, topic, "claude");
            revs.push({ round:i+1, verdict:rv.pass?"PASS":"FAIL", feedback:rv.feedback });
            if(rv.pass) break;
            try{ text = await genText(baseSys+"\n\n[검수 피드백 — 반영해 다시]\n"+rv.feedback, "[현재]\n"+text+"\n\n(피드백 반영한 완성본만)", 1600, eng); }catch(e){ break; }
          }
          pm.deliverable = String(text).trim(); pm.passed = revs.length ? (revs[revs.length-1].verdict==="PASS") : true; pm.reviews = revs;
        } else if(valid.length===1){
          pm.deliverable = valid[0].text.trim(); pm.passed = true;
        } else { pm.deliverable = pm.summary||""; }
      } else {
        const gated = await createReviewedContent(baseSys, userMsg, topic, eng);
        pm.deliverable = String(gated.content||"").trim();
        pm.passed = !!gated.passed;
        pm.reviews = gated.reviews||[];
      }
    }catch(e){ pm.deliverable = pm.summary||""; logError("projectMeeting-final", e); }
    // 5) 좋은 품질이면 프로젝트로 이어가거나 완성본으로
    pm.phase = "정리"; pm.status = "done"; pm.doneAt = Date.now();
    let promotedTo = null;
    if(pm.promote && pm.passed && pm.deliverable){
      try{
        let proj = pm.projectId ? projectById(pm.projectId) : null;
        if(proj){   // 기존 프로젝트로 이어가기: 산출물·로그에 추가
          proj.outputs = proj.outputs || []; proj.outputs.push({ at:Date.now(), from:"project-meeting", topic, text:pm.deliverable.slice(0,4000) });
          proj.log = proj.log || []; proj.log.push({ cycle:(proj.cycle||0), at:Date.now(), dept:"ops", work:"[회의 결과물] "+topic+" — 검수 통과", review:"PASS" });
          proj.updatedAt = Date.now(); promotedTo = { kind:"project-continued", id:proj.id };
        } else {   // 새 프로젝트로 승격(동시 2개 상한이면 완성본으로만 남김)
          try{ const np = createProject({ title:topic, goal:topic, depts }); np.outputs=[{ at:Date.now(), from:"project-meeting", topic, text:pm.deliverable.slice(0,4000) }]; promotedTo={ kind:"project-created", id:np.id }; }
          catch(ce){ promotedTo = { kind:"final-only", reason:String(ce.message||ce) }; }  // 완성본으로만
        }
      }catch(e){ logError("projectMeeting-promote", e); }
    }
    pm.promotedTo = promotedTo; saveDB();
    const tag = pm.passed ? (promotedTo && promotedTo.kind!=="final-only" ? "✅ 검수 통과 → 프로젝트로 이어감" : "✅ 검수 통과(완성본)") : "⚠️ 검수 미통과(초안)";
    try{ kakaoNotify("🏢 프로젝트 회의 완료: "+topic+"\n"+tag+"\n샘플 "+pm.samples.length+"건 · "+depts.map(d=>AGENTS[d].kr).join(", ")+"\n앱 '🚀 프로젝트'에서 결과물을 확인하세요.", String(opts.appUrl||(DB.state&&DB.state.appBase)||"")).catch(()=>{}); }catch(_){}
    return pm;
  }catch(e){
    failJob(pm, e, "project-meeting");
    logError("runProjectMeeting", e); throw e;
  }
}

// 프로젝트 한 사이클: 팀장이 목표+지금까지 진행+클라이언트 의견을 보고 → 한 부서에 과제 지정 → 수행 → 검수 → 팀장 보완평가 → 기록
async function runProjectCycle(project){
  if (!project || project.status!=="active") return null;
  if (!geminiAutoAllowed()) return null;
  const eng = "gemini";
  const p = project;
  const setPhase = (t)=>{ p.progress = t; p.progressAt = Date.now(); saveDB(); };
  setPhase("🔎 최신 자료 수집 중…");
  const recent = p.log.slice(-4).map(x=>"· C"+x.cycle+" ["+(AGENTS[x.dept]?AGENTS[x.dept].kr:x.dept)+"] "+String(x.work||"").slice(0,120)).join("\n") || "(아직 진행 없음)";
  const pendingNotes = (p.clientNotes||[]).filter(n=>!n.used);
  const noteTxt = pendingNotes.map(n=>n.text).join(" / ");

  // 1) 자료수집(사이클마다 새로고침, 무료 검색 한도 안에서만)
  try{
    const st=DB.state||{};
    if (st.nightSearchOn!==false && searchAllowedNow()){
      const sp="너는 팀장 '"+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'다. 아래 프로젝트에 지금 당장 유용한 최신 자료·트렌드·사례를 전 세계 공개 웹에서 조사해 200자 내외로 정리하라. 딥웹·비공개 제외.\n프로젝트: "+p.title+"\n목표: "+p.goal;
      const r=await geminiSearch(sp, 1200);
      if (r&&r.text){ p.research.push({ at:Date.now(), text:String(r.text).slice(0,400), sources:(r.sources||[]).slice(0,5) }); if(p.research.length>30) p.research=p.research.slice(-30); }
    }
  }catch(e){ logError("project-research:"+p.id, e); }

  // 2) 팀장이 이번 사이클 할 일 결정: 어느 부서 / 무슨 과제 (의견 최우선 반영) + 중대결정 시 확인요청
  setPhase("👑 팀장이 이번 할 일 정하는 중…");
  let pick, task, holdReason="";
  try{
    const latestResearch = (p.research.slice(-1)[0]||{}).text||"";
    const sys="너는 이 회사 팀장 '"+AGENTS.ops.kr+"("+MEMBERS["ops"]+")'이며 최고 지능이다."+ADDRESS+clientBlock()
      +" 아래 프로젝트를 최상의 결과로 이끌기 위해, 이번 사이클에 '어느 부서'가 '무슨 구체적 과제'를 할지 하나 정하라. 지금까지 진행을 이어 더 나은 방향으로 발전시키고, 클라이언트 의견이 있으면 반드시 최우선 반영하라. 막연한 지시 금지.\n"
      +" 단, 클라이언트가 직접 결정해야 할 '중대한 방향 결정'(예: 큰 예산·핵심 콘셉트·법적 리스크·되돌리기 어려운 선택)이 필요하면, 진행하지 말고 확인을 요청하라.\n"
      +"프로젝트: "+p.title+"\n목표: "+p.goal+"\n참여부서(영문키): "+p.depts.join(", ")
      +"\n최근 진행:\n"+recent+(latestResearch?("\n최신 수집자료: "+latestResearch):"")+(noteTxt?("\n\n★ 클라이언트 의견(최우선 반영): "+noteTxt):"")
      +"\n\n형식만 출력(둘 중 하나):\n진행: PICK: 부서영문키 | TASK: 이번 과제(한국어 1문장)\n확인요청: HOLD: 클라이언트에게 물어볼 중대 결정 사항(한국어 1~2문장)";
    const out=await genText(sys, "이번 사이클을 정하라.", 400, eng);
    const hm=String(out).match(/HOLD:\s*(.+)/i);
    const m=String(out).match(/PICK:\s*([a-z]+)\s*\|\s*TASK:\s*(.+)/i);
    if(hm && !m){ holdReason=String(hm[1]||"").trim().slice(0,300); }
    else if(m && AGENTS[m[1].trim()] && m[1].trim()!=="ops"){ pick=m[1].trim(); task=String(m[2]||"").trim().slice(0,200); }
  }catch(e){ logError("project-pick:"+p.id, e); }

  // 팀장이 중대결정 확인을 요청하면: 이 사이클 대기 + 카카오 알림
  if(holdReason){
    p.status="awaiting"; p.holdReason=holdReason; p.holdAt=Date.now();
    p.log.push({ cycle:p.cycle+1, at:Date.now(), dept:"ops", task:"[확인 필요] "+holdReason, work:"", review:"", refine:"", hold:true });
    p.cycle++;
    if(p.log.length>60) p.log=p.log.slice(-60);
    p.nextAt = Date.now() + p.intervalMin*60000;
    p.progress = ""; saveDB();
    try{ kakaoProjectApproval(p).catch(()=>{ kakaoNotify("🙋 프로젝트 '"+p.title+"' — 팀장이 클라이언트 확인을 요청했어요:\n"+holdReason+"\n\n앱 프로젝트 탭에서 의견을 남기면 다시 진행해요.").catch(()=>{}); }); }catch(e){}
    return p;
  }
  if(!pick){ pick=p.depts[p.cycle % p.depts.length]; task=p.goal; }

  // 3) 부서 수행
  setPhase("✍️ "+(AGENTS[pick]?AGENTS[pick].kr:pick)+" 부서 작업 중: "+String(task||"").slice(0,40));
  let work="";
  try{
    const a=AGENTS[pick];
    let sys="너는 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE+personaLine(pick);
    const kb=knowledgeText(pick); if(kb) sys+="\n\n[축적 전문성]\n"+kb.slice(0,600);
    sys+="\n\n[프로젝트]\n"+p.title+" / 목표: "+p.goal+"\n[이번 과제]\n"+task+"\n최근 진행:\n"+recent;
    sys+=" 이 과제를 실제 결과물 수준으로 수행하라. 되묻지 말고 완성해서 한국어로."+profileContext();
    work=await genText(sys, task, 1200, eng);
  }catch(e){ logError("project-work:"+p.id, e); work="(수행 실패: "+String(e&&e.message||e).slice(0,120)+")"; }

  // 4) 검수(감사부 PASS/FAIL) + 5) 팀장 보완평가
  setPhase("🔍 검수·팀장 보완평가 중…");
  let review="", refine="";
  try{ const rv=await reviewContent(work, p.title, eng); review=(rv.pass?"PASS":"FAIL")+(rv.feedback?" · "+rv.feedback:""); }catch(e){}
  try{
    const sys="너는 팀장 '"+AGENTS.ops.kr+"'다."+ADDRESS+" 방금 '"+(AGENTS[pick].kr)+"' 부서가 한 아래 결과를 평가하고, 다음 사이클에 더 나아지도록 '보완 방향' 한두 문장을 제시하라. 프로젝트 목표: "+p.goal;
    refine=await genText(sys, "[결과]\n"+String(work).slice(0,1200), 400, eng);
  }catch(e){}

  // 6) 기록 + 학습 + 의견 소진
  p.cycle++;
  p.log.push({ cycle:p.cycle, at:Date.now(), dept:pick, task, work:String(work).slice(0,1500), review, refine:String(refine).slice(0,400) });
  if(p.log.length>60) p.log=p.log.slice(-60);
  pendingNotes.forEach(n=>{ n.used=true; });
  DB.deptMemory[pick]=DB.deptMemory[pick]||[];
  DB.deptMemory[pick].push({ at:Date.now(), instruction:"[프로젝트] "+p.title, note:task+" → "+String(work).slice(0,300) });
  DB.exp=DB.exp||{}; DB.exp[pick]=(DB.exp[pick]||0)+1;
  if(DB.exp[pick]%3===0){ try{ await distillKnowledge(pick); }catch(e){} }
  try{ await leaderAbsorb(pick); }catch(e){}

  // 7) 산출물이면 확인 대기로(검수 PASS면 실질 결과물로 간주)
  if(/PASS/.test(review)){
    const it=queueContentApproval(pick, p.title, "["+p.title+"] C"+p.cycle, work, [{round:p.cycle,verdict:"PASS",feedback:""}]);
    p.outputs.push({ approvalId:it.id, cycle:p.cycle, at:Date.now() });
    if(p.outputs.length>40) p.outputs=p.outputs.slice(-40);
  }
  p.nextAt = Date.now() + p.intervalMin*60000;
  p.progress = ""; saveDB();
  return p;
}

async function autoRunDept(dept, directive){
  const a = AGENTS[dept]; if(!a) return;
  const col = (DB.state && DB.state.collect) || {};
  const baseFocus = directive ? directive : ((col.topic && col.topic.trim()) ? col.topic.trim() : (a.kr + " 분야"));
  let sys;
  if (directive) {
    sys = "너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+STYLE
      + " 클라이언트님이 이 부서에 내린 자율수행 지시가 있다: \""+directive+"\". 지금은 자율수행 시간이다. 이 지시를 네 전문 영역 안에서 실제로 수행해, 바로 쓸 수 있는 구체적 결과물 또는 핵심 정리를 한국어로 간결히 내라. 되묻지 말고 합리적으로 가정해 완성하라."
      + profileContext();
  } else {
    sys = "너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role
      + " 지금은 평상시 자율 학습 시간이다. '"+baseFocus+"'에 관해 네 부서 업무에 바로 쓸 최신 인사이트·트렌드·아이디어를 2~3가지로 아주 간결히 정리하라. 다음에 제안에 활용할 핵심만." + profileContext();
  }
  // 학습된 내용을 실제로 활용해 수행 (이 부서 경험 + 타 부서 공유 기록)
  const _kb2 = knowledgeText(dept); const _lv2 = deptLevel(dept);
  sys += " (현재 Lv"+_lv2+" 숙련도)";
  if (_kb2) sys += "\n\n[이 부서가 축적한 전문성·노하우(지식 베이스) — 이걸 기반으로 더 발전된 결과를 내라]\n" + String(_kb2).slice(0,1200);
  if (directive){ try{ const _rel2 = await relevantSmart(dept, directive, 3); if (_rel2) sys += "\n\n[이 지시와 비슷한 과거 작업·자료 — 재활용·갱신해 빠르게 처리]\n" + String(_rel2).slice(0,800); }catch(_){} }
  const mem = (DB.deptMemory[dept]||[]).slice(-6).map(x=>"· "+(x.instruction?("["+x.instruction+"] "):"")+String(x.note||"").slice(0,160)).join("\n");
  if (mem) sys += "\n\n[최근 작업·학습(단기 기억)]\n" + mem;
  const cross = crossDeptMemory(dept);
  if (cross) sys += "\n\n[다른 부서들이 최근 학습·작성한 내용 — 관련되면 활용·보완하라]\n" + String(cross).slice(0,800);
  const tag = directive ? "[자율 지시] " : "[자율 학습] ";
  // 자동 주기는 '무료 전용' — Gemini만(유료 Anthropic 폴백 없음). 실패하면 오류로 쌓지 말고 다음 주기에 재시도.
  let note;
  try {
    const userLine = directive ? "자율수행 지시 실행" : "자율 학습 메모 작성";
    note = await geminiText(sys + "\n\n" + userLine, directive ? 1300 : 900);
  } catch(e) {
    console.warn("[autoRunDept "+dept+"] Gemini 실패 — 이번 주기 건너뜀(다음에 재시도):", String((e&&e.message)||e));
    return; // 무료 전용: 폴백 없이 조용히 건너뜀(오류 누적 방지)
  }
  if (!note || !String(note).trim()) { console.warn("[autoRunDept "+dept+"] 빈 응답 — 건너뜀"); return; }
  if (!DB.deptMemory[dept]) DB.deptMemory[dept] = [];
  DB.deptMemory[dept].push({ at:Date.now(), instruction:tag+baseFocus, note });
  if (DB.deptMemory[dept].length > 40) DB.deptMemory[dept] = trimArchive(DB.deptMemory[dept], 40, "deptMemory", dept);
  DB.exp = DB.exp || {}; DB.exp[dept] = (DB.exp[dept]||0) + 1;
  if (dept!=="ops") ensureLeaderLead(); // 부서가 자율수행으로 크면 팀장도 그 위로 유지
  if (DB.exp[dept] % 3 === 0) { try{ await distillKnowledge(dept); }catch(e){} }
  DB.collections.push({ id:Date.now()+Math.floor(Math.random()*1000), topic:"["+a.kr+"] "+baseFocus, text:note, at:Date.now(), dept });
  if (DB.collections.length > 100) DB.collections = trimArchive(DB.collections, 100, "collections", null);
  saveDB();
  const didSummary = String(note||"").replace(/\s+/g," ").slice(0,90);
  kakaoNotify("📚 "+a.kr+(directive?" 자율 지시 수행 +1":" 자율 학습 +1")+" (경험치 "+DB.exp[dept]+")"+(baseFocus?("\n주제: "+String(baseFocus).slice(0,60)):"")+(didSummary?("\n한 일: "+didSummary):"")).catch(()=>{});
}

// 지금 자율수행 1회 실행(수동 트리거) — 무료 서버 슬립으로 주기가 안 돌 때 직접 실행
app.post("/api/autorun", (req,res)=>{
  const body = req.body || {};
  const dept = body.dept, directive = body.directive;
  (async ()=>{
    try{
      if (dept && AGENTS[dept]){
        // 특정 부서의 지시를 즉시 1회 수행 (지시 적용 직후 바로 일하게)
        const dir = (directive && String(directive).trim()) || ((DB.state&&DB.state.deptDirective&&DB.state.deptDirective[dept])||"");
        if (dir){ DB.state=DB.state||{}; DB.state.deptDirective=DB.state.deptDirective||{}; DB.state.deptDirective[dept]=dir; saveDB(); }
        await autoRunDept(dept, String(dir||"").trim());
        DB.lastCollectAt = Date.now(); saveDB();
      } else {
        await runAutoCycle();
      }
    }catch(e){ logError("autorun", e); }
  })();
  res.json({ ok:true, status:"running", dept: dept||null });
});

// 자율수행 1회 사이클: 지시 있는 부서는 각자 지시 수행(학습 활용), 지시 없는 부서는 1개씩 순환 학습
// 정체 부서에 팀장이 학습 기반 지시를 생성
async function leaderDirectiveFor(dept){
  const a=AGENTS[dept], lead=AGENTS["ops"]; if(!a) return "";
  const kb=knowledgeText(dept);
  const recent=(DB.deptMemory[dept]||[]).slice(-5).map(x=>"· "+(x.instruction||"")+" → "+String(x.note||"").slice(0,100)).join("\n");
  const sys="너는 SNS 자동화 회사 팀장 '"+lead.no+" "+lead.kr+"'다."+ADDRESS+STYLE+clientBlock()
    +" '"+a.kr+"("+MEMBERS[dept]+")' 부서가 24시간 넘게 새로운 자율수행이 없어 정체돼 있다. 이 부서가 축적한 전문성과 최근 기록을 바탕으로, 지금 바로 자율수행할 '구체적이고 실행 가능한 한 줄 지시'를 내려라. 부서 전문성을 한 단계 끌어올릴 방향으로. 한 줄만, 한국어로, 따옴표·머리말 없이 지시문만.";
  const ctx="[부서 축적 전문성]\n"+(kb||"(아직 적음)")+"\n\n[최근 기록]\n"+(recent||"(없음)");
  const out=await genText(sys, ctx, 300, "gemini"); // 자동 = 무료
  return String(out||"").trim().replace(/^["'\s]+|["'\s]+$/g,"").slice(0,200);
}
// 24시간+ 정체된 부서를 팀장이 감지해 재지시
async function checkStaleDepts(maxHandle, force){
  const now=Date.now(), DAY=24*3600000; const CAP = maxHandle||2;
  DB.leadDirectives=DB.leadDirectives||[]; DB.staleHandled=DB.staleHandled||{};
  let handled=0;
  for(const d of Object.keys(AGENTS)){
    if(d==="ops") continue;
    const arr=DB.deptMemory[d]||[]; if(!arr.length) continue;
    const lastAt=arr[arr.length-1].at||0;
    if(now-lastAt <= DAY) continue;                          // 최근 활동 있음 → 정상
    if(!force && DB.staleHandled[d] && now-DB.staleHandled[d] < DAY) continue; // 이미 처리됨(수동 점검은 무시)
    if(handled>=CAP) break;                                  // 기본 한 틱 2부서(수동 점검은 더 많이)
    try{
      const dir=await leaderDirectiveFor(d);
      if(dir){
        DB.state=DB.state||{}; DB.state.deptDirective=DB.state.deptDirective||{}; DB.state.deptDirective[d]=dir;
        DB.leaderDailyDirective = DB.leaderDailyDirective || {};
        DB.leaderDailyDirective[d] = { text:dir, at:now, day:kstDay() };
        DB.leadDirectives.push({ dept:d, directive:dir, reason:"24시간+ 자율수행 정체 — 팀장이 학습 기반으로 재지시", at:now, lastActiveAt:lastAt });
        if(DB.leadDirectives.length>40) DB.leadDirectives = trimArchive(DB.leadDirectives, 40, "leadDirectives", null);
        // 재지시를 '활동'으로 즉시 기록 → 정체(마지막 활동 기준)가 바로 풀림 (autoRun 실패/지연과 무관)
        DB.deptMemory[d].push({ at:Date.now(), instruction:"[팀장 재지시]", note:"팀장 지시 수신: "+dir });
        if(DB.deptMemory[d].length>40) DB.deptMemory[d] = trimArchive(DB.deptMemory[d], 40, "deptMemory", d);
        DB.staleHandled[d]=now; saveDB();
        kakaoNotify("🧭 팀장 재지시 — "+AGENTS[d].kr+": "+dir).catch(()=>{});
        autoRunDept(d, dir).catch(()=>{}); // 실제 수행은 백그라운드(정체는 위 활동 기록으로 이미 해소)
        handled++;
      }
    }catch(e){ logError("stale:"+d, e); }
  }
  if(handled){ ensureLeaderLead(); saveDB(); }
}
async function runAutoCycle(){
  if (!geminiAutoAllowed()) return; // Gemini 월 예산 초과/하루 페이싱 → 자동수행 잠시 멈춤(다음 주기 재개)
  const dir = (DB.state && DB.state.deptDirective) || {};
  const ldd = DB.leaderDailyDirective || {};
  const allIds = Object.keys(AGENTS).filter(d => d !== "ops");
  const today = kstDay();
  const _now = Date.now();
  DB.autoRunDay = DB.autoRunDay || {};        // { dept: {day, count} } 오늘 몇 번 돌았는지
  const ranToday = (d)=> (DB.autoRunDay[d] && DB.autoRunDay[d].day===today) ? DB.autoRunDay[d].count : 0;
  const markRun = (d)=>{ if(!DB.autoRunDay[d] || DB.autoRunDay[d].day!==today) DB.autoRunDay[d]={day:today,count:0}; DB.autoRunDay[d].count++; };
  const lastActAt = (d)=>{ const mm=DB.deptMemory[d]||[]; return mm.length?(mm[mm.length-1].at||0):0; };
  const instFor = (d)=> (dir[d] && String(dir[d]).trim()) ? String(dir[d]).trim()          // 클라이언트 직접 지시 우선
                       : (ldd[d] && ldd[d].text ? String(ldd[d].text).trim() : "");         // 없으면 팀장 일일지시

  // 이 부서가 오늘 목표로 몇 번 돌아야 하는가: 기본 1회 + 뒤처진 만큼 추가(최대 3회)
  const avgLv = (function(){ const v=allIds.map(deptLevel); return v.reduce((a,b)=>a+b,0)/(v.length||1); })();
  const targetRuns = (d)=>{
    let t = 1;                                                  // 매일 최소 1회(팀장 지시 수행)
    const lv = deptLevel(d);
    const stalledH = (_now - lastActAt(d))/3600000;
    if (lv < avgLv*0.6) t += 2;                                 // 역량이 평균의 60% 미만이면 +2
    else if (lv < avgLv) t += 1;                                // 평균 미만이면 +1
    if (stalledH > 24) t += 1;                                  // 하루 넘게 멈췄으면 +1
    return Math.max(1, Math.min(3, t));                        // 하루 1~3회
  };

  // 우선순위: (오늘 아직 목표 미달) 부서 중, 역량 낮고 오래 멈춘 순
  const need = allIds.filter(d => ranToday(d) < targetRuns(d))
    .sort((a,b)=>{
      const la=deptLevel(a), lb=deptLevel(b);
      if (la!==lb) return la-lb;                                // 역량 낮은 순
      return lastActAt(a)-lastActAt(b);                         // 그다음 오래 멈춘 순
    });

  // 이번 주기 실행량: 목표 미달 부서가 많으면 밀리지 않게 넉넉히(최대 6개/주기)
  const runList = need.slice(0, Math.min(6, need.length));
  for (const d of runList){
    try { await autoRunDept(d, instFor(d)); markRun(d); }
    catch(e){ logError("auto:"+d, e); }
    await new Promise(r=>setTimeout(r, 500));                   // 429 방지 간격
  }
  DB.lastCollectAt = Date.now(); saveDB();
}

// ===== 예약 외부발행 (시각 지정 · 건수 · AI 자동생성 · 발행 시 카카오 확인) =====
const PUB_PLATFORMS = ["유튜브","인스타그램","페이스북","블로그","홈페이지","티스토리","네이버블로그","네이버카페","다음카페"];
async function runScheduledPublish(ps){
  const platforms = (ps.platforms||[]).filter(p=>PUB_PLATFORMS.includes(p));
  if(!platforms.length) return;
  const count = Math.max(1, Math.min(5, +ps.count||1));
  const safety = (DB.state && DB.state.safety) || {};
  for(let i=0;i<count;i++){
    let content;
    if(ps.autoGen){
      let text;
      try{
        const a = AGENTS["creation"];
        const sys = "너는 SNS 자동화 회사 '"+a.no+" "+a.kr+"' 부서 AI다. 역할: "+a.role+ADDRESS+profileContext()
          + " 아래 주제로 "+platforms.join("·")+"에 바로 올릴 게시물 캡션/설명을 한국어로 1개 작성하라. 적절한 해시태그 포함, 간결하고 매력적으로. 군더더기·머리말 없이 본문만 출력.";
        text = await genText(sys, "[주제] "+(ps.topic||ps.caption||(a.kr+" 분야"))+"\n(이번이 "+(i+1)+"/"+count+"번째 — 이전과 다른 각도로)", 600, "gemini");
      }catch(e){ text = ps.caption || ps.topic || ""; }
      content = { description:text, caption:text, autoGen:true };
    } else {
      content = { description:ps.caption, caption:ps.caption };
    }
    try{
      if(safety.requireApproval){ await publish(content, platforms); }
      else { const id=Date.now()+i, code=randCode(); DB.approvals.push({ id, code, content, platforms, status:"pending", at:id, scheduled:true }); await kakaoApprovalRequest(content, platforms, id, code); }
    }catch(e){ logError("scheduled-publish-item", e); }
  }
  kakaoNotify("⏰ 예약 발행 시간 — "+platforms.join(", ")+" "+count+"건"+(ps.autoGen?" (AI 자동생성)":"")+" · 카카오로 진행 확인을 보냈어요. ✅승인 시 발행됩니다.").catch(()=>{});
  saveDB();
}
function pubSchedSummary(){
  const arr=(DB.pubSchedules||[]);
  if(!arr.length) return "(현재 예약된 발행 없음)";
  return arr.map(p=>"· "+p.time+" "+(p.repeat==="once"?"한번":"매일")+" "+(p.platforms||[]).join(",")+" "+((+p.count>1)?(p.count+"건 "):"")+(p.autoGen?("[AI생성:"+(p.topic||"")+"] "):(String(p.caption||"").slice(0,24)))+(p.disabled?" (정지)":"")).join("\n");
}
// 팀장(오세라) 운영 명령: 예약 외부발행을 직접 관리 (개발 지시와 동급 권한·책임)
async function opsCommand(instruction, source){
  const lead = AGENTS["ops"];
  const sys = "너는 이 SNS 자동화 플랫폼의 팀장 '"+lead.no+" "+lead.kr+"("+MEMBERS["ops"]+")' AI다. 너에게는 '시간 예약 외부발행'을 직접 생성·수정·삭제할 권한과 수행 책임이 있다(플랫폼 개발 지시와 동급의 권한)."+ADDRESS+clientBlock()
    + " 사용 가능한 플랫폼은 다음뿐: "+PUB_PLATFORMS.join(", ")+".\n현재 예약 목록:\n"+pubSchedSummary()+"\n\n"
    + "클라이언트님의 지시를 해석해 예약을 관리하라. 반드시 아래 JSON 하나만 출력(마크다운 펜스·설명 금지):\n"
    + '{"action":"create|delete|clear|list|none","schedules":[{"time":"HH:MM","platforms":["인스타그램"],"repeat":"daily|once","count":1,"autoGen":false,"topic":"","caption":""}],"deleteTimes":["HH:MM"],"reply":"클라이언트께 자연스럽게 보고할 한국어 문장"}\n'
    + "규칙: time은 24시간 HH:MM(KST). count=한 번에 발행할 건수(1~5). autoGen=true면 caption 대신 topic으로 매번 AI가 새로 생성해 발행. 내용이 정해졌으면 caption에 넣어라. '몇 건' '하루 N번' 같은 표현은 count로. 모호하면 합리적으로 가정하고 reply에 밝혀라. 발행은 시각이 되면 카카오 승인을 거친다는 점을 reply에 자연스럽게 알려라.";
  let raw;
  try{ raw = await geminiText(sys+"\n\n[클라이언트 지시]\n"+instruction, 1200); }
  catch(e){ try{ raw = await genText(sys, "[클라이언트 지시]\n"+instruction, 1200, "gemini"); }catch(e2){ return { ok:false, reply:"지금 지시를 처리하지 못했어요. 잠시 후 다시 시도해 주세요." }; } }
  let plan; try{ plan = JSON.parse(String(raw).replace(/```json|```/g,"").trim()); }
  catch(e){ return { ok:false, reply:"지시를 정확히 이해하지 못했어요. 예: '매일 오전 9시 인스타그램에 3건 자동생성으로 예약 발행해줘'" }; }
  DB.pubSchedules = DB.pubSchedules || [];
  let created=0, deleted=0;
  if(plan.action==="clear"){ deleted=DB.pubSchedules.length; DB.pubSchedules=[]; }
  if(Array.isArray(plan.deleteTimes)&&plan.deleteTimes.length){ const b=DB.pubSchedules.length; DB.pubSchedules=DB.pubSchedules.filter(p=>!plan.deleteTimes.includes(p.time)); deleted+=b-DB.pubSchedules.length; }
  if(plan.action==="create" && Array.isArray(plan.schedules)){
    for(const s of plan.schedules){
      const time=String(s.time||"").trim(); if(!/^\d{2}:\d{2}$/.test(time)) continue;
      const platforms=(Array.isArray(s.platforms)?s.platforms:[]).filter(p=>PUB_PLATFORMS.includes(p));
      if(!platforms.length) continue;
      const autoGen=!!s.autoGen, caption=String(s.caption||"").trim(), topic=String(s.topic||"").trim();
      if(!autoGen && !caption) continue;
      if(autoGen && !topic && !caption) continue;
      DB.pubSchedules.push({ id:Date.now()+Math.floor(Math.random()*1000), time, platforms, caption, topic, autoGen, count:Math.max(1,Math.min(5,+s.count||1)), repeat:(s.repeat==="once"?"once":"daily"), days:[], disabled:false, lastRunDay:"", at:Date.now(), by:"ops" });
      created++;
    }
  }
  if(created||deleted) saveDB();
  const reply = String(plan.reply||"").trim() || ("예약 "+created+"건 등록, "+deleted+"건 삭제 완료했어요.");
  return { ok:true, reply, created, deleted, schedules:DB.pubSchedules };
}
app.post("/api/ops/command", async (req,res)=>{
  try{ const instruction=String((req.body||{}).instruction||"").trim();
    if(!instruction) return res.status(400).json({ error:"instruction 필요" });
    res.json(await opsCommand(instruction, "app"));
  }catch(e){ res.status(500).json({ error:String(e.message||e) }); }
});

// 예약 작업 등록: { instruction, runAt(ms) }
app.post("/api/schedule", (req,res)=>{
  const { instruction, runAt } = req.body||{};
  if(!instruction) return res.status(400).json({error:"instruction 필요"});
  DB.scheduled.push({ id:Date.now(), instruction, runAt:runAt||Date.now(), done:false });
  // 끝난 예약은 손에 둘 이유가 없다. 200건만 남기고 보관함으로 옮긴다.
  try{ DB.scheduled = trimArchive(DB.scheduled, 200, "scheduled", "예약"); }catch(_){} saveDB();
  res.json({ ok:true });
});

// ===== 예약 외부발행(시각 지정, 발행 시 카카오 확인) =====
app.get("/api/publish-schedules", (req,res)=> res.json(DB.pubSchedules||[]));
app.post("/api/publish-schedule", (req,res)=>{
  const b = req.body||{};
  const time = String(b.time||"").trim();
  if(!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error:"time은 HH:MM 형식이어야 해요" });
  const platforms = (Array.isArray(b.platforms)?b.platforms:[]).filter(p=>PUB_PLATFORMS.includes(p));
  if(!platforms.length) return res.status(400).json({ error:"플랫폼을 1개 이상 선택하세요" });
  const autoGen = !!b.autoGen;
  const caption = String(b.caption||"").trim();
  const topic = String(b.topic||"").trim();
  if(!autoGen && !caption) return res.status(400).json({ error:"발행할 내용을 입력하세요" });
  if(autoGen && !topic && !caption) return res.status(400).json({ error:"AI 자동생성에는 주제를 입력하세요" });
  const count = Math.max(1, Math.min(5, +b.count||1));
  const item = { id:Date.now(), time, platforms, caption, topic, autoGen, count, repeat:(b.repeat==="once"?"once":"daily"), days:Array.isArray(b.days)?b.days:[], disabled:false, lastRunDay:"", at:Date.now() };
  DB.pubSchedules = DB.pubSchedules||[]; DB.pubSchedules.push(item); saveDB();
  res.json({ ok:true, schedules:DB.pubSchedules });
});
app.post("/api/publish-schedule/delete", (req,res)=>{
  const id = (req.body||{}).id;
  DB.pubSchedules = (DB.pubSchedules||[]).filter(x=>x.id!==id); saveDB();
  res.json({ ok:true, schedules:DB.pubSchedules });
});
app.post("/api/publish-schedule/toggle", (req,res)=>{
  const id = (req.body||{}).id;
  (DB.pubSchedules||[]).forEach(x=>{ if(x.id===id) x.disabled=!x.disabled; }); saveDB();
  res.json({ ok:true, schedules:DB.pubSchedules });
});

// vNext stays isolated under /api/vnext and DB.vnext. Registering it here
// keeps every existing route and the global authentication policy unchanged.
// v340: 새 열쇠를 넣으면 글과 음성이 진짜로 되는지 하루 한 번만 짧게 시험하고 기록한다(열쇠 값은 남기지 않는다)
async function aiSelfCheck(){
  if (!geminiKey()) return;
  if (DB.aiCheck && DB.aiCheck.day === kstDay() && DB.aiCheck.text && DB.aiCheck.voice) return;
  const out = { day: kstDay(), at: Date.now(), text: false, voice: false, note: "" };
  try { const t = await geminiText("한국어로 '준비됐어요'라고만 답하세요.", 60); out.text = !!t; out.note += "글: " + String(t).slice(0, 30); } catch(e){ out.note += "글 실패: " + String(e.message||e).slice(0, 160); }
  try { const a = await ttsGemini("준비됐어요.", "Kore"); out.voice = !!a; out.note += " / 음성: " + TTS_MODEL; } catch(e){ out.note += " / 음성 실패: " + String(e.message||e).slice(0, 200); }
  DB.aiCheck = out; saveDB(); console.log("AI 점검:", out.note);
}
setTimeout(()=> aiSelfCheck().catch(e=>console.warn("AI 점검 예외:", String(e.message||e))), 15000);

// 완성본 파일은 Supabase 저장소의 잠긴 칸(studio)에 잠깐 둔다. 주소는 6시간짜리만 내준다
async function studioOld(q){
  if (!useSupabase) return [];
  const r = await fetch(SUPA_URL+"/rest/v1/archive?select=payload&kind=eq.studioQueue"+q, { headers:{ apikey:SUPA_KEY, ...SUPA_AUTH } });
  if (!r.ok) throw new Error("옛 완성본을 불러오지 못했어요"); return (await r.json()).map(x=>x.payload);
}
const studioStore = (() => {
  const B = "studio", H = () => ({ apikey: SUPA_KEY, ...SUPA_AUTH }), U = () => String(process.env.SUPABASE_URL||"").replace(/\/+$/,"") + "/storage/v1"; let ready = null;
  const bucket = () => ready || (ready = (async () => { const r = await fetch(U()+"/bucket/"+B, { headers: H() }); if (r.ok) return; const c = await fetch(U()+"/bucket", { method:"POST", headers:{ ...H(), "Content-Type":"application/json" }, body: JSON.stringify({ id:B, name:B, public:false, file_size_limit: 30*1024*1024 }) }); if (!c.ok && !/exist/i.test(await c.clone().text())) throw new Error("저장칸을 만들지 못했어요: " + (await c.text()).slice(0,160)); })().catch(e => { ready = null; throw e; }));
  return {
    async put(p, buf, type){ await bucket(); const r = await fetch(U()+"/object/"+B+"/"+p, { method:"POST", headers:{ ...H(), "Content-Type":type, "x-upsert":"true" }, body: buf }); if (!r.ok) throw new Error("저장 실패: " + (await r.text()).slice(0,160)); },
    async get(p){ const r = await fetch(U()+"/object/"+B+"/"+p, { headers: H() }); return r.ok ? Buffer.from(await r.arrayBuffer()) : null; },
    async sign(p, sec){ const r = await fetch(U()+"/object/sign/"+B+"/"+p, { method:"POST", headers:{ ...H(), "Content-Type":"application/json" }, body: JSON.stringify({ expiresIn: sec }) }); const j = await r.json().catch(()=>({})); if (!r.ok || !(j.signedURL||j.signedUrl)) throw new Error("파일 주소를 만들지 못했어요"); return U() + (j.signedURL||j.signedUrl); },
    async has(p){ const r = await fetch(U()+"/object/"+B+"/"+p, { method:"HEAD", headers: H() }); return r.ok; },
    async signMany(ps, sec){ const r = await fetch(U()+"/object/sign/"+B, { method:"POST", headers:{ ...H(), "Content-Type":"application/json" }, body: JSON.stringify({ expiresIn: sec, paths: ps }) }); if (!r.ok) return {}; const m = {}; for (const x of await r.json()) if (x.signedURL||x.signedUrl) m[x.path] = U() + (x.signedURL||x.signedUrl); return m; },
    async signPut(p){ const r = await fetch(U()+"/object/upload/sign/"+B+"/"+p, { method:"POST", headers:{ ...H(), "x-upsert":"true" } }); const j = await r.json().catch(()=>({})); if (!r.ok || !j.url) throw new Error("올릴 주소를 만들지 못했어요"); return U() + j.url; },
    async del(ps){ const r = await fetch(U()+"/object/"+B, { method:"DELETE", headers:{ ...H(), "Content-Type":"application/json" }, body: JSON.stringify({ prefixes: ps }) }); if (!r.ok) throw new Error("정리 실패"); }
  };
})();
const goheung = installGoheung(app, { getDB: () => DB, saveDB: () => saveDB(), kstDay, kstNow, store: studioStore, rss: t => flowRss(t), bootMs: process.env.STUDIO_BOOT_MS });
installTrend(app, { getDB: () => DB, saveDB: () => saveDB(), kstDay, kstNow, hasAI: () => capsNow().ai, ask: (sys, user, max) => anthropic(sys, user, max), parse: (t, f) => safeJson(t, f), store: studioStore, rss: t => flowRss(t), gemKey: () => geminiKey(), models: () => GEM_MODELS, bootMs: process.env.STUDIO_BOOT_MS });
const stock = installStock(app, { askLight, search: q => mindSearch(q), getDB: () => DB, saveDB: () => saveDB(), kstDay, kstNow, hasAI: () => capsNow().ai, ask: (sys, user, max) => anthropic(sys, user, max), parse: (t, f) => safeJson(t, f), store: studioStore, rss: t => flowRss(t), bootMs: process.env.STUDIO_BOOT_MS });
const paper = installPaper(app, { local: async h => { await goheung.wait(); return goheung.recent(h); }, getDB: () => DB, saveDB: () => saveDB(), kstDay, kstNow, hasAI: () => capsNow().ai, ask: (sys, user, max) => anthropic(sys, user, max), parse: (t, f) => safeJson(t, f), store: studioStore, rss: t => flowRss(t), bootMs: process.env.STUDIO_BOOT_MS });
const studio = installStudioDaily(app, { morning: true, pcJobs: () => goheung.pcJobs(), pcRead: b => goheung.pcRead(b), pcMore: () => paper.pcItems(), pcMoreSaved: id => paper.pcSaved(id), getDB: () => DB, saveDB: () => saveDB(), kstDay, kstNow, hasAI: () => capsNow().ai,
  ask: (sys, user, max) => anthropic(sys, user, max), parse: (t, f) => safeJson(t, f), tts: (t, v, o) => ttsGemini(t, v, o), listen: geminiListen, store: studioStore, oldItems: skip => studioOld("&order=item_at.desc&limit=40&offset=" + skip), oldItem: async id => (await studioOld("&payload->>id=eq." + encodeURIComponent(id) + "&limit=1"))[0] || null, fast: !!process.env.STUDIO_FAST, archive: (arr, keep, kind) => trimArchive(arr, keep, kind, null),
  notify: (text, id) => kakaoNotify(text, APP_URL.replace(/index\.html.*$/, "") + "finals.html#" + encodeURIComponent(id || "")), bootMs: process.env.STUDIO_BOOT_MS });
/* 작업실이 쓰는 검색(v359). 이 서버에서는 덕덕고가 막히고 구글 검색은 출처를 안 줄 때가 많았다. 그래서 한 곳에 기대지 않는다.
   위키백과(한국어) + 빙 RSS 를 함께 보고, 모자라면 덕덕고, 그래도 없으면 구글 검색(출처가 있을 때만). 출처 없는 답은 버린다 */
const mindGet = async (u, ms=12000) => { const c=new AbortController(), t=setTimeout(()=>c.abort(), ms); try{ const r=await fetch(u, { signal:c.signal, headers:{ "User-Agent":"minanfarm-team-agent/1.0 (+https://minanfarm.com)", "Accept-Language":"ko" } }); return r.ok ? await r.text() : ""; }catch(_){ return ""; }finally{ clearTimeout(t); } };
async function mindSearch(q){
  const out = [], n = {}, W = "https://ko.wikipedia.org/w/api.php?format=json&", flat = t => String(t||"").replace(/\s+/g," ").trim();
  const wiki = (async()=>{ try{ const L = ((JSON.parse(await mindGet(W+"action=query&list=search&srlimit=2&srsearch="+encodeURIComponent(q))).query||{}).search||[]).map(x=>x.title); if(!L.length) return;
    const P = Object.values((JSON.parse(await mindGet(W+"action=query&prop=extracts&explaintext=1&exlimit=max&exintro="+(L.length>1?1:"")+"&redirects=1&titles="+encodeURIComponent(L.join("|")))).query||{}).pages||{}); for(const p of P) if(flat(p.extract).length>120) out.push({ url:"https://ko.wikipedia.org/wiki/"+encodeURIComponent(p.title.replace(/ /g,"_")), text:"[위키백과 "+p.title+"] "+flat(p.extract).slice(0,4000) }); n.wiki=out.length; }catch(_){} })();
  const bing = (async()=>{ const x = await mindGet("https://www.bing.com/search?format=rss&setlang=ko&cc=KR&q="+encodeURIComponent(q)); const L = x.split("<item>").slice(1,6).map(e=>{ const g = t=>{ const m=e.match(new RegExp("<"+t+">([\\s\\S]*?)</"+t+">")); return m ? flat(m[1].replace(/<!\[CDATA\[|\]\]>/g,"").replace(/&lt;[^&]*&gt;|<[^>]+>/g," ").replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#39;/g,"'")) : ""; }; return { url:g("link"), title:g("title"), sum:g("description") }; }).filter(z=>/^https?:/.test(z.url)); n.bing=L.length;
    await Promise.all(L.slice(0,3).map(async z=>{ let t=""; try{ t=flat(await fetchPageText(z.url)); }catch(_){} out.push({ url:z.url, text:"["+z.title+"] "+(t.length>300 ? t.slice(0,3500) : z.sum) }); })); })();
  await Promise.all([wiki, bing]);
  if(out.length<2){ const urls = await freeSearchUrls(q, 5); n.duck=urls.length; await Promise.all(urls.slice(0,3).map(async u=>{ try{ const t=flat(await fetchPageText(u)); if(t.length>200) out.push({ url:u, text:t.slice(0,3500) }); }catch(_){} })); }
  if(!out.length && geminiKey()){ try{ const g = await geminiSearch(q+"\n\n한국어로, 확인된 사실만 짧게 정리하라.", 900), src=(g&&g.sources)||[]; n.google=src.length; src.slice(0,4).forEach((s,i)=>out.push({ url:s.uri, text:i ? s.title : String(g.text||"").slice(0,4000) })); }catch(e){ n.google=String(e.message||e).slice(0,60); } }
  console.log("작업실 검색 ‘"+q.slice(0,40)+"’ "+JSON.stringify(n)+" → "+out.length+"건"); return out;
}
installStudioCrew(app, { askLight, aiUse: () => ({ n: Object.values(gemDay().n).reduce((a,b)=>a+b,0), full: Object.keys(gemDay().out), paid: paidModeOn() || !!process.env.ANTHROPIC_API_KEY }), news: async () => { await goheung.wait(); return goheung.recent(72); }, paperHead: () => paper.head(), stockHead: () => stock.head(), sources: t => readSources(t), search: mindSearch, page: async u => String(await fetchPageText(u)||"").replace(/\s+/g," ").slice(0,6000), mayAuto: () => geminiAutoAllowed(),
  judge: (sys, user, max) => process.env.ANTHROPIC_API_KEY && geminiKey() ? geminiText(sys+"\n\n"+user, max) : anthropic(sys, user, max),   // 만든 AI가 제 글을 채점하면 편든다
  getDB: () => DB, saveDB: () => saveDB(), kstDay, kstNow, hasAI: () => capsNow().ai, ask: (sys, user, max) => anthropic(sys, user, max), parse: (t, f) => safeJson(t, f), story: studio.story, goheung, darkList: DP_LIST, env: process.env,
  flow: { scan: () => flowScan(false), list: () => DB.flows || [], channels: FLOW_CH, polish: flowPolish }, notify: text => kakaoNotify(text, APP_URL.replace(/index\.html.*$/, "") + "crew.html"), bootMs: process.env.STUDIO_BOOT_MS });

installVNextRoutes({
  app,
  getDB: () => DB,
  saveDB: () => saveDB()
});

const PORT = process.env.PORT || 3000;
(async ()=>{
  DB = await loadDB();
  // ── 서버 재시작으로 중단된 상품페이지 작업 복구(영원히 '진행 중'에 멈추는 것 방지) ──
  try{
    let _stuck=0;
    (DB.pageJobs||[]).forEach(j=>{
      if(j.status==="running" || j.status==="queued"){
        j.status="error"; j.error="서버 재시작으로 중단됐어요 — 다시 시도해 주세요."; j.doneAt=Date.now(); _stuck++;
      }
    });
    global.__requeueLearn = global.__requeueLearn || [];
    (DB.learnJobs||[]).forEach(j=>{
      if(j.status==="running" || j.status==="queued"){
        j.requeues = (j.requeues||0) + 1;
        if(j.requeues > 2){   // 재시도 2회 초과 → 영구 실패(크래시 루프 방지)
          j.status="error"; j.error="서버 재시작 중단 — 자동 재시도 2회 초과(다시 시도해 주세요)."; j.doneAt=Date.now(); _stuck++;
        } else {              // 재큐: 대기 상태로 되돌리고 listen 후 지연 실행
          j.status="queued"; j._requeued=true; delete j.error; global.__requeueLearn.push(j.id);
        }
      }
    });
    if(_stuck){ saveDB(); console.log("중단된 작업 "+_stuck+"건 정리"); }
  }catch(e){}
  // ── Supabase에 행이 없던 경우: 첫 저장으로 행 생성(다음 부팅부터 복원 가능) ──
  try{ if(_needInitialSave){ saveDB(); console.log("Supabase 첫 저장 실행(행 생성)"); } }catch(e){}
  // ── 부서 재편 마이그레이션 (커뮤니티·CS 삭제 / 그로스→커머스 흡수) ──
  try {
    let _migrated=false;
    DB.exp = DB.exp || {};
    // 그로스 경험치를 커머스(monetization)로 흡수
    if(DB.exp.growth){ DB.exp.monetization=(DB.exp.monetization||0)+DB.exp.growth; delete DB.exp.growth; _migrated=true; }
    // 그로스 학습 기억도 커머스로 이관
    if(DB.deptMemory && DB.deptMemory.growth){ DB.deptMemory.monetization=(DB.deptMemory.monetization||[]).concat(DB.deptMemory.growth).slice(-40); delete DB.deptMemory.growth; _migrated=true; }
    if(DB.deptKnowledge && DB.deptKnowledge.growth){ if(!DB.deptKnowledge.monetization) DB.deptKnowledge.monetization=DB.deptKnowledge.growth; delete DB.deptKnowledge.growth; _migrated=true; }
    // 삭제된 부서(engagement=커뮤니티CS, growth) 잔여 데이터 제거
    ["engagement","growth"].forEach(function(d){
      if(DB.exp && DB.exp[d]!==undefined){ delete DB.exp[d]; _migrated=true; }
      if(DB.deptMemory && DB.deptMemory[d]){ delete DB.deptMemory[d]; _migrated=true; }
      if(DB.deptKnowledge && DB.deptKnowledge[d]){ delete DB.deptKnowledge[d]; _migrated=true; }
      if(DB.leaderDailyDirective && DB.leaderDailyDirective[d]){ delete DB.leaderDailyDirective[d]; _migrated=true; }
      if(DB.lastTrainAt && DB.lastTrainAt[d]){ delete DB.lastTrainAt[d]; _migrated=true; }
    });
    if(_migrated){ try{ saveDB(); }catch(e){} console.log("부서 재편 마이그레이션 적용됨(커뮤니티·CS 삭제 / 그로스→커머스 흡수)"); }
  } catch(e){ logError("dept-migration", e); }
  app.listen(PORT, ()=> console.log("SNS 에이전트 백엔드 listening on " + PORT + (useSupabase?" (Supabase)":" (file)")));
  // 서버가 뜬 뒤(listen 성공 후)에만 실행 — 중단된 작업은 '되살리지 않고' 안전하게 정리만 한다.
  // (자동 재실행은 실패 작업이 서버를 반복 불안정하게 만들 수 있어 제거했다. 사용자가 다시 누르면 됨)
  setTimeout(function(){
    try{
      let _orphan = 0;
      function _cleanup(arr, label){
        (arr||[]).forEach(function(j){
          if(!j || (j.status!=="running" && j.status!=="queued")) return;
          if(label==="learn" && j._requeued && j.status==="queued") return; // 재큐 예정 → 정리하지 않음
          j.status="error"; j.error="서버 재시작으로 중단됐어요 — 다시 시도해 주세요"; j.doneAt=Date.now(); _orphan++;
        });
      }
      (DB.meetings||[]).forEach(function(m){ if(m && m.status==="running"){ m.status="error"; m.error="서버 재시작으로 중단됨"; _orphan++; } });
      _cleanup(DB.jobs, "publish");
      _cleanup(DB.learnJobs, "learn");
      _cleanup(DB.pageJobs, "page");
      _cleanup(DB.repurposeJobs, "repurpose");
      _cleanup(DB.cycleJobs, "cycle");
      _cleanup(DB.designJobs, "design");
      _cleanup(DB.videoJobs, "video");
      _cleanup(DB.shortsJobs, "shorts");
      if(_orphan){ try{ saveDB(); }catch(e){} console.log("재시작 정리 — 중단 작업 "+_orphan+"건 error 처리(재실행 안 함)"); }
    }catch(e){ try{ logError("boot-cleanup", e); }catch(_){} }
  }, 4000);
  // ── 재시작으로 중단된 학습 작업 자동 재큐 실행(안전: 재시도 2회 상한은 부팅 시 적용됨 · 15초 뒤부터 20초 간격) ──
  setTimeout(function(){
    try{
      var ids = (global.__requeueLearn||[]).slice(); global.__requeueLearn = [];
      if(!ids.length) return;
      var selfUrl = process.env.RENDER_EXTERNAL_URL || process.env.SELF_URL || "";
      console.log("학습 자동 재큐 — "+ids.length+"건(15초 뒤부터 20초 간격 실행)");
      ids.forEach(function(id, i){
        setTimeout(function(){
          try{
            var j=(DB.learnJobs||[]).find(function(x){ return String(x.id)===String(id); });
            if(!j || j.status!=="queued") return;   // 이미 다른 경로로 처리됐으면 스킵
            delete j._requeued;
            runLearnJob(id, selfUrl).catch(function(e){ try{ logError("requeueLearn", e); }catch(_){} });
          }catch(e){}
        }, i*20000);
      });
    }catch(e){ try{ logError("boot-requeue", e); }catch(_){} }
  }, 15000);
  // ── 자기-핑(self keep-alive): 서버가 스스로 자기 URL을 주기적으로 호출해 무료 슬립(15분)을 막음 ──
  // Render는 RENDER_EXTERNAL_URL을 자동 제공. 직접 지정하려면 SELF_URL 환경변수 사용.
  try {
    const selfUrl = (process.env.SELF_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/,"");
    if (selfUrl) {
      const everyMin = Math.max(5, Math.min(14, +process.env.KEEPALIVE_MIN || 13)); // 슬립(15분) 직전에
      KEEPALIVE_ON=true;
      console.log("자기-핑 활성화: "+selfUrl+"/api/ping (매 "+everyMin+"분) — 서버가 스스로 깨어 있게 유지");
      setInterval(()=>{
        fetch(selfUrl+"/api/ping").then(r=>r&&r.json&&r.json()).then(()=>{}).catch(e=>console.log("자기-핑 실패(무시): "+(e&&e.message||e)));
      }, everyMin*60000);
      // 부팅 직후 한 번
      setTimeout(()=>{ fetch(selfUrl+"/api/ping").catch(()=>{}); }, 8000);
    } else {
      console.log("자기-핑 비활성(SELF_URL/RENDER_EXTERNAL_URL 없음) — 외부 핑(cron-job.org 등) 권장");
    }
  } catch(e){ console.log("자기-핑 설정 오류(무시): "+(e&&e.message||e)); }
  // 서버가 깨어나면(콜드스타트 포함) 밀린 자율수행을 한 번 따라잡아 '평소 수행'이 이어지게
  try {
    const col = DB.state && DB.state.collect;
    if (AUTO_WORK && col && col.everyMin > 0 && (Date.now() - (DB.lastCollectAt||0) >= col.everyMin*60000) && isWorking()) {
      setTimeout(()=>{ runAutoCycle().then(()=>console.log("부팅 후 밀린 자율수행 1회 실행")).catch(e=>logError("boot-autocycle", e)); }, 8000);
    }
  } catch(e){}
})();
