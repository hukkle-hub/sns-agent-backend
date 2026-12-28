/* 말맞춤 완성 영상 만들기 (v341) — 서버와 따로 도는 작은 프로그램. 쓰는 법: node kn-render.mjs job.json
   무료 서버(CPU 0.1, 메모리 512MB)에서도 끝나도록 움직이지 않는 그림은 한 번만 그리고, 한 장씩 바로 ffmpeg로 넘긴다. */
import fs from "node:fs"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { createRequire } from "node:module"; import { fileURLToPath } from "node:url";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
const HERE = path.dirname(fileURLToPath(import.meta.url)), A = f => path.join(HERE, "assets", f);
const FF = process.env.FFMPEG || path.join(path.dirname(createRequire(import.meta.url).resolve("@ffmpeg-installer/linux-x64/package.json")), "ffmpeg");
for (const [f, n] of [["Pretendard-Bold.otf","P7"],["Pretendard-ExtraBold.otf","P8"],["Pretendard-Black.otf","P9"]]) GlobalFonts.registerFromPath(A(f), n);
const F = (w, px) => px + "px P" + w;
const THEMES = {
  navy:  { a:"#031126", b:"#04142b", c:"#020e20", box:"#10294a", cream:"#f7f0df", gold:"#d9ad59", bar:"#ef6d61", ink:"#101c30", brown:"#7d5d25" },
  green: { a:"#0b1d16", b:"#14382b", c:"#0c211a", box:"#1b4636", cream:"#f5f2e4", gold:"#e0b85c", bar:"#f08a4b", ink:"#10251d", brown:"#6e5a24" },
  wine:  { a:"#230a14", b:"#471527", c:"#2a0d18", box:"#5a1d33", cream:"#fbf1ea", gold:"#e2b46c", bar:"#f2846f", ink:"#2b0f1a", brown:"#85562c" },
  black: { a:"#0c0c0c", b:"#1d1d1d", c:"#101010", box:"#2a2a2a", cream:"#ffffff", gold:"#f6c945", bar:"#f6c945", ink:"#141414", brown:"#6b5600" }
};
const W = 540, H = 960, SR = 48000, DUR = 15, CUT = [0, 4, 7, 10, 15];
const clean = s => String(s || "").replace(/\s+/g, " ").trim();

// 낱말 단위로 줄을 나누고, 줄 길이를 고르게 맞춘다. 안 들어가면 글자를 줄인다
function wrap(ctx, text, max){
  const words = clean(text).split(" "), lim = m => { const L = []; let l = ""; for (const w of words){ const n = l ? l + " " + w : w; if (l && ctx.measureText(n).width > m){ L.push(l); l = w; } else l = n; } if (l) L.push(l); return L; };
  let best = lim(max); const n = best.length;
  if (n > 1) for (let m = max; m > max * .5; m -= 8){ const t = lim(m); if (t.length !== n || t.some(x => ctx.measureText(x).width > max)) break; best = t; }
  return best;
}
function block(ctx, text, o){   // o: weight,size,min,max(폭),lines,x,cy(가운데 높이),lh
  let s = o.size, L;
  for (;; s -= 1){ ctx.font = F(o.weight, s); L = wrap(ctx, text, o.max); if ((L.length <= o.lines && L.every(l => ctx.measureText(l).width <= o.max) && L.length * s * o.lh <= (o.hmax || 1e9)) || s <= (o.min || 14)) break; }
  const lh = s * o.lh, y0 = o.cy - (L.length - 1) * lh / 2 + s * .35; ctx.textAlign = "center"; L.forEach((l, i) => ctx.fillText(l, o.x, y0 + i * lh)); return { size: s, lines: L.length };
}
const box = (ctx, x, y, w, h, r, fill, stroke) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); if (fill){ ctx.fillStyle = fill; ctx.fill(); } if (stroke){ ctx.strokeStyle = stroke; ctx.stroke(); } };

/* 채널에 올라간 원본(금세/금새, 며칠/몇일)과 같은 화면. 0~4초 물음, 4~7초 3·2·1, 7~10초 정답, 10~15초 기억법.
   원본에서 진행자에 가려지던 글과 깨진 화살표만 바로잡았다 */
