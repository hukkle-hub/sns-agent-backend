/* 목소리 (v364): 말맞춤 한 편의 말을 한 번에 이어서 녹음하고, 여섯 토막으로 자른 다음, 귀로 듣듯 잰다.
   전에는 여섯 번 따로 녹음해 토막마다 목소리가 달랐고, 길면 1.6배까지 감아 급하고 끊겼다. 아무도 확인하지 않았다.
   기준은 채널에 올라간 원본(금세/금새, 며칠/몇일)이다: 목소리 높이 가운데값 203~225Hz, 물음 209~229Hz, 정답 222~235Hz */
export const SR = 24000;
export function readWav(buf){ let p = 12, sr = SR, ch = 1; while (p + 8 <= buf.length){ const id = buf.toString("latin1", p, p + 4), n = buf.readUInt32LE(p + 4); if (id === "fmt "){ ch = buf.readUInt16LE(p + 10); sr = buf.readUInt32LE(p + 12); } if (id === "data"){ const m = Math.min(n, buf.length - p - 8) >> 1, a = new Int16Array(Math.floor(m / ch)); for (let i = 0; i < a.length; i++) a[i] = buf.readInt16LE(p + 8 + i * 2 * ch); return { a, sr }; } p += 8 + n + (n & 1); } throw new Error("소리 파일을 읽지 못했어요"); }
export function writeWav(a, sr){ const b = Buffer.alloc(44 + a.length * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + a.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(a.length * 2, 40); for (let i = 0; i < a.length; i++) b.writeInt16LE(a[i], 44 + i * 2); return b; }
const HOP = .01;
function levels(a, sr){ const n = Math.round(sr * HOP), L = []; for (let i = 0; i + n <= a.length; i += n){ let s = 0; for (let k = i; k < i + n; k++) s += a[k] * a[k]; L.push(Math.sqrt(s / n)); } return L; }
const med = v => { const s = v.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const floorOf = L => { const s = L.slice().sort((x, y) => x - y); return Math.max(90, s[Math.floor(s.length * .95)] * .045); };
/* 목소리 높이: 8kHz로 솎아 40ms 창마다 자기상관. 남성은 대개 85~155Hz, 여성은 165Hz 위 */
export function pitch(a, sr){ const st = Math.max(1, Math.round(sr / 8000)), r = sr / st, x = new Float32Array(Math.floor(a.length / st)); for (let i = 0; i < x.length; i++){ let s = 0; for (let k = 0; k < st; k++) s += a[i * st + k]; x[i] = s / st; } const n = Math.round(r * .04), lo = Math.round(r / 400), hi = Math.round(r / 70), out = [];
  for (let i = 0; i + n + hi < x.length; i += Math.round(r * .025)){ let e = 0; for (let k = 0; k < n; k++) e += x[i + k] * x[i + k]; if (Math.sqrt(e / n) < 260) continue; let best = 0, bl = 0; for (let g = lo; g <= hi; g++){ let c = 0, e2 = 0; for (let k = 0; k < n; k += 1){ c += x[i + k] * x[i + k + g]; e2 += x[i + k + g] * x[i + k + g]; } const q = c / Math.sqrt(e * e2 + 1); if (q > best * 1.04){ best = q; bl = g; } } if (best > .6) out.push(r / bl); } return out; }
const syl = s => (String(s).match(/[가-힣]/g) || []).length + (String(s).match(/[A-Za-z0-9]+/g) || []).length;
/* 쉬는 곳 가운데 다섯 군데를 골라 여섯 토막으로 나눈다. 글자 수로 어림한 길이에 가장 잘 맞고, 오래 쉰 곳을 고른다 */
export function split(a, sr, lines){
  const L = levels(a, sr), th = floorOf(L), gaps = []; let s0 = 0, e0 = L.length - 1; while (s0 < L.length && L[s0] < th) s0++; while (e0 > s0 && L[e0] < th) e0--; if (e0 - s0 < 100) return null;
  for (let i = s0; i <= e0; i++) if (L[i] < th){ let j = i; while (j <= e0 && L[j] < th) j++; if (j - i >= 16) gaps.push([i, j]); i = j; }
  const need = lines.length - 1; if (gaps.length < need) return null; const w = lines.map(l => syl(l) + .8), voiced = e0 - s0 + 1 - gaps.reduce((n, g) => n + g[1] - g[0], 0), per = voiced / w.reduce((x, y) => x + y, 0);
  const N = gaps.length, cost = (i, from, to) => { let v = to - from; for (const g of gaps) if (g[0] >= from && g[1] <= to) v -= g[1] - g[0]; const want = w[i] * per; return Math.abs(v - want) / want; };
  const D = Array.from({ length: need + 1 }, () => Array(N).fill(1e9)), B = D.map(r => r.slice().fill(-1)); for (let g = 0; g < N; g++) D[1][g] = cost(0, s0, gaps[g][0]) - Math.min(1.2, (gaps[g][1] - gaps[g][0]) / 60);
  for (let c = 2; c <= need; c++) for (let g = c - 1; g < N; g++) for (let p = c - 2; p < g; p++){ const v = D[c-1][p] + cost(c - 1, gaps[p][1], gaps[g][0]) - Math.min(1.2, (gaps[g][1] - gaps[g][0]) / 60); if (v < D[c][g]){ D[c][g] = v; B[c][g] = p; } }
  let bg = -1, bv = 1e9; for (let g = need - 1; g < N; g++){ const v = D[need][g] + cost(need, gaps[g][1], e0); if (v < bv){ bv = v; bg = g; } } if (bg < 0) return null; const cut = []; for (let c = need, g = bg; c >= 1; c--){ cut.unshift(gaps[g]); g = B[c][g]; }
  const H = sr * HOP, P = 5, seg = []; for (let i = 0; i <= need; i++){ const f = i ? cut[i-1][1] : s0, t = i < need ? cut[i][0] : e0 + 1; seg.push(a.slice(Math.max(0, Math.round((f - P) * H)), Math.min(a.length, Math.round((t + P * 2) * H)))); } return seg;
}
/* 말이 실제로 터지는 순간(모음이 커지는 곳)을 찾는다. 앞에 붙은 숨소리나 잡음은 말의 시작으로 치지 않는다 */
export function hitOf(a, sr){ const L0 = levels(a, sr), L = L0.map((v, i) => (v + (L0[i-1] ?? v) + (L0[i+1] ?? v)) / 3), pk = Math.max(...L, 1); for (let i = 0; i < L.length; i++) if (L[i] >= pk * .4 && Math.max(L[i+1] || 0, L[i+2] || 0) >= pk * .4) return { i, pk, L }; return { i: 0, pk, L }; }
/* 셋·둘·하나: 한 글자만 남긴다. 앞은 자음 몫 0.12초까지, 뒤는 소리가 잦아드는 곳까지. at 은 잘라 낸 소리에서 말이 터지는 때(초) */
export function beat(a, sr){ const { i, pk, L } = hitOf(a, sr), H = Math.round(sr * HOP); let s = i, q = 0; while (s > 0 && i - s < 12 && L[s-1] > pk * .06) s--; let e = i; while (e < L.length - 1 && e - i < 55){ e++; q = L[e] < pk * .1 ? q + 1 : 0; if (q >= 6) break; } const r = a.slice(s * H, Math.min(a.length, (e + 1) * H)), F = Math.round(sr * .012); for (let k = 0; k < F && k < r.length; k++){ r[k] = r[k] * k / F; r[r.length-1-k] = r[r.length-1-k] * k / F; }
  let more = 0, low = 0; for (let k = e; k < L.length; k++){ if (L[k] < pk * .15) low++; else if (low >= 8 && L[k] > pk * .5){ more = 1; break; } } return { seg: r, at: +((i - s) * HOP).toFixed(3), lead: +(i * HOP).toFixed(2), more }; }
/* 말머리에 붙은 잡음을 걷어 내고, 말이 터지는 때를 함께 준다 */
export function head(a, sr){ const { i, pk, L } = hitOf(a, sr), H = Math.round(sr * HOP); let s = i; while (s > 0 && i - s < 18 && L[s-1] > pk * .07) s--; return { seg: s > 1 ? a.slice((s - 1) * H) : a, at: +((i - Math.max(0, s - 1)) * HOP).toFixed(3) }; }
/* 완성본 소리에서 어느 때 근처의 말이 터지는 순간(초) */
export function heardAt(a, sr, from, to){ const z = a.slice(Math.max(0, Math.round(from * sr)), Math.round(to * sr)); return +(from + hitOf(z, sr).i * HOP).toFixed(2); }
/* 앞뒤 빈 소리만 걷어 낸다 */
export function trim(a, sr){ const L = levels(a, sr), th = floorOf(L), H = Math.round(sr * HOP); let s = 0, e = L.length - 1; while (s < e && L[s] < th) s++; while (e > s && L[e] < th) e--; return a.slice(Math.max(0, (s - 5) * H), Math.min(a.length, (e + 11) * H)); }
export function measure(a, sr){ const L = levels(a, sr), th = floorOf(L), f = pitch(a, sr); let s = 0, e = L.length - 1; while (s < e && L[s] < th) s++; while (e > s && L[e] < th) e--; let gap = 0, run = 0, peak = 0; for (let i = s; i <= e; i++){ run = L[i] < th ? run + 1 : 0; gap = Math.max(gap, run); } for (const v of a) peak = Math.max(peak, Math.abs(v)); const top = Math.max(...L, 1); return { sec: +((e - s + 1) * HOP).toFixed(2), hz: Math.round(med(f)), gap: +(gap * HOP).toFixed(2), clip: peak >= 32700, cutTail: L.length - 1 - e < 1 && L[L.length - 1] > top * .25 }; }
/* 재 본 값으로 가린다. want: 여성이면 165Hz 위, 남성을 고르셨으면 165Hz 아래 */
export function judgeVoice(M, lines, rooms, male){
  const bad = [], main = [0, 4, 5], hz = main.map(i => M[i].hz).filter(Boolean), nm = ["물음", "셋", "둘", "하나", "정답", "기억법"];
  if (!hz.length) bad.push("목소리가 들리지 않아요"); for (const i of main){ const h = M[i].hz; if (!h) continue; if (!male && h < 165) bad.push(nm[i] + "에서 남자처럼 낮은 목소리(" + h + "Hz)"); if (male && h > 175) bad.push(nm[i] + "에서 여자 목소리(" + h + "Hz)"); }
  if (hz.length > 1 && Math.max(...hz) / Math.min(...hz) > 1.4) bad.push("토막마다 목소리가 달라요(" + hz.join("·") + "Hz)");
  M.forEach((m, i) => { const rate = m.sec / rooms[i]; if (rate > 1.18) bad.push(nm[i] + "이 길어서 빨리 감아야 해요(" + m.sec + "초)"); if (m.gap > (main.includes(i) ? .6 : .3)) bad.push(nm[i] + " 중간에 " + m.gap + "초 끊겨요"); if (m.cutTail) bad.push(nm[i] + " 끝이 잘렸어요"); if (m.clip) bad.push(nm[i] + "에서 소리가 찢어져요"); const per = m.sec / Math.max(1, syl(lines[i])); if (main.includes(i) && (per < .085 || per > .42)) bad.push(nm[i] + " 말 빠르기가 이상해요(글자마다 " + per.toFixed(2) + "초)"); });
  return bad;
}
export const takeText = lines => lines.join("\n\n");   // 읽는 법을 적어 주면 그것까지 소리 내어 읽는다(실제로 13초를 읽었다). 읽을 말만 준다
/* 말 사이가 0.45초 넘게 비면 0.32초로 줄인다. 뚝뚝 끊겨 들리지 않게, 자른 자리는 살짝 눌러 붙인다 */
export function tighten(a, sr){ const L = levels(a, sr), th = floorOf(L), H = Math.round(sr * HOP), out = []; let i = 0, from = 0; while (i < L.length){ if (L[i] >= th){ i++; continue; } let j = i; while (j < L.length && L[j] < th) j++; if (i > 0 && j < L.length && j - i > 45){ out.push([from, (i + 16) * H]); from = (j - 16) * H; } i = j; } out.push([from, a.length]); if (out.length === 1) return a; const r = new Int16Array(out.reduce((n, z) => n + z[1] - z[0], 0)); let p = 0; for (const [s, e] of out){ r.set(a.subarray(s, e), p); const F = Math.min(H, e - s); for (let k = 0; k < F; k++){ if (s) r[p + k] = r[p + k] * k / F; if (e < a.length) r[p + e - s - 1 - k] = r[p + e - s - 1 - k] * k / F; } p += e - s; } return r; }
/* 들은 말이 대본과 같은가: 두 글자씩 겹치는 만큼. 금세/금새처럼 소리가 같은 말이 있어 똑같기를 바라지 않는다 */
export function sameWords(a, b){ const n = s => String(s).replace(/3/g, "삼").replace(/2/g, "이").replace(/1/g, "일").replace(/[^가-힣]/g, ""), g = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) || 0) + 1); return m; }, x = g(n(a)), y = g(n(b)); let c = 0, t = 0; for (const [k, v] of x){ t += v; c += Math.min(v, y.get(k) || 0); } const u = [...y.values()].reduce((p, q) => p + q, 0); return t && u ? 2 * c / (t + u) : 0; }