export const blank = t => { const a = clean(t.answer), r = clean(t.right); return a && r.includes(a) ? r.replace(a, "___") : clean(t.scene); };
export function layer(ctx, t, o, phase, remain){   // 움직이지 않는 것 전부
  const T = THEMES[o.theme] || THEMES.navy, z = o.scale || 1, g = ctx.createLinearGradient(0, 0, W, H), heads = o.heads || [], opt = String(t.key || "").split("/").map(clean), ai = Math.max(0, opt.indexOf(clean(t.answer))), wrong = opt.find(x => x !== clean(t.answer)) || "", C = 270;
  g.addColorStop(0, T.a); g.addColorStop(.62, T.b); g.addColorStop(1, T.c); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = T.gold; ctx.lineWidth = 1; ctx.globalAlpha = .75; for (let i = 1; i < 8; i++){ ctx.beginPath(); ctx.arc(540, 14, i * 34, Math.PI * .62, Math.PI * 1.25); ctx.stroke(); } ctx.globalAlpha = 1;
  ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(28, 48); ctx.lineTo(174, 48); ctx.moveTo(366, 48); ctx.lineTo(512, 48); ctx.stroke();
  box(ctx, 184, 24, 172, 54, 12, T.box, T.gold); ctx.fillStyle = "#fff"; block(ctx, phase >= 2 ? "정답 공개" : "말맞춤", { weight:9, size:26, max:150, lines:1, x:C, cy:51, lh:1 });
  ctx.fillStyle = "#fff"; block(ctx, heads[phase] || ["어느 표현이 맞을까요?","3초 안에 골라보세요","정답은 이것입니다","한 번에 기억하기"][phase], { weight:9, size:29 * Math.min(1.15, z), max:480, lines:1, x:C, cy:122, lh:1 });
  box(ctx, 26, 151, 488, 337, 20, T.cream, T.gold);
  if (phase === 0){
    ctx.fillStyle = T.ink; block(ctx, blank(t), { weight:8, size:27 * z, max:436, lines:2, x:C, cy:209, lh:1.3, hmax:76 });
    [[52, "A", opt[0]], [286, "B", opt[1]]].forEach(([x, k, v]) => { box(ctx, x, 268, 202, 86, 12, "#fff", T.gold); ctx.fillStyle = T.ink; block(ctx, k + "  " + v, { weight:9, size:28 * z, max:180, lines:1, x:x + 101, cy:311, lh:1 }); });
    ctx.fillStyle = T.brown; ctx.textAlign = "center"; ctx.font = F(8, 20); ctx.fillText("당신의 선택은?", C, 403);
  } else if (phase === 1){
    ctx.fillStyle = T.ink; [[166, "A " + opt[0]], [374, "B " + opt[1]]].forEach(([x, v]) => block(ctx, v, { weight:9, size:25 * z, max:196, lines:1, x, cy:204, lh:1 }));
    ctx.fillStyle = T.gold; ctx.textAlign = "center"; ctx.font = F(9, 124); ctx.fillText(String(remain), C, 362); ctx.fillStyle = T.ink; ctx.font = F(8, 20); ctx.fillText("정답을 골라보세요", C, 408);
  } else if (phase === 2){
    ctx.fillStyle = T.brown; ctx.textAlign = "center"; ctx.font = F(8, 20); ctx.fillText("올바른 표현", C, 199);
    ctx.fillStyle = T.ink; block(ctx, t.answer, { weight:9, size:54 * z, max:430, lines:1, x:C, cy:252, lh:1 }); block(ctx, t.right, { weight:8, size:23 * z, max:424, lines:1, x:C, cy:314, lh:1, min:15 });
    box(ctx, 64, 350, 412, 62, 12, T.box, T.gold); ctx.fillStyle = T.gold; block(ctx, ["A","B"][ai] + "가 정답", { weight:9, size:24, max:380, lines:1, x:C, cy:381, lh:1 });
  } else {
    const m = clean(t.memory), cut = /[.!?]\s+/.exec(m), two = cut ? [m.slice(0, cut.index + 1), m.slice(cut.index + cut[0].length)] : null, fin = (wrong.charCodeAt(wrong.length - 1) - 0xac00) % 28;
    if (two){ ctx.fillStyle = T.ink; block(ctx, two[0], { weight:8, size:25 * z, max:430, lines:2, x:C, cy:209, lh:1.3, hmax:70, min:17 }); ctx.fillStyle = "#e4574c"; block(ctx, two[1], { weight:9, size:31 * z, max:430, lines:2, x:C, cy:289, lh:1.25, hmax:82, min:19 }); }
    else { ctx.fillStyle = "#e4574c"; block(ctx, m, { weight:9, size:32 * z, max:430, lines:3, x:C, cy:252, lh:1.34, hmax:140, min:19 }); }
    ctx.strokeStyle = T.gold; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(74, 350); ctx.lineTo(466, 350); ctx.stroke(); ctx.fillStyle = T.brown; block(ctx, o.foot || "이럴 땐 ‘" + wrong + "’" + (fin > 0 ? "이" : "가") + " 아니에요", { weight:8, size:20, max:420, lines:1, x:C, cy:389, lh:1 });
  }
}
function foot(ctx, t, o){ const T = THEMES[o.theme] || THEMES.navy; box(ctx, 24, 893, 492, 41, 12, T.box, T.gold); ctx.fillStyle = "#fff"; ctx.font = F(8, 16); ctx.textAlign = "left"; ctx.fillText("말맞춤 · " + t.key, 42, 919); ctx.textAlign = "right"; ctx.font = F(7, 14); ctx.fillText("AI 진행자 · AI 음성", 498, 918); }
/* 정지 그림 6장 + 진행자 3장 + 막대만 그려 두고, 움직임은 ffmpeg가 만든다(그림 프로그램과 ffmpeg가 메모리를 동시에 쓰지 않게) */
export async function stills(t, o, dir, S = 2){
  const T = THEMES[o.theme] || THEMES.navy, save = (c, f) => { fs.writeFileSync(path.join(dir, f), c.toBuffer("image/png")); };
  const draw = (ph, rem) => { const c = createCanvas(W * S, H * S), x = c.getContext("2d"); x.scale(S, S); layer(x, t, o, ph, rem); return c; };
  [[0,0],[1,3],[1,2],[1,1],[2,0],[3,0]].forEach(([ph, r], i) => save(draw(ph, r), "s" + i + ".png"));
  let P = [];
  if (o.presenter !== false){
    const img = await loadImage(A("presenter.jpg")), pw = img.width / 3, w = 303, h = 522;   // 원본과 같은 자리: 오른쪽 아래, 폭 303 높이 522
    P = [0, 1, 2].map(p => { const c = createCanvas((w + 34) * S, (h + 24) * S), x = c.getContext("2d"); x.scale(S, S); x.shadowColor = "rgba(0,0,0,.45)"; x.shadowBlur = 26; x.shadowOffsetX = -5; x.fillStyle = T.a; x.beginPath(); x.roundRect(30, 14, w, h, 24); x.fill(); x.shadowColor = "transparent"; x.save(); x.clip(); const sw = pw - 8, sh = Math.min(img.height, sw * h / w); x.drawImage(img, p * pw + 4, 0, sh * w / h, sh, 30, 14, w, h); x.restore(); x.beginPath(); x.roundRect(30, 14, w, h, 24); x.strokeStyle = T.gold; x.lineWidth = 1.4; x.stroke(); save(c, "p" + p + ".png"); return c; });
  }
  { const c = createCanvas(W * S, H * S), x = c.getContext("2d"); x.scale(S, S); foot(x, t, o); save(c, "foot.png"); }
  const bar = (f, col) => { const c = createCanvas(492 * S, 5 * S), x = c.getContext("2d"); x.fillStyle = col; x.fillRect(0, 0, c.width, c.height); save(c, f); }; bar("t0.png", "#f4efe2"); bar("t1.png", T.bar);
  const c = createCanvas(W, H), x = c.getContext("2d"); layer(x, t, o, 0, 0); if (P[0]) x.drawImage(P[0], 206, 418, 337, 546); foot(x, t, o); fs.writeFileSync(path.join(dir, "poster.jpg"), c.toBuffer("image/jpeg", 82));
}
function pcm(file, extra = []){ const r = spawnSync(FF, ["-v","error","-threads","1","-i",file,...extra,"-ar",String(SR),"-ac","1","-f","s16le","-"], { maxBuffer: 64e6 }); if (r.status !== 0) throw new Error("소리 읽기 실패: " + String(r.stderr).slice(0, 200)); return new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length >> 1); }
export function mix(job, out){
  const N = SR * DUR, bgm = pcm(A("bgm.mp3")), v = new Float32Array(N), duck = new Float32Array(N).fill(1), info = [];
  for (const c of job.cues){
    let x = pcm(c.file), a = 0, b = x.length; const th = 350; while (a < b && Math.abs(x[a]) < th) a++; while (b > a && Math.abs(x[b-1]) < th) b--; a = Math.max(0, a - 1200); b = Math.min(x.length, b + 2400);
    const len = (b - a) / SR, rate = Math.min(1.2, Math.max(c.rate || 1, len / c.max)); info.push({ len: +len.toFixed(2), rate: +rate.toFixed(2) });
    if (rate > 1.01 || rate < .99) { x = pcm(c.file, ["-af", `atrim=${a/SR}:${b/SR},atempo=${rate.toFixed(3)}`]); a = 0; b = x.length; }
    let s = 0, m = 1; for (let i = a; i < b; i++){ s += x[i] * x[i]; m = Math.max(m, Math.abs(x[i])); } const g = Math.min(.92 * 32767 / m, 5200 / Math.sqrt(s / Math.max(1, b - a)));
    const at = Math.round(c.at * SR); for (let i = a; i < b && at + i - a < N; i++) v[at + i - a] += x[i] * g;
    if (c.duck) for (let i = Math.max(0, at - 4800); i < Math.min(N, at + (b - a) + 9600); i++) duck[i] = .55;
  }
  let d = 1; const w = Buffer.alloc(44 + N * 2), lv = (job.opts.bgm == null ? .5 : job.opts.bgm);
  w.write("RIFF", 0); w.writeUInt32LE(36 + N * 2, 4); w.write("WAVEfmt ", 8); w.writeUInt32LE(16, 16); w.writeUInt16LE(1, 20); w.writeUInt16LE(1, 22); w.writeUInt32LE(SR, 24); w.writeUInt32LE(SR * 2, 28); w.writeUInt16LE(2, 32); w.writeUInt16LE(16, 34); w.write("data", 36); w.writeUInt32LE(N * 2, 40);
  for (let i = 0; i < N; i++){ d += (duck[i] - d) * .0004; let y = v[i] + (bgm[i] || 0) * lv * d; const e = N - i; if (e < 9600) y *= e / 9600; y = 32000 * Math.tanh(y / 32000); w.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(y))), 44 + i * 2); }
  fs.writeFileSync(out, w); return info;
}
async function main(){
  const step = process.argv[3], job = JSON.parse(fs.readFileSync(process.argv[2], "utf8")), dir = path.dirname(job.out), o = job.opts || {}, S = 2, wav = path.join(dir, "mix.wav"), J = f => path.join(dir, f);
  if (step === "draw"){ await stills(job.topic, o, dir, S); return; }
  if (step === "mix"){ console.log("MIX " + JSON.stringify(mix(job, wav))); return; }
  const t0 = Date.now(), run = k => { const r = spawnSync(process.execPath, ["--max-old-space-size=64", fileURLToPath(import.meta.url), process.argv[2], k], { encoding: "utf8" }); if (r.status !== 0) throw new Error((r.stderr || "").replace(/^FAIL /, "").slice(-300) || k + " 실패"); return r.stdout.trim(); };
  run("draw"); const m = run("mix");
  fs.writeFileSync(J("list.txt"), [4, 1, 1, 1, 3, 5].map((d, i) => "file 's" + i + ".png'\nduration " + d).join("\n") + "\nfile 's5.png'\n");
  const inp = ["-f","concat","-safe","0","-i",J("list.txt"),"-i",J("t0.png"),"-i",J("t1.png"),"-i",wav]; let f = "[0:v]fps=24,format=yuv420p[v0]", last = "v0";
  if (o.presenter !== false) [[0,0,4],[1,4,7],[2,7,15.1]].forEach(([p, a, z], i) => { inp.push("-i", J("p" + p + ".png")); const n = "v" + (i + 1); f += ";[" + last + "][" + (4 + i) + ":v]overlay=x=412:y='836+3*sin(2.4*t)':eval=frame:enable='gte(t," + a + ")*lt(t," + z + ")'[" + n + "]"; last = n; });
  const fi = 4 + (o.presenter !== false ? 3 : 0); inp.push("-i", J("foot.png")); f += ";[" + last + "][" + fi + ":v]overlay=0:0[vf];[1:v]format=yuv420p,loop=-1:1:0,setpts=N/24/TB[k];[k][2:v]overlay=x='-984+984*t/15':y=0:eval=frame[bar];[vf][bar]overlay=x=48:y=1892:shortest=1[vz]"; last = "vz";   // 아래 글씨와 막대는 진행자 위로
  const r = spawnSync(FF, ["-v","error","-y",...inp,"-filter_complex",f,"-map","["+last+"]","-map","3:a","-c:v","libx264","-preset","superfast","-crf","20","-threads","1","-filter_complex_threads","1","-x264-params","rc-lookahead=5:sync-lookahead=0:ref=1:keyint=72","-pix_fmt","yuv420p","-c:a","aac","-b:a","128k","-movflags","+faststart","-t",String(DUR),job.out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("영상 합치기 실패: " + String(r.stderr).slice(-300));
  fs.renameSync(J("poster.jpg"), job.poster); for (const x of fs.readdirSync(dir)) if (/^(s\d|p\d|t\d|foot)\.png$|^list\.txt$|^mix\.wav$/.test(x)) fs.unlinkSync(J(x));
  console.log("DONE " + JSON.stringify({ size: fs.statSync(job.out).size, sec: Math.round((Date.now() - t0) / 1000), cues: m.replace(/^MIX /, "") }));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch(e => { console.error("FAIL " + (e.message || e)); process.exit(1); });
